import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";
import type { PackedEngine } from "@openmined/psi.js/packed";

import { PSIParticipant } from "@alcove/psi/participant";

import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";
import { InProcessPsiEngine } from "@alcove/psi/psiEngine";
import type {
  InProcessPsiEngineOptions,
  PsiEngine,
  PsiEngineMode,
} from "@alcove/psi/psiEngine";
import {
  isPsiLibraryFailure,
  ConnectionError,
  PartnerProtocolRefusalError,
  ProtocolRefusalError,
} from "@alcove/errors/errors";

import {
  WorkerPsiEngine,
  servePsiWorker,
  type PsiWorkerHandle,
  type PsiWorkerResponse,
} from "@alcove/psi/psiWorkerEngine";
import type { Config } from "@alcove/psi/psiConfig";

import { classifyFailure } from "../../src/failureClass.ts";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { UNBOUNDED_PSI_ELEMENTS } from "@alcove/psi/testing/psiElementBounds";
import { loadNativeAddonOrSkip } from "@alcove/testkit/nativeAddon";

import { repeatedSetupElement } from "../utils/psiChunkIdentity.ts";

const psiLibrary = await PSI();
const nativeLibrary = await loadNativeAddonOrSkip();

// A WorkerPsiEngine wired to an in-process dispatcher instead of a real
// thread, so the request/response protocol, id correlation, and (via
// structuredClone at the boundary) the clonability of everything that
// crosses it are all exercised without spawning a worker. A value that is
// not clonable -- a live library handle leaking across the boundary --
// would throw here exactly as it would in production.
function inProcessWorkerEngine(
  role: Config["role"],
  id: string,
  options: InProcessPsiEngineOptions = {},
  library: PackedEngine = psiLibrary,
  mode: PsiEngineMode = "identifier-revealing",
): WorkerPsiEngine {
  let deliver: (response: PsiWorkerResponse) => void = () => {};
  const dispatch = servePsiWorker(
    library,
    { role, id, mode },
    (response) => deliver(structuredClone(response)),
    options,
  );
  const handle: PsiWorkerHandle = {
    postMessage: (request) => dispatch(structuredClone(request)),
    setHandlers: ({ onMessage }) => {
      deliver = onMessage;
    },
    terminate: () => {},
  };
  return new WorkerPsiEngine(handle);
}

// A joiner participant over `engine`, for driving a fault raised inside the
// engine through the PSI frame boundary the participant's methods wrap.
function joinerOver(engine: PsiEngine): PSIParticipant {
  return new PSIParticipant(
    "receiver",
    psiLibrary,
    { role: "joiner", verbose: -1 },
    UNBOUNDED_PSI_ELEMENTS,
    engine,
  );
}

// The frames computeValueMatches takes: an empty setup and response, well
// formed and within the element bounds, so the fault under test is the only
// thing that can fail the call.
function joinerMatchFrames(): [Uint8Array, Uint8Array] {
  return [new Uint8Array(0), new Uint8Array(0)];
}

// A setup whose last element ends one byte short.
const partialPointSetup = (): Uint8Array =>
  new Uint8Array(2 * PSI_ELEMENT_BYTES - 1);

async function rejection(call: Promise<unknown>): Promise<Error | undefined> {
  return call.then(
    () => undefined,
    (err: unknown) => err as Error,
  );
}

test("an engine refusal keeps its own message after the worker round trip", async () => {
  const participant = joinerOver(inProcessWorkerEngine("joiner", "receiver"));
  const [, response] = joinerMatchFrames();
  const repeated = repeatedSetupElement({
    library: psiLibrary,
    serverValues: ["a", "b", "c"],
    repeatAt: 1,
  });

  const refused = await rejection(
    participant.computeValueMatches(repeated, response),
  );

  expect(refused?.message).toMatch(
    /server setup is not in strictly ascending element order/,
  );
  expect(refused?.message).not.toMatch(/failed to decode/);
});

describe("an engine failure keeps the engine's own status message", () => {
  const undecodableRequest = (): Uint8Array =>
    new Uint8Array(PSI_ELEMENT_BYTES).fill(9);

  test("the operator's rendering of the refused frame names the engine's status", async () => {
    const participant = new PSIParticipant(
      "sender",
      psiLibrary,
      { role: "starter", verbose: -1 },
      UNBOUNDED_PSI_ELEMENTS,
      inProcessWorkerEngine("starter", "sender"),
    );

    const failure = await rejection(
      participant.processClientRequest(undecodableRequest()),
    );

    expect(failure).toBeInstanceOf(ConnectionError);
    expect(failure?.message).toBe(
      "sender protocol error: inbound PSI request failed to decode",
    );
    expect(classifyFailure(failure)).toBe("partner-refused");
    expect(sanitizeErrorForDisplay(failure)).toContain(
      "re-mask input element 0 is not a canonical compressed P-384 point",
    );
  });
});

describe.each([
  { backend: "wasm", library: psiLibrary as PackedEngine | undefined },
  { backend: "native", library: nativeLibrary },
])("on the $backend backend", ({ library }) => {
  // A starter's setup over `values` with its first two elements swapped, and
  // the response to a request from `engine`, a receiver that holds no setup.
  async function swappedRound(
    psi: PackedEngine,
    engine: PsiEngine,
  ): Promise<{ setup: Uint8Array; response: Uint8Array }> {
    const starter = new InProcessPsiEngine(
      psi,
      "starter",
      "sender",
      "identifier-revealing",
    );
    try {
      const { setup } = await starter.createServerSetup(["a", "b", "c", "d"]);
      const first = setup.slice(0, PSI_ELEMENT_BYTES);
      setup.copyWithin(0, PSI_ELEMENT_BYTES, 2 * PSI_ELEMENT_BYTES);
      setup.set(first, PSI_ELEMENT_BYTES);
      const request = await engine.createClientRequest(["b", "c", "e"]);
      const response = await starter.processClientRequest(request);
      return { setup, response };
    } finally {
      starter.dispose();
    }
  }

  const named = {
    ascending:
      "receiver protocol error: PSI server setup is not in strictly ascending element order",
    partial:
      "receiver protocol error: PSI server setup is not a whole number of elements",
  };

  test("a setup out of ascending order, refused as it arrives, stays the partner's refusal after the worker round trip", async (ctx) => {
    if (!library) {
      ctx.skip();
      return;
    }
    const engine = inProcessWorkerEngine("joiner", "receiver", {}, library);
    try {
      const { setup } = await swappedRound(library, engine);
      const refused = await rejection(engine.receiveServerSetup(setup));
      expect(refused).toBeInstanceOf(ProtocolRefusalError);
      expect(refused?.message).toBe(named.ascending);
      expect(classifyFailure(refused)).toBe("partner-refused");
    } finally {
      engine.dispose();
    }
  });

  test.for(["identifier-revealing"] as const)(
    "a setup repeating an element in %s mode, refused as it arrives, stays the partner's refusal after the worker round trip",
    async (mode, ctx) => {
      if (!library) {
        ctx.skip();
        return;
      }
      const engine = inProcessWorkerEngine(
        "joiner",
        "receiver",
        {},
        library,
        mode,
      );
      try {
        const setup = repeatedSetupElement({
          library,
          serverValues: ["a", "b", "c", "d"],
          repeatAt: 2,
        });
        const refused = await rejection(engine.receiveServerSetup(setup));
        expect(refused).toBeInstanceOf(PartnerProtocolRefusalError);
        expect(refused?.message).toBe(named.ascending);
        expect(classifyFailure(refused)).toBe("partner-refused");
        expect(isPsiLibraryFailure(refused)).toBe(false);
      } finally {
        engine.dispose();
      }
    },
  );

  test("a setup ending inside an element stays the partner's refusal after the worker round trip", async (ctx) => {
    if (!library) {
      ctx.skip();
      return;
    }
    const engine = inProcessWorkerEngine("joiner", "receiver", {}, library);
    try {
      const refused = await rejection(
        engine.receiveServerSetup(partialPointSetup()),
      );
      expect(refused).toBeInstanceOf(ProtocolRefusalError);
      expect(refused?.message).toBe(named.partial);
      expect(classifyFailure(refused)).toBe("partner-refused");
    } finally {
      engine.dispose();
    }
  });
});

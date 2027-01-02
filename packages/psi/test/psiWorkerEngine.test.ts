import { describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";
import type { PackedEngine } from "@openmined/psi.js/packed";

import { PSIParticipant } from "../src/participant.ts";
import { linkViaPSI } from "../src/cascadeLink.ts";
import { linkViaSinglePassPSI } from "../src/singlePassLink.ts";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";
import { InProcessPsiEngine } from "../src/psiEngine.ts";
import type {
  InProcessPsiEngineOptions,
  PsiEngine,
  PsiEngineMode,
} from "../src/psiEngine.ts";
import {
  isPsiLibraryFailure,
  ConnectionError,
  PartnerProtocolRefusalError,
  ProtocolRefusalError,
  ShardStalledError,
} from "@alcove/errors/errors";
import { shardStalledError } from "../src/shardedPsiEngine.ts";
import {
  WorkerPsiEngine,
  servePsiEngine,
  servePsiWorker,
  type PsiWorkerHandle,
  type PsiWorkerResponse,
} from "../src/psiWorkerEngine.ts";
import type { Config } from "../src/internal/psiConfig.ts";
import { sortAssociationTable } from "../src/testing/associationTableOrder.ts";

import { UNBOUNDED_PSI_ELEMENTS } from "../src/testing/psiElementBounds.ts";
import { loadNativeAddonOrSkip } from "@alcove/testkit/nativeAddon";
import { fanOutFreeBounds } from "../src/testing/singlePassBounds.ts";
import { classifyFailure } from "@alcove/connection/failureClass";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  engineError,
  failingPsiLibrary,
  LOCAL_ENGINE_FAULTS,
  stoppedEncryptionMessage,
} from "./failingPsiLibrary.ts";
import { repeatedSetupElement } from "./psiChunkIdentity.ts";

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
    (response, transfer) =>
      deliver(structuredClone(response, { transfer: [...transfer] })),
    options,
  );
  const handle: PsiWorkerHandle = {
    postMessage: (request, transfer = []) =>
      dispatch(structuredClone(request, { transfer: [...transfer] })),
    setHandlers: ({ onMessage }) => {
      deliver = onMessage;
    },
    terminate: () => {},
  };
  return new WorkerPsiEngine(handle);
}

function repliesWith(
  failure: Omit<Extract<PsiWorkerResponse, { ok: false }>, "id" | "ok">,
): WorkerPsiEngine {
  let deliver: (response: PsiWorkerResponse) => void = () => {};
  return new WorkerPsiEngine({
    postMessage: (request) =>
      deliver({ id: request.id, ok: false, ...failure }),
    setHandlers: ({ onMessage }) => {
      deliver = onMessage;
    },
    terminate: () => {},
  });
}

describe("the refusal discriminant of a failed worker reply", () => {
  test("a plain refusal is rebuilt as a protocol refusal that is not the partner's", async () => {
    const engine = repliesWith({
      error: "refused",
      refusal: { kind: "protocol" },
    });
    const refused = await rejection(engine.createServerSetup(["a"]));
    expect(refused).toBeInstanceOf(ProtocolRefusalError);
    expect(refused).not.toBeInstanceOf(PartnerProtocolRefusalError);
  });

  test.for([undefined, "partner", "this-party", "unknown"] as const)(
    "a partner refusal keeps its older version (%s)",
    async (olderVersion) => {
      const engine = repliesWith({
        error: "refused",
        refusal: { kind: "partner-protocol", olderVersion },
      });
      const refused = await rejection(engine.createServerSetup(["a"]));
      expect(refused).toBeInstanceOf(PartnerProtocolRefusalError);
      expect((refused as PartnerProtocolRefusalError).olderVersion).toBe(
        olderVersion,
      );
    },
  );

  test("a reply with no refusal is a plain error", async () => {
    const engine = repliesWith({ error: "boom" });
    const refused = await rejection(engine.createServerSetup(["a"]));
    expect(refused).not.toBeInstanceOf(ProtocolRefusalError);
    expect(refused).not.toBeInstanceOf(ShardStalledError);
  });
});

test("a stalled split raised in the worker reaches the host as one, with its message", async () => {
  const stalled = shardStalledError(60_000);
  let deliver: (response: PsiWorkerResponse) => void = () => {};
  const dispatch = servePsiEngine(
    {
      createServerSetup: () => Promise.reject(stalled),
    } as unknown as PsiEngine,
    (response, transfer) =>
      deliver(structuredClone(response, { transfer: [...transfer] })),
  );
  const engine = new WorkerPsiEngine({
    postMessage: (request, transfer = []) =>
      dispatch(structuredClone(request, { transfer: [...transfer] })),
    setHandlers: ({ onMessage }) => {
      deliver = onMessage;
    },
    terminate: () => {},
  });
  const refused = await rejection(engine.createServerSetup(["a"]));
  expect(refused).toBeInstanceOf(ShardStalledError);
  expect(refused?.message).toBe(stalled.message);
});

function workerParticipant(
  id: string,
  role: "starter" | "joiner",
): PSIParticipant {
  return new PSIParticipant(
    id,
    psiLibrary,
    { role, verbose: -1 },
    UNBOUNDED_PSI_ELEMENTS,
    inProcessWorkerEngine(role, id),
  );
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

// The same inputs and known-correct result as the in-process cascade in
// link.test.ts; a worker-backed exchange must reproduce them exactly.
const serverData = [
  ["Alice", "Bob", "Carol", "David", "Elizabeth", "Frank", "Greta"],
  ["1", "2", "1", "1", "1", "1", "1"],
];
const clientData = [
  ["Carol", "Elizabeth", "Henry"],
  ["3", "3", "2"],
];

test("a worker-backed cascade exchange yields the correct result", async () => {
  const [serverConn, clientConn] = createMessagePipe();
  const server = workerParticipant("server", "starter");
  const client = workerParticipant("client", "joiner");

  const [serverResultRaw, clientResultRaw] = await Promise.all([
    linkViaPSI(
      { cardinality: "one-to-one" },
      server,
      serverConn,
      serverData,
      fanOutFreeBounds(serverData.length, clientData[0].length),
      -1,
    ),
    linkViaPSI(
      { cardinality: "one-to-one" },
      client,
      clientConn,
      clientData,
      fanOutFreeBounds(clientData.length, serverData[0].length),
      -1,
    ),
  ]);
  const serverResult = sortAssociationTable(serverResultRaw);
  const clientResult = sortAssociationTable(clientResultRaw, true);

  expect(serverResult[0]).toStrictEqual([1, 2, 4]);
  expect(serverResult[1]).toStrictEqual([2, 0, 1]);
  // Both parties agree.
  expect(serverResult[0]).toStrictEqual(clientResult[1]);
  expect(serverResult[1]).toStrictEqual(clientResult[0]);
});

test("a worker-backed single-pass exchange yields the correct result", async () => {
  const [serverConn, clientConn] = createMessagePipe();
  const server = workerParticipant("server", "starter");
  const client = workerParticipant("client", "joiner");

  const [serverResultRaw, clientResultRaw] = await Promise.all([
    linkViaSinglePassPSI(
      { cardinality: "one-to-one" },
      server,
      serverConn,
      serverData,
      fanOutFreeBounds(serverData.length, clientData[0].length),
      false,
      -1,
    ),
    linkViaSinglePassPSI(
      { cardinality: "one-to-one" },
      client,
      clientConn,
      clientData,
      fanOutFreeBounds(clientData.length, serverData[0].length),
      false,
      -1,
    ),
  ]);
  const serverResult = sortAssociationTable(serverResultRaw);
  const clientResult = sortAssociationTable(clientResultRaw, true);

  expect(serverResult[0]).toStrictEqual([1, 2, 4]);
  expect(serverResult[1]).toStrictEqual([2, 0, 1]);
  expect(serverResult[0]).toStrictEqual(clientResult[1]);
  expect(serverResult[1]).toStrictEqual(clientResult[0]);
});

test("an engine error propagates across the worker boundary", async () => {
  const engine = inProcessWorkerEngine("joiner", "receiver");
  // A setup ending inside an element: the engine must reject it at its end,
  // and the rejection must survive the round trip.
  await expect(engine.receiveServerSetup(partialPointSetup())).rejects.toThrow(
    /server setup is not a whole number of elements/,
  );
});

test("a library failure stays recognizable after the worker round trip", async () => {
  // Only the message crosses the boundary, so without the reply's own flag a
  // worker-backed run would raise the library's message with no frame named.
  const participant = joinerOver(inProcessWorkerEngine("joiner", "receiver"));
  const [setup] = joinerMatchFrames();
  await participant.createClientRequest(["a"]);

  const failure = await rejection(
    participant.computeValueMatches(
      setup,
      new Uint8Array(PSI_ELEMENT_BYTES).fill(9),
    ),
  );

  expect(failure).toBeInstanceOf(ConnectionError);
  expect(failure?.message).toBe(
    "receiver protocol error: inbound PSI response failed to decode",
  );
  expect(isPsiLibraryFailure(failure?.cause)).toBe(true);
  expect((failure?.cause as Error).message).toBe(
    "response element 0 is not a canonical compressed P-384 point",
  );
});

test.each(LOCAL_ENGINE_FAULTS)(
  "%s in the worker ends the run as a fault on this computer, not as the partner's frame failing to decode",
  async (_name, code, engineStopped) => {
    const failure = engineError(
      code,
      engineStopped,
      "could not allocate the setup",
    );
    const participant = joinerOver(
      inProcessWorkerEngine(
        "joiner",
        "receiver",
        {},
        failingPsiLibrary(psiLibrary, "sealSetup", failure),
      ),
    );
    const [setup, response] = joinerMatchFrames();
    await participant.createClientRequest([]);

    const raised = await rejection(
      participant.computeValueMatches(setup, response),
    );

    const sentence = stoppedEncryptionMessage("could not allocate the setup");
    expect(raised?.message).toBe(sentence);
    expect(raised).not.toBeInstanceOf(ConnectionError);
    expect(isPsiLibraryFailure(raised)).toBe(false);
    expect(classifyFailure(raised)).toBe("unavailable");
    expect(sanitizeErrorForDisplay(raised)).toBe(sentence);
  },
);

test.each(
  (["allocateBytes", "maskValues", "sortPoints"] as const).flatMap((call) =>
    LOCAL_ENGINE_FAULTS.map(
      ([name, code, engineStopped]) =>
        [name, call, code, engineStopped] as const,
    ),
  ),
)(
  "%s in the worker's %s over this party's own values reaches the host as the one sentence",
  async (_name, call, code, engineStopped) => {
    const failure = engineError(code, engineStopped);
    const engine = inProcessWorkerEngine(
      "starter",
      "sender",
      {},
      failingPsiLibrary(psiLibrary, call, failure),
    );

    const raised = await rejection(engine.createServerSetup(["a", "b"]));

    const sentence = stoppedEncryptionMessage(failure.message);
    expect(raised?.message).toBe(sentence);
    expect(isPsiLibraryFailure(raised)).toBe(false);
    expect(sanitizeErrorForDisplay(raised)).toBe(sentence);
  },
);

describe("an engine failure keeps the engine's own status message", () => {
  // A request element that is no curve point passes every check this side runs
  // and fails inside the engine, so what is raised is the engine's status.
  const enginePointDecodeFailure =
    /^re-mask input element 0 is not a canonical compressed P-384 point$/;
  const undecodableRequest = (): Uint8Array =>
    new Uint8Array(PSI_ELEMENT_BYTES).fill(9);
  const backends: Array<[string, PackedEngine | undefined]> = [
    ["WebAssembly build", psiLibrary],
    ["native addon", nativeLibrary],
  ];

  describe.each([
    {
      name: "in-process",
      create: (library: PackedEngine): PsiEngine =>
        new InProcessPsiEngine(
          library,
          "starter",
          "sender",
          "identifier-revealing",
        ),
    },
    {
      name: "worker-backed",
      create: (library: PackedEngine): PsiEngine =>
        inProcessWorkerEngine("starter", "sender", {}, library),
    },
  ])("$name", ({ create }) => {
    test.for(backends)("on the %s", async ([, library], ctx) => {
      if (!library) {
        ctx.skip();
        return;
      }
      const engine = create(library);
      try {
        const failure = await rejection(
          Promise.resolve().then(() =>
            engine.processClientRequest(undecodableRequest()),
          ),
        );
        expect(failure?.message).toMatch(enginePointDecodeFailure);
        expect(isPsiLibraryFailure(failure)).toBe(true);
      } finally {
        engine.dispose();
      }
    });
  });

  test("the WebAssembly build's message is the native addon's", async (ctx) => {
    if (!nativeLibrary) {
      ctx.skip();
      return;
    }
    const messageOn = async (library: PackedEngine): Promise<string> => {
      const engine = new InProcessPsiEngine(
        library,
        "starter",
        "sender",
        "identifier-revealing",
      );
      try {
        const failure = await rejection(
          Promise.resolve().then(() =>
            engine.processClientRequest(undecodableRequest()),
          ),
        );
        return failure?.message ?? "";
      } finally {
        engine.dispose();
      }
    };
    const wasmMessage = await messageOn(psiLibrary);
    expect(wasmMessage).toMatch(enginePointDecodeFailure);
    expect(wasmMessage).toBe(await messageOn(nativeLibrary));
  });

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

test("a response refused as the partner's stays a protocol refusal after the worker round trip", async () => {
  const starter = new InProcessPsiEngine(
    psiLibrary,
    "starter",
    "sender",
    "identifier-revealing",
  );
  const { setup } = await starter.createServerSetup(["a", "b", "c"]);
  starter.dispose();
  const engine = inProcessWorkerEngine("joiner", "receiver");
  try {
    await engine.receiveServerSetup(setup);
    const refused = await rejection(
      engine.computeAssociationTable(new Uint8Array([0x0b])),
    );
    expect(refused).toBeInstanceOf(PartnerProtocolRefusalError);
    expect(refused?.message).toBe(
      "receiver protocol error: malformed inbound PSI response frame",
    );
  } finally {
    engine.dispose();
  }
});

test("a discarded setup is freed inside the worker, so a new setup can be received", async () => {
  const starter = new InProcessPsiEngine(
    psiLibrary,
    "starter",
    "sender",
    "identifier-revealing",
  );
  const { setup } = await starter.createServerSetup(["a", "b", "c"]);
  starter.dispose();
  const engine = inProcessWorkerEngine("joiner", "receiver");
  try {
    await engine.receiveServerSetup(setup);
    await expect(engine.receiveServerSetup(setup)).rejects.toThrow(
      /arrived while a completed setup awaits its match/,
    );
    await engine.discardServerSetup();
    await engine.receiveServerSetup(setup);
  } finally {
    engine.dispose();
  }
});

test("a disposed engine is reported as the local fault it is", async () => {
  // The decode callback wraps the whole worker round trip, so a fault of this
  // party's own -- nothing the partner sent -- reaches the frame boundary on
  // the same path a library decode failure does.
  const engine = new WorkerPsiEngine({
    postMessage: () => {},
    setHandlers: () => {},
    terminate: () => {},
  });
  const participant = joinerOver(engine);
  const [setup, response] = joinerMatchFrames();
  engine.dispose();

  const failure = await rejection(
    participant.computeValueMatches(setup, response),
  );

  expect(failure?.message).toBe("PSI worker engine is disposed");
  expect(failure?.message).not.toMatch(/failed to decode/);
  expect(failure).not.toBeInstanceOf(ConnectionError);
});

test("a worker crash mid-call is reported as the local fault it is", async () => {
  // An out-of-memory kill or an early exit reaches the engine as a worker
  // death while a call is in flight. The exchange must send the operator to
  // their own machine, not to their partner's frame.
  let fireError: (error: Error) => void = () => {};
  const engine = new WorkerPsiEngine({
    postMessage: () => fireError(new Error("PSI worker exited with code 1")),
    setHandlers: ({ onError }) => {
      fireError = onError;
    },
    terminate: () => {},
  });
  const participant = joinerOver(engine);
  const [setup, response] = joinerMatchFrames();

  const failure = await rejection(
    participant.computeValueMatches(setup, response),
  );

  expect(failure?.message).toBe("PSI worker exited with code 1");
  expect(failure?.message).not.toMatch(/failed to decode/);
  expect(failure).not.toBeInstanceOf(ConnectionError);
});

test("dispose rejects pending calls and terminates the worker", async () => {
  let terminated = false;
  // A handle that never replies, so the call stays pending until dispose settles it.
  const handle: PsiWorkerHandle = {
    postMessage: () => {},
    setHandlers: () => {},
    terminate: () => {
      terminated = true;
    },
  };
  const engine = new WorkerPsiEngine(handle);

  const pending = engine.createClientRequest(["x"]);
  engine.dispose();

  await expect(pending).rejects.toThrow(/disposed/);
  expect(terminated).toBe(true);
  // A call after dispose fails fast rather than posting to a terminated worker.
  await expect(engine.createClientRequest(["y"])).rejects.toThrow(/disposed/);
});

test("a worker error fails every outstanding call", async () => {
  let fireError: (error: Error) => void = () => {};
  const handle: PsiWorkerHandle = {
    postMessage: () => {},
    setHandlers: ({ onError }) => {
      fireError = onError;
    },
    terminate: () => {},
  };
  const engine = new WorkerPsiEngine(handle);

  const pending = engine.createServerSetup(["a", "b"]);
  fireError(new Error("worker exited unexpectedly"));

  await expect(pending).rejects.toThrow(/worker exited unexpectedly/);
});

test("a fault that is not an Error keeps the original value as its cause", async () => {
  // onError is typed for an Error, so only a JavaScript caller reaches the
  // coercion. What it produces must still hold the value it was given: String()
  // alone renders most objects "[object Object]" and loses the fault entirely.
  let fireError: (error: Error) => void = () => {};
  const handle: PsiWorkerHandle = {
    postMessage: () => {},
    setHandlers: ({ onError }) => {
      fireError = onError;
    },
    terminate: () => {},
  };
  const engine = new WorkerPsiEngine(handle);

  const pending = engine.createServerSetup(["a"]);
  const raw = { code: "ERR_WORKER_OUT_OF_MEMORY" };
  (fireError as (error: unknown) => void)(raw);

  const failure = await rejection(pending);
  expect(failure?.message).toBe("[object Object]");
  expect(failure?.cause).toBe(raw);
  expect(isPsiLibraryFailure(failure)).toBe(false);
});

test("a call after a worker error fails fast with the crash cause", async () => {
  let fireError: (error: Error) => void = () => {};
  const handle: PsiWorkerHandle = {
    postMessage: () => {},
    setHandlers: ({ onError }) => {
      fireError = onError;
    },
    terminate: () => {},
  };
  const engine = new WorkerPsiEngine(handle);

  fireError(new Error("worker exited unexpectedly"));

  // A fresh call must reject immediately with the crash cause, not hang waiting
  // for a reply from the dead worker.
  await expect(engine.createServerSetup(["a"])).rejects.toThrow(
    /worker exited unexpectedly/,
  );
});

test("a second concurrent call is rejected as a lockstep violation", async () => {
  const handle: PsiWorkerHandle = {
    // Never replies, so the first request stays in flight.
    postMessage: () => {},
    setHandlers: () => {},
    terminate: () => {},
  };
  const engine = new WorkerPsiEngine(handle);

  void engine.createServerSetup(["a"]);
  const failure = await rejection(engine.createClientRequest(["b"]));

  expect(failure?.message).toMatch(/lockstep/);
  // A caller bug on this side, so the frame boundary above states it rather
  // than re-labeling it a decode failure.
  expect(isPsiLibraryFailure(failure)).toBe(false);
});

test("a worker serves its engine options: a match fed in pieces equals the in-process one", async () => {
  const values = Array.from({ length: 200 }, (_, index) => `v-${index}`);
  const joinerValues = values.map((value, index) =>
    index % 2 === 0 ? value : `joiner-only-${index}`,
  );
  const starter = new InProcessPsiEngine(
    psiLibrary,
    "starter",
    "starter",
    "identifier-revealing",
  );
  const pieced = inProcessWorkerEngine("joiner", "pieced", {
    chunkElements: 40,
  });
  const whole = new InProcessPsiEngine(
    psiLibrary,
    "joiner",
    "whole",
    "identifier-revealing",
  );
  const ticks: Array<number> = [];
  pieced.observeProcessedElements((processed) => ticks.push(processed));
  try {
    const { setup } = await starter.createServerSetup(values);
    const match = async (joiner: PsiEngine) => {
      const response = await starter.processClientRequest(
        await joiner.createClientRequest(joinerValues),
      );
      await joiner.receiveServerSetup(setup);
      ticks.length = 0;
      return joiner.computeAssociationTable(response);
    };
    const expected = await match(whole);
    expect(expected[0]).toHaveLength(100);
    expect(await match(pieced)).toStrictEqual(expected);
    expect(ticks).toStrictEqual([40, 80, 120, 160]);
  } finally {
    starter.dispose();
    pieced.dispose();
    whole.dispose();
  }
});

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

describe("the buffers that move between the host and the worker", () => {
  test("the caller's values are left as they were, so the same list can be masked again", async () => {
    const engine = inProcessWorkerEngine("joiner", "receiver");
    const values = ["a", "\u00e9", "c"];
    try {
      const first = await engine.createClientRequest(values);
      expect(values).toEqual(["a", "\u00e9", "c"]);
      expect(await engine.createClientRequest(values)).toEqual(first);
    } finally {
      engine.dispose();
    }
  });

  // A frame handed over twice, as a retry of the call would: its buffer has
  // moved, and the worker must not mask the empty view left behind.
  test("a refused transfer fails its call alone, and the next call and the stop still run", async () => {
    const joiner = inProcessWorkerEngine("joiner", "receiver");
    const starter = inProcessWorkerEngine("starter", "sender");
    try {
      const request = await joiner.createClientRequest(["a", "b"]);
      const again = Uint8Array.from(request);
      const handOver = (bytes: Uint8Array) =>
        starter.processClientRequest(bytes, undefined, undefined, {
          transfer: true,
        });
      const response = await handOver(request);
      expect(request.byteLength).toBe(0);
      await expect(handOver(request)).rejects.toMatchObject({
        name: "DataCloneError",
      });
      expect(starter.stopInFlight()).toBe(false);
      expect(await handOver(again)).toEqual(response);
    } finally {
      joiner.dispose();
      starter.dispose();
    }
  });

  test("a call the worker fails leaves the engine and the caller's values usable", async () => {
    const starter = inProcessWorkerEngine("starter", "sender");
    const values = ["a", "b"];
    try {
      const { setup } = await starter.createServerSetup(values);
      await expect(
        starter.processClientRequest(
          new Uint8Array(PSI_ELEMENT_BYTES),
          undefined,
          undefined,
          { transfer: true },
        ),
      ).rejects.toSatisfy(isPsiLibraryFailure);
      expect((await starter.createServerSetup(values)).setup).toEqual(setup);
    } finally {
      starter.dispose();
    }
  });

  // `result` posted by a worker over an engine that answers with it, and the
  // buffers listed to move.
  async function postedResult(
    result: unknown,
  ): Promise<ReadonlyArray<ArrayBuffer>> {
    const lists: Array<ReadonlyArray<ArrayBuffer>> = [];
    const dispatch = servePsiEngine(
      {
        completeServerSetup: () => Promise.resolve(result),
      } as unknown as PsiEngine,
      (_response, transfer) => lists.push(transfer),
    );
    dispatch({ id: 0, body: { method: "completeServerSetup" } });
    await expect.poll(() => lists).toHaveLength(1);
    return lists[0]!;
  }

  test("a result moves in each buffer it fills, and is copied where it shares one", async () => {
    const setup = new Uint8Array(8);
    const indexTable = new Int32Array(2);
    expect(await postedResult(setup)).toEqual([setup.buffer]);
    const both = await postedResult({ setup, indexTable });
    expect(both).toHaveLength(2);
    expect(both[0]).toBe(setup.buffer);
    expect(both[1]).toBe(indexTable.buffer);
    expect(await postedResult({ setup, permutation: [1, 0] })).toEqual([
      setup.buffer,
    ]);
    expect(await postedResult(setup.subarray(0, 4))).toEqual([]);
    expect(await postedResult([[1], [2]])).toEqual([]);
    expect(await postedResult(3)).toEqual([]);
    expect(await postedResult(undefined)).toEqual([]);
  });
});

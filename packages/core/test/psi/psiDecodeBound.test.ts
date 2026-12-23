import { afterEach, describe, expect, test, vi } from "vitest";
import PSI from "@openmined/psi.js";

import { MAX_FRAME_SIZE_BYTES } from "../../src/connection/frameSize.ts";
import { PSI_ELEMENT_BYTES } from "../../src/internal/connection/psiElementScan.ts";
import { ProtocolRefusalError } from "@alcove/errors/errors";
import {
  prepareForExchange,
  type PreparedExchange,
} from "../../src/exchange.ts";
import { PSIParticipant } from "../../src/psi/participant.ts";
import {
  InProcessPsiEngine,
  type PsiEngine,
  type PsiEngineMode,
} from "../../src/psi/psiEngine.ts";
import { loadNativeAddonOrSkip } from "../utils/nativeAddon.ts";
import { phaseResult, runPsiPhasePair } from "../utils/psiPhasePair.ts";
import { UNBOUNDED_PSI_ELEMENTS } from "../utils/psiElementBounds.ts";

import type { PackedEngine } from "@openmined/psi.js/packed";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { PsiElementBounds } from "../../src/internal/psi/singlePassSizing.ts";

// A partner's PSI setup, request and response must each be a whole number of
// PSI_ELEMENT_BYTES-byte elements, on every channel and strategy, and one
// that is not is refused before any byte of it reaches the engine.

afterEach(() => {
  vi.restoreAllMocks();
});

const psiLibrary = await PSI();

const SERVER_VALUES = ["Alice", "Bob", "Carol", "David", "Erin", "Frank"];
const CLIENT_VALUES = ["Carol", "Erin", "Gus", "Hana", "Ivan", "Jo"];

function participant(
  role: "starter" | "joiner",
  elementBounds: PsiElementBounds = UNBOUNDED_PSI_ELEMENTS,
): PSIParticipant {
  return new PSIParticipant(
    role === "starter" ? "server" : "client",
    psiLibrary,
    { role, verbose: -1 },
    elementBounds,
  );
}

// A set of `count` two-byte elements, distinct and ascending: for the counts
// used here, never a whole number of PSI_ELEMENT_BYTES-byte elements.
function shortElements(count: number): Uint8Array {
  const set = new Uint8Array(2 * count);
  for (let index = 0; index < count; index += 1) set[2 * index + 1] = index + 1;
  return set;
}

// A real round: the sender's setup, the receiver's request and the sender's
// response to it, each built by `library`.
async function honestRound(library: PackedEngine = psiLibrary): Promise<{
  setup: Uint8Array;
  request: Uint8Array;
  response: Uint8Array;
}> {
  const sender = new InProcessPsiEngine(
    library,
    "starter",
    "sender",
    "identifier-revealing",
  );
  const receiver = new InProcessPsiEngine(
    library,
    "joiner",
    "receiver",
    "identifier-revealing",
  );
  try {
    const { setup } = await sender.createServerSetup(SERVER_VALUES);
    const request = await receiver.createClientRequest(CLIENT_VALUES);
    const response = await sender.processClientRequest(request);
    return { setup, request, response };
  } finally {
    sender.dispose();
    receiver.dispose();
  }
}

// A round `library` builds holds one PSI_ELEMENT_BYTES-byte compressed point
// a value, and nothing else.
async function expectElementsOfOneLength(library: PackedEngine): Promise<void> {
  const { setup, request, response } = await honestRound(library);
  const expectPoints = (set: Uint8Array, count: number) => {
    expect(set.byteLength).toBe(count * PSI_ELEMENT_BYTES);
    for (let at = 0; at < set.byteLength; at += PSI_ELEMENT_BYTES)
      expect([0x02, 0x03]).toContain(set[at]);
  };
  expectPoints(setup, SERVER_VALUES.length);
  expectPoints(request, CLIENT_VALUES.length);
  expectPoints(response, CLIENT_VALUES.length);
}

const nativeLibrary = await loadNativeAddonOrSkip();

describe("the element length", () => {
  for (const [backend, library] of [
    ["wasm", psiLibrary],
    ["native", nativeLibrary],
  ] as const)
    test.skipIf(library === undefined)(
      `every element of a real setup, request and response is PSI_ELEMENT_BYTES long (${backend})`,
      async () => {
        await expectElementsOfOneLength(library!);
      },
    );

  test("a request not a whole number of elements is refused before it reaches the engine", async () => {
    const sender = participant("starter");
    const allocate = vi.spyOn(psiLibrary, "allocateBytes");
    const refusal = sender.processClientRequest(shortElements(64));
    await expect(refusal).rejects.toThrow(
      /malformed inbound PSI request frame/,
    );
    await expect(refusal).rejects.toBeInstanceOf(ProtocolRefusalError);
    expect(allocate).not.toHaveBeenCalled();
  });

  test.each([
    ["one byte short", -1, /malformed inbound PSI response frame/],
    [
      "one byte long",
      1,
      /inbound PSI response is \d+ bytes, over the \d+ bytes of the request this party sent/,
    ],
  ])(
    "a setup and a response %s of whole elements are refused as malformed",
    async (_label, change, responseRefusal) => {
      const { setup, response } = await honestRound();
      const resized = (set: Uint8Array) => {
        const out = new Uint8Array(set.byteLength + change);
        out.set(set.subarray(0, Math.min(set.byteLength, out.byteLength)));
        return out;
      };

      const receiver = participant("joiner");
      await receiver.createClientRequest(CLIENT_VALUES);
      const setupRefusal = receiver.computeValueMatches(
        resized(setup),
        response,
      );
      await expect(setupRefusal).rejects.toThrow(
        /malformed inbound PSI serverSetup frame/,
      );
      await expect(setupRefusal).rejects.toBeInstanceOf(ProtocolRefusalError);

      const second = participant("joiner");
      await second.createClientRequest(CLIENT_VALUES);
      await expect(
        second.computeValueMatches(setup, resized(response)),
      ).rejects.toThrow(responseRefusal);
    },
  );

  test("an honest round matches", async () => {
    const sender = participant("starter");
    const receiver = participant("joiner");
    try {
      const { setup } = await sender.createServerSetup(SERVER_VALUES);
      const request = await receiver.createClientRequest(CLIENT_VALUES);
      const response = await sender.processClientRequest(request);
      const [local, partner] = await receiver.computeValueMatches(
        setup,
        response,
      );
      expect(local.map((index) => CLIENT_VALUES[index]).sort()).toEqual([
        "Carol",
        "Erin",
      ]);
      expect(partner).toHaveLength(2);
    } finally {
      sender.dispose();
      receiver.dispose();
    }
  });
});

// --- Every channel and strategy -------------------------------------------------

const TERMS: LinkageTerms = {
  version: "1.0.0",
  date: "2026-11-03",
  algorithm: "psi",
  linkageStrategy: "single-pass",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [
    { name: "first_name", type: "first_name" },
    { name: "last_name", type: "last_name" },
  ],
  linkageKeys: [
    {
      name: "FN + LN",
      elements: [{ field: "first_name" }, { field: "last_name" }],
    },
  ],
};

const STRATEGIES: Array<[string, LinkageTerms]> = [
  ["single-pass", TERMS],
  ["the cascade", { ...TERMS, linkageStrategy: "cascade" }],
  ["count-only", { ...TERMS, algorithm: "psi-c", linkageStrategy: "cascade" }],
];
const CHANNELS: Array<[string, number | undefined]> = [
  ["file-sync", MAX_FRAME_SIZE_BYTES],
  ["another channel", undefined],
];

const COLUMNS = ["first_name", "last_name"];
const person = (first_name: string, last_name: string) => ({
  first_name,
  last_name,
});

function preparedParty(
  identity: string,
  rows: Array<Record<string, string>>,
): PreparedExchange {
  return prepareForExchange(
    { linkageTerms: { ...TERMS, linkageStrategy: "cascade", identity } },
    identity,
    rows,
    COLUMNS,
  );
}

const RECEIVER = preparedParty("Receiver Co", [
  person("Ann", "Moss"),
  person("Cal", "Hart"),
  person("Eve", "Lund"),
]);
const SENDER = preparedParty("Sender Co", [
  person("Ann", "Moss"),
  person("Ben", "Moss"),
  person("Eve", "Lund"),
  person("Fay", "Ross"),
]);

// The message one engine operation builds, rewritten to hold elements of two
// bytes, so not a whole number of elements: the receiver's request, the
// sender's setup, or its response.
type Rewritten = "request" | "setup" | "response";

// Each party's in-process engine, the `rewritten` message replaced, and
// every engine call recorded.
function hostileEngines(rewritten: Rewritten, calls: Array<string>) {
  return (
    role: "starter" | "joiner",
    id: string,
    mode: PsiEngineMode,
  ): PsiEngine => {
    const engine = new InProcessPsiEngine(psiLibrary, role, id, mode);
    return new Proxy(engine, {
      get(target, property) {
        const member: unknown = Reflect.get(target, property, target);
        if (typeof member !== "function") return member;
        return async (...args: Array<unknown>) => {
          calls.push(`${role} ${String(property)}`);
          const result: unknown = await (
            member as (...a: Array<unknown>) => unknown
          ).apply(target, args);
          if (rewritten === "request" && property === "createClientRequest")
            return shortElements((args[0] as ReadonlyArray<string>).length);
          if (rewritten === "setup" && property === "createServerSetup")
            return {
              ...(result as object),
              setup: shortElements((args[0] as ReadonlyArray<string>).length),
            };
          if (rewritten === "response" && property === "processClientRequest")
            return shortElements(1);
          return result;
        };
      },
    });
  };
}

describe.each(CHANNELS)("over %s", (_channel, fileSyncFrameBound) => {
  test.each(STRATEGIES)(
    "%s matches an honest partner",
    async (_strategy, terms) => {
      const outcome = await runPsiPhasePair(
        psiLibrary,
        terms,
        RECEIVER,
        SENDER,
        undefined,
        fileSyncFrameBound,
      );
      const result = phaseResult(outcome.receiver);
      expect(
        result.associationTable?.[0].length ?? result.intersectionCount,
      ).toBe(2);
    },
  );

  test.each(STRATEGIES)(
    "%s refuses a request not a whole number of elements before it is sent",
    async (_strategy, terms) => {
      const calls: Array<string> = [];
      const outcome = await runPsiPhasePair(
        psiLibrary,
        terms,
        RECEIVER,
        SENDER,
        hostileEngines("request", calls),
        fileSyncFrameBound,
      );
      expect(() => phaseResult(outcome.receiver)).toThrow(
        `is not a whole number of ${String(PSI_ELEMENT_BYTES)}-byte elements`,
      );
      expect(calls).not.toContain("starter processClientRequest");
    },
  );

  test.each(STRATEGIES.slice(0, 2))(
    "%s refuses a setup not a whole number of elements before the engine takes it",
    async (_strategy, terms) => {
      const calls: Array<string> = [];
      const outcome = await runPsiPhasePair(
        psiLibrary,
        terms,
        RECEIVER,
        SENDER,
        hostileEngines("setup", calls),
        fileSyncFrameBound,
      );
      expect(() => phaseResult(outcome.receiver)).toThrow(
        /malformed inbound PSI serverSetup frame/,
      );
      expect(
        calls.filter((call) =>
          /^joiner (receive|complete)ServerSetup/.test(call),
        ),
      ).toEqual([]);
    },
  );

  test.each(STRATEGIES.slice(0, 2))(
    "%s refuses a response not a whole number of elements before the engine matches it",
    async (_strategy, terms) => {
      const calls: Array<string> = [];
      const outcome = await runPsiPhasePair(
        psiLibrary,
        terms,
        RECEIVER,
        SENDER,
        hostileEngines("response", calls),
        fileSyncFrameBound,
      );
      expect(() => phaseResult(outcome.receiver)).toThrow(
        /malformed inbound PSI response frame/,
      );
      expect(calls).not.toContain("joiner computeAssociationTable");
    },
  );
});

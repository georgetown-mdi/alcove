import { afterEach, describe, expect, test, vi } from "vitest";
import PSI from "@openmined/psi.js";

import { MAX_FRAME_SIZE_BYTES } from "@alcove/connection/frameSize";
import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";

import { prepareForExchange, type PreparedExchange } from "../src/exchange.ts";

import {
  InProcessPsiEngine,
  type PsiEngine,
  type PsiEngineMode,
} from "@alcove/psi/psiEngine";

import { phaseResult, runPsiPhasePair } from "./psiPhasePair.ts";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// A partner's PSI setup, request and response must each be a whole number of
// PSI_ELEMENT_BYTES-byte elements, on every channel and strategy, and one
// that is not is refused before any byte of it reaches the engine.

afterEach(() => {
  vi.restoreAllMocks();
});

const psiLibrary = await PSI();

// A set of `count` two-byte elements, distinct and ascending: for the counts
// used here, never a whole number of PSI_ELEMENT_BYTES-byte elements.
function shortElements(count: number): Uint8Array {
  const set = new Uint8Array(2 * count);
  for (let index = 0; index < count; index += 1) set[2 * index + 1] = index + 1;
  return set;
}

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

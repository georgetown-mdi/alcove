import { beforeAll, describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";
import type { PackedEngine } from "@openmined/psi.js/packed";

import type { LinkageKey } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  StandardizedDataset,
  StandardizedField,
  StandardizedKeyIterable,
} from "@alcove/standardization/standardization";
import { psiTestKey } from "../src/testing/fixedKeyPsiLibrary.ts";
import { loadNativeAddonOrSkip } from "@alcove/testkit/nativeAddon";
import {
  maskedSet,
  referenceAssociationTable,
  referenceSetup,
  reMaskedSet,
} from "../src/testing/packedPsiReference.ts";

// A row holding a lone surrogate is read through the production key pipeline,
// and the key strings it yields go to the WebAssembly and the N-API bindings
// unchanged. The two must produce the same bytes for them, which they do only
// while the pipeline hands them well-formed strings.

const SERVER_KEY = psiTestKey(0x11);
const CLIENT_KEY = psiTestKey(0x22);

const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

// `substring` counts code units from 1, so on "a<astral>b<astral>c" the first
// slice ends on the high half of the first astral character and the second is
// the high half of the other: each is a lone surrogate, and no concatenation of
// the two forms a pair.
const key: LinkageKey = {
  name: "HEAD+TAIL",
  elements: [
    {
      field: "head",
      transform: [{ function: "substring", params: { start: 1, length: 2 } }],
    },
    {
      field: "tail",
      transform: [{ function: "substring", params: { start: 5, length: 1 } }],
    },
  ],
};

const keyStringsOf = (rows: Array<Record<string, string>>): string[] => {
  const dataset = new StandardizedDataset(
    [
      new StandardizedField("head", "HEAD", [], rows),
      new StandardizedField("tail", "TAIL", [], rows),
    ],
    [key],
  );
  return Array.from(
    new StandardizedKeyIterable(key, dataset, rows.length),
    (candidates) => {
      expect(typeof candidates).toBe("string");
      return candidates as string;
    },
  );
};

interface EngineRun {
  setupHex: string;
  requestHex: string;
  responseHex: string;
  associationTable: number[][];
}

const runOn = (
  psi: PackedEngine,
  serverStrings: string[],
  clientStrings: string[],
): EngineRun => {
  const { setup } = referenceSetup(psi, SERVER_KEY, serverStrings);
  const request = maskedSet(psi, CLIENT_KEY, clientStrings);
  const response = reMaskedSet(psi, SERVER_KEY, request);
  return {
    setupHex: toHex(setup),
    requestHex: toHex(request),
    responseHex: toHex(response),
    associationTable: referenceAssociationTable(
      psi,
      CLIENT_KEY,
      setup,
      response,
    ),
  };
};

describe("key strings built from a row with a lone surrogate", () => {
  let wasm: PackedEngine;
  let native: PackedEngine | undefined;

  beforeAll(async () => {
    wasm = await PSI();
    native = await loadNativeAddonOrSkip();
  });

  test("encode to the same elements in both bindings", (ctx) => {
    if (!native) {
      ctx.skip();
      return;
    }
    const astral = "a\u{1F600}b\u{1F600}c";
    const serverStrings = keyStringsOf([
      { HEAD: astral, TAIL: astral },
      { HEAD: "plain", TAIL: "plain" },
    ]);
    const clientStrings = keyStringsOf([
      { HEAD: astral, TAIL: astral },
      { HEAD: "other", TAIL: "other" },
    ]);

    const onWasm = runOn(wasm, serverStrings, clientStrings);
    const onNative = runOn(native, serverStrings, clientStrings);

    expect(onWasm.setupHex).toBe(onNative.setupHex);
    expect(onWasm.requestHex).toBe(onNative.requestHex);
    expect(onWasm.responseHex).toBe(onNative.responseHex);
    expect(onWasm.associationTable).toEqual(onNative.associationTable);
    expect(serverStrings[0]).toBe("a\ufffd\ufffd");
    // Only the first client row, which equals a server row, intersects.
    expect(onNative.associationTable[0]).toEqual([0]);
    expect(onNative.associationTable[1]).toHaveLength(1);
  });
});

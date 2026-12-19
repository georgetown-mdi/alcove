import { readFileSync } from "node:fs";

import { beforeAll, describe, expect, test } from "vitest";

import type { PSILibrary } from "@openmined/psi.js/implementation/psi.d.ts";

import { loadNativeAddonOrSkip } from "../utils/nativeAddon";

import { replaceLoneSurrogates } from "../../src/utils/wellFormedString";

// Native-addon counterpart to psiEngineWireVectors.test.ts: the native N-API
// backend must reproduce the bytes in psi-engine-wire-vectors.json for the four
// operations, byte-for-byte with the WASM build (same private-join-and-compute
// P-256 curve and wire format). The addon ships as a prebuilt binary for only
// some platforms, so this suite skips where none exists; CI runs it on the
// platforms it builds.

interface WireVectors {
  revealIntersection: boolean;
  createSetupMessage: { fpr: number; numClientInputs: number };
  serverKeyHex: string;
  clientKeyHex: string;
  serverInputs: string[];
  clientInputs: string[];
  setupMessageHex: string;
  sortingPermutation: number[];
  requestHex: string;
  responseHex: string;
  associationTable: number[][];
  loneSurrogate: {
    serverInputs: string[];
    clientInputs: string[];
    setupMessageHex: string;
    sortingPermutation: number[];
    requestHex: string;
    responseHex: string;
    associationTable: number[][];
  };
}

const vectors: WireVectors = JSON.parse(
  readFileSync(
    new URL("../vectors/psi-engine-wire-vectors.json", import.meta.url),
    "utf-8",
  ),
);

const toHex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");
const keyBytes = (hex: string): Uint8Array =>
  Uint8Array.from(Buffer.from(hex, "hex"));

describe("PSI native addon wire vectors", () => {
  let psi: PSILibrary | undefined;

  beforeAll(async () => {
    // undefined when no prebuild ships for this platform (skip); a broken addon
    // throws through and fails the suite rather than skipping silently.
    psi = await loadNativeAddonOrSkip();
  });

  test("the native addon reproduces the committed known-answer bytes", (ctx) => {
    if (!psi) {
      ctx.skip();
      return;
    }

    const server = psi.server!.createFromKey(
      keyBytes(vectors.serverKeyHex),
      vectors.revealIntersection,
    );
    const client = psi.client!.createFromKey(
      keyBytes(vectors.clientKeyHex),
      vectors.revealIntersection,
    );

    try {
      const sortingPermutation: number[] = [];
      const setup = server.createSetupMessage(
        vectors.createSetupMessage.fpr,
        vectors.createSetupMessage.numClientInputs,
        vectors.serverInputs,
        psi.dataStructure.Raw,
        sortingPermutation,
      );
      expect(toHex(setup.serializeBinary())).toBe(vectors.setupMessageHex);
      expect(sortingPermutation).toEqual(vectors.sortingPermutation);

      const request = client.createRequest(vectors.clientInputs);
      expect(toHex(request.serializeBinary())).toBe(vectors.requestHex);

      const response = server.processRequest(request);
      expect(toHex(response.serializeBinary())).toBe(vectors.responseHex);

      const associationTable = client.getAssociationTable(setup, response);
      expect(associationTable.map((row) => [...row])).toEqual(
        vectors.associationTable,
      );
    } finally {
      server.delete();
      client.delete();
    }
  });

  // Binding parity on well-formed input: the inputs are the replaced strings, and
  // the expected bytes are the generator's. Where the replacement happens is
  // pinned by loneSurrogateKeyStringsEndToEnd.test.ts, not here.
  test("the native addon reproduces the committed bytes for the replaced key strings", (ctx) => {
    if (!psi) {
      ctx.skip();
      return;
    }

    const loneSurrogate = vectors.loneSurrogate;
    const server = psi.server!.createFromKey(
      keyBytes(vectors.serverKeyHex),
      vectors.revealIntersection,
    );
    const client = psi.client!.createFromKey(
      keyBytes(vectors.clientKeyHex),
      vectors.revealIntersection,
    );

    try {
      const sortingPermutation: number[] = [];
      const setup = server.createSetupMessage(
        vectors.createSetupMessage.fpr,
        vectors.createSetupMessage.numClientInputs,
        loneSurrogate.serverInputs.map(replaceLoneSurrogates),
        psi.dataStructure.Raw,
        sortingPermutation,
      );
      expect(toHex(setup.serializeBinary())).toBe(
        loneSurrogate.setupMessageHex,
      );
      expect(sortingPermutation).toEqual(loneSurrogate.sortingPermutation);

      const request = client.createRequest(
        loneSurrogate.clientInputs.map(replaceLoneSurrogates),
      );
      expect(toHex(request.serializeBinary())).toBe(loneSurrogate.requestHex);

      const response = server.processRequest(request);
      expect(toHex(response.serializeBinary())).toBe(loneSurrogate.responseHex);

      const associationTable = client.getAssociationTable(setup, response);
      expect(associationTable.map((row) => [...row])).toEqual(
        loneSurrogate.associationTable,
      );
    } finally {
      server.delete();
      client.delete();
    }
  });
});

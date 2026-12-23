import { beforeAll, describe, expect, test } from "vitest";

import PSI from "@openmined/psi.js";
import type { PackedEngine } from "@openmined/psi.js/packed";

import { PSI_ELEMENT_BYTES } from "../../src/internal/connection/psiElementScan.ts";
import { PROTOCOL_VERSION } from "../../src/versionHello.ts";
import { expectWireVectorSet, WIRE_VECTORS } from "../utils/wireVectors.ts";

// Byte-for-byte interop anchor between the engine's backends: Alcove's engine
// over the vendored WebAssembly build must reproduce the bytes in
// psi-engine-wire-vectors.json, so an engine re-vendor that changes them fails
// here. psiEngineWireVectorsNative.test.ts holds the native addon to the same
// bytes. Regenerate via generate-psi-engine-wire-vectors.mjs. The resolved
// intersection and association KATs live elsewhere.

describe("PSI engine wire vectors", () => {
  let psi: PackedEngine;

  beforeAll(async () => {
    psi = await PSI();
  });

  test("the file pins this build's protocol version and element size", () => {
    expect(WIRE_VECTORS.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(WIRE_VECTORS.pointBytes).toBe(PSI_ELEMENT_BYTES);
    for (const set of [WIRE_VECTORS, WIRE_VECTORS.loneSurrogate]) {
      expect(set.setupHex.length / 2).toBe(
        set.serverInputs.length * PSI_ELEMENT_BYTES,
      );
      expect(set.requestHex.length / 2).toBe(
        set.clientInputs.length * PSI_ELEMENT_BYTES,
      );
      expect(set.responseHex.length).toBe(set.requestHex.length);
    }
  });

  test("the WASM engine reproduces the committed known-answer bytes", async () => {
    await expectWireVectorSet(psi, WIRE_VECTORS);
  });

  // Binding parity on well-formed input: the inputs are replaced before the
  // engine, and the expected bytes are the generator's. Where the replacement
  // happens is pinned by loneSurrogateKeyStringsEndToEnd.test.ts, not here.
  test("the WASM engine reproduces the committed bytes for the replaced key strings", async () => {
    await expectWireVectorSet(psi, WIRE_VECTORS.loneSurrogate);
  });
});

import { beforeAll, describe, test } from "vitest";

import type { PackedEngine } from "@openmined/psi.js/packed";

import { loadNativeAddonOrSkip } from "../utils/nativeAddon.ts";
import { expectWireVectorSet, WIRE_VECTORS } from "../utils/wireVectors.ts";

// Native-addon counterpart to psiEngineWireVectors.test.ts: Alcove's engine
// over the native N-API backend must reproduce the bytes in
// psi-engine-wire-vectors.json, byte-for-byte with the WASM build. The addon
// ships as a prebuilt binary for only some platforms, so this suite skips
// where none exists; CI runs it on the platforms it builds.

describe("PSI native addon wire vectors", () => {
  let psi: PackedEngine | undefined;

  beforeAll(async () => {
    // undefined when no prebuild ships for this platform (skip); a broken addon
    // throws through and fails the suite rather than skipping silently.
    psi = await loadNativeAddonOrSkip();
  });

  test("the native addon reproduces the committed known-answer bytes", async (ctx) => {
    if (!psi) {
      ctx.skip();
      return;
    }
    await expectWireVectorSet(psi, WIRE_VECTORS);
  });

  test("the native addon reproduces the committed bytes for the replaced key strings", async (ctx) => {
    if (!psi) {
      ctx.skip();
      return;
    }
    await expectWireVectorSet(psi, WIRE_VECTORS.loneSurrogate);
  });
});

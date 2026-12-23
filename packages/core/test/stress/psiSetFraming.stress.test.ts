import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { MAX_PSI_DECODE_ELEMENTS } from "../../src/connection/frameSize.ts";
import { PSI_ENGINE_SUITE } from "../../src/psi/psiEngine.ts";
import {
  PSI_ENCODED_ELEMENT_BYTES,
  PSI_SET_MAX_FRAMING_BYTES,
} from "../../src/connection/webrtcOutboundBound.ts";
import { psiTestKey } from "../utils/fixedKeyPsiLibrary.ts";
import { maskedSet } from "../utils/packedPsiReference.ts";

// The framing a PSI set adds to its elements, at the largest set any sender
// sends: a server setup of the per-set maximum, sorted by the engine as the
// shipped setup is, over copies of one masked point so no masking runs. About
// 900 MB of engine memory, which is why it is the opt-in tier.

test("a setup of the per-set maximum adds the most framing a set adds", async () => {
  const psi = await PSI();
  const values = MAX_PSI_DECODE_ELEMENTS;
  const point = maskedSet(psi, psiTestKey(0x11), ["value"]);
  const points = psi.allocateBytes(values * point.byteLength);
  const permutation = psi.allocateIndices(values);
  try {
    const view = points.view();
    for (let index = 0; index < values; index += 1)
      view.set(point, index * point.byteLength);
    psi.sortPoints(PSI_ENGINE_SUITE, points, permutation);
    expect(points.view().byteLength - values * PSI_ENCODED_ELEMENT_BYTES).toBe(
      PSI_SET_MAX_FRAMING_BYTES,
    );
  } finally {
    points.free();
    permutation.free();
  }
}, 300_000);

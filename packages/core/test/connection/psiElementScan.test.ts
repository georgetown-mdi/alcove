import { expect, test } from "vitest";

import {
  PSI_ELEMENT_BYTES,
  psiSetElementCount,
} from "../../src/internal/connection/psiElementScan.ts";

test("a set of whole elements counts its elements, an empty set none", () => {
  for (const count of [0, 1, 2, 1000])
    expect(psiSetElementCount(count * PSI_ELEMENT_BYTES)).toBe(count);
});

test("a set that is not a whole number of elements is refused", () => {
  for (const byteLength of [
    1,
    PSI_ELEMENT_BYTES - 1,
    PSI_ELEMENT_BYTES + 1,
    3 * PSI_ELEMENT_BYTES - 1,
  ])
    expect(() => psiSetElementCount(byteLength)).toThrow(
      `a PSI set of ${String(byteLength)} bytes is not a whole number of ${String(PSI_ELEMENT_BYTES)}-byte elements`,
    );
});

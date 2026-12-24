import { expect, test } from "vitest";

import {
  MAX_FRAME_SIZE_BYTES,
  MAX_PSI_DECODE_ELEMENTS,
  MAX_RECORD_COUNT,
  recordCountField,
} from "../src/frameSize.ts";

import { PSI_ENCODED_ELEMENT_BYTES } from "../src/webrtcOutboundBound.ts";
import { MAX_LINKAGE_ENTRIES } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  MAX_EFFECTIVE_KEY_COUNT,
  MAX_KEY_CANDIDATE_WIDTH,
} from "@alcove/linkage-terms/fanOutFunctions";

test("effectiveKeyCount * recordCount stays an exact integer at the schema maxima", () => {
  const productAtMaxima = MAX_EFFECTIVE_KEY_COUNT * MAX_RECORD_COUNT;
  expect(productAtMaxima).toBeLessThanOrEqual(Number.MAX_SAFE_INTEGER);
  expect(Number.isSafeInteger(productAtMaxima)).toBe(true);
});

// The critical half of the same assumption: what keeps the product exact is
// that the ceiling binds the SUM of the per-key widths. Bounding each key at
// MAX_KEY_CANDIDATE_WIDTH and letting MAX_LINKAGE_ENTRIES of them stand would put
// the product past 2^53, so a change that re-keyed the ceiling onto the per-key
// width fails here rather than corrupting the gate silently.
test("bounding the per-key width alone would lose the exact product", () => {
  const perKeyCeilingSum = MAX_LINKAGE_ENTRIES * MAX_KEY_CANDIDATE_WIDTH;
  expect(perKeyCeilingSum).toBeGreaterThan(MAX_EFFECTIVE_KEY_COUNT);
  expect(Number.isSafeInteger(perKeyCeilingSum * MAX_RECORD_COUNT)).toBe(false);
});

test("recordCountField rejects a record count above the explicit bound at decode", () => {
  // The field rides the terms-exchange envelope (recordCount on termsMessage /
  // termsWithDecisionMessage); its bound is what keeps the cell-count gate exact.
  // At the bound: accepted.
  expect(recordCountField.safeParse(MAX_RECORD_COUNT).success).toBe(true);
  // One above the bound: a clean parse failure (a `too_big` issue), not a
  // silent pass that would feed the gate an inexact product. Over the wire this
  // is a `protocol` ConnectionError via receiveParsed.
  expect(recordCountField.safeParse(MAX_RECORD_COUNT + 1).success).toBe(false);
  // The prior `.int().nonnegative()` bounds still hold.
  expect(recordCountField.safeParse(-1).success).toBe(false);
  expect(recordCountField.safeParse(1.5).success).toBe(false);
});

// --- MAX_PSI_DECODE_ELEMENTS: the per-set maximum and its security props ----
// The absolute element ceiling (internal/connection/psiElementScan.ts is the enforcer) is
// the protocol's per-set maximum, a set being joined from parts rather than read
// as one frame. It rests on the numeric properties pinned here.

test("MAX_PSI_DECODE_ELEMENTS is 2^24 and admits a full frame's elements", () => {
  expect(MAX_PSI_DECODE_ELEMENTS).toBe(16_777_216);
  // At least the most elements one max-size frame holds, so a set that fits
  // one frame is never refused for its count.
  expect(MAX_PSI_DECODE_ELEMENTS).toBeGreaterThanOrEqual(
    Math.floor(MAX_FRAME_SIZE_BYTES / PSI_ENCODED_ELEMENT_BYTES),
  );
});

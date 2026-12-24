// Each PSI byte figure derived from the masking suite, held to its value
// today. A change to the suite turns red every figure it moves.
import { expect, test } from "vitest";

import { PSI_MASKING_SUITE } from "@alcove/connection/psiMaskingSuite";

import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_PSI_DECODE_ELEMENTS,
} from "@alcove/connection/frameSize";
import { psiSetByteBound } from "../../src/psi/psiSetParts.ts";
import {
  singlePassReplyByteCap,
  singlePassRequestByteCap,
} from "../../src/internal/psi/singlePassSizing.ts";

const suite = PSI_MASKING_SUITE;

test("the set byte bound is the encoded elements plus the set framing", () => {
  const derived = (elements: number) =>
    elements * suite.encodedElementBytes + suite.setMaxFramingBytes;
  expect(derived(MAX_PSI_DECODE_ELEMENTS)).toBe(822_083_584);
  expect(psiSetByteBound(MAX_PSI_DECODE_ELEMENTS)).toBe(
    derived(MAX_PSI_DECODE_ELEMENTS),
  );
  expect(derived(BROWSER_PSI_SET_MAX_ELEMENTS)).toBe(411_041_792);
  expect(psiSetByteBound(BROWSER_PSI_SET_MAX_ELEMENTS)).toBe(
    derived(BROWSER_PSI_SET_MAX_ELEMENTS),
  );
});

test("the single-pass request and reply caps weigh each value at the encoded element", () => {
  const slots = BROWSER_PSI_SET_MAX_ELEMENTS;
  const party = { effectiveKeyCount: 1, recordCount: slots };
  const requestCap =
    slots * suite.encodedElementBytes + suite.requestFramingBytes;
  expect(requestCap).toBe(411_041_792);
  expect(singlePassRequestByteCap(party)).toBe(requestCap);

  // A masked value is weighed at the encoded element plus 5 bytes, an index
  // word and a count prefix at 4 bytes each, plus 256 bytes of overhead.
  const maskedValueBytes = suite.encodedElementBytes + 5;
  expect(maskedValueBytes).toBe(54);
  const replyCap = (responseBytes: number) =>
    (maskedValueBytes + 4 + 4) * slots + responseBytes + 256;
  expect(replyCap(requestCap)).toBe(931_135_744);
  expect(singlePassReplyByteCap(1, party, party, requestCap)).toBe(
    replyCap(requestCap),
  );
  expect(replyCap(maskedValueBytes * slots)).toBe(973_078_784);
  expect(singlePassReplyByteCap(1, party, party)).toBe(
    replyCap(maskedValueBytes * slots),
  );
});

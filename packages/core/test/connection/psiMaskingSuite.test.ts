// Each PSI byte figure derived from the masking suite, held to its value
// today. A change to the suite turns red every figure it moves.
import { expect, test } from "vitest";

import { PSI_MASKING_SUITE } from "../../src/internal/connection/psiMaskingSuite.ts";
import { PSI_ELEMENT_BYTES } from "../../src/internal/connection/psiElementScan.ts";
import {
  PSI_ENCODED_ELEMENT_BYTES,
  PSI_REQUEST_FRAMING_BYTES,
  PSI_SET_MAX_FRAMING_BYTES,
} from "../../src/connection/webrtcOutboundBound.ts";
import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_PSI_DECODE_ELEMENTS,
  MAX_SINGLE_PASS_SET_ELEMENTS,
  MAX_UINT32,
} from "../../src/connection/frameSize.ts";
import { psiSetByteBound } from "../../src/psi/psiSetParts.ts";
import {
  singlePassReplyByteCap,
  singlePassRequestByteCap,
} from "../../src/internal/psi/singlePassSizing.ts";

const suite = PSI_MASKING_SUITE;

test("the masking suite is P-384 in packed sets", () => {
  expect(suite).toEqual({
    curve: "P-384",
    elementBytes: 49,
    encodedElementBytes: 49,
    setMaxFramingBytes: 0,
    requestFramingBytes: 0,
  });
  expect(Object.isFrozen(suite)).toBe(true);
});

test("the element constants are the suite's", () => {
  expect(PSI_ELEMENT_BYTES).toBe(suite.elementBytes);
  expect(PSI_ENCODED_ELEMENT_BYTES).toBe(suite.encodedElementBytes);
  expect(PSI_SET_MAX_FRAMING_BYTES).toBe(suite.setMaxFramingBytes);
  expect(PSI_REQUEST_FRAMING_BYTES).toBe(suite.requestFramingBytes);
});

test("the single-pass set ceiling is the most elements a uint32 setup length holds", () => {
  const derived = Math.floor(
    (MAX_UINT32 - suite.setMaxFramingBytes) / suite.encodedElementBytes,
  );
  expect(derived).toBe(87_652_393);
  expect(MAX_SINGLE_PASS_SET_ELEMENTS).toBe(derived);
  // The response, with no framing, fits its own uint32 length at that count.
  expect(derived * suite.encodedElementBytes).toBeLessThanOrEqual(MAX_UINT32);
});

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

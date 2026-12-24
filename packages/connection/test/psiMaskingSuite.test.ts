// Each PSI byte figure derived from the masking suite, held to its value
// today. A change to the suite turns red every figure it moves.
import { expect, test } from "vitest";

import { PSI_MASKING_SUITE } from "../src/psiMaskingSuite.ts";
import { PSI_ELEMENT_BYTES } from "../src/psiElementScan.ts";
import {
  PSI_ENCODED_ELEMENT_BYTES,
  PSI_REQUEST_FRAMING_BYTES,
  PSI_SET_MAX_FRAMING_BYTES,
} from "../src/webrtcOutboundBound.ts";
import { MAX_SINGLE_PASS_SET_ELEMENTS, MAX_UINT32 } from "../src/frameSize.ts";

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

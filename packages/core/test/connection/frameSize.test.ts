import { expect, test } from "vitest";

import { MAX_WEBRTC_FRAME_BYTES } from "@alcove/connection/binaryPackBounds";
import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_PSI_DECODE_ELEMENTS,
} from "@alcove/connection/frameSize";
import {
  psiElementBounds,
  singlePassReplyByteCap,
  singlePassRequestByteCap,
  singlePassIrreducibleReplyBytes,
  singlePassValueSlotCeiling,
} from "../../src/internal/psi/singlePassSizing.ts";
import {
  psiSetByteBound,
  psiSetPartPayloadBytes,
} from "../../src/psi/psiSetParts.ts";

// --- MAX_RECORD_COUNT: the slot-count gate's exact-product dependency -------
// The slot-count gate (singlePassDatasetExceedsCap) decides effectiveKeyCount
// * recordCount > its ceiling, and its precision argument holds
// only while that product is exact -- below 2^53. That once rested
// implicitly on the recordCount schema's `.int()` safe-integer ceiling;
// MAX_RECORD_COUNT makes it explicit. The check is against the EFFECTIVE key
// count (a declared width multiplies it), so a future raise of
// MAX_EFFECTIVE_KEY_COUNT or MAX_RECORD_COUNT that would cost the product
// precision fails here instead of silently corrupting the gate.

test("a single-pass value slot ceiling holds only where a browser is a party", () => {
  expect(
    singlePassValueSlotCeiling(
      MAX_PSI_DECODE_ELEMENTS,
      MAX_PSI_DECODE_ELEMENTS,
    ),
  ).toBeUndefined();
  expect(
    singlePassValueSlotCeiling(
      MAX_PSI_DECODE_ELEMENTS,
      BROWSER_PSI_SET_MAX_ELEMENTS,
    ),
  ).toBe(BROWSER_PSI_SET_MAX_ELEMENTS);
  expect(
    singlePassValueSlotCeiling(
      BROWSER_PSI_SET_MAX_ELEMENTS,
      MAX_PSI_DECODE_ELEMENTS,
    ),
  ).toBe(BROWSER_PSI_SET_MAX_ELEMENTS);
});

test("the irreducible reply is one index word per key and row of the sender", () => {
  expect(singlePassIrreducibleReplyBytes(25, 150_001)).toBe(15_000_100);
  // A count the fan-out factor divides may be that many fewer rows.
  expect(singlePassIrreducibleReplyBytes(25, 150_000)).toBe(750_000);
  expect(singlePassIrreducibleReplyBytes(25, 0)).toBe(0);
});

test("the worked exchange derives its reply cap", () => {
  expect(
    singlePassReplyByteCap(
      25,
      { effectiveKeyCount: 70, recordCount: 150_000 },
      { effectiveKeyCount: 70, recordCount: 5_000 },
    ),
  ).toBe(642_900_256);
});

test("the request cap is 49 bytes a value slot of the receiver", () => {
  expect(
    singlePassRequestByteCap({ effectiveKeyCount: 70, recordCount: 5_000 }),
  ).toBe(49 * 70 * 5_000);
});

test("the reply's response term is the request's bytes where they are given", () => {
  const sender = { effectiveKeyCount: 70, recordCount: 150_000 };
  const receiver = { effectiveKeyCount: 70, recordCount: 5_000 };
  const requestCap = singlePassRequestByteCap(receiver);
  // The worked figure docs/spec/SINGLE_PASS_CEILING.md states for the
  // limits over file-sync.
  expect(singlePassReplyByteCap(25, sender, receiver, requestCap)).toBe(
    641_150_256,
  );
  expect(641_150_256).toBe(642_900_256 - 54 * 70 * 5_000 + requestCap);
  expect(singlePassReplyByteCap(25, sender, receiver, 37)).toBe(
    642_900_256 - 54 * 70 * 5_000 + 37,
  );
});

// --- psiElementBounds: authenticated per-message decode-boundary caps --------
// Both parties derive identical bounds from the two exchanged record counts and
// the two declared effective key counts. The setup holds the sender's set; the
// request holds the receiver's. A response is held to the request this
// party sent instead (psiParticipant.test.ts).

test("psiElementBounds maps each message kind to the relevant party's value slots", () => {
  const bounds = psiElementBounds(
    { effectiveKeyCount: 3, recordCount: 10 },
    { effectiveKeyCount: 3, recordCount: 7 },
  );
  expect(bounds.setup).toBe(3 * 10); // sender's set
  expect(bounds.request).toBe(3 * 7); // receiver's set
});

test("psiElementBounds widens with the fanning-out party alone", () => {
  // A fan-out multiplies only its own party's slots, so a sender that fans out
  // does not loosen the bound on the receiver's request -- the bound each party
  // enforces stays derived from the OTHER party's own declaration.
  const bounds = psiElementBounds(
    { effectiveKeyCount: 22, recordCount: 10 },
    { effectiveKeyCount: 3, recordCount: 7 },
  );
  expect(bounds.setup).toBe(22 * 10);
  expect(bounds.request).toBe(3 * 7);
});

test("a browser party's ceiling on a partner's set is the largest round measured in both roles, received in two WebRTC parts", () => {
  // 2^23, the largest same-size round measured to complete in a browser tab
  // as both the starter and the joiner (docs/spec/LINKAGE_MEMORY.md, What a
  // browser tab can match). Not derived from any frame bound: a set at it is
  // sent in parts, each held to the per-frame bound.
  expect(BROWSER_PSI_SET_MAX_ELEMENTS).toBe(8_388_608);
  expect(BROWSER_PSI_SET_MAX_ELEMENTS).toBeLessThan(MAX_PSI_DECODE_ELEMENTS);
  const heldBytes = psiSetByteBound(BROWSER_PSI_SET_MAX_ELEMENTS);
  expect(heldBytes).toBe(411_041_792);
  expect(heldBytes).toBeGreaterThan(MAX_WEBRTC_FRAME_BYTES);
  const partBytes = psiSetPartPayloadBytes({
    send: () => Promise.resolve(),
    receive: () => Promise.resolve(undefined),
    close: () => Promise.resolve(),
    outboundWebRtcFrameBound: () => MAX_WEBRTC_FRAME_BYTES,
  });
  expect(Math.ceil(heldBytes / partBytes)).toBe(2);
});

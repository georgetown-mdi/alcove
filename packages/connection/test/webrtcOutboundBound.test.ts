import { expect, test } from "vitest";

import {
  MAX_WEBRTC_FRAME_BYTES,
  MIN_CHUNK_RESIDENT_BYTES,
} from "../src/binaryPackBounds.ts";

import {
  PEERJS_CHUNK_MTU,
  PSI_ENCODED_ELEMENT_BYTES,
  binaryPackByteStringLength,
  webrtcFrameExceedsBound,
  webrtcFrameReceiveCharge,
} from "../src/webrtcOutboundBound.ts";

// The largest frame, and the largest set, the bound admits. Derived by walking
// the charge rather than restated from the spec, and pinned so a change to the
// charge or the bound is a deliberate edit here and in
// docs/spec/LINKAGE_MEMORY.md.
// The fewest bytes the packed frame of a set of `n` elements can take.
function minimumPsiSetFrameBytes(n: number): number {
  return binaryPackByteStringLength(n * PSI_ENCODED_ELEMENT_BYTES);
}

function largestAdmitted(fits: (n: number) => boolean, upper: number): number {
  let lo = 0;
  let hi = upper;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

test("a frame sent whole is charged its own length", () => {
  expect(webrtcFrameReceiveCharge(PEERJS_CHUNK_MTU)).toBe(PEERJS_CHUNK_MTU);
  expect(webrtcFrameReceiveCharge(PEERJS_CHUNK_MTU + 1)).toBeGreaterThan(
    PEERJS_CHUNK_MTU + 1,
  );
});

test("the frame bound refuses one byte over the largest frame it admits", () => {
  const largest = largestAdmitted(
    (bytes) => !webrtcFrameExceedsBound(bytes),
    MAX_WEBRTC_FRAME_BYTES,
  );
  expect(largest).toBe(267_532_686);
  expect(webrtcFrameExceedsBound(largest - 1)).toBe(false);
  expect(webrtcFrameExceedsBound(largest)).toBe(false);
  expect(webrtcFrameExceedsBound(largest + 1)).toBe(true);
  // Below the bound, by the chunk envelopes a receiver may charge.
  expect(largest).toBeLessThan(MAX_WEBRTC_FRAME_BYTES);
});

test("the chunk floor stays at or below the last chunk's charge on the largest frame", () => {
  // The largest frame is whole chunks plus a last chunk charged what remains of
  // the bound. A floor above that remainder would raise the last chunk's charge
  // past the bound and lower the largest frame.
  const fullChunkCharge = webrtcFrameReceiveCharge(2 * PEERJS_CHUNK_MTU) / 2;
  const lastChunkCharge = MAX_WEBRTC_FRAME_BYTES % fullChunkCharge;
  expect(lastChunkCharge).toBe(841);
  expect(MIN_CHUNK_RESIDENT_BYTES).toBeLessThanOrEqual(lastChunkCharge);
  expect(webrtcFrameReceiveCharge(267_532_686)).toBe(MAX_WEBRTC_FRAME_BYTES);
});

test("the largest set one frame holds", () => {
  const largest = largestAdmitted(
    (n) => !webrtcFrameExceedsBound(minimumPsiSetFrameBytes(n)),
    MAX_WEBRTC_FRAME_BYTES,
  );
  expect(largest).toBe(5_459_850);
  expect(webrtcFrameExceedsBound(minimumPsiSetFrameBytes(largest - 1))).toBe(
    false,
  );
  expect(webrtcFrameExceedsBound(minimumPsiSetFrameBytes(largest))).toBe(false);
  expect(webrtcFrameExceedsBound(minimumPsiSetFrameBytes(largest + 1))).toBe(
    true,
  );
});

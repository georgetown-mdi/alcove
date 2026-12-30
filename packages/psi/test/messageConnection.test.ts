import { expect, test } from "vitest";

import { MAX_WEBRTC_FRAME_BYTES } from "@alcove/connection/binaryPackBounds";
import { CHUNKED_ENVELOPE_VERSION } from "@alcove/connection/chunkedAead";
import {
  AEAD_ENVELOPE_OVERHEAD_BYTES,
  aeadEnvelopeOverheadBytes,
} from "@alcove/connection/envelopeSize";
import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  MAX_PSI_DECODE_ELEMENTS,
} from "@alcove/connection/frameSize";

import { matchedListPartByteBound } from "../src/matchedListParts.ts";
import { psiSetByteBound, psiSetPartPayloadBytes } from "../src/psiSetParts.ts";
import { roundGroupingBound } from "../src/internal/roundTableParts.ts";
import {
  INDEX_LIST_LAYOUT,
  wordListEntryBytes,
} from "../src/uint32ListParts.ts";
import {
  BROWSER_PSI_SET_WEBRTC_FRAMES,
  BROWSER_QUEUE_BYTE_CAPACITY,
  DEFAULT_QUEUE_BYTE_CAPACITY,
  MAX_PSI_SET_WEBRTC_FRAMES,
} from "@alcove/connection/messageConnection";

import type { MessageConnection } from "@alcove/connection/messageConnection";

// The parts a PSI set of `elements` takes on an encrypted WebRTC connection at
// the per-frame bound.
function webRtcSetParts(elements: number, envelopeBytes: number): number {
  return Math.ceil(
    psiSetByteBound(elements) /
      psiSetPartPayloadBytes({
        outboundWebRtcFrameBound: () => MAX_WEBRTC_FRAME_BYTES,
        outboundFrameOverheadBytes: () => envelopeBytes,
      } as unknown as MessageConnection),
  );
}

test("the PSI set frame counts are the part counts of the largest sets on an encrypted WebRTC connection", () => {
  expect(
    webRtcSetParts(MAX_PSI_DECODE_ELEMENTS, AEAD_ENVELOPE_OVERHEAD_BYTES),
  ).toBe(MAX_PSI_SET_WEBRTC_FRAMES);
  expect(
    webRtcSetParts(BROWSER_PSI_SET_MAX_ELEMENTS, AEAD_ENVELOPE_OVERHEAD_BYTES),
  ).toBe(BROWSER_PSI_SET_WEBRTC_FRAMES);
  // The chunked envelope at the per-frame bound, the largest it takes there.
  const chunkedEnvelopeBytes = aeadEnvelopeOverheadBytes(
    CHUNKED_ENVELOPE_VERSION,
    MAX_WEBRTC_FRAME_BYTES,
  );
  expect(
    webRtcSetParts(MAX_PSI_DECODE_ELEMENTS, chunkedEnvelopeBytes),
  ).toBeLessThanOrEqual(MAX_PSI_SET_WEBRTC_FRAMES);
  expect(
    webRtcSetParts(BROWSER_PSI_SET_MAX_ELEMENTS, chunkedEnvelopeBytes),
  ).toBeLessThanOrEqual(BROWSER_PSI_SET_WEBRTC_FRAMES);
});

test("a round's association table, two index lists and grouping stay within both byte bounds", () => {
  // Each index list names at most the round's set, sent in one part on
  // WebRTC; the grouping is held to the frame bound over all its parts.
  const indexList = matchedListPartByteBound(
    MAX_PSI_DECODE_ELEMENTS,
    wordListEntryBytes(INDEX_LIST_LAYOUT),
  );
  expect(indexList).toBeLessThanOrEqual(
    psiSetPartPayloadBytes({
      outboundWebRtcFrameBound: () => MAX_WEBRTC_FRAME_BYTES,
      outboundFrameOverheadBytes: () => AEAD_ENVELOPE_OVERHEAD_BYTES,
    } as unknown as MessageConnection),
  );
  const grouping = roundGroupingBound(
    MAX_PSI_DECODE_ELEMENTS,
    {
      maxPositionsPerRecord: MAX_PSI_DECODE_ELEMENTS,
      partnerRecordCount: MAX_PSI_DECODE_ELEMENTS,
      ownerLists: true,
    },
    MAX_WEBRTC_FRAME_BYTES,
  ).listBytes?.(1);
  expect(grouping).toBeDefined();
  const table = 2 * indexList + (grouping ?? Number.NaN);
  expect(table).toBe(402_653_232);
  expect(table).toBeLessThan(DEFAULT_QUEUE_BYTE_CAPACITY);
  expect(table).toBeLessThan(BROWSER_QUEUE_BYTE_CAPACITY);
});

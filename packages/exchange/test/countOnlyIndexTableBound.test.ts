import { expect, test } from "vitest";

import { MAX_WEBRTC_FRAME_BYTES } from "@alcove/connection/binaryPackBounds";
import { CHUNKED_ENVELOPE_VERSION } from "@alcove/session/encryptedMessageConnection";
import {
  AEAD_ENVELOPE_OVERHEAD_BYTES,
  aeadEnvelopeOverheadBytes,
} from "@alcove/connection/envelopeSize";
import { fileSyncMessageFileBytes } from "@alcove/connection/fileSyncOutboundBound";
import {
  MAX_FRAME_SIZE_BYTES,
  MAX_PSI_DECODE_ELEMENTS,
} from "@alcove/connection/frameSize";

import {
  binaryPackByteStringLength,
  webrtcFrameExceedsBound,
} from "@alcove/connection/webrtcOutboundBound";
import { RoundSetLimitError } from "@alcove/errors/errors";
import { assertFirstRoundWithinSetMaximum } from "../src/firstRoundCapacity.ts";
import { encodeIndexTable } from "@alcove/psi/testing/countOnlyIndexTable";

import { prepared } from "./preparedExchange.ts";

const ENTRY_BYTES = encodeIndexTable(Int32Array.of(2, 0, 1)).byteLength / 3;

test("the start-of-exchange check admits a count-only sender at most the per-set maximum of records", async () => {
  const exchange = prepared("Sender Co", [{ first_name: "ann" }], {
    terms: { algorithm: "psi-c" },
  });
  await expect(
    assertFirstRoundWithinSetMaximum({
      ...exchange,
      rowCount: MAX_PSI_DECODE_ELEMENTS,
    }),
  ).resolves.toBeUndefined();
  await expect(
    assertFirstRoundWithinSetMaximum({
      ...exchange,
      rowCount: MAX_PSI_DECODE_ELEMENTS + 1,
    }),
  ).rejects.toBeInstanceOf(RoundSetLimitError);
});

test("the index table at the per-set maximum fits one frame on either channel", () => {
  expect(ENTRY_BYTES).toBe(4);
  const largestTable = MAX_PSI_DECODE_ELEMENTS * ENTRY_BYTES;
  expect(largestTable).toBe(67_108_864);
  for (const envelope of [
    0,
    AEAD_ENVELOPE_OVERHEAD_BYTES,
    aeadEnvelopeOverheadBytes(CHUNKED_ENVELOPE_VERSION, largestTable),
  ]) {
    expect(
      webrtcFrameExceedsBound(
        binaryPackByteStringLength(largestTable + envelope),
        MAX_WEBRTC_FRAME_BYTES,
      ),
    ).toBe(false);
    expect(
      fileSyncMessageFileBytes(largestTable, envelope),
    ).toBeLessThanOrEqual(MAX_FRAME_SIZE_BYTES);
  }
});

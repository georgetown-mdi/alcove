import { enc, toBase64Url } from "@alcove/crypto-primitives/crypto";
import { MAX_ABORT_FRAME_AFTER_TERMS_BYTES } from "@alcove/connection/partnerAbortFrame";
import { LARGEST_COUNT_REPORT } from "@alcove/psi/countReport";
import { STATUS_COMPLETED } from "@alcove/psi/participant";
import { LARGEST_RECEIPT_MESSAGE } from "@alcove/records/signedReceipt";

import { STILL_WORKING_FRAME_BYTES } from "../stillWorking.ts";

function jsonBytes(message: unknown): number {
  return enc.encode(JSON.stringify(message)).length;
}

/**
 * The bytes the largest form of each JSON message sent after the terms
 * exchange takes, each measured on a message whose fields are at the bounds
 * its own schema states. Every other message after the terms is binary.
 */
export const LARGEST_JSON_MESSAGE_AFTER_TERMS_BYTES = {
  abort: MAX_ABORT_FRAME_AFTER_TERMS_BYTES,
  stillWorking: Math.max(...STILL_WORKING_FRAME_BYTES),
  sharedSecret: jsonBytes({ sharedSecret: toBase64Url(new Uint8Array(32)) }),
  countReport: jsonBytes(LARGEST_COUNT_REPORT),
  statusCompleted: jsonBytes(STATUS_COMPLETED),
  receipt: jsonBytes(LARGEST_RECEIPT_MESSAGE),
} as const;

/**
 * The limit a run sets on every JSON message it reads once the terms are
 * agreed ({@link MessageConnection.setInboundJsonMessageCap}): the largest of
 * {@link LARGEST_JSON_MESSAGE_AFTER_TERMS_BYTES}. One limit for them all,
 * since an abort can arrive in place of any of them. See
 * docs/spec/PARSED_INPUT_BOUNDS.md ("Per-message byte caps").
 */
export const MAX_JSON_MESSAGE_AFTER_TERMS_BYTES = Math.max(
  ...Object.values(LARGEST_JSON_MESSAGE_AFTER_TERMS_BYTES),
);

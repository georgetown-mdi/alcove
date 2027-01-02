import * as z from "zod";

import {
  MAX_RECORD_COUNT,
  recordCountField,
} from "@alcove/connection/frameSize";
import { receiveAfterTerms } from "@alcove/connection/partnerAbortFrame";

import type { MessageConnection } from "@alcove/connection/messageConnection";

// The count-only round's report frame, over which the receiver reports its
// tally to the sender. The bound the caller supplies as `maxCount`, and what
// it does and does not buy, are in docs/spec/PSI_C.md ("Count reporting
// and entitlement").
const countReportMessage = (maxCount: number) =>
  z.object({ intersectionCount: recordCountField.max(maxCount) });

/** The count report that takes the most bytes as JSON. */
export const LARGEST_COUNT_REPORT = { intersectionCount: MAX_RECORD_COUNT };

/**
 * Whether a count-only (`psi-c`) round's tally travels from the receiver
 * to the sender: exactly when both parties' agreed terms entitle them to
 * output.
 *
 * Symmetric in its arguments: each party calls it with the same agreed
 * pair (its own entitlement plus the partner's, cross-validated by
 * `validateCompatibility`), so the receiver's decision to send and the
 * sender's decision to await are always the same verdict. Why the frame is
 * suppressed entirely in the one-sided case rather than sent empty:
 * docs/spec/PSI_C.md ("Count reporting and entitlement").
 */
export function reportsCountToSender(
  localExpectsOutput: boolean,
  partnerExpectsOutput: boolean,
): boolean {
  return localExpectsOutput && partnerExpectsOutput;
}

/**
 * Send the count-only round's tally to the sender. Called by the RECEIVER, and only
 * when {@link reportsCountToSender} holds.
 */
export async function sendCountReport(
  conn: MessageConnection,
  intersectionCount: number,
): Promise<void> {
  await conn.send({ intersectionCount });
}

/**
 * Receive the count-only round's tally. Called by the SENDER, and only when
 * {@link reportsCountToSender} holds.
 *
 * @param maxCount The largest count this exchange could legitimately produce --
 *   the smaller of the two parties' record counts, both authenticated session state
 *   from the terms exchange. A larger figure is a protocol violation, not a result.
 */
export async function receiveCountReport(
  conn: MessageConnection,
  maxCount: number,
): Promise<number> {
  const message = await receiveAfterTerms(conn, countReportMessage(maxCount));
  return message.intersectionCount;
}

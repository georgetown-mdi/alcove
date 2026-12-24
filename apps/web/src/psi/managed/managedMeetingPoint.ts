import type { ManagedExchangeRecord } from "./managedExchangeRecord";

/**
 * Whether the point a saved exchange's two sides meet at derives from the
 * shared secret, as over WebRTC, so that sides holding different secrets each
 * record a no-show. Over SFTP both meet in the exchange folder whatever secret
 * each holds, so a no-show there says nothing about the secret.
 */
export function meetingPointFromSecret(
  record: Pick<ManagedExchangeRecord, "exchangeFile">,
): boolean {
  return record.exchangeFile.connection.channel === "webrtc";
}

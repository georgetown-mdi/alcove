import { TimeoutError, withTimeout } from "@alcove/connection-settings/promise";

import { watchIceGathering, withIceServerFailure } from "./iceGathering";

import type { DataConnection } from "peerjs";
import type { WebRtcPathFailure } from "./relayFallback";

/**
 * Default ceiling for a data channel to finish opening. Matches the order of
 * magnitude of the key exchange timeout: a channel that has not opened within
 * this window is almost certainly never going to.
 */
const DEFAULT_OPEN_TIMEOUT_MS = 30_000;

/**
 * Resolves when `conn` emits `"open"`, or rejects with the first `"error"` or
 * `"close"` that fires before `"open"`, or with a timeout error if none of
 * those occurs within `timeoutMs`. Returns immediately if `conn.open` is
 * already `true`. The three event listeners are torn down whichever branch
 * runs - including the timeout - so nothing outlives the handshake.
 *
 * The timeout bounds connection setup: WebRTC negotiation does not always report
 * a stall as an `"error"` or `"close"`, so without it a peer stuck in ICE
 * negotiation would hang this promise (and the exchange) indefinitely.
 *
 * Where no configured relay gave a relay candidate, the rejection names the
 * relay server and the error the browser reported for it instead
 * ({@link withIceServerFailure}).
 *
 * `onPathFailed` takes the failure a run's relay fallback starts on: the
 * timeout's, or a pre-open `error` or `close`'s. `refuseOpened` is asked once
 * the channel is open, in the same turn as the open, and an error it returns
 * rejects the wait as it is, with no path failure.
 */
export function waitForConnectionOpen(
  conn: DataConnection,
  timeoutMs: number = DEFAULT_OPEN_TIMEOUT_MS,
  onPathFailed?: (failure: WebRtcPathFailure) => void,
  refuseOpened?: (conn: DataConnection) => Error | undefined,
): Promise<void> {
  const refusalOf = (): Promise<void> => {
    const refusal = refuseOpened?.(conn);
    return refusal === undefined ? Promise.resolve() : Promise.reject(refusal);
  };
  if (conn.open) return refusalOf();
  watchIceGathering(conn);
  let detach = () => {};
  const opened = new Promise<void>((resolve, reject) => {
    const onOpen = () => resolve();
    const onError = (err: Error) => {
      onPathFailed?.("connection-failed");
      reject(err);
    };
    const onClose = () => {
      onPathFailed?.("connection-failed");
      reject(new Error("connection closed before open"));
    };
    conn.once("open", onOpen);
    conn.once("error", onError);
    conn.once("close", onClose);
    detach = () => {
      conn.off("open", onOpen);
      conn.off("error", onError);
      conn.off("close", onClose);
    };
  });
  // withTimeout owns the deadline timer; detach() runs on every settle path
  // (open, pre-open error/close, or timeout) so no listener is left attached.
  return withTimeout(opened, timeoutMs, "connection open timed out")
    .catch((err: unknown) => {
      if (err instanceof TimeoutError) onPathFailed?.("channel-not-opened");
      throw err instanceof Error
        ? withIceServerFailure(conn, err, err instanceof TimeoutError)
        : err;
    })
    .then(refusalOf)
    .finally(detach);
}

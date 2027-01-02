import {
  BROWSER_QUEUE_BYTE_CAPACITY,
  QueuedMessageConnection,
} from "@alcove/connection/messageConnection";
import {
  failureCauseOf,
  partnerConnectionClosedError,
} from "@alcove/failure-causes/failureCause";
import { BROWSER_PSI_SET_MAX_ELEMENTS } from "@alcove/connection/frameSize";
import { BoundedInboundFrames } from "@alcove/webrtc/webrtcInboundBounds";
import { asConnectionError } from "@alcove/errors/errors";

import {
  assertChunkReassemblySupported,
  boundChunkReassembly,
  checkDeliveredFrameBound,
} from "./boundedReassembly";
import {
  assertIterativePackingSupported,
  packOutboundFramesIteratively,
} from "./iterativePacking";
import { isNegotiationFailure } from "./iceGathering";
import { partnerChannelRefusal } from "./partnerChannel";
import { redactErrorIds } from "./peerLogging";
import { waitForConnectionOpen } from "./waitForOpen";
import { waitForPeerClose } from "./waitForPeerClose";

import type { DataConnection } from "peerjs";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PeerCloseOutcome } from "./waitForPeerClose";
import type { WebRtcPathFailure } from "./relayFallback";

/**
 * Parked-receive inactivity budget for the WebRTC transport. Hour-scale: the
 * timer arms only while a receive waits on an empty queue. Through the PSI
 * phase each still-working frame restarts it, and the partner-silence bound
 * ends a wait for a partner whose frames stop
 * (`MessageConnection.armPartnerSilenceBound`). A transport-local constant by
 * design, not the file-sync `DEFAULT_PEER_TIMEOUT_MS`: the two govern
 * unrelated transports and only coincide in value today.
 */
const DEFAULT_WEBRTC_INACTIVITY_TIMEOUT_MS = 60 * 60 * 1000;

/**
 * Returns a {@link MessageConnection} backed by the PeerJS data channel `conn`.
 * The `data` listener attaches before the open handshake is awaited, since
 * PeerJS does not replay events to a listener attached later and the
 * initiator can send its first frame unprompted. A remote `error` or `close`
 * both expose a `transport` `ConnectionError`, draining any
 * already-buffered frame via `receive` first. `close` waits on
 * {@link waitForPeerClose} for the peer to take the final frame before
 * resolving, except on that wait's ceiling, dead-peer, already-not-open, and
 * cancelled paths, where the frame can still be in flight; how the wait ended
 * is reported unjudged through `onCloseOutcome`.
 *
 * The inbound path is bounded against a hostile or buggy peer: every datagram
 * is read through `@alcove/webrtc`'s bounded reassembler ({@link
 * boundChunkReassembly}), and a delivered frame is re-checked by
 * {@link checkDeliveredFrameBound}, before `@alcove/session`'s AEAD wrapper
 * above this connection reads a frame. The outbound path packs through
 * `@alcove/webrtc`'s iterative encoder ({@link packOutboundFramesIteratively}),
 * so a frame's element count is bounded by memory rather than by the JavaScript
 * stack, and states the same byte bound as the partner's
 * (`outboundWebRtcFrameBound`), which a PSI round sizes the parts of its sets
 * to. It states the browser's receive ceiling (`inboundPsiSetElementCeiling`),
 * which the exchange states to the partner on the terms exchange and holds each
 * partner set to when its first part arrives and at its element scan. The
 * inbound queue holds unreceived frames to `BROWSER_QUEUE_BYTE_CAPACITY`, each
 * charged the length it arrived at.
 *
 * If the channel never opens, the returned promise rejects and the half-open
 * channel is torn down first, since `peer.disconnect()` alone would not
 * close it.
 *
 * @param conn     A PeerJS data connection, open or not yet open.
 * @param options  `openTimeoutMs`, `inactivityTimeoutMs`, `byteCapacity`, and
 *                 `closeDrainTimeoutMs` override the fixed defaults, and
 *                 `inboundFrames` builds the reassembler with lowered limits;
 *                 test-only, none is an operator-facing setting. `onCloseOutcome` reports
 *                 {@link PeerCloseOutcome} once per connection, left unwritten
 *                 to the operator here; a non-flushing close reports nothing,
 *                 and neither does the close of a connection that ended before
 *                 it, unless the partner is not known to have read the last
 *                 message.
 *                 `signal` cuts the close-drain wait short, since @alcove/connection's
 *                 `MessageConnection.close()` takes no arguments of its own.
 *                 `onPathFailed` takes a failed open as a path failure
 *                 ({@link waitForConnectionOpen}). `partnerOpenedChannel`
 *                 says the partner opened the channel, so once it is open
 *                 the run reads its settings and refuses one that can lose
 *                 or reorder a frame ({@link partnerChannelRefusal}), with
 *                 no path failure and so no fallback.
 */
export async function openPeerMessageConnection(
  conn: DataConnection,
  options?: {
    openTimeoutMs?: number;
    inactivityTimeoutMs?: number;
    inboundFrames?: () => BoundedInboundFrames;
    byteCapacity?: number;
    closeDrainTimeoutMs?: number;
    onCloseOutcome?: (outcome: PeerCloseOutcome) => void;
    signal?: AbortSignal;
    onPathFailed?: (failure: WebRtcPathFailure) => void;
    partnerOpenedChannel?: boolean;
  },
): Promise<MessageConnection> {
  // Validate the PeerJS internals assumption before attaching any listener or
  // constructing the connection: throwing here leaves nothing to tear down,
  // whereas throwing from the constructor callback below would strand the
  // half-wired channel (the QueuedMessageConnection is never returned, so its
  // catch-driven close cannot run).
  assertChunkReassemblySupported(conn);
  assertIterativePackingSupported(conn);
  const opened = waitForConnectionOpen(
    conn,
    options?.openTimeoutMs,
    options?.onPathFailed,
    options?.partnerOpenedChannel === true ? partnerChannelRefusal : undefined,
  );
  const mc = new QueuedMessageConnection(
    (controls) => {
      // Read every datagram through the bounded reassembler before the first
      // arrives, so an oversized frame or a partial-reassembly flood fails
      // closed (via controls.fail) rather than allocating proportional to the
      // peer-chosen size. Its refusals hold no peer id, so they need no
      // redaction. Built here, where no closure below holds it, so that when
      // the read drops it, on its first refusal or the peer's close, its
      // partials go too.
      const bounds = options?.inboundFrames?.() ?? new BoundedInboundFrames();
      const maxFrameBytes = bounds.limits.maxFrameBytes;
      let peerCloseRead = false;
      const inbound = boundChunkReassembly(conn, controls.fail, {
        bounds,
        onPending: controls.inboundProgress,
        onCloseSentinel: () => {
          peerCloseRead = true;
        },
      });
      // Replace PeerJS's recursive BinaryPack encode before the first send: its
      // own packer overflows the stack a few thousand matched records in, on
      // the sender, after both parties have paid for the PSI compute.
      packOutboundFramesIteratively(conn);
      // Re-check a fully delivered frame at this stable layer: a safety check
      // for the read above (which reaches into PeerJS internals) that refuses
      // an over-cap binary frame as delivered, however assembled.
      // `receivedBytes` is the frame length the reassembler unpacked it from; a
      // data event without one did not pass the reassembler, and the queue
      // refuses it.
      const onData = (data: unknown, receivedBytes?: unknown) => {
        const overCap = checkDeliveredFrameBound(data, maxFrameBytes);
        if (overCap) {
          controls.fail(overCap);
          return;
        }
        controls.deliver(
          data,
          typeof receivedBytes === "number" ? receivedBytes : Number.NaN,
        );
      };
      // PeerJS interpolates the remote id (`conn.peer`, a derived rendezvous id)
      // into the errors it emits on a mid-exchange failure; redact it before
      // `asConnectionError` wraps, so neither the wrapped message nor the
      // attached `.cause` passes the id to the lifecycle's console/alert sinks.
      // ICE failing on an open connection is the partner lost, which has the
      // cause of a closed one; before the open it is a connection never made.
      const onError = (err: unknown) =>
        controls.fail(
          conn.open && isNegotiationFailure(err)
            ? partnerConnectionClosedError()
            : asConnectionError(redactErrorIds(err, [conn.peer]), "transport"),
        );
      // A clean remote close can hold the peer's final frame still queued, so
      // it uses finish(): receive() drains that frame before the close error
      // shows. A genuine error (onError) uses fail(), the abnormal
      // counterpart; receive() still drains an already-queued frame ahead of
      // the error, but fail() holds no clean-close semantics. The kind stays
      // `transport` (not a dedicated peer-closed kind) by decision; see
      // docs/notes/connection-error-kind-taxonomy.md.
      const onClose = () => controls.finish(partnerConnectionClosedError());
      conn.on("data", onData);
      conn.on("error", onError);
      conn.on("close", onClose);
      return {
        outboundWebRtcFrameBound: () => maxFrameBytes,
        inboundPsiSetElementCeiling: () => BROWSER_PSI_SET_MAX_ELEMENTS,
        exchangesStillWorkingFrames: () => true,
        requireBinaryFrames: inbound.requireBinaryFrames,
        send: (data) => conn.send(data),
        close: async (closeOptions) => {
          conn.off("data", onData);
          conn.off("error", onError);
          conn.off("close", onClose);
          // A flushing close is the delivery guarantee, not hygiene: PeerJS's
          // flush queues the in-band close sentinel and returns while the
          // final frame is still in the browser's outbound buffer, so this
          // waits for the peer to close the channel instead (it does that on
          // reading the sentinel, ordered behind every frame already sent;
          // the listener attaches before the sentinel is queued). PeerJS's
          // flush is a no-op on a channel that never opened, so an unopened
          // channel needs the hard close below or it leaks.
          if (closeOptions?.flush && conn.open) {
            const peerClosed = waitForPeerClose(
              conn,
              options?.closeDrainTimeoutMs,
              options?.signal,
            );
            conn.close({ flush: true });
            // Awaited on its own line, never inside the optional call below: an
            // optional call whose callee is absent skips its arguments too, so
            // folding the await in would drop the wait -- the delivery guarantee
            // itself -- for every caller that passes no callback.
            const outcome = await peerClosed;
            options?.onCloseOutcome?.(outcome);
          } else {
            conn.close();
          }
        },
        closeAfterEnd: () => {
          if (!peerCloseRead && controls.sentMayBeUnread())
            options?.onCloseOutcome?.("channel-not-open");
        },
      };
    },
    {
      byteCapacity: options?.byteCapacity ?? BROWSER_QUEUE_BYTE_CAPACITY,
      inactivityTimeoutMs:
        options?.inactivityTimeoutMs ?? DEFAULT_WEBRTC_INACTIVITY_TIMEOUT_MS,
    },
  );
  try {
    await opened;
  } catch (err) {
    // The open handshake failed; tear down the half-open channel and its
    // listeners so it does not linger before re-throwing the open error. A
    // refused channel is open, and the flushing close would wait on the
    // partner that opened it to close it in turn.
    if (failureCauseOf(err)?.kind === "partner-channel-not-reliable")
      conn.close();
    await mc.close();
    // waitForConnectionOpen rejects with a bare Error (timeout, pre-open
    // error/close), so tag it as a `transport` ConnectionError at the boundary;
    // otherwise a consumer that branches on ConnectionError.kind cannot classify
    // an open-time failure (F5). asConnectionError passes an existing
    // ConnectionError through unchanged. Redact first: a pre-open PeerJS error
    // can hold the remote derived id (`conn.peer`).
    throw asConnectionError(redactErrorIds(err, [conn.peer]), "transport");
  }
  return mc;
}

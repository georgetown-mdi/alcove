import { asConnectionError } from "@alcove/errors/errors";
import { partnerConnectionClosedError } from "@alcove/failure-causes/failureCause";

import { PeerJsFrameEncoder, toFrameBytes } from "./peerjsWire.ts";
import { BoundedInboundFrames } from "./webrtcInboundBounds.ts";

import type { TransportControls } from "@alcove/connection/messageConnection";
import type { ConnectionError } from "@alcove/errors/errors";

/** The send window's high mark: docs/spec/WEBRTC_TRANSPORT.md, Outbound pacing. */
export const SEND_WINDOW_BYTES = 1024 * 1024;

/** The send window's low mark: docs/spec/WEBRTC_TRANSPORT.md, Outbound pacing. */
export const SEND_WINDOW_LOW_BYTES = 256 * 1024;

/**
 * What one partner-bound transport supplies to {@link framedTransport}: the
 * command line's WebRTC data channel and the WebSocket relay socket each keep
 * their own hand-off, window wait and close.
 */
export interface FramedTransportHooks {
  /** Builds the inbound reassembler; a test lowers its limits through it. */
  inboundFrames?: () => BoundedInboundFrames;
  /** Hands one chunk envelope to the transport. */
  send: (datagram: Uint8Array<ArrayBuffer>) => void;
  /** Whether a chunk handed over now would be delivered. */
  sendable: () => boolean;
  /**
   * Undefined while the send window has room. Otherwise a wait that resolves
   * once it has, or rejects with {@link sendCutError} once `sendable` fails.
   */
  waitForWindow: () => Promise<void> | undefined;
  /** Runs on reading the partner's close sentinel, before the half-close. */
  onInboundClose: () => void;
  /** Runs on an inbound message the reassembler refuses, before the failure. */
  onInboundRefused?: () => void;
}

/** The framing both transports share, wired to one connection's controls. */
export interface FramedTransport {
  /** The hooks the connection drives that framing alone answers. */
  hooks: {
    outboundWebRtcFrameBound: () => number;
    requireBinaryFrames: () => void;
    send: (data: unknown) => Promise<void>;
    failedSendMayHaveArrived: () => boolean;
  };
  /** Takes one inbound message off the transport. */
  accept: (data: unknown) => void;
  /** Settles, never rejecting, once every frame sent so far has settled. */
  queued: () => Promise<void>;
}

/**
 * The failure of a send the connection closed beneath, before or while its
 * chunks were handed over.
 */
export function sendCutError(): ConnectionError {
  return partnerConnectionClosedError(
    "the connection to the exchange partner closed before a message " +
      "could be sent",
  );
}

/** `bytes` as a view a socket or channel takes: itself when it is backed by an
 * `ArrayBuffer`, as the encoder makes it, else a copy. */
export function arrayBufferBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer
    ? (bytes as Uint8Array<ArrayBuffer>)
    : new Uint8Array(bytes);
}

/**
 * Frame a transport's traffic as docs/spec/WEBRTC_TRANSPORT.md, Framing,
 * states: outbound values BinaryPack-packed and chunked, one frame at a time
 * and each chunk behind the send window, and inbound messages through the
 * bounded reassembler before anything is delivered.
 */
export function framedTransport(
  controls: Pick<
    TransportControls,
    "deliver" | "fail" | "finish" | "inboundProgress"
  >,
  transport: FramedTransportHooks,
): FramedTransport {
  const encoder = new PeerJsFrameEncoder();
  const bounds = transport.inboundFrames?.() ?? new BoundedInboundFrames();
  let sendQueue: Promise<void> = Promise.resolve();
  let unsettledFrames = 0;
  // Whether a datagram was handed over since the queue was last empty.
  let handedOver = false;

  const sendFrame = async (data: unknown): Promise<void> => {
    for (const datagram of encoder.encode(data)) {
      const waiting = transport.waitForWindow();
      if (waiting !== undefined) await waiting;
      // werift queues a send on a channel that has left `open` without
      // complaint, so a datagram handed over then would never arrive; each
      // transport answers this before every hand-off.
      if (!transport.sendable()) throw sendCutError();
      handedOver = true;
      transport.send(arrayBufferBytes(datagram));
    }
  };

  return {
    hooks: {
      outboundWebRtcFrameBound: () => bounds.limits.maxFrameBytes,
      requireBinaryFrames: () => bounds.requireBinaryFrames(),
      send: (data) => {
        if (unsettledFrames === 0) handedOver = false;
        unsettledFrames += 1;
        const frame = sendQueue.then(() => sendFrame(data));
        const settled = (): void => {
          unsettledFrames -= 1;
        };
        sendQueue = frame.then(settled, settled);
        return frame;
      },
      // A frame still queued on a transport that takes more can yet go out: the
      // relay's clean close sends what is waiting.
      failedSendMayHaveArrived: () =>
        handedOver || (unsettledFrames > 0 && transport.sendable()),
    },
    accept: (data) => {
      let outcome;
      try {
        outcome = bounds.accept(toFrameBytes(data));
      } catch (err) {
        transport.onInboundRefused?.();
        controls.fail(asConnectionError(err, "protocol"));
        return;
      }
      if (outcome.kind === "pending") {
        controls.inboundProgress();
        return;
      }
      if (outcome.kind === "close") {
        transport.onInboundClose();
        // The partner's in-band clean close. `finish` rather than `fail`: the
        // sentinel travels the same ordered path behind every frame the
        // partner already sent, so a final frame may still be queued here and
        // must be drained before the close is reported.
        controls.finish(partnerConnectionClosedError());
        return;
      }
      controls.deliver(outcome.value, outcome.receivedBytes);
    },
    queued: () => sendQueue,
  };
}

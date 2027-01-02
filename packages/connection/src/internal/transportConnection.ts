/**
 * Listener signature per Connection event. `data` passes the length the
 * transport read the message from (a message file's bytes), which the inbound
 * queue charges; the queue refuses a message without one. `error` is an
 * asynchronous transport failure; synchronous failures (send, synchronize)
 * throw.
 */
type DataHandler = (data: unknown, receivedBytes?: number) => void;
type ErrorHandler = (err: unknown) => void;

export type Connection = {
  on: {
    (event: "data", fn: DataHandler, context?: undefined): Connection;
    (event: "error", fn: ErrorHandler, context?: undefined): Connection;
  };
  once: {
    (event: "data", fn: DataHandler, context?: undefined): Connection;
    (event: "error", fn: ErrorHandler, context?: undefined): Connection;
  };
  removeListener: {
    (
      event: "data",
      fn?: DataHandler,
      context?: undefined,
      once?: boolean,
    ): Connection;
    (
      event: "error",
      fn?: ErrorHandler,
      context?: undefined,
      once?: boolean,
    ): Connection;
  };
  // Resolving means only that the transport accepted the message locally, not
  // that the peer received it. The final frame survives teardown through the
  // `close` contract below. See
  // docs/spec/WEBRTC_TRANSPORT.md#message-delivery-and-teardown.
  send: (data: unknown, chunked?: boolean) => void | Promise<void>;
  // Callers that need to wait for teardown MUST await the result. A clean
  // close guarantees the last frame `send` accepted reaches the peer, either
  // by a durable send plus a close that drains until the peer consumes it
  // (file-sync) or by a close that delivers buffered frames (WebRTC). An error
  // close never flushes.
  close: () => void | Promise<void>;
  // Returns and clears the most recent `error` emitted while no listener was
  // registered. There is no equivalent for `data`: a `data` event with no
  // listener is dropped.
  takeBufferedError: () => unknown;
  // Bounds subsequent inbound frame reads to `maxBytes` in place of the
  // static cap; `undefined` restores it. Omitted by a transport bounded another
  // way (WebRTC). See
  // docs/spec/TRANSPORT_BOUNDS.md#single-pass-per-exchange-cap.
  setInboundFrameCap?: (maxBytes: number | undefined) => void;
  // The inbound poll interval. Omitted by a transport that pushes frames
  // (WebRTC), which the key exchange gives a shorter wait.
  inboundPollIntervalMs?: () => number;
  // How long the partner needs to read a file this party wrote, by the poll
  // interval it stated. Omitted by a transport that pushes frames.
  partnerReadWaitMs?: () => number;
  // The partner's read-gate bound on a message file, which a PSI round checks
  // an outgoing set's file against. Omitted by a transport with no such bound.
  outboundFileSyncFrameBound?: () => number;
  // The envelope version the key exchange negotiated, for each binary frame
  // after a party's first. Omitted by a transport whose frames hold none
  // (WebRTC).
  useEnvelopeVersion?: (version: number) => void;
  // From this call on, refuses a partner frame that is not binary before
  // parsing it. Omitted by a transport that parses no frame (WebRTC).
  requireBinaryFrames?: () => void;
  // Takes a reader of how many delivered frames wait unreceived in the
  // consumer's queue, so a transport that reads frames on its own schedule
  // holds off reading the next, and of when the parked receive began to wait
  // (undefined while none is parked), so it can tell the frame the consumer
  // waits on from one read ahead and time a lost server against the wait.
  // Omitted by a transport whose frames are pushed to it (WebRTC).
  setInboundQueueReader?: (
    queuedMessages: () => number,
    receiveWaitingSinceMs?: () => number | undefined,
  ) => void;
  // Marks the last frame sent as one the peer will not read, so a clean close
  // does not wait for the peer to consume it. Omitted by a transport whose
  // close does not wait on the peer (WebRTC).
  markLastSentUnread?: () => void;
  // After a `send` rejected, or was given up on, whether any of its message may
  // have been handed to the partner. Omitted by a transport that cannot tell,
  // which is taken as yes.
  failedSendMayHaveArrived?: () => boolean;
  // Marks the partner as running PSI steps it sends no sign of, until cleared
  // (`undefined`): a send's wait for the partner to take the last message waits
  // `waitMs` where the operator set no budget. Omitted by a transport whose
  // send does not wait on the peer (WebRTC).
  setPartnerStepWait?: (waitMs: number | undefined) => void;
  // The name of a peer hello found in the folder at start while no live
  // partner has been confirmed since, so it may be a leftover. Omitted by a
  // transport with no hello files (WebRTC).
  readonly unconfirmedEntryPeerHello?: string;
};

import { z } from "zod";

/**
 * Paired arrays of matched row indices produced by PSI linkage: `[0]` contains
 * our row indices and `[1]` the partner's, so entry `i` is one matched pair.
 * `[0]` is strictly ascending, except on the "one" side of a deduplicating
 * exchange, where it is non-decreasing (the mirror case repeats `[1]`).
 * `assertMatchedPairsWellFormed` (exchange.ts) and, for a table received from
 * the partner, {@link assertPartnerIndexTable} check this. See
 * docs/spec/LINKAGE_MESSAGES.md#partner-supplied-index-tables-are-checked-against-local-state.
 */
export type AssociationTable = [Array<number>, Array<number>];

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
  // docs/COMMUNICATION.md#message-delivery-and-teardown.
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
  // The inbound poll interval, which a request/response wait adds to its
  // bound. Omitted by a transport that pushes frames (WebRTC).
  inboundPollIntervalMs?: () => number;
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
  // holds off reading the next, and of whether a receive is parked, so it can
  // tell the frame the consumer waits on from one read ahead. Omitted by a
  // transport whose frames are pushed to it (WebRTC).
  setInboundQueueReader?: (
    queuedMessages: () => number,
    receiveWaiting?: () => boolean,
  ) => void;
  // Marks the last frame sent as one the peer will not read, so a clean close
  // does not wait for the peer to consume it. Omitted by a transport whose
  // close does not wait on the peer (WebRTC).
  markLastSentUnread?: () => void;
};

type Role = "starter" | "joiner" | "either";
export type HandshakeRole = "initiator" | "responder";

export interface Config {
  role: Role;
  verbose?: number;
}

export const AlgorithmSchema = z.enum(["psi", "psi-c"]);
export type Algorithm = z.infer<typeof AlgorithmSchema>;

export type PsiRole = "sender" | "receiver";

export const SEMANTIC_TYPES = [
  "ssn",
  "ssn4",
  "first_name",
  "last_name",
  "date_of_birth",
  "identifier",
  "other_id",
  "phone_number",
  "email_address",
  "street_number",
  "street_name",
  "unit",
  "city",
  "zip_code",
  "state",
  "county",
  "other",
] as const;

export type SemanticType = (typeof SEMANTIC_TYPES)[number];

export type Prettify<T> = {
  [K in keyof T]: T[K];
} & {};

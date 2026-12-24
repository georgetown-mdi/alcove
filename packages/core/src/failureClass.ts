// One classification of a failed run, read by every application that has to
// decide what a failure means: the CLI's exit code and event-stream category,
// and the web's security alert and retry decisions.

import {
  AuthenticationError,
  ConnectionError,
  InternalConsistencyError,
  PartnerProtocolRefusalError,
  PeerAbortError,
  ProtocolRefusalError,
  ShardStalledError,
  UsageError,
} from "@alcove/errors/errors";
import type { OlderVersionSide } from "@alcove/errors/errors";
import {
  LOCAL_FAULT_ABORT_REASON,
  NEXT_SECRET_STORE_FAILED_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";
import { ReceiptVerificationError } from "./records/signedReceipt.ts";
import { MAX_ERROR_CAUSE_DEPTH } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

/**
 * What a failure means to the operator, one class per failure
 * ({@link classifyFailure}):
 *
 * - `usage-error`: something the operator supplied must change; running again
 *   unchanged fails the same way. A {@link UsageError} or a `usage`-kind
 *   {@link ConnectionError}.
 * - `internal-fault`: a fault in Alcove itself. An
 *   {@link InternalConsistencyError}.
 * - `partner-refused`: the partner or the agreed terms refused the run. A
 *   {@link ProtocolRefusalError}, a {@link PeerAbortError}, or a
 *   `protocol`-kind {@link ConnectionError}.
 * - `receipt-not-verified`: the partner's receipt or certificate did not
 *   verify. A {@link ReceiptVerificationError}.
 * - `authentication-failed`: the shared secret, the SFTP host key, or the
 *   relay registrar refused this party, or the coordination server's TLS
 *   certificate did not verify. An {@link AuthenticationError}.
 * - `trust-check-failed`: any other `security`-kind {@link ConnectionError},
 *   such as a frame that failed its integrity or ordering check.
 * - `cancelled`: a local close cancelled the wait. A `closed`-kind
 *   {@link ConnectionError}.
 * - `unavailable`: everything else, a `transport`-kind
 *   {@link ConnectionError} and any unrecognized error among them.
 */
export type FailureClass =
  | "usage-error"
  | "internal-fault"
  | "partner-refused"
  | "receipt-not-verified"
  | "authentication-failed"
  | "trust-check-failed"
  | "cancelled"
  | "unavailable";

/**
 * The class of `err`, read from {@link firstLinkBehindTransportWraps} of it,
 * so a failure the message bridge wrapped as a `transport`-kind
 * {@link ConnectionError} keeps the class it had bare.
 */
export function classifyFailure(err: unknown): FailureClass {
  const link = firstLinkBehindTransportWraps(err);
  if (link instanceof UsageError) return "usage-error";
  if (link instanceof InternalConsistencyError) return "internal-fault";
  if (link instanceof ProtocolRefusalError || link instanceof PeerAbortError)
    return "partner-refused";
  if (!(link instanceof ConnectionError)) return "unavailable";
  switch (link.kind) {
    case "usage":
      return "usage-error";
    case "protocol":
      return "partner-refused";
    case "security":
      if (link instanceof AuthenticationError) return "authentication-failed";
      if (link instanceof ReceiptVerificationError)
        return "receipt-not-verified";
      return "trust-check-failed";
    case "closed":
      return "cancelled";
    case "transport":
      return "unavailable";
  }
}

/**
 * Whether a {@link FailureClass} is a trust-boundary failure, the classes a
 * `security`-kind {@link ConnectionError} takes: `authentication-failed`,
 * `receipt-not-verified`, and `trust-check-failed`. A consumer must not
 * silently retry one, and reports it as a possible attack.
 */
export function isTrustBoundaryFailure(failureClass: FailureClass): boolean {
  return (
    failureClass === "authentication-failed" ||
    failureClass === "receipt-not-verified" ||
    failureClass === "trust-check-failed"
  );
}

/**
 * Whether `err` is this party's refusal of what the partner sent as not
 * following the exchange protocol: {@link firstLinkBehindTransportWraps} of it
 * is a {@link PartnerProtocolRefusalError}.
 */
export function isPartnerProtocolRefusal(err: unknown): boolean {
  return (
    firstLinkBehindTransportWraps(err) instanceof PartnerProtocolRefusalError
  );
}

/**
 * Whether `err` is the partner's abort stating that it could not save the next
 * shared secret: {@link firstLinkBehindTransportWraps} of it is a
 * {@link PeerAbortError} whose `partnerReason` is
 * {@link NEXT_SECRET_STORE_FAILED_ABORT_REASON}. Only a responder sends it past
 * the terms exchange, after the initiator stored, so a caller reads it as
 * leaving the two parties on different secrets only where its own side stored
 * the next one this run.
 */
export function isPartnerNextSecretStoreFailure(err: unknown): boolean {
  const link = firstLinkBehindTransportWraps(err);
  return (
    link instanceof PeerAbortError &&
    link.partnerReason === NEXT_SECRET_STORE_FAILED_ABORT_REASON
  );
}

/**
 * Which party runs the older version where `err` is a refusal over a version
 * mismatch ({@link isPartnerProtocolRefusal}), else `undefined`.
 */
export function olderVersionOf(err: unknown): OlderVersionSide | undefined {
  const link = firstLinkBehindTransportWraps(err);
  return link instanceof PartnerProtocolRefusalError
    ? link.olderVersion
    : undefined;
}

/**
 * Whether `err` is the refusal of a partner whose first frame of the PSI phase
 * was its local-fault abort (`exchange/stillWorking.ts`): a partner on an
 * earlier build, or one on this build whose run faulted before its first
 * still-working frame, which this party cannot tell apart.
 */
export function isPartnerStopAtMatchingStart(err: unknown): boolean {
  const link = firstLinkBehindTransportWraps(err);
  return (
    link instanceof PartnerProtocolRefusalError &&
    link.cause instanceof PeerAbortError &&
    link.cause.partnerReason === LOCAL_FAULT_ABORT_REASON
  );
}

/**
 * Whether `err` is a split PSI operation that stopped on a part reporting no
 * progress ({@link ShardStalledError}).
 */
export function isShardStalled(err: unknown): boolean {
  return firstLinkBehindTransportWraps(err) instanceof ShardStalledError;
}

/**
 * The first link of `err`'s cause chain that is not a `transport`-kind
 * {@link ConnectionError}, walking at most {@link MAX_ERROR_CAUSE_DEPTH}
 * links; `err` itself when it is not one. The message bridge
 * (`fromEventConnection`) wraps every send and poll failure that way, so a
 * {@link UsageError} the file-sync transport raised, an
 * {@link InternalConsistencyError}, a partner refusal, or an
 * {@link AuthenticationError} reaches a command boundary behind it. Any other
 * kind ends the walk, so a `security` failure keeps its own class whatever it
 * wraps. A {@link PeerAbortError} is `transport`-kind but ends the walk too:
 * it is the failure itself, not a wrap.
 */
export function firstLinkBehindTransportWraps(err: unknown): unknown {
  let link: unknown = err;
  for (
    let depth = 0;
    depth < MAX_ERROR_CAUSE_DEPTH &&
    link instanceof ConnectionError &&
    link.kind === "transport" &&
    !(link instanceof PeerAbortError);
    depth++
  )
    link = link.cause;
  return link;
}

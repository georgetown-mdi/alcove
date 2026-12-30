// The abort frame of the key exchange (kex.ts), which either side sends in place
// of its next message when it refuses the partner's.

import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";

/** The abort of the key exchange that states no cause. */
export const KEY_EXCHANGE_ABORT = { kexMsg: "abort" } as const;

/**
 * Whether `frame` is an abort of the key exchange, read off the `kexMsg`
 * discriminant alone.
 */
export function isKeyExchangeAbort(frame: unknown): boolean {
  return (
    typeof frame === "object" &&
    frame !== null &&
    (frame as { kexMsg?: unknown }).kexMsg === "abort"
  );
}

const PARTNER_ABORTED_KEY_EXCHANGE = annotationKey<true>(
  "partner aborted key exchange",
);

/** `error`, marked as raised after reading the partner's abort of the key
 * exchange. */
export function markPartnerAbortedKeyExchange<E extends object>(error: E): E {
  return annotate(error, PARTNER_ABORTED_KEY_EXCHANGE, true);
}

/**
 * Whether `error`, or a link of its cause chain, was raised after reading the
 * partner's abort of the key exchange, so the partner's run is not waiting.
 */
export function partnerAbortedKeyExchange(error: unknown): boolean {
  return annotationOf(error, PARTNER_ABORTED_KEY_EXCHANGE) === true;
}

const PARTNER_STOPPED_KEY_EXCHANGE = annotationKey<true>(
  "partner stopped key exchange",
);

/** `error`, marked as {@link markPartnerAbortedKeyExchange} does and as
 * raised on an abort that states nothing ({@link KEY_EXCHANGE_ABORT}), with no
 * check of this side's failed. */
export function markPartnerStoppedKeyExchange<E extends object>(error: E): E {
  return annotate(
    markPartnerAbortedKeyExchange(error),
    PARTNER_STOPPED_KEY_EXCHANGE,
    true,
  );
}

/**
 * Whether `error`, or a link of its cause chain, was raised on an abort of the
 * key exchange that states nothing, with no check of this side's failed: what
 * a partner that starts again sends this run over SFTP
 * (docs/spec/FILE_SYNC_RUN.md, Clearing an interrupted run). The abort is not
 * authenticated, so it does not show who sent it.
 */
export function partnerStoppedKeyExchange(error: unknown): boolean {
  return annotationOf(error, PARTNER_STOPPED_KEY_EXCHANGE) === true;
}

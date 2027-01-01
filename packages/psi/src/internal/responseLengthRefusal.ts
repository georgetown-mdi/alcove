// A PSI receiver's refusal of the partner's response for its length, and the
// abort that tells the partner of it on every transport: the partner sent the
// response and is parked on the frame after it, so without the abort it ends
// on the channel close instead (docs/spec/LINKAGE_MESSAGES.md, A response of another
// element count is refused).
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import {
  abortOnFailure,
  PSI_RESPONSE_LENGTH_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";

import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PartnerProtocolRefusalError } from "@alcove/errors/errors";

const RESPONSE_LENGTH_REFUSAL = annotationKey<true>(
  "a PSI response refused for its length",
);

/** `refusal`, marked as the refusal of a PSI response for its length. */
export function asResponseLengthRefusal(
  refusal: PartnerProtocolRefusalError,
): PartnerProtocolRefusalError {
  return annotate(refusal, RESPONSE_LENGTH_REFUSAL, true);
}

/**
 * Runs `step`, and where it raises a refusal {@link asResponseLengthRefusal}
 * marked, sends the partner {@link PSI_RESPONSE_LENGTH_ABORT_REASON} on
 * `conn` before the refusal propagates. Any other failure propagates
 * unchanged.
 */
export function abortOnResponseLengthRefusal<T>(
  conn: MessageConnection,
  step: () => T | Promise<T>,
): Promise<T> {
  return abortOnFailure(
    conn,
    (err) =>
      annotationOf(err, RESPONSE_LENGTH_REFUSAL, { ownOnly: true })
        ? PSI_RESPONSE_LENGTH_ABORT_REASON
        : undefined,
    step,
  );
}

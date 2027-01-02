// Names the algorithm list a dial found nothing in common on, from the words
// ssh2 rejects it with: its structured `level` does not survive
// ssh2-sftp-client's wrapper (measured). A server can write the same words in
// its SSH_MSG_DISCONNECT, so a caller may decide nothing by them beyond which
// fixed text to show.
// docs/spec/SFTP_STACK.md#key-exchange-ciphers-and-delete-of-a-missing-path

import { findInCauseChain } from "@alcove/errors/failureAnnotation";

/** What ssh2's rejection contains when no key exchange method is shared. */
export const KEX_NEGOTIATION_FAILURE_FRAGMENT =
  "no matching key exchange algorithm";

/** What ssh2's rejection contains when no host key type is shared. */
const HOST_KEY_NEGOTIATION_FAILURE_FRAGMENT = "no matching host key format";

/** What an SSH server that answered shares none of with this process. */
export type NothingSharedDiagnosis =
  { kind: "no-shared-key-exchange" } | { kind: "no-shared-host-key-type" };

/**
 * The diagnosis for a dial `error` whose cause chain holds one of ssh2's two
 * negotiation failures, or undefined.
 *
 * @internal
 */
export function nothingSharedDiagnosisOf(
  error: unknown,
): NothingSharedDiagnosis | undefined {
  return findInCauseChain<NothingSharedDiagnosis>(error, (link) => {
    if (!(link instanceof Error)) return undefined;
    if (link.message.includes(KEX_NEGOTIATION_FAILURE_FRAGMENT))
      return { kind: "no-shared-key-exchange" };
    if (link.message.includes(HOST_KEY_NEGOTIATION_FAILURE_FRAGMENT))
      return { kind: "no-shared-host-key-type" };
    return undefined;
  });
}

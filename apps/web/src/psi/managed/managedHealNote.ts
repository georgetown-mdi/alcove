/**
 * What a managed run states of a previous secret: the notice of one it could
 * not remove, and the note of a key exchange that completed under one,
 * healing a run cut between the two saves of a rotation
 * (docs/spec/MANAGED_EXCHANGE_RECORD.md, "Persisted across runs",
 * `healedCutRotation`). Both sides state the note, so that a heal cannot hide
 * a copy of the exchange running elsewhere.
 */

import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedRunSecretUsed } from "./managedExchangeRun";

/** The step for a second copy, on the side that kept the previous secret:
 * over WebRTC the acceptor, which cannot re-invite. */
const AHEAD_SECOND_COPY_STEP =
  "If they did, ask your partner to re-invite you, so that only one copy runs.";

/** The step for a second copy, on the side whose partner kept it: over
 * WebRTC the inviter. */
const BEHIND_SECOND_COPY_STEP =
  "If it does, re-invite your partner, so that only one copy runs.";

/** The live note of the side that kept the previous secret, the one ahead. */
const AHEAD_RUN_NOTE =
  "This run recovered from the last run, cut off before your partner saved " +
  "the new secret. If no run stopped partway, ask your partner whether they " +
  `ran another copy. ${AHEAD_SECOND_COPY_STEP}`;

/** The live note of the side whose partner kept it, the one behind. */
const BEHIND_RUN_NOTE =
  "This run recovered from a run that stopped partway. If no run of yours " +
  "did, check whether this exchange also runs from another copy. " +
  BEHIND_SECOND_COPY_STEP;

/** The note of an exchange that runs over SFTP, live and recorded. The shared
 * directory assigns the roles each run, so it names neither party, and its
 * step is a re-invite from whichever side invited. */
const SFTP_HEAL_NOTE =
  "This run recovered from an earlier run that stopped partway. If no run of " +
  "yours or your partner's did, this exchange may also run from another " +
  "copy: re-invite your partner, or ask them to re-invite you, so that only " +
  "one copy runs.";

/**
 * The note a run states once both sides saved the next secret: the ahead
 * side's where this side used its previous secret, the behind side's where
 * the partner used its own, and `undefined` for a key exchange both completed
 * under the current secret. A run over SFTP states its own note.
 */
export function managedHealNote(
  secretUsed: ManagedRunSecretUsed,
  overSftp: boolean,
): string | undefined {
  if (secretUsed.local !== "previous" && secretUsed.partner !== "previous")
    return undefined;
  if (overSftp) return SFTP_HEAL_NOTE;
  return secretUsed.local === "previous" ? AHEAD_RUN_NOTE : BEHIND_RUN_NOTE;
}

/**
 * The notice of a completed run that could not remove the previous secret
 * from its record (`TermsRotation.previousSecretKept`). Both sides hold the
 * new secret by then, so the next run works as usual.
 */
export const PREVIOUS_SECRET_KEPT_RUN_NOTICE =
  "This run finished, but could not remove the previous shared secret from " +
  "this device. A later run replaces it.";

/**
 * The note the run history states beside a completed run marked
 * `healedCutRotation`. Over WebRTC it is chosen by the record's side: only the
 * acceptor keeps a previous secret, so the acceptor of a heal run was the side
 * ahead and the inviter the side behind. Over SFTP the entry does not record
 * which side was ahead, so the note names neither.
 */
export function recordedHealNote(
  record: Pick<ManagedExchangeRecord, "side" | "exchangeFile">,
): string {
  if (record.exchangeFile.connection.channel === "sftp") return SFTP_HEAL_NOTE;
  return record.side === "acceptor"
    ? "This run recovered from the one before, cut off before your partner " +
        "saved the new secret. If no run stopped partway, ask your partner " +
        `whether they ran another copy. ${AHEAD_SECOND_COPY_STEP}`
    : "This run recovered from a run before it that stopped partway. If no " +
        "run of yours did, check whether this exchange also runs from " +
        `another copy. ${BEHIND_SECOND_COPY_STEP}`;
}

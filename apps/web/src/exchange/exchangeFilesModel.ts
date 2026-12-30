import {
  safeParseFileSyncOptions,
  withRetainModeImplications,
} from "@alcove/connection-settings/connection";

import {
  PEER_ID_SHAPE_MESSAGE,
  PEER_ID_TEMPLATE_SHAPE_MESSAGE,
  isAdmissiblePeerId,
  isAdmissiblePeerIdTemplate,
} from "@alcove/console-job-api/intentSchemas";

import type { JobExchangeOptions } from "@alcove/console-job-api/intentSchemas";

/**
 * The pure model behind the "Exchange files" authoring card: how the
 * operator's retain-mode and file-sync choices become the tuning `options` a
 * server job takes, and what the card refuses before the run starts.
 *
 * No React and no I/O, so the implication chain, the schema-rejection path, and
 * the emitted option block are the tested boundary. Every rule about the values
 * themselves is @alcove/connection-settings's: {@link withRetainModeImplications} resolves what retain
 * mode implies and {@link safeParseFileSyncOptions} decides whether a combination
 * is admissible, so the card can neither drift from the CLI nor invent a stricter
 * rule of its own.
 */

/** The heading of the "Exchange files" authoring card. */
export const EXCHANGE_FILES_HEADING = "How files are handled";

/** The label of the card's control that sets this party's `peer_id`. */
export const PEER_ID_LABEL = "Name for this side";

/** The label of the card's control that sets `retain_files`. */
export const RETAIN_FILES_LABEL = "Keep every exchange file";

/** The label of the card's control that sets `timestamp_in_filename`. */
export const TIMESTAMPS_LABEL = "Timestamped filenames";

/** The label of the card's control that sets `lockless_rendezvous`. */
export const LOCKLESS_RENDEZVOUS_LABEL = "Lockless rendezvous";

/** The label of the card's control that sets `write_without_renaming`. */
export const WRITE_WITHOUT_RENAMING_LABEL = "Write files without renaming them";

/**
 * A file-sync toggle as the card holds it. `auto` leaves the field unset, so
 * retain mode's implication (or the schema's own default) decides it; `on` and `off`
 * state it explicitly, exactly as the CLI's flag and its negation do.
 *
 * The three states are not decoration: stating `on` is how an operator gets a
 * `peer_id` without retain mode (the schema requires `timestamp_in_filename` for one),
 * and stating `off` is how they can author a combination it refuses -- which
 * the card shows as a form problem rather than a failed run.
 */
export type FileSyncToggle = "auto" | "on" | "off";

/** The operator's authored file-handling choices for one exchange. `peerId` is
 * held as the raw field text; blank means unset. `loadedPeerIdTemplate` is a
 * mounted configuration's `peer_id` when it holds fields, which the name
 * control does not take: while `peerId` still equals it, the card admits it. */
export interface ExchangeFilesDraft {
  retainFiles: boolean;
  timestampInFilename: FileSyncToggle;
  locklessRendezvous: FileSyncToggle;
  peerId: string;
  loadedPeerIdTemplate?: string;
  writeWithoutRenaming: boolean;
}

/** The card's starting state: retain mode off and every other choice left to
 * the library's defaults, which is the behaviour a console exchange has today.
 */
export const EXCHANGE_FILES_DEFAULT: ExchangeFilesDraft = {
  retainFiles: false,
  timestampInFilename: "auto",
  locklessRendezvous: "auto",
  peerId: "",
  writeWithoutRenaming: false,
};

/**
 * What the card states while writing without renaming is on: the assumption
 * the CLI's start warning names (docs/EXCHANGE_REFERENCE.md,
 * write_without_renaming), shown while the operator can still turn it off.
 */
export const WRITE_WITHOUT_RENAMING_NOTICE =
  "Use this only if the shared folder never passes a file to your partner " +
  "while it is still being written. Alcove cannot check this.";

/**
 * What the card states about retain mode before the run starts, mirroring the
 * fact the CLI announces at run time (`announceRetainMode`): both sides must
 * set the same trio, and a mismatch is only detected at rendezvous. Stated up
 * front here because the console is where the operator can still act on it --
 * by telling their partner -- rather than after a failed run.
 */
export const RETAIN_MODE_BILATERAL_NOTICE =
  "Your partner must turn on the same three settings (retain, timestamped " +
  "filenames, lockless rendezvous) on their side. A mismatch is only " +
  "discovered when the two sides connect, and the exchange then stops with " +
  "an error. A later exchange can reuse the shared folder: it ignores the " +
  "files an earlier one kept, as long as each run writes new file names. " +
  "A fixed name for this side repeats the same names, so leave it blank, " +
  "or give peer_id date and time fields in a configuration file, for " +
  "example site-%Y%m%d%H%M%S.";

/** Why the card shows keeping every exchange file on and locked where this
 * party reads from one folder and writes to another: a run takes separate
 * folders only in retain mode. */
export const SPLIT_PAIR_RETAIN_LOCKED_REASON =
  "Always on with separate folders.";

/** The draft a run takes: the operator's own, with retain mode on where the
 * connection requires it. Applied at each read, never written back, so a
 * connection edited to one folder leaves the operator's own choice in place. */
export function withRequiredRetain(
  draft: ExchangeFilesDraft,
  retainRequired: boolean,
): ExchangeFilesDraft {
  return retainRequired && !draft.retainFiles
    ? { ...draft, retainFiles: true }
    : draft;
}

/** Resolve a {@link FileSyncToggle} to the boolean the option block holds, or
 * undefined for `auto` (the field is left off entirely). */
function toggleValue(toggle: FileSyncToggle): boolean | undefined {
  if (toggle === "on") return true;
  if (toggle === "off") return false;
  return undefined;
}

/**
 * The tuning `options` block a draft contributes to a job intent, or undefined
 * when the operator changed nothing (so the intent omits the block and the
 * composed config holds no `options` at all).
 *
 * Retain mode's implications are resolved through @alcove/connection-settings's
 * {@link withRetainModeImplications}: turning retain on and leaving the other two
 * on `auto` yields all three, exactly as `--retain-files` alone does at the
 * command line. An explicitly-off toggle is left as the operator stated it, so
 * the contradiction reaches {@link exchangeFilesProblems} rather than being
 * silently corrected.
 */
export function exchangeFilesOptions(
  draft: ExchangeFilesDraft,
): JobExchangeOptions | undefined {
  const timestampInFilename = toggleValue(draft.timestampInFilename);
  const locklessRendezvous = toggleValue(draft.locklessRendezvous);
  const peerId = draft.peerId.trim();
  const stated: JobExchangeOptions = {
    ...(draft.retainFiles ? { retainFiles: true } : {}),
    ...(timestampInFilename !== undefined ? { timestampInFilename } : {}),
    ...(locklessRendezvous !== undefined ? { locklessRendezvous } : {}),
    ...(peerId !== "" ? { peerId } : {}),
    ...(draft.writeWithoutRenaming ? { writeWithoutRenaming: true } : {}),
  };
  const resolved = withRetainModeImplications(stated);
  return Object.keys(resolved).length === 0 ? undefined : resolved;
}

/** Why keeping every file is refused with timestamped filenames off. */
const RETAIN_NEEDS_TIMESTAMPS =
  `"${RETAIN_FILES_LABEL}" needs timestamped filenames. Set ` +
  `"${TIMESTAMPS_LABEL}" to "On" or "Automatic".`;

/** Why keeping every file is refused with the lockless rendezvous off. */
const RETAIN_NEEDS_LOCKLESS =
  `"${RETAIN_FILES_LABEL}" needs acknowledgement files. Set ` +
  `"${LOCKLESS_RENDEZVOUS_LABEL}" to "On" or "Automatic".`;

/** Why a name for this side is refused without timestamped filenames. */
const NAME_NEEDS_TIMESTAMPS =
  `"${PEER_ID_LABEL}" needs timestamped filenames. Set ` +
  `"${TIMESTAMPS_LABEL}" to "On", or leave the name blank.`;

/** Why the one name the exchange keeps for itself is refused. */
const NAME_RESERVED =
  'The exchange uses the name "temp" itself. Choose another name.';

/** The card's controls a refused combination is changed at. */
type CheckedFilesField =
  "timestampInFilename" | "locklessRendezvous" | "peerId";

/**
 * Everything wrong with the draft, in the order of
 * {@link exchangeFilesFieldProblems}. The run is blocked while this is
 * non-empty, so a combination a run would refuse is caught here, at authoring
 * time, instead of failing the job.
 */
export function exchangeFilesProblems(
  draft: ExchangeFilesDraft,
): Array<string> {
  return Object.values(exchangeFilesFieldProblems(draft));
}

/** The settings @alcove/connection-settings's schema refuses `options` at. */
function refusedAt(options: JobExchangeOptions) {
  const validation = safeParseFileSyncOptions(options);
  const issues = validation.success ? [] : validation.error.issues;
  return (field: keyof JobExchangeOptions) =>
    issues.find((issue) => issue.path.includes(field))?.message;
}

/**
 * What is wrong with the draft, as the message each control shows -- empty
 * when it is admissible. Retain mode's two requirements are shown at the
 * control that is off, not at retain mode's own, which a connection can hold
 * on.
 *
 * The peer-id SHAPE rule is this boundary's ({@link isAdmissiblePeerId}: the
 * label becomes a filename in a server-owned directory). Which other
 * combinations are refused is the schema's to say, so the console never states a
 * rule the CLI does not enforce. Its messages name the configuration's keys, so
 * the card's own words stand in for them.
 */
export function exchangeFilesFieldProblems(
  draft: ExchangeFilesDraft,
): Partial<Record<CheckedFilesField, string>> {
  const options = exchangeFilesOptions(draft) ?? {};
  const nameProblem = peerIdProblem(draft, options);
  return {
    ...(refusedAt({ ...options, locklessRendezvous: true })("retainFiles") !==
      undefined && { timestampInFilename: RETAIN_NEEDS_TIMESTAMPS }),
    ...(refusedAt({ ...options, timestampInFilename: true })("retainFiles") !==
      undefined && { locklessRendezvous: RETAIN_NEEDS_LOCKLESS }),
    ...(nameProblem !== undefined && { peerId: nameProblem }),
  };
}

function peerIdProblem(
  draft: ExchangeFilesDraft,
  options: JobExchangeOptions,
): string | undefined {
  const { peerId } = options;
  if (peerId === undefined) return undefined;
  if (!isAdmissiblePeerId(peerId)) {
    if (peerId !== draft.loadedPeerIdTemplate) return PEER_ID_SHAPE_MESSAGE;
    if (!isAdmissiblePeerIdTemplate(peerId))
      return PEER_ID_TEMPLATE_SHAPE_MESSAGE;
  }
  if (refusedAt(options)("peerId") === undefined) return undefined;
  const refusedAnyway = refusedAt({ ...options, timestampInFilename: true })(
    "peerId",
  );
  if (refusedAnyway === undefined) return NAME_NEEDS_TIMESTAMPS;
  return peerId === "temp" ? NAME_RESERVED : refusedAnyway;
}

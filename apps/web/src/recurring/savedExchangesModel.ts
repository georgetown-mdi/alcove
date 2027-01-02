/**
 * The pure model behind the saved-exchanges affordance: turning a stored managed
 * record and its local sibling state into the small, accurate summary the lobby's run
 * list shows -- the label, this party's side, a one-line last-run status, the
 * schedule's due-ness where one is agreed on, and the derived backup state. No
 * React, no IndexedDB: the store reads and the actions live
 * in the components, so the display derivation is unit-testable in Node.
 */

import { ONE_FOLDER_AGAINST_TWO } from "@alcove/failure-causes/failureCause";

import {
  BLANK_COLUMN_LABEL,
  blankColumnsClause,
  notAllowedBlank,
} from "@psi/blankColumns";
import {
  BLANK_COLUMN_UNNAMED_CLAUSE,
  MISSING_INPUT_CLAUSE,
  SINGLE_COLUMN_INPUT_CLAUSE,
  SINGLE_COLUMN_INPUT_STEP,
  changedServerKeyStands,
  fileHandlingMismatchStep,
  recordedRelayStep,
  scheduledRunFollows,
} from "@psi/managed/managedFailureNotice";
import {
  OVERSIZED_INPUT_CLAUSE,
  tooLargeFailureClause,
} from "@psi/managed/managedFailureCopy";
import {
  automaticBackupOnMarker,
  deriveManagedBackupState,
} from "@psi/managed/managedBackupState";
import {
  channelThisAppDoesNotRun,
  managedSigningFingerprint,
  runnableManagedExchange,
} from "@psi/managed/managedExchangeRecord";
import {
  managedStandingConditionTier,
  partnerStorageReach,
  readManagedFailure,
  storageReach,
} from "@psi/managed/managedFailureTiers";
import {
  noLastRunText,
  raisedStandingCondition,
  unusablePartnerDataRun,
} from "@psi/managed/managedRecordLastRun";
import { managedExchangeLapsed } from "@psi/managed/managedExpiry";
import { managedScheduledRunHold } from "@psi/managed/managedRunHold";
import { recordedPartnerCertificateTrust } from "@psi/managed/managedRecordPartnerCertificate";
import { runHoldRowLine } from "@psi/managed/managedRunHoldLine";
import { turnKeyFailureText } from "@psi/transport/providerTurn";

import { dateLabel, dateTimeLabel } from "@psi/formatting";

import {
  configurationOnlyStatus,
  sidelessRowLabel,
} from "./managedConfigurationModel";
import {
  repeatedMissCoordination,
  scheduleDueLine,
  scheduleDueness,
} from "./scheduleSurfacingModel";

import type {
  ManagedElsewhereChannel,
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  ManagedExchangeSide,
} from "@psi/managed/managedExchangeRecord";
import type {
  ManagedFailureTier,
  ManagedStandingTier,
  PartnerStorageReach,
  StorageReach,
} from "@psi/managed/managedFailureTiers";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { ManagedFolderBackupLocation } from "@psi/managed/managedBackupState";
import type { ManagedLocalState } from "@psi/managed/managedLocalState";
import type { TurnKeyFailure } from "@psi/transport/providerTurn";

/** This party's side, as the run list names it: the operator recognizes who
 * sent the invitation more readily than the wire roles. Shared with the
 * read-failed recovery listing so both surfaces name the side identically. */
export const SIDE_LABEL: Record<ManagedExchangeSide, string> = {
  inviter: "You sent the invitation",
  acceptor: "You accepted",
};

/** What a row names in the side position: this party's side, or the channel
 * for a configuration on one that names no side. The saved-exchanges list and
 * the read-failed recovery listing both derive it here. */
export function rowSideLabel(
  side: ManagedExchangeSide | undefined,
  elsewhereChannel: ManagedElsewhereChannel | undefined,
): string {
  return side !== undefined
    ? SIDE_LABEL[side]
    : sidelessRowLabel(elsewhereChannel);
}

/** The derived backup state a row shows, phrased for the list. `"backed-up"`
 * holds the date phrase for the quiet green line, and the automatic backup a
 * scheduled run wrote where the marker records one; `"backup-needed"` is the
 * one actionable state. */
type SavedExchangeBackup =
  | {
      kind: "backed-up";
      asOf: string;
      folderBackup?: ManagedFolderBackupLocation;
    }
  | { kind: "backup-needed" }
  | { kind: "not-applicable" };

/** The schedule lines a row holds for a record with an agreed schedule: where
 * the recurrence stands at the row's `now`, and the coordination line a run of
 * missed windows earns (see {@link ./scheduleSurfacingModel.ts}). */
interface SavedExchangeScheduleLines {
  /** Where the recurrence stands: a window open now, or the next one. */
  dueLine: string;
  /** The escalated coordination lines, once the record's consecutive-miss
   * count reaches the threshold; absent below it. */
  miss?: { lead: string; detail: string; link: string };
}

/** One row in the saved-exchanges run list: everything the list renders for a
 * stored record, plus the record `id` the run action dispatches on. */
export interface SavedExchangeRow {
  /** The record's id, keying the row and the run action. */
  id: string;
  /** The operator's display label; may be empty (the field has no minimum). */
  label: string;
  /** The partner's name from the exchange's last run here, for a row with no
   * label: escaped, and the partner's own word
   * ({@link ./managedDetailModel.ts}'s `PARTNER_NAME_NOTE`). */
  partnerName?: Displayable;
  /** This party's side, as the list names it (see {@link SIDE_LABEL}), or the
   * channel for a configuration on one that names no side. */
  sideLabel: string;
  /** A one-line status summary of the last run and the expiry state. */
  status: string;
  /** Whether the stored secret has lapsed as of the row's `now`: the run action
   * is still offered (the launch shows the benign expiry state and points at
   * re-invite), but the list names the lapse regardless. */
  expired: boolean;
  /** The derived backup state for the row (see {@link SavedExchangeBackup}). */
  backup: SavedExchangeBackup;
  /** Whether the record holds no shared secret: a configuration imported from
   * the command line, which edits and exports here and runs there -- every
   * record on a channel this app does not run among them. Derived from the
   * record's own shape, never from a stored flag, so the row withholds the Run
   * affordance for the same reason the exchange's own surface does. */
  configurationOnly: boolean;
  /** The schedule lines, for a record that holds an agreed schedule (see
   * {@link scheduleLines}). Absent otherwise, so a row for an exchange nobody
   * scheduled says nothing about scheduling. */
  schedule?: SavedExchangeScheduleLines;
  /** The pending relay key registration
   * ({@link relayRegistrationPendingLine}). */
  relayRegistrationLine?: string;
  /** The missing-identity line, for an exchange that signs with an identity
   * this browser does not hold ({@link SIGNING_IDENTITY_MISSING_LINE}). */
  signingIdentityLine?: string;
  /** The warning that an earlier run could not use the partner's data, while no
   * run since has succeeded and {@link status} is about something else. */
  partnerDataLine?: string;
  /** The setting that holds the exchange's runs and where to fix it, while
   * one does ({@link runHoldRowLine}). */
  runHoldLine?: string;
}

/** What a row says where the exchange signs with an identity this browser
 * does not hold: its runs stop before connecting, and the two ways forward. */
export const SIGNING_IDENTITY_MISSING_LINE =
  "Its signing key is not in this browser, so its runs stop before " +
  "connecting. Load the key's file under 'Signing keys' below, " +
  "or choose another key on the exchange's page.";

/**
 * The line a record shows while no registrar has confirmed the relay key of
 * its current secret, or `undefined`: since when, and the step that registers
 * it. An enrolled record whose registration a run can still confirm names the
 * retry before the next run, and the step if the registrar refuses; one whose
 * re-invite's registration was not confirmed, and one naming no registrar,
 * name enrollment.
 */
export function relayRegistrationPendingLine(
  record: ManagedExchangeRecord,
): string | undefined {
  const pendingSince = record.relayRegistrationPendingSince;
  if (pendingSince === undefined) return undefined;
  const since = dateTimeLabel(new Date(pendingSince));
  if (record.relayRegistrar === undefined)
    return (
      `Relay key not confirmed since ${since}. Enroll the exchange under ` +
      "Relay registration."
    );
  if (record.relayRegistrationPendingReason === "reinvite")
    return (
      `Relay key not confirmed since ${since}. Enroll again under Relay ` +
      "registration with the relay-owner token, ticking Replace the key the " +
      "relay holds for this exchange."
    );
  return (
    `Relay key registration pending since ${since}; the next run retries ` +
    "it. If the registrar refuses it, enroll again under Relay registration " +
    "with the relay-owner token."
  );
}

/** The one-line status a failure tier displays as in the list -- a specific but quiet
 * line naming the state and its recovery gist, deferring the full copy (and, for the
 * unexplained tier, the attack framing and the out-of-band confirmation) to the
 * per-exchange surface the row opens. A benign tier is never treated as attack framing
 * here; the unexplained tier displays as "needs you to check with your partner", the
 * plain lead without the checklist. `at` is the last run's phrased instant;
 * `entry` is what the last run recorded beside its outcome;
 * `termsProposalStored` is whether the partner's terms wait on this
 * device for the operator's decision; `reach` is what the storage and
 * partner-storage tiers' next run can do; `signs` is whether the exchange
 * signs its receipts; `trust` is where the exchange stands on a partner
 * certificate its last run refused: `trustable` where the exchange's page
 * offers to trust its fingerprint, `trusted` once the operator has;
 * `scheduled` is whether a scheduled run follows; `relayStep` is what the
 * last run's relay needs, where its connection did not open for want of one;
 * `allowedBlankColumns` is the document's own. */
function tierStatus(
  tier: Exclude<
    ManagedFailureTier,
    "sftp-server-key-changed" | "file-handling-mismatch"
  >,
  at: string,
  entry: Partial<ManagedExchangeLastRun>,
  termsProposalStored: boolean,
  reach: SavedExchangeReach,
  signs: boolean,
  trust: ReturnType<typeof recordedPartnerCertificateTrust>,
  turnKeyFailure: TurnKeyFailure | undefined,
  scheduled: boolean,
  relayStep: string | undefined,
  allowedBlankColumns: ReadonlyArray<string> | undefined,
): string {
  switch (tier) {
    case "expired":
      return "Shared secret expired; re-invite to run again";
    case "input":
      if (entry.missingInput === true)
        return `Last run stopped: ${MISSING_INPUT_CLAUSE} (${at}); put the file there`;
      return entry.oversizedInput === true
        ? `Last run stopped: ${OVERSIZED_INPUT_CLAUSE} (${at}); put a smaller file in place or use the command-line tool`
        : `Last run could not use your input file (${at}); check that it is a CSV file and, if this exchange has a folder, that this app can open it`;
    case "terms-shortfall":
      return entry.singleColumnInput === true
        ? `Last run stopped before connecting: ${SINGLE_COLUMN_INPUT_CLAUSE} (${at}); ${SINGLE_COLUMN_INPUT_STEP}`
        : `Last run stopped before connecting (${at}); settle the terms or use a covering file`;
    case "matching-column-blank":
      if (entry.blankColumns === undefined)
        return `Last run stopped before connecting: ${BLANK_COLUMN_UNNAMED_CLAUSE} (${at}); correct the input file`;
      return (
        `Last run stopped before connecting: ${blankColumnsClause(entry.blankColumns)} (${at}); ` +
        (notAllowedBlank(entry.blankColumns, allowedBlankColumns).length === 0
          ? "you have since allowed this, so run this exchange again"
          : `correct the input file, or tick "${BLANK_COLUMN_LABEL}" on the exchange's page`)
      );
    case "too-large":
      return `Last run stopped: ${tooLargeFailureClause(entry)} (${at}); split your input`;
    case "terms-change":
      return termsProposalStored
        ? `Your partner's terms and yours differ (${at}); review theirs on the exchange's page`
        : `Your partner's terms and yours differ (${at}); run again to review theirs`;
    case "partner-set-too-large":
      return `Last run stopped: your partner's set is too large for this browser (${at}); use the command-line application`;
    case "partner-refused-set":
      return `Last run stopped: your partner's run refused to send its set (${at}); ask your partner`;
    case "partner-storage":
      return `Last run stopped: your partner could not save the new secret (${at}); ${partnerStorageClause(reach.partner)}`;
    case "partner-refused-terms":
      return `Last run stopped: your partner's terms and yours differ (${at}); agree on the terms through a terms update`;
    case "partner-refused-certificate":
      return signs
        ? `Last run stopped: your partner has a different fingerprint for you (${at}); ask your partner to check your fingerprint with you and trust it`
        : `Last run stopped: your partner signs receipts and this exchange does not (${at}); ask your partner to stop signing receipts for it`;
    case "partner-channel-not-reliable":
      return `Last run stopped: your partner's data channel was refused (${at}); ask your partner to connect with the Alcove web app or command-line application`;
    case "refused-partner-certificate":
      if (trust === "trustable")
        return `Last run stopped: your partner presented a different signing certificate (${at}); check it with your partner, then trust it on the exchange's page or ask them to sign with the one on file`;
      if (trust === "trusted")
        return `Last run stopped: your partner presented a different signing certificate (${at}); you trusted its fingerprint, so run this exchange again`;
      return `Last run stopped: your partner's signing certificate was refused (${at}); ask your partner to check how they sign`;
    case "partner-stopped-signing":
      return `Last run stopped: your partner's run did not sign (${at}); ask your partner to sign again, or turn off this exchange's receipt`;
    case "signing-identity-missing":
      return `Last run stopped: this browser could not sign with the exchange's signing key (${at}); load its file under Signing keys`;
    case "turn-provider-credential": {
      if (turnKeyFailure === undefined)
        return `Last run stopped: the exchange's TURN key could not be used (${at}); check its key id and API token under Connection settings`;
      const { row } = turnKeyFailureText(turnKeyFailure, "recorded");
      return `Last run stopped: ${row.problem} (${at}); ${row.step}`;
    }
    case "partner-protocol-refusal":
      return `Last run stopped: your partner's data did not follow the exchange protocol (${at}); check your Alcove versions with your partner`;
    case "partner-data-unusable":
      return partnerDataUnusableLine("Last run", at, scheduled);
    case "partner-stop-at-matching-start":
      return `Last run stopped: your partner's run stopped (${at}); make sure you both run the current version of Alcove`;
    case "custody-unreadable":
      return `Last run stopped before connecting (${at}); part of its stored copy could not be read`;
    case "storage":
      return `Last run could not be saved (${at}); ${storageClause(reach.storage)}`;
    case "partial-rotation":
      return `Probably out of sync with your partner (${at}); re-invite to reconnect`;
    case "imported":
      return "Restored from a backup or key file; import your newest copy or re-invite";
    case "unexplained":
      return `Last run failed (${at}); check with your partner`;
    case "partner-stopped-responding":
      return `Last run stopped: your partner stopped responding (${at}); ask your partner to check their run`;
    case "shard-stalled":
      return `Last run stopped: encrypting or matching the data made no progress (${at}); run the exchange again`;
    case "sftp-connections-refused":
      return `Last run stopped: the SFTP server was refusing connections (${at}); wait a few minutes, then try again`;
    case "sftp-sessions-cut-off":
      return `Last run stopped: the SFTP server kept ending the connection (${at}); ask whoever runs it about its limit on how long a connection may last`;
    case "sftp-server-sent-too-much":
      return `Last run stopped: the SFTP server made this browser hold more data at once than the browser allows (${at}); run it again, and if this keeps happening, tell the server's administrator`;
    case "sftp-sign-in":
      return `Last run stopped: the sign-in to the SFTP server did not succeed (${at}); check the key or password, and if it is wrong or this keeps happening, replace it on the exchange's page or ask the server's administrator`;
    case "sftp-sign-in-key-unusable":
      return `Last run stopped: this browser could not sign with the exchange's SFTP sign-in key (${at}); replace it on its page`;
    case "sftp-sign-in-missing":
      return `Last run stopped: it had no key or password it could use for the SFTP server (${at}); give one on its page`;
    case "other-run-files":
      return `Last run stopped: files from another run were in the exchange folder (${at}); run it from its page to see which`;
    case "shared-name":
      return `Last run stopped: the exchange folder holds a file with this side's name (${at}); run it from its page to see which`;
    case "message-write-unconfirmed":
      return `Last run stopped: a message may or may not have reached your partner (${at}); clear the exchange folder on the server, then both start again`;
    case "no-direct-connection":
      return `Last run stopped: your networks did not allow a direct connection (${at})${onItsPage(relayStep)}`;
    case "transport":
      return `Last run did not complete (${at})${onItsPage(relayStep)}`;
    case "missed":
      // Phrased without naming a window: the outcome is reached at an agreed window
      // and by an attended run whose own wait for the partner expired, and the same
      // line stands for both.
      if (entry.appNotRunning === true)
        return `This app was not running during the window that closed ${at}`;
      return `Your partner did not arrive (${at})`;
    case "none":
      // lastRunStatus, the only caller, phrases every "none" reading before
      // reaching here, so this string reaches no row (savedExchangesModel.test.ts
      // drives each reading).
      return "";
  }
}

/** What a row says of a run that could not use the partner's data. */
function partnerDataUnusableLine(
  run: "Last run" | "A run",
  at: string,
  scheduled: boolean,
): string {
  return (
    `${run} sent your records, but your partner's data could not be used ` +
    `(${at}); contact your partner, since the next ` +
    `${scheduled ? "scheduled " : ""}run sends your records again`
  );
}

/** The row's line for an earlier run that could not use the partner's data,
 * while no run since has succeeded, or `undefined` where there is none or the
 * row's status states it ({@link lastRunStatus}). */
function earlierPartnerDataLine(
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
): string | undefined {
  const run = unusablePartnerDataRun(record);
  if (
    run === undefined ||
    readManagedFailure(record, local, now).tier === "partner-data-unusable"
  )
    return undefined;
  return partnerDataUnusableLine(
    "A run",
    dateTimeLabel(new Date(run.at)),
    scheduledRunFollows(record, now),
  );
}

/** The relay step after a line's instant, where there is one. */
function onItsPage(relayStep: string | undefined): string {
  return relayStep === undefined ? "" : `; on its page, ${relayStep}`;
}

/** The one-line status a STANDING condition displays as: the same quiet register as
 * {@link tierStatus}, phrased for a condition the record carries rather than for the
 * last run -- which may since be a no-show or a success, and saying "last run" of
 * either would be false. `at` is the condition's own instant, and `reach` what
 * a storage or partner-storage condition's next run can do. */
function standingStatus(
  tier: ManagedStandingTier,
  at: string,
  reach: SavedExchangeReach,
): string {
  switch (tier) {
    case "storage":
      return `A run could not save this exchange's secret (${at}); ${storageClause(reach.storage)}`;
    case "partner-storage":
      return `Your partner could not save the new secret (${at}); ${partnerStorageClause(reach.partner)}`;
    case "imported":
      return "Restored from a backup or key file; import your newest copy or re-invite";
    case "unexplained":
      return `A run failed and is unexplained (${at}); check with your partner`;
  }
}

/** What the storage and partner-storage tiers' next run can do, read once
 * per row. */
interface SavedExchangeReach {
  storage: StorageReach;
  partner: PartnerStorageReach;
}

/** What a storage line says after its instant. */
function storageClause(reach: StorageReach): string {
  switch (reach) {
    case "succeeded-since":
      return "a run since then succeeded; clear this on the exchange's page";
    case "next-run-heals":
      return "the next run can still reach your partner";
    case "next-run-may-heal":
      return "the next run may still reach your partner";
    case "reinvite":
      return "re-invite to reconnect";
  }
}

/** What a partner-storage line says after its instant. */
function partnerStorageClause(reach: PartnerStorageReach): string {
  switch (reach) {
    case "succeeded-since":
      return "a run since then succeeded; clear this on the exchange's page";
    case "kept":
      return "the next run can still reach them";
    case "not-kept":
      return "no run can reach them until you re-invite";
    case "not-kept-after-success":
      return "re-invite to reconnect";
  }
}

function changedServerKeyRowStep(record: ManagedExchangeRecord): string {
  const changed = record.lastRun?.changedServerKey;
  if (changed === undefined) return "run this exchange again";
  return changedServerKeyStands(record, changed)
    ? "check it on the exchange's page"
    : "you have since changed the saved server or fingerprint, so run this " +
        "exchange again";
}

const FILE_HANDLING_ROW_STEPS: Readonly<
  Record<ReturnType<typeof fileHandlingMismatchStep>, string>
> = {
  "changed-since":
    "you have since changed this exchange's folders, so run it again",
  folders: `${ONE_FOLDER_AGAINST_TWO}; see the exchange's page`,
  other: "see the exchange's page",
};

/** The last-run status line for a record. A record that has never run is treated as
 * never-run; a succeeded run names its date; a non-succeeded outcome is tiered from the
 * record's own bookkeeping ({@link readManagedFailure}) into its specific,
 * non-alarming state -- the list's quiet form of the tiers the run surface expands.
 *
 * A standing condition takes the line wherever the reading rests on it, so the state
 * keeps its place in the list across every later no-show and success. It does not
 * displace a lapsed bound: the reading checks the lapse first, exactly as the
 * pre-connection check does. */
function lastRunStatus(
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
): string {
  const reading = readManagedFailure(record, local, now);
  const condition = raisedStandingCondition(record);
  const reach: SavedExchangeReach = {
    storage: storageReach(record),
    partner: partnerStorageReach(record, now),
  };
  if (reading.standing && condition !== undefined)
    return standingStatus(
      managedStandingConditionTier(condition, local),
      dateTimeLabel(new Date(condition.since)),
      reach,
    );
  const { tier } = reading;
  if (tier === "none") {
    const { lastRun } = record;
    if (lastRun === undefined) return noLastRunText(record);
    const when = dateTimeLabel(new Date(lastRun.at));
    // The three "none" readings with a recorded entry: a succeeded run, a
    // window an earlier build's schedule skipped, whose standing condition has
    // since been cleared, and a failed SFTP sign-in that an import followed.
    if (lastRun.outcome === "failed") return "No run since you imported it";
    if (lastRun.outcome === "skipped")
      return `A scheduled run was skipped ${when}`;
    if (lastRun.healedCutRotation === true)
      return `Last run succeeded ${when} and recovered from a run that stopped partway; read its note on the exchange's page`;
    return `Last run succeeded ${when}`;
  }
  const at =
    record.lastRun !== undefined
      ? dateTimeLabel(new Date(record.lastRun.at))
      : "";
  if (tier === "sftp-server-key-changed")
    return (
      `Last run stopped: the SFTP server's fingerprint has changed (${at}); ` +
      changedServerKeyRowStep(record)
    );
  if (tier === "file-handling-mismatch")
    return (
      "Last run stopped: your partner handles the exchange files differently " +
      `(${at}); ` +
      FILE_HANDLING_ROW_STEPS[
        fileHandlingMismatchStep(record, record.lastRun?.fileHandling)
      ]
    );
  return tierStatus(
    tier,
    at,
    record.lastRun ?? {},
    local?.termsProposal !== undefined,
    reach,
    managedSigningFingerprint(record) !== undefined,
    recordedPartnerCertificateTrust(record),
    record.lastRun?.turnKeyFailure,
    scheduledRunFollows(record, now),
    recordedRelayStep(record.lastRun),
    record.exchangeFile.allowedBlankColumns,
  );
}

/** The backup state phrased for a row, from the record's local backup marker. A
 * `"backed-up"` state holds the marker's date; a `"backup-needed"` state is the
 * one actionable prompt. */
function backupFor(local: ManagedLocalState | undefined): SavedExchangeBackup {
  const state = deriveManagedBackupState(local?.backup);
  if (state.kind === "backed-up") {
    const folderBackup = automaticBackupOnMarker(local?.backup);
    return {
      kind: "backed-up",
      asOf: dateLabel(new Date(state.backedUpAt)),
      ...(folderBackup !== undefined ? { folderBackup } : {}),
    };
  }
  return { kind: "backup-needed" };
}

/** The clause both backup notes open their warning with: a rotation clears the
 * backup marker, so a marked file holds the stored secret, the one the
 * partner's copy uses. */
const UNTIL_PARTNER_REPLACES_COPY =
  "Until your partner removes their copy or replaces it with a new " +
  "invitation, anyone who can read";

/**
 * The remove confirmation's note on the backup the removal leaves behind:
 * removing deletes only what this browser holds. `folderBackup` is the backup a
 * scheduled run wrote into the working folder, named by folder and file; any
 * other backup marker is a file the operator downloaded or imported from.
 * `undefined` where `backedUp` is false and there is no folder backup.
 */
export function removedBackupNote(
  backedUp: boolean,
  folderBackup: ManagedFolderBackupLocation | undefined,
): string | undefined {
  if (folderBackup !== undefined) {
    const folder =
      folderBackup.folderName === undefined
        ? "your working folder"
        : `the folder "${folderBackup.folderName}"`;
    return (
      `Removing leaves the backup "${folderBackup.fileName}" in ${folder}. ` +
      `${UNTIL_PARTNER_REPLACES_COPY} it can run this exchange as you, so ` +
      "delete it if you no longer need it."
    );
  }
  if (!backedUp) return undefined;
  return (
    `${UNTIL_PARTNER_REPLACES_COPY} a backup file of this exchange can run ` +
    "it as you. Delete any you no longer need."
  );
}

/** The schedule lines for a row: where the recurrence stands at `now`, and the
 * coordination line once the record's own consecutive-miss count has reached the
 * escalation threshold. */
function scheduleLines(
  schedule: ManagedExchangeSchedule,
  record: ManagedExchangeRecord,
  now: number,
): SavedExchangeScheduleLines {
  const coordination = repeatedMissCoordination(schedule, record);
  return {
    dueLine: scheduleDueLine(scheduleDueness(schedule, now, record.lastRun)),
    ...(coordination !== undefined
      ? {
          miss: {
            lead: coordination.rowLead,
            detail: coordination.rowDetail,
            link: coordination.rowLink,
          },
        }
      : {}),
  };
}

/**
 * Derive the display row for a stored record as of `now`, given its local sibling
 * state (its backup and import markers). A record holding no shared
 * secret is a configuration only: it has no run, no lapse, and no backup state,
 * so the row says what it is and the list offers no Run. The last-run status holds a
 * lapsed-`expires` note when the secret has lapsed; the backup state is derived from
 * the marker's presence. `now` is injected so the expiry note is pure and testable.
 *
 * A record with an agreed schedule also has its schedule lines, and one that
 * signs with an identity `heldIdentities` does not hold has its missing-identity
 * line ({@link SIGNING_IDENTITY_MISSING_LINE}). `heldIdentities` is the
 * fingerprints of the identities this browser can sign with, `undefined` where
 * they could not be read, which states nothing. One whose runs are held has
 * its hold line ({@link runHoldRowLine}).
 */
export function savedExchangeRow(
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
  heldIdentities?: ReadonlySet<string>,
): SavedExchangeRow {
  if (!runnableManagedExchange(record))
    return {
      id: record.id,
      label: record.label,
      sideLabel: rowSideLabel(
        record.side,
        channelThisAppDoesNotRun(record.exchangeFile),
      ),
      status: configurationOnlyStatus(record),
      expired: false,
      backup: { kind: "not-applicable" },
      configurationOnly: true,
    };
  const partnerDataLine = earlierPartnerDataLine(record, local, now);
  const relayRegistrationLine = relayRegistrationPendingLine(record);
  const runHold = managedScheduledRunHold(record);
  const signingFingerprint = managedSigningFingerprint(record);
  const signingIdentityMissing =
    signingFingerprint !== undefined &&
    heldIdentities !== undefined &&
    !heldIdentities.has(signingFingerprint);
  return {
    id: record.id,
    label: record.label,
    sideLabel: SIDE_LABEL[record.side],
    status: lastRunStatus(record, local, now),
    ...(partnerDataLine !== undefined && { partnerDataLine }),
    ...(relayRegistrationLine !== undefined && { relayRegistrationLine }),
    ...(signingIdentityMissing && {
      signingIdentityLine: SIGNING_IDENTITY_MISSING_LINE,
    }),
    ...(runHold !== undefined && { runHoldLine: runHoldRowLine(runHold) }),
    expired: managedExchangeLapsed(record, now),
    backup: backupFor(local),
    configurationOnly: false,
    ...(record.schedule !== undefined
      ? { schedule: scheduleLines(record.schedule, record, now) }
      : {}),
  };
}

/** Derive the display rows for the stored records as of `now`, in the store's
 * order, each joined to its local sibling state by record id. */
export function savedExchangeRows(
  records: ReadonlyArray<ManagedExchangeRecord>,
  localState: ReadonlyMap<string, ManagedLocalState>,
  now: number,
  heldIdentities?: ReadonlySet<string>,
): Array<SavedExchangeRow> {
  return records.map((record) =>
    savedExchangeRow(record, localState.get(record.id), now, heldIdentities),
  );
}

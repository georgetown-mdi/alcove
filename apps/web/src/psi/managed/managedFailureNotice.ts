/**
 * What a recurring exchange's failure says, grouped by what the person does
 * next. A group holds the title and the controls; a failure tier holds its
 * group, one line for the cause, what was sent, and the step. The run surface's
 * alert ({@link ../../recurring/managedRunLaunchModel.ts}) and the between-visit
 * notification ({@link ./betweenVisitNotice.ts}) are both composed here, so
 * they give the same cause and step, the notification in fewer words.
 */

import {
  ONE_FOLDER_AGAINST_TWO,
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  PARTNER_FOLDERS_MAY_DIFFER,
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
  PARTNER_STOPPED_RESPONDING_REMEDY,
  SFTP_CONNECTIONS_REFUSED_LINE,
  SFTP_CONNECTIONS_REFUSED_REMEDY,
  SFTP_SESSIONS_CUT_OFF_REMEDY,
  failureCauseSentence,
  formatWaitDuration,
} from "@alcove/failure-causes/failureCause";
import {
  TERMS_DIFFER,
  TERMS_DIFFER_PLAN,
} from "@alcove/failure-causes/termsDifference";
import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { PARTNER_SILENCE_BOUND_MS } from "@alcove/connection-settings/waitDefaults";
import { SPREADSHEET_OR_ZIP_FILE_STEP } from "@alcove/csv/spreadsheetFile";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { WHERE_A_PARTNER_FINDS_ITS_FINGERPRINT } from "@alcove/exchange/signingChecks";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  BLANK_COLUMN_LABEL,
  blankColumnsClause,
  columnsMissingValuesClause,
  notAllowedBlank,
} from "../blankColumns";
import {
  DIRECT_CONNECTION_MAY_BE_BLOCKED,
  NO_DIRECT_CONNECTION_TITLE,
  RELAY_FIXES,
  relayFix,
  savedRelayNotificationStep,
  savedRelayStep,
} from "../transport/relayStep";
import {
  SERVER_SENT_TOO_MUCH_STEP,
  SERVER_SENT_TOO_MUCH_TEXT,
} from "../transport/browserSsh/browserSshErrors";
import { SFTP_FILE_HANDLING_MISMATCH_TITLE } from "../transport/browserSftpFileHandlingMismatch";
import { dateTimeLabel } from "../formatting";
import { namedFingerprints } from "../transport/browserSsh/browserHostKeyMismatch";
import { turnKeyFailureText } from "../transport/providerTurn";

import {
  CHECK_SERVER_KEY_LABEL,
  CLEAR_EXCHANGE_FOLDER_STEP,
  OVERSIZED_INPUT_CLAUSE,
  PARTNER_DATA_UNUSABLE_TITLE,
  PARTNER_KEPT_SECRET_NEXT_RUN_REACHES,
  PARTNER_MAY_HAVE_SECRET_NEXT_RUN_MAY_REACH,
  PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY,
  PARTNER_PROTOCOL_REFUSAL_PROBLEM,
  PARTNER_REFUSED_SET_PROBLEM,
  PARTNER_REFUSED_SET_REMEDY,
  PARTNER_SECRET_NOT_SAVED_PROBLEM,
  PARTNER_SET_TOO_LARGE_PROBLEM,
  PARTNER_SET_TOO_LARGE_REMEDY,
  RAN_ELSEWHERE_IMPORT_REMEDY,
  RECURRING_CERTIFICATE_REMEDY,
  REPLACE_SFTP_SIGN_IN_KEY_STEP,
  SFTP_CONNECTIONS_REFUSED_WEB_REMEDY,
  SFTP_SIGN_IN_REFUSED_TITLE,
  SHARD_STALLED_MESSAGE,
  TERMS_MAY_BE_DISCLOSED,
  TRUSTED_PARTNER_CERTIFICATE_STEP,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
  WEB_KEPT_FILES_STEP,
  capitalized,
  folderOnServer,
  partnerSecretNotSavedKeptRemedy,
  reinviteIfRunsKeepFailing,
  sameNameAfterLeftoverStep,
  sameNameStep,
  tooLargeSetProblem,
} from "./managedFailureCopy";
import {
  managedSftpHostKeyPins,
  managedSftpRunTarget,
  managedSigningFingerprint,
  parseStoredInstant,
  sameHostKeyPins,
} from "./managedExchangeRecord";
import { partnerStorageReach, storageReach } from "./managedFailureTiers";
import { MANAGED_INPUT_FILE_NAME } from "./managedInputHandle";
import { managedExchangeLapsed } from "./managedExpiry";
import { managedWindowReadiness } from "./managedWindowReadiness";
import { meetingPointFromSecret } from "./managedMeetingPoint";
import { partnerCertificateTrust } from "./managedRecordPartnerCertificate";

import type {
  BlankMatchingColumn,
  NoDirectConnectionRelay,
} from "@alcove/failure-causes/failureCause";
import type {
  ManagedChangedServerKey,
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedFileHandlingMismatch,
} from "./managedExchangeRecord";
import type { DivergentPartnerCertificate } from "@alcove/exchange/signingChecks";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedFailureTier } from "./managedFailureTiers";
import type { ManagedLocalState } from "./managedLocalStateShape";
import type { RelayFix } from "../transport/relayStep";

/** The controls below a failure's alert: the re-invite, the out-of-band
 * confirmation and its two-outcome gate, or none. `"retry"` adds none either,
 * and says running again is the step, so the link back to the list is not
 * shown. None of them gates the run control. */
export type ManagedRunRecovery = "reinvite" | "retry" | "confirm" | "none";

/** What the person does next: something on this device, something settled with
 * the partner, another run, a fresh invitation (`"needs-invitation"` where no
 * run works without it), or the out-of-band confirmation of a partner this run
 * could not verify. */
export type ManagedFailureGroup =
  | "fix-here"
  | "ask-partner"
  | "run-again"
  | "new-invitation"
  | "needs-invitation"
  | "confirm";

const GROUPS: Readonly<
  Record<
    ManagedFailureGroup,
    { title: string; recovery: ManagedRunRecovery; recurs?: string }
  >
> = {
  "fix-here": {
    title: "You need to do something before the next run",
    recovery: "none",
    recurs: "Later runs stop the same way until this is fixed.",
  },
  "ask-partner": {
    title: "You need to settle something with your partner",
    recovery: "none",
    recurs: "Later runs stop the same way until this is settled.",
  },
  "run-again": { title: "The run could not be completed", recovery: "retry" },
  // "May": the next run can still reach the partner after some failed saves.
  "new-invitation": {
    title: "This exchange may need a fresh invitation",
    recovery: "reinvite",
  },
  "needs-invitation": {
    title: "This exchange needs a fresh invitation",
    recovery: "reinvite",
  },
  confirm: {
    title: "This run failed and needs you to check with your partner",
    recovery: "confirm",
  },
};

/** What a failure states about what the run sent, `"unstated"` where the tier
 * does not show it. */
type FailureSent =
  | "nothing-left"
  | "nothing-sent"
  | "no-key-or-payload"
  | "terms-may-be-sent"
  | "unstated";

const SENT_LINES: Readonly<Record<FailureSent, string>> = {
  "nothing-left":
    "The run stopped before connecting, and nothing left this device.",
  "nothing-sent": "The run stopped before anything was sent to your partner.",
  "no-key-or-payload": "No linkage key or payload was sent.",
  "terms-may-be-sent": TERMS_MAY_BE_DISCLOSED,
  unstated: "",
};

/** A failure's own lines, and where one reading of a tier differs from the
 * tier's entry in {@link KINDS}. */
export interface ManagedFailureText {
  /** A title in place of the group's, where the group's does not say what a
   * reader who stops at the title must know. */
  title?: string;
  /** What happened, in one line. */
  cause: string;
  /** What to do. */
  step: string;
  /** More of the step, shown on the exchange's page only. */
  onPage?: string;
  /** The notification's shorter lines, each in place of the page's: a system
   * cuts a long notification off, and its reader is not in the app. */
  notification?: { step: string; cause?: string; recurs?: string };
  group?: ManagedFailureGroup;
  sent?: FailureSent;
  /** `false` leaves out the group's line that later runs stop the same way. */
  recurs?: false;
  /** Set where the step is the next run, so the re-invite is for runs that
   * keep failing. */
  reinvite?: "if-runs-keep-failing";
  /** The two fingerprints the page's trust control is bound to. */
  partnerCertificate?: DivergentPartnerCertificate;
  /** Tells apart two readings of a tier that each notify once. */
  tag?: string;
}

/** Which scheduled window's end notifies of a tier: a missed window's alone, a
 * failed run's or a missed window's, or none, which leaves the tier to the
 * next visit. A tier a failed run notifies of is notified after a miss too: a
 * wake can count a window missed before the run that failed, and the plain
 * miss does not say what that failure needs. */
type FailureNotified = "after-miss" | "after-either" | "no";

/** A tier that records a failure. */
export type ManagedFailedTier = Exclude<ManagedFailureTier, "none">;

interface FailureKind {
  group: ManagedFailureGroup;
  sent: FailureSent;
  notified: FailureNotified;
  describe: (
    record: ManagedExchangeRecord,
    local: ManagedLocalState | undefined,
    now: number,
  ) => ManagedFailureText;
}

/** How a party with a saved exchange has its partner apply its terms. */
const SEND_YOUR_TERMS_STEP =
  "To have your partner apply yours, choose Make a terms update under Change " +
  "terms on this exchange's page and send it to them.";

/** A clause that completes "stopped because", as a sentence of its own. */
export function sentence(clause: string): string {
  return `${capitalized(clause)}.`;
}

/** What stopped a run whose input file read as one column, as a lowercase
 * clause. */
export const SINGLE_COLUMN_INPUT_CLAUSE =
  "your input file was read as a single column";

/** The step after {@link SINGLE_COLUMN_INPUT_CLAUSE} in a line of a list or the
 * run history. */
export const SINGLE_COLUMN_INPUT_STEP =
  "the file may use another separator, which you can choose under the " +
  "exchange's Local settings";

/** The input file read as one column, or short of an agreed linkage key. */
export function termsShortfallText(singleColumn: boolean): ManagedFailureText {
  return singleColumn
    ? {
        cause: sentence(SINGLE_COLUMN_INPUT_CLAUSE),
        step:
          "The file may use a different separator. Save it with this " +
          'exchange\'s separator, or change "How your file separates fields" ' +
          "in this exchange's local settings to match your file.",
        notification: {
          step:
            "Save it with this exchange's separator, or open this app and " +
            'change "How your file separates fields" in the exchange\'s local ' +
            "settings.",
        },
        tag: "single-column",
      }
    : {
        cause: "Your input file cannot supply every agreed linkage key.",
        step: "Use a file that can, or set the exchange up again.",
        notification: {
          step:
            "Use a file that has them, or open this app and set the exchange " +
            "up again.",
          cause: "Your input file lacks columns this exchange needs.",
        },
      };
}

/** What a run stopped over where its record could not hold the column's name,
 * as a lowercase clause. */
export const BLANK_COLUMN_UNNAMED_CLAUSE =
  "a column used for matching has no usable value in any row";

const LAST_FOUR_COLUMN_UNNAMED_CLAUSE =
  "a column used for matching holds only the last four digits of a Social " +
  "Security number";

/** The most characters the columns take in a notification, which a system cuts
 * off at its end, where the step is. */
const NOTIFIED_COLUMNS_MAX = 160;

/** Columns the keys match on held no value in any row. The step names the
 * checkbox on the exchange's page, which is offered for the columns named,
 * until `exchangeFile` allows them all to be blank. */
export function matchingColumnBlankText(
  columns: ReadonlyArray<BlankMatchingColumn> | undefined,
  { allowedBlankColumns }: Pick<ExchangeSpec, "allowedBlankColumns">,
): ManagedFailureText {
  if (columns === undefined)
    return {
      cause: sentence(BLANK_COLUMN_UNNAMED_CLAUSE),
      step: "Correct the input file.",
    };
  const clause = blankColumnsClause(columns);
  const shortCause =
    "The run stopped before connecting: " +
    (clause.length <= NOTIFIED_COLUMNS_MAX
      ? clause
      : columns.length === 1
        ? columns[0]?.lastFourOnly === true
          ? LAST_FOUR_COLUMN_UNNAMED_CLAUSE
          : BLANK_COLUMN_UNNAMED_CLAUSE
        : columns.some(({ lastFourOnly }) => lastFourOnly === true)
          ? columnsMissingValuesClause(columns.length)
          : `${columns.length} columns used for matching have no usable ` +
            "value in any row") +
    ".";
  const left = notAllowedBlank(columns, allowedBlankColumns);
  const tag = columns.map(({ name }) => name).join(",");
  if (left.length === 0) {
    const since =
      `You have since allowed ${columns.length === 1 ? "it" : "them"} to ` +
      "be blank";
    return {
      cause: sentence(clause),
      step: `${since}, so run this exchange again.`,
      group: "run-again",
      notification: {
        cause: shortCause,
        step: `${since}, so open this app and run this exchange again.`,
      },
      tag,
    };
  }
  const box =
    `tick "${BLANK_COLUMN_LABEL}" for ` +
    (left.length === 1 ? "the column" : "each column");
  return {
    cause: sentence(clause),
    step: `Correct the input file, or ${box} under Local settings on this page.`,
    notification: {
      cause: shortCause,
      step:
        `Correct the input file, or open this app and ${box} on this ` +
        "exchange's page.",
    },
    tag,
  };
}

/** The input file is over the size the app reads. The limit and the command-line
 * tool are stated as the file picker states them (`fileRejectionMessage` in
 * `components/csvIntake.ts`); the step covers a run that reads its file from the
 * exchange's folder. */
export function oversizedInputText(): ManagedFailureText {
  const maxMb = MAX_CSV_FILE_BYTES / 1024 ** 2;
  return {
    cause: sentence(OVERSIZED_INPUT_CLAUSE),
    step:
      `Put a CSV file under ${maxMb} MB in place (${MANAGED_INPUT_FILE_NAME} ` +
      "in this exchange's folder, where it has one). The command-line tool " +
      "takes larger files.",
    sent: "nothing-left",
    tag: "oversized",
  };
}

/** The input file's first bytes are a spreadsheet's or a zip file's.
 * `inFolder` says the run read it from the exchange's folder, not from a file
 * chosen for the run. */
export function spreadsheetInputText(inFolder: boolean): ManagedFailureText {
  const put = inFolder
    ? `Put the CSV in this exchange's folder as ${MANAGED_INPUT_FILE_NAME}.`
    : "Choose the CSV file again.";
  return {
    cause: "Your input file is a spreadsheet or a zip file, not a CSV.",
    step: `${SPREADSHEET_OR_ZIP_FILE_STEP} ${put}`,
    sent: "nothing-left",
    tag: "spreadsheet",
  };
}

/** What stopped a run whose folder held no input file, as a lowercase
 * clause. */
export const MISSING_INPUT_CLAUSE = `there was no ${MANAGED_INPUT_FILE_NAME} in this exchange's folder`;

/** The exchange's folder held no input file, as the record of a run says it. */
function missingInputText(): ManagedFailureText {
  return {
    cause: sentence(MISSING_INPUT_CLAUSE),
    step: `Put your input there as ${MANAGED_INPUT_FILE_NAME}.`,
    sent: "nothing-left",
    tag: "missing",
  };
}

const SHARED_NAME_CAUSE =
  "The exchange folder holds a file with this side's name, so the run stopped " +
  "without meeting your partner.";

/** This side found a file with its own name in the exchange folder: as the run
 * started, likelier its own leftover, or while it waited, the partner's.
 * `keptFiles` where the files found as it started include ones an exchange
 * kept. */
export function sharedNameText(
  found: "at-entry" | "waiting",
  keptFiles = false,
): ManagedFailureText {
  const change = "ask your partner to change peer_id in their alcove.yaml";
  return {
    cause: SHARED_NAME_CAUSE,
    ...(found === "at-entry"
      ? {
          group: "fix-here",
          step: `${
            keptFiles
              ? WEB_KEPT_FILES_STEP
              : "Check that no one is using this folder, then delete the " +
                "listed files on the server and run again."
          } ${sameNameAfterLeftoverStep(change)}`,
        }
      : {
          group: "ask-partner",
          step: `${sameNameStep(change)}, then run again.`,
        }),
    recurs: false,
  };
}

/** The partner's run refused how this exchange signs, by whether it signs. */
export function partnerRefusedCertificateText(
  signs: boolean,
): ManagedFailureText {
  return {
    cause: failureCauseSentence({
      kind: "partner-refused-certificate",
      certificate: signs ? "divergent" : "absent",
    }),
    step: signs
      ? PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY
      : RECURRING_CERTIFICATE_REMEDY,
    notification: signs
      ? {
          cause:
            "Your partner has a different signing fingerprint on file for you.",
          step: "Ask them to check yours with you and trust it.",
        }
      : {
          step:
            "Ask your partner to stop signing receipts for this exchange, or " +
            "open this app and turn on 'Sign a receipt' for it.",
        },
  };
}

/** Whether `record`'s schedule has a run to come: it is on, the scheduled
 * runner would run its window ({@link managedWindowReadiness}, which also needs
 * a working folder), and the secret does not expire before the next window. */
export function scheduledRunFollows(
  record: ManagedExchangeRecord,
  now: number,
): boolean {
  if (record.schedule === undefined) return false;
  const opensAtMs = parseStoredInstant(record.schedule.nextWindow);
  return (
    !managedExchangeLapsed(record, Math.max(opensAtMs, now)) &&
    managedWindowReadiness(record).blocker === undefined
  );
}

/** What the next run of `record` is called: the scheduled one, with its date
 * unless its window has opened, or where none follows, the next run. */
function nextRunPhrase(record: ManagedExchangeRecord, now: number): string {
  if (record.schedule === undefined || !scheduledRunFollows(record, now))
    return "The next run";
  const opensAtMs = parseStoredInstant(record.schedule.nextWindow);
  return opensAtMs > now
    ? `The next scheduled run, on ${dateTimeLabel(new Date(opensAtMs))},`
    : "The next scheduled run";
}

/** A run that sent this party's records and could not use the partner's data,
 * at `at` where the record states it. Its tag is that run's, so each such run
 * is notified: records went out again. */
export function partnerDataUnusableText(
  record: ManagedExchangeRecord,
  at: string | undefined,
  now: number,
): ManagedFailureText {
  const sent =
    "Your records were sent" +
    (at === undefined ? "" : ` on ${dateTimeLabel(new Date(at))}`);
  const step =
    "Contact your partner: the usual cause is their software or settings. " +
    `${nextRunPhrase(record, now)} sends your records again.`;
  return {
    title: PARTNER_DATA_UNUSABLE_TITLE,
    cause:
      `${sent}, but your partner's data could not be used, so there is no ` +
      "result.",
    step,
    ...(scheduledRunFollows(record, now)
      ? {
          onPage:
            "The schedule stays on unless you turn it off under Run " +
            "schedule.",
        }
      : {}),
    notification: { cause: `${sent}, but there is no result.`, step },
    recurs: false,
    ...(at === undefined ? {} : { tag: at }),
  };
}

/** Why a certificate failing a check every pinned certificate has to pass was
 * refused. Neither offers the trust step: such a certificate can never sign a
 * receipt this exchange accepts. */
const FAILED_CERTIFICATE_CHECKS = {
  unverified: {
    cause:
      "The signing certificate your partner presented does not verify under " +
      "its own key.",
    step:
      "Their signing key is damaged. Ask them to make a new one, then " +
      "run this exchange again.",
  },
  unauthorizedIdentity: {
    cause:
      "The signing certificate your partner presented is for a name other " +
      "than the one in their terms.",
    step:
      "Ask your partner to sign as the name in their terms, then run this " +
      "exchange again.",
  },
} as const;

/**
 * This browser refused the partner's certificate. `refused` is the pin and the
 * presented fingerprint where the refusal was over the pin: the trust step is
 * offered while `record` still pins the refused one, and once it pins the
 * presented one the step is to run again. No step is a new invitation, which
 * leaves the pin as it is.
 */
export function refusedPartnerCertificateText(
  record: ManagedExchangeRecord,
  refused: DivergentPartnerCertificate | undefined,
  failedCheck?: keyof typeof FAILED_CERTIFICATE_CHECKS,
): ManagedFailureText {
  const trust =
    refused === undefined
      ? undefined
      : partnerCertificateTrust(record, refused);
  if (refused === undefined || trust === undefined)
    return failedCheck !== undefined
      ? FAILED_CERTIFICATE_CHECKS[failedCheck]
      : {
          cause:
            "The signing certificate your partner presented is damaged, for " +
            "another name, or not the one this exchange holds for them.",
          step:
            "Ask your partner to check how they sign. If they now sign with " +
            "another key, the next run that meets it shows both " +
            "fingerprints and offers to trust theirs.",
          notification: { step: "Ask your partner to check how they sign." },
        };
  const cause =
    "Your partner presented a signing certificate other than the one this " +
    "exchange holds for them.";
  if (trust === "trusted")
    return {
      cause,
      step: TRUSTED_PARTNER_CERTIFICATE_STEP,
      notification: {
        step:
          "You have since trusted its fingerprint. Open this app and run this " +
          "exchange again.",
      },
      group: "run-again",
    };
  return {
    cause,
    partnerCertificate: refused,
    step:
      "Ask your partner for their fingerprint and check it against the " +
      "presented one on this exchange's page. If they changed signing keys and the presented fingerprint is theirs, choose " +
      `'${TRUST_PRESENTED_FINGERPRINT_LABEL}' there. If they did not ` +
      "change it, ask them to sign with the key whose fingerprint " +
      "is on file. Then run this exchange again.",
    onPage:
      "Where your partner finds their fingerprint: " +
      `${WHERE_A_PARTNER_FINDS_ITS_FINGERPRINT}.`,
    notification: {
      cause: "Your partner presented a different signing certificate.",
      step: "Open this app and check its fingerprint with your partner.",
      recurs: "Later runs stop until this is settled.",
    },
  };
}

/**
 * This browser cannot sign as the exchange does. Without the identity's file,
 * another identity is a new fingerprint for the partner: an inviter's re-invite
 * states it, and an acceptor's partner trusts it at the run it stops.
 * `fingerprint` is the identity a live run looked for, which a record does not
 * keep, so a run read back leaves room for one loaded since.
 */
export function signingIdentityMissingText(
  record: ManagedExchangeRecord,
  fingerprint?: string,
): ManagedFailureText {
  const live = fingerprint !== undefined;
  const cause = live
    ? "This exchange signs its receipts with the signing key whose " +
      `fingerprint is ${fingerprint}, and this browser cannot sign with it.`
    : "This browser did not hold the signing key this exchange used for " +
      "that run.";
  if (!live && managedSigningFingerprint(record) === undefined)
    return {
      cause,
      step: "This exchange signs nothing now, so run it again.",
      notification: {
        step: "This exchange signs nothing now, so open this app and run it again.",
      },
      group: "run-again",
    };
  return {
    cause,
    step:
      "Load the key this exchange signs with from its file, with 'Load " +
      "a signing key from a file' under 'Signing keys' on the home page, " +
      "then run this exchange again.",
    onPage:
      (live
        ? ""
        : "If this browser holds it by now, run the exchange again. ") +
      "Without the file, choose another key under 'Signed receipt' on " +
      "this exchange's page, then " +
      (record.side === "acceptor"
        ? "run this exchange with your partner. Their run stops and shows " +
          "them the fingerprint of the key this exchange signs with now: " +
          "ask them to check it with you and trust it, then run the exchange " +
          "again. Copy yours with 'Copy fingerprint' under 'Signing " +
          "keys' on the home page."
        : "re-invite your partner."),
    notification: {
      cause: "This browser does not hold its signing key.",
      step: "Open this app and load it from its file under 'Signing keys'.",
    },
  };
}

/** The re-invite as a notification's step: only an inviter's app makes the
 * invitation. */
function reinviteNotificationStep(side: ManagedExchangeRecord["side"]): string {
  return side === "acceptor"
    ? "Ask your partner to re-invite you."
    : "Open this app and re-invite your partner.";
}

/** The shared secret passed `expires`. */
export function expiredText(expires: string | undefined): ManagedFailureText {
  return {
    cause:
      expires === undefined
        ? "The shared secret expired."
        : `The shared secret expired ${dateTimeLabel(new Date(expires))}.`,
    step: "Re-invite your partner to run this exchange again.",
    group: "needs-invitation",
  };
}

/** This device could not save the secret a run agreed, by what the next run
 * can still reach. */
export function storageText(
  reach: ReturnType<typeof storageReach>,
  side: ManagedExchangeRecord["side"],
): ManagedFailureText {
  const cause = "A run could not save its new secret on this device.";
  if (reach !== "next-run-heals" && reach !== "next-run-may-heal")
    return {
      cause,
      step:
        "You and your partner may now hold different secrets. Re-invite your " +
        "partner.",
    };
  const next =
    reach === "next-run-heals"
      ? PARTNER_KEPT_SECRET_NEXT_RUN_REACHES
      : PARTNER_MAY_HAVE_SECRET_NEXT_RUN_MAY_REACH;
  return {
    cause,
    step: `${next} ${reinviteIfRunsKeepFailing(side)}`,
    reinvite: "if-runs-keep-failing",
  };
}

/** The partner could not save the secret this device saved, by what the next
 * run can still reach. */
function partnerStorageText(
  record: ManagedExchangeRecord,
  now: number,
): ManagedFailureText {
  const cause = sentence(PARTNER_SECRET_NOT_SAVED_PROBLEM);
  const shortCause = "Your partner could not save this exchange's new secret.";
  const reach = partnerStorageReach(record, now);
  if (reach === "kept")
    return {
      cause,
      step: partnerSecretNotSavedKeptRemedy(record.side),
      notification: {
        cause: shortCause,
        step: partnerSecretNotSavedKeptRemedy(record.side),
      },
      reinvite: "if-runs-keep-failing",
    };
  const afterSuccess = reach === "not-kept-after-success";
  return {
    cause,
    step: afterSuccess
      ? "This exchange needs a fresh invitation, which keeps your terms and " +
        "gives it a new secret."
      : "No run can reach your partner until this exchange gets a fresh " +
        "invitation, which keeps your terms and gives it a new secret.",
    group: "needs-invitation",
    notification: {
      cause: shortCause,
      step: reinviteNotificationStep(record.side),
      ...(afterSuccess ? {} : { recurs: "No run can reach them until then." }),
    },
  };
}

/** The exchange folder held another run's files, `ignoredPastAgeMs` being the
 * age past which a run ignores them, where it is known. */
function otherRunFilesRecordedText(
  ignoredPastAgeMs: number | undefined,
): ManagedFailureText {
  const wait =
    ignoredPastAgeMs === undefined
      ? ""
      : "A run ignores such files once they are more than " +
        `${formatWaitDuration(ignoredPastAgeMs)} old. `;
  const named =
    "if the files are still there, the run stops again, names them, and says " +
    "what to do.";
  return {
    cause:
      "Files from another run were in the exchange folder on the server, so " +
      "this run stopped.",
    step: `${wait}Run the exchange again from this page: ${named}`,
    notification: {
      step: `${wait}Open this app and run the exchange from its page: ${named}`,
    },
  };
}

/** The SFTP server `record` names, whose host its partner may have
 * supplied, as a sentence starts with it. */
function sftpServerName(record: ManagedExchangeRecord): string {
  const target = managedSftpRunTarget(record);
  if (target === undefined) return "The SFTP server";
  const { host, port } = target.connection.server;
  return (
    `The SFTP server ${sanitizeForDisplay(host)}` +
    (port === undefined ? "" : ` (port ${port})`)
  );
}

/** Whether `record` still holds the fingerprints `changed` was refused over,
 * so its next run is refused the same way. */
export function changedServerKeyStands(
  record: ManagedExchangeRecord,
  changed: ManagedChangedServerKey,
): boolean {
  return sameHostKeyPins(managedSftpHostKeyPins(record), changed.saved);
}

/**
 * The SFTP server presented a key other than the saved ones. While `record`
 * still holds the fingerprints `changed` was refused over, it shows both sides
 * and names the control that replaces them; once it holds others, or `changed`
 * is not known, the step is the next run. What was sent is stated only where
 * the entry shows it, and only in `cause`: the notification has its own.
 */
export function changedServerKeyText(
  record: ManagedExchangeRecord,
  changed: ManagedChangedServerKey | undefined,
): ManagedFailureText & { notification: { cause: string } } {
  const cause =
    "The SFTP server presented a fingerprint other than the one saved with " +
    "this exchange.";
  if (changed === undefined)
    return {
      cause,
      step: "Run this exchange again.",
      group: "run-again",
      notification: {
        cause,
        step: "Open this app and run this exchange again.",
      },
      sent: "unstated",
    };
  const sent =
    changed.acceptedBefore === true
      ? "This happened as the run connected again after its connection " +
        "dropped. Alcove did not sign in again, but the run may already " +
        "have sent data."
      : "Alcove did not sign in, and nothing was sent.";
  if (!changedServerKeyStands(record, changed)) {
    const since =
      "You have since changed this exchange's saved server or fingerprint";
    return {
      cause: `${cause} ${sent}`,
      step: `${since}, so run it again.`,
      group: "run-again",
      notification: {
        cause,
        step: `${since}, so open this app and run this exchange again.`,
      },
      sent: "unstated",
    };
  }
  const saved =
    changed.saved.length === 1
      ? "the one saved with this exchange is"
      : "the ones saved with this exchange are";
  const notSaved =
    changed.saved.length === 1
      ? "is not the saved one"
      : "is not one of the saved ones";
  return {
    title: "The SFTP server's fingerprint has changed",
    cause:
      `${sftpServerName(record)} presented the fingerprint ` +
      `${changed.presented}, and ${saved} ` +
      `${namedFingerprints(changed.saved)}. ${sent}`,
    step:
      "Ask the server's administrator for its current fingerprint. If it is " +
      `the one presented, choose "${CHECK_SERVER_KEY_LABEL}" under ` +
      "Connection settings on this exchange's page. If it is not, the SFTP " +
      "relay may lead to another server: ask whoever runs the relay.",
    notification: {
      cause: `The SFTP server's fingerprint ${notSaved}.`,
      step:
        "Ask its administrator for the current one, then open this " +
        "exchange's page in this app.",
    },
    sent: "unstated",
    recurs: false,
    tag: changed.presented,
  };
}

const TEMPORARY_PROBLEM =
  "This is usually a temporary connection problem, not a problem with your " +
  "data.";

/** The step after a failed connection. A re-invite over SFTP names the server
 * and relay the exchange has, so there the step names their settings. */
function tryAgain(record: ManagedExchangeRecord): string {
  return (
    "try again. If it keeps failing, " +
    (managedSftpRunTarget(record) === undefined
      ? "re-invite your partner."
      : "check the SFTP server and relay under Connection settings on this " +
        "page.")
  );
}

/** A failed connection with no cause this browser can name. `siteRelayOff` says
 * it did not open, and that the run left out the relay server this build
 * offers. */
export function transportText(
  record: ManagedExchangeRecord,
  siteRelayOff: boolean,
): ManagedFailureText {
  return {
    cause: TEMPORARY_PROBLEM,
    step: capitalized(tryAgain(record)),
    ...(siteRelayOff
      ? {
          onPage: `${DIRECT_CONNECTION_MAY_BE_BLOCKED} ${savedRelayStep("site-relay-off")}`,
        }
      : {}),
  };
}

/** The folder or folders `record`'s runs use, as a sentence, where it runs over
 * SFTP. An invitation can set them, so {@link folderOnServer} escapes them. */
export function exchangeFoldersSentence(
  record: ManagedExchangeRecord,
): string | undefined {
  const server = managedSftpRunTarget(record)?.connection.server;
  if (server === undefined) return undefined;
  const { path, inboundPath, outboundPath } = server;
  return outboundPath === undefined
    ? `This exchange uses ${folderOnServer(path ?? inboundPath ?? "")}.`
    : `This exchange reads from ${folderOnServer(inboundPath ?? path ?? "")} ` +
        `and writes to ${folderOnServer(outboundPath)}.`;
}

/** Which folders, if any, a mismatch may come down to. Two folders need the
 * files kept, so no other setting, and no run that keeps them in one folder,
 * shows one folder against two. */
function foldersInQuestion(
  mismatch: ManagedFileHandlingMismatch,
): keyof typeof PARTNER_FOLDERS_MAY_DIFFER | undefined {
  if (mismatch.setting !== "retain-files") return undefined;
  if (!mismatch.thisSideOn) return "this-side-one";
  return mismatch.separateFolders === true ? "this-side-two" : undefined;
}

/** What the page and the list say to do about a recorded mismatch: run again
 * where `record`'s folders or kept files have changed since, settle the
 * folders, or settle another setting. */
export function fileHandlingMismatchStep(
  record: ManagedExchangeRecord,
  mismatch: ManagedFileHandlingMismatch | undefined,
): "changed-since" | "folders" | "other" {
  if (mismatch === undefined) return "other";
  const connection = managedSftpRunTarget(record)?.connection;
  if (
    connection !== undefined &&
    mismatch.setting === "retain-files" &&
    ((connection.options?.retainFiles === true) !== mismatch.thisSideOn ||
      (connection.server.outboundPath !== undefined) !==
        (mismatch.separateFolders === true))
  )
    return "changed-since";
  return foldersInQuestion(mismatch) === undefined ? "other" : "folders";
}

/** The two sides handle the exchange files differently. The notification names
 * no folder, since a locked screen can show it. What was sent is in the
 * cause. */
export function fileHandlingMismatchText(
  mismatch: ManagedFileHandlingMismatch | undefined,
  record: ManagedExchangeRecord,
): ManagedFailureText {
  if (mismatch === undefined)
    return {
      title: SFTP_FILE_HANDLING_MISMATCH_TITLE,
      cause:
        "Your partner's run does not handle the exchange files the way this " +
        "side does, so the exchange stopped before any of your data was sent.",
      step:
        "Check with your partner: only one of you may be keeping the files, " +
        `or ${ONE_FOLDER_AGAINST_TWO}. Then run the exchange again.`,
      sent: "unstated",
      recurs: false,
    };
  const cause = failureCauseSentence({
    kind: "file-handling-mismatch",
    ...mismatch,
  });
  if (fileHandlingMismatchStep(record, mismatch) === "changed-since") {
    const since = "You have since changed this exchange's folders";
    return {
      title: SFTP_FILE_HANDLING_MISMATCH_TITLE,
      cause,
      step: `${since}, so run it again.`,
      notification: { step: `${since}, so open this app and run it again.` },
      group: "run-again",
      sent: "unstated",
    };
  }
  const folders = foldersInQuestion(mismatch);
  const named = exchangeFoldersSentence(record);
  const keepsFiles = mismatch.setting === "retain-files";
  const step =
    folders !== undefined
      ? [
          PARTNER_FOLDERS_MAY_DIFFER[folders],
          ...(named === undefined ? [] : [named]),
          folders === "this-side-one"
            ? "Ask them to change back to one and not keep the files, or " +
              "choose Use separate folders under Connection settings on this " +
              "page. Then run the exchange again."
            : "Ask them to use two as well, or choose Use one folder under " +
              "Connection settings on this page. Then run the exchange again.",
        ].join(" ")
      : keepsFiles
        ? "Ask your partner to keep the exchange files too, then run the " +
          "exchange again."
        : mismatch.thisSideOn
          ? "Ask your partner to use the same file handling as this side, " +
            "then run the exchange again."
          : "Ask your partner to use Alcove's default file handling, then " +
            "run the exchange again.";
  return {
    title: SFTP_FILE_HANDLING_MISMATCH_TITLE,
    cause,
    step,
    ...(folders === undefined
      ? {}
      : {
          notification: {
            step:
              `${PARTNER_FOLDERS_MAY_DIFFER[folders]} Ask them, and open this ` +
              "exchange's page in this app for what to change.",
          },
        }),
    sent: "unstated",
    recurs: false,
  };
}

/** Whether a recorded no-show is told as a run that met no partner. The
 * catch-up, which only a scheduled exchange has, marks a window this app was not
 * running for, and leaves the mark off where the record held no folder, though
 * nothing was attempted there either. */
export function noShowFromARun(record: ManagedExchangeRecord): boolean {
  return (
    record.lastRun?.appNotRunning !== true &&
    (record.workingDirectoryHandle !== undefined ||
      record.schedule === undefined)
  );
}

/** A no-show over SFTP, read from the record. Each side reads only the folder
 * it was given, so a partner that was running can have gone unseen. It does not
 * say what the run sent: a recorded no-show belongs to whichever run stamped
 * it. */
function sftpMissedText(record: ManagedExchangeRecord): ManagedFailureText {
  const named = exchangeFoldersSentence(record);
  return {
    title: "Your partner did not arrive",
    cause: "Your partner did not connect during this exchange's last run.",
    step: [
      `If they were running it too, ${ONE_FOLDER_AGAINST_TWO}: check ` +
        "Connection settings on this page.",
      ...(named === undefined ? [] : [named]),
      "Otherwise, agree on a time with your partner and run it again.",
    ].join(" "),
  };
}

/** Both parties were online and their networks let no direct connection open,
 * by what the run had of a relay. */
export function noDirectConnectionText(
  relay: NoDirectConnectionRelay,
  siteRelayOff: boolean,
): ManagedFailureText {
  const fix = relayFix(relay, siteRelayOff);
  return {
    title: NO_DIRECT_CONNECTION_TITLE,
    cause: failureCauseSentence({ kind: "no-direct-connection", relay }),
    step: savedRelayStep(fix),
    notification: { step: savedRelayNotificationStep(fix) },
    ...(fix === "none" ? {} : { tag: fix }),
  };
}

/** What a recorded run's relay needs: for a run that ended with no direct
 * connection, or one whose connection did not open with this build's relay left
 * off. `undefined` for every other entry. */
function recordedFix(
  lastRun: ManagedExchangeLastRun | undefined,
): RelayFix | undefined {
  const siteRelayOff = lastRun?.defaultRelayOff === true;
  switch (lastRun?.failureKind) {
    case "no-direct-connection":
      return relayFix(lastRun.noDirectConnectionRelay ?? "none", siteRelayOff);
    case "transport":
      return siteRelayOff ? "site-relay-off" : undefined;
    default:
      return undefined;
  }
}

/** {@link recordedFix} in the words a line in a list or the run history ends
 * with. */
export function recordedRelayStep(
  lastRun: ManagedExchangeLastRun | undefined,
): string | undefined {
  const fix = recordedFix(lastRun);
  return fix === undefined ? undefined : RELAY_FIXES[fix];
}

/** Every failure tier. A tier with no entry, and an entry with no group, does
 * not typecheck. */
const KINDS: Readonly<Record<ManagedFailedTier, FailureKind>> = {
  input: {
    group: "fix-here",
    sent: "unstated",
    notified: "after-either",
    describe: ({ lastRun }) => {
      if (lastRun?.oversizedInput === true) return oversizedInputText();
      if (lastRun?.missingInput === true) return missingInputText();
      return {
        cause: "The input file could not be read.",
        step:
          "Check that a CSV file, not a spreadsheet, is in place " +
          `(${MANAGED_INPUT_FILE_NAME} in this exchange's folder, where it ` +
          "has one) and that this app can still open the folder.",
      };
    },
  },
  "terms-shortfall": {
    group: "fix-here",
    sent: "nothing-left",
    notified: "after-either",
    describe: ({ lastRun }) =>
      termsShortfallText(lastRun?.singleColumnInput === true),
  },
  "matching-column-blank": {
    group: "fix-here",
    sent: "nothing-left",
    notified: "after-either",
    describe: ({ lastRun, exchangeFile }) =>
      matchingColumnBlankText(lastRun?.blankColumns, exchangeFile),
  },
  "too-large": {
    group: "fix-here",
    sent: "unstated",
    notified: "after-either",
    describe: ({ lastRun }) => ({
      cause:
        "The set of values built from your input file for a linkage key " +
        `${tooLargeSetProblem(lastRun ?? {})}, so that set was not sent.`,
      step: "Split your input into smaller files and set up one exchange for each.",
      notification: {
        step:
          "Split your input into smaller files, then open this app and set up " +
          "one exchange for each.",
      },
      ...(lastRun?.setUncounted === true ? { tag: "uncounted" } : {}),
    }),
  },
  "signing-identity-missing": {
    group: "fix-here",
    sent: "nothing-left",
    notified: "after-either",
    describe: (record) => signingIdentityMissingText(record),
  },
  "turn-provider-credential": {
    group: "fix-here",
    sent: "nothing-sent",
    notified: "after-either",
    describe: ({ ownRelay, lastRun }) => {
      const recorded = lastRun?.turnKeyFailure;
      if (recorded !== undefined) {
        const { cause, step, notification } = turnKeyFailureText(
          recorded,
          "recorded",
        );
        return { cause, step, notification };
      }
      const provider = ownRelay?.provider?.provider;
      const name =
        provider === undefined
          ? "the relay provider"
          : TURN_PROVIDER_NAMES[provider];
      return {
        cause:
          "This browser had no API token saved for this exchange's TURN key, " +
          `or ${name} refused the key id or API token.`,
        step:
          "Check both under Connection settings on this exchange's page, then " +
          "run it again.",
        notification: {
          step:
            "Open this app and check both under Connection settings on this " +
            "exchange's page.",
        },
      };
    },
  },
  // The entry does not say which of the two ended the sign-in.
  "sftp-sign-in": {
    group: "fix-here",
    sent: "unstated",
    notified: "after-either",
    describe: () => ({
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      cause:
        "The SFTP server refused the sign-in, or the connection ended before " +
        "the sign-in finished.",
      step:
        "Before the next run, check the key or password. If it is wrong or " +
        "this keeps happening, replace it under SFTP sign-in on this page, or " +
        "ask the SFTP server's administrator whether the account still " +
        "accepts it: repeated failed sign-ins can lock the account.",
      notification: {
        step:
          "Check the key or password. If it is wrong or this keeps " +
          "happening, open this app and replace it under SFTP sign-in on the " +
          "exchange's page, or ask the SFTP server's administrator.",
      },
      // A sign-in cut by a lost network can succeed at the next run.
      recurs: false,
    }),
  },
  "sftp-sign-in-key-unusable": {
    group: "fix-here",
    sent: "unstated",
    notified: "after-either",
    describe: () => ({
      cause:
        "This browser could not sign with this exchange's SFTP sign-in key, " +
        "so it did not try to sign in to the server.",
      step: REPLACE_SFTP_SIGN_IN_KEY_STEP,
      notification: {
        step:
          "Open this app and, under SFTP sign-in on the exchange's page, " +
          "choose Replace and give your private key file or password.",
      },
    }),
  },
  "sftp-sign-in-missing": {
    group: "fix-here",
    sent: "unstated",
    notified: "after-either",
    describe: () => ({
      title: SFTP_SIGN_IN_REFUSED_TITLE,
      cause:
        "The run had no private key or password it could use for the " +
        "exchange's SFTP server, so it did not connect.",
      step:
        "Under SFTP sign-in on this page, give your private key file or " +
        "password. A scheduled run needs it saved in this browser.",
      notification: {
        step:
          "Open this app and save your private key or password under SFTP " +
          "sign-in on the exchange's page.",
      },
      // One may be saved since an import replaced the exchange.
      recurs: false,
    }),
  },
  // Its text states what was sent: a reconnect can meet the key once data has
  // gone.
  "sftp-server-key-changed": {
    group: "fix-here",
    sent: "nothing-sent",
    notified: "after-either",
    describe: (record) =>
      changedServerKeyText(record, record.lastRun?.changedServerKey),
  },
  // The cause states what was sent.
  "file-handling-mismatch": {
    group: "ask-partner",
    sent: "nothing-sent",
    notified: "after-either",
    describe: (record) =>
      fileHandlingMismatchText(record.lastRun?.fileHandling, record),
  },
  // What this tier's run sent is left out: the terms exchange that meets the
  // change is past the boundary such a claim is gated on.
  "terms-change": {
    group: "fix-here",
    sent: "unstated",
    notified: "after-either",
    describe: (_record, local) =>
      local?.termsProposal !== undefined
        ? {
            cause: `${TERMS_DIFFER}, and this run did not take theirs on.`,
            step:
              `${TERMS_DIFFER_PLAN} Review theirs on this exchange's page. ` +
              SEND_YOUR_TERMS_STEP,
            notification: {
              step:
                "Open this app to review their terms, or send them a terms " +
                "update with yours. Runs stop until one of you accepts the " +
                "other's.",
            },
            recurs: false,
          }
        : {
            cause: `${TERMS_DIFFER}, and this run did not take theirs on.`,
            step:
              `${TERMS_DIFFER_PLAN} To apply theirs, run it again and accept ` +
              `them. ${SEND_YOUR_TERMS_STEP}`,
            notification: {
              step:
                "Open this app and run it again to accept their terms, or " +
                "send them a terms update with yours. Runs stop until one of " +
                "you accepts the other's.",
            },
            group: "run-again",
            recurs: false,
          },
  },
  "message-write-unconfirmed": {
    group: "fix-here",
    sent: "unstated",
    notified: "after-either",
    describe: () => ({
      cause: "A message may or may not have reached your partner.",
      step: CLEAR_EXCHANGE_FOLDER_STEP,
      recurs: false,
    }),
  },
  "custody-unreadable": {
    group: "fix-here",
    sent: "nothing-left",
    notified: "no",
    describe: () => ({
      cause: "This browser could not read this exchange's stored copy.",
      step: "Reload the list and open it again.",
      recurs: false,
    }),
  },
  "partner-set-too-large": {
    group: "ask-partner",
    sent: "unstated",
    notified: "after-either",
    describe: () => ({
      cause: sentence(PARTNER_SET_TOO_LARGE_PROBLEM),
      step: PARTNER_SET_TOO_LARGE_REMEDY,
    }),
  },
  "partner-refused-set": {
    group: "ask-partner",
    sent: "unstated",
    notified: "after-either",
    describe: () => ({
      cause: sentence(PARTNER_REFUSED_SET_PROBLEM),
      step: PARTNER_REFUSED_SET_REMEDY,
    }),
  },
  "partner-refused-terms": {
    group: "ask-partner",
    sent: "no-key-or-payload",
    notified: "after-either",
    describe: () => ({
      cause: `${TERMS_DIFFER}, so your partner's run stopped.`,
      step:
        `${TERMS_DIFFER_PLAN} ${SEND_YOUR_TERMS_STEP} To apply theirs, ask ` +
        "them for one and apply it there.",
      notification: {
        step:
          "Agree on the terms with your partner, then open this app to send " +
          "yours or apply theirs.",
      },
    }),
  },
  "partner-refused-certificate": {
    group: "ask-partner",
    sent: "unstated",
    notified: "after-either",
    describe: (record) =>
      partnerRefusedCertificateText(
        managedSigningFingerprint(record) !== undefined,
      ),
  },
  "partner-channel-not-reliable": {
    group: "ask-partner",
    sent: "nothing-sent",
    notified: "after-either",
    describe: () => ({
      cause:
        "Your partner opened a data channel that can lose or reorder " +
        "messages, so this run refused it.",
      step: PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
      notification: {
        step:
          "Ask your partner to connect with the Alcove web app or " +
          "command-line application.",
      },
    }),
  },
  "refused-partner-certificate": {
    group: "ask-partner",
    sent: "terms-may-be-sent",
    notified: "after-either",
    describe: (record) =>
      refusedPartnerCertificateText(record, record.lastRun?.partnerCertificate),
  },
  "partner-stopped-signing": {
    group: "ask-partner",
    sent: "terms-may-be-sent",
    notified: "after-either",
    describe: () => ({
      cause:
        "Your partner's run did not sign, and this exchange signs receipts.",
      step:
        "Ask your partner to sign receipts for this exchange again. Or, to " +
        "run it without a receipt, turn off 'Sign a receipt' under 'Signed " +
        "receipt' on this exchange's page.",
      notification: {
        step:
          "Ask your partner to sign receipts for this exchange again, or open " +
          "this app and turn off 'Sign a receipt' for it.",
      },
    }),
  },
  "partner-protocol-refusal": {
    group: "ask-partner",
    sent: "unstated",
    notified: "after-either",
    describe: () => ({
      cause: sentence(PARTNER_PROTOCOL_REFUSAL_PROBLEM),
      step:
        "Check with your partner which version of Alcove each of you runs: " +
        "whoever runs the older one updates it.",
    }),
  },
  "partner-data-unusable": {
    group: "ask-partner",
    sent: "unstated",
    notified: "after-either",
    describe: (record, _local, now) =>
      partnerDataUnusableText(
        record,
        record.lastRun?.failureKind === "partner-data-unusable"
          ? record.lastRun.at
          : undefined,
        now,
      ),
  },
  "partner-stop-at-matching-start": {
    group: "ask-partner",
    sent: "unstated",
    notified: "after-either",
    describe: () => ({
      cause: "Your partner's run stopped as matching started.",
      step: PARTNER_STOPPED_AT_MATCHING_REMEDY,
      notification: {
        step:
          "Make sure you both run the current version of Alcove, then open " +
          "this app and run the exchange again.",
      },
      recurs: false,
    }),
  },
  // A record does not say whether the file was there as the run started, which
  // decides the step, so its step is the run that says.
  "shared-name": {
    group: "run-again",
    sent: "unstated",
    notified: "after-either",
    describe: () => {
      const named =
        "if the file is still there, the run names it and says what to do.";
      return {
        cause: SHARED_NAME_CAUSE,
        step: `Run the exchange again from this page: ${named}`,
        notification: {
          step: `Open this app and run the exchange from its page: ${named}`,
        },
      };
    },
  },
  "sftp-connections-refused": {
    group: "run-again",
    sent: "unstated",
    notified: "after-either",
    // Past tense: a later visit reads this once the refusal has ended.
    describe: () => ({
      cause:
        "The SFTP server was refusing connections from the SFTP relay's " +
        "address for a short time, usually after failed sign-ins: it " +
        `answered "${SFTP_CONNECTIONS_REFUSED_LINE.trimEnd()}" where it ` +
        "should have identified itself.",
      step: SFTP_CONNECTIONS_REFUSED_WEB_REMEDY,
      notification: { step: SFTP_CONNECTIONS_REFUSED_REMEDY },
    }),
  },
  "sftp-sessions-cut-off": {
    group: "run-again",
    sent: "unstated",
    notified: "after-either",
    describe: () => ({
      cause: failureCauseSentence({ kind: "sftp-sessions-cut-off" }),
      step: SFTP_SESSIONS_CUT_OFF_REMEDY,
    }),
  },
  "sftp-server-sent-too-much": {
    group: "run-again",
    sent: "unstated",
    notified: "after-either",
    describe: () => ({
      cause: SERVER_SENT_TOO_MUCH_TEXT,
      step: SERVER_SENT_TOO_MUCH_STEP,
    }),
  },
  // The record holds no name, which only the live error states.
  "other-run-files": {
    group: "run-again",
    sent: "unstated",
    notified: "after-either",
    describe: ({ lastRun }) =>
      otherRunFilesRecordedText(lastRun?.filesIgnoredPastAgeMs),
  },
  // The record holds no wait, so the time is stated only for a WebRTC run,
  // whose wait is fixed: an SFTP run's follows from the two record counts.
  "partner-stopped-responding": {
    group: "run-again",
    sent: "unstated",
    notified: "no",
    describe: ({ exchangeFile }) => ({
      cause:
        exchangeFile.connection.channel === "webrtc"
          ? failureCauseSentence({
              kind: "partner-stopped-responding",
              silentMs: PARTNER_SILENCE_BOUND_MS,
            })
          : "Your partner stopped responding during matching.",
      step: PARTNER_STOPPED_RESPONDING_REMEDY,
    }),
  },
  "shard-stalled": {
    group: "run-again",
    sent: "unstated",
    notified: "no",
    describe: () => ({ cause: SHARD_STALLED_MESSAGE, step: "" }),
  },
  transport: {
    group: "run-again",
    sent: "unstated",
    notified: "no",
    describe: (record) =>
      transportText(record, recordedFix(record.lastRun) !== undefined),
  },
  "no-direct-connection": {
    group: "run-again",
    sent: "unstated",
    notified: "after-either",
    describe: ({ lastRun }) =>
      noDirectConnectionText(
        lastRun?.noDirectConnectionRelay ?? "none",
        lastRun?.defaultRelayOff === true,
      ),
  },
  // Not the no-show copy, which says what THIS run sent: a recorded no-show
  // belongs to whichever run stamped it.
  missed: {
    group: "run-again",
    sent: "unstated",
    notified: "no",
    describe: (record) => {
      if (meetingPointFromSecret(record))
        return {
          cause: TEMPORARY_PROBLEM,
          step: `${RAN_ELSEWHERE_IMPORT_REMEDY} Otherwise ${tryAgain(record)}`,
        };
      return noShowFromARun(record)
        ? sftpMissedText(record)
        : transportText(record, false);
    },
  },
  expired: {
    group: "new-invitation",
    sent: "unstated",
    notified: "no",
    describe: ({ expires }) => expiredText(expires),
  },
  storage: {
    group: "new-invitation",
    sent: "unstated",
    notified: "no",
    describe: (record) => storageText(storageReach(record), record.side),
  },
  "partner-storage": {
    group: "new-invitation",
    sent: "unstated",
    notified: "after-either",
    describe: (record, _local, now) => partnerStorageText(record, now),
  },
  "partial-rotation": {
    group: "new-invitation",
    sent: "unstated",
    notified: "after-miss",
    describe: ({ side }) => ({
      cause:
        "A run stopped before saving the new secret on this device, and a " +
        "later run did not reach your partner, who probably has a secret this " +
        "device lacks.",
      step: "Re-invite your partner.",
      notification: {
        cause:
          "A run did not save its new secret on this device, and a later run " +
          "did not reach your partner.",
        step: reinviteNotificationStep(side),
      },
    }),
  },
  imported: {
    group: "new-invitation",
    sent: "unstated",
    notified: "after-miss",
    describe: ({ side }) => ({
      cause:
        "No run has succeeded since this exchange was restored from a backup " +
        "or key file, so it may be out of date.",
      step:
        "If you have a newer backup or key file of this exchange, import it. " +
        "Otherwise re-invite your partner.",
      notification: {
        step:
          "If you have a newer backup or key file of this exchange, open this " +
          "app and import it. Otherwise " +
          (side === "acceptor"
            ? "ask your partner to re-invite you."
            : "re-invite your partner."),
      },
    }),
  },
  // Names no benign cause and invents no security guidance: the message to
  // forward and the gate are {@link ./managedFailureConfirmation.ts}'s.
  unexplained: {
    group: "confirm",
    sent: "unstated",
    notified: "after-either",
    describe: () => ({
      cause: "This run could not verify your partner.",
      step:
        "Send your partner the message on this exchange's page over your " +
        "usual trusted channel, and confirm with them before you re-invite.",
      onPage:
        "This can be an ordinary problem on their side, or a sign that " +
        "someone is interfering.",
      notification: {
        step:
          "Open this app and send your partner the message on this exchange's " +
          "page over your usual trusted channel. Confirm with them before you " +
          "re-invite.",
      },
    }),
  },
};

/** A failure that only the run's live error names. The record holds the run as
 * another kind, so no scheduled window's end notifies of one. */
export type ManagedLiveFailureKind =
  | "partner-file-too-old"
  | "earlier-attempt-file"
  | "role-taken"
  | "partner-connection-closed";

/** The group of every kind of failure, and what its run sent. */
const LAYOUTS: Readonly<
  Record<
    ManagedFailedTier | ManagedLiveFailureKind,
    Pick<FailureKind, "group" | "sent">
  >
> = {
  ...KINDS,
  "partner-file-too-old": { group: "run-again", sent: "unstated" },
  "earlier-attempt-file": { group: "fix-here", sent: "unstated" },
  "role-taken": { group: "run-again", sent: "unstated" },
  "partner-connection-closed": { group: "run-again", sent: "unstated" },
};

/** A tier's group. */
export function managedFailureGroup(
  tier: ManagedFailedTier,
): ManagedFailureGroup {
  return KINDS[tier].group;
}

/** Whether a tier's copy says what THIS run did not send, so a run past the
 * data-exchange boundary cannot show it. */
export function statesNothingSent(tier: ManagedFailedTier): boolean {
  return KINDS[tier].sent !== "unstated";
}

/** Whether a scheduled run's end notifies of `tier`: its failure, or a window
 * it missed. */
export function managedFailureNotified(
  tier: ManagedFailedTier,
  after: "failure" | "miss",
): boolean {
  const { notified } = KINDS[tier];
  return after === "miss" ? notified !== "no" : notified === "after-either";
}

/** The lines `record` gives a tier. */
export function managedFailureText(
  tier: ManagedFailedTier,
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
): ManagedFailureText {
  return KINDS[tier].describe(record, local, now);
}

/** A failure as its alert and its notification show it. */
export interface ManagedFailureNotice {
  title: string;
  recovery: ManagedRunRecovery;
  /** The alert's text: what happened, what was sent, whether later runs stop
   * the same way, and the whole step. */
  message: string;
  /** The notification's text: what happened and the step, with later runs
   * last, since a system cuts a long notification off at its end. */
  notification: string;
}

/** Compose `kind`'s notice from `text`, which `kind`'s group lays out unless
 * `text` names another. */
export function managedFailureNotice(
  kind: ManagedFailedTier | ManagedLiveFailureKind,
  text: ManagedFailureText,
): ManagedFailureNotice {
  const { title, recovery, recurs } = GROUPS[text.group ?? LAYOUTS[kind].group];
  const { cause, step, onPage, notification } = text;
  const laterRuns = text.recurs === false ? undefined : recurs;
  const joined = (lines: ReadonlyArray<string | undefined>) =>
    lines.filter((line) => line !== undefined && line !== "").join(" ");
  return {
    title: text.title ?? title,
    recovery,
    message: joined([
      cause,
      SENT_LINES[text.sent ?? LAYOUTS[kind].sent],
      laterRuns,
      step,
      onPage,
    ]),
    notification: joined([
      notification?.cause ?? cause,
      notification?.step ?? step,
      notification?.recurs ?? laterRuns,
    ]),
  };
}

/**
 * Failure copy more than one surface states: the repeated-miss coordination
 * state (threshold, title, and the phrasings each surface holds), and the
 * wording a one-shot exchange, a recurring one and its standing conditions
 * share. What a recurring exchange's failure notice says is
 * {@link ./managedFailureNotice.ts}'s.
 *
 * Pure: the record's `consecutiveMisses` is read verbatim, and nothing here
 * advances or anticipates a write the runner has not made.
 */

import {
  OtherRunFilesAtEntryError,
  UnfinishedHelloAtEntryError,
} from "@alcove/errors/errors";
import {
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
  PARTNER_STOPPED_RESPONDING_REMEDY,
  SFTP_CONNECTIONS_REFUSED_REMEDY,
  failureCauseOf,
  failureCauseSentence,
  formatWaitDuration,
} from "@alcove/failure-causes/failureCause";
import {
  isPartnerStopAtMatchingStart,
  isShardStalled,
  olderVersionOf,
} from "@alcove/core/failureClass";
import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { MAX_WEBRTC_FRAME_BYTES } from "@alcove/connection/binaryPackBounds";
import { PSI_PROGRESS_TIMEOUT_MS } from "@alcove/core/psi/psiProgressTimeout";
import { isConsoleBuild } from "@utils/clientConfig";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { shardStalledError } from "@alcove/core/psi/shardedPsiEngine";

import { NO_KNOWN_MISS_CAUSES } from "./managedExchangeRecord";
import { meetingPointFromSecret } from "./managedMeetingPoint";

import type { DivergentPartnerCertificate } from "@alcove/core/exchange/signingChecks";
import type { FailureCauseOfKind } from "@alcove/failure-causes/failureCause";
import type { OlderVersionSide } from "@alcove/errors/errors";
import type { TermsDifferenceRefusedBy } from "@alcove/core/protocolSetup";

import type {
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  ManagedScheduleMissCauses,
  TooLargeReading,
} from "./managedExchangeRecord";

/** The step that registers a saved exchange's current relay key whatever key
 * the registrar holds. */
export const MANAGED_RELAY_REENROLLMENT_STEP =
  "enroll the exchange again with the relay-owner token under Relay " +
  "registration on this exchange's page, ticking Replace the key the relay " +
  "holds for this exchange";

/** This app's remedy for a saved exchange whose current relay key its
 * registrar does not hold. */
export function managedRelayKeyNotRegisteredRemedy(
  cause: FailureCauseOfKind<"relay-key-not-registered">,
): string {
  switch (cause.failure) {
    case "other-key":
    case "key-not-kept":
      return (
        "Until the registrar holds this exchange's current key, the relay " +
        `refuses this exchange's runs; ${MANAGED_RELAY_REENROLLMENT_STEP}.`
      );
    case "request-refused":
      return (
        "Check the registrar address and exchange id under Relay " +
        "registration on this exchange's page, then " +
        `${MANAGED_RELAY_REENROLLMENT_STEP}.`
      );
    case "not-confirmed":
      return cause.nextRunRetries === true
        ? "The next run retries the registration before it connects; if the " +
            `registrar then refuses it, ${MANAGED_RELAY_REENROLLMENT_STEP}.`
        : "Run the exchange again once the registrar answers.";
  }
}

/**
 * The consecutive-miss count at which a surface escalates from naming the last
 * run's outcome to the coordination prompt. Normative value and the reasoning
 * behind it: docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, the `consecutiveMisses` row,
 * and docs/MANAGED_EXCHANGE.md, "Retry and repeated misses".
 */
export const REPEATED_MISS_ESCALATION = 2;

/** The escalated coordination state, phrased for every surface: the list's
 * short row, the notification's body, and the detail view's prompt. */
export interface RepeatedMissCoordination {
  /** The consecutive-miss count the record holds, at or above
   * {@link REPEATED_MISS_ESCALATION}. */
  misses: number;
  /** Why the runs were missed, one value for each set of steps. */
  cause: "not-running" | "schedules-differ" | "unknown";
  /** The notification's one-line form: the state and both checks, deferring
   * the rest to the exchange's own surface. */
  line: string;
  /** The saved-exchanges row's short form: the bold lead sentence, the cause,
   * and the text of the link to the steps on the exchange's page. */
  rowLead: string;
  rowDetail: string;
  rowLink: string;
  /** The detail view's coordination prompt, ending over WebRTC in
   * {@link RAN_ELSEWHERE_IMPORT_REMEDY}. */
  prompt: string;
}

/** The import remedy each no-show surface names over WebRTC: a run elsewhere
 * replaced the secret the rendezvous derives from, so this browser's copy meets
 * no one until it is imported again ({@link meetingPointFromSecret}). */
export const RAN_ELSEWHERE_IMPORT_REMEDY =
  "If you ran this exchange elsewhere, import it again here to make it runnable.";

/** What an inviter does about a saved coordination server address that
 * cannot be used. */
export const CHANGE_SAVED_SERVER_REMEDY =
  "Change the coordination server under Connection settings on this " +
  "exchange's page.";

/** The title over the coordination state. It names the state, not a fault: which
 * side was absent is exactly what the record cannot know. */
export const REPEATED_MISS_TITLE = "Runs are not happening on schedule";

/** How the installed app comes to be running when a window opens. */
export const START_BEFORE_WINDOW_STEP =
  "Turn on start at sign-in from the installed app's menu, or open the app " +
  "before each window.";

/** What the device needs for the app to run through a window. */
export const STAY_AWAKE_STEP =
  "Keep this device awake and online while each window is open.";

/** What to say of repeated misses that no schedule mismatch explains: the
 * cause, the state, the row's cause, and the step. */
function missesWithoutMismatch(
  misses: number,
  { notRunning, latestNotRunning }: ManagedScheduleMissCauses,
): Pick<RepeatedMissCoordination, "cause" | "rowDetail"> & {
  happened: string;
  step: string;
} {
  const step = `${START_BEFORE_WINDOW_STEP} ${STAY_AWAKE_STEP}`;
  if (latestNotRunning >= REPEATED_MISS_ESCALATION)
    return {
      cause: "not-running",
      happened: `${latestNotRunning.toString()} scheduled runs in a row did not happen because this app was not running.`,
      rowDetail:
        latestNotRunning === misses
          ? "This app was not running."
          : `This app was not running for the last ${latestNotRunning.toString()}.`,
      step,
    };
  const happened = `${misses.toString()} scheduled runs in a row have not happened.`;
  if (notRunning > 0)
    return {
      cause: "not-running",
      happened: `${happened} This app was not running for at least one of them.`,
      rowDetail: "This app was not running for at least one of them.",
      step,
    };
  return {
    cause: "unknown",
    happened,
    rowDetail: "Check what this exchange needs to run.",
    step: "Check the steps under Keep it running on this exchange's page.",
  };
}

/**
 * The coordination state a run of missed windows earns, or `undefined` below
 * the escalation threshold (a single miss demands nothing beyond the last
 * run's own outcome). The rules that pick its cause from the schedule's
 * `missCauses`: docs/spec/MANAGED_EXCHANGE_RUNS.md, "What repeated misses say".
 * Where the schedules likely differ, both phrasings name that as the cause, since each side enters the agreed window on
 * its own clock, and say how to compare the two: the partner's copy against
 * the one the exchange's page offers, both stated in UTC. Both also name this
 * device's clock, since a drifted clock produces the same pattern. Neither
 * offers to pause anything (docs/notes/managed-exchange-design.md, "Repeated
 * misses surface, they do not auto-pause").
 */
export function repeatedMissCoordination(
  schedule: ManagedExchangeSchedule,
  record: Pick<ManagedExchangeRecord, "exchangeFile">,
): RepeatedMissCoordination | undefined {
  const misses = schedule.consecutiveMisses;
  if (misses < REPEATED_MISS_ESCALATION) return undefined;
  const rowLead = `${misses.toString()} scheduled runs were missed.`;
  const importStep = meetingPointFromSecret(record)
    ? ` ${RAN_ELSEWHERE_IMPORT_REMEDY}`
    : "";
  const causes = schedule.missCauses ?? NO_KNOWN_MISS_CAUSES;
  if (
    causes.latestNotRunning >= REPEATED_MISS_ESCALATION ||
    causes.partnerAbsent < REPEATED_MISS_ESCALATION
  ) {
    const { cause, happened, rowDetail, step } = missesWithoutMismatch(
      misses,
      causes,
    );
    return {
      misses,
      cause,
      line: `${happened} ${step}`,
      rowLead,
      rowDetail,
      rowLink: "See the steps",
      prompt:
        `${happened} Nothing has been paused, and the schedule stands. ` +
        `${step}${importStep}`,
    };
  }
  const happened = `${misses.toString()} scheduled runs in a row have not happened, most likely because your schedule and your partner's open different windows`;
  return {
    misses,
    cause: "schedules-differ",
    line:
      `${happened}. Compare the next window in UTC, the repeat, and the ` +
      `window length under Run schedule on this exchange's page with your ` +
      `partner's, and check this device's clock.`,
    rowLead,
    rowDetail: "Your schedule may not line up with your partner's.",
    rowLink: "Compare schedules",
    prompt:
      `${happened}; nothing has been paused, and the schedule stands. ` +
      `Ask your partner for their copy of the schedule and compare its ` +
      `next window in UTC, repeat, and window length with yours below, ` +
      `paste theirs under Local settings if it is the one you agreed on, and ` +
      `check this device's clock.${importStep}`,
  };
}

/** The bound one WebRTC message holds, as the too-large copy states it. */
const WEBRTC_MESSAGE_BOUND_LABEL = `${(
  MAX_WEBRTC_FRAME_BYTES /
  (1024 * 1024)
).toString()} MiB`;

/** What happened to the set a too-large failure refused, completing a
 * sentence whose subject is the set: over the bound the reading names, not
 * counted, or too large with no bound named. Shared by the next-visit alert
 * and the between-visit notification. */
export function tooLargeSetProblem(reading: TooLargeReading): string {
  if (reading.setUncounted === true) return "could not be counted";
  switch (reading.tooLargeBound) {
    case "partner-ceiling":
      return "was over the most values your partner can receive";
    case "webrtc-message":
      return `was over the ${WEBRTC_MESSAGE_BOUND_LABEL} one WebRTC message can hold`;
    case undefined:
      return "was too large";
  }
}

/** `clause` with its first letter in upper case. */
export function capitalized(clause: string): string {
  return clause.charAt(0).toUpperCase() + clause.slice(1);
}

/** What stopped a too-large run, as a lowercase clause about this party's
 * file. */
export function tooLargeFailureClause(reading: TooLargeReading): string {
  if (reading.setUncounted === true)
    return "the values built from your file could not be counted";
  switch (reading.tooLargeBound) {
    case "partner-ceiling":
      return "your file is too large for your partner to receive";
    case "webrtc-message":
      return "your file is too large for a browser exchange";
    case undefined:
      return "your file is too large to send";
  }
}

/** What stopped a run on an input file over the size the app reads, as a
 * lowercase clause; its limit is the file picker's. */
export const OVERSIZED_INPUT_CLAUSE = `your input file is larger than the ${
  MAX_CSV_FILE_BYTES / 1024 ** 2
} MB maximum`;

/** The title over a too-large failure; shared by the one-shot exchange and
 * the console. */
export function tooLargeFailureTitle(reading: TooLargeReading): string {
  return capitalized(tooLargeFailureClause(reading));
}

/** The one-shot exchange's title over a refusal of a partner's set larger than
 * this browser can match. */
export const PARTNER_SET_TOO_LARGE_TITLE =
  "Your partner's set is too large for this browser";

/** What stopped a run refused for its partner's set, completing a sentence
 * that ends "stopped because". */
export const PARTNER_SET_TOO_LARGE_PROBLEM =
  "your partner's set of values for a linkage key is larger than this " +
  "browser can match";

/** The remedy for a partner's set larger than this browser can match, in the
 * words the one-shot exchange, the next-visit alert, and the between-visit
 * notification all state it in. */
export const PARTNER_SET_TOO_LARGE_REMEDY =
  "Ask your partner to split their input into smaller files and set up one " +
  "exchange for each. Or run your side with the command-line application.";

/** The one-shot exchange's title over a run stopped because the partner's run
 * refused to send its set. */
export const PARTNER_REFUSED_SET_TITLE =
  "Your partner's run refused to send its set";

/** What stopped a run whose partner refused to send its set, completing a
 * sentence that ends "stopped because". */
export const PARTNER_REFUSED_SET_PROBLEM =
  "your partner's run refused to send its set of values";

/** The remedy for a partner's refusal to send its set, in the words the
 * one-shot exchange, the next-visit alert, and the between-visit notification
 * all state it in. */
export const PARTNER_REFUSED_SET_REMEDY =
  "Their run reported why it refused; ask your partner to fix the cause " +
  "on their side.";

/** The web app's remedy for an SFTP server refusing connections: the server
 * sees the SFTP relay's address, not this browser's. */
export const SFTP_CONNECTIONS_REFUSED_WEB_REMEDY =
  `${SFTP_CONNECTIONS_REFUSED_REMEDY} The refused address is the SFTP ` +
  "relay's, which this page connects through.";

/** The remedy for such a run on an exchange that signs nothing, live or
 * recorded, in the words every surface states it in (docs/WEB_APP.md, Running
 * it again). */
export const RECURRING_CERTIFICATE_REMEDY =
  "To keep running this exchange, ask your partner to stop signing receipts " +
  "for it. Or, to sign receipts too, turn on 'Sign a receipt' under " +
  "'Signed receipt' on this exchange's page.";

/** The remedy for such a run, live or recorded. A new invitation leaves the
 * partner's pin as it is, so it names the partner's trust of this party's
 * fingerprint instead. */
export const PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY =
  "Their run stopped too. Ask your partner to check with you that the " +
  "fingerprint this exchange signs with ('Copy fingerprint' under 'Signing " +
  "keys' on the home page) is yours and to trust it on their side, " +
  "then run this exchange again. If this browser still holds the key " +
  "they have on file for you, choose it under 'Signed receipt' on this " +
  "exchange's page instead.";

/** The heading of the section where an acceptor's exchange that runs over
 * SFTP takes its partner's fresh invitation. */
export const PARTNER_REINVITE_SECTION_TITLE =
  "Fresh invitation from your partner";

/** The label of the control that makes the presented fingerprint the
 * exchange's partner pin. */
export const TRUST_PRESENTED_FINGERPRINT_LABEL = "Trust presented fingerprint";

/** The step once the operator has trusted the presented fingerprint. */
export const TRUSTED_PARTNER_CERTIFICATE_STEP =
  "You trusted the presented fingerprint, and this exchange now holds it " +
  "for your partner. Run this exchange again.";

/** The title over the message shown when the refused certificate changed
 * between the page showing it and the operator's trust. */
export const REFUSED_PARTNER_CERTIFICATE_CHANGED_TITLE =
  "The refused certificate changed";

/** What to do when the refused certificate changed since the page showed it:
 * nothing was trusted, and the page now shows the refusal on file. */
export const REFUSED_PARTNER_CERTIFICATE_CHANGED_STEP =
  "A later run refused a different certificate than the one this page " +
  "showed, so nothing was trusted. Check the fingerprint now shown with " +
  "your partner before you trust it.";

/** The two fingerprints of such a run, each with its label, in the order the
 * page lists them. */
export function divergentPartnerCertificateRows({
  pinned,
  presented,
}: DivergentPartnerCertificate): ReadonlyArray<{
  label: string;
  value: string;
}> {
  return [
    { label: "Fingerprint on file", value: pinned },
    { label: "Presented fingerprint", value: presented },
  ];
}

/** The title over a run that refused the data channel its partner opened as
 * able to lose or reorder messages; shared by the one-shot exchange and the
 * console. */
export const PARTNER_CHANNEL_NOT_RELIABLE_TITLE =
  "Your partner's data channel was refused";

/** The title over a run stopped because the partner could not save the new
 * shared secret this side had saved; shared by the one-shot exchange and the
 * standing condition's view. */
export const PARTNER_SECRET_NOT_SAVED_TITLE =
  "Your partner could not save the new secret";

/** What stopped such a run and what it left, completing a sentence that ends
 * "stopped because". */
export const PARTNER_SECRET_NOT_SAVED_PROBLEM =
  "your partner could not save the exchange's new shared secret, and this " +
  "side had already taken it, so you and your partner now hold different " +
  "secrets";

/** What a saved exchange can still do after such a run while its record holds
 * the secret the run used as a previous secret it would offer
 * ({@link ./managedFailureTiers.ts}, `partnerStorageReach`), so the next run
 * can meet a partner that did not save (docs/spec/SHARED_SECRET_ROTATION.md,
 * "The previous secret"). Over WebRTC only an acceptor keeps one; over SFTP
 * either side can. */
export function partnerSecretNotSavedKeptRemedy(
  side: "inviter" | "acceptor" | undefined,
): string {
  return (
    "This device kept the earlier secret your partner has, so the next run " +
    `can still reach them. ${reinviteIfRunsKeepFailing(side)}`
  );
}

/** The title of the standing condition raised by a rotation this device could
 * not save. */
export const STORAGE_FAILURE_TITLE =
  "A run could not save this exchange's new secret";

/** The line a failed save's standing condition ends on where the next run can
 * still reach the partner and a later success clears the condition. */
export const LATER_SUCCESS_CLEARS_ALERT =
  "Once a later run succeeds, you are both on the new secret and this " +
  "alert clears itself.";

/** What a standing condition of either failed save says once a run after it
 * succeeded, on a record whose condition no run's write cleared, such as one
 * an earlier version of this app wrote. */
export const RUN_SUCCEEDED_SINCE_SAME_SECRET =
  "A run since then succeeded, so you and your partner are on the same " +
  "secret again, and you can clear this.";

/** What a run that could not save the new secret on this device left, where
 * its partner saved that secret and kept the one the run used
 * ({@link ./managedFailureTiers.ts}, `storageReach`). */
export const PARTNER_KEPT_SECRET_NEXT_RUN_REACHES =
  "Your partner saved the new secret and kept the one that run used, so " +
  "the next run can still reach them.";

/** What such a run left where nothing recorded shows whether the partner
 * still has the secret the run used: a partner that does still meets the next
 * run, and one that does not needs the re-invite. */
export const PARTNER_MAY_HAVE_SECRET_NEXT_RUN_MAY_REACH =
  "Your partner may still have the secret that run used, so the next run may " +
  "still reach them.";

/** The re-invite offered beside
 * {@link PARTNER_KEPT_SECRET_NEXT_RUN_REACHES} and
 * {@link PARTNER_MAY_HAVE_SECRET_NEXT_RUN_MAY_REACH}, for the runs that do
 * not reach the partner. */
export function reinviteIfRunsKeepFailing(
  side: "inviter" | "acceptor" | undefined,
): string {
  return (
    "If runs keep missing your partner or stopping, " +
    (side === "acceptor"
      ? "ask your partner to re-invite you."
      : "re-invite your partner.")
  );
}

/** The title of the one-shot exchange's alert for a refusal over a difference
 * in the linkage terms. */
export const TERMS_DIFFERENCE_TITLE =
  "Your linkage terms differ from your partner's";

/** What happened in a refusal over a difference in the linkage terms, from
 * the side of the party that refused and of the party whose run its abort
 * ended. */
export const TERMS_DIFFERENCE_PROBLEM: Record<
  TermsDifferenceRefusedBy,
  string
> = {
  "this-party":
    "Your partner's linkage terms differ from yours, so this exchange " +
    "stopped before any linkage key or payload was sent.",
  partner:
    "Your partner stopped this exchange because your linkage terms differ " +
    "from theirs, before any linkage key or payload was sent.",
};

/** The title over a run whose partner sent nothing during matching for as long
 * as the run waits; shared by the one-shot exchange and the console. */
export const PARTNER_STOPPED_RESPONDING_TITLE =
  "Your partner stopped responding";

/** The copy for a run that failed on the catalog's `partner-stopped-responding`
 * cause: the catalog's sentence, which states the time waited, and the
 * catalog's remedy, since the web app offers no setting for that wait.
 * `undefined` for any other failure.
 */
export function partnerStoppedRespondingCopy(
  error: unknown,
): { title: string; message: string } | undefined {
  const cause = failureCauseOf(error);
  if (cause?.kind !== "partner-stopped-responding") return undefined;
  return {
    title: PARTNER_STOPPED_RESPONDING_TITLE,
    message: `${failureCauseSentence(cause)} ${PARTNER_STOPPED_RESPONDING_REMEDY}`,
  };
}

/** What a run that stopped at the terms exchange sent. No record says whether
 * this party's terms message went out first. */
export const TERMS_MAY_BE_DISCLOSED =
  "No linkage key or payload was sent. Your partner may have your terms and record count.";

/** The copy for a run whose partner did not arrive and that took a file of
 * the partner's for an earlier exchange's (the catalog's
 * `partner-never-arrived` cause holding `ignoredHello`). The web app has no
 * setting for that age, so the step is the partner's. `undefined` for any
 * other failure, and for a run that also ignored a file under this side's
 * name, which that step does not fix.
 */
export function partnerFileTooOldCopy(
  error: unknown,
): { title: string; message: string } | undefined {
  const cause = failureCauseOf(error);
  if (
    cause?.kind !== "partner-never-arrived" ||
    cause.ignoredHello === undefined ||
    cause.sharedName === true
  )
    return undefined;
  return {
    title: "Your partner's file was too old for this run",
    message:
      "A file from your partner is in the folder, but it is older than this " +
      "run accepts, so it was taken for an earlier exchange's. Ask your " +
      "partner to start their run again, then try again.",
  };
}

/** The step for two sides set to one name, `change` saying who changes the
 * name and where; the caller ends the sentence. Shared by a saved exchange's
 * run and the console. */
export function sameNameStep(change: string): string {
  return (
    "The likely cause is that both sides set the same name: " +
    `${change} so the two names differ`
  );
}

/** The other cause of a file with this side's name being there as the run
 * starts, and its step; the caller ends the sentence. Shared as
 * {@link sameNameStep} is. */
export const OWN_LEFTOVER_FILES_STEP =
  "If instead the listed files are left over from an earlier run of this " +
  "side, remove them after confirming no other session is using this folder";

/** {@link OWN_LEFTOVER_FILES_STEP} for a recorded failure, beside which no file
 * is listed; the caller ends the sentence. */
export const OWN_LEFTOVER_FILE_STEP =
  "If instead the file is left over from an earlier run of this side, remove " +
  "it after confirming no other session is using this folder";

/** The step after a message write that was not confirmed. A saved exchange
 * always runs against its own folder on the server, and this app has no
 * setting to move it to another. */
export const CLEAR_EXCHANGE_FOLDER_STEP =
  "Remove this exchange's files from the exchange folder on the server. Then " +
  "you and your partner both start the exchange again.";

/** The copy for a browser SFTP run refused because this side's own folder
 * still holds the first file of an earlier attempt that did not finish. The
 * web app has no setting for the age and deletes no such file, so the steps
 * are the wait and the server. `undefined` for any other failure.
 */
export function earlierAttemptFileCopy(
  error: unknown,
): { title: string; message: string } | undefined {
  if (!(error instanceof UnfinishedHelloAtEntryError)) return undefined;
  const { folder, fileNames, ignoredPastAgeMs } = error;
  const [first, ...others] = fileNames;
  const one = others.length === 0;
  return {
    title: "A file from an earlier attempt is in the way",
    message:
      (one
        ? "A file from an earlier attempt that did not finish is still in "
        : "Files from earlier attempts that did not finish are still in ") +
      `the folder ${redactAndSanitizeForDisplay(folder)} on the server: ` +
      redactAndSanitizeForDisplay(first) +
      `${one ? "" : ` and ${others.length} more`}. ` +
      (ignoredPastAgeMs === undefined
        ? `Delete ${one ? "it" : "them"} on the server, then try again.`
        : `Try again once ${one ? "it is" : "they are"} more than ` +
          `${formatWaitDuration(ignoredPastAgeMs)} old, or delete ` +
          `${one ? "it" : "them"} on the server and try again.`),
  };
}

/** How many file names {@link otherRunFilesCopy} lists before it counts the
 * rest: an arbitrary working value, since a server chooses how many there
 * are. */
const LISTED_FILE_NAMES = 6;

function folderOnServer(folder: string): string {
  return folder === ""
    ? "the account's home folder"
    : `the folder ${redactAndSanitizeForDisplay(folder)}`;
}

/** The copy for a browser SFTP run refused because the exchange folder holds
 * files of another run. The web app deletes no such file, so the steps are the
 * wait and the server. `undefined` for any other failure.
 */
export function otherRunFilesCopy(
  error: unknown,
): { title: string; message: string } | undefined {
  if (!(error instanceof OtherRunFilesAtEntryError)) return undefined;
  const { folders, fileNames, ignoredPastAgeMs } = error;
  const one = fileNames.length === 1;
  const them = one ? "it" : "them";
  const listed = fileNames
    .slice(0, LISTED_FILE_NAMES)
    .map((name) => redactAndSanitizeForDisplay(name))
    .join(", ");
  const unlisted = fileNames.length - LISTED_FILE_NAMES;
  const byHand =
    "check that neither you nor your partner has an exchange running in " +
    `${folders.length === 1 ? "this folder" : "these folders"}, delete ` +
    `${them} on the server or ask whoever runs the server to, then try again.`;
  const pastAge =
    ignoredPastAgeMs === undefined
      ? ""
      : `try again once ${one ? "it is" : "they are"} more than ` +
        `${formatWaitDuration(ignoredPastAgeMs)} old. To run sooner, `;
  const steps =
    "A run that has just stopped can take about a minute to clear its files, " +
    `so wait a minute, then try again. If this happens again, ${pastAge}${byHand}`;
  return {
    title: one
      ? "A file from another run is in the way"
      : "Files from another run are in the way",
    message:
      `${one ? "A file" : "Files"} from another run ${one ? "is" : "are"} ` +
      `still in ${folders.map(folderOnServer).join(" or ")} on the server: ` +
      `${listed}${unlisted > 0 ? ` and ${unlisted} more` : ""}. ${steps}`,
  };
}

/** The title over a run refused because its partner's first message of
 * matching was its local-fault abort ({@link isPartnerStopAtMatchingStart});
 * shared by the one-shot exchange and the console. */
export const PARTNER_STOP_AT_MATCHING_START_TITLE = "Matching could not start";

/** The message over such a run, which names no party as the one to update. */
const PARTNER_STOP_AT_MATCHING_START_MESSAGE = `Your partner's run stopped. ${PARTNER_STOPPED_AT_MATCHING_REMEDY}`;

/** The copy for such a run read off the live error. `undefined` for any other
 * failure. */
export function partnerStopAtMatchingStartCopy(
  error: unknown,
): { title: string; message: string } | undefined {
  if (!isPartnerStopAtMatchingStart(error)) return undefined;
  return {
    title: PARTNER_STOP_AT_MATCHING_START_TITLE,
    message: PARTNER_STOP_AT_MATCHING_START_MESSAGE,
  };
}

/** The title over a run whose encryption or match stopped on a PSI worker that
 * reported no progress ({@link isShardStalled}), on the one-shot exchange. */
const SHARD_STALLED_TITLE = "Encrypting or matching the data made no progress";

/** The message over such a run: the error's own sentence, which names the step
 * and the next one, at the browser's progress timeout. */
export const SHARD_STALLED_MESSAGE = shardStalledError(
  PSI_PROGRESS_TIMEOUT_MS,
).message;

/** The copy for such a run read off the live error. `undefined` for any other
 * failure. */
export function shardStalledCopy(
  error: unknown,
): { title: string; message: string } | undefined {
  if (!isShardStalled(error)) return undefined;
  return { title: SHARD_STALLED_TITLE, message: SHARD_STALLED_MESSAGE };
}

/** The title over a run stopped because this party refused what its partner
 * sent as not following the exchange protocol (`isPartnerProtocolRefusal`).
 * The partner's run sends the same at every attempt until a party's run or
 * version changes, so no surface offers a retry for it. */
export const PARTNER_PROTOCOL_REFUSAL_TITLE =
  "Your partner's data did not follow the exchange protocol";

/** What stopped such a run, completing a sentence that ends "stopped
 * because". */
export const PARTNER_PROTOCOL_REFUSAL_PROBLEM =
  "your partner's data did not follow the exchange protocol";

/** The title over a run that completed and has no result, since the partner's
 * data could not be used. */
export const PARTNER_DATA_UNUSABLE_TITLE =
  "Your partner's data could not be used";

/** What such a run came to. */
export const PARTNER_DATA_UNUSABLE_PROBLEM =
  "The exchange completed, but your partner's data could not be used, so " +
  "there is no result.";

/** Why such a run is not run again yet. */
export const PARTNER_DATA_UNUSABLE_REMEDY =
  "Do not run this exchange again until you and your partner have found the " +
  "cause: a new run sends your records again.";

/** How a party in a browser and a party on the command line or a console each
 * update Alcove: nothing a run receives says which the partner runs. */
const HOW_EACH_PARTY_UPDATES =
  "In a browser, reloading the page updates it; on the command line, " +
  "updating to the latest version does (in a container, by pulling the " +
  "latest image or moving a pinned version to it), and a console also " +
  "needs a restart.";

const OLDER_VERSION_REMEDY: Record<OlderVersionSide, string> = {
  partner:
    "Your partner runs the older version: ask them to update Alcove. " +
    HOW_EACH_PARTY_UPDATES,
  "this-party": "This page runs the older version: reload it to update Alcove.",
  unknown:
    "Whichever of you runs the older version updates Alcove. " +
    HOW_EACH_PARTY_UPDATES,
};

/** A console's page comes from the installed Alcove or its container image,
 * so reloading the page does not update it. */
const CONSOLE_OLDER_VERSION_REMEDY =
  "This console runs the older version: update Alcove to the latest version " +
  "(in a container, pull the latest image, or move a pinned version to it), " +
  "then start the console again.";

function olderVersionRemedy(olderVersion: OlderVersionSide): string {
  return olderVersion === "this-party" && isConsoleBuild()
    ? CONSOLE_OLDER_VERSION_REMEDY
    : OLDER_VERSION_REMEDY[olderVersion];
}

/** The sentence naming what stopped the subject and that running it again does
 * the same, then the remedy. */
export function partnerProtocolRefusalMessage(
  subject: string,
  copy: { problem: string; remedy: string },
): string {
  return (
    `${subject} stopped because ${copy.problem}, and running it again ` +
    `stops the same way. ${copy.remedy}`
  );
}

/** The copy for such a run read off the live error: a version mismatch names
 * which party runs the older version where the refusal could tell. `problem`
 * completes a sentence that ends "stopped because". */
export function partnerProtocolRefusalCopy(error: unknown): {
  title: string;
  problem: string;
  remedy: string;
} {
  const olderVersion = olderVersionOf(error);
  if (olderVersion === undefined)
    return {
      title: PARTNER_PROTOCOL_REFUSAL_TITLE,
      problem: PARTNER_PROTOCOL_REFUSAL_PROBLEM,
      remedy:
        "Ask your partner to check that they run a current version of Alcove.",
    };
  return versionMismatchCopy(olderVersion);
}

/** The copy for a run refused over a version mismatch, by which party runs
 * the older version: read off this browser's own error, or off the field a
 * console's CLI states. `problem` completes a sentence that ends "stopped
 * because". */
export function versionMismatchCopy(olderVersion: OlderVersionSide): {
  title: string;
  problem: string;
  remedy: string;
} {
  return {
    title: "You and your partner run different versions of Alcove",
    problem: "you and your partner run different versions of Alcove",
    remedy: olderVersionRemedy(olderVersion),
  };
}

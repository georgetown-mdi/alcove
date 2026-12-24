/**
 * Notification copy shared between the next-visit alert and the unattended
 * runner's between-visit notification: the repeated-miss coordination state
 * (threshold, title, and the two phrasings every surface that reports repeated
 * misses holds), the title over each recorded failure tier, and the
 * single-column shortfall's delimiter remedy.
 *
 * It sits below the product directories because two readers need it and they are
 * in different layers: the saved-exchanges list and the per-exchange detail view
 * read the repeated-miss state through
 * {@link ../../recurring/scheduleSurfacingModel.ts}, the next-visit alert reads
 * the failure titles through {@link ../../recurring/managedRunLaunchModel.ts},
 * and the unattended runner's between-visit notification
 * ({@link ./betweenVisitNotice.ts}) reads both directly -- `psi/` cannot import
 * `recurring/`. One definition of each is what keeps the notification and the
 * next visit saying the same thing.
 *
 * Pure: the record's `consecutiveMisses` is read verbatim, and nothing here
 * advances or anticipates a write the runner has not made.
 */

import {
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
  PARTNER_STOPPED_RESPONDING_REMEDY,
  failureCauseOf,
  failureCauseSentence,
  formatWaitDuration,
} from "@alcove/failure-causes/failureCause";
import {
  isPartnerStopAtMatchingStart,
  isShardStalled,
  olderVersionOf,
} from "@alcove/core/failureClass";
import { MAX_WEBRTC_FRAME_BYTES } from "@alcove/connection/binaryPackBounds";
import { PARTNER_SILENCE_BOUND_MS } from "@alcove/connection-settings/waitDefaults";
import { UnfinishedHelloAtEntryError } from "@alcove/errors/errors";
import { WHERE_A_PARTNER_FINDS_ITS_FINGERPRINT } from "@alcove/core/exchange/signingChecks";
import { isConsoleBuild } from "@utils/clientConfig";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { shardStalledError } from "@alcove/core/psi/shardedPsiEngine";

import { BROWSER_PSI_SHARD_PROGRESS_TIMEOUT_MS } from "../workers/psiShardPolicy";

import { meetingPointFromSecret } from "./managedMeetingPoint";

import type { DivergentPartnerCertificate } from "@alcove/core/exchange/signingChecks";
import type { OlderVersionSide } from "@alcove/errors/errors";
import type { TermsDifferenceRefusedBy } from "@alcove/core/protocolSetup";

import type {
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  TooLargeReading,
} from "./managedExchangeRecord";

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
  /** The notification's one-line form: the state and both checks, deferring
   * the rest to the exchange's own surface. */
  line: string;
  /** The saved-exchanges row's short form, whose link to the exchange's page
   * leads to the steps: the bold lead sentence, then the likely cause. */
  rowLead: string;
  rowDetail: string;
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

/**
 * The coordination state a run of missed windows earns, or `undefined` below
 * the escalation threshold (a single miss demands nothing beyond the last
 * run's own outcome). Both phrasings name a schedule that differs from the
 * partner's as the likely cause, since each side enters the agreed window on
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
  const happened = `${misses.toString()} scheduled runs in a row have not happened, most likely because your schedule and your partner's open different windows`;
  return {
    misses,
    line:
      `${happened}. Compare the next window in UTC, the repeat, and the ` +
      `window length under Run schedule on this exchange's page with your ` +
      `partner's, and check this device's clock.`,
    rowLead: `${misses.toString()} scheduled runs were missed.`,
    rowDetail: "Your schedule may not line up with your partner's.",
    prompt:
      `${happened}; nothing has been paused, and the schedule stands. ` +
      `Ask your partner for their copy of the schedule and compare its ` +
      `next window in UTC, repeat, and window length with yours below, ` +
      `paste theirs under Local settings if it is the one you agreed on, and ` +
      `check this device's clock.` +
      (meetingPointFromSecret(record) ? ` ${RAN_ELSEWHERE_IMPORT_REMEDY}` : ""),
  };
}

/** The title over the benign input failure tier. */
export const INPUT_FAILURE_TITLE = "Your input file could not be used";

/** The title over the benign linkage-shortfall failure tier. */
export const TERMS_SHORTFALL_FAILURE_TITLE =
  "Your input file cannot match on everything this exchange agreed to";

/** The title over the benign terms-change failure tier. */
export const TERMS_CHANGE_FAILURE_TITLE =
  "Your partner's linkage terms changed";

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

/** The title over a too-large failure; shared by the one-shot exchange, a
 * managed run's live refusal, and the record read back. */
export function tooLargeFailureTitle(reading: TooLargeReading): string {
  const clause = tooLargeFailureClause(reading);
  return clause.charAt(0).toUpperCase() + clause.slice(1);
}

/** The set a too-large failure refused, in the words the next-visit alert and
 * the between-visit notification both state it in. */
export const TOO_LARGE_SET_SOURCE =
  "the set of values built from your input file";

/** The too-large tier's remedy, in the words the next-visit alert and the
 * between-visit notification both state it in. */
export const TOO_LARGE_REMEDY =
  "Split your input into smaller files and set up one exchange for each.";

/** The title over the interrupted-rotation failure tier. */
export const PARTIAL_ROTATION_FAILURE_TITLE =
  "This exchange is probably out of sync with your partner";

/** The title over the restored-copy failure tier. */
export const IMPORTED_FAILURE_TITLE =
  "This exchange was restored from a backup or key file";

/** The restored-copy tier's remedy, in the words the next-visit alert and the
 * between-visit notification both state it in: a restored copy may hold a
 * secret the partnership has rotated past, recovered by the newest copy or a
 * re-invite. */
export const IMPORTED_FAILURE_REMEDY =
  "If you have a newer backup or key file of this exchange, import it; " +
  "otherwise re-invite your partner";

/** The title over the Tier-2 unexplained failure tier. */
export const UNEXPLAINED_FAILURE_TITLE =
  "This run failed and needs you to check with your partner";

/**
 * The remedy for a shortfall whose input file read as ONE column, in the words
 * every managed surface states it in: the next-visit alert
 * ({@link ../../recurring/managedRunLaunchModel.ts}) and the between-visit
 * notification ({@link ./betweenVisitNotice.ts}).
 *
 * It names the control by its label and the section holding it, since the
 * notification is read away from the exchange's page.
 */
export const SINGLE_COLUMN_DELIMITER_REMEDY =
  "Its fields may use a different separator. Save the file with this " +
  'exchange\'s separator, or change "How your file separates fields" in ' +
  "this exchange's local settings to match your file.";

/** The title over a refusal of a partner's set larger than this browser can
 * match; shared by the one-shot exchange, a managed run's alert, and the
 * between-visit notification. */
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
  "Run this exchange with the command-line application, or ask your " +
  "partner to split their input into smaller files and set up one " +
  "exchange for each.";

/** The title over a run stopped because the partner's run refused to send its
 * set; shared by the one-shot exchange, a managed run's alert, and the
 * between-visit notification. */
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

/** The title over a recurring run the partner stopped over the signing
 * certificate; shared by a managed run's live and recorded alerts and the
 * between-visit notification, in the one-off exchange's words. */
export const PARTNER_REFUSED_CERTIFICATE_TITLE = "Your partner signs receipts";

/** What stopped such a run on an exchange that signs nothing, completing a
 * sentence that ends "stopped because". */
export const PARTNER_REFUSED_CERTIFICATE_PROBLEM =
  "your partner signs receipts and this exchange does not";

/** The remedy for such a run on an exchange that signs nothing, live or
 * recorded, in the words every surface states it in (docs/WEB_APP.md, Running
 * it again). */
export const RECURRING_CERTIFICATE_REMEDY =
  "To keep running this exchange, ask your partner to stop signing receipts " +
  "for it. Or, to sign receipts too, turn on 'Sign a receipt' under " +
  "'Signed receipt' on this exchange's page.";

/** The title over a run of an exchange that signs, stopped by a partner that
 * holds another fingerprint for this party, in the one-off exchange's words. */
export const PARTNER_PINNED_OTHER_FINGERPRINT_TITLE =
  "Your partner has a different fingerprint for you";

/** What stopped such a run, completing a sentence that ends "stopped
 * because". */
export const PARTNER_PINNED_OTHER_FINGERPRINT_PROBLEM =
  "your partner has a different signing fingerprint on file for you";

/** The remedy for such a run, live or recorded. A new invitation leaves the
 * partner's pin as it is, so it names the partner's trust of this party's
 * fingerprint instead. */
export const PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY =
  "Their run stopped too. Ask your partner to check with you that the " +
  "fingerprint this exchange signs with ('Copy fingerprint' under 'Signing " +
  "identities' on the home page) is yours and to trust it on their side, " +
  "then run this exchange again. If this browser still holds the identity " +
  "they have on file for you, choose it under 'Signed receipt' on this " +
  "exchange's page instead.";

/** The title over a run of an exchange that signs, stopped because this
 * browser refused the certificate the partner presented. */
export const REFUSED_PARTNER_CERTIFICATE_TITLE =
  "Your partner's signing certificate was refused";

/** What stopped such a run, completing a sentence that ends "stopped
 * because". The record does not hold which refusal it was, so it names each. */
export const REFUSED_PARTNER_CERTIFICATE_PROBLEM =
  "the signing certificate your partner presented is damaged, for another " +
  "name, or not the one this exchange holds for them";

/** The heading of the section where an acceptor's exchange that runs over
 * SFTP takes its partner's fresh invitation. */
export const PARTNER_REINVITE_SECTION_TITLE =
  "Fresh invitation from your partner";

/** The remedy for such a run where the record holds no fingerprint it can
 * offer to trust: the certificate was damaged or for another name, or the
 * pin has changed since. A run that meets another certificate offers the
 * trust step itself, so this names no new invitation. */
export const REFUSED_PARTNER_CERTIFICATE_REMEDY =
  "Ask your partner to check how they sign. If they now sign with another " +
  "identity, the next run that meets it shows both fingerprints and offers " +
  "to trust theirs.";

/** What stopped a live run whose partner presented a certificate failing a
 * check every certificate this exchange pins has to pass, by the check,
 * completing a sentence that ends "stopped because", and the step after it.
 * Neither offers the trust step: a certificate failing either check can never
 * sign a receipt this exchange accepts. */
export const PARTNER_CERTIFICATE_CHECK_FAILURE = {
  unverified: {
    problem:
      "the signing certificate your partner presented does not verify " +
      "under its own key",
    remedy:
      "Their signing identity is damaged. Ask them to make a new one, then " +
      "run this exchange again.",
  },
  unauthorizedIdentity: {
    problem:
      "the signing certificate your partner presented is for a name other " +
      "than the one in their terms",
    remedy:
      "Ask your partner to sign as the name in their terms, then run this " +
      "exchange again.",
  },
} as const;

/** The title over a run of an exchange that signs, stopped because the
 * partner presented a certificate other than the one pinned for them. */
export const DIVERGENT_PARTNER_CERTIFICATE_TITLE =
  "Your partner presented a different signing certificate";

/** What stopped such a run, completing a sentence that ends "stopped
 * because". */
export const DIVERGENT_PARTNER_CERTIFICATE_PROBLEM =
  "your partner presented a signing certificate other than the one this " +
  "exchange holds for them";

/** The label of the control that makes the presented fingerprint the
 * exchange's partner pin. */
export const TRUST_PRESENTED_FINGERPRINT_LABEL =
  "Trust the presented fingerprint";

/** The step after such a run, bound to the fingerprint the partner presented:
 * a new invitation leaves the pin as it is, so it is never the route. The
 * check with the partner comes first, then a step for a partner that changed
 * signing identity and one for a partner that did not. */
export const TRUST_PRESENTED_FINGERPRINT_STEP =
  "Before you change the fingerprint on file, ask your partner for their " +
  `fingerprint (${WHERE_A_PARTNER_FINDS_ITS_FINGERPRINT}) and check it ` +
  "against the presented one. If they changed signing " +
  "identity and the presented fingerprint is theirs, choose " +
  `'${TRUST_PRESENTED_FINGERPRINT_LABEL}' on this exchange's page and run ` +
  "it again. If they did not change it, ask them to sign with the identity " +
  "whose fingerprint is on file, then run this exchange again.";

/** The step after such a run where the presented fingerprint is the one the
 * partner replaced, which the exchange records as replaced on `replacedOn`,
 * its own `YYYY-MM-DD` date and not the partner's statement: the partner goes
 * back to its current identity first, and the trust step stays for a partner
 * that went back to the replaced one on purpose. */
export function replacedPartnerCertificateStep(replacedOn: string): string {
  return (
    "The presented fingerprint is your partner's replaced one, which this " +
    `exchange records as replaced on ${replacedOn}. Ask them to sign with ` +
    "their current signing identity, whose fingerprint is on file, then run " +
    "this exchange again. The replaced identity's signatures are only as strong as P-256. If " +
    "they tell you they went back to the replaced identity on purpose, choose " +
    `'${TRUST_PRESENTED_FINGERPRINT_LABEL}' on this exchange's page.`
  );
}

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
 * able to lose or reorder messages; shared by the one-shot exchange, the
 * recurring run, the between-visit notification and the console. */
export const PARTNER_CHANNEL_NOT_RELIABLE_TITLE =
  "Your partner's data channel was refused";

/** The title over a run of an exchange that signs, stopped because the
 * partner presented no signing certificate. */
export const PARTNER_STOPPED_SIGNING_TITLE = "Your partner did not sign";

/** What stopped such a run, completing a sentence that ends "stopped
 * because". */
export const PARTNER_STOPPED_SIGNING_PROBLEM =
  "your partner's run did not sign, and this exchange signs receipts";

/** The remedy for such a run, live or recorded: a re-invite meets the same
 * refusal, so it is not offered. */
export const PARTNER_STOPPED_SIGNING_REMEDY =
  "Ask your partner to sign receipts for this exchange again. Or, to run it " +
  "without a receipt, turn off 'Sign a receipt' under 'Signed receipt' on " +
  "this exchange's page.";

/** The title over a run of an exchange that signs, stopped before connecting
 * because this browser holds no usable identity under its fingerprint. */
export const SIGNING_IDENTITY_MISSING_TITLE =
  "This browser does not hold this exchange's signing identity";

/** How an acceptor's partner takes another identity: their re-invite keeps
 * the pin they hold, so their next run stops and offers to trust the new
 * fingerprint. */
const ANOTHER_IDENTITY_ACCEPTOR_STEP =
  "run this exchange with your partner. Their run stops and shows them the " +
  "fingerprint of the identity this exchange signs with now: ask them to " +
  "check it with you and trust it, then run the exchange again. Copy yours " +
  "with 'Copy fingerprint' under 'Signing identities' on the home page.";

/**
 * Why such a run stopped and what to do, as the run ends. Without the
 * identity's file, another identity is a new fingerprint for the partner:
 * an inviter's re-invite states it to the partner's take, and an acceptor's
 * partner trusts it at the run it stops.
 */
export function signingIdentityMissingMessage(
  fingerprint: string,
  side: "inviter" | "acceptor",
): string {
  return (
    "The run stopped before connecting, and nothing left this device: " +
    "this exchange signs its receipts with the signing identity whose " +
    `fingerprint is ${fingerprint}, and this browser cannot sign with it. ` +
    "Load the identity from its file with 'Load an identity from a file' " +
    "under 'Signing identities' on the home page, then run this exchange " +
    "again. Without the file, choose another identity under 'Signed " +
    "receipt' on this exchange's page, then " +
    (side === "inviter"
      ? "re-invite your partner."
      : ANOTHER_IDENTITY_ACCEPTOR_STEP)
  );
}

/** The title over such a run read back from the record, and over the
 * notification a scheduled one raises: past tense, since the identity may be
 * loaded or the setting changed by the time it is read. */
export const RECORDED_SIGNING_IDENTITY_MISSING_TITLE =
  "This browser did not hold the signing identity";

/** The title of a recorded run that could not mint from the exchange's
 * provider TURN key: no token saved, or the token or key id refused. */
export const TURN_PROVIDER_CREDENTIAL_FAILURE_TITLE =
  "The last run could not use this exchange's TURN key";

/**
 * Why such a run stopped, read back from the record, which keeps no
 * fingerprint from the run: the setting may have changed since, so the copy
 * names none and says what to do from what the record states now.
 * `signsNow` is whether the exchange signs receipts now.
 */
export function recordedSigningIdentityMissingMessage(
  signsNow: boolean,
  side: "inviter" | "acceptor",
): string {
  const stopped =
    "The last run stopped before connecting, and nothing left this device: " +
    "this browser did not hold the signing identity this exchange signed " +
    "with then.";
  if (!signsNow) return `${stopped} It signs nothing now, so run it again.`;
  return (
    `${stopped} If this browser holds the identity this exchange signs ` +
    "with now, run it again. Otherwise, load that identity from its file " +
    "with 'Load an identity from a file' under 'Signing identities' on the " +
    "home page, or choose another identity under 'Signed receipt' on this " +
    "exchange's page, then " +
    (side === "inviter"
      ? "re-invite your partner."
      : ANOTHER_IDENTITY_ACCEPTOR_STEP)
  );
}

/** The title over a run stopped because the partner could not save the new
 * shared secret this side had saved; shared by the one-shot exchange, a
 * managed run's alert, and the between-visit notification. */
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

/** The title of the alert for a rotation this device could not save: a run's
 * own and the standing condition it raised. */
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

/** The title of the alert for a refusal over a difference in the linkage
 * terms; shared by the one-shot exchange, a managed run's alert, and the
 * between-visit notification. */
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
    "stopped before any linkage key or data was sent.",
  partner:
    "Your partner stopped this exchange because your linkage terms differ " +
    "from theirs, before any linkage key or data was sent.",
};

/** The next step for a managed exchange whose partner refused its linkage
 * terms, naming the controls of the exchange page's Change terms section, in
 * the words the next-visit alert and the between-visit notification both
 * state it in. */
export const PARTNER_REFUSED_TERMS_REMEDY =
  "Agree on the linkage terms with your partner: choose Make a terms update " +
  "under Change terms on this exchange's page to send yours, or apply " +
  "theirs, then run again.";

/** The title over a run whose partner sent nothing during matching for as long
 * as the run waits; shared by the one-shot exchange and a managed run's
 * alert. */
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

/** The title over a run that found a file with this side's own name in the
 * exchange folder; shared by a saved exchange's run and the console. */
export const SHARED_NAME_TITLE = "Both sides may be using the same name";

/** The step for two sides set to one name, `setting` naming where the name
 * is changed; the caller ends the sentence. Shared as
 * {@link SHARED_NAME_TITLE} is. */
export function sameNameStep(setting: string): string {
  return (
    "The likely cause is that both sides set the same name: change " +
    `${setting} so the two names differ`
  );
}

/** The other cause of a file with this side's name being there as the run
 * starts, and its step; the caller ends the sentence. Shared as
 * {@link SHARED_NAME_TITLE} is. */
export const OWN_LEFTOVER_FILES_STEP =
  "If instead the listed files are left over from an earlier run of this " +
  "side, remove them after confirming no other session is using this folder";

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

/** The message over a recorded run that stopped on the
 * catalog's `partner-stopped-responding` cause. The record holds no wait, so
 * the time is stated only for a WebRTC run, whose wait is fixed: an SFTP run's
 * follows from the two record counts. */
export function recordedPartnerStoppedRespondingMessage(
  channel: ManagedExchangeRecord["exchangeFile"]["connection"]["channel"],
): string {
  const sentence =
    channel === "webrtc"
      ? failureCauseSentence({
          kind: "partner-stopped-responding",
          silentMs: PARTNER_SILENCE_BOUND_MS,
        })
      : "Your partner stopped responding during matching.";
  return `${sentence} ${PARTNER_STOPPED_RESPONDING_REMEDY}`;
}

/** The title over a run refused because its partner's first message of
 * matching was its local-fault abort ({@link isPartnerStopAtMatchingStart});
 * shared by the one-shot exchange, a managed run's live and recorded alerts,
 * and the between-visit notification. */
export const PARTNER_STOP_AT_MATCHING_START_TITLE = "Matching could not start";

/** The message over such a run, which names no party as the one to update. */
export const PARTNER_STOP_AT_MATCHING_START_MESSAGE = `Your partner's run stopped. ${PARTNER_STOPPED_AT_MATCHING_REMEDY}`;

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

/** The title over a run whose split encryption stopped on a PSI worker that
 * reported no progress ({@link isShardStalled}); shared by the one-shot
 * exchange and a managed run's live and recorded alerts. */
export const SHARD_STALLED_TITLE = "Encrypting the data made no progress";

/** The message over such a run: the error's own sentence, which names the step
 * and the next one, at the browser's progress timeout. */
export const SHARD_STALLED_MESSAGE = shardStalledError(
  BROWSER_PSI_SHARD_PROGRESS_TIMEOUT_MS,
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

/** The remedy for such a run read back from the record, which does not hold
 * whether the refusal was over a version mismatch. */
export const RECORDED_PARTNER_PROTOCOL_REFUSAL_REMEDY =
  "Check with your partner which version of Alcove each of you runs: " +
  "whoever runs the older one updates it.";

/** How a party in a browser and a party on the command line or a console each
 * update Alcove: nothing a run receives says which the partner runs. */
const HOW_EACH_PARTY_UPDATES =
  "In a browser, reloading the page updates it; on the command line, " +
  "updating to the latest Alcove image does, and a console also needs a " +
  "restart.";

const OLDER_VERSION_REMEDY: Record<OlderVersionSide, string> = {
  partner:
    "Your partner runs the older version: ask them to update Alcove. " +
    HOW_EACH_PARTY_UPDATES,
  "this-party": "This page runs the older version: reload it to update Alcove.",
  unknown:
    "Whichever of you runs the older version updates Alcove. " +
    HOW_EACH_PARTY_UPDATES,
};

/** A console runs from a container image, so reloading its page does not
 * update it. */
const CONSOLE_OLDER_VERSION_REMEDY =
  "This console runs the older version: update to the latest Alcove image " +
  "and start the console again.";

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

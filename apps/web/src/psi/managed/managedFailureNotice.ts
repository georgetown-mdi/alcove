/**
 * What a recurring exchange's failure says, grouped by what the person does
 * next. A group holds the title and the controls; a failure tier holds its
 * group, one line for the cause, what was sent, and the step. The run surface's
 * alert ({@link ../../recurring/managedRunLaunchModel.ts}) and the between-visit
 * notification ({@link ./betweenVisitNotice.ts}) are both composed here, so
 * they say the same thing.
 */

import {
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
  PARTNER_STOPPED_RESPONDING_REMEDY,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { PARTNER_SILENCE_BOUND_MS } from "@alcove/connection-settings/waitDefaults";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { WHERE_A_PARTNER_FINDS_ITS_FINGERPRINT } from "@alcove/core/exchange/signingChecks";

import { dateTimeLabel } from "../formatting";

import {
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
  SHARD_STALLED_MESSAGE,
  TRUSTED_PARTNER_CERTIFICATE_STEP,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
  capitalized,
  partnerSecretNotSavedKeptRemedy,
  reinviteIfRunsKeepFailing,
  tooLargeSetProblem,
} from "./managedFailureCopy";
import {
  partnerCertificateTrust,
  replacedPartnerCertificateOn,
} from "./managedRecordPartnerCertificate";
import { partnerStorageReach, storageReach } from "./managedFailureTiers";
import { MANAGED_INPUT_FILE_NAME } from "./managedInputHandle";
import { managedSigningFingerprint } from "./managedExchangeRecord";
import { meetingPointFromSecret } from "./managedMeetingPoint";

import type { DivergentPartnerCertificate } from "@alcove/core/exchange/signingChecks";
import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { ManagedFailureTier } from "./managedFailureTiers";
import type { ManagedLocalState } from "./managedLocalStateShape";

/** The controls below a failure's alert: the re-invite, the out-of-band
 * confirmation and its two-outcome gate, or none. `"retry"` adds none either,
 * and says running again is the step, so the link back to the list is not
 * shown. None of them gates the run control. */
export type ManagedRunRecovery = "reinvite" | "retry" | "confirm" | "none";

/** What the person does next: something on this device, something settled with
 * the partner, another run, a fresh invitation, or the out-of-band
 * confirmation of a partner this run could not verify. */
export type ManagedFailureGroup =
  "fix-here" | "ask-partner" | "run-again" | "new-invitation" | "confirm";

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
  confirm: {
    title: "This run failed and needs you to check with your partner",
    recovery: "confirm",
  },
};

/** What a failure states about what the run sent, `"unstated"` where the tier
 * does not show it. */
type FailureSent = "nothing-left" | "nothing-sent" | "before-data" | "unstated";

const SENT_LINES: Readonly<Record<FailureSent, string>> = {
  "nothing-left":
    "The run stopped before connecting, and nothing left this device.",
  "nothing-sent": "The run stopped before anything was sent to your partner.",
  "before-data": "The run stopped before any linkage key or data was sent.",
  unstated: "",
};

/** A failure's own lines, and where one reading of a tier differs from the
 * tier's entry in {@link KINDS}. */
export interface ManagedFailureText {
  /** What happened, in one line. */
  cause: string;
  /** What to do, short enough for a notification. */
  step: string;
  /** More of the step, shown on the exchange's page only. */
  onPage?: string;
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

/** Which scheduled window's end notifies of a tier: a failed run's, a missed
 * window's, either, or none, which leaves the tier to the next visit. */
type FailureNotified = "after-failure" | "after-miss" | "after-either" | "no";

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

/** A clause that completes "stopped because", as a sentence of its own. */
export function sentence(clause: string): string {
  return `${capitalized(clause)}.`;
}

/** The input file read as one column, or short of an agreed linkage key. */
export function termsShortfallText(singleColumn: boolean): ManagedFailureText {
  return singleColumn
    ? {
        cause: "Your input file was read as a single column.",
        step:
          "The file may use a different separator. Save it with this " +
          'exchange\'s separator, or change "How your file separates fields" ' +
          "in this exchange's local settings to match your file.",
        tag: "single-column",
      }
    : {
        cause: "Your input file cannot supply every agreed linkage key.",
        step: "Use a file that can, or set the exchange up again.",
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
      "Their signing identity is damaged. Ask them to make a new one, then " +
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
            "another identity, the next run that meets it shows both " +
            "fingerprints and offers to trust theirs.",
        };
  const cause =
    "Your partner presented a signing certificate other than the one this " +
    "exchange holds for them.";
  if (trust === "trusted")
    return {
      cause,
      step: TRUSTED_PARTNER_CERTIFICATE_STEP,
      group: "run-again",
    };
  const replacedOn = replacedPartnerCertificateOn(record, refused);
  return {
    cause,
    partnerCertificate: refused,
    ...(replacedOn === undefined
      ? {
          step:
            "Ask your partner for their fingerprint and check it against the " +
            "presented one on this exchange's page. If they changed signing " +
            "identity and the presented fingerprint is theirs, choose " +
            `'${TRUST_PRESENTED_FINGERPRINT_LABEL}' there. If they did not ` +
            "change it, ask them to sign with the identity whose fingerprint " +
            "is on file. Then run this exchange again.",
          onPage:
            "Where your partner finds their fingerprint: " +
            `${WHERE_A_PARTNER_FINDS_ITS_FINGERPRINT}.`,
        }
      : {
          step:
            "The presented fingerprint is your partner's replaced one, which " +
            `this exchange records as replaced on ${replacedOn}. Ask them to ` +
            "sign with their current signing identity, whose fingerprint is " +
            "on file, then run this exchange again.",
          onPage:
            "The replaced identity's signatures are only as strong as P-256. " +
            "If they tell you they went back to the replaced identity on " +
            `purpose, choose '${TRUST_PRESENTED_FINGERPRINT_LABEL}' on this ` +
            "exchange's page.",
        }),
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
    ? "This exchange signs its receipts with the signing identity whose " +
      `fingerprint is ${fingerprint}, and this browser cannot sign with it.`
    : "This browser did not hold the signing identity this exchange signed " +
      "with then.";
  if (!live && managedSigningFingerprint(record) === undefined)
    return {
      cause,
      step: "It signs nothing now, so run it again.",
      group: "run-again",
    };
  return {
    cause,
    step:
      "Load the identity this exchange signs with from its file, with 'Load " +
      "an identity from a file' under 'Signing identities' on the home page, " +
      "then run this exchange again.",
    onPage:
      (live
        ? ""
        : "If this browser holds it by now, run the exchange again. ") +
      "Without the file, choose another identity under 'Signed receipt' on " +
      "this exchange's page, then " +
      (record.side === "acceptor"
        ? "run this exchange with your partner. Their run stops and shows " +
          "them the fingerprint of the identity this exchange signs with now: " +
          "ask them to check it with you and trust it, then run the exchange " +
          "again. Copy yours with 'Copy fingerprint' under 'Signing " +
          "identities' on the home page."
        : "re-invite your partner."),
  };
}

/** The shared secret passed `expires`. */
export function expiredText(expires: string | undefined): ManagedFailureText {
  return {
    cause:
      expires === undefined
        ? "The shared secret expired."
        : `The shared secret expired ${dateTimeLabel(new Date(expires))}.`,
    step: "Re-invite your partner to run this exchange again.",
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
  const reach = partnerStorageReach(record, now);
  if (reach === "kept")
    return {
      cause,
      step: partnerSecretNotSavedKeptRemedy(record.side),
      reinvite: "if-runs-keep-failing",
    };
  return {
    cause,
    step:
      reach === "not-kept-after-success"
        ? "This exchange needs a fresh invitation, which keeps your terms and " +
          "gives it a new secret."
        : "No run can reach your partner until this exchange gets a fresh " +
          "invitation, which keeps your terms and gives it a new secret.",
  };
}

const TEMPORARY_PROBLEM =
  "This is usually a temporary connection problem, not a problem with your " +
  "data.";
const TRY_AGAIN = "try again. If it keeps failing, re-invite your partner.";

/** Every failure tier. A tier with no entry, and an entry with no group, does
 * not typecheck. */
const KINDS: Readonly<Record<ManagedFailedTier, FailureKind>> = {
  input: {
    group: "fix-here",
    sent: "unstated",
    notified: "after-failure",
    describe: () => ({
      cause:
        "The input file is missing, unreadable, or lacks the columns this " +
        "exchange needs.",
      step:
        `Put a file with those columns in place (${MANAGED_INPUT_FILE_NAME} ` +
        "in this exchange's folder, where it has one).",
    }),
  },
  "terms-shortfall": {
    group: "fix-here",
    sent: "nothing-left",
    notified: "after-failure",
    describe: ({ lastRun }) =>
      termsShortfallText(lastRun?.singleColumnInput === true),
  },
  "too-large": {
    group: "fix-here",
    sent: "unstated",
    notified: "after-failure",
    describe: ({ lastRun }) => ({
      cause:
        "The set of values built from your input file " +
        `${tooLargeSetProblem(lastRun ?? {})}, so it was not sent.`,
      step: "Split your input into smaller files and set up one exchange for each.",
      ...(lastRun?.setUncounted === true ? { tag: "uncounted" } : {}),
    }),
  },
  "signing-identity-missing": {
    group: "fix-here",
    sent: "nothing-left",
    notified: "after-failure",
    describe: (record) => signingIdentityMissingText(record),
  },
  "turn-provider-credential": {
    group: "fix-here",
    sent: "nothing-sent",
    notified: "after-failure",
    describe: ({ ownRelay }) => {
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
      };
    },
  },
  // What this tier's run sent is left out: the terms exchange that meets the
  // change is past the boundary such a claim is gated on.
  "terms-change": {
    group: "fix-here",
    sent: "unstated",
    notified: "after-failure",
    describe: (_record, local) =>
      local?.termsProposal !== undefined
        ? {
            cause:
              "Your partner's linkage terms changed, and this run did not " +
              "take them on.",
            step:
              "Apply or decline the change on this exchange's page. Runs stop " +
              "until you apply the change or your partner returns to the " +
              "agreed terms.",
            recurs: false,
          }
        : {
            cause:
              "Your partner's linkage terms changed and the change was " +
              "declined, so this exchange is unchanged.",
            step:
              "Run it again to see the change, then accept or decline it. " +
              "Scheduled runs stop until you do.",
            recurs: false,
          },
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
    notified: "after-failure",
    describe: () => ({
      cause: sentence(PARTNER_SET_TOO_LARGE_PROBLEM),
      step: PARTNER_SET_TOO_LARGE_REMEDY,
    }),
  },
  "partner-refused-set": {
    group: "ask-partner",
    sent: "unstated",
    notified: "after-failure",
    describe: () => ({
      cause: sentence(PARTNER_REFUSED_SET_PROBLEM),
      step: PARTNER_REFUSED_SET_REMEDY,
    }),
  },
  "partner-refused-terms": {
    group: "ask-partner",
    sent: "before-data",
    notified: "after-failure",
    describe: () => ({
      cause:
        "Your partner's run refused your linkage terms, which differ from " +
        "theirs.",
      step:
        "Agree on the linkage terms with your partner: choose Make a terms " +
        "update under Change terms on this exchange's page to send yours, or " +
        "apply theirs, then run again.",
    }),
  },
  "partner-refused-certificate": {
    group: "ask-partner",
    sent: "unstated",
    notified: "after-failure",
    describe: (record) =>
      partnerRefusedCertificateText(
        managedSigningFingerprint(record) !== undefined,
      ),
  },
  "partner-channel-not-reliable": {
    group: "ask-partner",
    sent: "nothing-sent",
    notified: "after-failure",
    describe: () => ({
      cause:
        "Your partner opened a data channel that can lose or reorder " +
        "messages, so this run refused it.",
      step: PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
    }),
  },
  "refused-partner-certificate": {
    group: "ask-partner",
    sent: "before-data",
    notified: "after-failure",
    describe: (record) =>
      refusedPartnerCertificateText(record, record.lastRun?.partnerCertificate),
  },
  "partner-stopped-signing": {
    group: "ask-partner",
    sent: "before-data",
    notified: "after-failure",
    describe: () => ({
      cause:
        "Your partner's run did not sign, and this exchange signs receipts.",
      step:
        "Ask your partner to sign receipts for this exchange again. Or, to " +
        "run it without a receipt, turn off 'Sign a receipt' under 'Signed " +
        "receipt' on this exchange's page.",
    }),
  },
  "partner-protocol-refusal": {
    group: "ask-partner",
    sent: "unstated",
    notified: "after-failure",
    describe: () => ({
      cause: sentence(PARTNER_PROTOCOL_REFUSAL_PROBLEM),
      step:
        "Check with your partner which version of Alcove each of you runs: " +
        "whoever runs the older one updates it.",
    }),
  },
  "partner-stop-at-matching-start": {
    group: "ask-partner",
    sent: "unstated",
    notified: "after-failure",
    describe: () => ({
      cause: "Your partner's run stopped as matching started.",
      step: PARTNER_STOPPED_AT_MATCHING_REMEDY,
      recurs: false,
    }),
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
    describe: () => ({
      cause: TEMPORARY_PROBLEM,
      step: capitalized(TRY_AGAIN),
    }),
  },
  // Not the no-show copy, which says what THIS run sent: a recorded no-show
  // belongs to whichever run stamped it.
  missed: {
    group: "run-again",
    sent: "unstated",
    notified: "no",
    describe: (record) => ({
      cause: TEMPORARY_PROBLEM,
      step: meetingPointFromSecret(record)
        ? `${RAN_ELSEWHERE_IMPORT_REMEDY} Otherwise ${TRY_AGAIN}`
        : capitalized(TRY_AGAIN),
    }),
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
    describe: () => ({
      cause:
        "A run stopped before saving the new secret on this device, and a " +
        "later run did not reach your partner, who probably has a secret this " +
        "device lacks.",
      step: "Re-invite your partner.",
    }),
  },
  imported: {
    group: "new-invitation",
    sent: "unstated",
    notified: "after-miss",
    describe: () => ({
      cause:
        "No run has succeeded since this exchange was restored from a backup " +
        "or key file, so it may be out of date.",
      step:
        "If you have a newer backup or key file of this exchange, import it. " +
        "Otherwise re-invite your partner.",
    }),
  },
  // Names no benign cause and invents no security guidance: the message to
  // forward and the gate are {@link ./managedFailureConfirmation.ts}'s.
  unexplained: {
    group: "confirm",
    sent: "unstated",
    notified: "after-failure",
    describe: () => ({
      cause: "This run could not verify your partner.",
      step:
        "Send your partner the message on this exchange's page over your " +
        "usual trusted channel, and confirm with them before you re-invite.",
      onPage:
        "This can be an ordinary problem on their side, or a sign that " +
        "someone is interfering.",
    }),
  },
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
  return notified === "after-either" || notified === `after-${after}`;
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
  /** What happened, what was sent, and the step. */
  summary: string;
  /** {@link summary}, and the rest of the step. */
  message: string;
}

/** Compose `tier`'s notice from `text`, which `tier`'s group lays out unless
 * `text` names another. */
export function managedFailureNotice(
  tier: ManagedFailedTier,
  text: ManagedFailureText,
): ManagedFailureNotice {
  const { title, recovery, recurs } = GROUPS[text.group ?? KINDS[tier].group];
  const joined = (lines: ReadonlyArray<string | undefined>) =>
    lines.filter((line) => line !== undefined && line !== "").join(" ");
  const summary = joined([
    text.cause,
    SENT_LINES[text.sent ?? KINDS[tier].sent],
    text.recurs === false ? undefined : recurs,
    text.step,
  ]);
  return {
    title,
    recovery,
    summary,
    message: joined([summary, text.onPage]),
  };
}

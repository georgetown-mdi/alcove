/**
 * What the installed app runtime tells the operator between visits, derived from
 * the run bookkeeping the next visit's surfaces read: the window's disposition,
 * the record's `lastRun` and `consecutiveMisses`, the local backup marker, and the
 * failure tier those resolve to. The moments docs/MANAGED_EXCHANGE.md lists
 * under "The between-visit notification" earn a notification and everything
 * else stays quiet.
 *
 * Pure, and a reader only: it writes nothing, keeps no status of its own, and can
 * report no state the next visit cannot. A moment with nothing to say returns
 * `undefined`, which is the whole of the "everything else stays quiet" rule.
 *
 * Each notice carries the {@link BetweenVisitNotice.tag} that decides whether it
 * fires. A tag naming one occurrence -- a run that just finished, a window that
 * just passed -- differs at every occurrence, so each fires once; a tag naming a
 * STANDING state -- repeated misses, an input the runs cannot use, a refused
 * disclosure, a set too large to send, a missing or refused TURN key token, an
 * unverified partner, an answer that holds the schedule -- is the same string while that state stands, so the
 * second window that meets it says nothing further
 * ({@link ./managedScheduleRuntime.ts} holds the comparison).
 */

import {
  PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
  PARTNER_STOPPED_AT_MATCHING_REMEDY,
} from "@alcove/failure-causes/failureCause";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";

import { dateTimeLabel } from "../formatting";

import { partnerStorageReach, readManagedFailure } from "./managedFailureTiers";
import { deriveManagedBackupState } from "./managedBackupState";

import {
  COMPROMISE_ACKNOWLEDGE_LABEL,
  DOES_NOT_ADD_UP_OPTION,
} from "./managedFailureConfirmation";
import {
  DIVERGENT_PARTNER_CERTIFICATE_PROBLEM,
  DIVERGENT_PARTNER_CERTIFICATE_TITLE,
  IMPORTED_FAILURE_REMEDY,
  IMPORTED_FAILURE_TITLE,
  INPUT_FAILURE_TITLE,
  PARTIAL_ROTATION_FAILURE_TITLE,
  PARTNER_CHANNEL_NOT_RELIABLE_TITLE,
  PARTNER_PINNED_OTHER_FINGERPRINT_PROBLEM,
  PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY,
  PARTNER_PINNED_OTHER_FINGERPRINT_TITLE,
  PARTNER_PROTOCOL_REFUSAL_PROBLEM,
  PARTNER_PROTOCOL_REFUSAL_TITLE,
  PARTNER_REFUSED_CERTIFICATE_PROBLEM,
  PARTNER_REFUSED_CERTIFICATE_TITLE,
  PARTNER_REFUSED_SET_PROBLEM,
  PARTNER_REFUSED_SET_REMEDY,
  PARTNER_REFUSED_SET_TITLE,
  PARTNER_REFUSED_TERMS_REMEDY,
  PARTNER_SECRET_NOT_SAVED_PROBLEM,
  PARTNER_SECRET_NOT_SAVED_TITLE,
  PARTNER_SET_TOO_LARGE_PROBLEM,
  PARTNER_SET_TOO_LARGE_REMEDY,
  PARTNER_SET_TOO_LARGE_TITLE,
  PARTNER_STOPPED_SIGNING_PROBLEM,
  PARTNER_STOPPED_SIGNING_REMEDY,
  PARTNER_STOPPED_SIGNING_TITLE,
  PARTNER_STOP_AT_MATCHING_START_TITLE,
  RAN_ELSEWHERE_IMPORT_REMEDY,
  RECORDED_PARTNER_PROTOCOL_REFUSAL_REMEDY,
  RECORDED_SIGNING_IDENTITY_MISSING_TITLE,
  RECURRING_CERTIFICATE_REMEDY,
  REFUSED_PARTNER_CERTIFICATE_PROBLEM,
  REFUSED_PARTNER_CERTIFICATE_REMEDY,
  REFUSED_PARTNER_CERTIFICATE_TITLE,
  REPEATED_MISS_TITLE,
  SINGLE_COLUMN_DELIMITER_REMEDY,
  TERMS_CHANGE_FAILURE_TITLE,
  TERMS_DIFFERENCE_TITLE,
  TERMS_SHORTFALL_FAILURE_TITLE,
  TOO_LARGE_REMEDY,
  TOO_LARGE_SET_SOURCE,
  TRUSTED_PARTNER_CERTIFICATE_STEP,
  TRUST_PRESENTED_FINGERPRINT_LABEL,
  TURN_PROVIDER_CREDENTIAL_FAILURE_TITLE,
  UNEXPLAINED_FAILURE_TITLE,
  partnerSecretNotSavedKeptRemedy,
  repeatedMissCoordination,
  tooLargeFailureTitle,
  tooLargeSetProblem,
} from "./managedFailureCopy";
import {
  managedSigningFingerprint,
  parseStoredInstant,
} from "./managedExchangeRecord";
import {
  recordedPartnerCertificateTrust,
  replacedPartnerCertificateOn,
  trustablePartnerCertificate,
} from "./managedRecordPartnerCertificate";
import { meetingPointFromSecret } from "./managedMeetingPoint";
import { standingCompromiseResponse } from "./managedRecordLastRun";

import type {
  ManagedExchangeRecord,
  TooLargeReading,
} from "./managedExchangeRecord";
import type { ManagedLocalState } from "./managedLocalStateShape";
import type { ManagedScheduleWindowDisposition } from "./managedSchedule";

/** Which moment a notice reports. Each maps to a state the next visit shows. */
export type BetweenVisitNoticeKind =
  | "backup"
  | "missed"
  | "skipped"
  | "repeated-misses"
  | "partial-rotation"
  | "imported"
  | "input"
  | "terms-shortfall"
  | "too-large"
  | "partner-set-too-large"
  | "partner-refused-set"
  | "partner-storage"
  | "partner-refused-terms"
  | "partner-refused-certificate"
  | "partner-channel-not-reliable"
  | "refused-partner-certificate"
  | "partner-stopped-signing"
  | "signing-identity-missing"
  | "turn-provider-credential"
  | "partner-protocol-refusal"
  | "partner-stop-at-matching-start"
  | "terms-change"
  | "unexplained";

/** One OS notification: what happened, what to do about it, and the tag that
 * decides whether it fires at all. */
export interface BetweenVisitNotice {
  /** The moment this notice reports. */
  kind: BetweenVisitNoticeKind;
  /** The notification's title: the state, named without the exchange's label so
   * a glance reads the same for every exchange. */
  title: string;
  /** The notification's body: which exchange, what happened, and the operator's
   * move. */
  body: string;
  /** The fire-once key, unique per record (see this module's header). It is also
   * the platform notification's own tag, which keeps one exchange's notice from
   * replacing another's on the operator's screen. */
  tag: string;
}

/** What one record's window leaves behind, as the runner reported it and the
 * store holds it afterwards. */
export interface BetweenVisitNoticeInput {
  /** The record as stored after the window's bookkeeping landed. */
  record: ManagedExchangeRecord;
  /** The record's local sibling state, which holds the backup marker. */
  local: ManagedLocalState | undefined;
  /** Fully-elapsed windows this wake's catch-up walk counted before any attempt. */
  caughtUpMisses: number;
  /** The window's disposition, absent where the wake neither occupied nor
   * skipped a window. */
  disposition?: ManagedScheduleWindowDisposition;
  /** The instant the notice is derived at, for the failure tiering's lapse check. */
  now: number;
}

/** The title over each moment. The failure titles are the same constants
 * the next visit's own alert holds its title to
 * ({@link ../../recurring/managedRunLaunchModel.ts}), which
 * betweenVisitNotice.test.ts holds this surface's titles equal to; the
 * completed-run, missed-window and skipped-window titles are this surface's own,
 * the next visit having no alert for any of them. */
const NOTICE_TITLES: Record<
  Exclude<BetweenVisitNoticeKind, "repeated-misses" | "too-large">,
  string
> = {
  backup: "A scheduled run finished; back up this exchange",
  missed: "A scheduled run did not happen",
  skipped: "Scheduled runs are on hold",
  "partial-rotation": PARTIAL_ROTATION_FAILURE_TITLE,
  imported: IMPORTED_FAILURE_TITLE,
  input: INPUT_FAILURE_TITLE,
  "terms-shortfall": TERMS_SHORTFALL_FAILURE_TITLE,
  "terms-change": TERMS_CHANGE_FAILURE_TITLE,
  "partner-set-too-large": PARTNER_SET_TOO_LARGE_TITLE,
  "partner-refused-set": PARTNER_REFUSED_SET_TITLE,
  "partner-storage": PARTNER_SECRET_NOT_SAVED_TITLE,
  "partner-refused-terms": TERMS_DIFFERENCE_TITLE,
  "partner-refused-certificate": PARTNER_REFUSED_CERTIFICATE_TITLE,
  "partner-channel-not-reliable": PARTNER_CHANNEL_NOT_RELIABLE_TITLE,
  "refused-partner-certificate": REFUSED_PARTNER_CERTIFICATE_TITLE,
  "partner-stopped-signing": PARTNER_STOPPED_SIGNING_TITLE,
  "signing-identity-missing": RECORDED_SIGNING_IDENTITY_MISSING_TITLE,
  "turn-provider-credential": TURN_PROVIDER_CREDENTIAL_FAILURE_TITLE,
  "partner-protocol-refusal": PARTNER_PROTOCOL_REFUSAL_TITLE,
  "partner-stop-at-matching-start": PARTNER_STOP_AT_MATCHING_START_TITLE,
  unexplained: UNEXPLAINED_FAILURE_TITLE,
};

/**
 * The notice one record's window earns, or `undefined` where it earns none.
 *
 * The order is the design's: a completed run's stale backup first, then the
 * failures that block every later window, then the window the operator's own
 * answer held back, then the misses -- so a window that did not run for a reason
 * the operator must answer says that rather than counting another quiet miss
 * beside it.
 *
 * The switch is exhaustive over `disposition` (including `undefined`, for a
 * wake that occupied no window) with a `default` narrowed to `never`: a new
 * disposition fails to compile here rather than falling through this surface
 * silently. `"desynced"` routes through the same failure path as `"failed"` --
 * no runtime call site constructs it today (a rotation desync surfaces as an
 * auth-kind `"failed"` run), but the type admits it, so this surface must too.
 */
export function betweenVisitNotice(
  input: BetweenVisitNoticeInput,
): BetweenVisitNotice | undefined {
  const { record, local, disposition, caughtUpMisses, now } = input;
  const name = exchangeName(record.label);
  switch (disposition) {
    case "succeeded": {
      if (deriveManagedBackupState(local?.backup).kind === "backed-up")
        return undefined;
      return {
        kind: "backup",
        title: NOTICE_TITLES.backup,
        body:
          `${name} just ran, and its secret changed, so the backup you hold ` +
          `no longer restores it. Open this app and back up this exchange.`,
        tag: noticeTag(record.id, `backup:${record.lastRun?.at ?? ""}`),
      };
    }
    case "failed":
    case "desynced": {
      const notice = failureNotice(record, local, now, name);
      if (notice !== undefined) return notice;
      break;
    }
    case "skipped":
      return skippedNotice(record, name);
    case "missed":
    case "unattempted":
    case undefined:
      break;
    default: {
      const unreachable: never = disposition;
      return unreachable;
    }
  }
  if (disposition !== "missed" && caughtUpMisses === 0) return undefined;
  const { tier } = readManagedFailure(record, local, now);
  if (tier === "partial-rotation") return partialRotationNotice(record, name);
  if (tier === "imported" && meetingPointFromSecret(record))
    return importedNotice(record, name);
  // The partner's failed save stands beside these misses, so the notice names
  // its step under the tag that state already fired, never another wait. A
  // run that succeeded since then answered it, and these are plain misses.
  if (
    tier === "partner-storage" &&
    partnerStorageReach(record, now) !== "succeeded-since"
  )
    return failureNotice(record, local, now, name);
  return missNotice(record, name);
}

/** The name of the list a saved exchange's page is opened from. */
const RECURRING_EXCHANGES_SCREEN = "Recurring exchanges";

/** The notice a window skipped under the operator's compromise response earns:
 * the answer, the date it was given where the record holds a readable one, and
 * the control on the exchange's page that clears it. */
function skippedNotice(
  record: ManagedExchangeRecord,
  name: string,
): BetweenVisitNotice {
  const response = standingCompromiseResponse(record);
  const answeredAt =
    response === undefined ? undefined : instantLabel(response.at);
  const answered =
    answeredAt === undefined
      ? `you answered "${DOES_NOT_ADD_UP_OPTION}"`
      : `on ${answeredAt} you answered "${DOES_NOT_ADD_UP_OPTION}"`;
  return {
    kind: "skipped",
    title: NOTICE_TITLES.skipped,
    body:
      `${name} skipped a scheduled run because ${answered} about a failed ` +
      `run. Once your partner confirms on a trusted channel, open it in ` +
      `${RECURRING_EXCHANGES_SCREEN} and choose ` +
      `"${COMPROMISE_ACKNOWLEDGE_LABEL}", or remove it.`,
    tag: noticeTag(record.id, "skipped"),
  };
}

/** The notice a passed window earns where it follows a key exchange that never
 * saved its rotation: the misses are what a secret the partner saved and this
 * device did not produces, so the notice names the re-invite rather than
 * another wait. Its tag names the standing state, so later misses say nothing
 * further while it stands. */
function partialRotationNotice(
  record: ManagedExchangeRecord,
  name: string,
): BetweenVisitNotice {
  return {
    kind: "partial-rotation",
    title: NOTICE_TITLES["partial-rotation"],
    body:
      `${name}: a run stopped before saving the new secret on this device, ` +
      `and a later scheduled run did not reach your partner. Open this app ` +
      `and re-invite your partner.`,
    tag: noticeTag(record.id, "partial-rotation"),
  };
}

/** The notice a passed window earns where it follows an import no run has
 * succeeded since: the restored copy may hold a secret the partnership has
 * rotated past, so the notice names the newest copy and the re-invite rather
 * than another wait. Its tag names the standing state, as the
 * partial-rotation notice's does. */
function importedNotice(
  record: ManagedExchangeRecord,
  name: string,
): BetweenVisitNotice {
  return {
    kind: "imported",
    title: NOTICE_TITLES.imported,
    body:
      `${name} was restored from a backup or key file, and a scheduled run ` +
      `since then did not connect to your partner. ` +
      `${IMPORTED_FAILURE_REMEDY} in this app.`,
    tag: noticeTag(record.id, "imported"),
  };
}

/** The notice a failed window earns from the tier its bookkeeping resolves to,
 * or `undefined` for a tier the next visit alone answers. A tier with a notice
 * blocks every later window until the operator acts. The tier is read exactly
 * as the next visit reads it, so a failure a benign state explains -- a restore
 * since the last success, a rotation this device could not save -- stays as
 * quiet here as it is there.
 *
 * The shortfall splits on the stamp's own `singleColumnInput`, the same split
 * the next visit's alert makes ({@link ../../recurring/managedRunLaunchModel.ts}).
 * The reading rides the tag as well as the body: the two readings are different
 * standing states with different remedies, so a shortfall that becomes a
 * one-column reading says so rather than being suppressed as the state already
 * reported. */
function failureNotice(
  record: ManagedExchangeRecord,
  local: ManagedLocalState | undefined,
  now: number,
  name: string,
): BetweenVisitNotice | undefined {
  const { tier } = readManagedFailure(record, local, now);
  switch (tier) {
    case "input":
      return {
        kind: "input",
        title: NOTICE_TITLES.input,
        body:
          `${name} could not run: its input file is missing, unreadable, or ` +
          `lacks the columns this exchange needs. Put the file back in place; ` +
          `later windows stop until you do.`,
        tag: noticeTag(record.id, "input"),
      };
    case "terms-shortfall": {
      const singleColumn = record.lastRun?.singleColumnInput === true;
      return {
        kind: "terms-shortfall",
        title: NOTICE_TITLES["terms-shortfall"],
        body: singleColumn
          ? `${name} stopped before connecting: its input file was read as a ` +
            `single column. ${SINGLE_COLUMN_DELIMITER_REMEDY}`
          : `${name} stopped before connecting: its input file cannot supply ` +
            `every agreed linkage key. Open this app and use a file that can, ` +
            `or set the exchange up again.`,
        tag: noticeTag(
          record.id,
          singleColumn ? "terms-shortfall:single-column" : "terms-shortfall",
        ),
      };
    }
    case "terms-change":
      return {
        kind: "terms-change",
        title: NOTICE_TITLES["terms-change"],
        body:
          local?.termsProposal !== undefined
            ? `${name} stopped: your partner's linkage terms changed. Open this ` +
              `app to apply or decline the change; later windows stop until you ` +
              `do.`
            : `${name} stopped: your partner's linkage terms changed and the ` +
              `change was declined. Open this app and run it to accept or ` +
              `decline; later windows stop until you do.`,
        tag: noticeTag(record.id, "terms-change"),
      };
    case "partner-set-too-large":
      return {
        kind: "partner-set-too-large",
        title: NOTICE_TITLES["partner-set-too-large"],
        body:
          `${name} stopped because ${PARTNER_SET_TOO_LARGE_PROBLEM}, and every ` +
          `later window stops the same way until your partner's input is ` +
          `smaller. ${PARTNER_SET_TOO_LARGE_REMEDY}`,
        tag: noticeTag(record.id, "partner-set-too-large"),
      };
    case "partner-refused-set":
      return {
        kind: "partner-refused-set",
        title: NOTICE_TITLES["partner-refused-set"],
        body:
          `${name} stopped because ${PARTNER_REFUSED_SET_PROBLEM}, and every ` +
          `later window stops the same way until your partner fixes the cause. ` +
          PARTNER_REFUSED_SET_REMEDY,
        tag: noticeTag(record.id, "partner-refused-set"),
      };
    case "partner-storage": {
      const reach = partnerStorageReach(record, now);
      const reinvite = "Open this app and re-invite your partner.";
      return {
        kind: "partner-storage",
        title: NOTICE_TITLES["partner-storage"],
        body:
          `${name} stopped because ${PARTNER_SECRET_NOT_SAVED_PROBLEM}. ` +
          (reach === "kept"
            ? partnerSecretNotSavedKeptRemedy(record.side)
            : reach === "not-kept-after-success"
              ? reinvite
              : "Scheduled runs keep running but cannot reach your partner " +
                `until you re-invite them. ${reinvite}`),
        tag: noticeTag(record.id, "partner-storage"),
      };
    }
    case "partner-refused-terms":
      return {
        kind: "partner-refused-terms",
        title: NOTICE_TITLES["partner-refused-terms"],
        body:
          `${name} stopped because your partner's run refused your linkage ` +
          `terms, which differ from theirs, and every later window stops the ` +
          `same way until you agree on them. ${PARTNER_REFUSED_TERMS_REMEDY}`,
        tag: noticeTag(record.id, "partner-refused-terms"),
      };
    case "partner-refused-certificate": {
      // An exchange that signs presented a certificate, so its partner holds
      // another fingerprint for this party, as the next visit reads it.
      const signs = managedSigningFingerprint(record) !== undefined;
      return {
        kind: "partner-refused-certificate",
        title: signs
          ? PARTNER_PINNED_OTHER_FINGERPRINT_TITLE
          : NOTICE_TITLES["partner-refused-certificate"],
        body:
          `${name} stopped because ` +
          (signs
            ? PARTNER_PINNED_OTHER_FINGERPRINT_PROBLEM
            : PARTNER_REFUSED_CERTIFICATE_PROBLEM) +
          ", and every later window stops the same way. " +
          (signs
            ? PARTNER_PINNED_OTHER_FINGERPRINT_REMEDY
            : RECURRING_CERTIFICATE_REMEDY),
        tag: noticeTag(record.id, "partner-refused-certificate"),
      };
    }
    case "partner-channel-not-reliable":
      return {
        kind: "partner-channel-not-reliable",
        title: NOTICE_TITLES["partner-channel-not-reliable"],
        body:
          `${name} stopped because your partner opened a data channel that ` +
          `can lose or reorder messages, so this run refused it, and every ` +
          `later window stops the same way. ` +
          PARTNER_CHANNEL_NOT_RELIABLE_REMEDY,
        tag: noticeTag(record.id, "partner-channel-not-reliable"),
      };
    case "refused-partner-certificate": {
      // A scheduled run never trusts the certificate: the notice sends the
      // operator to the page, which shows both fingerprints and the control.
      const trust = recordedPartnerCertificateTrust(record);
      if (trust === "trusted")
        return {
          kind: "refused-partner-certificate",
          title: DIVERGENT_PARTNER_CERTIFICATE_TITLE,
          body:
            `${name} stopped because ${DIVERGENT_PARTNER_CERTIFICATE_PROBLEM}. ` +
            TRUSTED_PARTNER_CERTIFICATE_STEP,
          tag: noticeTag(record.id, "refused-partner-certificate"),
        };
      const trustable = trust === "trustable";
      const refused = trustablePartnerCertificate(record);
      const replacedOn =
        refused === undefined
          ? undefined
          : replacedPartnerCertificateOn(record, refused);
      return {
        kind: "refused-partner-certificate",
        title: trustable
          ? DIVERGENT_PARTNER_CERTIFICATE_TITLE
          : NOTICE_TITLES["refused-partner-certificate"],
        body:
          `${name} stopped because ` +
          (trustable
            ? DIVERGENT_PARTNER_CERTIFICATE_PROBLEM
            : REFUSED_PARTNER_CERTIFICATE_PROBLEM) +
          ", and every later window stops the same way. " +
          (replacedOn !== undefined
            ? "Your partner presented the signing certificate they replaced, " +
              `which this exchange records as replaced on ${replacedOn}. Ask ` +
              "them to sign with their current one."
            : trustable
              ? "Open this exchange's page and check the presented " +
                "fingerprint with your partner: choose " +
                `'${TRUST_PRESENTED_FINGERPRINT_LABEL}' there if they changed ` +
                "signing identity, or ask them to sign with the identity on " +
                "file."
              : REFUSED_PARTNER_CERTIFICATE_REMEDY),
        tag: noticeTag(record.id, "refused-partner-certificate"),
      };
    }
    case "partner-stopped-signing":
      return {
        kind: "partner-stopped-signing",
        title: NOTICE_TITLES["partner-stopped-signing"],
        body:
          `${name} stopped because ${PARTNER_STOPPED_SIGNING_PROBLEM}, and ` +
          `every later window stops the same way. ` +
          PARTNER_STOPPED_SIGNING_REMEDY,
        tag: noticeTag(record.id, "partner-stopped-signing"),
      };
    case "signing-identity-missing":
      return {
        kind: "signing-identity-missing",
        title: NOTICE_TITLES["signing-identity-missing"],
        body:
          `${name} stopped before connecting: this browser cannot sign with ` +
          "its signing identity, and later windows stop the same way. Open " +
          "this app and load the identity from its file under 'Signing " +
          "identities' on the home page.",
        tag: noticeTag(record.id, "signing-identity-missing"),
      };
    case "turn-provider-credential": {
      const provider = record.ownRelay?.provider?.provider;
      const from =
        provider === undefined
          ? "the relay provider"
          : TURN_PROVIDER_NAMES[provider];
      return {
        kind: "turn-provider-credential",
        title: NOTICE_TITLES["turn-provider-credential"],
        body:
          `${name} stopped before connecting: it could not get a TURN ` +
          `credential from ${from}, because this browser has no API token ` +
          `saved for the exchange's TURN key or ${from} refused the token or ` +
          "key id. Later windows stop the same way. Open this app and set or " +
          "check the key id and API token under Connection settings on the " +
          "exchange's page.",
        tag: noticeTag(record.id, "turn-provider-credential"),
      };
    }
    case "partner-protocol-refusal":
      return {
        kind: "partner-protocol-refusal",
        title: NOTICE_TITLES["partner-protocol-refusal"],
        body:
          `${name} stopped because ${PARTNER_PROTOCOL_REFUSAL_PROBLEM}, and ` +
          `every later window stops the same way. ` +
          RECORDED_PARTNER_PROTOCOL_REFUSAL_REMEDY,
        tag: noticeTag(record.id, "partner-protocol-refusal"),
      };
    case "partner-stop-at-matching-start":
      return {
        kind: "partner-stop-at-matching-start",
        title: NOTICE_TITLES["partner-stop-at-matching-start"],
        body: `${name} stopped because your partner's run stopped. ${PARTNER_STOPPED_AT_MATCHING_REMEDY}`,
        tag: noticeTag(record.id, "partner-stop-at-matching-start"),
      };
    case "too-large": {
      const reading: TooLargeReading = record.lastRun ?? {};
      return {
        kind: "too-large",
        title: tooLargeFailureTitle(reading),
        body:
          `${name} stopped because ${TOO_LARGE_SET_SOURCE} ` +
          `${tooLargeSetProblem(reading)}, and every later window stops the ` +
          `same way. ${TOO_LARGE_REMEDY}`,
        tag: noticeTag(
          record.id,
          reading.setUncounted === true ? "too-large:uncounted" : "too-large",
        ),
      };
    }
    case "unexplained":
      return {
        kind: "unexplained",
        title: NOTICE_TITLES.unexplained,
        body:
          `${name} could not verify your partner. Open this app for the message ` +
          `to send them on your usual trusted channel, and confirm with them ` +
          `before you re-invite.`,
        tag: noticeTag(record.id, "unexplained"),
      };
    case "custody-unreadable":
    case "expired":
    case "imported":
    case "missed":
    case "none":
    case "partial-rotation":
    case "partner-stopped-responding":
    case "shard-stalled":
    case "storage":
    case "transport":
      return undefined;
    default: {
      const unreachable: never = tier;
      return unreachable;
    }
  }
}

/**
 * The notice a passed window earns: the coordination prompt once the consecutive
 * misses reach the escalation threshold, and the quiet informational line below
 * it. The escalated tag names the standing state rather than the window, so the
 * misses after it say nothing further while that state stands.
 *
 * A wake that finds several windows elapsed reaches this once, with the count the
 * catch-up walk wrote, rather than once per window.
 */
function missNotice(
  record: ManagedExchangeRecord,
  name: string,
): BetweenVisitNotice | undefined {
  const schedule = record.schedule;
  if (schedule === undefined) return undefined;
  const fromSecret = meetingPointFromSecret(record);
  const coordination = repeatedMissCoordination(schedule, record);
  if (coordination !== undefined)
    return {
      kind: "repeated-misses",
      title: REPEATED_MISS_TITLE,
      body:
        `${name}: ${coordination.line}` +
        (fromSecret ? ` ${RAN_ELSEWHERE_IMPORT_REMEDY}` : ""),
      tag: noticeTag(record.id, "repeated-misses"),
    };
  const next = instantLabel(schedule.nextWindow);
  return {
    kind: "missed",
    title: NOTICE_TITLES.missed,
    body:
      `${name} missed a scheduled run window.` +
      (next === undefined ? "" : ` The next window opens ${next}.`) +
      (fromSecret
        ? ` ${RAN_ELSEWHERE_IMPORT_REMEDY} Otherwise no action is needed; `
        : " No action is needed; ") +
      `the next window runs as scheduled.`,
    tag: noticeTag(record.id, `missed:${schedule.nextWindow}`),
  };
}

/** How an exchange is named in a notice: its label, or a fixed stand-in where the
 * operator left it empty (the saved list names an unlabelled exchange the same
 * way). */
function exchangeName(label: string): string {
  return label.trim() === "" ? "An unnamed exchange" : label;
}

/** A stored instant phrased for display, or `undefined` where the stored value is
 * not one -- the sentence naming it is then left out rather than showing a
 * placeholder. */
function instantLabel(stored: string): string | undefined {
  const parsed = parseStoredInstant(stored);
  return Number.isNaN(parsed) ? undefined : dateTimeLabel(new Date(parsed));
}

/** The fire-once key for one record's notice. The record's id keeps two
 * exchanges in the same state apart, on the platform's own notification tag as
 * well as in the runtime's comparison. */
function noticeTag(id: string, state: string): string {
  return `${id}|${state}`;
}

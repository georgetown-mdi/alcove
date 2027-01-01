/**
 * The terms an acceptance adopts from an invitation, the comparison of those
 * terms against a configuration that already exists, and the fail-closed
 * records an acceptance writes into that configuration:
 * `expected_partner_deduplicate`, and `signing.partner_fingerprint` where the
 * invitation states the inviter's signing fingerprint.
 *
 * Every entry point takes what it needs as arguments, so any command that
 * records consent to an invitation's terms drives the same derivation and the
 * same write. A lost write of that record disables a check a later
 * `alcove exchange` makes, with no signal at run time, so a caller either
 * lets the write throw or takes {@link writeAcceptanceRecordReportingLoss},
 * which sets the persistence-loss exit code.
 */

import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderWarning,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import type { RelayLocator } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { CleaningChange } from "@alcove/standardization/cleaningUnderTerms";
import { shownPath } from "@alcove/party-files/commandLine";
import { withOwnPathMarked } from "@alcove/party-files/ownPathError";

import {
  refuseLocalWriteFault,
  type OfflineProvisioningCommand,
} from "./commands/provision";
import {
  type AcceptedPinRefresh,
  diffLinkageTerms,
  type TermsUpdateWrite,
  persistAcceptedPartnerFingerprint,
  persistExpectedPartnerDeduplicate,
  type ReconcileDiff,
} from "./config";
import { reportPersistenceLoss, type EventStreamEmitter } from "./eventStream";

/** What an acceptance takes from the invitation it consents to. */
export interface AcceptedInvitationTerms {
  /**
   * This party's linkage terms: the invitation's agreed fields, keys and
   * algorithm, under this party's own identity, with the output direction
   * mirrored (see `deriveAcceptedLinkageTerms` in @alcove/standardization).
   */
  linkageTerms: LinkageTerms;
  /**
   * The `deduplicate` the invitation declared for the inviting party's own
   * side, recorded as `expected_partner_deduplicate`.
   */
  expectedPartnerDeduplicate: boolean;
  /** The relay the invitation's webrtc endpoint names, if any. */
  invitationRelay: RelayLocator | undefined;
  /**
   * The inviter's signing fingerprint the invitation states, pinned as
   * `signing.partner_fingerprint`; absent from a terms update, which changes
   * no pin.
   */
  inviterSigningFingerprint?: string;
}

/**
 * Derive {@link AcceptedInvitationTerms} from a validated invitation, or a
 * verified terms update, and the identity this party runs under. Throws where
 * the terms are refused for an acceptor (see `deriveAcceptedLinkageTerms`).
 *
 * `ownDeduplicate` is this party's own side of the cardinality, `false` where
 * omitted: an acceptance offers no control over it, while an applied terms
 * update keeps the value the configuration already holds.
 */
export function deriveAcceptedInvitationTerms(
  token: Pick<
    InvitationToken,
    "linkageTerms" | "connectionEndpoint" | "inviterSigningFingerprint"
  >,
  identity: string,
  ownDeduplicate = false,
): AcceptedInvitationTerms {
  return {
    linkageTerms: deriveAcceptedLinkageTerms(
      token.linkageTerms,
      identity,
      ownDeduplicate,
    ),
    expectedPartnerDeduplicate: token.linkageTerms.deduplicate,
    invitationRelay:
      token.connectionEndpoint?.channel === "webrtc"
        ? token.connectionEndpoint.relay
        : undefined,
    ...(token.inviterSigningFingerprint !== undefined
      ? { inviterSigningFingerprint: token.inviterSigningFingerprint }
      : {}),
  };
}

/**
 * Compare the linkage terms of a configuration already kept against the
 * terms an acceptance adopts, returning the disagreements that must refuse
 * keeping it. The soft mismatches are logged at info.
 */
export function diffKeptLinkageTerms(params: {
  existing: ExchangeSpec;
  accepted: LinkageTerms;
  log: { info: (message: string) => void };
}): ReconcileDiff[] {
  const { existing, accepted, log } = params;
  const { conflicts, warnings } = diffLinkageTerms(
    existing.linkageTerms,
    accepted,
    existing.metadata,
  );
  for (const w of warnings) log.info(w);
  return conflicts;
}

/**
 * What a lost write of the acceptance record leaves in force, for a run that
 * continues past the loss with the configuration it kept.
 */
function acceptanceRecordLossNotice(
  configPath: string,
): MessageWithOperatorText {
  return messageWithOperatorText`the exchange continues and the existing configuration at ${operatorSuppliedText(
    configPath,
  )} stands, but recording the duplicate matching your partner declared in it failed; the next 'alcove exchange' holds your partner to the value that configuration already records, and to no value if it records none`;
}

/**
 * Write the acceptance record without letting a failure stop the caller: a
 * lost write is logged with its cause, reported on the event
 * stream, and sets the persistence-loss exit code. Returns whether the record
 * was written.
 */
export function writeAcceptanceRecordReportingLoss(
  configPath: string,
  expectedPartnerDeduplicate: boolean,
  report: {
    log: { warn: (message: string) => void };
    eventStream: EventStreamEmitter | undefined;
  },
): boolean {
  try {
    persistExpectedPartnerDeduplicate(configPath, expectedPartnerDeduplicate);
    return true;
  } catch (err) {
    const notice = acceptanceRecordLossNotice(configPath);
    report.log.warn(
      `${redactAndRenderWarning(notice)}: ${sanitizeErrorForDisplay(withOwnPathMarked(err))}`,
    );
    reportPersistenceLoss(notice, report.eventStream);
    return false;
  }
}

/**
 * What an acceptance reports once it pinned the inviter's signing fingerprint
 * in the configuration at `configPath`, or `undefined` where the pin on file
 * was already that value.
 */
export function acceptedPinNotice(
  refresh: AcceptedPinRefresh,
  fingerprint: string,
  configPath: string,
): string | undefined {
  if (refresh === "unchanged") return undefined;
  const shown = shownPath(configPath);
  return (
    `pinned your partner's signing fingerprint ${fingerprint}, from the ` +
    `invitation, as signing.partner_fingerprint in ${shown}` +
    (refresh === "replaced" ? ", replacing the fingerprint pinned there" : "") +
    ". A signed exchange refuses any other certificate from your partner."
  );
}

/**
 * Pin the inviter's signing fingerprint in the configuration at `configPath`
 * and report it with {@link acceptedPinNotice}.
 *
 * @throws {UsageError} for `command`, where the filesystem refuses the write.
 */
export function writeAcceptedPin(
  command: OfflineProvisioningCommand,
  configPath: string,
  fingerprint: string,
  log: { info: (message: string) => void },
): void {
  const refresh = refuseLocalWriteFault(
    command,
    {
      what: messageWithOperatorText`your partner's signing fingerprint into ${operatorSuppliedText(configPath)}`,
    },
    () => persistAcceptedPartnerFingerprint(configPath, fingerprint),
  );
  const notice = acceptedPinNotice(refresh, fingerprint, configPath);
  if (notice !== undefined) log.info(notice);
}

/**
 * What applying a verified terms update writes into the configuration it
 * changes (see `persistTermsUpdate`): the terms that update adopts, and the
 * acceptance record an acceptance of the same terms would write -- the
 * partner's declared `deduplicate`. `cleaning` is what the terms change in this
 * party's own cleaning, absent where they change none.
 */
export function termsUpdateWrite(
  accepted: AcceptedInvitationTerms,
  cleaning?: CleaningChange,
): TermsUpdateWrite {
  return {
    linkageTerms: accepted.linkageTerms,
    expectedPartnerDeduplicate: accepted.expectedPartnerDeduplicate,
    cleaning,
  };
}

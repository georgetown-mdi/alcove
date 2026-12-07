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

import {
  deriveAcceptedLinkageTerms,
  operatorSuppliedText,
  redactAndRenderOperatorSuppliedText,
  sanitizeErrorForDisplay,
} from "@alcove/core";
import type {
  ExchangeSpec,
  InvitationToken,
  LinkageTerms,
  RelayLocator,
} from "@alcove/core";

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
   * mirrored (see `deriveAcceptedLinkageTerms` in core).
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
 * core refuses the terms for an acceptor (see `deriveAcceptedLinkageTerms`).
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
 * keeping it. The soft mismatches are logged as warnings.
 */
export function diffKeptLinkageTerms(params: {
  existing: ExchangeSpec;
  accepted: LinkageTerms;
  log: { warn: (message: string) => void };
}): ReconcileDiff[] {
  const { existing, accepted, log } = params;
  const { conflicts, warnings } = diffLinkageTerms(
    existing.linkageTerms,
    accepted,
  );
  for (const w of warnings) log.warn(w);
  return conflicts;
}

/**
 * What a lost write of the acceptance record leaves in force, for a run that
 * continues past the loss with the configuration it kept.
 */
function acceptanceRecordLossNotice(configPath: string): string {
  return (
    `the exchange continues and the existing configuration at ` +
    `${configPath} stands, but recording the duplicate ` +
    `matching your partner declared in it failed; the next ` +
    `'alcove exchange' holds your partner to the value that ` +
    `configuration already records, and to no value if it records ` +
    `none`
  );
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
    report.log.warn(`${notice}: ${sanitizeErrorForDisplay(err)}`);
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
  const shown = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(configPath),
  );
  return (
    `pinned your partner's signing fingerprint ${fingerprint}, from the ` +
    `invitation, as signing.partner_fingerprint in ${shown}` +
    (refresh === "replaced" ? ", replacing the fingerprint pinned there" : "") +
    ". A signed exchange refuses any other certificate from your partner."
  );
}

/**
 * {@link persistAcceptedPartnerFingerprint} without letting a failure stop
 * the caller, for a run that continues with the configuration it kept: a lost
 * write is logged with its cause, reported on the event stream, and sets the
 * persistence-loss exit code. The pin on file is then unchanged.
 */
export function writeAcceptedPinReportingLoss(
  configPath: string,
  fingerprint: string,
  report: {
    log: {
      info: (message: string) => void;
      warn: (message: string) => void;
    };
    eventStream: EventStreamEmitter | undefined;
  },
): void {
  let refresh: AcceptedPinRefresh;
  try {
    refresh = persistAcceptedPartnerFingerprint(configPath, fingerprint);
  } catch (err) {
    const notice =
      `the exchange continues and the existing configuration at ` +
      `${configPath} stands, but pinning your partner's signing ` +
      `fingerprint from the invitation in it failed, so its ` +
      `signing.partner_fingerprint is unchanged; set it to ${fingerprint} ` +
      `by hand`;
    report.log.warn(`${notice}: ${sanitizeErrorForDisplay(err)}`);
    reportPersistenceLoss(notice, report.eventStream);
    return;
  }
  const notice = acceptedPinNotice(refresh, fingerprint, configPath);
  if (notice !== undefined) report.log.info(notice);
}

/**
 * What applying a verified terms update writes into the configuration it
 * changes (see `persistTermsUpdate`): the terms that update adopts, and the
 * acceptance record an acceptance of the same terms would write -- the
 * partner's declared `deduplicate`.
 */
export function termsUpdateWrite(
  accepted: AcceptedInvitationTerms,
): TermsUpdateWrite {
  return {
    linkageTerms: accepted.linkageTerms,
    expectedPartnerDeduplicate: accepted.expectedPartnerDeduplicate,
  };
}

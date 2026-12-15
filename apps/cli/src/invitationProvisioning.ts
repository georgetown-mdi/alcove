/**
 * The checks `alcove exchange --invitation` makes against its configuration
 * on the run that writes the key an invitation provides, before it connects
 * (docs/CLI.md, "Provisioning the key file from an invitation"): the
 * invitation's terms, compared as `alcove accept` compares them, and, on the
 * accepting party's side, the partner's signing fingerprint the invitation
 * states, pinned as `alcove accept` pins it. A run from a key an earlier run
 * stored makes neither.
 */

import {
  computeCertificateFingerprint,
  deriveAcceptedLinkageTerms,
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
  UsageError,
} from "@alcove/core";
import type {
  ExchangeDataSpec,
  InvitationToken,
  SigningConfig,
  SigningKeyHandle,
} from "@alcove/core";

import {
  assertPartnerFingerprintRecordable,
  assertRunConfigWritesUnanchored,
  configDirectoryWritable,
  partnerPinReplacement,
} from "./config";
import { termsDifferencesTheRunRefuses } from "./keptConfigurationTake";

/**
 * Which party this run is to the invitation: the one that made it, the one
 * it was sent to, or `unknown` where neither the invitation nor the
 * configuration tells them apart.
 */
export type InvitationSeat = "inviter" | "acceptor" | "unknown";

/**
 * The seat {@link InvitationSeat} names. Where the invitation states a
 * signing fingerprint: `inviter` where it is that of `ownSigner`, this
 * party's own certificate, and `acceptor` where it is another. Where it
 * states none: the `connection.role` a `webrtc` configuration states,
 * `configurationRole`, and `unknown` without one, as an `sftp` or `filedrop`
 * configuration has.
 */
export async function invitationSeat(
  inviterSigningFingerprint: string | undefined,
  ownSigner: SigningKeyHandle | undefined,
  configurationRole: "inviter" | "acceptor" | undefined,
): Promise<InvitationSeat> {
  if (inviterSigningFingerprint === undefined)
    return configurationRole ?? "unknown";
  if (
    ownSigner !== undefined &&
    (await computeCertificateFingerprint(ownSigner.certificate)) ===
      inviterSigningFingerprint
  )
    return "inviter";
  return "acceptor";
}

// The comparison reads no party's identity, so the derived terms take any
// label the derivation admits.
const COMPARED_ACCEPTOR_LABEL = "acceptor";

/**
 * Refuse an invitation whose terms the configuration's run would refuse at
 * the terms exchange, through {@link termsDifferencesTheRunRefuses}, the
 * comparison `alcove accept` makes taking an invitation into a kept
 * configuration. On the accepting side the partner's terms are the
 * invitation's, its `deduplicate` held to the one the configuration records;
 * on the inviting side they are the terms an acceptance derives from it. A
 * seat that is `unknown` is refused only where neither reading matches, and
 * the refusal states the accepting side's differences; the terms exchange
 * still refuses a reading that does not match the partner's own terms.
 *
 * @throws {UsageError} naming each difference.
 */
export function refuseInvitationTermsMismatch(
  token: InvitationToken,
  own: Pick<ExchangeDataSpec, "linkageTerms" | "expectedPartnerDeduplicate">,
  seat: InvitationSeat,
  configPath: string,
): void {
  const ownTerms = own.linkageTerms;
  if (ownTerms === undefined) return;
  const asAcceptor = (): string[] =>
    termsDifferencesTheRunRefuses(
      ownTerms,
      token.linkageTerms,
      own.expectedPartnerDeduplicate,
    );
  const asInviter = (): string[] =>
    termsDifferencesTheRunRefuses(
      ownTerms,
      deriveAcceptedLinkageTerms(token.linkageTerms, COMPARED_ACCEPTOR_LABEL),
      undefined,
    );
  const differences = seat === "inviter" ? asInviter() : asAcceptor();
  if (differences.length === 0) return;
  if (seat === "unknown" && asInviter().length === 0) return;
  const message = messageWithOperatorText`this invitation's terms differ from the configuration at ${operatorSuppliedText(
    configPath,
  )}: ${differences.join("; ")}. The run stopped before connecting and wrote nothing. Check with your partner that this invitation is the one for this configuration's exchange; to set up a new exchange from it, run 'alcove accept' with it.`;
  throw keepOperatorSuppliedText(new UsageError(message.text), message);
}

/**
 * The partner's signing fingerprint this run records from the invitation, or
 * `undefined` where it records none, refusing before the run connects where
 * it cannot take the pin:
 *
 * - The inviting side, and an invitation stating no fingerprint, pin
 *   nothing; the inviting side's configuration is still held to
 *   {@link assertPartnerFingerprintRecordable}.
 * - A configuration pinning another fingerprint is refused, naming both.
 * - A configuration already pinning it records nothing.
 * - A configuration that cannot be written is refused under
 *   `signing.mode: certificate`, by {@link assertPartnerFingerprintRecordable}
 *   stating the fingerprint, and records nothing under any other mode, whose
 *   run verifies no certificate.
 *
 * The fingerprint is written by `persistAcceptedPartnerFingerprint`, the
 * write `alcove accept` makes, so its key path is checked here for a YAML
 * anchor that write would refuse.
 *
 * @throws {UsageError} for a different pin on file, an anchored key path, or
 *   a certificate-mode configuration that cannot record the invitation's pin.
 * @throws {OperatorConfigError} on the inviting side, for a certificate-mode
 *   configuration that cannot record the pin its first contact adopts.
 */
export function invitationPartnerPin(params: {
  token: InvitationToken;
  seat: InvitationSeat;
  signing: SigningConfig | undefined;
  configPath: string;
}): string | undefined {
  const { token, seat, signing, configPath } = params;
  const stated = token.inviterSigningFingerprint;
  if (stated === undefined) return undefined;
  if (seat === "inviter") {
    assertPartnerFingerprintRecordable(signing, configPath);
    return undefined;
  }
  const replacement = partnerPinReplacement(
    signing?.partnerFingerprint,
    stated,
  );
  if (replacement !== undefined) {
    const message = messageWithOperatorText`the configuration at ${operatorSuppliedText(
      configPath,
    )} pins your partner's signing fingerprint ${replacement.pinned}, and this invitation states ${replacement.invitation}, so the run stopped before connecting and wrote nothing. If your partner changed signing identity, check the new fingerprint with them, then take this invitation with 'alcove accept', which replaces the pin, or trust the new fingerprint with 'alcove config set --partner-fingerprint=${replacement.invitation}', giving it the same --config-file.`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  if (signing?.partnerFingerprint === stated) return undefined;
  assertPartnerFingerprintRecordable(signing, configPath, stated);
  if (!configDirectoryWritable(configPath)) return undefined;
  assertRunConfigWritesUnanchored(configPath, [
    ["signing", "partner_fingerprint"],
  ]);
  return stated;
}

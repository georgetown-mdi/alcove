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
  redactAndRenderOperatorSuppliedText,
  UsageError,
} from "@alcove/core";
import type {
  ConnectionConfig,
  ExchangeDataSpec,
  InvitationToken,
  SigningConfig,
  SigningKeyHandle,
} from "@alcove/core";

import {
  assertPartnerFingerprintRecordable,
  assertRunConfigWritesUnanchored,
  configFileWritable,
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
 * The fingerprint of `signer`, this run's own signing certificate, or
 * `undefined` where the run loads none.
 */
export async function ownSigningFingerprint(
  signer: SigningKeyHandle | undefined,
): Promise<string | undefined> {
  return signer === undefined
    ? undefined
    : computeCertificateFingerprint(signer.certificate);
}

/**
 * The seat {@link InvitationSeat} names. The `connection.role` a `webrtc`
 * configuration states, `configurationRole`, decides it. Without one, as an
 * `sftp` or `filedrop` configuration has, the signing fingerprint the
 * invitation states decides it: `inviter` where it is `ownFingerprint`, this
 * party's own, and `acceptor` where it is another. With neither, `unknown`.
 */
export function invitationSeat(
  inviterSigningFingerprint: string | undefined,
  ownFingerprint: string | undefined,
  configurationRole: "inviter" | "acceptor" | undefined,
): InvitationSeat {
  if (configurationRole !== undefined) return configurationRole;
  if (inviterSigningFingerprint === undefined) return "unknown";
  return inviterSigningFingerprint === ownFingerprint ? "inviter" : "acceptor";
}

/**
 * Whether the party running a configuration accepted the invitation its
 * exchange came from, which is where a certificate other than an unconfirmed
 * pin withholds the trust step. A `webrtc` configuration's `connection.role`
 * decides it; else the seat an `exchange --invitation` run found, `seat`;
 * else the acceptance record `expected_partner_deduplicate`, which only an
 * acceptance writes. A configuration none of them place, such as one both
 * parties wrote by hand, keeps the trust step.
 */
export function runsAcceptingSide(
  spec: Pick<ExchangeDataSpec, "expectedPartnerDeduplicate"> & {
    connection: ConnectionConfig;
  },
  seat: InvitationSeat = "unknown",
): boolean {
  if (
    spec.connection.channel === "webrtc" &&
    spec.connection.role !== undefined
  )
    return spec.connection.role === "acceptor";
  if (seat !== "unknown") return seat === "acceptor";
  return spec.expectedPartnerDeduplicate !== undefined;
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
 * still refuses a reading that does not match the partner's own terms. The
 * inviting side's refusal sends it back to its own invitation and
 * configuration, the accepting side's to its partner.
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
  const message =
    seat === "inviter"
      ? messageWithOperatorText`this invitation's terms differ from those in the configuration at ${operatorSuppliedText(
          configPath,
        )}: ${differences.join("; ")}. The run stopped before connecting and wrote nothing. Make the invitation again from this configuration, or correct linkage_terms in it.`
      : messageWithOperatorText`this invitation's terms differ from the configuration at ${operatorSuppliedText(
          configPath,
        )}: ${differences.join("; ")}. The run stopped before connecting and wrote nothing. Check with your partner that this invitation is the one for this configuration's exchange; to set up a new exchange from it, run 'alcove accept' with it.`;
  throw keepOperatorSuppliedText(new UsageError(message.text), message);
}

/**
 * The partner's signing fingerprint this run records from the invitation, or
 * `undefined` where it records none, refusing before the run connects where
 * it cannot take the pin:
 *
 * - An invitation stating no fingerprint pins nothing.
 * - The inviting side, and an invitation stating `ownFingerprint`, this
 *   party's own, whatever the seat, pin nothing; the configuration is still
 *   held to {@link assertPartnerFingerprintRecordable}.
 * - A configuration pinning another fingerprint is refused, naming both.
 * - A configuration already pinning it records nothing.
 * - A configuration that cannot be written is refused under
 *   `signing.mode: certificate`, by {@link assertPartnerFingerprintRecordable}
 *   stating the fingerprint, and records nothing under any other mode, whose
 *   run verifies no certificate, passing `report` a notice stating the
 *   command that records it.
 *
 * The fingerprint is written by `persistAcceptedPartnerFingerprint`, the
 * write `alcove accept` makes, so its key path is checked here for a YAML
 * anchor that write would refuse.
 *
 * @throws {UsageError} for a different pin on file, an anchored key path, or
 *   a certificate-mode configuration that cannot record the invitation's pin.
 * @throws {OperatorConfigError} where it pins nothing, for a certificate-mode
 *   configuration that cannot record the pin its first contact adopts.
 */
export function invitationPartnerPin(params: {
  token: InvitationToken;
  seat: InvitationSeat;
  ownFingerprint: string | undefined;
  signing: SigningConfig | undefined;
  configPath: string;
  report: (notice: string) => void;
}): string | undefined {
  const { token, seat, ownFingerprint, signing, configPath, report } = params;
  const stated = token.inviterSigningFingerprint;
  if (stated === undefined) return undefined;
  if (seat === "inviter" || stated === ownFingerprint) {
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
    )} pins your partner's signing fingerprint ${replacement.pinned}, and this invitation states ${replacement.invitation}, so the run stopped before connecting and wrote nothing. If your partner changed signing identity, check the new fingerprint with them, then take this invitation with 'alcove accept', which replaces the pin, or trust the new fingerprint with 'alcove config set --partner-fingerprint=${replacement.invitation}', giving it the same --config-file. If they did not, ask them for a new invitation made with the identity whose fingerprint is pinned.`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  if (signing?.partnerFingerprint === stated) return undefined;
  assertPartnerFingerprintRecordable(signing, configPath, stated);
  if (!configFileWritable(configPath)) {
    report(
      `your partner's signing fingerprint ${stated}, from the invitation, ` +
        "was not recorded because the configuration at " +
        `${redactAndRenderOperatorSuppliedText(operatorSuppliedText(configPath))} ` +
        `cannot be written. 'alcove config set --partner-fingerprint=${stated}' ` +
        "records it in a writable copy of that file, named with --config-file.",
    );
    return undefined;
  }
  assertRunConfigWritesUnanchored(configPath, [
    ["signing", "partner_fingerprint"],
  ]);
  return stated;
}

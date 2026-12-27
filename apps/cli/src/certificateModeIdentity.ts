import { OperatorConfigError, UsageError } from "@alcove/errors/errors";
import { certificateAuthorizesIdentity } from "@alcove/core/records/signingIdentity";
import { reasonTermsCannotStateIdentity } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type {
  CertificateBody,
  SigningIdentity,
} from "@alcove/core/records/signingIdentity";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import { loadSigningIdentity } from "@alcove/party-files/signingIdentityFile";
import {
  isDefaultLocation,
  makeSigningKeyCommand,
  missingDefaultIdentityError,
  signingKeyArgument,
} from "@alcove/party-files/signingIdentityLocation";
import type { SigningIdentityLocation } from "@alcove/party-files/signingIdentityLocation";
import {
  configFileArgument,
  shownCommandArgument,
} from "@alcove/party-files/commandLine";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";

import { assertIdentityMatchesAgreedTerms } from "@alcove/party-files/signingIdentityDivergence";

/** What {@link loadCertificateModeIdentity} states ahead of the identity path. */
const MISSING_SIGNING_IDENTITY_PREAMBLE =
  "signing is configured (mode: certificate) but no signing key was " +
  "found at ";

/** What {@link loadCertificateModeIdentity} states behind the setting. */
const MISSING_SIGNING_IDENTITY_REMEDY =
  " names; point signing.identity_file at " +
  "the file you already hold, or create one there with the command below. " +
  "If you lost the file a partner pinned, " +
  "they must trust your new fingerprint on their side, from their refusal " +
  "of it";

/**
 * `, the path signing.identity_file`, with the path as the configuration
 * file writes it, `asWritten`, where it differs from `identityPath`.
 */
function identitySettingNaming(
  identityPath: string,
  asWritten: string | undefined,
): MessageWithOperatorText {
  return asWritten === undefined || asWritten === identityPath
    ? messageWithOperatorText`, the path signing.identity_file`
    : messageWithOperatorText`, the path signing.identity_file '${operatorSuppliedText(
        asWritten,
      )}'`;
}

/** The check that a certificate is bound to the name a run states. */
export type NameCheck = (
  certificate: CertificateBody,
  termsIdentity: string | undefined,
) => void;

/**
 * The check of a certificate against `supplied`, the name `--identity` gives in
 * place of `configured`, the `linkage_terms.identity` of the configuration at
 * `configPath`; undefined where no flag gives one, for the shared check. Its
 * refusal names the flag, and each step passes with the flag given or left out.
 * A new key replaces the one there, unless `newPathIn` is given: the flag or
 * setting to name another path in, for a key other exchanges may sign with.
 *
 * @throws {OperatorConfigError} from the check, for a certificate bound to
 *   another name.
 */
export function suppliedNameCheck(
  supplied: string | undefined,
  configured: string | undefined,
  configPath: string,
  newPathIn?: "--identity-file" | "signing.identity_file",
): NameCheck | undefined {
  if (supplied === undefined) return undefined;
  return (certificate) => {
    if (certificateAuthorizesIdentity(certificate, supplied)) return;
    const boundName = certificate.identity;
    const unstatable = reasonTermsCannotStateIdentity(boundName);
    const fault =
      unstatable === undefined
        ? "other than the one --identity gives"
        : `linkage terms cannot hold (${unstatable})`;
    const names =
      unstatable === undefined
        ? `The signing key is bound to "${boundName}"; --identity is "${supplied}".`
        : `--identity is "${supplied}".`;
    const withoutFlag =
      unstatable === undefined &&
      configured !== undefined &&
      certificateAuthorizesIdentity(certificate, configured);
    const newKey =
      "for the name --identity gives " +
      (newPathIn === undefined
        ? "with the command below"
        : "at another path with the command below, with PATH replaced by " +
          `that path, and name that path in ${newPathIn}`) +
      "; a new key changes your fingerprint, so your partner must pin the " +
      "new one.";
    const step = withoutFlag
      ? "Run this command again without --identity: the key is for the name " +
        "in linkage_terms.identity."
      : unstatable === undefined
        ? "Run this command again with --identity giving the name the key is " +
          `bound to, or create a key ${newKey} Where linkage_terms.identity ` +
          "is another name, give each 'alcove exchange' the same --identity."
        : `Create a key ${newKey}`;
    const refusal = new OperatorConfigError(
      "this exchange signs receipts (signing.mode: certificate), but the " +
        `signing key is bound to a name ${fault}, so your partner would ` +
        `refuse it. ${step} ${names}`,
    );
    throw withoutFlag
      ? refusal
      : withCommandsToCopy(refusal, [
          "alcove signing fingerprint" +
            (newPathIn === undefined
              ? `${configFileArgument(configPath)} --force`
              : " --identity-file PATH") +
            ` --identity ${shownCommandArgument(supplied)}`,
        ]);
  };
}

/**
 * The signing identity a `certificate`-mode configuration signs with, at
 * `location`, refused on the same terms for `alcove exchange`, which signs
 * with it, and `alcove invite`, which states its fingerprint in the
 * invitation: an identity the run would refuse is never handed to a partner
 * to pin. `termsIdentity` is the configuration's `linkage_terms.identity`, or
 * the `--identity` in its place, with {@link suppliedNameCheck} as
 * `assertMatchesTerms`; `asWritten` is the path as its `signing.identity_file`
 * writes it, and `configPath` the configuration the run was given.
 * `suppliedIdentity` is the run's `--identity`, if any, which a key made for
 * the run is bound to.
 *
 * @throws {UsageError} when no file is at the location, or it is malformed
 *   or unreadable ({@link loadSigningIdentity}).
 * @throws {OperatorConfigError} when its certificate is bound to a name other
 *   than `termsIdentity` ({@link assertIdentityMatchesAgreedTerms}).
 */
export async function loadCertificateModeIdentity(
  location: SigningIdentityLocation,
  termsIdentity: string | undefined,
  configPath: string,
  asWritten?: string,
  assertMatchesTerms: NameCheck = (certificate, identity) =>
    assertIdentityMatchesAgreedTerms(
      certificate,
      identity,
      signingKeyArgument(location.path, configPath),
    ),
  suppliedIdentity?: string,
): Promise<SigningIdentity> {
  const identityPath = location.path;
  const identity = await loadExistingCertificateModeIdentity(
    identityPath,
    termsIdentity,
    asWritten,
    assertMatchesTerms,
  );
  if (identity !== undefined) return identity;
  if (isDefaultLocation(location))
    throw missingDefaultIdentityError(location, configPath, suppliedIdentity);
  // The absolute path is named once, and the path as written only where it
  // differs: the field is bounded only by a min(1), and each copy spends the
  // display budget.
  const message = messageWithOperatorText`${MISSING_SIGNING_IDENTITY_PREAMBLE}${operatorSuppliedText(
    identityPath,
  )}${identitySettingNaming(identityPath, asWritten)}${MISSING_SIGNING_IDENTITY_REMEDY}`;
  throw withCommandsToCopy(
    keepOperatorSuppliedText(new UsageError(message.text), message),
    [makeSigningKeyCommand(configPath, suppliedIdentity)],
  );
}

/**
 * {@link loadCertificateModeIdentity} for a caller that does not need the file
 * yet: `undefined` when no file is at `identityPath`, and the same refusals
 * for a file that is malformed, unreadable, or bound to another name.
 * `assertMatchesTerms` is the check of the bound name.
 */
export async function loadExistingCertificateModeIdentity(
  identityPath: string,
  termsIdentity: string | undefined,
  asWritten: string | undefined,
  assertMatchesTerms: NameCheck,
): Promise<SigningIdentity | undefined> {
  const identity = await loadSigningIdentity(identityPath, asWritten);
  if (identity === undefined) return undefined;
  assertMatchesTerms(identity.certificate, termsIdentity);
  return identity;
}

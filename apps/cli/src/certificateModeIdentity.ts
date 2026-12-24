import { UsageError } from "@alcove/errors/errors";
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
  missingDefaultIdentityError,
} from "@alcove/party-files/signingIdentityLocation";
import type { SigningIdentityLocation } from "@alcove/party-files/signingIdentityLocation";
import { configFileArgument } from "@alcove/party-files/commandLine";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";

import { assertIdentityMatchesAgreedTerms } from "@alcove/party-files/signingIdentityDivergence";

/** What {@link loadCertificateModeIdentity} states ahead of the identity path. */
const MISSING_SIGNING_IDENTITY_PREAMBLE =
  "signing is configured (mode: certificate) but no signing identity was " +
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

/**
 * The signing identity a `certificate`-mode configuration signs with, at
 * `location`, refused on the same terms for `alcove exchange`, which signs
 * with it, and `alcove invite`, which states its fingerprint in the
 * invitation: an identity the run would refuse is never handed to a partner
 * to pin. `termsIdentity` is the configuration's `linkage_terms.identity`,
 * `asWritten` the path as its `signing.identity_file` writes it, and
 * `configPath` the configuration the run was given.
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
): Promise<SigningIdentity> {
  const identityPath = location.path;
  const identity = await loadExistingCertificateModeIdentity(
    identityPath,
    termsIdentity,
    asWritten,
  );
  if (identity !== undefined) return identity;
  if (isDefaultLocation(location))
    throw missingDefaultIdentityError(location, configPath);
  // The absolute path is named once, and the path as written only where it
  // differs: the field is bounded only by a min(1), and each copy spends the
  // display budget.
  const message = messageWithOperatorText`${MISSING_SIGNING_IDENTITY_PREAMBLE}${operatorSuppliedText(
    identityPath,
  )}${identitySettingNaming(identityPath, asWritten)}${MISSING_SIGNING_IDENTITY_REMEDY}`;
  throw withCommandsToCopy(
    keepOperatorSuppliedText(new UsageError(message.text), message),
    [`alcove identity fingerprint${configFileArgument(configPath)}`],
  );
}

/**
 * {@link loadCertificateModeIdentity} for a caller that does not need the file
 * yet: `undefined` when no file is at `identityPath`, and the same refusals
 * for a file that is malformed, unreadable, or bound to another name.
 * `assertMatchesTerms` is the check of the bound name, which a caller whose
 * remedy differs from the shared refusal's passes its own.
 */
export async function loadExistingCertificateModeIdentity(
  identityPath: string,
  termsIdentity: string | undefined,
  asWritten?: string,
  assertMatchesTerms: (
    certificate: CertificateBody,
    termsIdentity: string | undefined,
  ) => void = assertIdentityMatchesAgreedTerms,
): Promise<SigningIdentity | undefined> {
  const identity = await loadSigningIdentity(identityPath, asWritten);
  if (identity === undefined) return undefined;
  assertMatchesTerms(identity.certificate, termsIdentity);
  return identity;
}

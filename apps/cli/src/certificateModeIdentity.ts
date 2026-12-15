import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
  UsageError,
} from "@alcove/core";
import type { CertificateBody, SigningIdentity } from "@alcove/core";

import { assertIdentityMatchesAgreedTerms } from "./signingIdentityDivergence";
import { loadSigningIdentity } from "./signingIdentityFile";

/** What {@link loadCertificateModeIdentity} states ahead of the identity path. */
const MISSING_SIGNING_IDENTITY_PREAMBLE =
  "signing is configured (mode: certificate) but no signing identity was " +
  "found at ";

/** What {@link loadCertificateModeIdentity} states behind the identity path. */
const MISSING_SIGNING_IDENTITY_REMEDY =
  ", the path signing.identity_file names; point signing.identity_file at " +
  "the file you already hold, or create one there with 'alcove fingerprint " +
  "--identity-file <that path>'. If you lost the file a partner pinned, " +
  "they must trust your new fingerprint on their side, from their refusal " +
  "of it";

/**
 * The signing identity a `certificate`-mode configuration names at
 * `identityPath`, refused on the same terms for `alcove exchange`, which signs
 * with it, and `alcove invite`, which states its fingerprint in the
 * invitation: an identity the run would refuse is never handed to a partner
 * to pin. `termsIdentity` is the configuration's `linkage_terms.identity`.
 *
 * @throws {UsageError} when no file is at `identityPath`, or it is malformed
 *   or unreadable ({@link loadSigningIdentity}).
 * @throws {OperatorConfigError} when its certificate is bound to a name other
 *   than `termsIdentity` ({@link assertIdentityMatchesAgreedTerms}).
 */
export async function loadCertificateModeIdentity(
  identityPath: string,
  termsIdentity: string | undefined,
): Promise<SigningIdentity> {
  const identity = await loadExistingCertificateModeIdentity(
    identityPath,
    termsIdentity,
  );
  // The path is named once: the field is bounded only by a min(1), and a
  // second copy would spend the display budget on prose already read.
  if (identity === undefined) {
    const message = messageWithOperatorText`${MISSING_SIGNING_IDENTITY_PREAMBLE}${operatorSuppliedText(
      identityPath,
    )}${MISSING_SIGNING_IDENTITY_REMEDY}`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  return identity;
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
  assertMatchesTerms: (
    certificate: CertificateBody,
    termsIdentity: string | undefined,
  ) => void = assertIdentityMatchesAgreedTerms,
): Promise<SigningIdentity | undefined> {
  const identity = await loadSigningIdentity(identityPath);
  if (identity === undefined) return undefined;
  assertMatchesTerms(identity.certificate, termsIdentity);
  return identity;
}

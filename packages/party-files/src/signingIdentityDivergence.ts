import { reasonTermsCannotStateIdentity } from "@alcove/linkage-terms/linkageTermsSchema";
import { OperatorConfigError } from "@alcove/errors/errors";
import { certificateAuthorizesIdentity } from "@alcove/core/records/signingIdentity";
import type { CertificateBody } from "@alcove/core/records/signingIdentity";

import { CONFIG_SET_WORDS, type EditWords } from "./editWords.ts";

// Compares the identity a signing certificate is bound to against
// `linkage_terms.identity`, with the partner's own predicate: `alcove exchange`
// refuses a divergence, `alcove identity fingerprint` warns
// (docs/CLI.md#signing-identity-and-the-agreed-terms,
// docs/CLI.md#the-identity-bound-into-the-certificate).

const DIVERGENCE_CONSEQUENCE =
  "Your partner verifies a receipt against the identity in the agreed terms, " +
  "so they will reject a receipt signed with this key, and an " +
  "exchange configured this way is refused before it runs.";

/**
 * Whether `certificate` is bound to an identity other than `termsIdentity`;
 * false when `termsIdentity` is absent or empty.
 */
function divergesFromAgreedTerms(
  certificate: CertificateBody,
  termsIdentity: string | undefined,
): termsIdentity is string {
  if (termsIdentity === undefined || termsIdentity.length === 0) return false;
  return !certificateAuthorizesIdentity(certificate, termsIdentity);
}

/**
 * `alcove identity fingerprint`'s disposition, and an edit's of the
 * configuration: warn when {@link divergesFromAgreedTerms}, naming both values
 * and the remedy. A label the terms cannot state is not named. Both values are
 * shown as `words` shows a name, since neither becomes an `Error`.
 */
export function warnOnIdentityDivergence(
  certificate: CertificateBody,
  termsIdentity: string | undefined,
  log: { warn: (message: string) => void },
  {
    signingIdentity,
    shownName,
    reconcileIdentity,
    rekeyIdentity,
  }: Pick<
    EditWords,
    "signingIdentity" | "shownName" | "reconcileIdentity" | "rekeyIdentity"
  > = CONFIG_SET_WORDS,
): void {
  if (!divergesFromAgreedTerms(certificate, termsIdentity)) return;
  const termsLabel = shownName(termsIdentity);
  const unstatable = reasonTermsCannotStateIdentity(certificate.identity);
  if (unstatable !== undefined) {
    log.warn(
      `the ${signingIdentity.full} is bound to a label the linkage terms cannot ` +
        `state - ${unstatable} - so it differs from ` +
        `linkage_terms.identity "${termsLabel}" in the config, and no edit ` +
        "of that field can bring the two into agreement. " +
        `${DIVERGENCE_CONSEQUENCE} ${rekeyIdentity}`,
    );
    return;
  }
  log.warn(
    `the ${signingIdentity.full} is bound to "${shownName(
      certificate.identity,
    )}", which differs from linkage_terms.identity "${termsLabel}" in the ` +
      `config. ${DIVERGENCE_CONSEQUENCE} ${reconcileIdentity}`,
  );
}

/**
 * `alcove exchange`'s disposition: refuse when {@link divergesFromAgreedTerms},
 * as soon as the certificate is loaded and before anything is sent. Both values
 * are the operator's own, composed raw and last so the fixed text survives the
 * renderer's per-link budget
 * (docs/spec/DISPLAY_REDACTION.md#message-display-budgets).
 *
 * @throws {OperatorConfigError} when the certificate is bound to a different
 *   identity than the run's agreed terms hold.
 */
export function assertIdentityMatchesAgreedTerms(
  certificate: CertificateBody,
  termsIdentity: string | undefined,
): void {
  if (!divergesFromAgreedTerms(certificate, termsIdentity)) return;
  const unstatable = reasonTermsCannotStateIdentity(certificate.identity);
  if (unstatable !== undefined)
    throw new OperatorConfigError(
      "this exchange signs receipts (signing.mode: certificate), but the " +
        "signing identity is bound to a name linkage terms cannot hold " +
        `(${unstatable}), so your partner would refuse it. ` +
        `${CONFIG_SET_WORDS.rekeyIdentity} ` +
        `linkage_terms.identity is "${termsIdentity}".`,
    );
  throw new OperatorConfigError(
    "this exchange signs receipts (signing.mode: certificate), but the " +
      "signing identity is bound to a name other than linkage_terms.identity, " +
      "so your partner would refuse it before any data is sent. " +
      `${CONFIG_SET_WORDS.reconcileIdentity} ` +
      `The signing identity is bound to "${certificate.identity}"; ` +
      `linkage_terms.identity is "${termsIdentity}".`,
  );
}

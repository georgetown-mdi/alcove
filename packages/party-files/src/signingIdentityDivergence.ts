import { reasonTermsCannotStateIdentity } from "@alcove/linkage-terms/linkageTermsSchema";
import { withCommandsToCopy } from "@alcove/errors/commandsToCopy";
import { OperatorConfigError } from "@alcove/errors/errors";
import { certificateAuthorizesIdentity } from "@alcove/core/records/signingIdentity";
import type { CertificateBody } from "@alcove/core/records/signingIdentity";

import { configFileArgument, shownWholePath } from "./commandLine.ts";
import { CONFIG_SET_WORDS, type EditWords } from "./editWords.ts";

// Compares the identity a signing certificate is bound to against
// `linkage_terms.identity`, with the partner's own predicate: `alcove exchange`
// refuses a divergence, `alcove signing fingerprint` warns
// (docs/CLI.md#signing-key-and-the-agreed-terms,
// docs/CLI.md#the-identity-bound-into-the-certificate).

const DIVERGENCE_CONSEQUENCE =
  "Your partner verifies a receipt against the identity in the agreed terms, " +
  "so they will reject a receipt signed with this key, and an " +
  "exchange configured this way is refused before it runs.";

/**
 * Whether `certificate` is bound to an identity other than `termsIdentity`;
 * false when `termsIdentity` is absent or empty.
 */
export function divergesFromAgreedTerms(
  certificate: CertificateBody,
  termsIdentity: string | undefined,
): termsIdentity is string {
  if (termsIdentity === undefined || termsIdentity.length === 0) return false;
  return !certificateAuthorizesIdentity(certificate, termsIdentity);
}

/**
 * `alcove signing fingerprint`'s disposition, and an edit's of the
 * configuration: warn when {@link divergesFromAgreedTerms}, naming both values
 * and the remedy, with the command of `words` on a line of its own for the key
 * the flag `keyArgument` selects. A label the terms cannot state is not named.
 * Both values are shown as `words` shows a name, since neither becomes an
 * `Error`.
 */
export function warnOnIdentityDivergence(
  certificate: CertificateBody,
  termsIdentity: string | undefined,
  log: { warn: (message: string) => void },
  keyArgument: string,
  {
    shownName,
    reconcileIdentity,
    rekeyIdentity,
    replaceIdentityCommand,
  }: Pick<
    EditWords,
    | "shownName"
    | "reconcileIdentity"
    | "rekeyIdentity"
    | "replaceIdentityCommand"
  > = CONFIG_SET_WORDS,
): void {
  if (!divergesFromAgreedTerms(certificate, termsIdentity)) return;
  const command =
    replaceIdentityCommand === undefined
      ? ""
      : `\n  ${replaceIdentityCommand(keyArgument, termsIdentity)}`;
  const termsLabel = shownName(termsIdentity);
  const unstatable = reasonTermsCannotStateIdentity(certificate.identity);
  if (unstatable !== undefined) {
    log.warn(
      "the signing key is bound to a label the linkage terms cannot " +
        `state - ${unstatable} - so it differs from ` +
        `linkage_terms.identity "${termsLabel}" in the config, and no edit ` +
        "of that field can bring the two into agreement. " +
        `${DIVERGENCE_CONSEQUENCE} ${rekeyIdentity}${command}`,
    );
    return;
  }
  log.warn(
    `the signing key is bound to "${shownName(
      certificate.identity,
    )}", which differs from linkage_terms.identity "${termsLabel}" in the ` +
      `config. ${DIVERGENCE_CONSEQUENCE} ${reconcileIdentity}${command}`,
  );
}

/**
 * {@link warnOnIdentityDivergence} for a key just made for the name
 * `--identity` gave: it says when a run signs with the key, and prints no
 * command, since the one that makes a key for `termsIdentity` would replace the
 * key just made. `fileToName` is the key's file where a run of the
 * configuration loads another.
 */
export function warnOnNewKeyForAnotherName(
  certificate: CertificateBody,
  termsIdentity: string | undefined,
  log: { warn: (message: string) => void },
  fileToName?: string,
): void {
  if (!divergesFromAgreedTerms(certificate, termsIdentity)) return;
  const keyName = CONFIG_SET_WORDS.shownName(certificate.identity);
  log.warn(
    `the new signing key is for "${keyName}", but linkage_terms.identity in ` +
      `the config is "${CONFIG_SET_WORDS.shownName(termsIdentity)}". ` +
      (fileToName === undefined
        ? ""
        : `Set signing.identity_file to ${shownWholePath(fileToName)}, so ` +
          "that a run uses this key. ") +
      "Give each 'alcove exchange' --identity with the key's name, or set " +
      "linkage_terms.identity to it. " +
      (fileToName === undefined
        ? "A run that does neither is refused."
        : "A run that uses this key and does neither is refused."),
  );
}

/**
 * `alcove exchange`'s disposition: refuse when {@link divergesFromAgreedTerms},
 * as soon as the certificate is loaded and before anything is sent. Both values
 * are the operator's own, composed raw and last so the fixed text survives the
 * renderer's per-link budget
 * (docs/spec/DISPLAY_REDACTION.md#message-display-budgets). The command that
 * replaces the key of the configuration `configPath` is on a line of its own.
 *
 * @throws {OperatorConfigError} when the certificate is bound to a different
 *   identity than the run's agreed terms hold.
 */
export function assertIdentityMatchesAgreedTerms(
  certificate: CertificateBody,
  termsIdentity: string | undefined,
  configPath: string,
): void {
  if (!divergesFromAgreedTerms(certificate, termsIdentity)) return;
  const unstatable = reasonTermsCannotStateIdentity(certificate.identity);
  const refusal =
    unstatable !== undefined
      ? new OperatorConfigError(
          "this exchange signs receipts (signing.mode: certificate), but the " +
            "signing key is bound to a name linkage terms cannot hold " +
            `(${unstatable}), so your partner would refuse it. ` +
            `${CONFIG_SET_WORDS.rekeyIdentity} ` +
            `linkage_terms.identity is "${termsIdentity}".`,
        )
      : new OperatorConfigError(
          "this exchange signs receipts (signing.mode: certificate), but the " +
            "signing key is bound to a name other than " +
            "linkage_terms.identity, so your partner would refuse it. " +
            `${CONFIG_SET_WORDS.reconcileIdentity} ` +
            `The signing key is bound to "${certificate.identity}"; ` +
            `linkage_terms.identity is "${termsIdentity}".`,
        );
  throw withCommandsToCopy(refusal, [
    CONFIG_SET_WORDS.replaceIdentityCommand(
      configFileArgument(configPath),
      termsIdentity,
    ),
  ]);
}

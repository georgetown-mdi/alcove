import {
  describeUndeclaredColumns,
  identifierTypedColumnNames,
  termsStatingDeclaredPayloadSend,
} from "@alcove/linkage-terms/metadata";
import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { PinnedCertificateSelfSignature } from "@alcove/exchange/signingChecks";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

import { SLOWER_MATCHING_DOC_URL } from "../docLinks";
import {
  sendColumnsEditOnOneLine,
  type ConfigurationFile,
} from "../unsentColumns";

/**
 * The notice a run writing without renaming logs before it connects, naming
 * the assumption the operator vouches for:
 * docs/EXCHANGE_REFERENCE.md, write_without_renaming.
 */
export const WRITE_WITHOUT_RENAMING_NOTICE =
  "Writing without renaming is only safe if the shared folder never passes " +
  "a file to your partner while it is still being written. Alcove cannot " +
  "check this.";

/**
 * The notice of a run whose native PSI addon is there for this platform and
 * did not load, with the loader's `error` as the reason. The loader's text can
 * span lines (Windows adds the file's path on its own), so it is put on one.
 * Composed raw: escaped once at each sink.
 */
export function slowerMatchingNotice(error: unknown): string {
  const reason = (error instanceof Error ? error.message : String(error))
    .replace(/\s*[\r\n]+\s*/g, " ")
    .trim();
  return (
    "Matching will be slower in this run, because Alcove's faster matching " +
    "engine did not load. The slower engine gives the same result. See " +
    `${SLOWER_MATCHING_DOC_URL} for what to do. Reason: ${reason}`
  );
}

/**
 * Warning for a run with a signing identity and `--no-record`: its receipt can
 * never verify above `INCOMPLETE`, which is correctable only before the run.
 * A warning, not a refusal, since a receipt kept for its signatures alone is a
 * legitimate use: docs/CLI.md#signing-without-an-exchange-record.
 */
export const SIGNING_WITHOUT_RECORD_WARNING =
  "Record writing is off (--no-record), so this run's signed receipt can " +
  "never verify above INCOMPLETE, and the record cannot be made afterward. " +
  "Drop --no-record to keep the record, or remove the signing block.";

/**
 * The remedy {@link undeclaredColumnsNotice} ends with on a run that read a
 * configuration: the metadata block of that file.
 */
const UNDECLARED_COLUMNS_CONFIG_REMEDY =
  "To send one, declare it in the configuration's metadata block with " +
  "is_payload: true; to leave one out without this notice, declare it " +
  "with role: ignored.";

/**
 * {@link UNDECLARED_COLUMNS_CONFIG_REMEDY} for a run whose metadata has no
 * `role: identifier` column, which also names how to declare one.
 */
const UNDECLARED_COLUMNS_NO_IDENTIFIER_REMEDY =
  "To send one, declare it in the configuration's metadata block with " +
  "is_payload: true; to use one as your record identifier, declare it with " +
  "role: identifier and is_payload: false, which keeps it from your partner; " +
  "to leave one out without this notice, declare it with role: ignored.";

/** What {@link undeclaredColumnsNotice} reads of a prepared run. */
export type UndeclaredColumnsRun = Pick<
  PreparedExchange,
  "undeclaredColumns" | "metadata" | "metadataInferred"
>;

/**
 * {@link UNDECLARED_COLUMNS_CONFIG_REMEDY}, or with no identifier
 * {@link UNDECLARED_COLUMNS_NO_IDENTIFIER_REMEDY}, for a configuration with no
 * `metadata` block to declare a column in: {@link sendColumnsEditOnOneLine}'s
 * step, which writes one first.
 */
function newBlockRemedy(
  [name = ""]: ReadonlyArray<string>,
  metadata: PreparedExchange["metadata"],
  configuration: ConfigurationFile,
  hasIdentifier: boolean,
): string {
  const edit = sendColumnsEditOnOneLine([name], metadata, {
    ...configuration,
    metadataBlock: undefined,
  });
  return (
    `To send one, ${edit}; ` +
    (hasIdentifier
      ? ""
      : "to use one as your record identifier, declare it there with role: " +
        "identifier and is_payload: false, which keeps it from your partner; ") +
    "to leave one out without this notice, declare it there with role: ignored."
  );
}

const OTHER_IDENTIFIERS_LISTED_MAX = 3;

/**
 * The sentence added to {@link UNDECLARED_COLUMNS_CONFIG_REMEDY} when the
 * metadata has an identifier and `others` (identifier-typed undeclared
 * columns) are left out: it names the record identifier and how to use an
 * undeclared one instead.
 */
function otherIdentifiersRemedy(
  identifier: string,
  others: ReadonlyArray<string>,
): string {
  const shown = others
    .slice(0, OTHER_IDENTIFIERS_LISTED_MAX)
    .map(redactPrivateKeyMaterial);
  const hidden = others.length - shown.length;
  const list = shown.join(", ") + (hidden > 0 ? `, and ${hidden} more` : "");
  const redacted = redactPrivateKeyMaterial(identifier);
  return (
    `${redacted} is your record identifier. To use ` +
    `${others.length > 1 ? `one of ${list}` : list} as the record ` +
    `identifier instead, declare it with role: identifier and set ` +
    `${redacted} to role: ignored.`
  );
}

/**
 * The remedy {@link undeclaredColumnsNotice} ends with: the no-identifier
 * remedy when the metadata has no `role: identifier` column, else the
 * configuration remedy, followed by how to use an identifier-typed undeclared
 * column as the record identifier when the run leaves one out. A run that
 * inferred its metadata read a `configuration` with no block, and takes
 * {@link newBlockRemedy} in place of either.
 */
function undeclaredColumnsRemedy(
  { undeclaredColumns = [], metadata, metadataInferred }: UndeclaredColumnsRun,
  configuration: ConfigurationFile | undefined,
): string {
  const identifier = metadata.find((column) => column.role === "identifier");
  const remedy =
    metadataInferred === true && configuration !== undefined
      ? newBlockRemedy(
          undeclaredColumns,
          metadata,
          configuration,
          identifier !== undefined,
        )
      : identifier === undefined
        ? UNDECLARED_COLUMNS_NO_IDENTIFIER_REMEDY
        : UNDECLARED_COLUMNS_CONFIG_REMEDY;
  const others = identifierTypedColumnNames(undeclaredColumns);
  return identifier === undefined || others.length === 0
    ? remedy
    : `${remedy} ${otherIdentifiersRemedy(identifier.name, others)}`;
}

/**
 * The notice naming the input columns this run does not send because its
 * metadata does not declare them, ending with {@link undeclaredColumnsRemedy},
 * or `undefined` when there are none. `configuration` is the one the run read.
 * Composed raw: the names are the input file's header, escaped once at each
 * sink.
 */
export function undeclaredColumnsNotice(
  prepared: UndeclaredColumnsRun,
  configuration?: ConfigurationFile,
): string | undefined {
  return describeUndeclaredColumns(
    prepared.undeclaredColumns ?? [],
    undeclaredColumnsRemedy(prepared, configuration),
  );
}

const LISTED_COLUMNS = 10;

/** `names` for a notice to list: the first {@link LISTED_COLUMNS}, then how
 * many more there are. Composed raw. */
export function listedColumnNames(names: readonly string[]): string {
  const remaining = names.length - LISTED_COLUMNS;
  return (
    names.slice(0, LISTED_COLUMNS).map(redactPrivateKeyMaterial).join(", ") +
    (remaining > 0 ? `, and ${remaining} more` : "")
  );
}

/**
 * The notice naming the columns the metadata sends that the authored
 * `payload.send` does not list, or `undefined` when it lists every one or
 * lists none. The remedy precedes the names, so truncation cuts names first.
 * Composed raw; each sink escapes it.
 */
export function payloadSendBeyondConfigurationNotice(
  prepared: Pick<PreparedExchange, "linkageTerms" | "metadata">,
): string | undefined {
  const authored = prepared.linkageTerms.payload?.send;
  if (authored === undefined) return undefined;
  const listed = new Set(authored.map(({ name }) => name));
  const beyond = (
    termsStatingDeclaredPayloadSend(prepared.linkageTerms, prepared.metadata)
      .payload?.send ?? []
  )
    .map(({ name }) => name)
    .filter((name) => !listed.has(name));
  if (beyond.length === 0) return undefined;
  const plural = beyond.length > 1;
  return (
    `This run tells your partner it sends ${beyond.length} ` +
    `column${plural ? "s" : ""} that payload.send in the configuration does ` +
    `not list, because the metadata sends ${plural ? "them" : "it"}. To ` +
    `record ${plural ? "them" : "it"}, add ${plural ? "them" : "it"} to ` +
    `payload.send and send the change with alcove terms update. ` +
    `${plural ? "Columns" : "Column"}: ${listedColumnNames(beyond)}.`
  );
}

/**
 * The event-stream warning for a run that failed after disclosing and could
 * not build its exchange record. Not a persistence loss: the run keeps its own
 * failure exit code.
 */
export const TERMINATED_RECORD_UNBUILT_WARNING =
  "no exchange record could be built for this exchange, so none was written; " +
  "the exchange had already disclosed when it failed, so that disclosure has " +
  "no local record";

/**
 * What the "terms agreed" line adds on a recorded run whose partner supplied
 * no `linkage_terms.identity`, so the record will name no recipient:
 * docs/COMPLIANCE_PRIVACY_LAWS.md#hipaa-considerations.
 */
export const UNNAMED_PARTNER_ACCOUNTING_NOTE =
  "This exchange's record will hold no partner name, so an accounting of " +
  "disclosures drawn from it must take the recipient from your own records of " +
  "who this exchange was with.";

/**
 * What the pin notice appends where the pinned certificate had only its ECDSA
 * self-signature checked: docs/spec/SIGNED_RECEIPT.md, "Limits". It names only
 * the check that sends no data. The notice comes before the run knows whether
 * it writes a receipt, so it covers a run that writes none.
 */
const ML_DSA_87_NOT_CHECKED_QUALIFIER =
  " This run checked the pinned certificate's ECDSA signature only, since it " +
  "cannot verify ML-DSA-87. To check its ML-DSA-87 signature, run " +
  "'alcove record verify' on this run's receipt " +
  "from the standard Alcove image, not the -fips one. If this run " +
  "writes no receipt, check the first receipt from this partner that " +
  "way before you rely on them.";

/**
 * The notice for a run that pins the partner's certificate on first contact:
 * docs/CLI.md#pinning-the-partners-certificate. The fingerprint is a digest
 * this party derived, so it contains no partner-authored text.
 */
export function partnerCertificatePinnedNotice(
  fingerprint: string,
  configPath: string,
  selfSignature: PinnedCertificateSelfSignature = "verified",
): MessageWithOperatorText {
  return messageWithOperatorText`Pinned the partner's signing certificate on this first contact: fingerprint ${fingerprint}, recorded as signing.partner_fingerprint in ${operatorSuppliedText(
    configPath,
  )}. Every later exchange refuses a certificate that does not match it.${
    selfSignature === "ml-dsa-87-not-checked"
      ? ML_DSA_87_NOT_CHECKED_QUALIFIER
      : ""
  }`;
}

/**
 * The warning for a signing run whose partner signs with ML-DSA-87 where this
 * process cannot verify it: docs/spec/SIGNED_RECEIPT.md, "The live step".
 * Fixed text.
 */
export const PARTNER_ML_DSA_87_NOT_CHECKED_WARNING =
  "Your partner signs with ML-DSA-87 as well as ECDSA, and this run cannot " +
  "verify ML-DSA-87 signatures, so only your partner's ECDSA signatures were " +
  "checked. The signed receipt was written as your partner sent it. To check " +
  "its ML-DSA-87 signatures, verify it where ML-DSA-87 is verified: with " +
  "'alcove record verify' from the standard Alcove image, not the -fips " +
  "one, or in the web app in Chromium.";

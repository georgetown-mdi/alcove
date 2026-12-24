import { WRITE_WITHOUT_RENAMING_KEY } from "@alcove/connection-settings/connection";
import {
  describeUndeclaredColumns,
  identifierTypedColumnNames,
  termsStatingDeclaredPayloadSend,
} from "@alcove/linkage-terms/metadata";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { InactivityLimitSource } from "@alcove/core/connection/messageConnection";
import type { PreparedExchange } from "@alcove/core/exchange";
import type { PinnedCertificateSelfSignature } from "@alcove/core/exchange/signingChecks";

import { lengthenInactivityWait } from "../connection/timeoutGuidance";

/**
 * The info line a signing run logs where its identity has no ML-DSA-87 key
 * and this runtime can sign with ML-DSA-87: docs/CLI.md, "Upgrading to
 * ML-DSA-87". Not a warning: the run signs correctly with ECDSA alone.
 */
export const SIGNING_IDENTITY_WITHOUT_ML_DSA_87_NOTICE =
  "Your signing identity has no ML-DSA-87 key, so this run signs its " +
  "receipt with ECDSA only. To add one, run 'alcove identity fingerprint " +
  "--upgrade' on the same identity file.";

/**
 * Guidance appended to the file-sync peer-silence timeout when no abort marker
 * names the failure; it hedges, since this side cannot know the cause:
 * docs/spec/FILE_SYNC.md#sender-side-peer-silence-attribution. `limit` is
 * where the error says its limit came from, `fileSyncAtDefault` that the run
 * sets no limit of its own, and `setInConfiguration` that its configuration
 * sets it.
 */
export const peerSilenceGuidance = (
  limit: InactivityLimitSource,
  fileSyncAtDefault = false,
  setInConfiguration = false,
): string =>
  "The peer completed the rendezvous but has sent nothing since. The likely " +
  "cause is on the peer's side: its process may have exited, or its exchange " +
  "directory may have become unwritable (for example a read-only or full " +
  "filesystem, or revoked permissions). A peer that cannot write its " +
  "next message also cannot record why, so this side cannot name the cause. " +
  "Check the peer's own logs for the underlying error. If the peer is instead " +
  "still working on a large dataset, " +
  `${lengthenInactivityWait(limit, fileSyncAtDefault, setInConfiguration)}.`;

/**
 * Guidance replacing {@link peerSilenceGuidance} when the peer hello was
 * already in the folder at entry and no live peer has confirmed it since. Such
 * a hello may be left over from an interrupted run here, so the text hedges and
 * prescribes a re-run before removal. Kept short with the filename last: it
 * shares one cause-chain link, which the display truncates.
 */
export const entryHelloResidueGuidance = (helloName: string): string =>
  "No partner was confirmed; the hello found at start may be left over. " +
  "Re-run; remove only if it persists: " +
  helloName;

/**
 * The remedy a refused rename of this party's own temporary file ends on,
 * after core's "The server may not allow renames.": the flag and the
 * configuration key that turn on writing without renaming.
 */
export const RENAME_REFUSED_GUIDANCE =
  "If it does not, run again with --write-without-renaming (or set " +
  `${WRITE_WITHOUT_RENAMING_KEY}: true in the connection options).`;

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
 * The remedy {@link undeclaredColumnsNotice} ends with when the caller names
 * none: the no-identifier remedy when the metadata has no `role: identifier`
 * column, else the configuration remedy, followed by how to use an
 * identifier-typed undeclared column as the record identifier when the run
 * leaves one out.
 */
function defaultUndeclaredColumnsRemedy(
  prepared: Pick<PreparedExchange, "undeclaredColumns" | "metadata">,
): string {
  const identifier = prepared.metadata.find(
    (column) => column.role === "identifier",
  );
  if (identifier === undefined) return UNDECLARED_COLUMNS_NO_IDENTIFIER_REMEDY;
  const others = identifierTypedColumnNames(prepared.undeclaredColumns ?? []);
  return others.length === 0
    ? UNDECLARED_COLUMNS_CONFIG_REMEDY
    : `${UNDECLARED_COLUMNS_CONFIG_REMEDY} ${otherIdentifiersRemedy(identifier.name, others)}`;
}

/**
 * The notice naming the input columns this run does not send because its
 * metadata does not declare them, ending with `remedy` (by default
 * {@link UNDECLARED_COLUMNS_CONFIG_REMEDY}, or
 * {@link UNDECLARED_COLUMNS_NO_IDENTIFIER_REMEDY} when the metadata has no
 * identifier), or `undefined` when there are none. Composed raw: the names are
 * the input file's header, escaped once at each sink.
 */
export function undeclaredColumnsNotice(
  prepared: Pick<PreparedExchange, "undeclaredColumns" | "metadata">,
  remedy: string = defaultUndeclaredColumnsRemedy(prepared),
): string | undefined {
  return describeUndeclaredColumns(prepared.undeclaredColumns ?? [], remedy);
}

const PAYLOAD_SEND_NOTICE_LISTED_COLUMNS = 10;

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
  const remaining = beyond.length - PAYLOAD_SEND_NOTICE_LISTED_COLUMNS;
  const names =
    beyond
      .slice(0, PAYLOAD_SEND_NOTICE_LISTED_COLUMNS)
      .map(redactPrivateKeyMaterial)
      .join(", ") + (remaining > 0 ? `, and ${remaining} more` : "");
  return (
    `This run tells your partner it sends ${beyond.length} ` +
    `column${plural ? "s" : ""} that payload.send in the configuration does ` +
    `not list, because the metadata sends ${plural ? "them" : "it"}. To ` +
    `record ${plural ? "them" : "it"}, add ${plural ? "them" : "it"} to ` +
    `payload.send and send the change with alcove terms update. ` +
    `${plural ? "Columns" : "Column"}: ${names}.`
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
 * docs/COMPLIANCE.md#hipaa-considerations.
 */
export const UNNAMED_PARTNER_ACCOUNTING_NOTE =
  "This exchange's record will hold no partner name, so an accounting of " +
  "disclosures drawn from it must take the recipient from your own records of " +
  "who this exchange was with.";

/**
 * The notice for a run that pins the partner's certificate on first contact:
 * docs/CLI.md#pinning-the-partners-certificate. The fingerprint is a digest
 * this party derived, so it contains no partner-authored text.
 */
export function partnerCertificatePinnedNotice(
  fingerprint: string,
  configPath: string,
  selfSignature: PinnedCertificateSelfSignature = "verified",
): string {
  return (
    "Pinned the partner's signing certificate on this first contact: " +
    `fingerprint ${fingerprint}, recorded as signing.partner_fingerprint in ` +
    `${configPath}. ` +
    "Every later exchange refuses a certificate that does not match it." +
    mlDsa87NotCheckedQualifier("the pinned certificate", selfSignature)
  );
}

/**
 * The sentences a pin or move notice appends where the certificate the run now
 * trusts had only its ECDSA self-signature checked, and nothing otherwise:
 * docs/spec/SIGNED_RECEIPT.md, "Limits". They name only the check that sends
 * no data. The notice comes before the run knows whether it writes a receipt,
 * so they cover a run that writes none.
 */
function mlDsa87NotCheckedQualifier(
  certificate: string,
  selfSignature: PinnedCertificateSelfSignature,
): string {
  return selfSignature === "ml-dsa-87-not-checked"
    ? ` This run checked ${certificate}'s ECDSA signature only, since it ` +
        "cannot verify ML-DSA-87. To check its ML-DSA-87 signature, run " +
        "'alcove receipt verify' on this run's receipt " +
        "from the standard Alcove image, not the -fips one. If this run " +
        "writes no receipt, check the first receipt from this partner that " +
        "way before you rely on them."
    : "";
}

/** What both notices of a moved partner pin open with. */
const PARTNER_CERTIFICATE_MOVED_LEAD =
  "Your partner's signing certificate changed, and their pinned certificate " +
  "signed a statement naming the new one, so this run continues with it.";

/**
 * The notice for a run that recorded the pin a verified succession moved:
 * docs/CLI.md#when-your-partners-certificate-moves. Each fingerprint is a
 * digest this party derived or read from its own configuration, so the text
 * contains no partner-authored text.
 */
export function partnerCertificateMovedNotice(
  move: { predecessor: string; successor: string },
  configPath: string,
  dropped: string | undefined,
  successorSelfSignature: PinnedCertificateSelfSignature = "verified",
): string {
  return (
    `${PARTNER_CERTIFICATE_MOVED_LEAD} Recorded the new fingerprint ` +
    `${move.successor} as signing.partner_fingerprint in ${configPath}, and ` +
    `the replaced one, ${move.predecessor}, as signing.partner_predecessor` +
    (dropped === undefined
      ? ". "
      : `, in place of ${dropped}, the fingerprint it held before. `) +
    "Every later exchange refuses a certificate that does not match the new " +
    "fingerprint." +
    mlDsa87NotCheckedQualifier("the new certificate", successorSelfSignature)
  );
}

/**
 * The warning for a run that could not record the pin a verified succession
 * moved, and goes on with the new certificate: the signing settings no longer
 * name the replaced fingerprint under `certificate` mode (`pinChanged`), or
 * the file could not be written. States both fingerprints and the two
 * settings that record the move. For `pinChanged` it says only what the check
 * measured, and sends the operator to the change before the settings.
 */
export function partnerCertificateMoveUnrecordedNotice(
  move: { predecessor: string; successor: string },
  configPath: string,
  reason: "pinChanged" | "writeFailed",
  replacedOn: string,
  successorSelfSignature: PinnedCertificateSelfSignature = "verified",
): string {
  const settings =
    `signing.partner_fingerprint in that file to ${move.successor}, and ` +
    `signing.partner_predecessor to fingerprint: ${move.predecessor} and ` +
    `replaced_on: ${replacedOn}.`;
  const notice =
    reason === "pinChanged"
      ? `${PARTNER_CERTIFICATE_MOVED_LEAD} The change was not recorded, ` +
        `because the signing settings in ${configPath} no longer name the ` +
        `certificate your partner moved from. Replaced fingerprint: ` +
        `${move.predecessor}. New fingerprint: ${move.successor}. Check the ` +
        "change to those settings first. If it was not deliberate, set " +
        settings
      : `${PARTNER_CERTIFICATE_MOVED_LEAD} The change could not be recorded ` +
        `in ${configPath}, so its pin is unchanged. Pinned fingerprint: ` +
        `${move.predecessor}. New fingerprint: ${move.successor}. To record ` +
        `the change, set ${settings}`;
  return (
    notice +
    mlDsa87NotCheckedQualifier("the new certificate", successorSelfSignature)
  );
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
  "'alcove receipt verify' from the standard Alcove image, not the -fips " +
  "one, or in the web app in Chromium.";

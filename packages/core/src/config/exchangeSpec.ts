import { z } from "zod";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import {
  camelizeKey,
  type WidthBounds,
} from "@alcove/document-schema/camelizeKeys";
import {
  EACH_ELEMENT,
  FormatInfoBlockSchema,
  formatVersionBelowNeededIssues,
  formatVersionNeeded,
  newerFormatVersionMessage,
  withoutOldDefaults,
  type FormatVersionPolicy,
} from "@alcove/document-schema/formatVersion";
import { safeParseCamelized } from "@alcove/document-schema/safeParseCamelized";
import {
  droppedSettingIssues,
  lacksSpaceAfterColon,
} from "@alcove/document-schema/unreadKeys";
import {
  LinkageTermsSchema,
  MAX_PARAMS_ENTRIES,
  MAX_TEXT_LENGTH,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  csvDelimiterRefusal,
  isCsvDelimiterChoice,
  normalizeCsvDelimiter,
} from "@alcove/csv/csvDelimiter";
import {
  AuthenticationSchema,
  ConnectionConfigAwaitingAddressSchema,
  ConnectionConfigSchema,
  StoredRecordConnectionConfigSchema,
  isSftpRelayKey,
  isTurnServerOnlyKey,
} from "@alcove/connection-settings/connection";
import type { ConnectionConfigAwaitingAddress } from "@alcove/connection-settings/connection";
import { StandardizationSchema } from "@alcove/linkage-terms/standardizationSchema";
import {
  MetadataSchema,
  OwnColumnSelectionSchema,
} from "@alcove/linkage-terms/metadata";
import {
  MATCHING_KEY_CONFIG_REFUSALS,
  matchingKeyUnavailableReason,
} from "@alcove/linkage-terms/matchingKeyAvailability";
import { KeyStoreConfigSchema } from "./keyStore.ts";
import { SigningConfigSchema } from "./signing.ts";

// --- Exchange spec -----------------------------------------------------------

/**
 * A complete alcove exchange specification. Consumed by both the web
 * application and the CLI application: the web app provides an interactive
 * editor, the CLI accepts it as a configuration file.
 *
 * Any string value beginning with `@` is read from the file at that path
 * rather than used literally; apply `readAtSignFile` (or equivalent) to
 * credential fields before parsing.
 *
 * `strictObject`: `expectedPartnerDeduplicate` is an enforcement record whose
 * ABSENCE is a valid state, so a misspelled key that `strip` discards would
 * silently disable the control it names. The
 * nested blocks still strip, `authentication` and the connection union's
 * webrtc member excepted, which are strict for the same reason as the top
 * level -- see EXCHANGE_FILE.md ("Versioning and compatibility policy").
 *
 * The refinements below are the cross-field rules: `includeOwnColumns` names
 * columns of a result file a count-only exchange never writes, and
 * `includeMatchingKey` names a key round that only a party writing a
 * `cascade` result counts, so each is refused beside terms it cannot act on
 * where the config is read rather than at the run that would have nothing to
 * apply it to.
 */
export const ExchangeSpecSchema = exchangeSpecSchema(ConnectionConfigSchema);

/**
 * {@link ExchangeSpecSchema} for the exchange file a web record has already
 * stored, or that its backup holds ({@link parseStoredExchangeSpec}), and for
 * nothing else: its connection reads under
 * {@link StoredRecordConnectionConfigSchema}, which keeps a relay url list
 * holding a refused url as stored. Any other file a person or a partner gives
 * is read under {@link ExchangeSpecSchema}.
 */
export const StoredRecordExchangeSpecSchema = exchangeSpecSchema(
  StoredRecordConnectionConfigSchema,
);

/**
 * {@link ExchangeSpecSchema} for a file whose create-mode server may leave its
 * `host` out: its connection reads under
 * {@link ConnectionConfigAwaitingAddressSchema}, as `alcove invite` reads it.
 */
const AwaitingAddressExchangeSpecSchema = exchangeSpecSchema(
  ConnectionConfigAwaitingAddressSchema,
);

function exchangeSpecSchema<C extends ConnectionConfigAwaitingAddress>(
  connection: z.ZodType<C>,
) {
  return z
    .strictObject({
      // The file's format version, distinct from linkageTerms.version. Absent
      // is read as 1; the parse functions below refuse one this build does not
      // read and one below what the file's fields need.
      formatVersion: z.int().min(1).optional(),
      // Notes about the file that no reader acts on; held, never read.
      about: FormatInfoBlockSchema.optional(),
      connection,
      linkageTerms: LinkageTermsSchema,
      metadata: MetadataSchema.optional(),
      standardization: StandardizationSchema.optional(),
      // Optional top-level authentication block: the partner shared-secret
      // trust mechanism, channel-agnostic across sftp/filedrop/webrtc. A
      // sibling of `signing`, kept separate since the two have opposed
      // lifetimes and trust models (see SECURITY_DESIGN.md). Mixes
      // runtime-injected secret state (from .alcove.key, never written to
      // YAML) with operator-settable policy fields. See connection.ts and
      // EXCHANGE_REFERENCE.md.
      authentication: AuthenticationSchema.optional(),
      // Optional signing block (receipt signing mode, this party's signing identity
      // file path, and the pinned partner fingerprint). Absent in exchanges that
      // do not sign receipts; see signing.ts and EXCHANGE_REFERENCE.md.
      signing: SigningConfigSchema.optional(),
      // Optional local setting: where the CLI keeps the rotating shared secret
      // in place of the key file (keyStore.ts). Per-party and local, never sent.
      keyStore: KeyStoreConfigSchema.optional(),
      // Optional self-facing retention/disposition note for the self-attested
      // exchange record: free text describing where this party files its copy
      // and under what retention schedule. Per-party and local -- written into
      // THIS party's record only, never swapped, cross-validated, or folded
      // into the agreed-terms hash. Metadata only: must carry no protected,
      // linkage-field, or payload value. Length-capped to the record schema's
      // bound (MAX_TEXT_LENGTH) so an over-long note fails here rather than at
      // record build. See EXCHANGE_REFERENCE.md and EXCHANGE_RECORD.md.
      retentionDisposition: z
        .string()
        .min(1)
        .check(maxCodeUnits(MAX_TEXT_LENGTH))
        .optional(),
      // Optional local TERMS-side enforcement record: the `deduplicate` the accepted
      // INVITATION declared for the INVITING party's own side, which a later
      // `alcove exchange` holds the partner's presented value to
      // (assertPresentedDeduplicateMatchesInvitation), refusing a
      // contradiction before any key or payload moves. Per-party and local,
      // distinct from linkageTerms.deduplicate (THIS party's own side).
      // Written by every acceptance that persists a config. ABSENT means no
      // invitation binding -- an exchange authored from two parties' own
      // config files, where a differing pair is legitimate and runs
      // unaffected.
      expectedPartnerDeduplicate: z.boolean().optional(),
      // Optional local output-composition setting: which of THIS party's own
      // input columns its result file holds beside the partner's values
      // (@alcove/linkage-terms/metadata, ownResultColumnNames). Per-party and local like
      // retentionDisposition -- never exchanged, cross-validated, or folded
      // into the agreed-terms hash, and not a linkage term: it changes only
      // the file this party writes for itself, never what either party sends,
      // sees, or receives. Absent writes the result the partner's values
      // alone compose.
      includeOwnColumns: OwnColumnSelectionSchema.optional(),
      // Optional local output-composition setting: whether THIS party's result
      // file ends with a `matched_on_key` column naming the linkage key each
      // pair matched on. Local like includeOwnColumns: each party counts its
      // own cascade rounds, so nothing is sent for it and the agreed-terms hash
      // does not change. Absent or false writes no such column.
      includeMatchingKey: z.boolean().optional(),
      // Optional local file-format setting: the field delimiter this party's CSV
      // input is read by and its result file is written with. Per-party and
      // local like the fields above -- never exchanged, cross-validated, or
      // folded into the agreed-terms hash, and not a linkage term: the two
      // parties' files need not agree on it, and neither reads the other's.
      // Written as the character itself, `tab` / `\t` for a tab, or `detect` to
      // take the delimiter from the file itself, and resolved before the
      // accepted-set rule grades it, so a configuration and a command line take
      // the same spellings. Absent reads and writes commas.
      csvDelimiter: z
        .string()
        .transform(normalizeCsvDelimiter)
        .superRefine((value, ctx) => {
          if (isCsvDelimiterChoice(value)) return;
          ctx.addIssue({ code: "custom", message: csvDelimiterRefusal(value) });
        })
        .optional(),
    })
    .refine(
      (spec) =>
        spec.includeOwnColumns === undefined ||
        spec.linkageTerms.algorithm !== "psi-c",
      {
        path: ["includeOwnColumns"],
        message:
          'include_own_columns is set on a count-only ("psi-c") exchange, which ' +
          "writes no result file: it reports the size of the intersection and " +
          "hands neither party a table of matched records, so there is nothing " +
          "for your own columns to be written into. Remove include_own_columns, " +
          'or set the algorithm to "psi".',
      },
    )
    .superRefine((spec, ctx) => {
      if (spec.includeMatchingKey !== true) return;
      const reason = matchingKeyUnavailableReason(spec.linkageTerms);
      if (reason === undefined) return;
      ctx.addIssue({
        code: "custom",
        path: ["includeMatchingKey"],
        message: MATCHING_KEY_CONFIG_REFUSALS[reason],
      });
    });
}

export type ExchangeSpec = z.infer<typeof ExchangeSpecSchema>;

/**
 * An {@link ExchangeSpec} whose create-mode server may have no `host` yet
 * ({@link parseExchangeSpecAwaitingAddress}).
 */
export type ExchangeSpecAwaitingAddress = Omit<ExchangeSpec, "connection"> & {
  connection: ConnectionConfigAwaitingAddress;
};

// --- Parse -------------------------------------------------------------------

/**
 * The width bounds the camelize pre-pass applies to an exchange file: the
 * linkage terms at the root `linkage_terms` are folded exactly as
 * `parseLinkageTerms` folds them, an over-{@link MAX_PARAMS_ENTRIES} `params`
 * object left verbatim for the schema's count refusal, while a `params` object
 * elsewhere in the file (a standardization step's, or one under a
 * `linkage_terms` key nested inside it) is folded as any other object.
 */
const EXCHANGE_FILE_WIDTH_BOUNDS: WidthBounds = new Map([
  ["linkageTerms", new Map([["params", MAX_PARAMS_ENTRIES]])],
]);

/**
 * Parse and validate a raw value as an {@link ExchangeSpec}.
 * Snake_case keys are converted to camelCase before validation, so JSON/YAML
 * from disk can be passed directly.
 *
 * A key the schema would have dropped instead of read is refused here rather
 * than stripped, wherever in the document it sits: a consumer writes the parse
 * result back out, so a dropped key is a setting the operator wrote and the next
 * file does not hold ({@link droppedSettingIssues}; docs/spec/EXCHANGE_FILE.md,
 * "What a consumer does with a setting it cannot honor"), except the one
 * removed setting ({@link withoutRemovedSetting}). One key written in
 * both spellings is refused by the case conversion above
 * (`keyFoldCollisionIssue`). Every refusal names its keys as the raw document
 * spells them (`unrecognizedKeysAsWritten`), the schema's own included.
 *
 * The file's `format_version` is checked against `policy`: one above the
 * newest this build reads is refused before anything else, and one below what
 * the file's fields need is refused naming the field and the version.
 *
 * @param policy the format's version table; this build's by default.
 * @throws {ZodError} if validation fails, if the document holds a key the
 *   schema does not read, if it writes one key in two spellings, if it is
 *   nested deeper or holds more nodes than the case conversion's bounds, or if
 *   its format version is one this build does not read or its fields do not
 *   fit: {@link safeParseExchangeSpec}'s error.
 */
export function parseExchangeSpec(
  raw: unknown,
  policy: FormatVersionPolicy = EXCHANGE_FILE_VERSION_POLICY,
): ExchangeSpec {
  const result = safeParseExchangeSpec(raw, policy);
  if (!result.success) throw result.error;
  return result.data;
}

/**
 * {@link parseExchangeSpec} for a reader that connects to nothing: a server
 * whose create-mode `provision` block has not yet supplied its `host` is
 * taken, as `alcove invite` takes it. Every other refusal holds.
 *
 * @throws {ZodError} as {@link parseExchangeSpec} does.
 */
export function parseExchangeSpecAwaitingAddress(
  raw: unknown,
): ExchangeSpecAwaitingAddress {
  const result = safeParseWith(
    AwaitingAddressExchangeSpecSchema,
    raw,
    EXCHANGE_FILE_VERSION_POLICY,
  );
  if (!result.success) throw result.error;
  return result.data;
}

/**
 * {@link parseExchangeSpec} for the document a web record's backup holds: a
 * relay url list holding a refused url is kept as written
 * ({@link StoredRecordExchangeSpecSchema}). Every other refusal holds.
 *
 * @throws {ZodError} as {@link parseExchangeSpec} does.
 */
export function parseStoredExchangeSpec(raw: unknown): ExchangeSpec {
  const result = safeParseWith(
    StoredRecordExchangeSpecSchema,
    raw,
    EXCHANGE_FILE_VERSION_POLICY,
  );
  if (!result.success) throw result.error;
  return result.data;
}

/**
 * Non-throwing version of {@link parseExchangeSpec}: the same refusals, as a
 * failed result. Honors the "safe" contract for the `camelizeKeys` bounds
 * too -- see {@link safeParseCamelized}.
 */
export function safeParseExchangeSpec(
  raw: unknown,
  policy: FormatVersionPolicy = EXCHANGE_FILE_VERSION_POLICY,
): z.ZodSafeParseResult<ExchangeSpec> {
  return safeParseWith(ExchangeSpecSchema, raw, policy);
}

function safeParseWith<S extends ExchangeSpecAwaitingAddress>(
  schema: z.ZodType<S>,
  raw: unknown,
  policy: FormatVersionPolicy,
): z.ZodSafeParseResult<S> {
  // A synthesized failure holds no `data`, so the cast's output type is never
  // read (as in safeParseCamelized).
  const failure = (
    issues: Array<z.core.$ZodIssue>,
  ): z.ZodSafeParseResult<S> => ({
    success: false,
    error: new z.ZodError(issues) as z.ZodError<S>,
  });
  const newer = newerExchangeFileIssue(raw, policy);
  if (newer !== undefined) return failure([newer]);
  const result = safeParseCamelized(
    schema,
    raw,
    EXCHANGE_FILE_WIDTH_BOUNDS,
    (camelized, parsed) => [
      ...droppedSettingIssues(raw, withoutRemovedSetting(camelized), parsed),
      ...exchangeFileVersionIssues(camelized, parsed, policy),
    ],
  );
  if (result.success) return result;
  return failure(withNewerFileHint(result.error.issues));
}

/**
 * The document without `connection.options.unexpected_files`, a setting of
 * earlier builds on `sftp` and `filedrop`: such a file that holds it loads, and
 * nothing reads it (docs/spec/EXCHANGE_FILE.md, "A removed setting").
 */
function withoutRemovedSetting(camelized: unknown): unknown {
  const document = camelized as {
    connection?: { channel?: unknown; options?: Record<string, unknown> };
  };
  const channel = document.connection?.channel;
  if (channel !== "sftp" && channel !== "filedrop") return camelized;
  if (document.connection?.options === undefined) return camelized;
  const { unexpectedFiles: _removed, ...options } = document.connection.options;
  return { ...document, connection: { ...document.connection, options } };
}

/**
 * The format version table of the exchange file. Version 2 adds the two
 * fields `0.9.0-beta.1` refuses, version 3 the replaced fingerprint, and
 * version 4 the `common_id` type in the terms or the metadata, each of which
 * every earlier build refuses. A file declaring an earlier
 * version holding any of them is read too, so an operator who adds one to a
 * file by hand, or a run that writes one in place, need not change its
 * version (docs/spec/EXCHANGE_FILE.md, "The format version").
 */
export const EXCHANGE_FILE_VERSION_POLICY: FormatVersionPolicy = Object.freeze({
  current: 4,
  features: Object.freeze([
    Object.freeze({
      path: Object.freeze(["connection", "sftpRelay"]),
      name: "connection.sftp_relay",
      version: 2,
      readUnderEarlierVersions: true,
    }),
    Object.freeze({
      path: Object.freeze(["keyStore"]),
      name: "key_store",
      version: 2,
      readUnderEarlierVersions: true,
    }),
    Object.freeze({
      path: Object.freeze(["signing", "partnerPredecessor"]),
      name: "signing.partner_predecessor",
      version: 3,
      readUnderEarlierVersions: true,
    }),
    Object.freeze({
      path: Object.freeze([
        "linkageTerms",
        "linkageFields",
        EACH_ELEMENT,
        "type",
      ]),
      name: "linkage_terms.linkage_fields[].type: common_id",
      version: 4,
      value: "common_id",
      readUnderEarlierVersions: true,
    }),
    Object.freeze({
      path: Object.freeze(["metadata", EACH_ELEMENT, "type"]),
      name: "metadata[].type: common_id",
      version: 4,
      value: "common_id",
      readUnderEarlierVersions: true,
    }),
  ]),
});

/**
 * `spec` as every writer of an exchange file writes it: stating, first, the
 * lowest format version its content needs, whatever it declared, with each
 * field holding the value an older reader assumes for its absence left out.
 * The caller's spec is not mutated. Validates nothing.
 *
 * @param policy the exchange file's version table; this build's by default.
 */
export function atLowestExchangeFileVersion(
  spec: ExchangeSpec,
  policy: FormatVersionPolicy = EXCHANGE_FILE_VERSION_POLICY,
): ExchangeSpec {
  const { formatVersion: _declared, ...fields } = withoutOldDefaults(
    spec,
    policy,
  );
  return {
    formatVersion: formatVersionNeeded(fields, policy).version,
    ...fields,
  };
}

/**
 * The fields a file states that need a version above the one it declares,
 * read from the camelized document before the schema fills its defaults.
 */
function exchangeFileVersionIssues(
  camelized: unknown,
  parsed: ExchangeSpecAwaitingAddress,
  policy: FormatVersionPolicy,
): Array<z.core.$ZodIssue> {
  return formatVersionBelowNeededIssues(
    "The exchange file",
    "format_version",
    camelized,
    parsed.formatVersion ?? 1,
    policy,
  );
}

// Matched by identity in exchangeFileRefusedAsNewer; its toJSON keeps it out of
// the ZodError's message, which the CLI prints.
const NEWER_FORMAT_VERSION = Object.freeze({ toJSON: () => undefined });

/**
 * Whether a {@link parseExchangeSpec} refusal is of a file declaring a
 * `format_version` above the newest this build reads.
 */
export function exchangeFileRefusedAsNewer(error: z.ZodError): boolean {
  return error.issues.some(
    (issue) => issue.code === "custom" && issue.params === NEWER_FORMAT_VERSION,
  );
}

/**
 * The unrecognized keys of a {@link parseExchangeSpec} refusal that may be
 * settings of a newer Alcove, or misspelled ones, as issues naming only those
 * keys: every one but those whose refusal tells the operator what to do with
 * that key.
 */
export function possiblyNewerSettingIssues(
  issues: ReadonlyArray<z.core.$ZodIssue>,
): Array<z.core.$ZodIssue> {
  return issues.flatMap((issue) => {
    if (issue.code !== "unrecognized_keys") return [];
    const keys = keysWithoutGuidance(issue);
    return keys.length > 0 ? [{ ...issue, keys }] : [];
  });
}

// The exceptions: a key with no space after its colon, one setting written in
// two spellings, an sftp relay on a connection that takes none, and a server
// entry's key on a provider turn entry.
function keysWithoutGuidance(
  issue: z.core.$ZodIssueUnrecognizedKeys,
): Array<string> {
  const path = issue.path.join(".");
  const names = issue.keys.map(camelizeKey);
  return issue.keys.filter((_key, index) => {
    const name = names[index]!;
    if (lacksSpaceAfterColon(name)) return false;
    if (names.indexOf(name) !== names.lastIndexOf(name)) return false;
    if (path === "connection") return !isSftpRelayKey(name);
    if (/^connection\.turn\.\d+$/.test(path)) return !isTurnServerOnlyKey(name);
    return true;
  });
}

/**
 * The refusal of a document declaring a `format_version` above the policy's,
 * read from the raw document so it leads every other refusal.
 */
function newerExchangeFileIssue(
  raw: unknown,
  policy: FormatVersionPolicy,
): z.core.$ZodIssue | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return undefined;
  const key = Object.keys(raw).find(
    (name) => camelizeKey(name) === "formatVersion",
  );
  if (key === undefined) return undefined;
  const declared = (raw as Record<string, unknown>)[key];
  if (!Number.isSafeInteger(declared) || (declared as number) <= policy.current)
    return undefined;
  return {
    code: "custom",
    path: [key],
    params: NEWER_FORMAT_VERSION,
    message: newerFormatVersionMessage(
      "The exchange file",
      declared as number,
      policy.current,
      "Use the version of Alcove that made the file, or a newer one.",
    ),
  };
}

/**
 * What {@link parseExchangeSpec} appends to a schema-worded unknown-key
 * refusal. A reader that words its own refusal around the key names appends it
 * too.
 */
export const NEWER_EXCHANGE_FILE_HINT =
  ". If the spelling is intended, the file was made by a newer version of " +
  "Alcove than this one; use that version or a newer one";

/**
 * Each schema-worded unknown-key refusal with the hint that a newer Alcove
 * may have made the file; a block's own guidance, and a refusal of keys that
 * only lack a space after the colon, are left as they are.
 */
function withNewerFileHint(
  issues: ReadonlyArray<z.core.$ZodIssue>,
): Array<z.core.$ZodIssue> {
  return issues.map((issue) =>
    issue.code === "unrecognized_keys" &&
    issue.message.startsWith("Unrecognized key") &&
    !issue.keys.every(lacksSpaceAfterColon)
      ? { ...issue, message: issue.message + NEWER_EXCHANGE_FILE_HINT }
      : issue,
  );
}

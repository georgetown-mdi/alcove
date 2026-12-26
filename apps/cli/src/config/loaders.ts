import { z } from "zod";

import type { ConnectionConfigAwaitingAddress } from "@alcove/connection-settings/connection";
import type { KeyStoreConfig } from "@alcove/core/config/keyStore";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { ProvisionedServerAddress } from "@alcove/core/config/serverProvision";
import type {
  PartnerPredecessor,
  SigningConfig,
} from "@alcove/core/config/signing";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import { safeParseConnectionConfigAwaitingAddress } from "@alcove/connection-settings/connection";
import { safeParseKeyStoreEntry } from "@alcove/core/config/keyStore";
import { safeParseLinkageTermsTheReaderWrote } from "@alcove/linkage-terms/linkageTermsSchema";
import { safeParseMetadataTheReaderWrote } from "@alcove/linkage-terms/metadata";
import {
  safeParsePartnerFingerprint,
  safeParsePartnerPredecessor,
  safeParseSigningConfig,
} from "@alcove/core/config/signing";
import {
  type SettingsRead,
  unusableSettings,
  unusableSettingsError,
} from "@alcove/core/config/unusableSettings";
import { safeParseStandardizationTheReaderWrote } from "@alcove/linkage-terms/standardizationSchema";
import {
  CSV_DELIMITER_DETECT,
  csvDelimiterRefusal,
  isCsvDelimiterChoice,
  normalizeCsvDelimiter,
} from "@alcove/csv/csvDelimiter";
import { CONFIG_PLACEHOLDER_PREFIX } from "@alcove/cli-contract";
import { safeParseCamelized } from "@alcove/document-schema/safeParseCamelized";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  describeConfigSchemaError,
  readConfigDocument,
  schemaIssueLocation,
  type ConfigDocumentFailure,
  type SchemaIssue,
} from "@alcove/party-files/configDocument";
import {
  configFileRefusal,
  editConfigInPlace,
} from "@alcove/party-files/configInPlaceEdit";

// --- Config reader -----------------------------------------------------------

/**
 * The portion of a pre-existing config that `invite` uses as the source for
 * an invitation: the linkage terms, the explicit data standardization and
 * metadata if any, plus the one connection fact the invitation declares. The
 * connection block itself is omitted -- `invite` does not build a connection
 * from it.
 */
export interface ConfigLinkageSource {
  linkageTerms: LinkageTerms;
  /** The config's explicit `standardization` block, absent when not present. */
  standardization?: Standardization;
  /**
   * The config's explicit `metadata` block, absent when not present.
   * Forwarded to the satisfiability check so it resolves the type fallback
   * against the same column types the exchange does -- without it, a config
   * that retypes a column could mint an invitation for an input the exchange
   * cannot actually satisfy.
   */
  metadata?: Metadata;
  /**
   * Whether the config's connection block has retain mode on
   * (`connection.options.retain_files: true`), which the minted invitation
   * declares to the partner as a consent fact.
   *
   * Read as that ONE boolean at its fixed path, never by validating the
   * connection block, so an unfinished or placeholder one does not block
   * generating an invitation. Anything other than a literal `true` counts
   * as false, including a `webrtc` connection.
   */
  retainsFiles: boolean;
  /**
   * The config's `csv_delimiter`, resolved through the same spellings and
   * graded by the same accepted-value rule the schema applies, and absent when
   * the config sets none. Read so a command that checks an input against this
   * config reads the file by the delimiter the exchange this config governs
   * will read it by.
   */
  csvDelimiter?: string;
}

/**
 * What reading a config file yielded for a caller that wants its linkage terms:
 * no file at the path, a file that defines no `linkage_terms` block, or the
 * loaded source. The two absences are separate outcomes because what each one
 * means belongs to the caller -- `invite` treats a config defining no terms as a
 * broken invitation source, while `record verify` reads the same file for its
 * `signing.partner_fingerprint` and proceeds without terms.
 */
export type ConfigLinkageSourceResult =
  | { status: "no-config-file" }
  | { status: "no-linkage-terms" }
  | { status: "loaded"; source: ConfigLinkageSource };

/**
 * Render a config block's schema issues as `<key path>: <reason>` clauses,
 * so the operator can locate each offending field, mirroring accept's
 * decode-error formatting.
 *
 * Paths are named as the file spells them ({@link schemaIssuePathAsWritten}),
 * which is also how {@link describeConfigSchemaError} names the whole-document
 * case.
 */
function describeSchemaIssues(
  issues: ReadonlyArray<SchemaIssue>,
  keys: "camelized" | "as-written",
): string {
  return issues
    .map((issue) => {
      const { path, reason } = schemaIssueLocation(issue, keys);
      const at = path.length > 0 ? `${path.join(".")}: ` : "";
      return `${at}${reason}`;
    })
    .join("; ");
}

/**
 * Read the linkage-terms source from a config file, reporting a missing file
 * and a config that defines no `linkage_terms` as distinct outcomes, so each
 * caller attributes them in its own terms.
 *
 * Only the `linkage_terms`, `standardization`, and `metadata` blocks are
 * parsed and validated; the connection block is excluded by design, so a
 * still-placeholder one does not fail the read.
 *
 * Each of those three blocks is read through the entry point that refuses a
 * key its schema would drop rather than read, the rule `parseExchangeSpec`
 * holds over the whole file (docs/spec/EXCHANGE_FILE.md, "What a consumer does
 * with a setting it cannot honor"). So a file `alcove exchange` refuses for
 * that reason is not one `alcove invite` mints an invitation from; an unknown
 * top-level key or a defect in another block is left to `alcove exchange`.
 *
 * Every other defect is a {@link UsageError}: a config present at the path
 * is treated as intentional, so a broken one is reported for the user to
 * fix. Top-level keys are read as either the written snake_case form or
 * their camelCase spelling, and one in both is refused.
 */
export function readConfigLinkageSource(
  configPath: string,
): ConfigLinkageSourceResult {
  const raw = readConfigDocument(configPath, { whenMissing: "absent" });
  if (raw === undefined) return { status: "no-config-file" };
  return configLinkageSourceFrom(raw, configPath);
}

/**
 * {@link readConfigLinkageSource} over a document already read from
 * `configPath`, for a caller that reads other fields of the same document.
 */
export function configLinkageSourceFrom(
  raw: unknown,
  configPath: string,
): Exclude<ConfigLinkageSourceResult, { status: "no-config-file" }> {
  // A top-level YAML mapping is required. Exclude an array (also
  // `typeof === "object"`) and a scalar explicitly, so a malformed config is
  // reported as such rather than misattributed to a missing `linkage_terms`
  // block (an array has no such key, so it would otherwise fall through below).
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    throw configFileRefusal(
      configPath,
      "is not a valid configuration object (expected a YAML mapping at the " +
        "top level)",
    );
  const obj = raw as Record<string, unknown>;
  const spelledOnce = safeParseCamelized(
    z.unknown(),
    Object.fromEntries(Object.keys(obj).map((key) => [key, null])),
  );
  if (!spelledOnce.success)
    throw configFileRefusal(
      configPath,
      "is not a valid configuration: " +
        describeSchemaIssues(spelledOnce.error.issues, "as-written"),
    );
  const rawTerms = obj["linkage_terms"] ?? obj["linkageTerms"];
  if (rawTerms === undefined) return { status: "no-linkage-terms" };

  // Read through the entry point whose refusals address the party who WROTE
  // the document: this block is the operator's own, and the file is open to
  // them, so a mistyped text param names the remedy rather than the type
  // alone (@alcove/linkage-terms, transformParamTypes.ts).
  const result = safeParseLinkageTermsTheReaderWrote(rawTerms);
  if (!result.success)
    throw configFileRefusal(
      configPath,
      "has invalid linkage_terms: " +
        describeSchemaIssues(result.error.issues, "camelized"),
    );

  // The explicit standardization is optional. The parse camelizes the on-disk
  // snake_case keys (a step's `input_format`) before validating, like
  // linkage_terms above and like the `parseExchangeSpec` the run path reads the
  // same block through, so a step's params meet the declared-type check and the
  // function library under the one spelling both look up. An invalid block is
  // reported as a usage error, like invalid linkage_terms above.
  const rawStd = obj["standardization"];
  let standardization: Standardization | undefined;
  if (rawStd !== undefined) {
    const stdResult = safeParseStandardizationTheReaderWrote(rawStd);
    if (!stdResult.success)
      throw configFileRefusal(
        configPath,
        "has invalid standardization: " +
          describeSchemaIssues(stdResult.error.issues, "camelized"),
      );
    standardization = stdResult.data;
  }

  // The explicit metadata is optional. The parse camelizes the on-disk
  // snake_case keys (e.g. `is_payload`) before validating, like linkage_terms
  // above. An invalid block is reported as a usage error rather than silently
  // dropped, so the satisfiability check cannot fall back to name inference on a
  // config the operator believes types its columns explicitly.
  const rawMetadata = obj["metadata"];
  let metadata: Metadata | undefined;
  if (rawMetadata !== undefined) {
    const metaResult = safeParseMetadataTheReaderWrote(rawMetadata);
    if (!metaResult.success)
      throw configFileRefusal(
        configPath,
        "has invalid metadata: " +
          describeSchemaIssues(metaResult.error.issues, "camelized"),
      );
    metadata = metaResult.data;
  }

  return {
    status: "loaded",
    source: {
      linkageTerms: result.data,
      standardization,
      metadata,
      csvDelimiter: readCsvDelimiterDeclaration(obj, configPath),
      retainsFiles: readRetainFilesDeclaration(obj),
    },
  };
}

/**
 * The config's `csv_delimiter`, resolved and graded here through @alcove/csv's
 * spelling resolver and accepted-set rule -- the pair the exchange spec's
 * schema applies to the same key -- so this read and a later `alcove
 * exchange` over the same file take the same character and refuse the same
 * values. A value the rule refuses is a {@link UsageError}, like the invalid
 * blocks above: a command that read on past it would check the operator's
 * input by a delimiter their exchange will never run.
 *
 * Both key spellings are accepted, matching `saveConfig`'s snake_case write.
 */
function readCsvDelimiterDeclaration(
  obj: Record<string, unknown>,
  configPath: string,
): string | undefined {
  const declared = obj["csv_delimiter"] ?? obj["csvDelimiter"];
  if (declared === undefined) return undefined;
  if (typeof declared !== "string")
    throw configFileRefusal(
      configPath,
      "has an invalid csv_delimiter: write the delimiter as text, as in " +
        '`csv_delimiter: "|"`',
    );
  const resolved = normalizeCsvDelimiter(declared);
  if (!isCsvDelimiterChoice(resolved))
    throw configFileRefusal(
      configPath,
      "has an invalid csv_delimiter: " + csvDelimiterRefusal(declared),
    );
  return resolved;
}

/**
 * The config's `connection.options.retain_files`, read as a single boolean
 * at its fixed path so a still-placeholder connection block is not
 * validated on the way (see {@link ConfigLinkageSource.retainsFiles}). Both
 * key spellings are accepted, matching `saveConfig`'s snake_case write.
 *
 * Only a literal `true` counts as a declaration; every other shape yields
 * false.
 *
 * A `webrtc` connection declares nothing whatever its options say. This is
 * a runtime gate, not a schema refusal: `SharedOptionsSchema` silently
 * drops an unknown `retainFiles` on a webrtc connection's `options` rather
 * than rejecting it, so a hand-authored config pairing `channel: webrtc`
 * with `retain_files: true` loads successfully. In-repo writers are held to
 * this by the type system instead (`WebRTCConnectionConfig.options` has no
 * `retainFiles` member); that protection does not reach a hand-authored
 * file, which is what this function's own check is for.
 */
function readRetainFilesDeclaration(config: Record<string, unknown>): boolean {
  const connection = config["connection"];
  if (connection === null || typeof connection !== "object") return false;
  const block = connection as Record<string, unknown>;
  if (block["channel"] === "webrtc") return false;
  const options = block["options"];
  if (options === null || typeof options !== "object") return false;
  const entry = options as Record<string, unknown>;
  return entry["retain_files"] === true || entry["retainFiles"] === true;
}

/** A webrtc connection block whose create-mode server may still lack `host`. */
export type WebRTCConnectionAwaitingAddress = Extract<
  ConnectionConfigAwaitingAddress,
  { channel: "webrtc" }
>;

/** An sftp connection block whose create-mode server may still lack `host`. */
export type SFTPConnectionAwaitingAddress = Extract<
  ConnectionConfigAwaitingAddress,
  { channel: "sftp" }
>;

/** Whether a raw connection block is sftp and its server states `provision`. */
function isProvisionedSFTPBlock(block: Record<string, unknown>): boolean {
  if (block["channel"] !== "sftp") return false;
  const server = block["server"];
  return (
    server !== null &&
    typeof server === "object" &&
    (server as Record<string, unknown>)["provision"] !== undefined
  );
}

/** An sftp or filedrop connection block whose create-mode server may still lack `host`. */
export type FileSyncConnectionAwaitingAddress = Extract<
  ConnectionConfigAwaitingAddress,
  { channel: "sftp" | "filedrop" }
>;

/**
 * The blocks an offline `invite` reads from the configuration it takes its
 * terms from, all from one read of the file. Each block is validated when its
 * function is called and not before, so a configuration with two bad blocks is
 * refused for the one the command asks for first. A block that fails its
 * schema is a {@link UsageError}. No `@path` reference is resolved.
 */
export interface InviteConfigSource {
  /**
   * The invitation's linkage terms and what the file states beside them. A
   * file that defines no terms cannot serve as their source and is refused.
   */
  linkageSource: () => ConfigLinkageSource;
  /** The `key_store` block, or `undefined` where the file states none. */
  keyStore: () => KeyStoreConfig | undefined;
  /** The `signing` block, or `undefined` where the file states none. */
  signing: () => SigningConfig | undefined;
  /**
   * The connection block when it is webrtc, or sftp with a server that states
   * `provision`, or `undefined` otherwise. A misspelled `mode` is refused
   * rather than minting an invitation that names no server. A webrtc block that
   * fails the schema is refused: an invitation minted without it would name no
   * coordination server or relay while the operator's file names both.
   */
  connection: () =>
    WebRTCConnectionAwaitingAddress | SFTPConnectionAwaitingAddress | undefined;
  /**
   * The connection block when it is sftp or filedrop and `isComplete` accepts
   * the raw block, or `undefined` otherwise: a block still holding a
   * placeholder stays unread and still mints. A filedrop block stating
   * `sftp_relay` is refused whether or not it is complete, listing only that
   * setting when it is not.
   */
  completeFileSyncConnection: (
    isComplete: (block: Record<string, unknown>) => boolean,
  ) => FileSyncConnectionAwaitingAddress | undefined;
}

/**
 * Read the configuration at `configPath` once for an offline `invite`, or
 * `undefined` where no file is there: the invitation's terms are then inferred
 * from the input.
 *
 * @throws {UsageError} for a file whose `connection` is none any channel takes.
 */
export function readInviteConfigSource(
  configPath: string,
): InviteConfigSource | undefined {
  const raw = readConfigDocument(configPath, { whenMissing: "absent" });
  if (raw === undefined) return undefined;
  refuseUnknownConnection(raw, configPath);
  return {
    linkageSource: () =>
      requireLinkageTerms(configLinkageSourceFrom(raw, configPath), configPath),
    keyStore: () => configKeyStoreFrom(raw, configPath),
    signing: () => configSigningFrom(raw, configPath),
    connection: () => {
      const connection = configConnectionBlockFrom(
        raw,
        configPath,
        (block) =>
          block["channel"] === "webrtc" || isProvisionedSFTPBlock(block),
      );
      return connection?.channel === "filedrop" ? undefined : connection;
    },
    completeFileSyncConnection: (isComplete) =>
      completeFileSyncConnectionFrom(raw, configPath, isComplete),
  };
}

function completeFileSyncConnectionFrom(
  raw: unknown,
  configPath: string,
  isComplete: (block: Record<string, unknown>) => boolean,
): FileSyncConnectionAwaitingAddress | undefined {
  const statesSftpRelayOnFiledrop = (block: Record<string, unknown>) =>
    block["channel"] === "filedrop" &&
    (block["sftp_relay"] !== undefined || block["sftpRelay"] !== undefined);
  const connection = configConnectionBlockFrom(
    raw,
    configPath,
    (block) =>
      (block["channel"] === "sftp" || block["channel"] === "filedrop") &&
      (isComplete(block) || statesSftpRelayOnFiledrop(block)),
    (block, issue) =>
      isComplete(block) ||
      issue.path.length === 0 ||
      issue.path[0] === "sftpRelay",
  );
  return connection?.channel === "webrtc" ? undefined : connection;
}

/**
 * `reported` narrows the issues a refusal lists, so a block read only to
 * refuse one setting does not report the placeholders it still holds.
 */
function configConnectionBlockFrom(
  raw: unknown,
  configPath: string,
  wanted: (block: Record<string, unknown>) => boolean,
  reported: (
    block: Record<string, unknown>,
    issue: { path: ReadonlyArray<PropertyKey> },
  ) => boolean = () => true,
): ConnectionConfigAwaitingAddress | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    return undefined;
  const connection = (raw as Record<string, unknown>)["connection"];
  if (connection === null || typeof connection !== "object") return undefined;
  const block = connection as Record<string, unknown>;
  if (!wanted(block)) return undefined;
  const result = safeParseConnectionConfigAwaitingAddress(connection);
  if (!result.success)
    throw configFileRefusal(
      configPath,
      `has an invalid ${String(block["channel"])} connection block: ` +
        describeSchemaIssues(
          result.error.issues
            .filter((issue) => reported(block, issue))
            .map((issue) => ({
              ...issue,
              path: ["connection", ...issue.path],
            })),
          "camelized",
        ),
    );
  refuseUnusable(configPath, { connection: result.data }, raw);
  return result.data;
}

/** Refuse the config at `configPath` for a setting among `read`, the parts of
 * `document` an invitation is made from, that no run can use. */
function refuseUnusable(
  configPath: string,
  read: SettingsRead,
  document?: unknown,
): void {
  const unusable = unusableSettings(read, {
    document,
    usernameMayBeAbsent: true,
  });
  if (unusable.length > 0)
    throw configFileRefusal(
      configPath,
      "cannot be used: " +
        describeConfigSchemaError(unusableSettingsError(unusable)),
    );
}

/**
 * Refuse a `connection` block that is not one any channel takes: one that is
 * not a mapping, or whose `channel` is missing or names none. An offline
 * `invite` otherwise reads no other channel's block and mints an invitation
 * with no address. A file with no block, or a placeholder for its channel, is
 * taken.
 */
function refuseUnknownConnection(raw: unknown, configPath: string): void {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return;
  const connection = (raw as Record<string, unknown>)["connection"];
  if (connection === undefined || connection === null) return;
  const channel =
    typeof connection === "object" && !Array.isArray(connection)
      ? (connection as Record<string, unknown>)["channel"]
      : undefined;
  if (
    channel === "sftp" ||
    channel === "filedrop" ||
    channel === "webrtc" ||
    (typeof channel === "string" && channel.includes(CONFIG_PLACEHOLDER_PREFIX))
  )
    return;
  throw configFileRefusal(
    configPath,
    "has a connection no run can use: connection.channel must be sftp, " +
      "filedrop or webrtc. Correct the connection, or remove it to make an " +
      "invitation that names no address.",
  );
}

function configSigningFrom(
  raw: unknown,
  configPath: string,
): SigningConfig | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    return undefined;
  const block = (raw as Record<string, unknown>)["signing"];
  if (block === undefined) return undefined;
  const result = safeParseSigningConfig(block);
  if (!result.success)
    throw configFileRefusal(
      configPath,
      "has an invalid signing block: " +
        describeSchemaIssues(
          result.error.issues.map((issue) => ({
            ...issue,
            path: ["signing", ...issue.path],
          })),
          "camelized",
        ),
    );
  return result.data;
}

/**
 * The keys of the raw signing `block` of the config at `configPath`, for a
 * reader that takes single keys from it. A block that is not a mapping -- a
 * list, a string, a number, or an empty `signing:` -- is the
 * {@link UsageError} {@link configSigningFrom} throws for it.
 */
export function configSigningFields(
  configPath: string,
  block: unknown,
): Record<string, unknown> {
  if (block !== null && typeof block === "object" && !Array.isArray(block))
    return block as Record<string, unknown>;
  const result = safeParseSigningConfig(block);
  if (!result.success) throw signingKeyRefusal(configPath, result.error);
  throw new InternalConsistencyError(
    "the signing schema accepted a value that is not a mapping",
  );
}

/**
 * `signing.partner_predecessor` from the raw signing `block` of the config at
 * `configPath`, for a reader that takes that one key from the block, held to
 * the rules {@link configSigningFrom} holds it to: a value that fails them,
 * null included, or the key written in both spellings, is the
 * {@link UsageError} that function throws.
 */
export function configPartnerPredecessor(
  configPath: string,
  block: unknown,
): PartnerPredecessor | undefined {
  const result = safeParsePartnerPredecessor(
    configSigningFields(configPath, block),
  );
  if (!result.success) throw signingKeyRefusal(configPath, result.error);
  return result.data.partnerPredecessor;
}

/**
 * `signing.partner_fingerprint` from the raw signing `block` of the config at
 * `configPath`, read as {@link configPartnerPredecessor} reads the replaced
 * fingerprint. A string that is not a fingerprint, the one value written once
 * under one spelling, is refused with `malformedString()` where it is given.
 */
export function configPartnerFingerprint(
  configPath: string,
  block: unknown,
  malformedString?: () => Error,
): string | undefined {
  const result = safeParsePartnerFingerprint(
    configSigningFields(configPath, block),
  );
  if (!result.success) {
    const [only, ...rest] = result.error.issues;
    if (
      malformedString !== undefined &&
      only?.code === "invalid_format" &&
      rest.length === 0
    )
      throw malformedString();
    throw signingKeyRefusal(configPath, result.error);
  }
  return result.data.partnerFingerprint;
}

function signingKeyRefusal(
  configPath: string,
  error: {
    issues: ReadonlyArray<SchemaIssue & { path: ReadonlyArray<PropertyKey> }>;
  },
): Error {
  return configFileRefusal(
    configPath,
    "has an invalid signing block: " +
      describeSchemaIssues(
        error.issues.map((issue) => ({
          ...issue,
          path: ["signing", ...issue.path],
        })),
        "camelized",
      ),
  );
}

/**
 * The `key_store` block of the config at `configPath`, under either spelling
 * of its key and validated through its schema, or `undefined` where the config
 * states none or no file is there. A block that fails the schema, or a file
 * writing both spellings, is a {@link UsageError}, as the whole-file read
 * refuses it.
 */
export function loadConfigKeyStore(
  configPath: string,
  refusal?: (failure: ConfigDocumentFailure) => Error,
): KeyStoreConfig | undefined {
  const raw = readConfigDocument(configPath, {
    whenMissing: "absent",
    ...(refusal !== undefined && { refusal }),
  });
  return configKeyStoreFrom(raw, configPath);
}

function configKeyStoreFrom(
  raw: unknown,
  configPath: string,
): KeyStoreConfig | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    return undefined;
  const result = safeParseKeyStoreEntry(raw as Record<string, unknown>);
  if (!result.success)
    throw configFileRefusal(
      configPath,
      "has an invalid key_store block: " +
        describeSchemaIssues(result.error.issues, "camelized"),
    );
  return result.data.keyStore;
}

/**
 * Write the server address a create-mode `server.provision` endpoint returned
 * into `connection.server` of an existing `alcove.yaml`, in place: `host`
 * always, `port`, `path` and `host_key_fingerprint` when the answer states
 * them, every other field -- `provision` among them -- and the operator's
 * comments and key order left as they are. A returned fingerprint replaces any
 * pin the file states; a list it replaces takes the comments on its key and
 * entries with it. Written through {@link editConfigInPlace}; throws if the
 * file cannot be updated.
 */
export function persistProvisionedServerAddress(
  configPath: string,
  address: ProvisionedServerAddress,
): void {
  const fields: Array<[string, string | number]> = [["host", address.host]];
  if (address.port !== undefined) fields.push(["port", address.port]);
  if (address.path !== undefined) fields.push(["path", address.path]);
  if (address.hostKeyFingerprint !== undefined)
    fields.push(["host_key_fingerprint", address.hostKeyFingerprint]);
  editConfigInPlace(
    configPath,
    (doc) => {
      for (const [field, value] of fields) {
        try {
          doc.setIn(["connection", "server", field], value);
        } catch (err) {
          throw configFileRefusal(
            configPath,
            "could not be updated with the created server's address " +
              `(${err instanceof Error ? err.message : String(err)}); ` +
              "connection.server must be a mapping.",
          );
        }
      }
    },
    { writes: fields.map(([field]) => ["connection", "server", field]) },
  );
}

/**
 * Every key path {@link persistProvisionedServerAddress} may write, for a
 * check made before the endpoint answers which of them it states.
 */
export const PROVISIONED_SERVER_ADDRESS_WRITES: readonly string[][] = [
  "host",
  "port",
  "path",
  "host_key_fingerprint",
].map((field) => ["connection", "server", field]);

/**
 * The linkage-terms source of an invitation: the config named at
 * `configPath`, or `undefined` when no file exists there.
 *
 * A config present at the path is the authoritative source of the
 * invitation's linkage terms, so one that defines none cannot serve as that
 * source and is a {@link UsageError} rather than a silent fall-through to
 * input inference.
 */
export function loadConfigLinkageSource(
  configPath: string,
): ConfigLinkageSource | undefined {
  const result = readConfigLinkageSource(configPath);
  return result.status === "no-config-file"
    ? undefined
    : requireLinkageTerms(result, configPath);
}

function requireLinkageTerms(
  result: Exclude<ConfigLinkageSourceResult, { status: "no-config-file" }>,
  configPath: string,
): ConfigLinkageSource {
  if (result.status === "no-linkage-terms")
    throw configFileRefusal(
      configPath,
      "has no linkage_terms and cannot be used as the source for an " +
        "invitation; supply an input file or a configuration that defines " +
        "linkage terms",
    );
  const { linkageTerms, standardization } = result.source;
  refuseUnusable(configPath, { linkageTerms, standardization });
  return result.source;
}

/**
 * A field-delimiter choice as a message states it: the character in quotes,
 * escaped for the sink that shows it, or the word it is written as on a command
 * line and in a config -- `tab`, since a literal tab renders as blank space
 * where the operator reads it, and `detect`, which names no character at all.
 */
function csvDelimiterLabel(delimiter: string): string {
  if (delimiter === "\t") return "tab";
  if (delimiter === CSV_DELIMITER_DETECT) return CSV_DELIMITER_DETECT;
  return `"${sanitizeForDisplay(delimiter)}"`;
}

/**
 * What a configuration's recorded `csv_delimiter` does to every later run over
 * that file, as {@link csvDelimiterForRun}'s report states it: a character is
 * both read and written, while {@link CSV_DELIMITER_DETECT} is read by detection
 * and written as a comma -- the value @alcove/csv's `resultCsvDelimiter` resolves for
 * it.
 */
function recordedCsvDelimiterEffect(configured: string): string {
  return configured === CSV_DELIMITER_DETECT
    ? `follows the csv_delimiter (${CSV_DELIMITER_DETECT}) that file records: ` +
        "it takes the delimiter from the file itself and writes commas"
    : "reads and writes by the csv_delimiter " +
        `(${csvDelimiterLabel(configured)}) that file records`;
}

/**
 * The field delimiter one run reads its CSV by and writes its result with:
 * `--csv-delimiter` where the command line gives it, the configuration's
 * `csv_delimiter` otherwise -- the precedence every command that reads a CSV
 * applies.
 *
 * A flag naming something the configuration does not is reported where that
 * file governs later runs: it reads and writes every exchange run from it, so
 * an operator who meant to change those has a field to edit rather than a flag
 * to repeat. A flag naming what the file already records describes the run and
 * is not reported, and neither is one over a file recording no delimiter --
 * there is no recorded value for the run to disagree with, and a file recording
 * none reads and writes commas.
 *
 * `configPath` is the configuration this command read and leaves in place. A
 * caller whose configuration governs no later run -- one that writes the
 * delimiter this run used, or verifies files named on its own command line --
 * resolves the two values without this helper.
 */
export function csvDelimiterForRun(params: {
  configured: string | undefined;
  supplied: string | undefined;
  configPath: string;
  report: (message: string) => void;
}): string | undefined {
  const { configured, supplied, configPath, report } = params;
  if (supplied === undefined) return configured;
  if (configured !== undefined && configured !== supplied) {
    const named = redactAndRenderOperatorSuppliedText(
      operatorSuppliedText(configPath),
    );
    report(
      `--csv-delimiter ${csvDelimiterLabel(supplied)} applies to this run; ` +
        `every later exchange over ${named} ` +
        `${recordedCsvDelimiterEffect(configured)}. ` +
        `Edit csv_delimiter in ${named} to change it.`,
    );
  }
  return supplied;
}

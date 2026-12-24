import fs from "node:fs";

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
import { safeParseKeyStoreConfig } from "@alcove/core/config/keyStore";
import { safeParseLinkageTermsTheReaderWrote } from "@alcove/linkage-terms/linkageTermsSchema";
import { safeParseMetadataTheReaderWrote } from "@alcove/linkage-terms/metadata";
import {
  safeParsePartnerFingerprint,
  safeParsePartnerPredecessor,
  safeParseSigningConfig,
} from "@alcove/core/config/signing";
import { safeParseStandardizationTheReaderWrote } from "@alcove/linkage-terms/standardizationSchema";
import {
  CSV_DELIMITER_DETECT,
  csvDelimiterRefusal,
  isCsvDelimiterChoice,
  normalizeCsvDelimiter,
} from "@alcove/csv/csvDelimiter";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import { rawDecodeErrorDescription } from "@alcove/untrusted-text/describeDecodeError";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { parseSensitiveYaml, SensitiveYamlParseError } from "../sensitiveFile";

import {
  configFileLabel,
  configFileRefusal,
  editConfigInPlace,
  errnoClause,
} from "./persist";

// --- Config reader -----------------------------------------------------------

/**
 * Why {@link readConfigDocument} returned no document. A read failure keeps
 * the errno code alone, since the fs message repeats the path unmarked; a
 * parse failure keeps the chokepoint's refusal, which names the path and the
 * syntax error's position only.
 */
export type ConfigDocumentFailure =
  | { reason: "missing" }
  | { reason: "unreadable"; code: string | undefined }
  | { reason: "unparseable"; error: SensitiveYamlParseError };

/** How {@link readConfigDocument} treats a missing file and each failure. */
export interface ReadConfigDocumentOptions {
  /** A path with no file at it yields `undefined` or a refusal. */
  whenMissing: "absent" | "refuse";
  /**
   * The error each failure is raised as. Defaults to
   * {@link configDocumentRefusal}.
   */
  refusal?: (failure: ConfigDocumentFailure) => Error;
}

/**
 * Read the configuration file at `configPath` and parse its YAML through the
 * sensitive-file chokepoint, ahead of any schema: a parse can echo source
 * bytes (an inline credential), so only {@link parseSensitiveYaml} sees them.
 *
 * `undefined` only where no file exists and `whenMissing` is `"absent"`; an
 * empty document parses to `null`.
 */
export function readConfigDocument(
  configPath: string,
  options: ReadConfigDocumentOptions,
): unknown {
  const refuse = (failure: ConfigDocumentFailure): Error =>
    (options.refusal ?? configDocumentRefusal(configPath))(failure);
  let source: string;
  try {
    source = fs.readFileSync(configPath, "utf8");
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      if (options.whenMissing === "absent") return undefined;
      throw refuse({ reason: "missing" });
    }
    throw refuse({ reason: "unreadable", code });
  }
  try {
    return parseSensitiveYaml(source, configFileLabel(configPath));
  } catch (err) {
    if (!(err instanceof SensitiveYamlParseError)) throw err;
    throw refuse({ reason: "unparseable", error: err });
  }
}

/**
 * The {@link UsageError} for each {@link ConfigDocumentFailure} of the
 * configuration at `configPath`, the path marked as the operator's own; a
 * parse failure is the chokepoint's own refusal.
 */
function configDocumentRefusal(
  configPath: string,
): (failure: ConfigDocumentFailure) => Error {
  return (failure) => {
    switch (failure.reason) {
      case "missing":
        return configFileRefusal(configPath, "does not exist");
      case "unreadable":
        return configFileRefusal(
          configPath,
          `could not be read${errnoClause(failure.code)}`,
        );
      case "unparseable":
        return failure.error;
    }
  };
}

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
 * broken invitation source, while `receipt verify` reads the same file for its
 * `signing.partner_fingerprint` and proceeds without terms.
 */
export type ConfigLinkageSourceResult =
  | { status: "no-config-file" }
  | { status: "no-linkage-terms" }
  | { status: "loaded"; source: ConfigLinkageSource };

/**
 * One schema issue as it reaches a renderer here: Zod's own issue fields,
 * with the nested issues an `invalid_key` wrapper holds.
 */
export type SchemaIssue = {
  path?: ReadonlyArray<PropertyKey>;
  message?: string;
  code?: string;
  issues?: ReadonlyArray<{ message: string }>;
};

/**
 * One schema-issue path with each segment named as the CONFIG FILE spells it.
 * Every schema refusal this module renders -- one block's issues, or a whole
 * document's -- names its path through here.
 *
 * `keys` says how the document was parsed. A document parsed through
 * `camelizeKeys` (`camelized`) yields issue paths in camelCase while the file
 * writes snake_case, so each segment is put back through {@link snakeizeKey}.
 * A schema that parses the on-disk form directly (`as-written`) is named
 * verbatim.
 *
 * A camelized path STOPS at a `params` segment, naming the block rather than
 * the key inside it: that free-form record holds the author's own key, the
 * camelized form of two different on-disk spellings can collide, and the
 * schema's own refusals under it (`parse_date`'s `output_format`, `pad_left`'s
 * `length`) write the param into the message text in the file's spelling.
 */
function schemaIssuePathAsWritten(
  issuePath: ReadonlyArray<PropertyKey>,
  keys: "camelized" | "as-written",
): Array<string> {
  const paramsIndex = keys === "camelized" ? issuePath.indexOf("params") : -1;
  const path =
    paramsIndex >= 0 ? issuePath.slice(0, paramsIndex + 1) : issuePath;
  // A Zod issue path is PropertyKey[], and Array.join throws a TypeError on a
  // symbol segment where String() renders it, so this map is a guard rather
  // than a redundant coercion: an error-formatting path must not fail while
  // reporting.
  return path.map((segment) =>
    keys === "camelized" ? snakeizeKey(String(segment)) : String(segment),
  );
}

/**
 * What one schema issue says went wrong, for a renderer to put after the path.
 *
 * A refused record KEY arrives as Zod's `invalid_key` issue: its own message is
 * the wrapper text `Invalid key in record`, while what the key violated sits on
 * the issues nested under it. Those nested messages are returned in the
 * wrapper's place -- with the path cut at `params`, the reason is the only part
 * left to say what is wrong -- and they are the schema's own fixed literals,
 * naming no key.
 */
function schemaIssueReason(issue: SchemaIssue): string {
  const nested = issue.code === "invalid_key" ? (issue.issues ?? []) : [];
  return nested.length > 0
    ? nested.map((inner) => inner.message).join(", ")
    : (issue.message ?? "schema validation failed");
}

/**
 * One issue's path and reason as a renderer puts them side by side. A reason
 * that begins with the name of the field the path ends at (`sftp_relay must
 * start with wss://`, at `connection.sftp_relay`) is already naming that
 * field, so the path stops at the field's parent and the field is named once.
 */
function schemaIssueLocation(
  issue: SchemaIssue,
  keys: "camelized" | "as-written",
): { path: Array<string>; reason: string } {
  const path = schemaIssuePathAsWritten(issue.path ?? [], keys);
  const reason = schemaIssueReason(issue);
  const field = path[path.length - 1];
  const camelizedField = String((issue.path ?? [])[path.length - 1]);
  return field !== undefined &&
    (reason.startsWith(`${field} `) || reason.startsWith(`${camelizedField} `))
    ? { path: path.slice(0, -1), reason }
    : { path, reason };
}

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
 * A config file's schema failure rendered for the operator: the concise
 * `<path>: <reason>` one-liner {@link rawDecodeErrorDescription} composes, over
 * the path ({@link schemaIssuePathAsWritten}) and reason
 * ({@link schemaIssueReason}) a block's issues are rendered with, so the refusal
 * points at a line the operator can find in their own document
 * (docs/spec/EXCHANGE_FILE.md, "How a setting is named"). The exchange schema
 * validates the camelized shape, so its issues are named `camelized`.
 *
 * The composition stays with `rawDecodeErrorDescription` rather than with
 * {@link describeSchemaIssues}: it shows the first issue with a count of the
 * rest and bounds each path segment, the fit a whole-document refusal naming
 * every unread key needs.
 *
 * Composed RAW for interpolation into an `Error`, as the description it
 * delegates to is.
 */
export function describeConfigSchemaError(err: unknown): string {
  if (err === null || typeof err !== "object" || !("issues" in err))
    return rawDecodeErrorDescription(err);
  const { issues } = err as { issues?: Array<SchemaIssue> };
  if (!Array.isArray(issues) || issues.length === 0)
    return rawDecodeErrorDescription(err);
  return rawDecodeErrorDescription({
    issues: issues
      .map((issue) => schemaIssueLocation(issue, "camelized"))
      .map(({ path, reason }) => ({ path, message: reason })),
  });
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
 * their camelCase spelling.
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

/**
 * The connection block of the config at `configPath` when it declares
 * `channel: webrtc`, validated through the connection schema, or `undefined`
 * for any other channel or no block. No `@path` reference is resolved.
 *
 * A webrtc block that fails the schema is a {@link UsageError}: an invitation
 * minted without it would name no coordination server or relay while the
 * operator's file names both.
 */
export function loadConfigWebRTCConnection(
  configPath: string,
): WebRTCConnectionAwaitingAddress | undefined {
  const connection = configConnectionBlockFrom(
    readConfigDocument(configPath, { whenMissing: "refuse" }),
    configPath,
    (block) => block["channel"] === "webrtc",
  );
  return connection?.channel === "webrtc" ? connection : undefined;
}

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
   * rather than minting an invitation that names no server.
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
 */
export function readInviteConfigSource(
  configPath: string,
): InviteConfigSource | undefined {
  const raw = readConfigDocument(configPath, { whenMissing: "absent" });
  if (raw === undefined) return undefined;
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
  return result.data;
}

/**
 * The `signing` block of the config at `configPath`, validated through the
 * signing schema, or `undefined` where the config states none. A block that
 * fails the schema is a {@link UsageError}, as `alcove exchange` refuses it.
 */
export function loadConfigSigning(
  configPath: string,
): SigningConfig | undefined {
  return configSigningFrom(
    readConfigDocument(configPath, { whenMissing: "refuse" }),
    configPath,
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
 * {@link UsageError} {@link loadConfigSigning} throws for it.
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
 * the rules {@link loadConfigSigning} holds it to: a value that fails them,
 * null included, or the key written in both spellings, is the
 * {@link UsageError} that loader throws.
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
 * The `key_store` block of the config at `configPath`, validated through its
 * schema, or `undefined` where the config states none or no file is there. A
 * block that fails the schema is a {@link UsageError}, as the whole-file read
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
  const block = (raw as Record<string, unknown>)["key_store"];
  if (block === undefined) return undefined;
  const result = safeParseKeyStoreConfig(block);
  if (!result.success)
    throw configFileRefusal(
      configPath,
      "has an invalid key_store block: " +
        describeSchemaIssues(
          result.error.issues.map((issue) => ({
            ...issue,
            path: ["key_store", ...issue.path],
          })),
          "camelized",
        ),
    );
  return result.data;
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

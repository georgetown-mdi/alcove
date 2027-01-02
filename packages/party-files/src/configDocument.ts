import fs from "node:fs";

import { snakeizeKeyForDisplay } from "@alcove/document-schema/camelizeKeys";
import {
  parseSensitiveYaml,
  SensitiveYamlParseError,
} from "@alcove/document-schema/sensitiveFile";
import {
  keyNameForMessage,
  rawDecodeErrorDescription,
} from "@alcove/untrusted-text/describeDecodeError";
import { redactPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { configFileLabel, configFileRefusal } from "./configInPlaceEdit.ts";
import { errnoClause } from "./ownPathError.ts";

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
  const refuse = options.refusal ?? configDocumentRefusal(configPath);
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
  return parseConfigDocument(configPath, source, refuse);
}

/**
 * `source`, the text of the configuration file at `configPath`, parsed as
 * {@link readConfigDocument} parses it.
 */
export function parseConfigDocument(
  configPath: string,
  source: string,
  refusal: (failure: ConfigDocumentFailure) => Error,
): unknown {
  try {
    return parseSensitiveYaml(source, configFileLabel(configPath));
  } catch (err) {
    if (!(err instanceof SensitiveYamlParseError)) throw err;
    throw refusal({ reason: "unparseable", error: err });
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
          `could not be read${errnoClause(failure)}`,
        );
      case "unparseable":
        return failure.error;
    }
  };
}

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
 * writes snake_case, so each segment is put back through
 * {@link snakeizeKeyForDisplay}. A schema that parses the on-disk form directly
 * (`as-written`) keeps its spelling. Under either, a segment is cut after a
 * colon ({@link keyNameForMessage}), and one holding private key material is
 * redacted.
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
    keys === "camelized"
      ? snakeizeKeyForDisplay(String(segment))
      : redactPrivateKeyMaterial(keyNameForMessage(String(segment))),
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
export function schemaIssueLocation(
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

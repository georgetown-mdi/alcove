// Only `stringify` is imported from `yaml`: the raw parsers are ESLint-banned in
// the web app (they leak source into errors), so import routes through @alcove/document-schema's
// shared sensitive-file chokepoint instead. `stringify` has no such channel.
import { stringify as stringifyYaml } from "yaml";

import {
  parseSensitiveJson,
  parseSensitiveYaml,
} from "@alcove/document-schema/sensitiveFile";
import { JsonStructureBoundError } from "@alcove/untrusted-text/boundedJson";
import { safeParseLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { safeParseMetadata } from "@alcove/linkage-terms/metadata";
import { safeParseStandardizationTheReaderWrote } from "@alcove/linkage-terms/standardizationSchema";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import { snakeizeKeyForDisplay } from "@alcove/core/config/exchangeDocumentRefusal";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { ZodError } from "zod";

/**
 * The JSON/YAML authoring path for the expert linkage-terms editor: serialize
 * the authored terms to a portable document, and parse one back. Pure and
 * React-free, so the round-trip is the tested boundary.
 *
 * Export emits the snake_case on-disk form ({@link snakeizeKeys}), the same
 * shape `alcove.yaml` uses, and re-imports cleanly through
 * {@link safeParseLinkageTerms}. Import is the only path by which
 * authored-elsewhere terms reach the editor, and it is the single validation
 * source; there is no verbatim-embed path, by design.
 *
 * The raw parse goes through @alcove/document-schema's sensitive-file chokepoint
 * ({@link parseSensitiveJson} / {@link parseSensitiveYaml}), not a raw parser:
 * an imported document is untrusted free text that could hold a pasted
 * secret, and a raw parser leaks a span of source into its error message.
 */

/** A document format the editor can write. Import auto-detects, so it needs no
 * format argument; export must choose one. */
type LinkageTermsFormat = "json" | "yaml";

/**
 * Upper bound on an imported document, in characters (UTF-16 code units): a
 * hard ceiling applied before the JSON/YAML parse, so a pathological document
 * cannot drive the parser before the schema's own structural bounds can bite.
 * Generous on purpose -- the invitation token path caps at 64 KiB, and a
 * GUI-exported document holding every key, transform, and description is
 * still well under this -- and sized for an operator workstation. Tunable.
 */
export const MAX_IMPORT_CHARS = 1_000_000;

/** A successfully imported, validated set of linkage terms, with the
 * `standardization` block of the configuration that wrapped them where it
 * held one. */
interface LinkageTermsImportSuccess {
  success: true;
  terms: LinkageTerms;
  standardization?: Standardization;
}

/** Imported terms, with the `metadata` block of the configuration that
 * wrapped them where it held one. */
interface LinkageTermsDocumentImportSuccess {
  success: true;
  terms: LinkageTerms;
  metadata?: Metadata;
}

/** A rejected import, with a readable, value-free reason for the editor to show
 * inline. The message never echoes a parsed value (an imported document is
 * untrusted free text), consistent with the no-echo parse-error contract the
 * core schema's referential-integrity refines rely on. */
interface LinkageTermsImportFailure {
  success: false;
  error: string;
}

type LinkageTermsImportResult =
  LinkageTermsImportSuccess | LinkageTermsImportFailure;

type LinkageTermsDocumentImportResult =
  LinkageTermsDocumentImportSuccess | LinkageTermsImportFailure;

/**
 * Serialize linkage terms to a snake_case `format` document. JSON is pretty-
 * printed with a trailing newline; YAML is the library's block form. The keys are
 * snake_cased ({@link snakeizeKeys}) so the output matches the user-facing on-disk
 * form and re-imports through {@link importLinkageTerms} to equal terms.
 */
export function exportLinkageTerms(
  terms: LinkageTerms,
  format: LinkageTermsFormat,
): string {
  const snake = snakeizeKeys(terms);
  return format === "yaml"
    ? stringifyYaml(snake)
    : JSON.stringify(snake, null, 2) + "\n";
}

/**
 * The linkage-terms value inside a parsed document: the whole document when
 * it IS a terms document, or its `linkage_terms` block when it is an exchange
 * configuration wrapping one. Mirrors the CLI's `readConfigLinkageSource`
 * (both spellings), so a pasted `alcove.yaml` reads the same as
 * `--config-file`. A document holding no such key passes through unchanged.
 */
function linkageTermsWithin(raw: unknown): unknown {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const document = raw as Record<string, unknown>;
  const wrapped = document["linkage_terms"] ?? document["linkageTerms"];
  return wrapped ?? raw;
}

/**
 * Parse a JSON or YAML document into validated {@link LinkageTerms}, or
 * return a readable rejection. Accepts either an exported terms document or
 * an exchange configuration defining `linkage_terms` (see
 * {@link linkageTermsWithin}). Format is auto-detected: JSON first (stricter,
 * cheaper), then YAML. A document that is JSON over the bounded parser's key,
 * element or depth limits is refused rather than re-read as YAML, which has
 * none. Validated by {@link safeParseLinkageTerms}, which camelizes first, so
 * a document from {@link exportLinkageTerms} round-trips. Length-capped at
 * {@link MAX_IMPORT_CHARS} before either parse; YAML alias expansion is
 * bounded by the `maxAliasCount` that `parseSensitiveYaml` sets.
 *
 * A configuration's `standardization` block is returned beside the terms,
 * validated as the operator's own file, so the editor can load its cleaning
 * steps; an invalid block refuses the import rather than being left behind.
 */
export function importLinkageTerms(text: string): LinkageTermsImportResult {
  const document = readImportDocument(text);
  if (!document.success) return document;
  const parsed = safeParseLinkageTerms(linkageTermsWithin(document.raw));
  if (!parsed.success)
    return { success: false, error: readableTermsError(parsed.error) };

  const rawStandardization = configurationBlockWithin(
    document.raw,
    "standardization",
  );
  if (rawStandardization === undefined)
    return { success: true, terms: parsed.data };
  const standardization =
    safeParseStandardizationTheReaderWrote(rawStandardization);
  if (!standardization.success)
    return {
      success: false,
      error: readableStandardizationError(standardization.error),
    };
  return {
    success: true,
    terms: parsed.data,
    standardization: standardization.data,
  };
}

/**
 * {@link importLinkageTerms}, also returning the `metadata` block of an
 * exchange configuration that wraps the terms, validated by
 * {@link safeParseMetadata}: a receipt verifier needs it to state an unset
 * `payload.send` as the run stated it. A terms document, or a configuration
 * holding no such block, returns no metadata; an invalid block is refused.
 */
export function importLinkageTermsDocument(
  text: string,
): LinkageTermsDocumentImportResult {
  const document = readImportDocument(text);
  if (!document.success) return document;
  const raw = document.raw;

  const parsed = safeParseLinkageTerms(linkageTermsWithin(raw));
  if (!parsed.success)
    return { success: false, error: readableTermsError(parsed.error) };

  const rawMetadata = configurationBlockWithin(raw, "metadata");
  if (rawMetadata === undefined) return { success: true, terms: parsed.data };
  const metadata = safeParseMetadata(rawMetadata);
  if (!metadata.success)
    return {
      success: false,
      error:
        "The metadata block in this configuration is not valid. Check it " +
        "against the configuration the exchange ran with.",
    };
  return { success: true, terms: parsed.data, metadata: metadata.data };
}

/** The bounded JSON-then-YAML parse both imports share, refusing an oversize
 * or unparseable document with value-free copy. */
function readImportDocument(
  text: string,
): { success: true; raw: unknown } | LinkageTermsImportFailure {
  if (text.length > MAX_IMPORT_CHARS)
    return {
      success: false,
      error:
        "This document is too large to import. Linkage terms are far smaller " +
        "than this; check that you pasted the right file.",
    };

  // Each chokepoint throws a path-only UsageError on failure; discarded in
  // favor of our own value-free message below.
  const label = "the imported document";
  let raw: unknown;
  try {
    raw = parseSensitiveJson(text, label);
  } catch (err) {
    if (err instanceof Error && err.cause instanceof JsonStructureBoundError)
      return {
        success: false,
        error:
          "This document has more entries or deeper nesting than linkage " +
          "terms can hold; check that you pasted the right file.",
      };
    try {
      raw = parseSensitiveYaml(text, label);
    } catch {
      return {
        success: false,
        error:
          "This is not valid JSON or YAML. Check the document for a syntax " +
          "error and try again.",
      };
    }
  }
  return { success: true, raw };
}

/** A top-level block of an exchange configuration that wraps its terms in
 * `linkage_terms`; undefined for a bare terms document. */
function configurationBlockWithin(
  raw: unknown,
  block: "metadata" | "standardization",
): unknown {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw))
    return undefined;
  const document = raw as Record<string, unknown>;
  if (
    document["linkage_terms"] === undefined &&
    document["linkageTerms"] === undefined
  )
    return undefined;
  return document[block];
}

/**
 * Reduce a linkage-terms {@link ZodError} to one readable line that locates
 * the first problem without echoing any parsed value. Built-in Zod messages
 * can quote the offending value, so this never forwards `issue.message` for a
 * built-in code -- it maps the code to fixed copy and shows only the
 * structural `path`. The schema's own referential-integrity / dialect
 * refines (`custom` code) hold value-free static messages by design, so
 * those show verbatim. The whole line runs through
 * {@link sanitizeForDisplay} as a fallback.
 */
function readableTermsError(error: ZodError): string {
  if (error.issues.length === 0)
    return "The imported terms are not valid linkage terms.";
  return readableSchemaError(error, "The imported terms are not valid", []);
}

/** {@link readableTermsError} for a configuration's `standardization` block,
 * its path written from the block's own key. */
function readableStandardizationError(error: ZodError): string {
  const remedy = "Correct it, or paste the configuration without it.";
  if (error.issues.length === 0)
    return `The standardization block in this configuration is not valid. ${remedy}`;
  return `${readableSchemaError(
    error,
    "The standardization block in this configuration is not valid",
    ["standardization"],
  )} ${remedy}`;
}

/** The first issue of `error` as `<lead>: <path> <reason>.`, its path under
 * `root`; see {@link readableTermsError} for what it leaves out. */
function readableSchemaError(
  error: ZodError,
  lead: string,
  root: ReadonlyArray<string>,
): string {
  const issue = error.issues[0];

  // Locate the problem by its structural path (keys and array indices), never
  // a parsed value. A transform `params` record key is the author's own text
  // (`params` is a `z.record` over arbitrary keys), so the path is cut at
  // `params`. Where two spellings of one key collide, the path holds whatever
  // keys the text nests them under.
  //
  // Each segment is named in the snake_case the document writes it in:
  // {@link safeParseLinkageTerms} camelizes before validating, so an issue path
  // locates its field by the camelCase name, while the operator is reading the
  // file {@link exportLinkageTerms} wrote -- through {@link snakeizeKeys}, of
  // which {@link snakeizeKeyForDisplay} is the per-key half.
  const paramsIndex = issue.path.indexOf("params");
  const safePath = [
    ...root,
    ...(paramsIndex >= 0 ? issue.path.slice(0, paramsIndex + 1) : issue.path),
  ];
  const where =
    safePath.length > 0
      ? safePath
          .map((segment) => snakeizeKeyForDisplay(String(segment)))
          .join(".")
      : "the document";

  // Fixed, value-free phrasing per Zod code. `custom` is the schema's own refines
  // (static, value-free messages by design), so those are shown verbatim; every
  // other code gets fixed copy so a built-in message cannot leak a parsed value.
  const reason =
    issue.code === "custom"
      ? issue.message
      : issue.code === "invalid_type"
        ? "is missing or has the wrong type"
        : // `invalid_format` is Zod 4's code for a string-format failure (a
          // `.regex()` like the version field, or a `z.iso.date()` like a date);
          // its default message can quote the failing pattern, so map it to fixed
          // copy rather than forward issue.message.
          issue.code === "invalid_format"
          ? "is not in the expected format"
          : issue.code === "too_big" || issue.code === "too_small"
            ? "is out of the allowed range"
            : issue.code === "invalid_value" || issue.code === "invalid_union"
              ? "is not an allowed value"
              : "is not valid";

  const more =
    error.issues.length > 1
      ? ` (and ${error.issues.length - 1} more problem${error.issues.length - 1 === 1 ? "" : "s"})`
      : "";

  return sanitizeForDisplay(`${lead}: ${where} ${reason}.${more}`);
}

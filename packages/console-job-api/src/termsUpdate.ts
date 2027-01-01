/**
 * The wire shape of `POST /api/jobs/config/terms-update`, shared by the route
 * and the browser's client. Contract: docs/spec/SERVER_JOB_CONFIGURATION.md,
 * "Making a terms update".
 */

import {
  DEFAULT_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  TERMS_SUMMARY_PARTS,
  TERMS_SUMMARY_PART_MAX_LENGTH,
  termsSummaryFromUntrusted,
} from "@alcove/cli-contract";
import { MAX_ENCODED_TERMS_UPDATE_LENGTH } from "@alcove/exchange-file/termsUpdate";
import { MAX_PAYLOAD_ENTRIES } from "@alcove/linkage-terms/linkageTermsSchema";

import { isAdmissibleInputName } from "./workInputName.ts";

import type {
  ApplyDryRunOutput,
  TermsSummaryOutput,
} from "@alcove/cli-contract";
import type {
  PayloadColumnsChange,
  TermsDelta,
} from "@alcove/exchange/linkageTermsNegotiation";
import type { WorkingFolderFileStatus } from "./mountBrowsePurpose.ts";

/** An encoded terms update: unpadded base64url body and MAC, joined by a dot. */
const ENCODED_TERMS_UPDATE_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Whether `value` has the form of an encoded terms update within the library's
 * length bound. The MAC is checked by the partner who applies it. */
export function isEncodedTermsUpdate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_ENCODED_TERMS_UPDATE_LENGTH &&
    ENCODED_TERMS_UPDATE_PATTERN.test(value)
  );
}

/** What became of the file `alcove terms update` saves a made update to: its
 * `name` in the working folder where it was written, and where it was not,
 * nothing more; the command's warning says why. */
export type TermsUpdateFileAnswer =
  { name: string; written: true } | { written: false };

/**
 * The `200` answer:
 * - `made`: `alcove terms update` exited 0 and printed `update`; `file` is the
 *   file in the working folder it saved the update to, or that it saved
 *   none; `cliWarning`, where it warned, is its labelled stderr, raw as
 *   `cliMessage` is.
 * - `refused`: it exited non-zero; `cliMessage` is its labelled stderr tail,
 *   raw apart from control characters, or null where it wrote none.
 * - `configuration-changed`: `alcove.yaml` is not the file this console
 *   opened, or the console restarted since, so nothing ran.
 * - `timeout`: the console stopped a child that ran past its budget.
 * - `error`: the child could not run, or printed no update.
 */
export type JobTermsUpdateResponse =
  | {
      status: "made";
      update: string;
      file: TermsUpdateFileAnswer;
      cliWarning?: string;
    }
  | { status: "refused"; cliMessage: string | null }
  | { status: "configuration-changed" | "timeout" | "error" };

/** The reason a `409` names while an exchange is using the working folder's
 * files; a `409` with no body means another request is changing them. */
export const TERMS_UPDATE_EXCHANGE_RUNNING_REASON = "exchange-running";

/**
 * The longest update the console takes, pasted (in UTF-16 code units) or
 * read from a chosen file (in bytes): the longest text `alcove terms apply`
 * strips the whitespace from, twice an update's encoded length.
 */
export const MAX_TERMS_UPDATE_TEXT_LENGTH = 2 * MAX_ENCODED_TERMS_UPDATE_LENGTH;

/**
 * A terms update the operator gave the console to check: text they
 * `pasted`, as pasted, or the name of a `file` in the working folder they
 * chose, which the console reads once. The CLI checks the text either way.
 */
export type TermsUpdateSource =
  { kind: "pasted"; update: string } | { kind: "file"; name: string };

/**
 * The body of `POST /api/jobs/config/preview-terms`: `update`, the text the
 * operator pasted, or `updateFile`, the name of a file in the working
 * folder. Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "Previewing a pasted
 * terms update".
 */
export type JobTermsPreviewRequest =
  { update: string } | { updateFile: string };

/** `source` as a {@link JobTermsPreviewRequest} body. */
export function termsPreviewRequestOf(
  source: TermsUpdateSource,
): JobTermsPreviewRequest {
  return source.kind === "pasted"
    ? { update: source.update }
    : { updateFile: source.name };
}

/**
 * The {@link TermsUpdateSource} a {@link JobTermsPreviewRequest} body names,
 * or undefined where the body is not an object holding exactly one of its
 * two strings, or `updateFile` is not a single name without a leading dot.
 */
export function termsUpdateSourceOf(
  body: unknown,
): TermsUpdateSource | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return undefined;
  const keys = Object.keys(body);
  if (keys.length !== 1) return undefined;
  const value = (body as Record<string, unknown>)[keys[0]];
  if (typeof value !== "string") return undefined;
  if (keys[0] === "update") return { kind: "pasted", update: value };
  if (keys[0] === "updateFile" && isAdmissibleInputName(value))
    return { kind: "file", name: value };
  return undefined;
}

/** The length of a preview's `previewDigest`: a SHA-256 in lowercase hex. */
export const TERMS_PREVIEW_DIGEST_LENGTH = 64;

const TERMS_PREVIEW_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

/** Whether `value` is a preview's `previewDigest`: the SHA-256, in lowercase
 * hex, of the change list line `alcove terms apply --dry-run` printed. */
export function isTermsPreviewDigest(value: unknown): value is string {
  return typeof value === "string" && TERMS_PREVIEW_DIGEST_PATTERN.test(value);
}

/**
 * The body of `POST /api/jobs/config/apply-terms`: the text of the update a
 * preview listed, pasted or read from a chosen file, and that preview's
 * `previewDigest`, which the console's check just before the apply must
 * match. Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "Applying a pasted
 * terms update".
 */
export interface JobTermsApplyRequest {
  update: string;
  previewDigest: string;
}

/** The {@link JobTermsApplyRequest} a body states, or undefined where the
 * body is not an object holding exactly those two keys, a string and a
 * digest. */
export function termsApplyUpdateOf(
  body: unknown,
): JobTermsApplyRequest | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return undefined;
  const keys = Object.keys(body);
  if (
    keys.length !== 2 ||
    !keys.includes("update") ||
    !keys.includes("previewDigest")
  )
    return undefined;
  const { update, previewDigest } = body as Record<string, unknown>;
  return typeof update === "string" && isTermsPreviewDigest(previewDigest)
    ? { update, previewDigest }
    : undefined;
}

/** The statuses a preview of a chosen file has and a paste's never does:
 * the name holds no file the console offers in the working folder, one the
 * console may not read, or one longer than
 * {@link MAX_TERMS_UPDATE_TEXT_LENGTH}, so nothing ran. */
export type TermsUpdateFileStatus = WorkingFolderFileStatus;

/**
 * The `200` answer of `POST /api/jobs/config/apply-terms`:
 * - `applied`: `alcove terms apply` exited 0, having written `alcove.yaml`;
 *   `cliWarning`, where it warned, is its labelled stderr tail, raw as
 *   `cliMessage` is.
 * - `preview-changed`: the check just before the apply listed other changes
 *   than the preview whose digest the body sent, so nothing was applied;
 *   `changes`, `update`, `previewDigest` and `cliWarning` are that check's,
 *   as a `preview` answer of `POST /api/jobs/config/preview-terms` states
 *   them.
 * - `refused`: the check or the apply exited non-zero and changed nothing;
 *   `cliMessage` is its labelled stderr tail, raw apart from control
 *   characters, or null.
 * - `configuration-changed`, `timeout`, `error`: as for
 *   {@link JobTermsUpdateResponse}.
 */
export type JobTermsApplyResponse =
  | { status: "applied"; cliWarning?: string }
  | ({ status: "preview-changed" } & JobTermsListedPreview)
  | { status: "refused"; cliMessage: string | null }
  | { status: "configuration-changed" | "timeout" | "error" };

/**
 * A change list a check of an update answered: `changes`, as
 * {@link termsPreviewChanges} states it; `update`, the text checked;
 * `previewDigest`, which identifies the line the check printed
 * ({@link isTermsPreviewDigest}); and `cliWarning`, where the check warned,
 * its labelled stderr tail, raw as `cliMessage` is.
 */
export interface JobTermsListedPreview {
  changes: JobTermsPreviewChanges;
  update: string;
  previewDigest: string;
  cliWarning?: string;
}

/**
 * What `alcove terms apply --dry-run` says a terms update would change in the
 * configuration: `summary`, its sentences on the change, which the page shows
 * where the CLI printed them, and else `delta`, as a console run's terms change
 * is shown, and `stated`, the lines for what that comparison does not show.
 * Every string is the CLI's escaped text: printable ASCII, shown as text.
 */
export interface TermsUpdatePreview {
  delta: TermsDelta;
  stated: Array<string>;
  summary?: TermsSummaryOutput;
}

/** The longest escaped column name: the CLI's per-value display cap and the
 * truncation marker. */
const PREVIEW_NAME_MAX_LENGTH =
  DEFAULT_MAX_DISPLAY_LENGTH + DISPLAY_TRUNCATION_MARKER.length;

/** The longest diagnostic in `delta.otherTerms`: the CLI's warning cap and
 * the truncation marker. */
const PREVIEW_DIFFERENCE_MAX_LENGTH =
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH + DISPLAY_TRUNCATION_MARKER.length;

/** The longest line of `stated` holding a column name: its indent and the
 * name. */
const PREVIEW_NAME_LINE_MAX_LENGTH = 4 + PREVIEW_NAME_MAX_LENGTH;

/** The longest line of `stated`: a fixed label or sentence, with at most one
 * escaped name or the changed terms' names. */
const PREVIEW_STATED_LINE_MAX_LENGTH = 256 + PREVIEW_NAME_MAX_LENGTH;

/** The lines of `stated` naming no column: one per term heading and list
 * label, of which `alcove terms apply` writes at most nine. */
const PREVIEW_MAX_FIXED_LINES = 16;

/**
 * The most column names a preview shows, in `delta` and `stated` together:
 * each of the two directions shows the configuration's list and the
 * update's, either whole or as the names one adds and the other removes,
 * and the schema holds each list to {@link MAX_PAYLOAD_ENTRIES}.
 */
const PREVIEW_MAX_NAMES = 4 * MAX_PAYLOAD_ENTRIES;

/** The most diagnostics in `delta.otherTerms`: the library's comparison
 * composes at most one per check, and it makes fewer checks than this. */
const PREVIEW_MAX_DIFFERENCES = 64;

/** What a JSON string of `length` printable ASCII characters can take as an
 * array element: each character escaped to two, the quotes and a comma. */
function jsonStringElementLength(length: number): number {
  return 2 * length + 3;
}

/**
 * The cap on `alcove terms apply --dry-run`'s stdout, in code units: the
 * longest line it prints for any update and configuration the schema admits,
 * each string at its escaped maximum. Not smaller, so no preview is cut.
 */
export const MAX_TERMS_PREVIEW_STDOUT_LENGTH =
  1024 +
  PREVIEW_MAX_NAMES * jsonStringElementLength(PREVIEW_NAME_LINE_MAX_LENGTH) +
  PREVIEW_MAX_FIXED_LINES *
    jsonStringElementLength(PREVIEW_STATED_LINE_MAX_LENGTH) +
  PREVIEW_MAX_DIFFERENCES *
    jsonStringElementLength(PREVIEW_DIFFERENCE_MAX_LENGTH) +
  // The summary's parts, and `fieldWarnings`.
  (TERMS_SUMMARY_PARTS.length + 1) * TERMS_SUMMARY_PART_MAX_LENGTH;

/** The cap on a `POST /api/jobs/config/preview-terms` answer without the
 * CLI's warning, for which the page adds its own bound: the preview, which is
 * all printable ASCII, the update it checked, at six JSON bytes a code unit,
 * and the object around them. */
export const MAX_TERMS_PREVIEW_RESPONSE_BYTES =
  MAX_TERMS_PREVIEW_STDOUT_LENGTH + 6 * MAX_TERMS_UPDATE_TEXT_LENGTH + 1024;

const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/** `value` where it is a list of at most `maxEntries` printable ASCII strings
 * of at most `maxLength` characters each, else undefined. */
function escapedList(
  value: unknown,
  maxEntries: number,
  maxLength: number,
): Array<string> | undefined {
  if (!Array.isArray(value) || value.length > maxEntries) return undefined;
  const list: Array<string> = [];
  for (const entry of value) {
    if (
      typeof entry !== "string" ||
      entry.length > maxLength ||
      !PRINTABLE_ASCII.test(entry)
    )
      return undefined;
    list.push(entry);
  }
  return list;
}

function columnsChangeOf(value: unknown): PayloadColumnsChange | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { added, removed } = value as Record<string, unknown>;
  const addedNames = escapedList(
    added,
    PREVIEW_MAX_NAMES,
    PREVIEW_NAME_MAX_LENGTH,
  );
  const removedNames = escapedList(
    removed,
    PREVIEW_MAX_NAMES,
    PREVIEW_NAME_MAX_LENGTH,
  );
  return addedNames !== undefined && removedNames !== undefined
    ? { added: addedNames, removed: removedNames }
    : undefined;
}

/**
 * The {@link TermsUpdatePreview} `value` states, rebuilt from its known
 * fields only (`received`, `sent`, `partnerDeduplicate`, `otherTerms`,
 * `stated`, `summary`), or undefined where any part is not the shape and bound
 * the CLI prints, so a preview is never shown in part. Read by the server from the
 * CLI's line and by the page from the server's answer.
 */
export function termsUpdatePreviewOf(
  value: unknown,
): TermsUpdatePreview | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const source = value as Record<string, unknown>;
  const otherTerms = escapedList(
    source.otherTerms,
    PREVIEW_MAX_DIFFERENCES,
    PREVIEW_DIFFERENCE_MAX_LENGTH,
  );
  const stated = escapedList(
    source.stated,
    PREVIEW_MAX_NAMES + PREVIEW_MAX_FIXED_LINES,
    PREVIEW_STATED_LINE_MAX_LENGTH,
  );
  if (otherTerms === undefined || stated === undefined) return undefined;
  const received =
    source.received === undefined
      ? undefined
      : columnsChangeOf(source.received);
  const sent =
    source.sent === undefined ? undefined : columnsChangeOf(source.sent);
  if (
    (source.received !== undefined && received === undefined) ||
    (source.sent !== undefined && sent === undefined)
  )
    return undefined;
  const names =
    stated.length +
    (received?.added.length ?? 0) +
    (received?.removed.length ?? 0) +
    (sent?.added.length ?? 0) +
    (sent?.removed.length ?? 0);
  if (names > PREVIEW_MAX_NAMES + PREVIEW_MAX_FIXED_LINES) return undefined;
  let partnerDeduplicate: TermsDelta["partnerDeduplicate"];
  if (source.partnerDeduplicate !== undefined) {
    const { expected, presented } = (source.partnerDeduplicate ?? {}) as Record<
      string,
      unknown
    >;
    if (typeof expected !== "boolean" || typeof presented !== "boolean")
      return undefined;
    partnerDeduplicate = { expected, presented };
  }
  const summary =
    source.summary === undefined
      ? undefined
      : termsSummaryFromUntrusted(source.summary);
  if (source.summary !== undefined && summary === undefined) return undefined;
  return {
    delta: { received, sent, partnerDeduplicate, otherTerms },
    stated,
    ...(summary !== undefined ? { summary } : {}),
  };
}

/**
 * The `200` answer of `POST /api/jobs/config/preview-terms`:
 * - `preview`: `alcove terms apply --dry-run` exited 0 and printed what the
 *   update would change; `changes` is its `delta`'s fields, `stated` and
 *   `summary`, as the CLI printed them, and `update` is the text it checked,
 *   the pasted text or the chosen file's as read, which is what an apply of this list sends,
 *   with `previewDigest`; `cliWarning` is what the command warned of the
 *   update, as that every run under its terms would be refused. Nothing was
 *   written.
 * - `file-unavailable`, `file-unreadable`, `file-too-large`:
 *   {@link TermsUpdateFileStatus}.
 * - `refused`, `configuration-changed`, `timeout`, `error`: as for
 *   {@link JobTermsApplyResponse}.
 */
export type JobTermsPreviewResponse =
  | ({ status: "preview" } & JobTermsListedPreview)
  | { status: "refused"; cliMessage: string | null }
  | {
      status:
        TermsUpdateFileStatus | "configuration-changed" | "timeout" | "error";
    };

/** The `changes` of a `preview` answer: the fields `alcove terms apply
 * --dry-run` prints but its `version` and its `fieldWarnings`, which the
 * answer's `cliWarning` holds as far as it keeps the command's stderr, an
 * absent part left out. */
export type JobTermsPreviewChanges = Omit<
  ApplyDryRunOutput,
  "version" | "summary" | "fieldWarnings"
> &
  Partial<Pick<ApplyDryRunOutput, "summary">>;

/** `preview` as the `changes` of a {@link JobTermsPreviewResponse}. */
export function termsPreviewChanges(
  preview: TermsUpdatePreview,
): JobTermsPreviewChanges {
  const { received, sent, partnerDeduplicate, otherTerms } = preview.delta;
  return {
    ...(received !== undefined ? { received } : {}),
    ...(sent !== undefined ? { sent } : {}),
    ...(partnerDeduplicate !== undefined ? { partnerDeduplicate } : {}),
    otherTerms,
    stated: preview.stated,
    ...(preview.summary !== undefined ? { summary: preview.summary } : {}),
  };
}

/** A listed check of `update`, and what the CLI warned of it or null, as the
 * {@link JobTermsListedPreview} of an answer. */
export function termsListedPreview(
  listed: {
    preview: TermsUpdatePreview;
    update: string;
    previewDigest: string;
  },
  cliWarning: string | null,
): JobTermsListedPreview {
  return {
    changes: termsPreviewChanges(listed.preview),
    update: listed.update,
    previewDigest: listed.previewDigest,
    ...(cliWarning !== null ? { cliWarning } : {}),
  };
}

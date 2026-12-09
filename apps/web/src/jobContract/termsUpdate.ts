/**
 * The wire shape of `POST /api/jobs/config/terms-update`, shared by the route
 * and the browser's client. Contract: docs/spec/SERVER_JOB_API.md, "Making a
 * terms update".
 */

import {
  DEFAULT_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
  MAX_ENCODED_TERMS_UPDATE_LENGTH,
  MAX_PAYLOAD_ENTRIES,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "@alcove/core";

import type { PayloadColumnsChange, TermsDelta } from "@alcove/core";

/** An encoded terms update: unpadded base64url body and MAC, joined by a dot. */
const ENCODED_TERMS_UPDATE_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

/** Whether `value` has the form of an encoded terms update within core's
 * length bound. The MAC is checked by the partner who applies it. */
export function isEncodedTermsUpdate(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= MAX_ENCODED_TERMS_UPDATE_LENGTH &&
    ENCODED_TERMS_UPDATE_PATTERN.test(value)
  );
}

/**
 * The `200` answer:
 * - `made`: `alcove update` exited 0 and printed `update`; `cliWarning`, where
 *   it warned, is its labelled stderr, raw as `cliMessage` is.
 * - `refused`: it exited non-zero; `cliMessage` is its labelled stderr tail,
 *   raw apart from control characters, or null where it wrote none.
 * - `configuration-changed`: `alcove.yaml` is not the file this console
 *   opened, or the console restarted since, so nothing ran.
 * - `timeout`: the console stopped a child that ran past its budget.
 * - `error`: the child could not run, or printed no update.
 */
export type JobTermsUpdateResponse =
  | { status: "made"; update: string; cliWarning?: string }
  | { status: "refused"; cliMessage: string | null }
  | { status: "configuration-changed" | "timeout" | "error" };

/** The reason a `409` names while an exchange is using the working folder's
 * files; a `409` with no body means another request is changing them. */
export const TERMS_UPDATE_EXCHANGE_RUNNING_REASON = "exchange-running";

/**
 * The body of `POST /api/jobs/config/apply-terms`: the text the operator
 * pasted, as pasted. The CLI reads and checks it. Contract:
 * docs/spec/SERVER_JOB_API.md, "Applying a pasted terms update".
 */
export interface JobTermsApplyRequest {
  update: string;
}

/** The pasted text of a {@link JobTermsApplyRequest} body, or undefined where
 * the body is not an object holding exactly that one string. */
export function pastedTermsUpdateOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null || Array.isArray(body))
    return undefined;
  const keys = Object.keys(body);
  if (keys.length !== 1 || keys[0] !== "update") return undefined;
  const { update } = body as { update: unknown };
  return typeof update === "string" ? update : undefined;
}

/**
 * The `200` answer of `POST /api/jobs/config/apply-terms`:
 * - `applied`: `alcove apply` exited 0, having written `alcove.yaml`.
 * - `refused`: it exited non-zero and changed nothing; `cliMessage` is its
 *   labelled stderr tail, raw apart from control characters, or null.
 * - `configuration-changed`, `timeout`, `error`: as for
 *   {@link JobTermsUpdateResponse}.
 */
export type JobTermsApplyResponse =
  | { status: "applied" }
  | { status: "refused"; cliMessage: string | null }
  | { status: "configuration-changed" | "timeout" | "error" };

/**
 * What `alcove apply --dry-run` says a terms update would change in the
 * configuration: `delta`, as a console run's terms change is shown, and
 * `stated`, the lines for what that comparison does not show. Every string
 * is the CLI's escaped text: printable ASCII, shown as text.
 */
export interface TermsUpdatePreview {
  delta: TermsDelta;
  stated: Array<string>;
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
 * label, of which `alcove apply` writes at most nine. */
const PREVIEW_MAX_FIXED_LINES = 16;

/**
 * The most column names a preview shows, in `delta` and `stated` together:
 * each of the two directions shows the configuration's list and the
 * update's, either whole or as the names one adds and the other removes,
 * and the schema holds each list to {@link MAX_PAYLOAD_ENTRIES}.
 */
const PREVIEW_MAX_NAMES = 4 * MAX_PAYLOAD_ENTRIES;

/** The most diagnostics in `delta.otherTerms`: core's comparison composes at
 * most one per check, and it makes fewer checks than this. */
const PREVIEW_MAX_DIFFERENCES = 64;

/** What a JSON string of `length` printable ASCII characters can take as an
 * array element: each character escaped to two, the quotes and a comma. */
function jsonStringElementLength(length: number): number {
  return 2 * length + 3;
}

/**
 * The cap on `alcove apply --dry-run`'s stdout, in code units: the longest
 * line it prints for any update and configuration the schema admits, each
 * string at its escaped maximum. Not smaller, so no preview is cut.
 */
export const MAX_TERMS_PREVIEW_STDOUT_LENGTH =
  1024 +
  PREVIEW_MAX_NAMES * jsonStringElementLength(PREVIEW_NAME_LINE_MAX_LENGTH) +
  PREVIEW_MAX_FIXED_LINES *
    jsonStringElementLength(PREVIEW_STATED_LINE_MAX_LENGTH) +
  PREVIEW_MAX_DIFFERENCES *
    jsonStringElementLength(PREVIEW_DIFFERENCE_MAX_LENGTH);

/** The cap on a `POST /api/jobs/config/preview-terms` answer: the preview,
 * which is all printable ASCII, and the object around it. */
export const MAX_TERMS_PREVIEW_RESPONSE_BYTES =
  MAX_TERMS_PREVIEW_STDOUT_LENGTH + 1024;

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
 * `stated`), or undefined where any part is not the shape and bound the CLI
 * prints, so a preview is never shown in part. Read by the server from the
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
  return {
    delta: { received, sent, partnerDeduplicate, otherTerms },
    stated,
  };
}

/**
 * The `200` answer of `POST /api/jobs/config/preview-terms`:
 * - `preview`: `alcove apply --dry-run` exited 0 and printed what the update
 *   would change; `changes` is its `delta`'s fields and `stated`, as the CLI
 *   printed them. Nothing was written.
 * - `refused`, `configuration-changed`, `timeout`, `error`: as for
 *   {@link JobTermsApplyResponse}.
 */
export type JobTermsPreviewResponse =
  | { status: "preview"; changes: JobTermsPreviewChanges }
  | { status: "refused"; cliMessage: string | null }
  | { status: "configuration-changed" | "timeout" | "error" };

/** The `changes` of a `preview` answer: the fields `alcove apply --dry-run`
 * prints, an absent part left out. */
export interface JobTermsPreviewChanges {
  received?: PayloadColumnsChange;
  sent?: PayloadColumnsChange;
  partnerDeduplicate?: NonNullable<TermsDelta["partnerDeduplicate"]>;
  otherTerms: Array<string>;
  stated: Array<string>;
}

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
  };
}

import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

/** The names of the errors a browser gives where it could not read the bytes of
 * a chosen file, a parse fault having its own. A stream over a file that is gone
 * fails with a TypeError ("network error"). */
const UNREAD_FILE_ERRORS: ReadonlySet<string> = new Set([
  "NotAllowedError",
  "NotFoundError",
  "NotReadableError",
  "TypeError",
]);

/**
 * What to say of a chosen CSV file whose read failed: the parser's own message
 * for a fault in its content, and otherwise that the file may be gone, with
 * `remedy`.
 */
export function fileReadFailureMessage(
  error: unknown,
  remedy = "Choose it again.",
): string {
  return error instanceof Error && UNREAD_FILE_ERRORS.has(error.name)
    ? `The file may have been moved or deleted since you chose it. ${remedy}`
    : sanitizeErrorForDisplay(error);
}

// How a refusal tells a file that is not there from one that cannot be read.

import fs from "node:fs";
import path from "node:path";

import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

/** Whether anything is at `filePath`, a symbolic link to nothing included. */
export function somethingIsAt(filePath: string): boolean {
  try {
    fs.lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

/** Whether a failed read found no file, or no folder on the way to it. */
export function isMissing(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * The sentences for a file that is not there, naming `typed` as it was given.
 * Only where {@link somethingIsAt} found nothing.
 */
export function missingFileMessage(typed: string): MessageWithOperatorText {
  const file = operatorSuppliedText(typed);
  return path.basename(typed) === typed
    ? messageWithOperatorText`There is no file named ${file} in this folder. Check the name, then run again.`
    : messageWithOperatorText`There is no file at ${file}. Check the path, then run again.`;
}

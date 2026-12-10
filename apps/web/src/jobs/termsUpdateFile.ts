/**
 * The terms update files in the working folder: the one a made update is
 * written to, and the one the operator chooses for `alcove apply`, which the
 * console resolves to a path inside the folder and hands on unread.
 * Contract: docs/spec/SERVER_JOB_API.md, "Making a terms update" and
 * "Applying a pasted terms update".
 */

import fs from "node:fs";
import path from "node:path";

import { isAdmissibleInputName } from "@jobContract/workInputName";

import { MAX_TERMS_PROPOSAL_FILE_BYTES } from "./termsProposal";
import { createOwnerOnly } from "./workingFolderExchangeFiles";
import { isConsoleOwnedFolderName } from "./consoleOwnedFiles";
import { resolveMountFile } from "./mountBrowse";

import type {
  TermsUpdateFileAnswer,
  TermsUpdateFileStatus,
  TermsUpdateFileWriteFailure,
} from "@jobContract/termsUpdate";

/** `at` in UTC as `YYYYMMDDTHHMMSSZ`. */
function compactUtcTime(at: Date): string {
  return `${at.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
}

/** The name a terms update made at `at` is written to. */
export function termsUpdateFileName(at: Date): string {
  return `terms-update-${compactUtcTime(at)}.txt`;
}

/** Why a write failed, by its error code. */
function writeFailureOf(error: unknown): TermsUpdateFileWriteFailure {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "EEXIST") return "exists";
  if (code === "EACCES" || code === "EPERM" || code === "EROFS")
    return "not-permitted";
  if (code === "ENOSPC" || code === "EDQUOT") return "no-space";
  return "failed";
}

/**
 * Write `update`, and nothing else, to a new owner-only file in `dataRoot`
 * named for `at` ({@link termsUpdateFileName}). The file is created only
 * where nothing is at the name, so a second update made within the same
 * second is not written and answers `exists`.
 */
export function writeTermsUpdateFile(
  dataRoot: string,
  update: string,
  at: Date,
): TermsUpdateFileAnswer {
  const name = termsUpdateFileName(at);
  try {
    createOwnerOnly(path.join(dataRoot, name), Buffer.from(update, "utf8"));
  } catch (error) {
    return { name, written: false, reason: writeFailureOf(error) };
  }
  return { name, written: true };
}

/** Whether `name`, a top-level entry of the working folder, is one a terms
 * update may be chosen from: no dot-prefixed name and none of the console's
 * own. */
export function isTermsUpdateFileChoice(name: string): boolean {
  return isAdmissibleInputName(name) && !isConsoleOwnedFolderName(name);
}

/**
 * The path `alcove apply` is given for the file `name` the operator chose in
 * `dataRoot`: its real path, confined to the folder. `file-unavailable`
 * where the name is not one {@link isTermsUpdateFileChoice} admits or holds
 * no regular file in the folder, a link out of it included, and
 * `file-too-large` where the file is larger than an update can be. No byte of
 * the file is read.
 */
export function resolveTermsUpdateFile(
  dataRoot: string,
  name: string,
): { kind: "file"; path: string } | { kind: TermsUpdateFileStatus } {
  if (!isTermsUpdateFileChoice(name)) return { kind: "file-unavailable" };
  const resolved = resolveMountFile(dataRoot, [name]);
  if (resolved === null) return { kind: "file-unavailable" };
  let size: number;
  try {
    size = fs.statSync(resolved.absolutePath).size;
  } catch {
    return { kind: "file-unavailable" };
  }
  if (size > MAX_TERMS_PROPOSAL_FILE_BYTES) return { kind: "file-too-large" };
  return { kind: "file", path: resolved.absolutePath };
}

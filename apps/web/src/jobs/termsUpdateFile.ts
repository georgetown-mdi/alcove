/**
 * The terms update file the operator chooses in the working folder for
 * `alcove apply`, whose text the console reads once, inside the folder, for
 * the preview to check. Contract: docs/spec/SERVER_JOB_API.md, "Previewing a
 * pasted terms update".
 */

import fs from "node:fs";
import path from "node:path";

import { MAX_TERMS_UPDATE_TEXT_LENGTH } from "@jobContract/termsUpdate";
import { isAdmissibleInputName } from "@jobContract/workInputName";

import { isConsoleOwnedFolderName } from "./consoleOwnedFiles";
import { readBoundedMountedBytes } from "./boundedMountedFile";
import { resolveMountFile } from "./mountBrowse";

import type { TermsUpdateFileStatus } from "@jobContract/termsUpdate";

/** Whether `name`, a top-level entry of the working folder, is one a terms
 * update may be chosen from: no dot-prefixed name and none of the console's
 * own. */
export function isTermsUpdateFileChoice(name: string): boolean {
  return isAdmissibleInputName(name) && !isConsoleOwnedFolderName(name);
}

/**
 * The real path of the file `name` the operator chose in `dataRoot`, or
 * `file-unavailable` unless both the name and the real path's base name are
 * ones {@link isTermsUpdateFileChoice} admits and the real path is a regular
 * file directly in the folder's real path. A link is followed, so a link to
 * a console-owned file, a dot-prefixed file, a file in a subfolder or one
 * outside the folder is unavailable. No byte of the file is read.
 */
export function resolveTermsUpdateFile(
  dataRoot: string,
  name: string,
): { kind: "file"; path: string } | { kind: "file-unavailable" } {
  if (!isTermsUpdateFileChoice(name)) return { kind: "file-unavailable" };
  const resolved = resolveMountFile(dataRoot, [name]);
  if (resolved === null) return { kind: "file-unavailable" };
  let realRoot: string;
  try {
    realRoot = fs.realpathSync(dataRoot);
  } catch {
    return { kind: "file-unavailable" };
  }
  const realPath = resolved.absolutePath;
  return path.dirname(realPath) === realRoot &&
    isTermsUpdateFileChoice(path.basename(realPath))
    ? { kind: "file", path: realPath }
    : { kind: "file-unavailable" };
}

/**
 * The text of the file `name` the operator chose in `dataRoot`
 * ({@link resolveTermsUpdateFile}), read once through one descriptor under
 * {@link MAX_TERMS_UPDATE_TEXT_LENGTH} bytes, the bound a pasted update is
 * taken under: `file-too-large` past it, `file-unavailable` where the name
 * holds no file the console offers or the file is gone by the read, and
 * `file-unreadable` where the file is there but the read fails, as it does
 * for a file the console may not read.
 */
export function readTermsUpdateFile(
  dataRoot: string,
  name: string,
): { kind: "text"; update: string } | { kind: TermsUpdateFileStatus } {
  const resolved = resolveTermsUpdateFile(dataRoot, name);
  if (resolved.kind !== "file") return resolved;
  const read = readBoundedMountedBytes(
    resolved.path,
    MAX_TERMS_UPDATE_TEXT_LENGTH,
    { followLink: false },
  );
  if (read.outcome === "over-large") return { kind: "file-too-large" };
  if (read.outcome === "absent") return { kind: "file-unavailable" };
  if (read.outcome === "unreadable") return { kind: "file-unreadable" };
  return { kind: "text", update: read.bytes.toString("utf8") };
}

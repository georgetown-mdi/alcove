/**
 * A file the operator chooses at the top of the working folder -- a partner's
 * terms update or invitation -- whose text the console reads once, inside the
 * folder. Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "Previewing a pasted
 * terms update" and "Reading an invitation file".
 */

import fs from "node:fs";
import path from "node:path";

import { isAdmissibleInputName } from "@alcove/console-job-api/workInputName";

import { isConsoleOwnedFolderName, isRunOutputName } from "./consoleOwnedFiles";
import { readBoundedMountedBytes } from "./boundedMountedFile";
import { resolveMountFile } from "./mountBrowse";
import { signingIdentityEntryTest } from "./signingIdentity";

import type { WorkingFolderFileStatus } from "@alcove/console-job-api/mountBrowsePurpose";

/** Whether `name`, a top-level entry of the working folder, is one the
 * operator may choose: no dot-prefixed name, none of the console's own, and
 * none a run writes its output under. */
export function isWorkingFolderFileChoice(name: string): boolean {
  return (
    isAdmissibleInputName(name) &&
    !isConsoleOwnedFolderName(name) &&
    !isRunOutputName(name)
  );
}

/**
 * The real path of the file `name` the operator chose in `dataRoot`, or
 * `file-unavailable` unless both the name and the real path's base name are
 * ones {@link isWorkingFolderFileChoice} admits and the real path is a
 * regular file directly in the folder's real path. A link is followed, so a
 * link to a console-owned file, a dot-prefixed file, a file in a subfolder or
 * one outside the folder is unavailable. So is a signing identity of this party
 * ({@link signingIdentityEntryTest}, which a caller asking of many names passes
 * once as `isSigningIdentity`). The chosen file is not read as text here.
 */
export function resolveWorkingFolderFileChoice(
  dataRoot: string,
  name: string,
  isSigningIdentity: (name: string) => boolean = signingIdentityEntryTest(
    dataRoot,
    dataRoot,
  ),
): { kind: "file"; path: string } | { kind: "file-unavailable" } {
  if (!isWorkingFolderFileChoice(name) || isSigningIdentity(name))
    return { kind: "file-unavailable" };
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
    isWorkingFolderFileChoice(path.basename(realPath))
    ? { kind: "file", path: realPath }
    : { kind: "file-unavailable" };
}

/**
 * The text of the file `name` the operator chose in `dataRoot`
 * ({@link resolveWorkingFolderFileChoice}), read once through one descriptor
 * under `maxBytes`: `file-too-large` past it, `file-unavailable` where the
 * name holds no file the console offers or the file is gone by the read, and
 * `file-unreadable` where the file is there but the read fails, as it does
 * for a file the console may not read.
 */
export function readWorkingFolderFileChoice(
  dataRoot: string,
  name: string,
  maxBytes: number,
): { kind: "text"; contents: string } | { kind: WorkingFolderFileStatus } {
  const resolved = resolveWorkingFolderFileChoice(dataRoot, name);
  if (resolved.kind !== "file") return resolved;
  const read = readBoundedMountedBytes(resolved.path, maxBytes, {
    followLink: false,
  });
  if (read.outcome === "over-large") return { kind: "file-too-large" };
  if (read.outcome === "absent") return { kind: "file-unavailable" };
  if (read.outcome === "unreadable") return { kind: "file-unreadable" };
  return { kind: "text", contents: read.bytes.toString("utf8") };
}

import fs from "node:fs";
import path from "node:path";

import { anchoredPath } from "@alcove/cli-contract/config-paths";

/**
 * `filePath` made absolute as the operating system reads it. Off Windows a
 * `..` is left in place, since the system follows a link before it applies
 * one; Windows applies it to the text first.
 */
export function pathForSystem(filePath: string): string {
  return process.platform === "win32"
    ? path.resolve(filePath)
    : anchoredPath(filePath);
}

/**
 * The real path of what `filePath` opens, its links followed; throws where the
 * system cannot reach it. Off Windows this must be `realpathSync.native`:
 * before Node 26.14, `realpathSync` applies a `..` to the text first.
 */
export function systemRealPath(filePath: string): string {
  return process.platform === "win32"
    ? fs.realpathSync(path.resolve(filePath))
    : fs.realpathSync.native(filePath);
}

/** {@link systemRealPath} of `filePath`, or `filePath` itself where the system
 * cannot reach it: the file a write that follows links names. */
export function resolvedPath(filePath: string): string {
  try {
    return systemRealPath(filePath);
  } catch {
    return filePath;
  }
}

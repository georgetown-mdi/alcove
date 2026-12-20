import { execFileSync } from "node:child_process";
import fs from "node:fs";

import { currentWindowsUser } from "./windowsAcl";

/**
 * Take the current user's ability to read `target`, a file or a folder, away:
 * the POSIX mode bits off Windows, and on it a deny entry for reading the data
 * or listing the folder, since a numeric `chmod` there takes no read away.
 *
 * @internal test-only helper
 */
export function denyReads(target: string): void {
  if (process.platform !== "win32") {
    fs.chmodSync(target, 0o000);
    return;
  }
  execFileSync("icacls", [target, "/deny", `${currentWindowsUser()}:(RD)`], {
    stdio: "ignore",
  });
}

/**
 * Undo {@link denyReads}, so `target` can be removed with the rest of a test's
 * temporary tree.
 *
 * @internal test-only helper
 */
export function restoreReads(target: string): void {
  if (process.platform !== "win32") {
    fs.chmodSync(target, 0o700);
    return;
  }
  execFileSync("icacls", [target, "/remove:d", currentWindowsUser()], {
    stdio: "ignore",
  });
}

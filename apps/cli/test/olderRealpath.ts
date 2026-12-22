import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

/**
 * Give `fs.realpathSync` the reading Node 26.0 to 26.13 gave it, a `..`
 * applied to the text before any link is followed, in the path and in the
 * target of a link at its end, so a test of a `link/..` path fails on every
 * Node version where the code under test calls it. `realpathSync.native` is
 * left as it is. Returns the undo.
 *
 * @internal test-only helper
 */
export function useOlderRealpathSync(): () => void {
  const current = fs.realpathSync;
  const readAsText = (target: fs.PathLike): string => {
    const absolute = path.resolve(String(target));
    let followed = absolute;
    try {
      followed = path.resolve(
        path.dirname(absolute),
        fs.readlinkSync(absolute),
      );
    } catch {
      // Not a link.
    }
    return current(followed);
  };
  const older = Object.assign(readAsText, {
    native: current.native,
  }) as typeof fs.realpathSync;
  fs.realpathSync = older;
  syncBuiltinESMExports();
  return () => {
    fs.realpathSync = current;
    syncBuiltinESMExports();
  };
}

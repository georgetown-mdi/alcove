import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

/**
 * This thread's garbage collection function, exposed at runtime where the
 * process was started without `--expose-gc`, and set as the global `gc`.
 */
export function exposeGc(): () => void {
  // Through unknown so `gc` is a plain optional function here rather than
  // intersecting with globalThis's own GCFunction typing (which rejects the
  // () => void assignment below).
  const globalWithGc = globalThis as unknown as { gc?: () => void };
  if (typeof globalWithGc.gc !== "function") {
    setFlagsFromString("--expose-gc");
    globalWithGc.gc = runInNewContext("gc") as () => void;
  }
  return globalWithGc.gc;
}

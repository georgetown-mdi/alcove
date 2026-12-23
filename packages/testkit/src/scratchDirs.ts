import fs from "node:fs";
import path from "node:path";

/** A throwaway data-root directory path unique per call (not created here). */
export function tempDataRoot(label: string): string {
  return path.join(
    process.env.TMPDIR ?? "/tmp",
    `alcove-jobs-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  );
}

/**
 * Tracks scratch directories created for one test file so each can be removed
 * once its test finishes. Returns the `scratchDir` helper to call per test and
 * the `cleanup` function to register on `afterEach`, kept separate from that
 * registration: a shared util that registers a vitest hook at import time is a
 * hidden side effect.
 */
export function trackScratchDirs(): {
  scratchDir: (label: string) => string;
  cleanup: () => void;
} {
  const dirs: Array<string> = [];
  return {
    scratchDir(label: string): string {
      const dir = tempDataRoot(label);
      fs.mkdirSync(dir, { recursive: true });
      dirs.push(dir);
      return dir;
    },
    cleanup(): void {
      for (const dir of dirs.splice(0)) {
        // A test may leave its directory read-only, which would block removal.
        try {
          fs.chmodSync(dir, 0o700);
        } catch {
          // Best effort: the directory may be gone, and the removal below is forced.
        }
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}

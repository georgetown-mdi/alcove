import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { expect, test } from "vitest";

import { shardStalledError } from "@alcove/core/psi/shardedPsiEngine";

const PROBE = fileURLToPath(
  new URL("./hungPsiWorker.probe.ts", import.meta.url),
);
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const NATIVE_CALL_S = 45;
const PROGRESS_TIMEOUT_MS = 1_000;

// `process.exit` waits for a worker thread inside a native call, so the
// process has to end by another route to keep its exit code.
test.skipIf(process.platform === "win32")(
  "a run whose worker hangs in a native call exits 69 while the call still runs",
  { timeout: (NATIVE_CALL_S + 15) * 1000 },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "alcove-hung-worker-"));
    const entry = join(dir, "worker.cjs");
    writeFileSync(
      entry,
      `const { parentPort } = require("node:worker_threads");
parentPort.on("message", () =>
  require("node:child_process").spawnSync("sleep", ["${NATIVE_CALL_S}"], {
    stdio: "ignore",
  }),
);
`,
    );
    try {
      const startedAt = Date.now();
      const { status, signal, stdout, stderr } = spawnSync(
        process.execPath,
        ["--import", TSX, PROBE, entry, String(PROGRESS_TIMEOUT_MS)],
        { encoding: "utf8" },
      );
      expect({ status, signal }).toEqual({ status: 69, signal: null });
      expect(Date.now() - startedAt).toBeLessThan((NATIVE_CALL_S - 10) * 1000);
      expect(stdout).toContain(shardStalledError(PROGRESS_TIMEOUT_MS).message);
      expect(stderr).toContain("Alcove ended this run with exit status 69");
      expect(stderr).not.toContain("Warning");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

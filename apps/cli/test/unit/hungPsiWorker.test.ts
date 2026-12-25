import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { STOP_ON_STDIN_END_VARIABLE } from "@alcove/cli-contract";
import { shardStalledError } from "@alcove/core/psi/shardedPsiEngine";

import { PSI_WORKER_EXIT_WAIT_NOTICE } from "../../src/psiWorkerHost";

const PROBE = fileURLToPath(
  new URL("./hungPsiWorker.probe.ts", import.meta.url),
);
const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const EXIT_GATE = new URL("../../src/util/exitGate.ts", import.meta.url).href;
const NATIVE_CALL_S = 45;
const TEST_TIMEOUT_MS = (NATIVE_CALL_S + 15) * 1000;
const NEVER_MS = 600_000;
const STALL_MS = 1_000;
const WAIT = { timeout: 30_000, interval: 20 };
// Well under the native call, and over a slow machine's start of Node.
const AT_ONCE_MS = 15_000;
// One native call that starts no process and outlasts every test.
const ENDLESS_NATIVE_CALL =
  'require("node:crypto").pbkdf2Sync("x", "y", 2 ** 31 - 1, 64, "sha512");';

let dir: string;
let entry: string;
let endlessEntry: string;
let timerPreload: string;
let oncePreload: string;
let refusedReplacement: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "alcove-hung-worker-"));
  entry = join(dir, "worker.cjs");
  writeFileSync(
    entry,
    `const { parentPort } = require("node:worker_threads");
parentPort.on("message", ({ id }) => {
  parentPort.postMessage({ id, processed: 0 });
  require("node:child_process").spawnSync("sleep", ["${NATIVE_CALL_S}"], {
    stdio: "ignore",
  });
});
`,
  );
  endlessEntry = join(dir, "endless.cjs");
  writeFileSync(
    endlessEntry,
    `const { parentPort } = require("node:worker_threads");
parentPort.on("message", ({ id }) => {
  parentPort.postMessage({ id, processed: 0 });
  ${ENDLESS_NATIVE_CALL}
});
`,
  );
  timerPreload = join(dir, "timer.cjs");
  writeFileSync(timerPreload, "setInterval(() => {}, 1_000);\n");
  // The replacement keeps the process id, so a second load there throws.
  oncePreload = join(dir, "once.cjs");
  writeFileSync(
    oncePreload,
    `const { existsSync, writeFileSync } = require("node:fs");
if (require("node:worker_threads").isMainThread) {
  const loaded = ${JSON.stringify(join(dir, "loaded-"))} + process.pid;
  if (existsSync(loaded)) throw new Error("loaded twice");
  writeFileSync(loaded, "");
}
`,
  );
  // Run by Node alone: tsx starts a child process, which Node's permission
  // model refuses here as it refuses the replacement. The worker's native call
  // is therefore one that starts none.
  refusedReplacement = join(dir, "refused.mjs");
  writeFileSync(
    refusedReplacement,
    `import { Worker } from "node:worker_threads";
import { endProcess, noteWorkerThreads } from ${JSON.stringify(EXIT_GATE)};

noteWorkerThreads({ busy: () => true, stalled: () => false });
const worker = new Worker(
  \`const { parentPort } = require("node:worker_threads");
  parentPort.postMessage("busy");
  ${ENDLESS_NATIVE_CALL}\`,
  { eval: true },
);
worker.once("message", () =>
  setTimeout(() => {
    try {
      process.execve(process.execPath, [process.execPath, "-e", ""]);
    } catch (error) {
      console.log(error.code);
    }
    endProcess(69);
  }, 500),
);
`,
  );
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

interface Probe {
  child: ChildProcess;
  output: { stdout: string; stderr: string };
  ended: Promise<{ status: number | null; signal: string | null }>;
}

function startProbe(
  progressTimeoutMs: number,
  gateMs: number,
  nodeOptions?: string,
): Probe {
  return startNode(
    ["--import", TSX, PROBE, entry, String(progressTimeoutMs), String(gateMs)],
    nodeOptions,
  );
}

function startNode(args: ReadonlyArray<string>, nodeOptions?: string): Probe {
  return start(process.execPath, args, nodeOptions);
}

function start(
  command: string,
  args: ReadonlyArray<string>,
  nodeOptions?: string,
): Probe {
  const child = spawn(command, args, {
    env: {
      ...process.env,
      [STOP_ON_STDIN_END_VARIABLE]: "1",
      ...(nodeOptions === undefined ? {} : { NODE_OPTIONS: nodeOptions }),
    },
  });
  const output = { stdout: "", stderr: "" };
  child.stdout.on("data", (chunk: Buffer) => (output.stdout += String(chunk)));
  child.stderr.on("data", (chunk: Buffer) => (output.stderr += String(chunk)));
  const ended = once(child, "exit").then(([status, signal]) => ({
    status: status as number | null,
    signal: signal as string | null,
  }));
  return { child, output, ended };
}

// How `probe` ended, or `undefined` once it has outlasted an exit at once.
const endOf = (
  probe: Probe,
): Promise<{ status: number | null; signal: string | null } | undefined> =>
  Promise.race([
    probe.ended,
    new Promise<undefined>((resolve) => {
      setTimeout(resolve, AT_ONCE_MS, undefined).unref();
    }),
  ]);

const printed = (probe: Probe, text: string): Promise<void> =>
  vi.waitFor(() => expect(probe.output.stdout).toContain(text), WAIT);

// `process.exit` waits for a worker thread inside a native call, so each of
// these ends would otherwise come only when the call does.
describe.skipIf(process.platform === "win32")(
  "a process whose PSI worker hangs in a native call",
  { timeout: TEST_TIMEOUT_MS },
  () => {
    const stalled = shardStalledError(STALL_MS).message;

    test("exits 69 once the worker stalls, printing no held-open notice", async () => {
      const probe = startProbe(STALL_MS, 100);
      await printed(probe, stalled);
      const stalledAt = Date.now();
      expect(await probe.ended).toEqual({ status: 69, signal: null });
      expect(Date.now() - stalledAt).toBeLessThan(AT_ONCE_MS);
      expect(probe.output.stderr).toBe("");
    });

    test.each([
      ["holds a timer", () => timerPreload],
      ["throws on a second load", () => oncePreload],
    ])(
      "exits 69 where NODE_OPTIONS preloads a module that %s",
      async (_, preload) => {
        const probe = startProbe(STALL_MS, 100, `--require ${preload()}`);
        try {
          await printed(probe, stalled);
          const stalledAt = Date.now();
          expect(await endOf(probe)).toEqual({ status: 69, signal: null });
          expect(Date.now() - stalledAt).toBeLessThan(AT_ONCE_MS);
        } finally {
          probe.child.kill("SIGKILL");
        }
      },
    );

    test("kills itself where Node refuses to replace the process", async () => {
      const probe = startNode(
        [refusedReplacement],
        "--permission --allow-fs-read=* --allow-worker",
      );
      try {
        await printed(probe, "ERR_ACCESS_DENIED");
        const refusedAt = Date.now();
        expect(await endOf(probe)).toEqual({ status: null, signal: "SIGKILL" });
        expect(Date.now() - refusedAt).toBeLessThan(AT_ONCE_MS);
      } finally {
        probe.child.kill("SIGKILL");
      }
    });

    test.each([
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ] as const)(
      "waits on the first %s and exits %i at once on the second, before the worker stalls",
      async (signal, status) => {
        const probe = startProbe(NEVER_MS, NEVER_MS);
        await printed(probe, "BUSY");
        probe.child.kill(signal);
        await printed(probe, PSI_WORKER_EXIT_WAIT_NOTICE);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        expect(probe.child.exitCode).toBeNull();

        const signalledAt = performance.now();
        probe.child.kill(signal);
        expect(await probe.ended).toEqual({ status, signal: null });
        expect(performance.now() - signalledAt).toBeLessThan(AT_ONCE_MS);
        expect(probe.output.stderr).toBe("");
      },
    );

    test("exits 130 at once when its standard input closes after the stall", async () => {
      const probe = startProbe(STALL_MS, NEVER_MS);
      await printed(probe, stalled);
      const closedAt = Date.now();
      probe.child.stdin!.end();
      expect(await probe.ended).toEqual({ status: 130, signal: null });
      expect(Date.now() - closedAt).toBeLessThan(AT_ONCE_MS);
    });
  },
);

// Windows has no replacement for a process, so the CLI ends itself there.
describe.runIf(process.platform === "win32")(
  "a process on Windows whose PSI worker hangs in a native call",
  { timeout: TEST_TIMEOUT_MS },
  () => {
    const stalled = shardStalledError(STALL_MS).message;
    let firstStatus: number | null | undefined;

    const loads = (): string[] =>
      readdirSync(dir).filter((name) => name.startsWith("loaded-"));

    beforeEach(() => {
      for (const name of loads()) rmSync(join(dir, name));
    });

    // Written to the descriptor: Vitest prints no console line of a test that
    // passes.
    const report = (facts: Record<string, unknown>): void => {
      writeSync(1, `\nstuck PSI worker on Windows: ${JSON.stringify(facts)}\n`);
    };

    test.each([
      { when: "it stalls", own: 69, stallMs: STALL_MS },
      { when: "it stalls, a second time", own: 69, stallMs: STALL_MS },
      {
        when: "its standard input closes after the stall",
        own: 130,
        stallMs: STALL_MS,
      },
      {
        when: "its standard input closes with no stall",
        own: 143,
        stallMs: NEVER_MS,
      },
    ])(
      "ends once, with the code of every such end, when $when",
      async ({ when, own, stallMs }) => {
        const probe = startNode(
          [
            "--import",
            TSX,
            PROBE,
            endlessEntry,
            String(stallMs),
            String(own === 69 ? 100 : NEVER_MS),
          ],
          `--require "${oncePreload.replaceAll("\\", "/")}"`,
        );
        try {
          await printed(probe, stallMs === NEVER_MS ? "BUSY" : stalled);
          const from = Date.now();
          if (own !== 69) probe.child.stdin!.end();
          const end = await endOf(probe);
          const afterMs = Date.now() - from;
          report({ when, own, end, afterMs, loads: loads(), ...probe.output });
          expect(end).toEqual({ status: expect.any(Number), signal: null });
          expect(loads()).toHaveLength(1);
          firstStatus ??= end?.status;
          expect(end?.status).toBe(firstStatus);
        } finally {
          probe.child.kill("SIGKILL");
        }
      },
    );

    test("gives a command file that started it that code", async () => {
      const file = join(dir, "run.cmd");
      const words = [
        process.execPath,
        "--import",
        TSX,
        PROBE,
        endlessEntry,
        String(STALL_MS),
        "100",
      ].map((word) => `"${word.replaceAll("%", "%%")}"`);
      writeFileSync(
        file,
        `@echo off\r\n${words.join(" ")}\r\necho ERRORLEVEL %ERRORLEVEL%\r\n`,
      );
      const probe = start("cmd.exe", ["/d", "/c", file]);
      try {
        await printed(probe, stalled);
        const end = await endOf(probe);
        if (end !== undefined) await printed(probe, "ERRORLEVEL ");
        report({ when: "started by a command file", end, ...probe.output });
        expect(end).toBeDefined();
        expect(probe.output.stdout).toMatch(/^ERRORLEVEL -?\d+\r?$/m);
        if (firstStatus !== undefined)
          expect(probe.output.stdout).toContain(`ERRORLEVEL ${firstStatus}`);
      } finally {
        if (probe.child.exitCode === null)
          spawnSync("taskkill", ["/pid", String(probe.child.pid), "/t", "/f"]);
      }
    });
  },
);

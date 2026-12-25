// Smoke test of a built alcove.exe, run on Windows by
// .github/workflows/native_launcher.yaml:
//
//   node native/windows/launcher/smoke.mjs <path to alcove.exe>
//
// It lays out the launcher, a copy of the running node.exe and two stub
// bundles in the install layout alcove.c expects, under a folder whose name
// holds a space and non-ASCII letters, runs the launcher, and checks what each
// stub received: its argument vector, --expose-gc, the heap ceiling in
// NODE_OPTIONS, the variable that marks a console it started, the exit code,
// that ending the launcher ends Node.js, that a failed `serve` alone keeps a
// console window of its own open, and that the folder dialog stays up until it
// is ended. run-in-window.ps1 opens those windows, and presses Enter and Ctrl+C
// in them. Nothing here picks a folder in the dialog, or shows where it opens.

import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deepStrictEqual, ok, strictEqual } from "node:assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const entrypoint = readFileSync(
  resolve(here, "../../../docker-entrypoint.sh"),
  "utf8",
);
const ceilingMib = Number(
  /--max-old-space-size=(\d+)/.exec(entrypoint)?.[1] ?? Number.NaN,
);
const CEILING_OPTION = `--max-old-space-size=${ceilingMib}`;

// Each one is a case the C runtime's argument splitting treats specially.
const HARD_ARGUMENTS = [
  "plain",
  "",
  "with space",
  "tab\there",
  'quote"inside',
  '"wrapped in quotes"',
  "back\\slash",
  "trailing\\",
  "C:\\Program Files\\",
  'two\\\\"quote',
  "\\\\server\\share\\folder",
  "\\",
  '"',
  '\\"',
  "line\nbreak",
  "Gr\u00fc\u00dfe \u65e5\u672c\u8a9e \u{1f600}",
  "%PATH% ^& | < > !x!",
  "--expose-gc",
  "serve",
];

const WINDOWS_COMMAND_LINE_LIMIT = 32767;

const stubSource = (role) => `
const report = {
  role: ${JSON.stringify(role)},
  pid: process.pid,
  launcherPid: process.ppid,
  argv: process.argv.slice(2),
  execArgv: process.execArgv,
  execPath: process.execPath,
  gc: typeof globalThis.gc,
  nodeOptions: process.env.NODE_OPTIONS ?? null,
  nativeLauncher: process.env.ALCOVE_NATIVE_LAUNCHER ?? null,
};
import("node:v8").then(async (v8) => {
  report.heapLimit = v8.getHeapStatistics().heap_size_limit;
  process.stdout.write(JSON.stringify(report));
  process.once("SIGINT", () => setTimeout(() => process.exit(7), 500));
  if (process.env.STUB_REPORT) {
    const fs = await import("node:fs");
    fs.writeFileSync(process.env.STUB_REPORT + ".part", JSON.stringify(report));
    fs.renameSync(process.env.STUB_REPORT + ".part", process.env.STUB_REPORT);
  }
  if (process.env.STUB_HOLD === "1") {
    setTimeout(() => process.exit(9), 120000);
    return;
  }
  process.exitCode = Number(process.env.STUB_EXIT_CODE ?? "0");
});
`;

function layOut(root, { withNode }) {
  copyFileSync(launcherSource, join(root, "alcove.exe"));
  if (withNode) {
    mkdirSync(join(root, "node"));
    copyFileSync(process.execPath, join(root, "node", "node.exe"));
  }
  const cli = join(root, "app", "apps", "cli", "dist");
  const server = join(root, "app", "apps", "console", "dist", "console-server");
  mkdirSync(cli, { recursive: true });
  mkdirSync(server, { recursive: true });
  writeFileSync(join(cli, "index.js"), stubSource("cli"));
  writeFileSync(join(server, "main.mjs"), stubSource("server"));
  return join(root, "alcove.exe");
}

function environment(overrides) {
  const env = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (name.toUpperCase() !== "NODE_OPTIONS") env[name] = value;
  }
  return { ...env, ...overrides };
}

function run(launcher, args, overrides = {}, options = {}) {
  const result = spawnSync(launcher, args, {
    ...options,
    env: environment(overrides),
    encoding: "utf8",
    timeout: 60_000,
  });
  if (result.error) throw result.error;
  let report = null;
  if (result.stdout !== "") report = JSON.parse(result.stdout);
  return { status: result.status, stderr: result.stderr, report };
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

function firstReport(child) {
  return new Promise((done, fail) => {
    let text = "";
    const timer = setTimeout(
      () => fail(new Error("the stub reported nothing within 30 seconds")),
      30_000,
    );
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      text += chunk;
      try {
        const report = JSON.parse(text);
        clearTimeout(timer);
        done(report);
      } catch {
        // Not all of the report has arrived yet.
      }
    });
  });
}

async function until(what, check) {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`${what}: not in 30 seconds`);
    await sleep(100);
  }
}

let windows = 0;

/** Run `program` in a console window of its own, writing in the window, or in a
 * file where `inFile` is set. `report()` waits for the stub's report, and
 * `end(how)` passes `how` to run-in-window.ps1 and resolves with its exit code,
 * 124 where it had to end the program. */
function openWindow(program, args, overrides = {}, { inFile = false } = {}) {
  windows += 1;
  const reportFile = join(scratch, `report-${windows}.json`);
  const files = ["out", "err"].map((name) =>
    join(scratch, `window-${windows}.${name}`),
  );
  const child = spawn(
    "pwsh",
    [
      ...["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass"],
      ...["-File", join(here, "run-in-window.ps1")],
      ...(inFile ? ["-Output", files[0], "-Errors", files[1]] : []),
      ...[program, ...args],
    ],
    {
      env: environment({ STUB_REPORT: reportFile, ...overrides }),
      stdio: ["pipe", "inherit", "inherit"],
    },
  );
  const exited = new Promise((done, fail) => {
    child.once("error", fail);
    child.once("exit", done);
  });
  // A helper that is gone before it is written to shows in its exit code.
  child.stdin.on("error", () => {});
  const helperExit = () => {
    const timer = setTimeout(() => child.kill(), 60_000);
    return exited.finally(() => clearTimeout(timer));
  };
  return {
    report: async () => {
      await until("the stub's report", () => existsSync(reportFile));
      return JSON.parse(readFileSync(reportFile, "utf8"));
    },
    end: (how) => {
      child.stdin.end(`${how}\n`);
      return helperExit();
    },
    close: () => {
      child.stdin.destroy();
      return helperExit();
    },
  };
}

/** Run `drive` on a window, and end what is still running in it. */
async function withWindow(window, drive) {
  try {
    await drive(window);
  } finally {
    await window.close();
  }
}

const launcherSource = resolve(process.argv[2] ?? "");
const scratch = mkdtempSync(join(tmpdir(), "alcove launcher "));
const installed = join(scratch, "Pr\u00fcfung \u65e5\u672c");
mkdirSync(installed);
const launcher = layOut(installed, { withNode: true });
const nodePath = join(installed, "node", "node.exe");

const cases = {
  "passes every argument to the CLI unchanged, with --expose-gc and the heap ceiling":
    () => {
      const { status, report } = run(launcher, HARD_ARGUMENTS);
      strictEqual(status, 0);
      strictEqual(report.role, "cli");
      deepStrictEqual(report.argv, HARD_ARGUMENTS);
      deepStrictEqual(report.execArgv, ["--expose-gc"]);
      strictEqual(report.gc, "function");
      strictEqual(report.nativeLauncher, null);
      strictEqual(report.nodeOptions, CEILING_OPTION);
      ok(report.heapLimit >= ceilingMib * 2 ** 20, `${report.heapLimit}`);
      strictEqual(
        realpathSync.native(report.execPath),
        realpathSync.native(nodePath),
      );
    },
  "runs the CLI with no arguments": () => {
    const { status, report } = run(launcher, []);
    strictEqual(status, 0);
    strictEqual(report.role, "cli");
    deepStrictEqual(report.argv, []);
  },
  "runs the console server for serve, without --expose-gc": () => {
    const args = ["--port", "3000", "a b", "", 'q"uote\\'];
    const { status, report } = run(launcher, ["serve", ...args]);
    strictEqual(status, 0);
    strictEqual(report.role, "server");
    strictEqual(report.nativeLauncher, "1");
    deepStrictEqual(report.argv, args);
    deepStrictEqual(report.execArgv, []);
    strictEqual(report.nodeOptions, CEILING_OPTION);
    ok(report.heapLimit >= ceilingMib * 2 ** 20, `${report.heapLimit}`);
  },
  "keeps the caller's NODE_OPTIONS after the heap ceiling": () => {
    const callerOptions = "--max-old-space-size=30000";
    for (const args of [["check"], ["serve"]]) {
      const { report } = run(launcher, args, { NODE_OPTIONS: callerOptions });
      strictEqual(report.nodeOptions, `${CEILING_OPTION} ${callerOptions}`);
      ok(report.heapLimit >= 30_000 * 2 ** 20, `${report.heapLimit}`);
    }
  },
  "treats an empty NODE_OPTIONS as none": () => {
    const { report } = run(launcher, ["check"], { NODE_OPTIONS: "" });
    strictEqual(report.nodeOptions, CEILING_OPTION);
  },
  "exits with the code Node.js exits with": () => {
    for (const code of [0, 3, 77, 300]) {
      const { status } = run(launcher, ["check"], {
        STUB_EXIT_CODE: String(code),
      });
      strictEqual(status, code);
    }
    const { status } = run(launcher, ["serve"], { STUB_EXIT_CODE: "5" });
    strictEqual(status, 5);
  },
  "reports a missing node.exe and exits 70": () => {
    const broken = join(scratch, "no node");
    mkdirSync(broken);
    const { status, stderr, report } = run(
      layOut(broken, { withNode: false }),
      ["check"],
    );
    strictEqual(status, 70);
    strictEqual(report, null);
    ok(stderr.startsWith("alcove: could not start Node.js at "), stderr);
    ok(stderr.includes("Reinstall Alcove."), stderr);
  },
  "refuses a command line over the Windows limit and exits 64": () => {
    // The launcher's own command line must fit the limit for it to start, so
    // the argument fills it to just under, and the longer line the launcher
    // builds for node.exe, with node.exe's and the bundle's paths in place of
    // its own, goes over.
    const bundlePath = join(
      installed,
      "app",
      "apps",
      "cli",
      "dist",
      "index.js",
    );
    const ownPrefix = `"${launcher}" `.length;
    const nodePrefix = `"${nodePath}" --expose-gc "${bundlePath}" `.length;
    const argumentLength = WINDOWS_COMMAND_LINE_LIMIT - 10 - ownPrefix;
    ok(
      nodePrefix + argumentLength >= WINDOWS_COMMAND_LINE_LIMIT,
      `${nodePrefix} ${argumentLength}`,
    );
    const { status, stderr, report } = run(launcher, [
      "x".repeat(argumentLength),
    ]);
    strictEqual(status, 64);
    strictEqual(report, null);
    ok(stderr.startsWith("alcove: the arguments are longer than "), stderr);
  },
  "keeps a failed serve's own window open until Enter, and its exit code": () =>
    withWindow(
      openWindow(launcher, ["serve"], { STUB_EXIT_CODE: "5" }),
      async (window) => {
        const { pid, launcherPid } = await window.report();
        await until("the stub's end", () => !isRunning(pid));
        await sleep(3000);
        ok(isRunning(launcherPid), "the launcher ended with the stub");
        strictEqual(await window.end("enter"), 5);
      },
    ),
  "keeps the window of a serve that could not start Node.js open": async () => {
    const broken = join(scratch, "no node for serve");
    mkdirSync(broken);
    await withWindow(
      openWindow(layOut(broken, { withNode: false }), ["serve"]),
      async (window) => {
        // Pressing Enter fails where the window is no longer there.
        await sleep(8000);
        strictEqual(await window.end("enter"), 70);
      },
    );
  },
  "closes the window of a serve that ended without a failure": () =>
    withWindow(openWindow(launcher, ["serve"]), async (window) =>
      strictEqual(await window.end("wait"), 0),
    ),
  "closes the window of a serve stopped by Ctrl+C": () =>
    withWindow(
      openWindow(launcher, ["serve"], { STUB_HOLD: "1" }),
      async (window) => {
        await window.report();
        strictEqual(await window.end("ctrl-c"), 7);
      },
    ),
  "closes the window of any other failed command": () =>
    withWindow(
      openWindow(launcher, ["exchange"], { STUB_EXIT_CODE: "5" }),
      async (window) => strictEqual(await window.end("wait"), 5),
    ),
  "does not wait in a failed serve whose output is in a file": () =>
    withWindow(
      openWindow(
        launcher,
        ["serve"],
        { STUB_EXIT_CODE: "5" },
        { inFile: true },
      ),
      async (window) => strictEqual(await window.end("wait"), 5),
    ),
  "does not wait in a failed serve that is piped": () => {
    // windowsHide gives it a console of its own, with no window.
    const { status } = run(
      launcher,
      ["serve"],
      { STUB_EXIT_CODE: "5" },
      { windowsHide: true },
    );
    strictEqual(status, 5);
  },
  "waits on its folder dialog, running neither bundle": async () => {
    const child = spawn(launcher, ["--choose-folder", scratch], {
      env: environment({}),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    const exited = new Promise((done) => child.once("exit", done));
    await sleep(5000);
    const { exitCode } = child;
    child.kill();
    await exited;
    strictEqual(exitCode, null, `it exited ${exitCode}: ${output}`);
    strictEqual(output, "");
  },
  "ends Node.js when the launcher is ended": async () => {
    const child = spawn(launcher, ["check"], {
      env: environment({ STUB_HOLD: "1" }),
      stdio: ["ignore", "pipe", "inherit"],
    });
    const report = await firstReport(child);
    const exited = new Promise((done) => child.once("exit", done));
    child.kill();
    await exited;
    const deadline = Date.now() + 10_000;
    while (isRunning(report.pid)) {
      if (Date.now() > deadline) {
        process.kill(report.pid);
        throw new Error(`Node.js (pid ${report.pid}) outlived the launcher`);
      }
      await sleep(100);
    }
  },
};

let failures = 0;
ok(Number.isInteger(ceilingMib), "docker-entrypoint.sh states no heap ceiling");
for (const [name, check] of Object.entries(cases)) {
  try {
    await check();
    console.log(`ok: ${name}`);
  } catch (error) {
    failures += 1;
    const detail = String(error?.stack ?? error)
      .replaceAll("%", "%25")
      .replaceAll("\r", "%0D")
      .replaceAll("\n", "%0A");
    console.log(`::error title=Native launcher smoke::${name}: ${detail}`);
  }
}
rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
console.log(
  `${Object.keys(cases).length - failures} passed, ${failures} failed`,
);
process.exitCode = failures === 0 ? 0 : 1;

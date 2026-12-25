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
// and that ending the launcher ends Node.js.
// Ctrl+C is not driven here: delivering it needs a console the runner's steps
// do not have.

import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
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
  argv: process.argv.slice(2),
  execArgv: process.execArgv,
  execPath: process.execPath,
  gc: typeof globalThis.gc,
  nodeOptions: process.env.NODE_OPTIONS ?? null,
  nativeLauncher: process.env.ALCOVE_NATIVE_LAUNCHER ?? null,
};
import("node:v8").then((v8) => {
  report.heapLimit = v8.getHeapStatistics().heap_size_limit;
  process.stdout.write(JSON.stringify(report));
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

function run(launcher, args, overrides = {}) {
  const result = spawnSync(launcher, args, {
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

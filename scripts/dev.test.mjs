import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  APP_WORKSPACE,
  CONSOLE_WORKSPACE,
  BROKER_WORKSPACE,
  CLI_APP_SCRIPTS,
  CLI_BUILDS,
  CORE_WORKSPACE,
  DEFAULT_APP_SCRIPT,
  SIGNALING_APP_SCRIPTS,
  TEARDOWN_SIGNALS,
  appScriptNames,
  coreBuildIsCurrent,
  createTeardown,
  freeLoopbackPort,
  parseAppScript,
  runDevLoop,
  startProcess,
} from "./dev.mjs";
import { DEV_SIGNALING_PORT_ENV } from "../apps/web/src/utils/devSignalingPort.ts";

// Coverage of the root dev loop's two critical properties, neither of which
// a passing dev session would report: core's dist is current BEFORE the dev
// server starts (a server that races the watcher resolves whatever dist happened
// to be on disk, which is the stale build the loop exists to prevent), and one
// side exiting takes the others down (a surviving rollup watcher, broker or dev
// server holds the port and the file watches after the loop is gone).
//
// The process control is injected, so these run the real ordering and teardown
// logic against recorded invocations rather than a spawned dev server.

/** The port the fakes below hand the loop for the signaling broker. */
const PICKED_PORT = 45_678;

/** The watchers the console's app script needs beside core's, in order. */
const CLI_WATCHERS = [
  [
    "run",
    "build",
    "-w",
    "packages/cli-contract",
    "--",
    "--watch",
    "--preserveWatchOutput",
  ],
  ["run", "build", "-w", "apps/cli", "--", "--watch"],
];

/** Recording process-control fakes for runDevLoop. `watcherCount` is how many
 * watchers the loop starts for the app script the test names. */
function harness({
  buildCode = 0,
  buildIsCurrent = false,
  cliBuildsAreCurrent = false,
  watcherCount = 3,
  signalingAnswers = Promise.resolve(true),
} = {}) {
  const order = [];
  const watchers = [];
  let allStarted;
  const started = new Promise((r) => {
    allStarted = r;
  });

  const isCoreBuildCurrent = () => buildIsCurrent;
  const isBuildCurrent = () => cliBuildsAreCurrent;

  const runToCompletion = async (args) => {
    order.push(["run-to-completion", args]);
    return buildCode;
  };

  const startWatcher = (args, env) => {
    order.push(["watcher", args]);
    let settle;
    const watcher = {
      args,
      env,
      killed: [],
      exited: new Promise((r) => {
        settle = r;
      }),
      kill: (signal) => {
        watcher.killed.push(signal);
        settle(143);
      },
      exit: (code) => settle(code),
    };
    watchers.push(watcher);
    if (watchers.length === watcherCount) allStarted();
    return watcher;
  };

  return {
    order,
    watchers,
    started,
    isCoreBuildCurrent,
    isBuildCurrent,
    runToCompletion,
    startWatcher,
    pickSignalingPort: async () => PICKED_PORT,
    waitForSignaling: (port) => {
      order.push(["wait-for-signaling", port]);
      return signalingAnswers;
    },
  };
}

// Start the loop and resolve once every watcher is running. The loop promise is
// returned boxed: `await` on a bare promise return value would unwrap it, and the
// loop does not settle until a watcher exits.
async function startedLoop(harnessState, appScript = "dev") {
  const loop = runDevLoop({
    appScript,
    isCoreBuildCurrent: harnessState.isCoreBuildCurrent,
    isBuildCurrent: harnessState.isBuildCurrent,
    runToCompletion: harnessState.runToCompletion,
    startWatcher: harnessState.startWatcher,
    pickSignalingPort: harnessState.pickSignalingPort,
    waitForSignaling: harnessState.waitForSignaling,
  });
  await harnessState.started;
  return { loop };
}

/** A packages/core layout under a throwaway root, with the given mtimes. */
function coreTree({ sourceMtime, distMtime }) {
  const root = mkdtempSync(join(tmpdir(), "alcove-dev-"));
  const core = join(root, CORE_WORKSPACE);
  mkdirSync(join(core, "src"), { recursive: true });
  writeFileSync(join(core, "src", "main.ts"), "export const a = 1;\n");
  utimesSync(join(core, "src", "main.ts"), sourceMtime, sourceMtime);
  if (distMtime !== undefined) {
    mkdirSync(join(core, "dist"), { recursive: true });
    writeFileSync(join(core, "dist", "core.esm.js"), "export const a = 1;\n");
    utimesSync(join(core, "dist", "core.esm.js"), distMtime, distMtime);
  }
  return root;
}

describe("the root dev loop", () => {
  it("builds core before starting anything long-running", async () => {
    const h = harness();
    const { loop } = await startedLoop(h);
    h.watchers[2].exit(0);
    await loop;

    expect(h.order.map(([kind]) => kind)).toEqual([
      "run-to-completion",
      "watcher",
      "watcher",
      "wait-for-signaling",
      "watcher",
    ]);
    expect(h.order[0][1]).toEqual(["run", "build", "-w", CORE_WORKSPACE]);
  });

  it("skips the build when core's dist is already current", async () => {
    const h = harness({ buildIsCurrent: true });
    const { loop } = await startedLoop(h);
    h.watchers[2].exit(0);
    await loop;

    expect(h.order.map(([kind]) => kind)).toEqual([
      "watcher",
      "watcher",
      "wait-for-signaling",
      "watcher",
    ]);
  });

  it("starts the broker on the picked port and hands that port to the dev server", async () => {
    const h = harness();
    const { loop } = await startedLoop(h, DEFAULT_APP_SCRIPT);
    h.watchers[2].exit(0);
    await loop;

    expect(SIGNALING_APP_SCRIPTS).toContain(DEFAULT_APP_SCRIPT);
    expect(h.order).toContainEqual(["wait-for-signaling", String(PICKED_PORT)]);
    expect(h.watchers.map((w) => [w.args, w.env])).toEqual([
      [["run", "dev", "-w", CORE_WORKSPACE], {}],
      [
        [
          "run",
          "start",
          "-w",
          BROKER_WORKSPACE,
          "--",
          "--port",
          String(PICKED_PORT),
          "--host",
          "127.0.0.1",
        ],
        {},
      ],
      [
        ["run", DEFAULT_APP_SCRIPT, "-w", APP_WORKSPACE],
        { [DEV_SIGNALING_PORT_ENV]: String(PICKED_PORT) },
      ],
    ]);
  });

  it("starts no broker for the console's app script", async () => {
    const h = harness({ watcherCount: 4 });
    const { loop } = await startedLoop(h, "dev:console");
    h.watchers[3].exit(0);
    await loop;

    expect(SIGNALING_APP_SCRIPTS).not.toContain("dev:console");
    expect(h.watchers.map((w) => [w.args, w.env])).toEqual([
      [["run", "dev", "-w", CORE_WORKSPACE], {}],
      ...CLI_WATCHERS.map((args) => [args, {}]),
      [["run", "dev:console", "-w", CONSOLE_WORKSPACE], {}],
    ]);
  });

  it("builds core, cli-contract and the CLI before the console starts", async () => {
    const h = harness({ watcherCount: 4 });
    const { loop } = await startedLoop(h, "dev:console");
    h.watchers[3].exit(0);
    await loop;

    expect(CLI_APP_SCRIPTS).toEqual(["dev:console"]);
    expect(h.order.slice(0, 3)).toEqual(
      [CORE_WORKSPACE, "packages/cli-contract", "apps/cli"].map((workspace) => [
        "run-to-completion",
        ["run", "build", "-w", workspace],
      ]),
    );
    expect(h.order.slice(3).map(([kind]) => kind)).not.toContain(
      "run-to-completion",
    );
  });

  it("builds nothing for the console when every dist is current", async () => {
    const h = harness({
      buildIsCurrent: true,
      cliBuildsAreCurrent: true,
      watcherCount: 4,
    });
    const { loop } = await startedLoop(h, "dev:console");
    h.watchers[3].exit(0);
    await loop;

    expect(h.order.map(([kind]) => kind)).not.toContain("run-to-completion");
  });

  it("starts nothing when a build the console needs fails", async () => {
    const h = harness({ buildIsCurrent: true, buildCode: 2 });
    await expect(
      runDevLoop({
        appScript: "dev:console",
        isCoreBuildCurrent: h.isCoreBuildCurrent,
        isBuildCurrent: h.isBuildCurrent,
        runToCompletion: h.runToCompletion,
        startWatcher: h.startWatcher,
      }),
    ).resolves.toBe(2);
    expect(h.order).toHaveLength(1);
  });

  it("starts no further build once a signal arrives during one", async () => {
    const h = harness();
    await expect(
      runDevLoop({
        appScript: "dev:console",
        isCoreBuildCurrent: h.isCoreBuildCurrent,
        isBuildCurrent: h.isBuildCurrent,
        runToCompletion: h.runToCompletion,
        startWatcher: h.startWatcher,
        teardownSignal: () => "SIGINT",
      }),
    ).resolves.toBe(130);
    expect(h.order).toHaveLength(1);
  });

  it("takes the console down when the CLI watcher exits", async () => {
    const h = harness({ watcherCount: 4 });
    const { loop } = await startedLoop(h, "dev:console");
    h.watchers[2].exit(9);

    expect(await loop).toBe(9);
    for (const index of [0, 1, 3])
      expect(h.watchers[index].killed).toEqual(["SIGTERM"]);
  });

  it("watches workspaces whose build script takes the watch flag", () => {
    for (const { workspace } of CLI_BUILDS) {
      const { scripts } = JSON.parse(
        readFileSync(
          join(import.meta.dirname, "..", workspace, "package.json"),
          "utf8",
        ),
      );
      expect(scripts.build).toMatch(/^(rollup|tsc) /);
    }
  });

  it("starts nothing long-running when the core build fails", async () => {
    const h = harness({ buildCode: 1 });
    await expect(
      runDevLoop({
        appScript: "dev",
        isCoreBuildCurrent: h.isCoreBuildCurrent,
        runToCompletion: h.runToCompletion,
        startWatcher: h.startWatcher,
        pickSignalingPort: h.pickSignalingPort,
      }),
    ).resolves.toBe(1);
    expect(h.watchers).toHaveLength(0);
  });

  it("starts nothing long-running when a signal ends the build", async () => {
    const h = harness();
    await expect(
      runDevLoop({
        appScript: "dev",
        isCoreBuildCurrent: h.isCoreBuildCurrent,
        runToCompletion: h.runToCompletion,
        startWatcher: h.startWatcher,
        pickSignalingPort: h.pickSignalingPort,
        teardownSignal: () => "SIGINT",
      }),
    ).resolves.toBe(130);
    expect(h.watchers).toHaveLength(0);
  });

  it("takes down the broker and the app server when the core watcher exits", async () => {
    const h = harness();
    const { loop } = await startedLoop(h);
    h.watchers[0].exit(7);

    expect(await loop).toBe(7);
    expect(h.watchers[1].killed).toEqual(["SIGTERM"]);
    expect(h.watchers[2].killed).toEqual(["SIGTERM"]);
  });

  it("takes down the core watcher and the app server when the broker exits", async () => {
    const h = harness();
    const { loop } = await startedLoop(h);
    h.watchers[1].exit(69);

    expect(await loop).toBe(69);
    expect(h.watchers[0].killed).toEqual(["SIGTERM"]);
    expect(h.watchers[2].killed).toEqual(["SIGTERM"]);
  });

  it("takes down the core watcher and the broker when the app server exits", async () => {
    const h = harness();
    const { loop } = await startedLoop(h);
    h.watchers[2].exit(3);

    expect(await loop).toBe(3);
    expect(h.watchers[0].killed).toEqual(["SIGTERM"]);
    expect(h.watchers[1].killed).toEqual(["SIGTERM"]);
  });

  it("starts no app server and stops the rest when the broker never answers", async () => {
    const h = harness({ signalingAnswers: Promise.resolve(false) });
    const loop = runDevLoop({
      appScript: "dev",
      isCoreBuildCurrent: h.isCoreBuildCurrent,
      runToCompletion: h.runToCompletion,
      startWatcher: h.startWatcher,
      pickSignalingPort: h.pickSignalingPort,
      waitForSignaling: h.waitForSignaling,
    });

    expect(await loop).toBe(1);
    expect(h.watchers).toHaveLength(2);
    expect(h.watchers[0].killed).toEqual(["SIGTERM"]);
    expect(h.watchers[1].killed).toEqual(["SIGTERM"]);
  });

  it("starts no app server when the broker exits before it answers", async () => {
    const h = harness({ signalingAnswers: new Promise(() => {}) });
    const loop = runDevLoop({
      appScript: "dev",
      isCoreBuildCurrent: h.isCoreBuildCurrent,
      runToCompletion: h.runToCompletion,
      startWatcher: h.startWatcher,
      pickSignalingPort: h.pickSignalingPort,
      waitForSignaling: h.waitForSignaling,
    });
    await new Promise((resolveTick) => setImmediate(resolveTick));
    h.watchers[1].exit(69);

    expect(await loop).toBe(69);
    expect(h.watchers).toHaveLength(2);
    expect(h.watchers[0].killed).toEqual(["SIGTERM"]);
  });
});

describe("the signaling port the dev loop hands the dev server", () => {
  it("is a loopback port free to bind", async () => {
    const port = await freeLoopbackPort();
    expect(port).toBeGreaterThan(0);
    const server = createServer();
    await new Promise((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolveListen);
    });
    await new Promise((resolveClose) => server.close(resolveClose));
  });
});

describe("core's build currency", () => {
  it("is false when there is no dist at all", () => {
    expect(coreBuildIsCurrent(coreTree({ sourceMtime: 1000 }))).toBe(false);
  });

  it("is false when a source is newer than the build", () => {
    expect(
      coreBuildIsCurrent(coreTree({ sourceMtime: 2000, distMtime: 1000 })),
    ).toBe(false);
  });

  it("is true when the build is newer than every source", () => {
    expect(
      coreBuildIsCurrent(coreTree({ sourceMtime: 1000, distMtime: 2000 })),
    ).toBe(true);
  });

  it("reads the checked-out tree without throwing", () => {
    expect(typeof coreBuildIsCurrent()).toBe("boolean");
  });
});

// A workspace whose one script runs a node process that records its own pid and
// then stays up, reproducing the shape the dev loop tears down: npm, the shell
// npm runs the script through, and the tool underneath. It never finishes, so it
// also stands in for a core build a signal arrives in the middle of.
function leafWorkspace(script = "leaf") {
  const root = mkdtempSync(join(tmpdir(), "alcove-dev-leaf-"));
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "leaf-probe",
      version: "0.0.0",
      private: true,
      scripts: { [script]: "node leaf.mjs" },
    }),
  );
  writeFileSync(
    join(root, "leaf.mjs"),
    [
      'import { writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'writeFileSync(join(import.meta.dirname, "leaf.pid"), String(process.pid));',
      "setInterval(() => {}, 1000);",
      "",
    ].join("\n"),
  );
  return root;
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Resolves once `ready` holds, or rejects after `timeoutMs`. */
async function until(ready, timeoutMs, what) {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resume) => setTimeout(resume, 50));
  }
}

const ON_WINDOWS = process.platform === "win32";

// The claim the header makes, held as a check rather than as prose: nothing the
// loop started outlives the signal. npm does not forward a signal to the tool it
// runs through a shell, so a startProcess that signals its immediate child
// leaves the leaf running, reparented to init, holding whatever port and file
// watches it had.
describe.skipIf(ON_WINDOWS)("a child of the dev loop", () => {
  const leaves = [];

  // A failing leg is the leaked-process case itself, so the leaf goes down here
  // rather than outliving the run that reported it.
  afterEach(() => {
    for (const leaf of leaves.splice(0)) {
      if (isAlive(leaf)) process.kill(leaf, "SIGKILL");
    }
  });

  it.each(TEARDOWN_SIGNALS)(
    "does not outlive %s",
    async (signal) => {
      const root = leafWorkspace();
      const pidFile = join(root, "leaf.pid");
      const started = startProcess(["--prefix", root, "run", "leaf"]);

      await until(() => existsSync(pidFile), 60_000, "the leaf to start");
      const leaf = Number(readFileSync(pidFile, "utf8"));
      leaves.push(leaf);
      expect(isAlive(leaf)).toBe(true);

      started.kill(signal);
      await started.exited;
      await until(() => !isAlive(leaf), 15_000, `pid ${leaf} to exit`);
    },
    90_000,
  );
});

// npm reports a signal rather than an exit code for the child it killed, so the
// build's own result cannot say whether dist was brought up to date. Starting
// the watchers on it brings rollup and the dev server up for a session already
// being torn down, and they outlive the loop that started them.
describe.skipIf(ON_WINDOWS)("a teardown signal during the core build", () => {
  const leaves = [];

  afterEach(() => {
    for (const leaf of leaves.splice(0)) {
      if (isAlive(leaf)) process.kill(leaf, "SIGKILL");
    }
  });

  it("starts no watcher and leaves no build process behind", async () => {
    const root = leafWorkspace("build");
    const pidFile = join(root, "leaf.pid");
    const teardown = createTeardown();
    const started = [];

    const loop = runDevLoop({
      appScript: "dev",
      isCoreBuildCurrent: () => false,
      runToCompletion: () =>
        teardown.track(startProcess(["--prefix", root, "run", "build"])).exited,
      startWatcher: (args) => {
        started.push(args);
        return { kill: () => {}, exited: Promise.resolve(0) };
      },
      pickSignalingPort: async () => PICKED_PORT,
      teardownSignal: teardown.signal,
    });

    await until(() => existsSync(pidFile), 60_000, "the core build to start");
    const build = Number(readFileSync(pidFile, "utf8"));
    leaves.push(build);
    await new Promise((resume) => setTimeout(resume, 800));
    teardown.tearDown("SIGTERM");

    expect(await loop).toBe(143);
    expect(started).toEqual([]);
    await until(() => !isAlive(build), 15_000, `pid ${build} to exit`);
  }, 90_000);
});

describe("the dev loop's app-script argument", () => {
  it("defaults to the app's dev script", () => {
    expect(parseAppScript([], appScriptNames())).toBe(DEFAULT_APP_SCRIPT);
  });

  it("accepts the console's script", () => {
    expect(parseAppScript(["dev:console"], appScriptNames())).toBe(
      "dev:console",
    );
  });

  it("names the scripts that exist when given one that does not", () => {
    expect(() => parseAppScript(["dve"], appScriptNames())).toThrow(
      /no app has a 'dve' script; available: .*\bdev\b/,
    );
  });

  it("refuses more than one script name", () => {
    expect(() => parseAppScript(["dev", "dev:console"], ["dev"])).toThrow(
      /at most one/,
    );
  });

  it("reads the scripts both apps declare", () => {
    const names = appScriptNames();
    expect(names).toContain(DEFAULT_APP_SCRIPT);
    expect(names).toContain("dev:console");
  });

  it("leaves out a console script this loop would run in the web app", () => {
    expect(appScriptNames()).not.toContain("build:console-server");
  });
});

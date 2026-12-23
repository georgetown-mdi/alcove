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
  BROKER_WORKSPACE,
  CLI_APP_SCRIPTS,
  CLI_WORKSPACE,
  CONSOLE_WORKSPACE,
  DEFAULT_APP_SCRIPT,
  SIGNALING_APP_SCRIPTS,
  TEARDOWN_SIGNALS,
  appScriptNames,
  createTeardown,
  freeLoopbackPort,
  parseAppScript,
  runDevLoop,
  startProcess,
} from "./dev.mjs";
import { DEV_SIGNALING_PORT_ENV } from "../apps/web/src/utils/devSignalingPort.ts";

// Coverage of the root dev loop's two critical properties, neither of which
// a passing dev session would report: the CLI's bundle is current BEFORE the
// console starts (a server that races the watcher runs whatever bundle happened
// to be on disk, which is the stale build the loop exists to prevent), and one
// side exiting takes the others down (a surviving rollup watcher, broker or dev
// server holds the port and the file watches after the loop is gone).
//
// The process control is injected, so these run the real ordering and teardown
// logic against recorded invocations rather than a spawned dev server.

/** The port the fakes below hand the loop for the signaling broker. */
const PICKED_PORT = 45_678;

const CLI_BUILD = ["run", "build", "-w", CLI_WORKSPACE];
const CLI_WATCHER = [...CLI_BUILD, "--", "--watch"];

/** Recording process-control fakes for runDevLoop, which every app script here
 * makes start two watchers. */
function harness({
  buildCode = 0,
  cliIsCurrent = false,
  signalingAnswers = Promise.resolve(true),
  teardownSignal = () => null,
} = {}) {
  const order = [];
  const watchers = [];
  const { promise: started, resolve: allStarted } = Promise.withResolvers();
  const controls = {
    isCliCurrent: () => cliIsCurrent,
    runToCompletion: async (args) => {
      order.push(["run-to-completion", args]);
      return buildCode;
    },
    startWatcher: (args, env) => {
      order.push(["watcher", args]);
      const { promise: exited, resolve: exit } = Promise.withResolvers();
      const watcher = {
        args,
        env,
        killed: [],
        exited,
        exit,
        kill: (signal) => {
          watcher.killed.push(signal);
          exit(143);
        },
      };
      watchers.push(watcher);
      if (watchers.length === 2) allStarted();
      return watcher;
    },
    pickSignalingPort: async () => PICKED_PORT,
    waitForSignaling: (port) => {
      order.push(["wait-for-signaling", port]);
      return signalingAnswers;
    },
    teardownSignal,
  };
  return { order, watchers, started, controls };
}

describe("the root dev loop", () => {
  it("builds nothing for the web app, and starts it once the broker answers", async () => {
    const h = harness();
    const loop = runDevLoop({ appScript: DEFAULT_APP_SCRIPT, ...h.controls });
    await h.started;
    h.watchers[1].exit(0);

    expect(await loop).toBe(0);
    expect(SIGNALING_APP_SCRIPTS).toContain(DEFAULT_APP_SCRIPT);
    expect(h.order.map(([kind]) => kind)).toEqual([
      "watcher",
      "wait-for-signaling",
      "watcher",
    ]);
    expect(h.watchers[0].args).toEqual(
      expect.arrayContaining([BROKER_WORKSPACE, String(PICKED_PORT)]),
    );
    expect(h.watchers[1].args).toEqual([
      "run",
      DEFAULT_APP_SCRIPT,
      "-w",
      APP_WORKSPACE,
    ]);
    expect(h.watchers[1].env).toEqual({
      [DEV_SIGNALING_PORT_ENV]: String(PICKED_PORT),
    });
  });

  it.each([
    ["builds a stale CLI before", false, [["run-to-completion", CLI_BUILD]]],
    ["does not build a current CLI before", true, []],
  ])("%s the console starts, and watches it", async (_what, current, built) => {
    const h = harness({ cliIsCurrent: current });
    const loop = runDevLoop({ appScript: "dev:console", ...h.controls });
    await h.started;
    h.watchers[1].exit(0);
    await loop;

    expect(CLI_APP_SCRIPTS).toEqual(["dev:console"]);
    expect(h.order).toEqual([
      ...built,
      ["watcher", CLI_WATCHER],
      ["watcher", ["run", "dev:console", "-w", CONSOLE_WORKSPACE]],
    ]);
  });

  it("starts nothing when the CLI build fails, or a signal ends it", async () => {
    for (const [options, code] of [
      [{ buildCode: 3 }, 3],
      [{ teardownSignal: () => "SIGTERM" }, 143],
    ]) {
      const h = harness(options);
      expect(
        await runDevLoop({ appScript: "dev:console", ...h.controls }),
      ).toBe(code);
      expect(h.watchers).toEqual([]);
    }
  });

  it.each(["dev", "dev:console"])(
    "takes %s's other side down when either exits",
    async (appScript) => {
      for (const first of [0, 1]) {
        const h = harness();
        const loop = runDevLoop({ appScript, ...h.controls });
        await h.started;
        h.watchers[first].exit(7);
        expect(await loop).toBe(7);
        expect(h.watchers[1 - first].killed).toEqual(["SIGTERM"]);
      }
    },
  );

  it("starts no app server when the broker never answers or exits first", async () => {
    const silent = harness({ signalingAnswers: Promise.resolve(false) });
    expect(await runDevLoop({ appScript: "dev", ...silent.controls })).toBe(1);
    expect(silent.watchers).toHaveLength(1);
    expect(silent.watchers[0].killed).toEqual(["SIGTERM"]);

    const gone = harness({ signalingAnswers: new Promise(() => {}) });
    const loop = runDevLoop({ appScript: "dev", ...gone.controls });
    await new Promise((resolveSoon) => setTimeout(resolveSoon, 0));
    gone.watchers[0].exit(5);
    expect(await loop).toBe(5);
    expect(gone.watchers).toHaveLength(1);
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

// A workspace whose one script runs a node process that records its own pid and
// then stays up, reproducing the shape the dev loop tears down: npm, the shell
// npm runs the script through, and the tool underneath. It never finishes, so it
// also stands in for the initial CLI build a signal arrives in the middle of.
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
describe.skipIf(ON_WINDOWS)("a teardown signal during the CLI build", () => {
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
      appScript: "dev:console",
      isCliCurrent: () => false,
      runToCompletion: () =>
        teardown.track(startProcess(["--prefix", root, "run", "build"])).exited,
      startWatcher: (args) => {
        started.push(args);
        return { kill: () => {}, exited: Promise.resolve(0) };
      },
      pickSignalingPort: async () => PICKED_PORT,
      teardownSignal: teardown.signal,
    });

    await until(() => existsSync(pidFile), 60_000, "the CLI build to start");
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

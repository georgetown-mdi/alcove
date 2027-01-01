import { dirname, resolve } from "node:path";
import { createServer } from "node:net";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { spawnRunnerBound } from "@alcove/testkit/runnerBoundProcess";

import type { ChildProcess } from "node:child_process";

// Shared production-build harness for the integration suites that drive the
// real built app: resolve and probe the built outputs, probe a free loopback
// port, spawn the console server's `dist/console-server/main.mjs` through
// `@alcove/testkit/runnerBoundProcess`, and wait for it to answer HTTP. The
// hosted static site has no server of its own; the static-host harness
// (test/staticHost/server.ts) serves it.

// The server is ready once it answers HTTP and has failed once it exits (see
// waitForRoot); this bounds only one that does neither. A spawn is slow to
// first answer on a loaded host.
const READY_TIMEOUT_MS = 30_000;

const here = dirname(fileURLToPath(import.meta.url));

/** `apps/web`, the working directory a built server is spawned from. */
export const webRoot = resolve(here, "../..");

/** `apps/console`, where the console server's build and its client's are. */
export const consoleRoot = resolve(webRoot, "../console");

/** The console server entry `npm run build:console-server -w apps/console`
 * emits. */
export const consoleEntry = resolve(
  consoleRoot,
  "dist/console-server/main.mjs",
);

/** The document of the client `npm run build:console -w apps/web` emits, which
 * the console server serves from beside its own directory. */
export const consoleClientIndex = resolve(
  consoleRoot,
  "dist/console/index.html",
);

/** The commands that produce {@link consoleEntry} and
 * {@link consoleClientIndex}. */
export const CONSOLE_BUILD_COMMAND =
  "npm run build:console -w apps/web && npm run build:console-server -w apps/console";

/** The static site `npm run build -w apps/web` writes, served by the
 * static-host harness (test/staticHost/server.ts). */
export const hostedOutput = resolve(webRoot, "dist/hosted");

/** The command that produces {@link hostedOutput}, quoted in the guard's
 * message so a failing run says how to fix itself. The static host serves over
 * http, where the app refuses a wss: address, so it names a loopback ws:
 * address. */
export const HOSTED_BUILD_COMMAND =
  "VITE_SIGNALING_SERVER_URL=ws://127.0.0.1/api/ npm run build -w apps/web";

/** Set to `1` to run the integration project without a production build: the
 * built-server suites skip instead of failing it (see requireProdBuild.ts). */
export const ALLOW_MISSING_BUILD_ENV = "ALCOVE_ALLOW_MISSING_WEB_BUILD";

/** The hosted build-presence predicate, probed at import: the guard fails the
 * project on it, and every suite that serves the hosted site gates itself on
 * it, so an absent build cannot mean one thing to the guard and another to a
 * suite. */
export const hasHostedBuild = existsSync(resolve(hostedOutput, "index.html"));

/** {@link hasHostedBuild}'s counterpart for the console server and the client
 * it serves, both of which it needs to start. */
export const hasConsoleBuild =
  existsSync(consoleEntry) && existsSync(consoleClientIndex);

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Ask the OS for a free loopback TCP port so a spawned server never collides
 * with the shared globalSetup dev server (or anything else). There is a small,
 * accepted TOCTOU window between closing this probe and the spawned server's own
 * bind; nothing here contends for ephemeral ports (the dev server uses a fixed
 * port), so a collision is improbable, and waitForRoot reports it promptly as an
 * early-exit error rather than a confusing readiness timeout. */
export function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (typeof address !== "object" || address === null) {
        probe.close(() =>
          reject(new Error("could not determine a free port from the probe")),
        );
        return;
      }
      const port = address.port;
      probe.close(() => resolvePort(port));
    });
  });
}

export async function httpAccepts(
  url: string,
  timeoutMs: number,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    // Release the socket: callers poll and read neither body.
    await res.body?.cancel();
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function waitForRoot(
  url: string,
  proc: ChildProcess,
  getLaunchError: () => Error | undefined,
): Promise<void> {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  for (;;) {
    // Report an early exit (a port collision, a missing/broken build) with its
    // real cause, instead of polling a server that is never coming up until the
    // readiness deadline and then reporting a misleading timeout. A spawn/exec
    // failure that shows as a child `error` event (rather than an exit) leaves
    // exitCode/signalCode null, so also re-throw a captured launch error here.
    const launchError = getLaunchError();
    if (launchError) throw launchError;
    if (proc.exitCode !== null || proc.signalCode !== null)
      throw new Error(
        `production server exited before becoming ready ` +
          `(code ${proc.exitCode}, signal ${proc.signalCode})`,
      );
    if (await httpAccepts(url, 1_000)) return;
    if (Date.now() >= deadline)
      throw new Error(`production server did not answer ${url} in time`);
    await sleep(250);
  }
}

/** A spawned production server: the child process, `stop` to end it with every
 * process it started, and a live view of any launch error captured off its
 * `error` event (persistent for the child's whole life, so a post-launch
 * spawn/exec failure is exposed and a stray error cannot crash the worker as an
 * unhandled EventEmitter `error`). */
export interface ProdServer {
  child: ChildProcess;
  getLaunchError: () => Error | undefined;
  stop: () => Promise<void>;
}

/** Spawn the console server, {@link consoleEntry}, on `port` with the console
 * profile, bound to loopback. `extraEnv` merges over the inherited
 * environment, for suites that enable the job API at boot. */
export function spawnConsoleServer(
  port: number,
  extraEnv: NodeJS.ProcessEnv = {},
): Promise<ProdServer> {
  return spawnServer(consoleEntry, {
    ...process.env,
    PORT: String(port),
    HOST: "127.0.0.1",
    VITE_DEPLOYMENT_PROFILE: "console",
    ...extraEnv,
  });
}

/** Spawn `node entry` with `env`, ending with the test runner however that
 * ends. Yields one tick so a spawn failure is reported before returning. */
async function spawnServer(
  entry: string,
  env: NodeJS.ProcessEnv,
): Promise<ProdServer> {
  const { child, stop } = spawnRunnerBound("node", [entry], {
    cwd: webRoot,
    env,
  });
  // Nothing reads the output, and a full pipe would stall the server.
  child.stdout.resume();
  child.stderr.resume();

  let launchError: Error | undefined;
  child.on("error", (err) => {
    launchError = err;
  });
  await new Promise<void>((r) => setImmediate(r));
  if (launchError) throw launchError;

  return { child, getLaunchError: () => launchError, stop };
}

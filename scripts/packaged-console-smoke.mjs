#!/usr/bin/env node
// Starts an installed console, runs exchanges through its job API as its page
// does, and stops them. native_package.yaml runs it on the native Windows
// install its MSI made:
//
//   node scripts/packaged-console-smoke.mjs <command> [<argument>...]
//
// <command> and its arguments start the console: on Windows, alcove serve.
// Elsewhere, name node and the server entry of a runtime that
// scripts/stage-runtime.mjs staged outside the checkout:
//
//   node scripts/packaged-console-smoke.mjs \
//     node <out-dir>/apps/console/dist/console-server/main.mjs
//
// Each run is one party of a shared-folder exchange whose partner never comes,
// so it waits with its own file in the shared folder. A run stopped cleanly
// removes that file, and one ended abruptly leaves it. The working folder is
// inside the shared one, which the CLI warns of on its event stream before it
// waits: a run with no partner has no other event of the CLI's.
//
// The script cancels one run through the job API, reading its events to their
// end, then stops the server with a run waiting, twice: on Windows by Ctrl+C
// and by closing its window (native/windows/launcher/run-in-window.ps1),
// elsewhere by SIGINT and by SIGTERM.
//
// The console's folders are set through the JOB_ variables, in a folder under
// the system's temporary folder. What the server printed is shown on a failure
// only. Exit 0 when every check passes, 1 when one fails, 2 on wrong usage.

import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ON_WINDOWS = process.platform === "win32";
/** For any one wait: longer than run-in-window.ps1's own, which ends the server. */
const WAIT_MS = 30_000;
/** run-in-window.ps1's exit code for a command it had to end. */
const ENDED_BY_HELPER = 124;

/** The variables docs/spec/SERVER_JOB_SUBPROCESS.md lets Node add to a Windows
 * child whatever environment it is given. */
const ADDED_BY_NODE_ON_WINDOWS = [
  "HOMEDRIVE",
  "HOMEPATH",
  "LOGONSERVER",
  "PATH",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "USERDOMAIN",
  "USERNAME",
  "USERPROFILE",
  "WINDIR",
];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(what, check) {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline)
      throw new Error(`${what}: not within ${WAIT_MS / 1000} seconds`);
    await sleep(100);
  }
}

function expectEqual(actual, expected, what) {
  const [got, wanted] = [JSON.stringify(actual), JSON.stringify(expected)];
  if (got !== wanted) throw new Error(`${what} is ${got}, expected ${wanted}`);
}

function freePort() {
  return new Promise((done, fail) => {
    const probe = createServer().once("error", fail);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}

/**
 * Start the console on `folders`, and return its address, what it printed, and
 * `stop(how)`, which resolves with its exit code.
 */
async function startConsole(command, folders) {
  const port = await freePort();
  const [output, errors] = ["server.out", "server.err"].map((name) =>
    join(folders.root, name),
  );
  const [program, ...args] = ON_WINDOWS
    ? [
        "pwsh",
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        join(REPO_ROOT, "native/windows/launcher/run-in-window.ps1"),
        "-Output",
        output,
        "-Errors",
        errors,
        ...command,
      ]
    : command;
  const files = ON_WINDOWS
    ? ["inherit", "inherit"]
    : [openSync(output, "w"), openSync(errors, "w")];
  const child = spawn(program, args, {
    cwd: folders.root,
    stdio: ["pipe", ...files],
    env: {
      ...process.env,
      VITE_DEPLOYMENT_PROFILE: "console",
      PORT: String(port),
      JOB_DATA_ROOT: folders.work,
      JOB_RENDEZVOUS_DIR: folders.shared,
      JOB_SFTP_CREDENTIAL_DIR: folders.credentials,
    },
  });
  if (!ON_WINDOWS) files.forEach(closeSync);
  let exitCode;
  child.once("error", (error) => (exitCode = error.message));
  child.once("exit", (code, signal) => (exitCode ??= code ?? signal));
  const exited = async () => {
    await until("the server's exit", () => exitCode !== undefined);
    return exitCode;
  };
  const server = {
    url: `http://127.0.0.1:${port}/api/jobs`,
    printed: () =>
      [output, errors]
        .map((path) => {
          try {
            return readFileSync(path, "utf8");
          } catch {
            return "";
          }
        })
        .join(""),
    stop: async (how) => {
      if (ON_WINDOWS) child.stdin.end(`${how}\n`);
      else child.kill(how);
      return exited();
    },
    // Ends a server still running, as after a cancelled run or a failure.
    end: async () => {
      if (ON_WINDOWS) child.stdin.destroy();
      else child.kill("SIGTERM");
      await exited().catch(() => child.kill("SIGKILL"));
    },
  };
  try {
    await until("the server's first answer", async () => {
      if (exitCode !== undefined)
        throw new Error(`the server exited ${exitCode} before it answered`);
      return fetch(`${server.url}/slot`).then(
        ({ ok }) => ok,
        () => false,
      );
    });
  } catch (error) {
    await server.end();
    throw new Error(`${error.message}\n${server.printed()}`, { cause: error });
  }
  return server;
}

async function api(server, path, init) {
  const response = await fetch(`${server.url}${path}`, {
    ...init,
    signal: AbortSignal.timeout(WAIT_MS),
  });
  if (!response.ok)
    throw new Error(
      `${init?.method ?? "GET"} ${path} answered ${response.status}: ${await response.text()}`,
    );
  return response;
}

const WORKING_FOLDER = "Working folder";

function runFilesIn({ shared }) {
  return readdirSync(shared).filter((name) => name !== WORKING_FOLDER);
}

/** Start a run and return its id once it waits in the shared folder. */
async function startWaitingRun(server, folders) {
  const created = await api(server, "", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      mode: "zeroSetup",
      channel: "filedrop",
      inputFile: { name: "input.csv" },
    }),
  });
  const { id } = await created.json();
  await until("the run's file in the shared folder", async () => {
    const status = await (await api(server, `/${id}`)).json();
    if (status.terminal !== null)
      throw new Error(`the run ended early: ${JSON.stringify(status)}`);
    return runFilesIn(folders).length > 0;
  });
  return id;
}

/** Every event of a run, read until the server closes the stream. */
async function eventsOf(server, id) {
  const text = await (await api(server, `/${id}/events`)).text();
  return [...text.matchAll(/^data: (.*)$/gm)].map(([, data]) =>
    JSON.parse(data),
  );
}

async function cancelRun(server, folders) {
  const id = await startWaitingRun(server, folders);
  const reading = eventsOf(server, id);
  await api(server, `/${id}/cancel`, { method: "POST" });
  const events = await reading;
  const names = events.map(({ type, source }) => source ?? type);
  if (!events.some(({ source }) => source === "runFilesInSharedFolder"))
    throw new Error(`no warning of the CLI's among the events: ${names}`);
  expectEqual(events.at(-1).cancelled, true, "the last event's cancelled");
  const { status, terminal } = await (await api(server, `/${id}`)).json();
  expectEqual(status, "cancelled", "the run's status");
  expectEqual(terminal.exitCode, 130, "the CLI's exit code");
  expectEqual(runFilesIn(folders), [], "the run's files in the shared folder");
}

async function stopServerDuringRun(server, folders, how) {
  await startWaitingRun(server, folders);
  const start = Date.now();
  const exitCode = await server.stop(how);
  const seconds = ((Date.now() - start) / 1000).toFixed(1);
  const left = runFilesIn(folders);
  // Windows may end a process whose window closed before it returns its code.
  const stopped =
    how === "close-window" ? exitCode !== ENDED_BY_HELPER : exitCode === 0;
  if (!stopped || left.length > 0)
    throw new Error(
      `the server's exit code was ${exitCode}, ${seconds} s after ${how}` +
        `${exitCode === ENDED_BY_HELPER ? " (still running, so ended by the helper)" : ""}` +
        `, and the run left in the shared folder: ${left.join() || "nothing"}`,
    );
}

function checkVariablesAddedByNode() {
  const { stdout } = spawnSync(
    process.execPath,
    ["-p", "Object.keys(process.env).join()"],
    { env: {}, encoding: "utf8" },
  );
  const names = stdout.trim().toUpperCase().split(",");
  const unlisted = names.filter(
    (name) => !ADDED_BY_NODE_ON_WINDOWS.includes(name),
  );
  expectEqual(unlisted, [], "what Node adds beyond the variables listed");
}

/** Run `drive` against a console started on new folders, and end it. */
async function withConsole(command, drive) {
  // The native call expands the 8.3 short name a Windows TEMP path can hold.
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "alcove packaged console ")),
  );
  const folders = {
    root,
    work: join(root, "Shared folder", WORKING_FOLDER),
    shared: join(root, "Shared folder"),
    credentials: join(root, "credentials"),
  };
  let server;
  try {
    mkdirSync(folders.work, { recursive: true });
    copyFileSync(
      join(REPO_ROOT, "test_data", "fake_data_1.csv"),
      join(folders.work, "input.csv"),
    );
    server = await startConsole(command, folders);
    await drive(server, folders);
  } catch (error) {
    throw new Error(`${error.message}\n${server?.printed() ?? ""}`, {
      cause: error,
    });
  } finally {
    await server?.end();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function main(command) {
  const stops = ON_WINDOWS ? ["ctrl-c", "close-window"] : ["SIGINT", "SIGTERM"];
  const checks = {
    ...(ON_WINDOWS
      ? {
          "Node adds only the listed variables to a child":
            checkVariablesAddedByNode,
        }
      : {}),
    "a cancelled run cleans up and is reported as cancelled": () =>
      withConsole(command, cancelRun),
    ...Object.fromEntries(
      stops.map((how) => [
        `${how} stops the server once its run has cleaned up`,
        () =>
          withConsole(command, (server, folders) =>
            stopServerDuringRun(server, folders, how),
          ),
      ]),
    ),
  };
  let failures = 0;
  for (const [title, check] of Object.entries(checks)) {
    const start = Date.now();
    const seconds = () => ((Date.now() - start) / 1000).toFixed(1);
    try {
      await check();
      console.log(`ok: ${title} (${seconds()} s)`);
    } catch (error) {
      failures += 1;
      console.log(`FAILED: ${title} (${seconds()} s): ${error.message}`);
    }
  }
  return failures === 0 ? 0 : 1;
}

const command = process.argv.slice(2);
if (command.length === 0) {
  console.error(
    "Usage: node scripts/packaged-console-smoke.mjs <command> [<argument>...]",
  );
  process.exitCode = 2;
} else {
  process.exitCode = await main(command);
}

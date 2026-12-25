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
// It also pastes an SFTP password, and checks that its file is readable by this
// account alone and is removed with the connection. On Windows, where the
// console picks that file's folder, it checks that stopping the server removes
// it too, and that a console's start removes what an ended console left and
// nothing of a running one's.
//
// It also has the console make its signing key, and checks where the key is and
// that this account alone can read it. On Windows, where that is the account's
// Alcove folder, it then checks that a key left in the working folder is used
// where it is while the account's folder has none.
//
// The console's folders are set through the JOB_ variables, and on Windows its
// own folder through LOCALAPPDATA, in a folder under the system's temporary
// folder. What the server printed is shown on a failure only. Exit 0 when every check passes, 1 when one fails, 2 on wrong usage.

import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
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
      ...(ON_WINDOWS
        ? { LOCALAPPDATA: folders.local }
        : { JOB_SFTP_CREDENTIAL_DIR: folders.credentials }),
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

const PASTED_PASSWORD = "pasted-password-for-the-smoke-test";

/** Author an SFTP connection with a pasted password, and return its file. */
async function pasteCredential(server, folders) {
  const before = credentialFilesIn(folders);
  await api(server, "/sftp", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      host: "sftp.example.org",
      hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
      credential: { kind: "raw", value: PASTED_PASSWORD, credType: "password" },
    }),
  });
  const added = credentialFilesIn(folders).filter(
    (file) => !before.includes(file),
  );
  expectEqual(added.length, 1, "the number of files the paste wrote");
  expectEqual(readFileSync(added[0], "utf8"), PASTED_PASSWORD, "its content");
  return added[0];
}

function credentialFilesIn({ credentials }) {
  return readdirSync(credentials, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

/** What a program of Windows's own prints. */
function windowsProgram(name, ...args) {
  const path = join(process.env.SystemRoot, "System32", name);
  const { status, stdout, stderr } = spawnSync(path, args, {
    encoding: "utf8",
  });
  if (status !== 0) throw new Error(`${name} exited ${status}: ${stderr}`);
  return stdout;
}

/** Accounts that keep access to an owner-only file
 * (docs/spec/CREDENTIAL_STORAGE.md, Windows write discipline and load check). */
const WINDOWS_SYSTEM_ACCOUNTS = [
  "nt authority\\system",
  "builtin\\administrators",
];

/** Have every file made below `folder` inherit read access for all users, so
 * that one whose access list is not narrowed shows it. */
function shareWithAllUsers(folder) {
  windowsProgram("icacls.exe", folder, "/grant", "*S-1-5-32-545:(OI)(CI)R");
}

function expectReadableByThisAccountAlone(file) {
  if (!ON_WINDOWS) {
    expectEqual(statSync(file).mode & 0o777, 0o600, `the mode of ${file}`);
    return;
  }
  const account = windowsProgram("whoami.exe").trim().toLowerCase();
  const granted = windowsProgram("icacls.exe", file)
    .split(/\r?\n/)
    .filter((line) => line.includes(":("))
    .map((line) => line.replace(file, "").trim().toLowerCase());
  expectEqual(
    granted.filter(
      (entry) => !WINDOWS_SYSTEM_ACCOUNTS.includes(entry.split(":")[0]),
    ),
    [`${account}:(m)`],
    `the access list of ${file}`,
  );
}

async function checkPastedCredential(server, folders) {
  expectReadableByThisAccountAlone(await pasteCredential(server, folders));
  await api(server, "/sftp", { method: "DELETE" });
  expectEqual(credentialFilesIn(folders), [], "the pasted files left");
}

/** An id no Windows process has: they are given out from the lowest free. */
const NO_PROCESS = 2 ** 31 - 4;

async function checkSweepBesideRunningConsole(command) {
  await withConsole(command, async (server, folders) => {
    const kept = await pasteCredential(server, folders);
    const left = join(folders.credentials, String(NO_PROCESS));
    mkdirSync(left);
    writeFileSync(join(left, "credential"), PASTED_PASSWORD);
    await withConsole(
      command,
      () =>
        expectEqual(
          credentialFilesIn(folders),
          [kept],
          "the pasted files after a second console started",
        ),
      folders.local,
    );
  });
}

/** What the console answers when asked for its signing key's fingerprint, which
 * makes the key where there is none. */
async function signingFingerprint(server) {
  const response = await api(server, "/signing/fingerprint", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identity: "Smoke Test Agency" }),
  });
  return response.json();
}

function expectSigningKeyAt(answer, folder, name, created) {
  const { status, identityFileName, identityFolder } = answer;
  expectEqual(
    { status, created: answer.created, identityFileName, identityFolder },
    {
      status: "ok",
      created,
      identityFileName: name,
      identityFolder: ON_WINDOWS ? folder : undefined,
    },
    "what the console says of its signing key",
  );
}

async function checkSigningKey(server, folders) {
  const inWorkingFolder = ".alcove-signing-identity.json";
  const left = join(folders.work, inWorkingFolder);
  if (!ON_WINDOWS) {
    const answer = await signingFingerprint(server);
    expectSigningKeyAt(answer, folders.work, inWorkingFolder, true);
    expectReadableByThisAccountAlone(left);
    return;
  }
  const folder = join(folders.local, "alcove");
  const name = "alcove-signing-identity.json";
  const file = join(folder, name);
  const { accountSigningIdentity } = await (
    await api(server, "/rendezvous")
  ).json();
  expectEqual(
    accountSigningIdentity,
    {
      folder,
      fileName: name,
      inSharedFolder: false,
      inSharedFolderUncertain: false,
      alsoInWorkingFolder: false,
    },
    "where the console says its signing key will be",
  );
  const made = await signingFingerprint(server);
  expectSigningKeyAt(made, folder, name, true);
  expectReadableByThisAccountAlone(file);
  expectEqual(existsSync(left), false, "a key in the working folder");

  renameSync(file, left);
  const content = readFileSync(left, "utf8");
  const used = await signingFingerprint(server);
  expectSigningKeyAt(used, folders.work, inWorkingFolder, false);
  expectEqual(
    used.fingerprint,
    made.fingerprint,
    "the fingerprint of the key left in the working folder",
  );
  if (readFileSync(left, "utf8") !== content)
    throw new Error("the key left in the working folder was changed");
  expectEqual(existsSync(file), false, "a key in the account's folder");
}

async function stopServerDuringRun(server, folders, how) {
  await pasteCredential(server, folders);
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
  if (ON_WINDOWS)
    expectEqual(
      credentialFilesIn(folders),
      [],
      `the pasted files left after ${how}`,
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

/** Run `drive` against a console started on new folders, and end it. On
 * Windows the console's own folder is in `accountFolder`, where given. */
async function withConsole(command, drive, accountFolder) {
  // The native call expands the 8.3 short name a Windows TEMP path can hold.
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "alcove packaged console ")),
  );
  const local = accountFolder ?? join(root, "Local");
  const folders = {
    root,
    local,
    work: join(root, "Shared folder", WORKING_FOLDER),
    shared: join(root, "Shared folder"),
    credentials: ON_WINDOWS
      ? join(local, "alcove", "sftp-credentials")
      : join(root, "credentials"),
  };
  let server;
  try {
    mkdirSync(folders.work, { recursive: true });
    mkdirSync(folders.local, { recursive: true });
    if (ON_WINDOWS) shareWithAllUsers(folders.local);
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
    "a pasted password's file is this account's alone and goes with the connection":
      () => withConsole(command, checkPastedCredential),
    "the signing key is made in its place, this account's alone": () =>
      withConsole(command, checkSigningKey),
    ...(ON_WINDOWS
      ? {
          "a console's start removes what an ended console left, and nothing of a running one's":
            () => checkSweepBesideRunningConsole(command),
        }
      : {}),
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

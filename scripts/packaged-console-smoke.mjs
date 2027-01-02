#!/usr/bin/env node
// Starts an installed console, runs exchanges through its job API as its page
// does, and stops them. native_package.yaml runs it on the native Windows
// install its MSI made:
//
//   node scripts/packaged-console-smoke.mjs <console command> -- <CLI command>
//
// Each command is a program and its arguments, and starts the console or the
// CLI: on Windows, alcove serve and alcove. Elsewhere, name node and the
// entries of a runtime that scripts/stage-runtime.mjs staged outside the
// checkout:
//
//   node scripts/packaged-console-smoke.mjs \
//     node <out-dir>/apps/console/dist/console-server/main.mjs -- \
//     node --expose-gc <out-dir>/apps/cli/dist/index.js
//
// One exchange completes: the CLI command invites and the console accepts, as
// scripts/packaged-exchange-smoke.mjs does with two CLI parties, whose helpers
// and known answer it takes.
//
// Every other run is one party of a shared-folder exchange whose partner never
// comes, so it waits with its own file in the shared folder. A run stopped cleanly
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
// account alone and is removed with the connection, or as the server stops. One
// alcove.yaml names is there after a stop, a start and an abrupt end. On
// Windows, where the console picks that file's folder, it checks that a
// console's start removes what an ended console left and nothing of a running
// one's.
//
// It also has the console make its signing key, and checks that it is in the
// account's Alcove folder and that this account alone can read it. It then
// checks that a key left in the working folder is used where it is while the
// account's folder has none.
//
// It also has the console create an invitation, and checks that the alcove.yaml
// and the key file it leaves in the working folder are this account's alone.
//
// It changes the console's folder by a path, as the page's paste box does, with
// paths it must refuse, and starts the console again to see which folder it
// remembers. Elsewhere than on Windows it sets the launcher's own variable for
// this check, since only a console the launcher started changes folder.
//
// On Windows it also starts the console as a person does, with no folder or port
// set: with port 3000 taken, twice on one folder, on another folder, from the
// home folder, the install folder and Windows' own with the folder used last
// there, and from the home folder with it gone and then back. No browser opens:
// native/windows/launcher/record-browser.mjs records the address instead.
//
// In the other checks the console's folders are set through the JOB_ variables.
// Its own folder is set through LOCALAPPDATA on Windows, and the signing key's
// through XDG_CONFIG_HOME elsewhere. All are in a folder under the system's
// temporary folder. What the server printed is shown on a failure only. Exit 0
// when every check passes, 1 when one fails, 2 on wrong usage.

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
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  EXCHANGE_TIMEOUT_MS,
  PARTIES,
  PEER_TIMEOUT_MS,
  POLL_INTERVAL_MS,
  checkMatchedRows,
  copyInput,
  importCliParty,
  sharedFolderConnection,
  terminalParty,
  withoutInvitations,
} from "./packaged-exchange-smoke.mjs";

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

/** The addresses the consoles of `folders` opened the browser at, in order. */
function openedAddresses({ opened }) {
  if (!existsSync(opened)) return [];
  return readFileSync(opened, "utf8")
    .trimEnd()
    .split("\n")
    .map((line) => {
      const { exists, args } = JSON.parse(line);
      expectEqual(
        [exists, args.length, args[0]],
        [true, 2, "url.dll,FileProtocolHandler"],
        "how the browser is opened",
      );
      return args[1];
    });
}

/** The variables of a Windows start that no check sets otherwise. */
function windowsVariables({ local, opened }) {
  const recorder = join(
    REPO_ROOT,
    "native/windows/launcher/record-browser.mjs",
  );
  return {
    LOCALAPPDATA: local,
    NODE_OPTIONS: `--import=${pathToFileURL(recorder).href}`,
    SMOKE_OPENED: opened,
  };
}

/** The variables that set a start's port and folders, on `folders`. */
async function configuredStart(folders) {
  return {
    PORT: String(await freePort()),
    JOB_DATA_ROOT: folders.work,
    JOB_RENDEZVOUS_DIR: folders.shared,
    ...(ON_WINDOWS
      ? {}
      : {
          VITE_DEPLOYMENT_PROFILE: "console",
          JOB_SFTP_CREDENTIAL_DIR: folders.credentials,
          XDG_CONFIG_HOME: folders.local,
        }),
  };
}

let starts = 0;

/**
 * Start the console in the folder `cwd` with the variables `variables` added,
 * and return its address, what it printed, and `stop(how)`, which resolves with
 * its exit code. Where `variables` sets no PORT, the address is the one the
 * console opens the browser at.
 */
async function startConsole(command, folders, variables, cwd = folders.root) {
  starts += 1;
  const [output, errors] = ["out", "err"].map((name) =>
    join(folders.root, `server-${starts}.${name}`),
  );
  const openedBefore = openedAddresses(folders).length;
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
    cwd,
    stdio: ["pipe", ...files],
    env: {
      ...process.env,
      ...(ON_WINDOWS ? windowsVariables(folders) : {}),
      ...variables,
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
  let address =
    variables.PORT === undefined
      ? undefined
      : `http://127.0.0.1:${variables.PORT}`;
  const server = {
    get address() {
      return address;
    },
    get url() {
      return `${address}/api/jobs`;
    },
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
    // Closing the helper's input ends the server's process on Windows.
    endAbruptly: async () => {
      if (ON_WINDOWS) child.stdin.destroy();
      else child.kill("SIGKILL");
      await exited();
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
      address ??= openedAddresses(folders)[openedBefore];
      if (address === undefined) return false;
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

async function api(server, path, init, timeoutMs = WAIT_MS) {
  const response = await fetch(`${server.url}${path}`, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok)
    throw new Error(
      `${init?.method ?? "GET"} ${path} answered ${response.status}: ${await response.text()}`,
    );
  return response;
}

/** A request's method and its body, `value` as JSON. */
function sending(method, value) {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  };
}

async function answerOf(server, path, init) {
  return (await api(server, path, init)).json();
}

const WORKING_FOLDER = "Working folder";

function runFilesIn({ shared }) {
  return readdirSync(shared).filter((name) => name !== WORKING_FOLDER);
}

/** Start a run and return its id once it waits in the shared folder. */
async function startWaitingRun(server, folders) {
  const { id } = await answerOf(
    server,
    "",
    sending("POST", {
      mode: "zeroSetup",
      channel: "filedrop",
      inputFile: { name: "input.csv" },
    }),
  );
  await until("the run's file in the shared folder", async () => {
    const status = await (await api(server, `/${id}`)).json();
    if (status.terminal !== null)
      throw new Error(`the run ended early: ${JSON.stringify(status)}`);
    return runFilesIn(folders).length > 0;
  });
  return id;
}

/** Every event of a run, read until the server closes the stream. */
async function eventsOf(server, id, timeoutMs = WAIT_MS) {
  const stream = await api(server, `/${id}/events`, {}, timeoutMs);
  const text = await stream.text();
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

/** One exchange the console accepts and a terminal `alcove` invites to, over
 * the console's shared folder, with the matched rows both results must have. */
async function checkCompletedExchange(server, folders, alcove) {
  const inviter = terminalParty(
    { alcove, cliParty: await importCliParty() },
    "inviter",
    join(folders.root, "Agency A"),
  );
  copyInput("acceptor", folders.work);
  const invitation = await inviter.invite();
  await inviter.connect(sharedFolderConnection(folders.shared));

  const review = await answerOf(
    server,
    "/invitation/paste",
    sending("POST", { invitation }),
  );
  expectEqual(review.status, "read", "the review of the pasted invitation");
  const { id } = await answerOf(
    server,
    "",
    sending("POST", {
      channel: "filedrop",
      side: "acceptor",
      invitationReference: review.invitationReference,
      identity: PARTIES.acceptor.identity,
      inputFile: { name: "input.csv" },
      options: {
        pollIntervalMs: POLL_INTERVAL_MS,
        peerTimeoutMs: PEER_TIMEOUT_MS,
        inactivityTimeoutMs: PEER_TIMEOUT_MS,
      },
    }),
  );
  // Both are waited for, so that a failure of one leaves no process running.
  const [events, partner] = await Promise.allSettled([
    eventsOf(server, id, EXCHANGE_TIMEOUT_MS),
    inviter.exchange(),
  ]);
  try {
    for (const { reason } of [events, partner]) if (reason) throw reason;
    expectEqual(partner.value.exitCode, 0, "the terminal alcove's exit code");
    const { status, terminal } = await answerOf(server, `/${id}`);
    if (status !== "succeeded")
      throw new Error(
        `the console's run is ${status}, expected succeeded: ${JSON.stringify(terminal)}`,
      );
    checkMatchedRows(
      await (await api(server, `/${id}/result`)).text(),
      "acceptor",
    );
    inviter.checkResult();
  } catch (error) {
    const last = JSON.stringify(events.value?.slice(-5));
    const report = partner.value ? inviter.report(partner.value) : "";
    throw new Error(
      `${error.message}\n--- the console run's last events: ${last}\n${report}`,
      { cause: error },
    );
  }
}

const PASTED_PASSWORD = "pasted-password-for-the-smoke-test";

/** Author an SFTP connection with a pasted password, and return its file. */
async function pasteCredential(server, folders) {
  const before = credentialFilesIn(folders);
  await api(
    server,
    "/sftp",
    sending("PUT", {
      host: "sftp.example.org",
      hostKeyFingerprint: `SHA256:${"A".repeat(43)}`,
      credential: { kind: "raw", value: PASTED_PASSWORD, credType: "password" },
    }),
  );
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

/** A pasted password alcove.yaml names is this account's alone, with its
 * record, after a stop, a start, and an abrupt end. */
function checkKeptCredential(command, [stop]) {
  return withFolders(async (folders) => {
    let files;
    for (const how of [stop, "end", stop]) {
      const server = await startConsole(
        command,
        folders,
        await configuredStart(folders),
      );
      try {
        if (files === undefined) {
          const kept = await pasteCredential(server, folders);
          writeFileSync(
            join(folders.work, "alcove.yaml"),
            "connection:\n  channel: sftp\n  server:\n" +
              `    host: sftp.example.org\n    password: ${JSON.stringify(`@${kept}`)}\n`,
          );
          files = [kept];
        }
        if (how === "end") await server.endAbruptly();
        else await server.stop(how);
      } finally {
        await server.end();
      }
      const left = credentialFilesIn(folders);
      expectEqual(left.length, 2, `the files left after ${how}`);
      expectEqual(left[0], files[0], `the pasted file after ${how}`);
      expectEqual(
        readFileSync(left[0], "utf8"),
        PASTED_PASSWORD,
        "its content",
      );
      left.forEach(expectReadableByThisAccountAlone);
    }
  });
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
function signingFingerprint(server) {
  return answerOf(
    server,
    "/signing/fingerprint",
    sending("POST", { identity: "Smoke Test Agency" }),
  );
}

function expectSigningKeyAt(answer, folder, name, created) {
  const { status, identityFileName, identityFolder } = answer;
  expectEqual(
    { status, created: answer.created, identityFileName, identityFolder },
    {
      status: "ok",
      created,
      identityFileName: name,
      identityFolder: folder,
    },
    "what the console says of its signing key",
  );
}

async function checkSigningKey(server, folders) {
  const inWorkingFolder = ".alcove-signing-identity.json";
  const left = join(folders.work, inWorkingFolder);
  const folder = join(folders.local, "alcove");
  const name = "alcove-signing-identity.json";
  const file = join(folder, name);
  const { signingFolderIdentity } = await (
    await api(server, "/rendezvous")
  ).json();
  expectEqual(
    signingFolderIdentity,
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
  expectSigningKeyAt(
    used,
    // The console names the working folder on Windows alone.
    ON_WINDOWS ? folders.work : undefined,
    inWorkingFolder,
    false,
  );
  expectEqual(
    used.fingerprint,
    made.fingerprint,
    "the fingerprint of the key left in the working folder",
  );
  if (readFileSync(left, "utf8") !== content)
    throw new Error("the key left in the working folder was changed");
  expectEqual(existsSync(file), false, "a key in the account's folder");
}

/** An invitation the console creates, whose two files are this account's alone
 * in a folder that passes read access on. */
async function checkCreatedInvitation(server, folders) {
  if (ON_WINDOWS) shareWithAllUsers(folders.work);
  const { token, filesKept } = await answerOf(
    server,
    "/invitation",
    sending("POST", {
      channel: "filedrop",
      side: "inviter",
      inputFile: { name: "input.csv" },
      lifetimeSeconds: 3600,
      linkageTerms: {
        identity: PARTIES.inviter.identity,
        date: "2026-01-01",
        algorithm: "psi",
        linkageStrategy: "cascade",
        output: { expectsOutput: true, shareWithPartner: true },
        deduplicate: false,
        linkageFields: [{ name: "ssn", type: "ssn" }],
        linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
      },
    }),
  );
  expectEqual(typeof token, "string", "the type of the invitation");
  expectEqual(filesKept, [], "the files there before the invitation");
  for (const name of ["alcove.yaml", ".alcove.key"])
    expectReadableByThisAccountAlone(join(folders.work, name));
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
  expectEqual(
    credentialFilesIn(folders),
    [],
    `the pasted files left after ${how}`,
  );
}

/** Expect the console to work in `folder`, and to list `names` as its inputs. */
async function expectWorkingIn(server, folder, names, when) {
  expectEqual(
    await answerOf(server, "/working-folder"),
    { folder },
    `the working folder ${when}`,
  );
  const { files } = await answerOf(server, "/inputs");
  expectEqual(
    files.map(({ name }) => name),
    names,
    `the input files listed ${when}`,
  );
}

function checkChangedFolder(command, [stop]) {
  return withFolders(async (folders) => {
    const home = join(folders.root, "Home");
    const next = join(folders.root, "Next exchange");
    for (const folder of [home, next]) mkdirSync(folder);
    copyInput("inviter", folders.work);
    writeFileSync(join(next, "next.csv"), "id\n1\n");
    // Off Windows the console's record is in the folder it is started in.
    const variables = async () => ({
      ...(await configuredStart(folders)),
      ...(ON_WINDOWS
        ? { USERPROFILE: home }
        : {
            ALCOVE_NATIVE_LAUNCHER: "1",
            HOME: home,
            LOCALAPPDATA: folders.local,
          }),
    });
    const change = (server, folder) =>
      answerOf(server, "/working-folder", sending("PUT", { folder }));

    let server = await startConsole(command, folders, await variables(), home);
    try {
      await expectWorkingIn(server, folders.work, ["input.csv"], "at first");
      expectEqual(
        await change(server, ` "${next}"\r\n`),
        { status: "changed" },
        "the answer to the pasted path",
      );
      await expectWorkingIn(server, next, ["next.csv"], "after the change");
      for (const [folder, reason] of [
        ["Next exchange", "not-a-full-path"],
        [join(folders.root, "Not there"), "not-a-folder"],
        [folders.root, "holds-credential-folder"],
      ]) {
        const answer = await change(server, folder);
        const refusal = { status: "refused", reason };
        expectEqual(answer, refusal, `the answer to ${folder}`);
        await expectWorkingIn(server, next, ["next.csv"], `after ${reason}`);
      }
      expectEqual(await server.stop(stop), 0, "the exit code");

      const restarted = { ...(await variables()), JOB_DATA_ROOT: undefined };
      server = await startConsole(command, folders, restarted, home);
      await expectWorkingIn(server, next, ["next.csv"], "at the next start");
    } catch (error) {
      throw new Error(`${error.message}\n${server.printed()}`, {
        cause: error,
      });
    } finally {
      await server.end();
    }
  });
}

function recordedConsoles({ local }) {
  return readdirSync(join(local, "alcove", "consoles"));
}

/** Hold port 3000, or leave it to the program that has it, and return what
 * lets it go. */
function takeDefaultPort() {
  return new Promise((done, fail) => {
    const holder = createServer();
    holder.once("error", (error) =>
      error.code === "EADDRINUSE" || error.code === "EACCES"
        ? done(() => {})
        : fail(error),
    );
    holder.listen(3000, "127.0.0.1", () =>
      done(() => new Promise((closed) => holder.close(closed))),
    );
  });
}

function expectPrinted(printed, text) {
  if (!printed.includes(text))
    throw new Error(`the window does not say "${text}": ${printed}`);
}

async function checkFolderPortAndRecord(command) {
  await withFolders(async (folders) => {
    const home = join(folders.root, "Home");
    const [first, second] = ["First exchange", "Second exchange"].map((name) =>
      join(folders.root, name),
    );
    for (const folder of [home, first, second]) mkdirSync(folder);
    const variables = {
      USERPROFILE: home,
      ...Object.fromEntries(
        [
          "PORT",
          "HOST",
          "JOB_DATA_ROOT",
          "JOB_RENDEZVOUS_DIR",
          "VITE_DEPLOYMENT_PROFILE",
        ].map((name) => [name, undefined]),
      ),
    };
    const running = [];
    const start = async (cwd) => {
      const server = await startConsole(command, folders, variables, cwd);
      running.push(server);
      return server;
    };
    const stopAll = async () => {
      for (const server of running.splice(0))
        expectEqual(await server.stop("ctrl-c"), 0, "the exit code");
      expectEqual(recordedConsoles(folders), [], "the consoles recorded");
    };
    const releasePort = await takeDefaultPort();
    try {
      const one = await start(first);
      expectPrinted(one.printed(), `Working folder: ${first}`);
      expectPrinted(one.printed(), "Port 3000 is in use");

      const [program, ...args] = command;
      const again = spawnSync(program, args, {
        cwd: first,
        encoding: "utf8",
        env: { ...process.env, ...windowsVariables(folders), ...variables },
        timeout: WAIT_MS,
      });
      expectEqual(again.status, 0, "the second start's exit code");
      expectPrinted(again.stdout, "A console is already running");
      expectEqual(
        openedAddresses(folders),
        [one.address, one.address],
        "the addresses opened by two starts on one folder",
      );
      expectEqual(recordedConsoles(folders).length, 1, "the consoles recorded");

      const two = await start(second);
      expectPrinted(two.printed(), `Working folder: ${second}`);
      expectEqual(two.address === one.address, false, "one address for two");
      await api(one, "/slot");
      expectEqual(recordedConsoles(folders).length, 2, "the consoles recorded");
      await stopAll();
      await releasePort();

      const installed = dirname(
        windowsProgram("where.exe", command[0]).split(/\r?\n/)[0],
      );
      const system = join(process.env.SystemRoot, "System32");
      for (const folder of [home, installed, system]) {
        const resumed = await start(folder);
        expectPrinted(resumed.printed(), `Working folder: ${second}`);
        await stopAll();
      }

      rmSync(second, { recursive: true });
      const fallback = join(home, "Alcove");
      const replaced = await start(home);
      expectPrinted(replaced.printed(), `${second}, is not there`);
      expectPrinted(replaced.printed(), `Working folder: ${fallback}`);
      expectEqual(existsSync(fallback), true, "the default folder is there");
      await stopAll();
      mkdirSync(second);
      const back = await start(home);
      expectPrinted(back.printed(), `Working folder: ${second}`);
      await stopAll();
    } catch (error) {
      const printed = running.map((server) => server.printed()).join("\n");
      throw new Error(`${error.message}\n${printed}`, { cause: error });
    } finally {
      for (const server of running) await server.end();
      await releasePort();
    }
  });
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

/** Run `drive` on new folders, and remove them. On Windows the console's own
 * folder is in `accountFolder`, where given. */
async function withFolders(drive, accountFolder) {
  // The native call expands the 8.3 short name a Windows TEMP path can hold.
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "alcove packaged console ")),
  );
  const local = accountFolder ?? join(root, "Local");
  const folders = {
    root,
    local,
    opened: join(root, "opened.jsonl"),
    work: join(root, "Shared folder", WORKING_FOLDER),
    shared: join(root, "Shared folder"),
    credentials: ON_WINDOWS
      ? join(local, "alcove", "sftp-credentials")
      : join(root, "credentials"),
  };
  try {
    mkdirSync(folders.work, { recursive: true });
    mkdirSync(folders.local, { recursive: true });
    if (ON_WINDOWS) shareWithAllUsers(folders.local);
    await drive(folders);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Run `drive` against a console started on new folders, and end it. */
function withConsole(command, drive, accountFolder) {
  return withFolders(async (folders) => {
    let server;
    try {
      copyFileSync(
        join(REPO_ROOT, "test_data", "fake_data_1.csv"),
        join(folders.work, "input.csv"),
      );
      server = await startConsole(
        command,
        folders,
        await configuredStart(folders),
      );
      await drive(server, folders);
    } catch (error) {
      throw new Error(`${error.message}\n${server?.printed() ?? ""}`, {
        cause: error,
      });
    } finally {
      await server?.end();
    }
  }, accountFolder);
}

async function main(command, alcove) {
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
    "an exchange between the console and a terminal alcove matches the shared records in both results":
      () =>
        withConsole(command, (server, folders) =>
          checkCompletedExchange(server, folders, alcove),
        ),
    "a pasted path moves the console, which remembers it, and an unusable one does not":
      () => checkChangedFolder(command, stops),
    "a pasted password's file is this account's alone and goes with the connection":
      () => withConsole(command, checkPastedCredential),
    "a pasted password alcove.yaml names outlasts a stop, a start and an abrupt end":
      () => checkKeptCredential(command, stops),
    "the signing key is made in its place, this account's alone": () =>
      withConsole(command, checkSigningKey),
    "the files of an invitation the console creates are this account's alone":
      () => withConsole(command, checkCreatedInvitation),
    ...(ON_WINDOWS
      ? {
          "a console's start removes what an ended console left, and nothing of a running one's":
            () => checkSweepBesideRunningConsole(command),
          "a start picks its folder and port, and shows the console already on its folder":
            () => checkFolderPortAndRecord(command),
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
      console.log(
        `FAILED: ${title} (${seconds()} s): ${withoutInvitations(error.message)}`,
      );
    }
  }
  return failures === 0 ? 0 : 1;
}

const given = process.argv.slice(2);
const separator = given.indexOf("--");
const [command, alcove] = [
  given.slice(0, separator),
  given.slice(separator + 1),
];
if (separator < 1 || alcove.length === 0) {
  console.error(
    "Usage: node scripts/packaged-console-smoke.mjs <console command> -- <CLI command>",
  );
  process.exitCode = 2;
} else {
  process.exitCode = await main(command, alcove);
}

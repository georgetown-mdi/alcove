#!/usr/bin/env node
// Runs three two-party exchanges between processes of an installed `alcove`,
// one per channel the CLI conducts: a shared folder, an SFTP server and WebRTC.
// native_package.yaml runs it on the unzipped native Windows install:
//
//   node scripts/packaged-exchange-smoke.mjs <command> [<argument>...]
//
// <command> and its arguments start the installed CLI: the path of alcove.exe
// on Windows. Elsewhere, name node and the CLI entry of a runtime that
// scripts/stage-runtime.mjs staged outside the checkout:
//
//   node scripts/packaged-exchange-smoke.mjs \
//     node --expose-gc <out-dir>/apps/cli/dist/index.js
//
// Each exchange follows docs/CLI.md, Your first recurring exchange: one party
// invites, the other accepts, each fills in its connection and runs
// `alcove check`, and both run `alcove exchange` on a test_data file. The
// matched rows in each result file are compared with the ones the two files
// share.
//
// The parties run in folders under the system's temporary folder. The SFTP
// server and the coordination server run from this checkout, on loopback, and
// the WebRTC parties name a STUN address nothing answers on, so nothing off
// this machine is contacted. The party keys are made for the run, and what a
// party printed is shown on a failure only, without its invitation, which
// holds the shared secret.
//
// It runs every exchange whether or not an earlier one failed. Exit 0 when all
// three pass, 1 when one fails, 2 on wrong usage.

import { spawn } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BROKER_ROOT = join(REPO_ROOT, "packages", "peerjs-broker");

// tsx is a dependency of the workspaces that use it, the broker's among them.
const fromBroker = createRequire(join(BROKER_ROOT, "package.json"));
const TSX = pathToFileURL(fromBroker.resolve("tsx")).href;
const TSX_API = pathToFileURL(fromBroker.resolve("tsx/esm/api")).href;

/** The records the two test_data files share, each with its row, counted from 0, in each file. */
export const SHARED_RECORDS = [
  { id: "159859483", inviterRow: 0, acceptorRow: 10 },
  { id: "165562801", inviterRow: 1, acceptorRow: 11 },
  { id: "175019049", inviterRow: 2, acceptorRow: 12 },
  { id: "124197708", inviterRow: 3, acceptorRow: 13 },
  { id: "113213643", inviterRow: 4, acceptorRow: 14 },
  { id: "147294419", inviterRow: 5, acceptorRow: 15 },
  { id: "199715997", inviterRow: 6, acceptorRow: 16 },
  { id: "122164914", inviterRow: 7, acceptorRow: 17 },
  { id: "176299300", inviterRow: 8, acceptorRow: 18 },
  { id: "196435642", inviterRow: 9, acceptorRow: 19 },
];

const PARTIES = {
  inviter: {
    identity: "Smoke Agency A",
    input: "fake_data_1.csv",
    header: "Person_ID,partner_row",
    partnerRow: "acceptorRow",
  },
  acceptor: {
    identity: "Smoke Agency B",
    input: "fake_data_2.csv",
    header: "Client_ID,partner_row",
    partnerRow: "inviterRow",
  },
};

const COMMAND_TIMEOUT_MS = 60_000;
/** A party's wait for its partner, short of the limit on a whole exchange. */
const PEER_TIMEOUT_MS = 120_000;
const EXCHANGE_TIMEOUT_MS = 240_000;
const BROKER_START_TIMEOUT_MS = 30_000;
const POLL_INTERVAL_MS = 200;
const UNREACHABLE_STUN = "stun:127.0.0.1:9";

/** `text` with each run of base64url characters long enough to be an invitation replaced. */
export function withoutInvitations(text) {
  return text.replaceAll(/[A-Za-z0-9_-]{100,}/g, "<invitation withheld>");
}

/** Throws unless the result file `text` has exactly the shared records, as `role` sees them. */
export function checkMatchedRows(text, role) {
  const { header, partnerRow } = PARTIES[role];
  const [firstLine, ...lines] = text.trimEnd().split(/\r?\n/);
  if (firstLine !== header && !firstLine.startsWith(`${header},`)) {
    throw new Error(
      `the ${role}'s result starts with the columns ${firstLine}, expected ${header}`,
    );
  }
  const matched = lines
    .map((line) => line.split(",").slice(0, 2).join(","))
    .sort();
  const expected = SHARED_RECORDS.map(
    (record) => `${record.id},${record[partnerRow]}`,
  ).sort();
  if (matched.join("\n") !== expected.join("\n")) {
    throw new Error(
      `the ${role}'s result matched (${header}):\n${matched.join("\n")}\nexpected:\n${expected.join("\n")}`,
    );
  }
}

/** A path or other string as a YAML scalar: a JSON string is one, with a Windows path's backslashes escaped. */
const yamlString = (value) => JSON.stringify(value);

/** Runs `alcove <args>` in `cwd` to its end or its time limit. Never rejects. */
function runAlcove(alcove, args, cwd, timeoutMs) {
  const [command, ...prefix] = alcove;
  return new Promise((done) => {
    const child = spawn(command, [...prefix, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let ending;
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => (output += chunk));
    }
    // On Windows this ends alcove.exe, whose job object ends its node.exe.
    const limit = setTimeout(() => {
      ending = `was ended at its limit of ${timeoutMs / 1000} seconds`;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.once("error", (error) => {
      clearTimeout(limit);
      done({ ok: false, ending: `did not run: ${error.message}`, output });
    });
    child.once("close", (code, signal) => {
      clearTimeout(limit);
      ending ??= `exited ${code ?? signal}`;
      done({ ok: ending === "exited 0", ending, output });
    });
  });
}

const reportOf = (role, args, { ending, output }) =>
  `--- the ${role}'s alcove ${args[0]} ${ending}. It printed:\n${withoutInvitations(output)}`;

async function runStep(alcove, role, args, cwd) {
  const run = await runAlcove(alcove, args, cwd, COMMAND_TIMEOUT_MS);
  if (!run.ok) throw new Error(reportOf(role, args, run));
  return run;
}

/**
 * Sets up the two parties in `root`, runs their exchange over the connection
 * `connectionBlock(role, folder)` returns, and checks both results.
 */
async function exchange({ alcove, root, connectionBlock, cliParty }) {
  const folders = {
    inviter: join(root, "Agency A"),
    acceptor: join(root, "Agency B"),
  };
  const roles = Object.keys(PARTIES);
  for (const role of roles) {
    mkdirSync(folders[role]);
    copyFileSync(
      join(REPO_ROOT, "test_data", PARTIES[role].input),
      join(folders[role], "input.csv"),
    );
  }

  const invited = await runStep(
    alcove,
    "inviter",
    ["invite", "--identity", PARTIES.inviter.identity, "input.csv"],
    folders.inviter,
  );
  writeFileSync(
    join(folders.acceptor, "invitation.txt"),
    `${cliParty.invitationFrom(invited)}\n`,
    { mode: 0o600 },
  );
  await runStep(
    alcove,
    "acceptor",
    [
      "accept",
      "--identity",
      PARTIES.acceptor.identity,
      "--consent-to-terms",
      "@invitation.txt",
      "input.csv",
    ],
    folders.acceptor,
  );
  for (const role of roles) {
    cliParty.fillInConnection(
      join(folders[role], "alcove.yaml"),
      ["connection:", ...connectionBlock(role, folders[role]), ""].join("\n"),
    );
    await runStep(alcove, role, ["check"], folders[role]);
  }

  const args = ["exchange", "input.csv", "results"];
  const runs = await Promise.all(
    roles.map((role) =>
      runAlcove(alcove, args, folders[role], EXCHANGE_TIMEOUT_MS),
    ),
  );
  try {
    if (runs.some(({ ok }) => !ok)) throw new Error("a party did not exit 0");
    for (const role of roles) {
      const result = cliParty.resultFileIn(join(folders[role], "results"));
      checkMatchedRows(readFileSync(result, "utf8"), role);
    }
  } catch (error) {
    const reports = runs.map((run, index) => reportOf(roles[index], args, run));
    throw new Error([error.message, ...reports].join("\n"), { cause: error });
  }
}

const fileSyncOptions = [
  "  options:",
  `    poll_interval_ms: ${POLL_INTERVAL_MS}`,
  `    peer_timeout_ms: ${PEER_TIMEOUT_MS}`,
  `    inactivity_timeout_ms: ${PEER_TIMEOUT_MS}`,
];

async function sharedFolderExchange(context) {
  const shared = join(context.root, "Shared folder");
  mkdirSync(shared);
  await exchange({
    ...context,
    connectionBlock: () => [
      "  channel: filedrop",
      `  path: ${yamlString(shared)}`,
      ...fileSyncOptions,
    ],
  });
}

async function sftpExchange(context) {
  const { startInProcessSftpServer } = await context.importTypeScript(
    "../apps/cli/test/sftpServer/inProcessServer.ts",
  );
  const server = await startInProcessSftpServer();
  const { host, port, backingDir, remoteRoot } = server.handle;
  const accounts = {
    inviter: server.handle.usera,
    acceptor: server.handle.userb,
  };
  try {
    mkdirSync(join(backingDir, "exchange"));
    await exchange({
      ...context,
      connectionBlock: (role, folder) => {
        const account = accounts[role];
        writeFileSync(join(folder, "id_ecdsa"), account.privateKey, {
          mode: 0o600,
        });
        return [
          "  channel: sftp",
          "  server:",
          `    host: ${host}`,
          `    port: ${port}`,
          `    username: ${account.username}`,
          '    private_key: "@./id_ecdsa"',
          `    host_key_fingerprint: ${yamlString(account.hostKeyFingerprint)}`,
          `    path: ${yamlString(`${remoteRoot}/exchange`)}`,
          ...fileSyncOptions,
        ];
      },
    });
  } finally {
    await server.stop();
  }
}

/**
 * Starts the coordination server on a loopback port of its own. It runs in one
 * node process with tsx's loader, not through tsx's command, whose own child
 * would outlive it on Windows, where ending a process does not end its
 * children.
 */
async function startBroker() {
  const child = spawn(
    process.execPath,
    ["--import", TSX, join(BROKER_ROOT, "src", "standalone.ts")],
    { cwd: BROKER_ROOT, stdio: ["ignore", "pipe", "pipe"] },
  );
  const exited = new Promise((done) => child.once("close", done));
  let output = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => (output += chunk));
  const stop = async () => {
    child.kill("SIGKILL");
    await exited;
  };
  const port = await new Promise((started, failed) => {
    let ready = "";
    const fail = (what) =>
      failed(new Error(`the coordination server ${what}:\n${output}`));
    const limit = setTimeout(
      () => fail(`reported no port within ${BROKER_START_TIMEOUT_MS} ms`),
      BROKER_START_TIMEOUT_MS,
    );
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      ready += chunk;
      const line = /^alcove-broker (\d+)\r?\n/.exec(ready);
      if (line === null) return;
      clearTimeout(limit);
      started(Number(line[1]));
    });
    child.once("error", (error) => {
      clearTimeout(limit);
      fail(`did not run: ${error.message}`);
    });
    child.once("close", (code) => {
      clearTimeout(limit);
      fail(`exited ${code}`);
    });
  }).catch(async (error) => {
    if (child.pid !== undefined) await stop();
    throw error;
  });
  return { port, stop, output: () => output };
}

async function webRtcExchange(context) {
  const broker = await startBroker();
  try {
    await exchange({
      ...context,
      connectionBlock: (role) => [
        "  channel: webrtc",
        `  role: ${role}`,
        "  server:",
        "    host: 127.0.0.1",
        `    port: ${broker.port}`,
        "    path: /api",
        "    secure: false",
        "  stun:",
        `    - ${UNREACHABLE_STUN}`,
        "  options:",
        `    peer_timeout_ms: ${PEER_TIMEOUT_MS}`,
      ],
    });
  } catch (error) {
    throw new Error(
      `${error.message}\n--- the coordination server printed:\n${broker.output()}`,
      { cause: error },
    );
  } finally {
    await broker.stop();
  }
}

const EXCHANGES = [
  {
    title: "shared folder",
    folder: "shared-folder",
    run: sharedFolderExchange,
  },
  { title: "SFTP", folder: "sftp", run: sftpExchange },
  { title: "WebRTC", folder: "webrtc", run: webRtcExchange },
];

async function main(alcove) {
  const { tsImport } = await import(TSX_API);
  const importTypeScript = (path) => tsImport(path, import.meta.url);
  const cliParty = await importTypeScript(
    "../packages/testkit/src/cliParty.ts",
  );
  // The native call expands the 8.3 short name a Windows TEMP path can hold,
  // which a user's own folder would not have.
  const scratch = realpathSync.native(
    mkdtempSync(join(tmpdir(), "alcove packaged exchange ")),
  );
  let failures = 0;
  try {
    for (const { title, folder, run } of EXCHANGES) {
      const root = join(scratch, folder);
      mkdirSync(root);
      const start = Date.now();
      const seconds = () => ((Date.now() - start) / 1000).toFixed(1);
      try {
        await run({ alcove, root, cliParty, importTypeScript });
        console.log(
          `ok: ${title}: both parties matched the ${SHARED_RECORDS.length} shared records (${seconds()} s)`,
        );
      } catch (error) {
        failures += 1;
        console.log(`FAILED: ${title} (${seconds()} s): ${error.message}`);
      }
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
  console.log(`${EXCHANGES.length - failures} passed, ${failures} failed`);
  return failures === 0 ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const alcove = process.argv.slice(2);
  if (alcove.length === 0) {
    console.error(
      "Usage: node scripts/packaged-exchange-smoke.mjs <command> [<argument>...]",
    );
    process.exitCode = 2;
  } else {
    process.exitCode = await main(alcove);
  }
}

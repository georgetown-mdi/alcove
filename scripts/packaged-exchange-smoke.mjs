#!/usr/bin/env node
// Runs three two-party exchanges between processes of an installed `alcove`,
// one per channel the CLI conducts: a shared folder, an SFTP server and WebRTC.
// native_package.yaml runs it on the native Windows install its MSI made:
//
//   node scripts/packaged-exchange-smoke.mjs <command> [<argument>...]
//
// <command> and its arguments start the installed CLI: on Windows, alcove, which
// PATH finds, or the path of alcove.exe. Elsewhere, name node and the CLI entry of a runtime that
// scripts/stage-runtime.mjs staged outside the checkout:
//
//   node scripts/packaged-exchange-smoke.mjs \
//     node --expose-gc <out-dir>/apps/cli/dist/index.js
//
// Each exchange follows site/guides/cli-invite.md and cli-accept.md: one party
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

// tsx is a dependency of the workspaces that use it, the broker's among them.
const fromBroker = createRequire(
  join(REPO_ROOT, "packages", "peerjs-broker", "package.json"),
);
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

/** Each party's label, its input and what its result file starts with. */
export const PARTIES = {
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

// A party past its limit is killed; on Windows that ends alcove.exe, whose job
// object ends its node.exe.
const COMMAND_TIMEOUT_MS = 60_000;
/** A party's wait for its partner, short of EXCHANGE_TIMEOUT_MS. */
export const PEER_TIMEOUT_MS = 120_000;
/** The limit on a whole exchange. */
export const EXCHANGE_TIMEOUT_MS = 240_000;
export const POLL_INTERVAL_MS = 200;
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

function reportOf(role, args, { exitCode, signal, timedOut, output }) {
  const ending = timedOut
    ? "was ended at its time limit"
    : `exited ${exitCode ?? signal}`;
  return `--- the ${role}'s alcove ${args[0]} ${ending}. It printed:\n${withoutInvitations(output)}`;
}

const EXCHANGE_ARGS = ["exchange", "input.csv", "results"];

/** Copies the test_data file of `role` into `folder` as input.csv. */
export function copyInput(role, folder) {
  copyFileSync(
    join(REPO_ROOT, "test_data", PARTIES[role].input),
    join(folder, "input.csv"),
  );
}

/**
 * Makes `folder` the party `role`'s, holding its input, and returns the steps
 * that party runs there with `alcove`, the installed command. A step throws,
 * with what the command printed, where it exits other than 0. `exchange` alone
 * does not: it returns how the run ended, which `report` puts in words.
 */
export function terminalParty({ alcove, cliParty }, role, folder) {
  mkdirSync(folder);
  copyInput(role, folder);
  const start = (args, timeoutMs) =>
    cliParty.startCli({ command: alcove, args, cwd: folder, timeoutMs });
  const step = async (args) => {
    const run = await start(args, COMMAND_TIMEOUT_MS);
    if (run.exitCode !== 0) throw new Error(reportOf(role, args, run));
    return run;
  };
  const identity = ["--identity", PARTIES[role].identity];
  return {
    invite: async () =>
      cliParty.invitationFrom(await step(["invite", ...identity, "input.csv"])),
    accept: async (invitation) => {
      writeFileSync(join(folder, "invitation.txt"), `${invitation}\n`, {
        mode: 0o600,
      });
      await step([
        "accept",
        ...identity,
        "--consent-to-terms",
        "@invitation.txt",
        "input.csv",
      ]);
    },
    connect: async (connection) => {
      cliParty.fillInConnection(
        join(folder, "alcove.yaml"),
        ["connection:", ...connection, ""].join("\n"),
      );
      await step(["check"]);
    },
    exchange: () => start(EXCHANGE_ARGS, EXCHANGE_TIMEOUT_MS),
    report: (run) => reportOf(role, EXCHANGE_ARGS, run),
    checkResult: () =>
      checkMatchedRows(
        readFileSync(cliParty.resultFileIn(join(folder, "results")), "utf8"),
        role,
      ),
  };
}

/**
 * Sets up the two parties in `root`, runs their exchange over the connection
 * `connectionBlock(role, folder)` returns, and checks both results.
 */
async function exchange({ root, connectionBlock, ...context }) {
  const folders = {
    inviter: join(root, "Agency A"),
    acceptor: join(root, "Agency B"),
  };
  const inviter = terminalParty(context, "inviter", folders.inviter);
  const acceptor = terminalParty(context, "acceptor", folders.acceptor);
  await acceptor.accept(await inviter.invite());
  await inviter.connect(connectionBlock("inviter", folders.inviter));
  await acceptor.connect(connectionBlock("acceptor", folders.acceptor));

  const parties = [inviter, acceptor];
  const runs = await Promise.all(parties.map((party) => party.exchange()));
  try {
    if (runs.some(({ exitCode }) => exitCode !== 0))
      throw new Error("a party did not exit 0");
    for (const party of parties) party.checkResult();
  } catch (error) {
    const reports = runs.map((run, index) => parties[index].report(run));
    throw new Error([error.message, ...reports].join("\n"), { cause: error });
  }
}

const fileSyncOptions = [
  "  options:",
  `    poll_interval_ms: ${POLL_INTERVAL_MS}`,
  `    peer_timeout_ms: ${PEER_TIMEOUT_MS}`,
  `    inactivity_timeout_ms: ${PEER_TIMEOUT_MS}`,
];

/** The lines of a connection block over the shared folder `shared`. */
export function sharedFolderConnection(shared) {
  return [
    "  channel: filedrop",
    `  path: ${yamlString(shared)}`,
    ...fileSyncOptions,
  ];
}

async function sharedFolderExchange(context) {
  const shared = join(context.root, "Shared folder");
  mkdirSync(shared);
  await exchange({
    ...context,
    connectionBlock: () => sharedFolderConnection(shared),
  });
}

async function sftpExchange(context) {
  const { startInProcessSftpServer } = await importTypeScript(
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

async function webRtcExchange(context) {
  const { startBrokerProcess } = await importTypeScript(
    "../apps/cli/test/signaling/brokerProcess.ts",
  );
  const broker = await startBrokerProcess({ singleProcess: true });
  try {
    await exchange({
      ...context,
      connectionBlock: (role) => [
        "  channel: webrtc",
        `  role: ${role}`,
        "  server:",
        "    host: 127.0.0.1",
        `    port: ${broker.port}`,
        `    path: ${broker.path}`,
        "    secure: false",
        "  stun:",
        `    - ${UNREACHABLE_STUN}`,
        "  options:",
        `    peer_timeout_ms: ${PEER_TIMEOUT_MS}`,
      ],
    });
  } catch (error) {
    throw new Error(
      `${error.message}\n--- the coordination server printed:\n${broker.stderr()}`,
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

/** Imports the TypeScript module at `path`, relative to this file. */
async function importTypeScript(path) {
  const { tsImport } = await import(TSX_API);
  return tsImport(path, import.meta.url);
}

/** The module packages/testkit/src/cliParty.ts, which starts an `alcove`. */
export function importCliParty() {
  return importTypeScript("../packages/testkit/src/cliParty.ts");
}

async function main(alcove) {
  const cliParty = await importCliParty();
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
        await run({ alcove, root, cliParty });
        console.log(
          `ok: ${title}: both parties matched the ${SHARED_RECORDS.length} shared records (${seconds()} s)`,
        );
      } catch (error) {
        failures += 1;
        console.log(
          `FAILED: ${title} (${seconds()} s): ${withoutInvitations(error.message)}`,
        );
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

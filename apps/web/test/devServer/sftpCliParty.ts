import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";

import {
  cliEntry,
  cliIsBuilt,
  expectCliSucceeded,
  fillInConnection,
  invitationFrom,
  pairsFromResultCsv,
  resultFileIn,
  sharedSecretIn,
  startCli,
} from "@alcove/testkit/cliParty";

import { CLI_IDENTITY, CLI_PARTY_CSV } from "../liveWebrtc/legTypes.ts";
import { trackChild } from "../utils/childProcess.ts";

import type { NativeSshdHandle } from "@alcove/testkit/nativeSshd";

/**
 * The `alcove` party of the browser SFTP exchange cases: the built
 * command-line program, dialing the native sshd directly over TCP while the
 * browser party reaches the same server through the SFTP relay
 * (./sshTargetCommands.ts). Loaded by Node's type stripping: every relative
 * import keeps its `.ts` extension.
 */

/** A file handling other than Alcove's default: the exchange files kept in
 * the shared directory, or kept in two folders made under it, one for each
 * direction. */
export type CliSftpFileHandling = "kept-files" | "separate-folders";

/** The folder under the shared directory the CLI party reads, and the one it
 * writes, with separate folders. */
export const CLI_INBOUND_FOLDER = "to-cli";
export const CLI_OUTBOUND_FOLDER = "from-cli";

/** What the page asks the CLI party to do. */
export interface CliSftpPartyRequest {
  /** `"saved-inviter"` runs the exchange file the invite page saved. */
  seat: "inviter" | "acceptor" | "saved-inviter";
  /** The browser party's invitation, which the acceptor seat accepts, or the
   * one saved with the saved inviter's file. */
  invitation?: string;
  /** The saved inviter's exchange file, as the page downloaded it. */
  savedFile?: string;
  /** The shared directory on the server, as an SFTP path. */
  remotePath: string;
  /** For the inviter seat: an SFTP relay url its invitation names, with the
   * server it connects to, through `alcove invite --sftp-relay`. */
  sftpRelay?: string;
  /** How the CLI party's configuration handles the exchange files; absent,
   * Alcove's default. */
  fileHandling?: CliSftpFileHandling;
}

/** A CLI party whose exchange is running. */
export interface CliSftpPartyStart {
  id: number;
  /** The invitation the inviter seat minted. */
  invitation?: string;
  /** The connection block the acceptor seat's own accept wrote. */
  acceptedConnection?: string;
}

/** What one rerun of the CLI party changes from its configuration. */
export interface CliSftpPartyRerunOptions {
  /** This run's `--inactivity-timeout`, for a run whose partner is cut and
   * which would otherwise wait out the configured limit before failing. */
  inactivityTimeoutSeconds?: number;
}

/** How the CLI party's exchange ended. */
export interface CliSftpPartyOutcome {
  exitCode: number | null;
  killedOnDeadline: boolean;
  /** The matched pairs its result file holds; null without one. */
  pairs: Array<[number, number]> | null;
  /** The next shared secret its key file holds; null on a failed run. */
  nextSecret: string | null;
  output: string;
}

/** A hard deadline on each `alcove` invocation, past the peer budget below
 * and past a whole exchange with a browser party polling as fast as this one. */
const CLI_DEADLINE_MS = 180_000;

/** The CLI party's wait for the browser party, and for each of its messages. */
const PEER_TIMEOUT_MS = 120_000;

/** Fast enough to keep the rounds moving against a loopback server. */
const POLL_INTERVAL_MS = 200;

interface RunningParty {
  work: string;
  ended: Promise<{ exitCode: number | null; killedOnDeadline: boolean }>;
  output: () => string;
  stop: () => Promise<void>;
}

const parties = new Map<number, RunningParty>();
let nextId = 1;

function connectionBlock(
  sshd: NativeSshdHandle,
  keyPath: string,
  { remotePath, fileHandling }: CliSftpPartyRequest,
): string {
  const folders =
    fileHandling === "separate-folders"
      ? [
          `    inbound_path: "${remotePath}/${CLI_INBOUND_FOLDER}"`,
          `    outbound_path: "${remotePath}/${CLI_OUTBOUND_FOLDER}"`,
        ]
      : [`    path: "${remotePath}"`];
  return [
    "connection:",
    "  channel: sftp",
    "  server:",
    `    host: ${sshd.host}`,
    `    port: ${sshd.port}`,
    `    username: ${sshd.usera.username}`,
    `    private_key: "@${keyPath}"`,
    `    host_key_fingerprint: "${sshd.usera.hostKeyFingerprint}"`,
    ...folders,
    "  options:",
    ...(fileHandling === undefined
      ? []
      : [
          "    retain_files: true",
          "    lockless_rendezvous: true",
          "    timestamp_in_filename: true",
        ]),
    `    poll_interval_ms: ${POLL_INTERVAL_MS}`,
    `    peer_timeout_ms: ${PEER_TIMEOUT_MS}`,
    `    inactivity_timeout_ms: ${PEER_TIMEOUT_MS}`,
    "",
  ].join("\n");
}

/** A saved exchange file with the one thing the page leaves its operator to
 * add: the key. */
function withOperatorKey(savedFile: string, keyPath: string): string {
  const server = /^ {2}server:$/m;
  if (!server.test(savedFile))
    throw new Error("the saved exchange file has no server block");
  return savedFile.replace(
    server,
    (found) => `${found}\n    private_key: "@${keyPath}"`,
  );
}

/** The configuration's connection block as the CLI wrote it. */
function connectionBlockIn(configPath: string): string {
  const lines = readFileSync(configPath, "utf8").split("\n");
  const start = lines.findIndex((line) => line === "connection:");
  if (start === -1) return "";
  let end = start + 1;
  while (end < lines.length && /^\s+\S/.test(lines[end])) end += 1;
  return lines.slice(start, end).join("\n");
}

function spawnExchange(
  work: string,
  extraArgs: Array<string> = [],
): RunningParty {
  const child = spawn(
    process.execPath,
    [cliEntry, "exchange", "input.csv", "results", "--no-record", ...extraArgs],
    { cwd: work, stdio: ["ignore", "pipe", "pipe"] },
  );
  const stopTracked = trackChild(child);
  let output = "";
  let killedOnDeadline = false;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (output += chunk));
  child.stderr.on("data", (chunk: string) => (output += chunk));
  child.on("error", (error: Error) => (output += `${error.message}\n`));
  const deadline = setTimeout(() => {
    killedOnDeadline = true;
    child.kill("SIGKILL");
  }, CLI_DEADLINE_MS);
  const ended = new Promise<{
    exitCode: number | null;
    killedOnDeadline: boolean;
  }>((resolve) => {
    child.once("close", (exitCode) => {
      clearTimeout(deadline);
      resolve({ exitCode, killedOnDeadline });
    });
  });
  return {
    work,
    ended,
    output: () => output,
    stop: async () => {
      clearTimeout(deadline);
      await stopTracked();
      rmSync(work, { recursive: true, force: true });
    },
  };
}

/**
 * Seat the CLI party, fill in the connection its configuration needs to
 * reach `sshd` directly, and start its `alcove exchange`. The inviter seat
 * mints an offline invitation, whose configuration names no endpoint, or,
 * given an SFTP relay, one naming the server and the relay; the acceptor seat
 * accepts the browser party's, whose endpoint names the server. The saved
 * inviter runs the page's own file, with only the key added, and its
 * invitation, with the command the page shows and a fast poll.
 */
export async function startCliSftpParty(
  sshd: NativeSshdHandle,
  request: CliSftpPartyRequest,
): Promise<CliSftpPartyStart> {
  if (!cliIsBuilt)
    throw new Error(
      `The CLI party is the built program at ${cliEntry}, which is absent. ` +
        "Run 'npm run build -w apps/cli' first.",
    );
  const work = mkdtempSync(path.join(tmpdir(), "alcove-browser-sftp-"));
  const configPath = path.join(work, "alcove.yaml");
  const keyPath = path.join(work, "usera_id_ed25519");
  writeFileSync(path.join(work, "input.csv"), CLI_PARTY_CSV);
  writeFileSync(keyPath, sshd.usera.privateKey, { mode: 0o600 });
  if (request.fileHandling === "separate-folders")
    for (const folder of [CLI_INBOUND_FOLDER, CLI_OUTBOUND_FOLDER])
      mkdirSync(path.join(sshd.backingDir, folder), { recursive: true });
  try {
    if (request.seat === "saved-inviter") {
      if (request.savedFile === undefined || request.invitation === undefined)
        throw new Error(
          "the saved inviter needs the page's file and invitation",
        );
      writeFileSync(
        path.join(work, "saved-exchange.yaml"),
        withOperatorKey(request.savedFile, keyPath),
      );
      writeFileSync(path.join(work, "invitation.txt"), request.invitation);
      const savedId = nextId++;
      parties.set(
        savedId,
        spawnExchange(work, [
          "--config-file",
          "saved-exchange.yaml",
          "--invitation",
          "@invitation.txt",
          `--polling-frequency=${POLL_INTERVAL_MS}ms`,
          `--peer-timeout=${PEER_TIMEOUT_MS / 1000}s`,
          `--inactivity-timeout=${PEER_TIMEOUT_MS / 1000}s`,
        ]),
      );
      return { id: savedId };
    }
    let invitation: string | undefined;
    let acceptedConnection: string | undefined;
    if (request.seat === "inviter") {
      const invite = await startCli({
        args: ["invite", "--identity", CLI_IDENTITY, "input.csv"],
        cwd: work,
        timeoutMs: CLI_DEADLINE_MS,
      });
      expectCliSucceeded(invite, "invite");
      invitation = invitationFrom(invite);
      // The terms come from the first invite, the server from the connection
      // filled in after it, and the relay from the flag, so a second invite
      // names the server and the relay a browser accepts through. It mints
      // the secret afresh, so the first one's key file goes first.
      if (request.sftpRelay !== undefined) {
        fillInConnection(configPath, connectionBlock(sshd, keyPath, request));
        rmSync(path.join(work, ".alcove.key"));
        const naming = await startCli({
          args: ["invite", "--sftp-relay", request.sftpRelay],
          cwd: work,
          timeoutMs: CLI_DEADLINE_MS,
        });
        expectCliSucceeded(naming, "invite");
        invitation = invitationFrom(naming);
      }
    } else {
      if (request.invitation === undefined)
        throw new Error("the acceptor seat needs the browser's invitation");
      const accept = await startCli({
        args: [
          "accept",
          "--identity",
          CLI_IDENTITY,
          "--consent-to-terms",
          request.invitation,
          "input.csv",
        ],
        cwd: work,
        timeoutMs: CLI_DEADLINE_MS,
      });
      expectCliSucceeded(accept, "accept");
      acceptedConnection = connectionBlockIn(configPath);
    }
    fillInConnection(configPath, connectionBlock(sshd, keyPath, request));
    const id = nextId++;
    parties.set(id, spawnExchange(work));
    return {
      id,
      ...(invitation !== undefined && { invitation }),
      ...(acceptedConnection !== undefined && { acceptedConnection }),
    };
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}

function running(id: number): RunningParty {
  const party = parties.get(id);
  if (party === undefined) throw new Error(`no CLI party ${id} is running`);
  return party;
}

/** Wait for the CLI party's exchange to end and report what it did. */
export async function cliSftpPartyOutcome(
  id: number,
): Promise<CliSftpPartyOutcome> {
  const party = running(id);
  const { exitCode, killedOnDeadline } = await party.ended;
  const completed = exitCode === 0 && !killedOnDeadline;
  return {
    exitCode,
    killedOnDeadline,
    pairs: completed
      ? pairsFromResultCsv(resultFileIn(path.join(party.work, "results")))
      : null,
    nextSecret: completed ? sharedSecretIn(party.work) : null,
    output: party.output(),
  };
}

/**
 * Once the CLI party's exchange has ended, run `alcove exchange` again in its
 * directory, under the key file that run rotated: the next run of a recurring
 * exchange, which `cliSftpPartyOutcome` then reports.
 */
export async function rerunCliSftpParty(
  id: number,
  options: CliSftpPartyRerunOptions = {},
): Promise<void> {
  const party = running(id);
  await party.ended;
  // The outcome reads the one result file a run writes.
  rmSync(path.join(party.work, "results"), { recursive: true, force: true });
  parties.set(
    id,
    spawnExchange(
      party.work,
      options.inactivityTimeoutSeconds === undefined
        ? []
        : [`--inactivity-timeout=${options.inactivityTimeoutSeconds}s`],
    ),
  );
}

/**
 * Once the CLI party's exchange has ended, run `alcove` with `args` in its
 * directory, as its operator would between two exchanges, and return what it
 * wrote. A command that fails is an error.
 */
export async function runCliSftpPartyCommand(
  id: number,
  args: Array<string>,
): Promise<string> {
  const party = running(id);
  await party.ended;
  const run = await startCli({
    args,
    cwd: party.work,
    timeoutMs: CLI_DEADLINE_MS,
  });
  expectCliSucceeded(run, args[0]);
  return run.output;
}

/** Kill the CLI party if it is still running and remove its directory. */
export async function stopCliSftpParty(id: number): Promise<void> {
  const party = parties.get(id);
  if (party === undefined) return;
  parties.delete(id);
  await party.stop();
}

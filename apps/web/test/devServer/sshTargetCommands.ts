import {
  connect as connectTcp,
  createServer as createTcpServer,
} from "node:net";
import { mkdir, readFile, readdir, utimes } from "node:fs/promises";
import { createServer as createHttpsServer } from "node:https";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import path from "node:path";

import {
  findSshd,
  nativeSshdPasswordSupported,
  startNativeSshdServer,
} from "@alcove/testkit/nativeSshd";
import { SFTP_RELAY_PATH } from "@alcove/sftp-relay/protocol";
import { attachSftpRelay } from "@alcove/sftp-relay";

import { requireFreshCliBundle } from "../../../../scripts/lib/distFreshness.mjs";

import {
  cliSftpPartyOutcome,
  rerunCliSftpParty,
  runCliSftpPartyCommand,
  startCliSftpParty,
  stopCliSftpParty,
} from "./sftpCliParty.ts";
import { makeSshKeyFile, sshKeyFileToolsAvailable } from "./sshKeyFiles.ts";
import { relayTlsCert } from "./relayTls.ts";

import type { AddressInfo, Server as NetServer, Socket } from "node:net";
import type {
  CliSftpPartyOutcome,
  CliSftpPartyRequest,
  CliSftpPartyRerunOptions,
  CliSftpPartyStart,
} from "./sftpCliParty.ts";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type {
  NativeSshdHostKeyType,
  NativeSshdServer,
} from "@alcove/testkit/nativeSshd";
import type { SshKeyFile, SshKeyFileSpec } from "./sshKeyFiles.ts";
import type { SftpRelay } from "@alcove/sftp-relay";

/**
 * The Node half of the browser SSH client cases, registered as vitest browser
 * commands on the `browser` project (apps/web/vite.config.ts): a native sshd
 * (`@alcove/testkit/nativeSshd`) behind the SFTP relay (packages/sftp-relay),
 * attached in this process to a loopback HTTP server and admitting only the
 * page's own origin. A page cannot spawn sshd, authorize a key, or start the
 * `alcove` party of an exchange against the target (./sftpCliParty.ts), so it
 * asks here. Loaded by Node's type stripping, not Vite: every relative import
 * keeps its `.ts` extension.
 */

/** What the page asks for. */
export interface SshTargetOptions {
  /** The page's `location.origin`, the one origin the relay admits. */
  origin: string;
  hostKeyTypes?: ReadonlyArray<NativeSshdHostKeyType>;
  extraDirectives?: ReadonlyArray<string>;
  /** Also accept this password for {@link SshTarget.username}. */
  password?: string;
  /** Serve the relay over `wss` under the run's test certificate
   * (./relayTls.ts), as a relay url a page may save or an invitation may
   * name must be. */
  tls?: boolean;
  /** Record every byte the relay forwards to the server and every byte it
   * takes back, for {@link relayForwardedBytes}. */
  captureRelayBytes?: boolean;
}

/** The bytes one target's relay forwarded, each direction in order. */
export interface RelayForwardedBytes {
  /** Base64 of the bytes the relay wrote to the server. */
  towardServer: string;
  /** Base64 of the bytes the relay read from the server. */
  fromServer: string;
}

/** A started target, as the page sees it. */
export interface SshTarget {
  id: number;
  /** The relay's `ws://` url, or `wss://` one where started with `tls`, its
   * path included. */
  relayUrl: string;
  username: string;
  hostKeyFingerprints: Partial<Record<NativeSshdHostKeyType, string>>;
  /** The served directory, as an SFTP path. */
  remoteRoot: string;
  /** Where sshd listens, for an invitation that names the server. */
  serverHost: string;
  serverPort: number;
}

interface RelayCapture {
  tap: NetServer;
  sockets: Set<Socket>;
  /** Whether each new connection from the relay is cut at once. */
  down: boolean;
  /** Where each new connection from the relay goes. */
  leadsTo: { host: string; port: number };
  towardServer: Array<Buffer>;
  fromServer: Array<Buffer>;
}

interface RunningTarget {
  sshd: NativeSshdServer;
  server: Server;
  relay: SftpRelay;
  capture?: RelayCapture;
}

const targets = new Map<number, RunningTarget>();
let nextId = 1;

/**
 * Whether this machine has an sshd to start. A Linux sshd also needs its
 * privilege-separation directory, and without it fails to start, loudly,
 * rather than being skipped: only the browser legs need it.
 */
export function sshTargetAvailable(): boolean {
  return findSshd() !== null;
}

/**
 * A loopback TCP forwarder to the server that records both directions. The
 * relay's target is its port, so what it records is what the relay writes to
 * the server and reads back.
 */
async function startCapture(
  serverHost: string,
  serverPort: number,
): Promise<RelayCapture> {
  const capture: RelayCapture = {
    tap: createTcpServer(),
    sockets: new Set(),
    down: false,
    leadsTo: { host: serverHost, port: serverPort },
    towardServer: [],
    fromServer: [],
  };
  capture.tap.on("connection", (relaySide) => {
    if (capture.down) {
      relaySide.destroy();
      return;
    }
    const serverSide = connectTcp(capture.leadsTo);
    capture.sockets.add(relaySide).add(serverSide);
    relaySide.on("data", (chunk: Buffer) => {
      capture.towardServer.push(chunk);
      serverSide.write(chunk);
    });
    serverSide.on("data", (chunk: Buffer) => {
      capture.fromServer.push(chunk);
      relaySide.write(chunk);
    });
    relaySide.on("end", () => serverSide.end());
    serverSide.on("end", () => relaySide.end());
    relaySide.on("error", () => serverSide.destroy());
    serverSide.on("error", () => relaySide.destroy());
  });
  capture.tap.listen(0, "127.0.0.1");
  await once(capture.tap, "listening");
  return capture;
}

function relayForwardedBytes(id: number): RelayForwardedBytes {
  const { capture } = running(id);
  if (capture === undefined)
    throw new Error(`target ${id} started without captureRelayBytes`);
  return {
    towardServer: Buffer.concat(capture.towardServer).toString("base64"),
    fromServer: Buffer.concat(capture.fromServer).toString("base64"),
  };
}

async function startTarget(options: SshTargetOptions): Promise<SshTarget> {
  const sshd = await startNativeSshdServer({
    ...(options.hostKeyTypes === undefined
      ? {}
      : { hostKeyTypes: options.hostKeyTypes }),
    ...(options.extraDirectives === undefined
      ? {}
      : { extraDirectives: options.extraDirectives }),
    ...(options.password === undefined ? {} : { password: options.password }),
  });
  const notFound = (_request: IncomingMessage, response: ServerResponse) => {
    response.writeHead(404).end();
  };
  let server: Server;
  if (options.tls === true) {
    const credentials = relayTlsCert();
    if (credentials === null) {
      await sshd.stop();
      throw new Error("no test certificate can be minted for a wss relay here");
    }
    server = createHttpsServer(credentials, notFound);
  } else server = createServer(notFound);
  const capture =
    options.captureRelayBytes === true
      ? await startCapture(sshd.handle.host, sshd.handle.port)
      : undefined;
  const relay = attachSftpRelay(server, {
    target:
      capture === undefined
        ? { host: sshd.handle.host, port: sshd.handle.port }
        : {
            host: "127.0.0.1",
            port: (capture.tap.address() as AddressInfo).port,
          },
    allowedOrigins: [options.origin],
    reportFault: (message) => console.error(`[sftp-relay] ${message}`),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const id = nextId++;
  targets.set(id, {
    sshd,
    server,
    relay,
    ...(capture !== undefined && { capture }),
  });
  return {
    id,
    relayUrl: `${options.tls === true ? "wss" : "ws"}://127.0.0.1:${port}${SFTP_RELAY_PATH}`,
    username: sshd.handle.usera.username,
    hostKeyFingerprints: sshd.handle.hostKeyFingerprints,
    remoteRoot: sshd.handle.remoteRoot,
    serverHost: sshd.handle.host,
    serverPort: sshd.handle.port,
  };
}

function running(id: number): RunningTarget {
  const target = targets.get(id);
  if (target === undefined) throw new Error(`no SSH target ${id} is running`);
  return target;
}

/** How long {@link waitForSharedDirectoryHello} waits for a party's hello:
 * past a browser run's input read, PSI load and sign-in through the relay. */
const HELLO_WAIT_MS = 90_000;

/** A party's hello in the shared directory, as the rendezvous names it once
 * written (docs/spec/FILE_SYNC.md, the hello row). */
const HELLO_NAME = /-hello-\d+\.json$/;

/**
 * Wait until a party's hello is in the target's served directory, and return
 * its name. A party that starts once a hello is there joins it, which makes
 * it the key exchange's initiator and the party that wrote the hello the
 * responder.
 */
async function waitForSharedDirectoryHello(id: number): Promise<string> {
  const { backingDir } = running(id).sshd.handle;
  const deadline = Date.now() + HELLO_WAIT_MS;
  for (;;) {
    const hello = (await readdir(backingDir)).find((name) =>
      HELLO_NAME.test(name),
    );
    if (hello !== undefined) return hello;
    if (Date.now() > deadline)
      throw new Error(
        `no party wrote a hello in ${backingDir} within ${HELLO_WAIT_MS} ms`,
      );
    await delay(100);
  }
}

/**
 * Wait for a party's hello as {@link waitForSharedDirectoryHello} does, then
 * date it `ageMs` ago, as one whose party has waited that long.
 */
async function ageSharedDirectoryHello(
  id: number,
  ageMs: number,
): Promise<void> {
  const hello = await waitForSharedDirectoryHello(id);
  const written = new Date(Date.now() - ageMs);
  await utimes(
    path.join(running(id).sshd.handle.backingDir, hello),
    written,
    written,
  );
}

/** Every file under the target's served directory, by its path there, with
 * its contents in base64. */
async function sharedDirectoryFiles(
  id: number,
): Promise<Record<string, string>> {
  const { backingDir } = running(id).sshd.handle;
  const entries = await readdir(backingDir, {
    recursive: true,
    withFileTypes: true,
  });
  return Object.fromEntries(
    await Promise.all(
      entries
        .filter((entry) => entry.isFile())
        .map(async (entry) => {
          const file = path.join(entry.parentPath, entry.name);
          return [
            path.relative(backingDir, file),
            (await readFile(file)).toString("base64"),
          ] as const;
        }),
    ),
  );
}

/** Cut every connection between the relay and the server, as a network that
 * drops does, and, where it stays `down`, each later one, until
 * {@link restoreRelayedSessions}. A party that dials the server itself keeps
 * its own. */
function dropRelayedSessions(id: number, down = false): void {
  const { capture } = running(id);
  if (capture === undefined)
    throw new Error(`target ${id} started without captureRelayBytes`);
  capture.down = down;
  for (const socket of capture.sockets) socket.destroy();
  capture.sockets.clear();
}

function restoreRelayedSessions(id: number): void {
  const { capture } = running(id);
  if (capture !== undefined) capture.down = false;
}

/** Lead each later connection through target `id`'s relay to the sshd of
 * target `toId`, which presents another host key at the same address and
 * serves the same folders, or back to its own. */
function leadRelayTo(id: number, toId: number): void {
  const { capture } = running(id);
  if (capture === undefined)
    throw new Error(`target ${id} started without captureRelayBytes`);
  const { host, port } = running(toId).sshd.handle;
  capture.leadsTo = { host, port };
}

async function stopTarget(id: number): Promise<void> {
  const target = targets.get(id);
  if (target === undefined) return;
  targets.delete(id);
  target.relay.close();
  target.server.closeAllConnections();
  await new Promise((resolve) => target.server.close(resolve));
  if (target.capture !== undefined) {
    for (const socket of target.capture.sockets) socket.destroy();
    await new Promise((resolve) => target.capture?.tap.close(resolve));
  }
  await target.sshd.stop();
}

/** The commands, by the names the page calls them. */
export const sshTargetCommands = {
  sshTargetAvailable: (): boolean => sshTargetAvailable(),
  sshPasswordTargetAvailable: (): boolean =>
    sshTargetAvailable() && nativeSshdPasswordSupported(),
  startSshTarget: (
    _context: unknown,
    options: SshTargetOptions,
  ): Promise<SshTarget> => startTarget(options),
  relayForwardedBytes: (_context: unknown, id: number): RelayForwardedBytes =>
    relayForwardedBytes(id),
  dropRelayedSessions: (_context: unknown, id: number, down?: boolean): void =>
    dropRelayedSessions(id, down),
  restoreRelayedSessions: (_context: unknown, id: number): void =>
    restoreRelayedSessions(id),
  leadRelayTo: (_context: unknown, id: number, toId: number): void =>
    leadRelayTo(id, toId),
  authorizeSshKey: (
    _context: unknown,
    id: number,
    line: string,
  ): Promise<void> => running(id).sshd.authorizeKey(line),
  sshKeyFileToolsAvailable: (): boolean => sshKeyFileToolsAvailable(),
  makeSshKeyFile: (_context: unknown, spec: SshKeyFileSpec): SshKeyFile =>
    makeSshKeyFile(spec),
  stopSshTarget: (_context: unknown, id: number): Promise<void> =>
    stopTarget(id),
  waitForSharedDirectoryHello: (
    _context: unknown,
    id: number,
  ): Promise<string> => waitForSharedDirectoryHello(id),
  ageSharedDirectoryHello: (
    _context: unknown,
    id: number,
    ageMs: number,
  ): Promise<void> => ageSharedDirectoryHello(id, ageMs),
  makeReadOnlyFolder: async (
    _context: unknown,
    id: number,
    name: string,
  ): Promise<void> => {
    await mkdir(path.join(running(id).sshd.handle.backingDir, name), {
      mode: 0o500,
    });
  },
  makeFolder: async (
    _context: unknown,
    id: number,
    name: string,
  ): Promise<void> => {
    await mkdir(path.join(running(id).sshd.handle.backingDir, name));
  },
  sharedDirectoryFiles: (
    _context: unknown,
    id: number,
  ): Promise<Record<string, string>> => sharedDirectoryFiles(id),
  requireFreshCliBuild: (): void => requireFreshCliBundle(),
  startCliSftpParty: (
    _context: unknown,
    targetId: number,
    request: CliSftpPartyRequest,
  ): Promise<CliSftpPartyStart> =>
    startCliSftpParty(running(targetId).sshd.handle, request),
  cliSftpPartyOutcome: (
    _context: unknown,
    id: number,
  ): Promise<CliSftpPartyOutcome> => cliSftpPartyOutcome(id),
  rerunCliSftpParty: (
    _context: unknown,
    id: number,
    options?: CliSftpPartyRerunOptions,
  ): Promise<void> => rerunCliSftpParty(id, options),
  runCliSftpPartyCommand: (
    _context: unknown,
    id: number,
    args: Array<string>,
  ): Promise<string> => runCliSftpPartyCommand(id, args),
  stopCliSftpParty: (_context: unknown, id: number): Promise<void> =>
    stopCliSftpParty(id),
};

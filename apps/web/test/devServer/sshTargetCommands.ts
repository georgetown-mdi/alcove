import { createServer as createHttpsServer } from "node:https";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { readdir } from "node:fs/promises";

import {
  findSshd,
  nativeSshdPasswordSupported,
  startNativeSshdServer,
} from "@alcove/testkit/nativeSshd";
import { SFTP_RELAY_PATH } from "@alcove/sftp-relay/protocol";
import { attachSftpRelay } from "@alcove/sftp-relay";

import {
  cliSftpPartyOutcome,
  rerunCliSftpParty,
  startCliSftpParty,
  stopCliSftpParty,
} from "./sftpCliParty.ts";
import { relayTlsCert } from "./relayTls.ts";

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
import type { AddressInfo } from "node:net";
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

interface RunningTarget {
  sshd: NativeSshdServer;
  server: Server;
  relay: SftpRelay;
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
  const relay = attachSftpRelay(server, {
    target: { host: sshd.handle.host, port: sshd.handle.port },
    allowedOrigins: [options.origin],
    reportFault: (message) => console.error(`[sftp-relay] ${message}`),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const id = nextId++;
  targets.set(id, { sshd, server, relay });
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

async function stopTarget(id: number): Promise<void> {
  const target = targets.get(id);
  if (target === undefined) return;
  targets.delete(id);
  target.relay.close();
  target.server.closeAllConnections();
  await new Promise((resolve) => target.server.close(resolve));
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
  authorizeSshKey: (
    _context: unknown,
    id: number,
    line: string,
  ): Promise<void> => running(id).sshd.authorizeKey(line),
  stopSshTarget: (_context: unknown, id: number): Promise<void> =>
    stopTarget(id),
  waitForSharedDirectoryHello: (
    _context: unknown,
    id: number,
  ): Promise<string> => waitForSharedDirectoryHello(id),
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
  stopCliSftpParty: (_context: unknown, id: number): Promise<void> =>
    stopCliSftpParty(id),
};

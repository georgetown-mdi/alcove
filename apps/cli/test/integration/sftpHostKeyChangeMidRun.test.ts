import fsp from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AddressInfo, Socket } from "node:net";

import { expect } from "vitest";
import { FileSyncConnection } from "@alcove/core/connection/fileSyncConnection";
import { HostKeyRefusedError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { describeCliRun, startCli } from "../cliProcess";
import { inProcessOnly } from "../sftpBackendGate";
import { startInProcessSftpServer } from "../sftpServer";
import { serverAuth } from "../sftpServer/testContext";
import { waitFor } from "../support";
import type { InProcessSftpServer } from "../sftpServer";

/**
 * An SFTP server whose host key changes while a run is under way, in both
 * session modes: the run ends as one refused on its first connection does, and
 * sends the new server no sign-in. The change is a second server, with a key of
 * its own, taking over the first one's address.
 */

const TEST_TIMEOUT_MS = 90_000;
const MODES = [
  { mode: "one held session", perPoll: false },
  { mode: "a connection per poll", perPoll: true },
];

interface ChangingServer {
  original: InProcessSftpServer;
  replacement: InProcessSftpServer;
  port: number;
  /** Put the replacement at the address and drop every open connection. */
  change: () => void;
  /** Connections taken since the change. */
  dialsSinceChange: () => number;
  /** Packets the parties have sent, as read here. */
  requests: () => number;
  stop: () => Promise<void>;
}

async function startChangingServer(): Promise<ChangingServer> {
  const original = await startInProcessSftpServer();
  const replacement = await startInProcessSftpServer();
  let target = original;
  let dials = 0;
  let requests = 0;
  const pairs = new Map<Socket, Socket>();
  const forwarder = net.createServer((inbound) => {
    dials += 1;
    const outbound = net.connect(target.handle.port, target.handle.host);
    pairs.set(inbound, outbound);
    inbound.on("data", () => {
      requests += 1;
    });
    for (const socket of [inbound, outbound]) socket.on("error", () => {});
    inbound.pipe(outbound);
    outbound.pipe(inbound);
    // The party is sent a FIN rather than a reset, as by a server that shuts
    // down, and what it still writes is read and dropped.
    outbound.on("close", () => {
      inbound.resume();
      inbound.end();
    });
    inbound.on("close", () => {
      pairs.delete(inbound);
      outbound.destroy();
    });
  });
  await new Promise<void>((listening) => {
    forwarder.listen(0, "127.0.0.1", () => listening());
  });
  return {
    original,
    replacement,
    port: (forwarder.address() as AddressInfo).port,
    change: () => {
      target = replacement;
      dials = 0;
      for (const outbound of pairs.values()) outbound.destroy();
    },
    dialsSinceChange: () => dials,
    requests: () => requests,
    stop: async () => {
      for (const inbound of pairs.keys()) inbound.destroy();
      await new Promise<void>((closed) => forwarder.close(() => closed()));
      await Promise.all([original.stop(), replacement.stop()]);
    },
  };
}

const connectionTo = (server: ChangingServer, folder: string) => ({
  channel: "sftp" as const,
  server: {
    host: "127.0.0.1",
    port: server.port,
    ...serverAuth(server.original.handle.usera),
    path: folder,
  },
});

/** What a first connection to the replacement is refused with. */
async function firstConnectionRefusal(
  server: ChangingServer,
  folder: string,
): Promise<Error> {
  const conn = new FileSyncConnection(new SSH2SFTPClientAdapter(), {
    verbose: -1,
  });
  return conn.open(connectionTo(server, folder)).then(
    () => {
      throw new Error("the replacement's host key was accepted");
    },
    (error: Error) => error,
  );
}

function expectSameRefusal(actual: unknown, first: Error): void {
  expect(actual).toBeInstanceOf(HostKeyRefusedError);
  expect((actual as Error).constructor).toBe(first.constructor);
  expect((actual as Error).message).toBe(first.message);
  expect(failureCauseOf(actual)).toEqual(failureCauseOf(first));
  expect(failureCauseOf(actual)).toMatchObject({
    kind: "sftp-host-key-changed",
  });
}

for (const { mode, perPoll } of MODES) {
  inProcessOnly(
    `a host key that changes while alcove waits, with ${mode}, exits 77 with its cause and step`,
    async () => {
      const server = await startChangingServer();
      const work = await fsp.mkdtemp(path.join(os.tmpdir(), "alcove-rekey-"));
      const shared = path.join(server.original.handle.backingDir, "rekey");
      await fsp.mkdir(shared);
      const { usera, remoteRoot } = server.original.handle;
      const credential = path.join(work, "credential");
      await fsp.writeFile(credential, serverAuth(usera).password ?? "", {
        mode: 0o600,
      });
      await fsp.writeFile(
        path.join(work, "in.csv"),
        "first_name,last_name,date_of_birth\nBob,Jones,1990-01-02\n",
      );
      const running = startCli({
        args: [
          "--server-host-key-fingerprint",
          server.original.handle.hostKeyFingerprint,
          "--server-password",
          `@${credential}`,
          ...(perPoll ? ["--connection-per-poll"] : []),
          "--event-stream",
          `sftp://${usera.username}@127.0.0.1:${server.port}${remoteRoot}/rekey`,
          "in.csv",
          "out",
        ],
        cwd: work,
        timeoutMs: 60_000,
        eventStream: true,
      });
      try {
        await waitFor(
          async () =>
            (await fsp.readdir(shared)).some((name) => name.includes("-hello")),
          { timeoutMs: 45_000 },
        );
        // Past the write of the hello and into the wait for a partner.
        const written = server.requests();
        await waitFor(() => server.requests() > written + 12);
        server.change();
        const finished = await running.finished;
        const terminal = JSON.parse(
          (finished.fd3 ?? "").trim().split("\n").at(-1) ?? "{}",
        );
        expect(terminal, describeCliRun("run", finished)).toMatchObject({
          type: "error",
          category: "security",
          exitCode: 77,
          cause: {
            kind: "sftp-host-key-changed",
            presented: server.replacement.handle.hostKeyFingerprint,
          },
        });
        expect(finished.exitCode).toBe(77);
        expect(terminal.message).toMatch(
          /^SFTP host-key verification failed: the server presented a host key/,
        );
        expect(terminal.nextStep).toContain("--server-host-key-fingerprint");
        expect(finished.stderr).toContain(terminal.nextStep);
        expect(server.dialsSinceChange()).toBeGreaterThan(0);
        expect(server.replacement.authenticationEvents()).toBe(0);
      } finally {
        await running.stop();
        await server.stop();
        await fsp.rm(work, { recursive: true, force: true });
      }
    },
    TEST_TIMEOUT_MS,
  );

  inProcessOnly(
    `a host key that changes between messages, with ${mode}, ends the receive once`,
    async () => {
      const server = await startChangingServer();
      const folder = `${server.original.handle.remoteRoot}/between`;
      await fsp.mkdir(path.join(server.original.handle.backingDir, "between"));
      const receiver = new FileSyncConnection(
        new SSH2SFTPClientAdapter({ ephemeralSessions: perPoll }),
        { verbose: -1, pollingFrequency: 10 },
      );
      const sender = new FileSyncConnection(new SSH2SFTPClientAdapter(), {
        verbose: -1,
        pollingFrequency: 10,
      });
      const failures: unknown[] = [];
      receiver.on("error", (error: unknown) => failures.push(error));
      sender.on("error", () => {});
      try {
        await receiver.open(connectionTo(server, folder));
        await sender.open({
          ...connectionTo(server, folder),
          server: {
            ...connectionTo(server, folder).server,
            port: server.original.handle.port,
          },
        });
        await Promise.all([receiver.synchronize(), sender.synchronize()]);
        receiver.start();
        server.change();
        await waitFor(() => failures.length > 0);
        const dials = server.dialsSinceChange();
        // Ten polls: a loop still running would dial or fail again in them.
        await new Promise((elapsed) => setTimeout(elapsed, 100));
        expect(failures).toHaveLength(1);
        expect(server.dialsSinceChange()).toBe(dials);
        expect(server.replacement.authenticationEvents()).toBe(0);
        expectSameRefusal(
          failures[0],
          await firstConnectionRefusal(server, folder),
        );
      } finally {
        receiver.stop();
        await receiver.close().catch(() => {});
        await sender.close().catch(() => {});
        await server.stop();
      }
    },
    TEST_TIMEOUT_MS,
  );
}

inProcessOnly(
  "every operation in flight when the key changes is refused after one dial",
  async () => {
    const server = await startChangingServer();
    const { remoteRoot } = server.original.handle;
    const adapter = new SSH2SFTPClientAdapter();
    const conn = new FileSyncConnection(adapter, { verbose: -1 });
    try {
      await conn.open(connectionTo(server, remoteRoot));
      server.original.inject.withholdOn = "opendir";
      const listings = [1, 2, 3].map(() =>
        adapter.list(remoteRoot).then(
          () => undefined,
          (error: unknown) => error,
        ),
      );
      server.change();
      const outcomes = await Promise.all(listings);
      const first = await firstConnectionRefusal(server, remoteRoot);
      for (const outcome of outcomes) expectSameRefusal(outcome, first);
      expect(server.dialsSinceChange()).toBe(2);
      expect(server.replacement.authenticationEvents()).toBe(0);
    } finally {
      await conn.close().catch(() => {});
      await server.stop();
    }
  },
  TEST_TIMEOUT_MS,
);

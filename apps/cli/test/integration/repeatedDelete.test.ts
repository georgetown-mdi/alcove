import fsp from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { AddressInfo, Socket } from "node:net";

import { afterEach, expect, test, vi } from "vitest";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { connectParty, type ConnectedParty } from "../sftpServer/connectParty";
import { serverAuth, sftpServer } from "../sftpServer/testContext";
import { waitFor } from "../support";

// A delete whose reply a dropped session lost, repeated on the next session
// (docs/spec/SFTP_SESSION_RECOVERY.md, "Re-issuing an operation"). The cut is
// made in a TCP relay in front of the suite's server, which holds the server's
// replies until the file system shows that the delete was carried out, so both
// the in-process server and a native sshd are driven the same way.

vi.setConfig({ testTimeout: 60_000 });

const srv = sftpServer();

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Relay {
  host: string;
  port: number;
  /** Pass no further server reply on to the client, on the open
   * connections. */
  holdReplies: () => void;
  /** Pass no further client request on either, and resolve once one came. */
  holdRequests: () => Promise<void>;
  /** End the open connections. */
  drop: () => void;
  /** The bytes the server sent on the connections opened since the last
   * {@link drop}. */
  bytesFromServer: () => number;
}

async function relayToServer(): Promise<Relay> {
  interface Link {
    client: Socket;
    server: Socket;
  }
  let links: Link[] = [];
  const listener = net.createServer((client) => {
    const server = net.connect(srv.port, srv.host);
    const link = { client, server };
    links.push(link);
    for (const socket of [client, server])
      socket
        .on("error", () => {})
        .on("close", () => {
          client.destroy();
          server.destroy();
        });
    client.pipe(server);
    server.pipe(client);
  });
  await new Promise<void>((listening) => {
    listener.listen(0, "127.0.0.1", () => listening());
  });
  const drop = () => {
    for (const { client, server } of links) {
      client.destroy();
      server.destroy();
    }
    links = [];
  };
  cleanups.push(async () => {
    drop();
    await new Promise<void>((closed) => listener.close(() => closed()));
  });
  return {
    host: "127.0.0.1",
    port: (listener.address() as AddressInfo).port,
    holdReplies: () => {
      for (const { client, server } of links) {
        server.unpipe(client);
        server.resume();
      }
    },
    holdRequests: () =>
      Promise.race(
        links.map(({ client, server }) => {
          client.unpipe(server).resume();
          return new Promise<void>((came) => client.once("data", () => came()));
        }),
      ),
    drop,
    bytesFromServer: () =>
      links.reduce((total, { server }) => total + server.bytesRead, 0),
  };
}

interface RelayedParty extends ConnectedParty {
  relay: Relay;
}

async function connectThroughRelay(): Promise<RelayedParty> {
  const relay = await relayToServer();
  const party = await connectParty(
    { ...srv, host: relay.host, port: relay.port },
    { dirPrefix: "repeated-delete-", quietOpen: true },
  );
  cleanups.push(party.stop);
  return { ...party, relay };
}

const isGone = (file: string): Promise<boolean> =>
  fsp.access(file).then(
    () => false,
    () => true,
  );

const quietly = <T>(run: () => Promise<T>): Promise<T> =>
  withCapturedLogs(run, () => true).then(([result]) => result);

const message = (seq: number, bytes: number): Buffer =>
  Buffer.concat([Buffer.of(1, 0, 0, seq), Buffer.alloc(bytes, 7)]);

const NAME = "partner-204.json";

/** Read a message of the partner's, delete it, and cut the session off once
 * the server carried the delete out, or before the request reached it. */
async function cutDelete(
  party: RelayedParty,
  options: {
    bytes: number;
    carriedOut: boolean;
    beforeTheDrop?: () => Promise<void>;
  },
): Promise<void> {
  const file = path.join(party.localDir, NAME);
  await fsp.writeFile(file, message(4, options.bytes));
  await party.adapter.get(`${party.remote}/${NAME}`, {
    maxBytes: 8 * 1024 * 1024,
  });
  party.relay.holdReplies();
  const requestHeld = options.carriedOut
    ? undefined
    : party.relay.holdRequests();
  await quietly(async () => {
    const deleting = party.adapter.delete(`${party.remote}/${NAME}`);
    deleting.catch(() => {});
    await (requestHeld ?? waitFor(() => isGone(file)));
    await options.beforeTheDrop?.();
    party.relay.drop();
    await deleting;
  });
}

test.each([200, 16])(
  "a repeated delete leaves the partner's next message under the same name (%i bytes)",
  async (bytes) => {
    const party = await connectThroughRelay();
    const file = path.join(party.localDir, NAME);
    await cutDelete(party, {
      bytes,
      carriedOut: true,
      beforeTheDrop: () => fsp.writeFile(file, message(5, bytes)),
    });
    expect(party.adapter.midExchangeReconnectCount).toBe(1);
    expect(await fsp.readFile(file)).toEqual(message(5, bytes));
  },
);

test.each([200, 16])(
  "a repeated delete removes the message that was read (%i bytes)",
  async (bytes) => {
    const party = await connectThroughRelay();
    await cutDelete(party, { bytes, carriedOut: false });
    expect(party.adapter.midExchangeReconnectCount).toBe(1);
    expect(await isGone(path.join(party.localDir, NAME))).toBe(true);
  },
);

test("a repeated delete reads only the start of a large message", async () => {
  const party = await connectThroughRelay();
  const bytes = 4 * 1024 * 1024;
  await cutDelete(party, { bytes, carriedOut: false });
  expect(await isGone(path.join(party.localDir, NAME))).toBe(true);
  // A whole sign-in and the check; the message is over sixty times that.
  expect(party.relay.bytesFromServer()).toBeLessThan(64 * 1024);
});

test("a repeated delete of a message already gone is done", async () => {
  const party = await connectThroughRelay();
  await cutDelete(party, { bytes: 200, carriedOut: true });
  expect(party.adapter.midExchangeReconnectCount).toBe(1);
});

test("an exchange loses no message to a delete repeated after a drop", async () => {
  const { adapter, conn, relay, remote, localDir } =
    await connectThroughRelay();
  const partner = new FileSyncConnection(
    new SSH2SFTPClientAdapter({ verbosity: -1 }),
    { verbose: -1, pollingFrequency: 10 },
  );
  partner.on("error", () => {});
  cleanups.push(() => partner.close().catch(() => {}));
  await quietly(() =>
    partner.open({
      channel: "sftp",
      server: {
        host: srv.host,
        port: srv.port,
        ...serverAuth(srv.userb),
        path: remote,
      },
    }),
  );
  await Promise.all([conn.synchronize(), partner.synchronize()]);

  const received: unknown[] = [];
  conn.on("data", (data: unknown) => received.push(data));

  // The first message's delete is carried out and its reply held until the
  // partner's second message is there under the same name.
  const deleteFile = adapter.delete.bind(adapter);
  let cut = false;
  adapter.delete = async (remoteFile) => {
    if (cut) return deleteFile(remoteFile);
    cut = true;
    const file = path.join(localDir, path.posix.basename(remoteFile));
    const first = await fsp.readFile(file);
    relay.holdReplies();
    const deleting = deleteFile(remoteFile);
    deleting.catch(() => {});
    await waitFor(
      () =>
        fsp.readFile(file).then(
          (there) => there.length === first.length && !there.equals(first),
          () => false,
        ),
      { what: "the second message under the first one's name" },
    );
    relay.drop();
    return deleting;
  };

  await quietly(async () => {
    conn.start();
    for (const number of [1, 2, 3]) await partner.send({ number });
    await waitFor(
      () => received.some((data) => (data as { number: number }).number === 3),
      { timeoutMs: 20_000, what: "the third message" },
    );
  });
  conn.stop();
  expect(adapter.midExchangeReconnectCount).toBe(1);
  expect(received).toEqual([{ number: 1 }, { number: 2 }, { number: 3 }]);
});

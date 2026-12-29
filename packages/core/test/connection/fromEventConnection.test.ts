import { ConnectionError } from "@alcove/errors/errors";
import { expect, test } from "vitest";

import { FileSyncConnection } from "../../src/connection/fileSyncConnection.ts";
import {
  serializeFileSyncMessage,
  MESSAGE_TYPE_OBJECT,
} from "@alcove/connection/fileSyncFraming";
import type { FileTransportClient } from "../../src/connection/fileSyncConnection.ts";
import { fromEventConnection } from "@alcove/connection/messageConnection";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";
import logLibrary from "loglevel";

import { makeMockClient } from "../utils/memoryFileTransport.ts";
import { expectRejectionKind } from "../utils/expectRejection.ts";

// These tests exercise `fromEventConnection` over the *real* FileSyncConnection
// transport (driven by an in-memory FileTransportClient), rather than the
// passthrough double used in messageConnection.test.ts. The point is to confirm
// the bridge faithfully exposes the transport's actual behaviours - polled
// data delivery, asynchronous poll-loop errors, send-time failures, and the
// pre-attach buffered-error path - through the pull-based interface.

// Put a connection into the post-synchronize state without running the
// handshake, so the poll/send paths can be driven directly.
function makeConnectedConn(
  client: FileTransportClient,
  opts?: Partial<{
    pollingFrequency: number;
    inactivityTimeoutMs: number;
    verbose: number;
  }>,
): FileSyncConnection {
  const conn = new FileSyncConnection(client, {
    pollingFrequency: opts?.pollingFrequency ?? 10,
    verbose: opts?.verbose ?? -1,
  });
  conn.connected = true;
  conn.path = "/test";
  // The peer-inactivity budget send() arms per wait is read from the live
  // config, which only open() sets; these tests stand the connection up without
  // it, so the config is planted here for the one field they need from it.
  if (opts?.inactivityTimeoutMs !== undefined) {
    (
      conn as unknown as {
        config: { options: { inactivityTimeoutMs: number } };
      }
    ).config = { options: { inactivityTimeoutMs: opts.inactivityTimeoutMs } };
  }
  return conn;
}

function envelope(payload: unknown, seq = 0): Buffer {
  return serializeFileSyncMessage(
    MESSAGE_TYPE_OBJECT,
    seq,
    Buffer.from(JSON.stringify(payload)),
  );
}

test("fromEventConnection over FileSyncConnection: a polled message is delivered to receive()", async () => {
  const { client, files } = makeMockClient();
  const conn = makeConnectedConn(client);
  conn.peerId = "peer-test";
  const body = envelope({ hello: "world" });
  files.set(`/test/peer-test-${body.length}.json`, body);

  const mc = fromEventConnection(conn);
  conn.start();
  try {
    expect(await mc.receive()).toEqual({ hello: "world" });
  } finally {
    conn.stop();
  }
});

test("fromEventConnection over FileSyncConnection: send() writes the outbound message file", async () => {
  const { client, files } = makeMockClient();
  const conn = makeConnectedConn(client);
  conn.peerId = "peer-test";

  const mc = fromEventConnection(conn);
  await mc.send({ ping: 1 });

  const written = [...files.keys()].filter((p) =>
    new RegExp(`^/test/${conn.id}-\\d+\\.json$`).test(p),
  );
  expect(written).toHaveLength(1);
});

test("fromEventConnection over FileSyncConnection: a poll-loop error shows as a sticky transport ConnectionError", async () => {
  const peerId = "peer-test";
  // list() always reports a matching file (size matches declared) but get()
  // always throws ENOENT: after MAX_CONSECUTIVE_ENOENT cycles the poller emits
  // a terminal error. Each skipped cycle logs an info line, so the root is
  // raised to "trace" and the connection built at verbose 0 to capture it.
  const prevLevel = logLibrary.getLevel();
  logLibrary.setLevel("trace");
  let captured;
  try {
    captured = await withCapturedLogs(
      async () => {
        const { client } = makeMockClient();
        client.list = async () => [
          { name: `${peerId}-5.json`, modifyTime: 0, size: 5 },
        ];
        client.get = async (p) => {
          throw Object.assign(
            new Error(`ENOENT: no such file or directory, open '${p}'`),
            { code: "ENOENT" },
          );
        };
        const conn = makeConnectedConn(client, {
          pollingFrequency: 10,
          verbose: 0,
        });
        conn.peerId = peerId;
        const mc = fromEventConnection(conn);
        try {
          conn.start();
          const err = await mc.receive().catch((e: unknown) => e);
          return { err, mc };
        } finally {
          conn.stop();
        }
      },
      (level) => level === "INFO",
    );
  } finally {
    logLibrary.setLevel(prevLevel);
  }
  const [{ err, mc }, logs] = captured;

  expect(logs).toHaveLength(2);
  expect(logs[0].message).toContain("disappeared between list and get");
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("transport");

  // The terminal state is sticky: later calls observe the same latch.
  await expect(mc.receive()).rejects.toBeInstanceOf(ConnectionError);
  await expect(mc.send("x")).rejects.toBeInstanceOf(ConnectionError);
});

test("fromEventConnection over FileSyncConnection: an error buffered before the bridge attaches is reported", async () => {
  const { client } = makeMockClient();
  const conn = makeConnectedConn(client);
  // Error emitted with no listener attached is buffered by the transport's
  // emit() override; the bridge drains it via takeBufferedError() on start.
  conn.emit("error", new Error("early transport failure"));

  const mc = fromEventConnection(conn);
  const err = await expectRejectionKind(mc.receive(), "transport");
  expect(err.message).toContain("early transport failure");
});

test("fromEventConnection over FileSyncConnection: a send-time transport failure becomes a sticky terminal error", async () => {
  const { client, files } = makeMockClient();
  const conn = makeConnectedConn(client, {
    inactivityTimeoutMs: 150,
    pollingFrequency: 10,
  });
  conn.peerId = "peer-test";
  // A previous unconsumed message blocks send(); with a short peer budget the
  // wait times out and send() rejects, which the bridge latches as terminal. The
  // drain waits for the exact lastSentFile, so point it at the planted name.
  const outName = `${conn.id}-99.json`;
  files.set(`/test/${outName}`, Buffer.from(JSON.stringify({ stale: 1 })));
  // lastSentFile lives on the composed message loop; poke it there.
  (
    conn as unknown as { messageLoop: { lastSentFile?: string } }
  ).messageLoop.lastSentFile = outName;

  const mc = fromEventConnection(conn);
  const err = await mc.send({ next: true }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("transport");

  await expect(mc.receive()).rejects.toBeInstanceOf(ConnectionError);
});

test("fromEventConnection over FileSyncConnection: close() tears down the transport and rejects later sends", async () => {
  const { client } = makeMockClient();
  let ended = false;
  client.end = async () => {
    ended = true;
  };
  const conn = makeConnectedConn(client);

  const mc = fromEventConnection(conn);
  await mc.close();
  await mc.close(); // idempotent

  expect(ended).toBe(true);
  expect(conn.connected).toBe(false);
  const err = await mc.send("x").catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("usage");
});

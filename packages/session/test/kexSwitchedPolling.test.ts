// A party whose SFTP run signs in for each look at the folder completes the key
// exchange with a partner that looks every second and knows nothing of it
// (docs/spec/SFTP_SESSION_RECOVERY.md, "The switch to a session for each poll").

import { setTimeout as realDelay } from "node:timers/promises";

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import { SWITCHED_POLL_INTERVAL_BEFORE_KEY_EXCHANGE_MS } from "@alcove/file-sync/sftpSessionPerPoll";
import { fromEventConnection } from "@alcove/connection/messageConnection";
import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";

import { runKex } from "../src/kex.ts";

const ID_A = "00000000-0000-4000-8000-000000000001";
const ID_B = "ffffffff-ffff-4fff-bfff-ffffffffffff";
const PSK = new Uint8Array(32).fill(7);

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "Date",
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function party(id: string, files: Map<string, Buffer>, switched: boolean) {
  const { client } = makeMockClient({ files });
  const connection = new FileSyncConnection(
    Object.assign(client, { switchedToSessionPerPoll: () => switched }),
    { pollingFrequency: 1_000, verbose: -1 },
  );
  connection.id = id;
  connection.connected = true;
  connection.path = "/test";
  connection.peerId = id === ID_A ? ID_B : ID_A;
  const messages = fromEventConnection(connection, {
    inactivityTimeoutMs: 3_600_000,
  });
  connection.start();
  return { connection, messages };
}

test.each(["initiator", "responder"] as const)(
  "as the %s",
  async (switchedRole) => {
    const files = new Map<string, Buffer>();
    const startedAt = Date.now();
    const roles = ["initiator", "responder"] as const;
    const parties = roles.map((role) =>
      party(role === "initiator" ? ID_A : ID_B, files, role === switchedRole),
    );
    let settled = false;
    const exchange = Promise.all(
      parties.map(({ messages }, at) => runKex(messages, roles[at], PSK, true)),
    ).finally(() => (settled = true));
    exchange.catch(() => {});
    while (!settled) {
      await vi.advanceTimersByTimeAsync(250);
      // The cryptography between two messages runs on the real clock.
      await realDelay(5);
    }
    await expect(exchange).resolves.toHaveLength(2);
    // The switched party's looks are what it waited for.
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(
      SWITCHED_POLL_INTERVAL_BEFORE_KEY_EXCHANGE_MS,
    );
    for (const { connection } of parties) connection.stop();
  },
);

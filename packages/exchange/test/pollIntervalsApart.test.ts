// Two parties that look at a shared folder minutes apart, or whose folder
// delivers each file minutes late, both complete their exchange
// (docs/spec/KEY_EXCHANGE.md, Failure handling; docs/spec/FILE_SYNC_RUN.md,
// Phase 3 -- cleanup and close). Every wait runs on a fake clock.

import { setImmediate as eventLoopTurn } from "node:timers/promises";

import PSI from "@openmined/psi.js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { DEFAULT_PEER_INACTIVITY_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import { fromEventConnection } from "@alcove/connection/messageConnection";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import {
  FileSyncConnection,
  type FileTransportClient,
} from "@alcove/file-sync/fileSyncConnection";
import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";
import { EncryptedMessageConnection } from "@alcove/session/encryptedMessageConnection";
import { runKex } from "@alcove/session/kex";
import { withCapturedLines } from "@alcove/file-sync/testing/fileSyncConnectionFixture";

import { runExchange } from "../src/exchange.ts";
import { prepared } from "./preparedExchange.ts";

const psiLibrary = await PSI();

const ID_A = "00000000-0000-4000-8000-000000000001";
const ID_B = "ffffffff-ffff-4fff-bfff-ffffffffffff";
const DIR = "/test";
const SECRET = new Uint8Array(32).fill(7);
const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;

// The cryptography between two messages runs on the real clock, so the fake
// one moves only while none is under way.
let cryptoUnderWay = 0;

function countCryptoUnderWay(): void {
  const prototype = SubtleCrypto.prototype as unknown as Record<
    string,
    (...args: unknown[]) => Promise<unknown>
  >;
  for (const name of Object.getOwnPropertyNames(prototype)) {
    const original = prototype[name];
    if (name === "constructor" || typeof original !== "function") continue;
    vi.spyOn(prototype, name).mockImplementation(async function (
      this: unknown,
      ...args
    ) {
      cryptoUnderWay++;
      try {
        return await original.apply(this, args);
      } finally {
        cryptoUnderWay--;
      }
    });
  }
}

beforeEach(() => {
  countCryptoUnderWay();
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
  vi.restoreAllMocks();
});

interface Party {
  id: string;
  client: FileTransportClient;
  rows: Array<{ first_name: string }>;
  startsAfterMs: number;
  /** Left out, the channel's default. */
  pollIntervalMs?: number;
}

const ROWS_A = [{ first_name: "Carol" }, { first_name: "Elizabeth" }];
const ROWS_B = [{ first_name: "Elizabeth" }, { first_name: "Xavier" }];

/** One party's whole run, from its rendezvous through its close. */
async function runParty(party: Party, keyExchange: boolean): Promise<unknown> {
  await new Promise((resolve) => setTimeout(resolve, party.startsAfterMs));
  const fileSync = new FileSyncConnection(party.client, { verbose: 0 });
  await fileSync.open({
    channel: "filedrop",
    path: DIR,
    options:
      party.pollIntervalMs === undefined
        ? {}
        : { pollIntervalMs: party.pollIntervalMs },
  });
  fileSync.id = party.id;
  const messages = fromEventConnection(fileSync, {
    inactivityTimeoutMs: DEFAULT_PEER_INACTIVITY_TIMEOUT_MS,
  });
  try {
    await fileSync.synchronize({ selectVersions: !keyExchange });
    const role: HandshakeRole = fileSync.handshakeRole!;
    fileSync.start();
    const connection = keyExchange
      ? await EncryptedMessageConnection.create(
          messages,
          await runKex(messages, role, SECRET, true),
          role,
        )
      : messages;
    const { associationTable } = await runExchange(
      connection,
      role,
      prepared(party.id, party.rows),
      { psiLibrary },
    );
    return associationTable;
  } finally {
    await messages.close();
  }
}

/** Both parties' results, and every line either logged at the info level. */
async function exchange(
  parties: [Party, Party],
  keyExchange: boolean,
): Promise<{ results: unknown[]; lines: string[] }> {
  let results: PromiseSettledResult<unknown>[] = [];
  const logged = await withCapturedLines("INFO", async () => {
    let settled = false;
    const both = Promise.allSettled(
      parties.map((party) => runParty(party, keyExchange)),
    ).finally(() => (settled = true));
    while (!settled) {
      do await eventLoopTurn();
      while (cryptoUnderWay > 0);
      await vi.advanceTimersToNextTimerAsync();
    }
    results = await both;
  });
  return {
    results: results.map((result) =>
      result.status === "fulfilled" ? result.value : String(result.reason),
    ),
    lines: logged.map(({ message }) => message),
  };
}

const MATCHED = [
  [[1], [0]],
  [[0], [1]],
];

describe.each([
  ["with a key exchange", true],
  ["without a key exchange", false],
])("%s", (_, keyExchange) => {
  test.each([
    { firstSeconds: 5, secondSeconds: 90 },
    { firstSeconds: 90, secondSeconds: 5 },
    { firstSeconds: 40, secondSeconds: 200 },
    { firstSeconds: 200, secondSeconds: 40 },
    { firstSeconds: 300, secondSeconds: 300 },
  ])(
    "a party that looks every $firstSeconds s, then one that looks every $secondSeconds s, both complete",
    async ({ firstSeconds, secondSeconds }) => {
      const files = new Map<string, Buffer>();
      const { results, lines } = await exchange(
        [
          {
            id: ID_A,
            client: makeMockClient({ files }).client,
            rows: ROWS_A,
            startsAfterMs: 0,
            pollIntervalMs: firstSeconds * SECOND_MS,
          },
          {
            id: ID_B,
            client: makeMockClient({ files }).client,
            rows: ROWS_B,
            startsAfterMs: 10 * SECOND_MS,
            pollIntervalMs: secondSeconds * SECOND_MS,
          },
        ],
        keyExchange,
      );
      expect(results).toEqual(MATCHED);
      expect(lines.join("\n")).not.toContain("did not pick up");
    },
  );
});

/**
 * Each party's own copy of one synced folder: what a party writes or deletes in
 * its copy reaches the other's `delayMs` later.
 */
function syncedCopies(
  delayMs: number,
): [FileTransportClient, FileTransportClient] {
  const copies = [new Map<string, Buffer>(), new Map<string, Buffer>()];
  const clientOver = (at: number): FileTransportClient => {
    const [own, other] = [copies[at], copies[1 - at]];
    const { client } = makeMockClient({ files: own });
    const deliver = (path: string): void => {
      const body = own.get(path);
      setTimeout(() => {
        if (body === undefined) other.delete(path);
        else other.set(path, body);
      }, delayMs);
    };
    return {
      ...client,
      rename: async (from, to) => {
        await client.rename(from, to);
        deliver(from);
        deliver(to);
      },
      delete: async (path) => {
        await client.delete(path);
        deliver(path);
      },
      safeDelete: async (path) => {
        await client.safeDelete(path);
        deliver(path);
      },
    };
  };
  return [clientOver(0), clientOver(1)];
}

test("parties at the default interval complete over a folder that delivers each file several minutes late", async () => {
  const [clientA, clientB] = syncedCopies(4 * MINUTE_MS);
  const { results } = await exchange(
    [
      { id: ID_A, client: clientA, rows: ROWS_A, startsAfterMs: 0 },
      {
        id: ID_B,
        client: clientB,
        rows: ROWS_B,
        startsAfterMs: 5 * MINUTE_MS,
      },
    ],
    true,
  );
  expect(results).toEqual(MATCHED);
});

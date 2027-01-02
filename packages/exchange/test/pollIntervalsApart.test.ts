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
  AuthenticationError,
  LocalCopyBehindError,
} from "@alcove/errors/errors";
import {
  FileSyncConnection,
  type FileTransportClient,
} from "@alcove/file-sync/fileSyncConnection";
import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";
import { EncryptedMessageConnection } from "@alcove/session/encryptedMessageConnection";
import { runKex } from "@alcove/session/kex";
import { historyVerifierBytes } from "@alcove/session/rotationHistory";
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

/** Moves the fake clock on until every run has settled. */
async function settleOnFakeClock(
  runs: Promise<unknown>[],
): Promise<PromiseSettledResult<unknown>[]> {
  let settled = false;
  const all = Promise.allSettled(runs).finally(() => (settled = true));
  while (!settled) {
    do await eventLoopTurn();
    while (cryptoUnderWay > 0);
    await vi.advanceTimersToNextTimerAsync();
  }
  return all;
}

/** Both parties' results, and every line either logged at the info level. */
async function exchange(
  parties: [Party, Party],
  keyExchange: boolean,
): Promise<{ results: unknown[]; lines: string[] }> {
  let results: PromiseSettledResult<unknown>[] = [];
  const logged = await withCapturedLines("INFO", async () => {
    results = await settleOnFakeClock(
      parties.map((party) => runParty(party, keyExchange)),
    );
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

// An initiator whose secret the responder has retired: no tag of the responder's
// verifies, and the responder's reply to its abort says whose copy is older.
describe("an initiator that has failed already waits for the responder's reply", () => {
  const RETIRED = new Uint8Array(32).fill(8);

  async function staleInitiator(options: {
    initiatorSeconds: number;
    responderSeconds: number;
    inactivityTimeoutMs: number;
    responderReplies: boolean;
  }): Promise<{ failure: unknown; waitedMs: number }> {
    const files = new Map<string, Buffer>();
    const history = [await historyVerifierBytes(RETIRED)];
    let failure: unknown;
    let waitedMs = Number.NaN;
    const party = async (
      id: string,
      startsAfterMs: number,
      seconds: number,
    ) => {
      await new Promise((resolve) => setTimeout(resolve, startsAfterMs));
      const { client } = makeMockClient({ files });
      const fileSync = new FileSyncConnection(client, { verbose: -1 });
      const { inactivityTimeoutMs } = options;
      await fileSync.open({
        channel: "filedrop",
        path: DIR,
        options: { pollIntervalMs: seconds * SECOND_MS, inactivityTimeoutMs },
      });
      fileSync.id = id;
      const messages = fromEventConnection(fileSync, { inactivityTimeoutMs });
      await fileSync.synchronize();
      fileSync.start();
      return { fileSync, messages };
    };
    const responder = async () => {
      const { fileSync, messages } = await party(
        ID_A,
        0,
        options.responderSeconds,
      );
      expect(fileSync.handshakeRole).toBe("responder");
      let sent = 0;
      const send = messages.send.bind(messages);
      messages.send = async (data) => {
        if (++sent === 1 || options.responderReplies) await send(data);
      };
      await runKex(messages, "responder", SECRET, false, { history }).catch(
        () => {},
      );
      await messages.close();
    };
    const initiator = async () => {
      const { fileSync, messages } = await party(
        ID_B,
        10 * SECOND_MS,
        options.initiatorSeconds,
      );
      expect(fileSync.handshakeRole).toBe("initiator");
      let abortSentAt = Number.NaN;
      const send = messages.send.bind(messages);
      messages.send = async (data) => {
        await send(data);
        abortSentAt = Date.now();
      };
      failure = await runKex(messages, "initiator", RETIRED, false).catch(
        (reason: unknown) => reason,
      );
      waitedMs = Date.now() - abortSentAt;
      await messages.close();
    };
    for (const run of await settleOnFakeClock([responder(), initiator()]))
      expect(run.status).toBe("fulfilled");
    return { failure, waitedMs };
  }

  test.each([
    { initiatorSeconds: 5, responderSeconds: 90 },
    { initiatorSeconds: 90, responderSeconds: 5 },
    { initiatorSeconds: 300, responderSeconds: 300 },
  ])(
    "the reply of a responder that looks every $responderSeconds s is read by one that looks every $initiatorSeconds s",
    async (seconds) => {
      const { failure } = await staleInitiator({
        ...seconds,
        inactivityTimeoutMs: DEFAULT_PEER_INACTIVITY_TIMEOUT_MS,
        responderReplies: true,
      });
      expect(failure).toBeInstanceOf(LocalCopyBehindError);
    },
  );

  test.each([
    { responderSeconds: 90, limitSeconds: 3_600, waitedSeconds: 120 + 5 },
    { responderSeconds: 5, limitSeconds: 3_600, waitedSeconds: 60 + 5 },
    { responderSeconds: 90, limitSeconds: 100, waitedSeconds: 100 },
  ])(
    "no reply from one that looks every $responderSeconds s ends the wait after $waitedSeconds s, at a limit of $limitSeconds s",
    async ({ responderSeconds, limitSeconds, waitedSeconds }) => {
      const { failure, waitedMs } = await staleInitiator({
        initiatorSeconds: 5,
        responderSeconds,
        inactivityTimeoutMs: limitSeconds * SECOND_MS,
        responderReplies: false,
      });
      expect(failure).toBeInstanceOf(AuthenticationError);
      expect(failure).not.toBeInstanceOf(LocalCopyBehindError);
      expect((failure as Error).message).toBe(
        "key exchange authentication failed",
      );
      expect(waitedMs).toBe(waitedSeconds * SECOND_MS);
    },
  );
});

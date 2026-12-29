// The `._<name>` file macOS writes beside each file on a share that keeps no
// named streams: foreign, so an exchange completes beside such files, never
// deletes one, and logs none (docs/spec/FILE_SYNC.md, File taxonomy).

import { describe, expect, test } from "vitest";

import {
  FileSyncConnection,
  type FileTransportClient,
} from "../../src/connection/fileSyncConnection.ts";
import { ackMarkerName } from "../../src/connection/fileSyncNames.ts";
import { abortMarkerName } from "../../src/internal/connection/abortMarker.ts";
import { makeMockClient } from "../utils/memoryFileTransport.ts";
import {
  helloName,
  joiningName,
  makeConnectedConn,
  notifyAfterListings,
  runPoller,
} from "../utils/fileSyncConnectionFixture.ts";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";
import logLibrary from "loglevel";

const ID_A = "00000000-0000-4000-8000-000000000001";
const ID_B = "ffffffff-ffff-4fff-bfff-ffffffffffff";
const DIR = "/test";
const COMPANION = Buffer.alloc(4096);

const companionPath = (path: string): string => {
  const slash = path.lastIndexOf("/");
  return `${path.slice(0, slash + 1)}._${path.slice(slash + 1)}`;
};
const companionsIn = (files: Map<string, Buffer>): string[] =>
  [...files.keys()].filter((path) => path.startsWith(`${DIR}/._`));

// A party on a Mac: each file it writes gets a companion, which follows that
// file through this party's own renames and deletes. The partner's delete
// leaves the companion behind.
function macClient(files: Map<string, Buffer>): FileTransportClient {
  const { client } = makeMockClient({ files });
  return {
    ...client,
    put: async (src, dest, options) => {
      files.set(companionPath(dest), COMPANION);
      await client.put(src, dest, options);
    },
    createExclusive: async (path) => {
      await client.createExclusive(path);
      files.set(companionPath(path), COMPANION);
    },
    rename: async (from, to) => {
      await client.rename(from, to);
      files.delete(companionPath(from));
      files.set(companionPath(to), COMPANION);
    },
    delete: async (path) => {
      await client.delete(path);
      files.delete(companionPath(path));
    },
    safeDelete: async (path) => {
      await client.safeDelete(path);
      files.delete(companionPath(path));
    },
  };
}

type PartyOptions = Partial<
  ConstructorParameters<typeof FileSyncConnection>[1]
>;

function party(
  id: string,
  client: FileTransportClient,
  opts: PartyOptions,
): FileSyncConnection {
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 5,
    timeToLive: new Date(Date.now() + 3_000),
    verbose: 1,
    ...opts,
  });
  conn.id = id;
  conn.connected = true;
  conn.path = DIR;
  return conn;
}

const nextData = (conn: FileSyncConnection): Promise<unknown> =>
  new Promise((resolve, reject) => {
    conn.once("data", resolve);
    conn.once("error", reject);
  });

// Rendezvous, two messages from A around one from B, and both closes.
async function exchange(
  a: FileSyncConnection,
  b: FileSyncConnection,
): Promise<void> {
  await Promise.all([a.synchronize(), b.synchronize()]);
  const bGotFirst = nextData(b);
  const aGot = nextData(a);
  a.start();
  b.start();
  await a.send({ n: 1 });
  expect(await bGotFirst).toEqual({ n: 1 });
  await b.send({ n: 2 });
  expect(await aGot).toEqual({ n: 2 });
  const bGotSecond = nextData(b);
  await a.send({ n: 3 });
  expect(await bGotSecond).toEqual({ n: 3 });
  await Promise.all([a.close(), b.close()]);
}

// Every line logged at any level the connection admits, the parties being
// built inside `fn` so their loggers bind to the capture.
async function linesDuring(fn: () => Promise<void>): Promise<string[]> {
  const previousLevel = logLibrary.getLevel();
  logLibrary.setLevel("trace");
  try {
    const [, logs] = await withCapturedLogs(fn, () => true);
    return logs.map((entry) => entry.message);
  } finally {
    logLibrary.setLevel(previousLevel);
  }
}

const MODES: Record<string, PartyOptions> = {
  "the default rendezvous": {},
  "lockless rendezvous": { locklessRendezvous: true },
  "retain mode": {
    locklessRendezvous: true,
    retainFiles: true,
    timestampInFilename: true,
  },
};

describe("a folder where writes leave macOS companion files", () => {
  for (const [mode, opts] of Object.entries(MODES))
    for (const [writers, aOnMac, bOnMac] of [
      ["both parties", true, true],
      ["the first party", true, false],
      ["the second party", false, true],
    ] as const)
      test(`${mode}, companions from ${writers}: two exchanges in turn complete and log none`, async () => {
        const files = new Map<string, Buffer>();
        const client = (onMac: boolean) =>
          onMac ? macClient(files) : makeMockClient({ files }).client;
        const lines = await linesDuring(async () => {
          for (const [a, b] of [
            [ID_A, ID_B],
            [
              "00000000-0000-4000-8000-000000000002",
              "ffffffff-ffff-4fff-bfff-fffffffffffe",
            ],
          ]) {
            await exchange(
              party(a, client(aOnMac), opts),
              party(b, client(bOnMac), opts),
            );
            // What a run on another machine, or a killed one, leaves behind.
            files.set(`${DIR}/._${helloName(a)}`, COMPANION);
          }
        });
        expect(lines.length).toBeGreaterThan(0);
        expect(lines.filter((line) => line.includes("._"))).toEqual([]);
      });

  for (const sweepExchangeFiles of [false, true])
    test(`companions of every protocol file, with none of the files, neither stop a run nor are deleted (sweep ${sweepExchangeFiles})`, async () => {
      const names = [
        helloName(ID_A),
        joiningName(ID_A),
        abortMarkerName(ID_A, new Uint8Array(32).fill(1)),
        `${ID_A}-${ID_B}-lock.json`,
        `${ID_A}-100.json`,
        ackMarkerName(ID_B, helloName(ID_A).slice(0, -".json".length)),
        ackMarkerName(ID_B, `${ID_A}-20260102T030405-000-100`),
      ];
      const files = new Map(
        names.map((name) => [`${DIR}/._${name}`, COMPANION]),
      );
      const { client } = makeMockClient({ files });
      const before = companionsIn(files);
      await exchange(
        party("00000000-0000-4000-8000-000000000002", client, {
          sweepExchangeFiles,
        }),
        party("ffffffff-ffff-4fff-bfff-fffffffffffe", client, {}),
      );
      expect([...files.keys()]).toEqual(before);
    });

  test("companions of the partner's messages and abort marker written mid-run are not read or reported", async () => {
    const { client, files } = makeMockClient();
    const peerToken = new Uint8Array(32).fill(2);
    const events: unknown[] = [];
    const lines = await linesDuring(async () => {
      const conn = await makeConnectedConn(client, {
        pollingFrequency: 5,
        verbose: 0,
      });
      conn.id = ID_A;
      conn.peerId = ID_B;
      conn.armAbort(new Uint8Array(32).fill(1), peerToken);
      conn.on("error", (err) => events.push(err));
      conn.on("data", (data) => events.push(data));
      files.set(`${DIR}/._${ID_B}-100.json`, COMPANION);
      files.set(`${DIR}/._${abortMarkerName(ID_B, peerToken)}`, COMPANION);
      await runPoller(conn, notifyAfterListings(client, 5).reached);
    });
    expect(events).toEqual([]);
    expect(lines.filter((line) => line.includes("._"))).toEqual([]);
    expect(companionsIn(files)).toHaveLength(2);
  });
});

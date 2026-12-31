import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  MAX_KEPT_SFTP_RUNS,
  MAX_KEPT_SFTP_RUN_AGE_MS,
  keptSftpRunRecord,
} from "@exchange/keptSftpRuns";

import { memoryStorage } from "../../utils/memoryStorage";

import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { SftpRunPlace } from "@exchange/keptSftpRuns";

const STORAGE_KEY = "alcove-sftp-runs";
const RUN_ID = "3f0c2f0e-6c0b-4f43-9f0e-2d8c3c1f7a10";
const OTHER_RUN_ID = "8e0c0b1e-6c0a-4f5e-9d43-0a5a3f0f8f10";

let storage: Storage;
beforeEach(() => {
  storage = memoryStorage();
  vi.stubGlobal("sessionStorage", storage);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const place = (
  server: Partial<SFTPConnectionConfig["server"]> = {},
  rest: Partial<Pick<SftpRunPlace, "relayUrl" | "accepting">> & {
    options?: SFTPConnectionConfig["options"];
  } = {},
): SftpRunPlace => {
  const { options, ...where } = rest;
  return {
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        path: "/county/exchange",
        username: "ana",
        ...server,
      },
      ...(options !== undefined && { options }),
    },
    relayUrl: "wss://relay.example.org/sftp",
    accepting: true,
    ...where,
  };
};

const interruptedIn = async (at: SftpRunPlace) =>
  (await keptSftpRunRecord(at)).interrupted();

const beginIn = async (at: SftpRunPlace, id = RUN_ID) =>
  (await keptSftpRunRecord(at)).began(id);

const RETAIN = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
};

describe.each([
  ["accepting", true],
  ["inviting", false],
])("the last SFTP run on the %s side", (_, accepting) => {
  const here = () => place({}, { accepting });

  test("is kept with the partner it met until a close of its own finds nothing left", async () => {
    const record = await keptSftpRunRecord(here());
    expect(await record.interrupted()).toBeUndefined();
    record.began(RUN_ID);
    expect(await interruptedIn(here())).toEqual({ id: RUN_ID });
    record.partnerMet(RUN_ID, "partner");
    const met = { id: RUN_ID, partnerId: "partner" };
    expect(await interruptedIn(here())).toEqual(met);
    record.nothingLeft(OTHER_RUN_ID);
    expect(await interruptedIn(here())).toEqual(met);
    record.nothingLeft(RUN_ID);
    expect(await interruptedIn(here())).toBeUndefined();
    expect(storage.length).toBe(0);
  });

  test.each<[string, SftpRunPlace]>([
    ["server", place({ host: "sftp.example.com" }, { accepting })],
    ["port", place({ port: 2222 }, { accepting })],
    ["folder", place({ path: "/county/other" }, { accepting })],
    [
      "account's home folder",
      (({ connection: { server, ...connection }, ...rest }) => {
        const { path: _path, ...home } = server;
        return { ...rest, connection: { ...connection, server: home } };
      })(here()),
    ],
    ["account", place({ username: "ben" }, { accepting })],
    [
      "relay",
      place({}, { accepting, relayUrl: "wss://relay.example.com/sftp" }),
    ],
    ["side", place({}, { accepting: !accepting })],
    ["file handling", place({}, { accepting, options: RETAIN })],
  ])("is not read for another %s", async (_name, elsewhere) => {
    await beginIn(here());
    expect(await interruptedIn(elsewhere)).toBeUndefined();
    await beginIn(elsewhere, OTHER_RUN_ID);
    (await keptSftpRunRecord(elsewhere)).nothingLeft(RUN_ID);
    expect(await interruptedIn(here())).toEqual({ id: RUN_ID });
    expect(await interruptedIn(elsewhere)).toEqual({ id: OTHER_RUN_ID });
  });

  test("is not read for either of its separate folders changed or swapped", async () => {
    const split = (inboundPath: string, outboundPath: string) => ({
      ...here(),
      connection: {
        channel: "sftp" as const,
        server: {
          host: "sftp.example.org",
          username: "ana",
          inboundPath,
          outboundPath,
        },
        options: RETAIN,
      },
    });
    await beginIn(split("/in", "/out"));
    expect(await interruptedIn(split("/in", "/out"))).toEqual({ id: RUN_ID });
    for (const [inbound, outbound] of [
      ["/out", "/in"],
      ["/in", "/other"],
      ["/other", "/out"],
    ])
      expect(await interruptedIn(split(inbound, outbound))).toBeUndefined();
  });
});

test("a server's default port is the same place named or not", async () => {
  await beginIn(place());
  expect(await interruptedIn(place({ port: 22 }))).toEqual({ id: RUN_ID });
});

test("storage holds no address, account or sign-in, and the same whatever the password", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const storedWith = async (password: string) => {
    await beginIn(place({ password }));
    return storage.getItem(STORAGE_KEY) ?? "";
  };
  const stored = await storedWith("first-example-password");
  expect(await storedWith("another-example-password")).toBe(stored);
  expect(Object.keys((JSON.parse(stored) as Array<object>)[0]).sort()).toEqual([
    "at",
    "id",
    "place",
  ]);
  for (const text of ["example", "county", "ana", "wss"])
    expect(stored).not.toContain(text);
});

test(`keeps the last ${MAX_KEPT_SFTP_RUNS} folders' runs, dropping the oldest`, async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const folder = (index: number) => place({ path: `/folder-${index}` });
  for (let index = 0; index <= MAX_KEPT_SFTP_RUNS; index++) {
    vi.setSystemTime(Date.now() + 1);
    await beginIn(folder(index));
  }
  expect(await interruptedIn(folder(0))).toBeUndefined();
  for (let index = 1; index <= MAX_KEPT_SFTP_RUNS; index++)
    expect(await interruptedIn(folder(index))).toEqual({ id: RUN_ID });
});

test("does not read a run past the age it is kept for, and drops it at the next write", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await beginIn(place());
  vi.setSystemTime(Date.now() + MAX_KEPT_SFTP_RUN_AGE_MS);
  expect(await interruptedIn(place())).toEqual({ id: RUN_ID });
  vi.setSystemTime(Date.now() + 1);
  expect(await interruptedIn(place())).toBeUndefined();
  await beginIn(place({ path: "/other" }), OTHER_RUN_ID);
  expect(storage.getItem(STORAGE_KEY)).not.toContain(RUN_ID);
});

test("holds the last run for a retry on the page where storage refuses it", async () => {
  vi.stubGlobal("sessionStorage", {
    ...memoryStorage(),
    setItem: () => {
      throw new Error("storage refused");
    },
  });
  await beginIn(place());
  expect(await interruptedIn(place())).toEqual({ id: RUN_ID });
  (await keptSftpRunRecord(place())).nothingLeft(RUN_ID);
  expect(await interruptedIn(place())).toBeUndefined();
});

test.each<[string, (run: Record<string, unknown>) => unknown]>([
  ["an id this app does not write", (run) => ({ ...run, id: "../partner" })],
  ["an extra member", (run) => ({ ...run, path: "/elsewhere" })],
  ["an empty partner id", (run) => ({ ...run, partnerId: "" })],
  [
    "a partner id over the bound",
    (r) => ({ ...r, partnerId: "p".repeat(999) }),
  ],
  ["no time", ({ at: _at, ...run }) => run],
])("reads nothing from storage holding %s", async (_, damage) => {
  await beginIn(place());
  const [run] = JSON.parse(storage.getItem(STORAGE_KEY) ?? "") as Array<
    Record<string, unknown>
  >;
  storage.setItem(STORAGE_KEY, JSON.stringify([damage(run)]));
  expect(await interruptedIn(place())).toBeUndefined();
});

test("a malformed entry loses only itself", async () => {
  const good = place({ path: "/good" });
  await beginIn(place());
  await beginIn(good, OTHER_RUN_ID);
  const runs = JSON.parse(storage.getItem(STORAGE_KEY) ?? "") as Array<
    Record<string, unknown>
  >;
  storage.setItem(
    STORAGE_KEY,
    JSON.stringify(
      runs.map((run) => (run.id === RUN_ID ? { ...run, id: ".." } : run)),
    ),
  );
  expect(await interruptedIn(place())).toBeUndefined();
  expect(await interruptedIn(good)).toEqual({ id: OTHER_RUN_ID });
  await beginIn(place({ path: "/next" }));
  expect(await interruptedIn(good)).toEqual({ id: OTHER_RUN_ID });
});

test("a run begins where the browser refuses Web Locks", async () => {
  vi.stubGlobal("navigator", {
    get locks(): LockManager {
      throw new Error("refused");
    },
  });
  const record = await keptSftpRunRecord(place());
  record.opened(new Promise<void>(() => undefined));
  record.began(RUN_ID);
  expect(await record.interrupted()).toEqual({ id: RUN_ID });
});

test("a run another tab still has open is not taken for an interrupted one", async () => {
  const held: Array<{ name: string }> = [];
  vi.stubGlobal("navigator", {
    locks: {
      query: () => Promise.resolve({ held }),
      request: (name: string, until: () => Promise<unknown>) => {
        const lock = { name };
        held.push(lock);
        return until().then(() => held.splice(held.indexOf(lock), 1));
      },
    },
  });
  let settle = (): void => undefined;
  const closed = new Promise<void>((resolve) => (settle = resolve));
  const original = await keptSftpRunRecord(place());
  original.opened(closed);
  original.began(RUN_ID);

  // The duplicated tab: a copy of the storage, under its own modules.
  vi.resetModules();
  const duplicate = await import("@exchange/keptSftpRuns");
  const record = await duplicate.keptSftpRunRecord(place());
  expect(await record.interrupted()).toBeUndefined();
  settle();
  await closed;
  await vi.waitFor(() => expect(held).toEqual([]));
  expect(await record.interrupted()).toEqual({ id: RUN_ID });
});

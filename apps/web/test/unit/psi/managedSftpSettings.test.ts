import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import {
  MAX_PEER_ID_BYTES,
  generateSharedSecret,
} from "@alcove/connection-settings/connection";
import { computeHostKeyFingerprint } from "@alcove/file-sync/sshHostKey";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  ManagedSftpServerKeyNotSavedError,
  checkManagedSftpServerKey,
  openManagedSftpRunConnection,
} from "@psi/managed/managedSftpRun";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  createManagedExchange,
  getManagedExchange,
  persistManagedExchangeHostKeyPin,
  recordManagedExchangeLastRun,
  replaceManagedExchangeHostKeyPin,
  updateManagedExchangeLocalFields,
} from "@psi/managed/managedExchangeStore";
import {
  managedSftpHostKeyPins,
  managedSftpRunTarget,
  runnableManagedExchangeOrRefuse,
} from "@psi/managed/managedExchangeRecord";
import { ManagedExchangeHeldError } from "@psi/managed/managedExchangeRun";
import { ManagedRunStoppedError } from "@psi/managed/managedWindowRuns";
import { ManagedSftpAccountChangedError } from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { applyManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import { rememberManagedSftpCredential } from "@psi/managed/managedSftpCredential";
import { separateFoldersPeerIdChange } from "@psi/managed/managedRecordConnection";

import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";
import { storedSignIn } from "../../utils/sftpSignInFixtures";
import { transportHolding } from "../../utils/inMemorySftpTransport";

import type * as SftpRunConnection from "@psi/transport/sftpRunConnection";
import type { BrowserHostKeyServer } from "@psi/transport/browserSsh/browserHostKeyTrust";
import type { BrowserSftpTransportOptions } from "@psi/transport/browserSsh/browserSftpTransport";
import type { FakeIndexedDb } from "../../utils/fakeIndexedDb";
import type { FileSyncOptions } from "@alcove/connection-settings/connection";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedSftpSettings } from "@psi/managed/managedRecordConnection";

/**
 * An edit of a saved SFTP exchange's connection: what it does to the server's
 * confirmed key and the saved sign-in, and what a key check or a run that
 * overlaps it stores and dials. The servers are held in memory; a second tab is
 * a second caller of the store.
 */

const dialing = vi.hoisted(() => ({
  dial: undefined as
    ((options: BrowserSftpTransportOptions) => FileTransportClient) | undefined,
}));
vi.mock("@psi/transport/sftpRunConnection", async (importOriginal) => {
  const actual = await importOriginal<typeof SftpRunConnection>();
  return {
    ...actual,
    openSftpRunConnection: (
      options: Parameters<typeof actual.openSftpRunConnection>[0],
    ) => actual.openSftpRunConnection({ ...options, transport: dialing.dial }),
    browserSftpHostKeyProbe: (
      endpoint: Parameters<typeof actual.browserSftpHostKeyProbe>[0],
    ) =>
      actual.browserSftpHostKeyProbe({ ...endpoint, transport: dialing.dial }),
  };
});

const OLD = "sftp.example.org";
const NEW = "sftp.example.net";
const RELAY = "wss://relay.example.org/sftp";
const PASSWORD = "correct horse battery staple";

function sshString(body: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}
const hostKey = (fill: number) =>
  Buffer.concat([
    sshString(Buffer.from("ssh-ed25519")),
    sshString(Buffer.alloc(32, fill)),
  ]);
const SERVED = { [OLD]: hostKey(7), [NEW]: hostKey(9) };
/** The key each server presents; {@link presents} changes one. */
let hostKeys: Record<string, Buffer<ArrayBuffer>>;
const CHANGED = hostKey(11);

const presents = (host: string, key: Buffer<ArrayBuffer>) => {
  hostKeys[host] = key;
};
const keyOf = (host: string) => computeHostKeyFingerprint(hostKeys[host]);

type HostVerifier = (blob: Buffer, verify: (ok: boolean) => void) => void;

/** Each connection made: the server, and whether it was signed in to. */
let dials: Array<{ host: string; signedIn: boolean }>;
let fake: FakeIndexedDb;
let ended: AbortController;

function dialServer(): FileTransportClient {
  const connect = (options: Record<string, unknown>): Promise<void> =>
    new Promise((resolve, reject) => {
      const dial = { host: options["host"] as string, signedIn: false };
      dials.push(dial);
      (options["hostVerifier"] as HostVerifier)(
        hostKeys[dial.host],
        (accepted) => {
          dial.signedIn = accepted;
          if (accepted) resolve();
          else reject(new Error("the host key was refused"));
        },
      );
    });
  return new Proxy(transportHolding(new Map()), {
    get: (target, name: keyof FileTransportClient) =>
      name === "connect" ? connect : (target[name] as unknown),
  });
}

beforeAll(async () => {
  await import("@psi/transport/sftpRunConnection");
});

beforeEach(() => {
  dials = [];
  hostKeys = { ...SERVED };
  dialing.dial = dialServer;
  ended = new AbortController();
  fake = createFakeIndexedDb();
  vi.stubGlobal("indexedDB", fake.factory);
  vi.stubGlobal("localStorage", { removeItem: () => {} });
});

afterEach(() => {
  ended.abort(new Error("the test ended"));
  vi.unstubAllGlobals();
});

/** A saved exchange over {@link OLD} with a saved password; `pinned` where its
 * key is confirmed. */
async function saved(pinned: boolean): Promise<ManagedExchangeRecord> {
  const record = await createManagedExchange({
    label: "Riverbend over SFTP",
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "sftp",
        server: {
          host: OLD,
          path: "/exchange",
          username: "riverbend",
          ...(pinned && { hostKeyFingerprint: await keyOf(OLD) }),
        },
      },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "acceptor",
    sharedSecret: generateSharedSecret(),
    sftpRelayUrl: RELAY,
  });
  await rememberManagedSftpCredential(record, { password: PASSWORD });
  return record;
}

const edit = (id: string, sftpSettings: ManagedSftpSettings) =>
  updateManagedExchangeLocalFields(id, { sftpSettings });

async function stored(id: string): Promise<ManagedExchangeRecord> {
  const record = await getManagedExchange(id);
  if (record === undefined) throw new Error("the exchange is not stored");
  return record;
}

const pinsOf = async (id: string) => managedSftpHostKeyPins(await stored(id));

/** A question about a server's key, left open until `answer` is called. */
function question() {
  let answer: (trusted: boolean) => void = () => {};
  let ask: (server: BrowserHostKeyServer) => void = () => {};
  const asked = new Promise<BrowserHostKeyServer>((resolve) => (ask = resolve));
  const answered = new Promise<boolean>((resolve) => (answer = resolve));
  return {
    asked,
    answer,
    confirmPresentedKey: vi.fn(
      (_presented: unknown, server: BrowserHostKeyServer) => {
        ask(server);
        return answered;
      },
    ),
  };
}

const yes = () => Promise.resolve(true);

/** Open `record`'s run; what it ends with, or undefined while it waits for its
 * partner until the test ends. */
function open(
  record: ManagedExchangeRecord,
  confirmPresentedKey?: Parameters<typeof checkManagedSftpServerKey>[1],
): Promise<unknown> {
  return openManagedSftpRunConnection(runnableManagedExchangeOrRefuse(record), {
    signal: ended.signal,
    onRunNotice: () => {},
    ...(confirmPresentedKey && { confirmPresentedKey }),
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
}

const untilSignedIn = (host: string) =>
  vi.waitFor(() => expect(dials.at(-1)).toEqual({ host, signedIn: true }));

describe("an edit of the connection", () => {
  test.each<[string, ManagedSftpSettings, { key: boolean; signIn: boolean }]>([
    [
      "the relay",
      { relayUrl: "wss://relay.example.net/sftp" },
      { key: true, signIn: true },
    ],
    ["the folder", { path: "/other" }, { key: true, signIn: true }],
    ["the port, named as 22", { port: 22 }, { key: true, signIn: true }],
    ["the server", { host: NEW }, { key: false, signIn: true }],
    ["the port", { port: 2222 }, { key: false, signIn: true }],
    ["the username", { username: "lakeside" }, { key: true, signIn: false }],
    [
      "the server and the username",
      { host: NEW, username: "lakeside" },
      { key: false, signIn: false },
    ],
  ])(
    "of %s keeps or drops the confirmed key and the saved sign-in in its own write",
    async (_name, settings, keeps) => {
      const { id } = await saved(true);
      const at = fake.transactions.length;
      const edited = await edit(id, settings);

      expect(fake.transactions.slice(at)).toHaveLength(1);
      expect(await stored(id)).toEqual(edited);
      expect(managedSftpHostKeyPins(edited)).toEqual(
        keeps.key ? [await keyOf(OLD)] : [],
      );
      expect((await storedSignIn(id)) !== undefined).toBe(keeps.signIn);
      const { relayUrl, ...server } = settings;
      const target = managedSftpRunTarget(edited);
      expect(target?.connection.server).toMatchObject(server);
      expect(target?.relayUrl).toBe(relayUrl ?? RELAY);
    },
  );

  const RETAIN = {
    retainFiles: true,
    locklessRendezvous: true,
    timestampInFilename: true,
  };
  const TO_TWO: ManagedSftpSettings = {
    path: null,
    inboundPath: "/theirs",
    outboundPath: "/ours",
  };
  const TO_ONE: ManagedSftpSettings = {
    path: "/shared",
    inboundPath: null,
    outboundPath: null,
  };

  const connectionOf = (record: ManagedExchangeRecord) => {
    const target = managedSftpRunTarget(record);
    if (target === undefined) throw new Error("the exchange runs over SFTP");
    return target.connection;
  };

  test("from one folder to two and back writes the folders and their file handling once each, and nothing else", async () => {
    const { id } = await saved(true);
    await updateManagedExchangeLocalFields(id, {
      schedule: {
        anchor: "2026-12-01T09:00:00.000Z",
        intervalDays: 7,
        windowSeconds: 3600,
        nextWindow: "2027-01-05T09:00:00.000Z",
        consecutiveMisses: 1,
      },
    });
    const ranAt = "2026-12-29T09:00:00.000Z";
    await recordManagedExchangeLastRun(
      id,
      { at: ranAt, outcome: "succeeded" },
      Date.parse(ranAt),
    );
    const before = await stored(id);
    const signIn = await storedSignIn(id);
    const { path: _path, ...server } = connectionOf(before).server;

    for (const [settings, connection] of [
      [
        TO_TWO,
        {
          channel: "sftp",
          server: { ...server, inboundPath: "/theirs", outboundPath: "/ours" },
          options: RETAIN,
        },
      ],
      [TO_ONE, { channel: "sftp", server: { ...server, path: "/shared" } }],
    ] as const) {
      const at = fake.transactions.length;
      const edited = await edit(id, settings);
      expect(fake.transactions.slice(at)).toHaveLength(1);
      expect(await stored(id)).toEqual(edited);
      expect(edited).toEqual({
        ...before,
        exchangeFile: { ...before.exchangeFile, connection },
      });
      expect(await storedSignIn(id)).toEqual(signIn);
    }
    expect(await pinsOf(id)).toEqual([await keyOf(OLD)]);
  });

  test("of a folder alone leaves the file handling as it is", async () => {
    const { id } = await saved(true);
    await edit(id, TO_TWO);
    const { options, server } = connectionOf(
      await edit(id, { outboundPath: "/moved" }),
    );
    expect(options).toEqual(RETAIN);
    expect(server).toMatchObject({
      inboundPath: "/theirs",
      outboundPath: "/moved",
    });
  });

  /** An imported exchange in one folder with `options`. */
  function importedWith(options: FileSyncOptions): ManagedExchangeRecord {
    const connection = {
      channel: "sftp" as const,
      server: { host: OLD, path: "/exchange", username: "riverbend" },
    };
    return buildManagedExchangeRecord({
      label: "",
      exchangeFile: {
        ...composeManagedExchangeFile({
          connection,
          linkageTerms: getDefaultLinkageTerms("County Health Dept"),
        }),
        connection: { ...connection, options },
      },
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
      sftpRelayUrl: RELAY,
    });
  }

  test("between one folder and two keeps an imported file's other options, and the file names its peer_id needs", () => {
    const options = {
      peerId: "site-%Y%m%d%H%M%S",
      timestampInFilename: true,
      pollIntervalMs: 5000,
    };
    const record = importedWith(options);
    expect(connectionOf(record).options).toEqual(options);
    expect(separateFoldersPeerIdChange(record)).toBeUndefined();
    const two = applyManagedExchangeLocalEdits(record, {
      sftpSettings: TO_TWO,
    });
    expect(connectionOf(two).options).toEqual({ ...options, ...RETAIN });
    const one = applyManagedExchangeLocalEdits(two, { sftpSettings: TO_ONE });
    expect(connectionOf(one).options).toEqual(options);
  });

  test("from one folder to two adds the date and time to a fixed peer_id, which one folder then keeps", () => {
    const record = importedWith({ peerId: "site", timestampInFilename: true });
    const peerId = "site-%Y%m%d%H%M%S";
    expect(separateFoldersPeerIdChange(record)).toEqual({
      from: "site",
      to: peerId,
    });
    const two = applyManagedExchangeLocalEdits(record, {
      sftpSettings: TO_TWO,
    });
    expect(connectionOf(two).options).toEqual({ ...RETAIN, peerId });
    const one = applyManagedExchangeLocalEdits(two, { sftpSettings: TO_ONE });
    expect(connectionOf(one).options).toEqual({
      peerId,
      timestampInFilename: true,
    });
    const longest = importedWith({
      peerId: "s".repeat(MAX_PEER_ID_BYTES),
      timestampInFilename: true,
    });
    expect(() =>
      applyManagedExchangeLocalEdits(longest, { sftpSettings: TO_TWO }),
    ).not.toThrow();
  });

  test("of another setting leaves the key and the sign-in", async () => {
    const { id } = await saved(true);
    await updateManagedExchangeLocalFields(id, { label: "Renamed" });
    expect(await pinsOf(id)).toEqual([await keyOf(OLD)]);
    expect(await storedSignIn(id)).toBeDefined();
  });
});

describe("a check of the server's key", () => {
  test("reads the changed server's key without signing in, and stores it on a yes", async () => {
    const { id } = await saved(true);
    await edit(id, { host: NEW });
    const { confirmPresentedKey, asked, answer } = question();
    const checked = checkManagedSftpServerKey(id, confirmPresentedKey);

    expect(await asked).toEqual({ host: NEW });
    expect(confirmPresentedKey.mock.calls[0][0]).toMatchObject({
      fingerprint: await keyOf(NEW),
    });
    expect(await pinsOf(id)).toEqual([]);
    answer(true);
    expect(await checked).toEqual({
      kind: "confirmed",
      record: await stored(id),
    });
    expect(await pinsOf(id)).toEqual([await keyOf(NEW)]);
    expect(dials).toEqual([{ host: NEW, signedIn: false }]);
  });

  test("stores none on a no", async () => {
    const { id } = await saved(false);
    expect(
      await checkManagedSftpServerKey(id, () => Promise.resolve(false)),
    ).toEqual({ kind: "declined" });
    expect(await pinsOf(id)).toEqual([]);
  });

  test("reads the key, and asks nothing where it is the saved one", async () => {
    const record = await saved(true);
    const { confirmPresentedKey } = question();
    expect(
      await checkManagedSftpServerKey(record.id, confirmPresentedKey),
    ).toEqual({ kind: "same", host: OLD, saved: 1 });
    expect(confirmPresentedKey).not.toHaveBeenCalled();
    expect(await stored(record.id)).toEqual(record);
    expect(dials).toEqual([{ host: OLD, signedIn: false }]);
  });

  /** A dial during which `change` is stored, as another tab does it. */
  function dialWhile(change: () => Promise<unknown>) {
    dialing.dial = () => {
      const client = dialServer();
      return new Proxy(client, {
        get: (target, name: keyof FileTransportClient) =>
          name === "connect"
            ? async (options: Record<string, unknown>) => {
                await change();
                return target.connect(options);
              }
            : (target[name] as unknown),
      });
    };
  }

  test.each<[string, (id: string) => Promise<unknown>]>([
    ["the server", (id) => edit(id, { host: NEW })],
    ["the port", (id) => edit(id, { port: 2222 })],
    [
      "the relay",
      (id) => edit(id, { relayUrl: "wss://relay.example.net/sftp" }),
    ],
    [
      "the saved key",
      async (id) => {
        const other = await computeHostKeyFingerprint(CHANGED);
        await replaceManagedExchangeHostKeyPin(id, other, await stored(id));
      },
    ],
  ])(
    "says neither that the key is the saved one nor asks, where %s is changed while it reads",
    async (_name, change) => {
      const { id } = await saved(true);
      dialWhile(() => change(id));
      const { confirmPresentedKey } = question();
      expect(await checkManagedSftpServerKey(id, confirmPresentedKey)).toEqual({
        kind: "changed",
      });
      expect(confirmPresentedKey).not.toHaveBeenCalled();
    },
  );

  test("finds the saved key where another setting is changed while it reads", async () => {
    const { id } = await saved(true);
    dialWhile(() => edit(id, { path: "/other", username: "lakeside" }));
    expect((await checkManagedSftpServerKey(id, yes)).kind).toBe("same");
    expect(managedSftpRunTarget(await stored(id))?.connection.server.path).toBe(
      "/other",
    );
  });

  test("counts the saved keys the server presented one of", async () => {
    const { id } = await saved(false);
    for (const key of [hostKeys[OLD], CHANGED])
      await persistManagedExchangeHostKeyPin(
        id,
        await computeHostKeyFingerprint(key),
        { host: OLD },
      );
    expect(await checkManagedSftpServerKey(id, yes)).toEqual({
      kind: "same",
      host: OLD,
      saved: 2,
    });
  });

  test("says that a key the store refused was not saved", async () => {
    const before = await saved(true);
    presents(OLD, CHANGED);
    const failing = checkManagedSftpServerKey(before.id, () => {
      vi.stubGlobal("indexedDB", {
        open: () => {
          throw new Error("the store is closed");
        },
      });
      return Promise.resolve(true);
    });
    await expect(failing).rejects.toThrow(ManagedSftpServerKeyNotSavedError);
    vi.stubGlobal("indexedDB", fake.factory);
    expect(await stored(before.id)).toEqual(before);
  });

  test("shows a changed key beside the saved one, and replaces that one alone on a yes", async () => {
    const before = await saved(true);
    const savedKey = await keyOf(OLD);
    presents(OLD, CHANGED);
    const { confirmPresentedKey, asked, answer } = question();
    const checked = checkManagedSftpServerKey(before.id, confirmPresentedKey);
    await asked;
    expect(confirmPresentedKey.mock.calls).toEqual([
      [
        expect.objectContaining({ fingerprint: await keyOf(OLD) }),
        { host: OLD },
        [savedKey],
      ],
    ]);
    answer(true);

    const outcome = await checked;
    const after = await stored(before.id);
    expect(outcome).toEqual({ kind: "confirmed", record: after });
    expect(after).toEqual({
      ...before,
      exchangeFile: {
        ...before.exchangeFile,
        connection: {
          ...before.exchangeFile.connection,
          server: {
            ...managedSftpRunTarget(before)?.connection.server,
            hostKeyFingerprint: await keyOf(OLD),
          },
        },
      },
    });
    expect(await storedSignIn(before.id)).toBeDefined();
    expect(dials).toEqual([{ host: OLD, signedIn: false }]);
  });

  test("keeps the saved key on a no", async () => {
    const before = await saved(true);
    presents(OLD, CHANGED);
    expect(
      await checkManagedSftpServerKey(before.id, () => Promise.resolve(false)),
    ).toEqual({ kind: "declined" });
    expect(await stored(before.id)).toEqual(before);
  });

  test.each<[string, (id: string) => Promise<unknown>]>([
    ["the server", (id) => edit(id, { host: NEW })],
    ["the port", (id) => edit(id, { port: 2222 })],
    [
      "the relay",
      (id) => edit(id, { relayUrl: "wss://relay.example.net/sftp" }),
    ],
    [
      "the saved key",
      async (id) => {
        presents(OLD, hostKey(13));
        await checkManagedSftpServerKey(id, yes);
      },
    ],
  ])(
    "replaces nothing where %s is changed before the yes",
    async (_name, change) => {
      const { id } = await saved(true);
      presents(OLD, CHANGED);
      const { confirmPresentedKey, asked, answer } = question();
      const checked = checkManagedSftpServerKey(id, confirmPresentedKey);
      await asked;
      await change(id);
      const changed = await stored(id);
      answer(true);

      expect(await checked).toEqual({ kind: "changed" });
      expect(await stored(id)).toEqual(changed);
      expect(await pinsOf(id)).not.toContain(
        await computeHostKeyFingerprint(CHANGED),
      );
    },
  );

  test("stores the key once where two tabs replace it with the same one", async () => {
    const { id } = await saved(true);
    presents(OLD, CHANGED);
    const { confirmPresentedKey, asked, answer } = question();
    const earlier = checkManagedSftpServerKey(id, confirmPresentedKey);
    await asked;
    expect((await checkManagedSftpServerKey(id, yes)).kind).toBe("confirmed");
    answer(true);
    expect((await earlier).kind).toBe("confirmed");
    expect(await pinsOf(id)).toEqual([await keyOf(OLD)]);
  });

  test("stores none where the server cannot be reached", async () => {
    const before = await saved(true);
    dialing.dial = () => {
      throw new Error("the relay is closed");
    };
    await expect(checkManagedSftpServerKey(before.id, yes)).rejects.toThrow();
    expect(await stored(before.id)).toEqual(before);
  });

  test.each([
    ["the server", { host: NEW }],
    ["the port", { port: 2222 }],
    ["the relay", { relayUrl: "wss://relay.example.net/sftp" }],
  ])(
    "stores none where %s is changed before the yes",
    async (_name, settings) => {
      const { id } = await saved(false);
      const { confirmPresentedKey, asked, answer } = question();
      const checked = checkManagedSftpServerKey(id, confirmPresentedKey);
      await asked;
      await edit(id, settings);
      answer(true);

      expect(await checked).toEqual({ kind: "changed" });
      expect(await pinsOf(id)).toEqual([]);
    },
  );

  test("stores the key where nothing in the end changed before the yes", async () => {
    const { id } = await saved(false);
    const { confirmPresentedKey, asked, answer } = question();
    const checked = checkManagedSftpServerKey(id, confirmPresentedKey);
    await asked;
    await edit(id, { host: NEW });
    await edit(id, { host: OLD });
    answer(true);

    expect((await checked).kind).toBe("confirmed");
    expect(await pinsOf(id)).toEqual([await keyOf(OLD)]);
  });

  test.each([
    ["old", "new"],
    ["new", "old"],
  ])(
    "in two tabs, one of them open since before the change, stores the new server's alone: the %s one answered first",
    async (first) => {
      const { id } = await saved(false);
      const before = question();
      const earlier = checkManagedSftpServerKey(id, before.confirmPresentedKey);
      await before.asked;
      await edit(id, { host: NEW });
      const after = question();
      const later = checkManagedSftpServerKey(id, after.confirmPresentedKey);
      expect(await after.asked).toEqual({ host: NEW });

      const answers = [
        async () => {
          before.answer(true);
          expect((await earlier).kind).toBe("changed");
        },
        async () => {
          after.answer(true);
          expect((await later).kind).toBe("confirmed");
        },
      ];
      if (first === "new") answers.reverse();
      for (const answer of answers) await answer();
      expect(await pinsOf(id)).toEqual([await keyOf(NEW)]);
    },
  );
});

describe("a run beside an edit of the server", () => {
  test("started before it, stores no key on the changed exchange", async () => {
    const record = await saved(false);
    const { confirmPresentedKey, asked, answer } = question();
    void open(record, confirmPresentedKey);
    expect(await asked).toEqual({ host: OLD });
    await edit(record.id, { host: NEW });
    answer(true);

    // The run goes on with the settings it started with.
    await untilSignedIn(OLD);
    expect(await pinsOf(record.id)).toEqual([]);
    expect(await open(await stored(record.id))).toBeInstanceOf(
      ManagedExchangeHeldError,
    );
  });

  test("started before it and confirmed before it, leaves the changed exchange no key", async () => {
    const record = await saved(false);
    void open(record, yes);
    await untilSignedIn(OLD);
    expect(await pinsOf(record.id)).toEqual([await keyOf(OLD)]);
    await edit(record.id, { host: NEW });
    expect(await pinsOf(record.id)).toEqual([]);
  });

  test("beside a check of the new server's key, leaves that key alone", async () => {
    const record = await saved(false);
    const { confirmPresentedKey, asked, answer } = question();
    void open(record, confirmPresentedKey);
    await asked;
    await edit(record.id, { host: NEW });
    await checkManagedSftpServerKey(record.id, yes);
    answer(true);

    await untilSignedIn(OLD);
    expect(await pinsOf(record.id)).toEqual([await keyOf(NEW)]);
  });

  test("on the schedule, dials nothing until the key is confirmed, then signs in with the password saved for the exchange", async () => {
    const { id } = await saved(true);
    await edit(id, { host: NEW });
    expect(await open(await stored(id))).toBeInstanceOf(
      ManagedExchangeHeldError,
    );
    expect(dials).toEqual([]);

    await checkManagedSftpServerKey(id, yes);
    void open(await stored(id));
    await untilSignedIn(NEW);
    expect(dials.map(({ host }) => host)).toEqual([NEW, NEW]);
  });

  test("at the page, asks about the new server's key before it signs in", async () => {
    const { id } = await saved(true);
    await edit(id, { host: NEW });
    const { confirmPresentedKey, asked, answer } = question();
    void open(await stored(id), confirmPresentedKey);
    expect(await asked).toEqual({ host: NEW });
    expect(dials).toEqual([{ host: NEW, signedIn: false }]);
    answer(true);
    await untilSignedIn(NEW);
    expect(await pinsOf(id)).toEqual([await keyOf(NEW)]);
  });

  test("from a record read before it, dials neither server", async () => {
    const before = await saved(true);
    await edit(before.id, { host: NEW });
    expect(await open(before)).toBeInstanceOf(ManagedRunStoppedError);
    expect(await open(before, yes)).toBeInstanceOf(
      ManagedSftpAccountChangedError,
    );
    expect(dials).toEqual([]);
  });
});

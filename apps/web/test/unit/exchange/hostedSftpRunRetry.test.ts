import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";

import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";

import {
  ConfirmedHostKeyMemory,
  openHostedSftpRun,
} from "@exchange/hostedSftpRun";
import {
  PARTNER_RUN_ENDED_ACCEPTING_RUN_NOTICE,
  PARTNER_RUN_ENDED_RUN_NOTICE,
} from "@psi/runWarnings";
import { keptSftpRunRecord } from "@exchange/keptSftpRuns";

import { memoryStorage } from "../../utils/memoryStorage";
import { transportHolding } from "../../utils/inMemorySftpTransport";

import type * as SftpRunConnection from "@psi/transport/sftpRunConnection";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { RunConnection } from "@psi/transport/runConnection";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

/**
 * A hosted SFTP run started after another in the same folder: while that run's
 * connection is still closing, which a page offers since it shows a failure
 * before the close ends, and after a lost session or a completed exchange. Both
 * parties share a server held in memory.
 */

const server = vi.hoisted(() => ({
  dial: undefined as (() => FileTransportClient) | undefined,
}));
vi.mock("@psi/transport/sftpRunConnection", async (importOriginal) => {
  const actual = await importOriginal<typeof SftpRunConnection>();
  return {
    ...actual,
    openSftpRunConnection: (
      options: Parameters<typeof actual.openSftpRunConnection>[0],
    ) => actual.openSftpRunConnection({ ...options, transport: server.dial }),
  };
});

/** The page imports the connection as a run opens, which on a loaded machine
 * can take longer than a test may. */
beforeAll(async () => {
  await import("@psi/transport/sftpRunConnection");
}, 60_000);

const RELAY = "wss://relay.example.org/sftp";

function connectionTo(path: string, retainFiles = false): SFTPConnectionConfig {
  return {
    channel: "sftp",
    server: {
      host: "sftp.example.org",
      path,
      username: "ana",
      hostKeyFingerprint: "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s",
    },
    options: {
      pollIntervalMs: 10,
      ...(retainFiles && {
        retainFiles: true,
        locklessRendezvous: true,
        timestampInFilename: true,
      }),
    },
  };
}

/** This test's own folder: a page holds the close of an earlier run in it. */
let folder: string;
let folders = 0;

let files: Map<string, Buffer>;
let dials: number;
let notices: Array<string>;
let ended: AbortController;
/** Loses the session of the connection dialed last: every later operation
 * rejects, but for a safeDelete, which does nothing. */
let loseSession: () => void;

beforeEach(() => {
  vi.stubGlobal("sessionStorage", memoryStorage());
  folder = `/exchange-${++folders}`;
  files = new Map();
  dials = 0;
  notices = [];
  ended = new AbortController();
  server.dial = () => {
    dials++;
    let lost = false;
    loseSession = () => (lost = true);
    return new Proxy(transportHolding(files), {
      get: (target, member) => {
        const operation = Reflect.get(target, member) as unknown;
        if (typeof operation !== "function") return operation;
        return (...args: Array<unknown>) =>
          !lost || member === "end"
            ? (operation as (...a: Array<unknown>) => unknown).apply(
                target,
                args,
              )
            : member === "safeDelete"
              ? Promise.resolve()
              : Promise.reject(new Error("the session was lost"));
      },
    });
  };
});
afterEach(() => {
  ended.abort(new Error("the test ended"));
  vi.unstubAllGlobals();
});

function openHosted({
  signal = ended.signal,
  accepting = false,
  connection = connectionTo(folder),
}: {
  signal?: AbortSignal;
  accepting?: boolean;
  connection?: SFTPConnectionConfig;
} = {}): Promise<RunConnection> {
  const opened = openHostedSftpRun(
    {
      connection,
      relayUrl: RELAY,
      signIn: { method: "password", password: "typed at the run" },
      dropSignIn: () => {},
      dropTypedSignIn: () => {},
      dropSignedInWith: () => {},
      confirmPresentedKey: () => Promise.resolve(false),
      onServerRefusalWait: () => {},
      confirmedKeys: new ConfirmedHostKeyMemory(),
    },
    { basis: {}, expires: undefined },
    { signal, onRunNotice: (message) => notices.push(message), accepting },
  );
  opened.catch(() => {});
  return opened;
}

const recordedRun = async (
  accepting = false,
  connection = connectionTo(folder),
) =>
  (
    await keptSftpRunRecord({ connection, relayUrl: RELAY, accepting })
  ).interrupted();

const aWhile = () => new Promise((resolve) => setTimeout(resolve, 150));

async function openPartner(
  connection = connectionTo(folder),
): Promise<FileSyncConnection> {
  const partner = new FileSyncConnection(transportHolding(files), {
    verbose: -1,
  });
  await partner.open(connection);
  return partner;
}

const helloIn = (directory: string, except: ReadonlyArray<string> = []) =>
  vi.waitFor(() => {
    const hello = [...files.keys()].find(
      (path) =>
        path.startsWith(`${directory}/`) &&
        path.includes("-hello-") &&
        !except.includes(path),
    );
    if (hello === undefined) throw new Error("no hello yet");
    return hello;
  });

/** A run that met a partner and is closing: its close waits for the partner to
 * read its last message, until `partnerReads`. */
async function closingRun() {
  const partner = await openPartner();
  const [run] = await Promise.all([openHosted(), partner.synchronize()]);
  await run.connection.send("the last message");
  const closed = Promise.resolve(run.connection.close());
  return { closed, partner, partnerReads: () => partner.start() };
}

describe("a retry started while the failed run is closing", () => {
  test("opens no session until that close has settled, and does not take the closing run for an interrupted one", async () => {
    const { closed, partner, partnerReads } = await closingRun();
    const id = (await recordedRun())?.id;
    expect(id).toBeDefined();
    const before = [...files.keys()];

    const retried = openHosted();
    await aWhile();
    expect(dials).toBe(1);
    expect([...files.keys()]).toEqual(before);

    partnerReads();
    await closed;
    await partner.close();
    const [own, theirs] = await Promise.all([
      retried,
      openHosted({ accepting: true }),
    ]);
    expect(notices).toEqual([]);
    expect((await recordedRun())?.id).not.toBe(id);
    await own.connection.send("from the retry");
    expect(await theirs.connection.receive()).toBe("from the retry");
  });

  test("can be cancelled during that wait", async () => {
    const { closed, partnerReads } = await closingRun();
    const cancel = new AbortController();
    const retried = openHosted({ signal: cancel.signal });
    await aWhile();
    cancel.abort(new Error("cancelled at the page"));
    await expect(retried).rejects.toThrow("cancelled at the page");
    expect(dials).toBe(1);
    partnerReads();
    await closed;
  });
});

describe.each([
  ["accepting", true, PARTNER_RUN_ENDED_ACCEPTING_RUN_NOTICE],
  ["inviting", false, PARTNER_RUN_ENDED_RUN_NOTICE],
])("the next run in a folder, on the %s side", (_, accepting, endedNotice) => {
  /** Leaves the waiting hello of a run whose session was lost. */
  async function leftHello(connection = connectionTo(folder)): Promise<string> {
    const run = openHosted({ accepting, connection });
    const hello = await helloIn(connection.server.path ?? "");
    loseSession();
    await expect(run).rejects.toThrow("the session was lost");
    expect(files.has(hello)).toBe(true);
    return hello;
  }

  test("deletes the hello a lost session left, and no other file", async () => {
    const own = await leftHello();
    const id = (await recordedRun(accepting))?.id ?? "";
    const others = [
      `${folder}/notes.txt`,
      `${folder}/${id}.txt`,
      `${folder}-other/${id}-hello-46.json`,
    ];
    for (const path of others) files.set(path, Buffer.from("{}"));

    const next = openHosted({ accepting });
    await helloIn(folder, [own, ...others]);
    expect(files.has(own)).toBe(false);
    for (const path of others) expect(files.has(path)).toBe(true);
    ended.abort(new Error("the test ended"));
    await expect(next).rejects.toThrow();
  });

  test("leaves the files of a run cut in another folder", async () => {
    const elsewhere = await leftHello(connectionTo(`${folder}-other`));
    void openHosted({ accepting });
    await helloIn(folder);
    expect(files.has(elsewhere)).toBe(true);
  });

  test("ends the run of the partner a lost session left, and meets its next one", async () => {
    const partner = await openPartner();
    const [run] = await Promise.all([
      openHosted({ accepting }),
      partner.synchronize(),
    ]);
    const read = new Promise((resolve) => partner.once("data", resolve));
    loseSession();
    await run.connection.close();
    expect((await recordedRun(accepting))?.partnerId).toBe(partner.id);

    const next = openHosted({ accepting });
    partner.start();
    expect(await read).toEqual({ kexMsg: "abort" });
    await partner.close();
    const again = await openPartner();
    await Promise.all([next, again.synchronize()]);
    expect(notices).toEqual([endedNotice]);
    await again.close();
  });

  test("meets a waiting partner that its cut run had not met", async () => {
    const connection = connectionTo(folder);
    connection.options = { ...connection.options, inactivityTimeoutMs: 1_000 };
    const partner = await openPartner(connection);
    const met = partner.synchronize();
    const hello = await helloIn(folder);
    const record = await keptSftpRunRecord({
      connection,
      relayUrl: RELAY,
      accepting,
    });
    record.began(crypto.randomUUID());
    const next = openHosted({ accepting, connection });
    await aWhile();
    expect(files.has(hello)).toBe(true);
    const [run] = await Promise.all([next, met]);
    expect(notices).toEqual([]);
    await partner.send("from the partner that waited");
    expect(await run.connection.receive()).toBe("from the partner that waited");
    await partner.close();
  });

  test("clears nothing of a completed exchange whose files are kept", async () => {
    const kept = connectionTo(folder, true);
    const partner = await openPartner(kept);
    const [run] = await Promise.all([
      openHosted({ accepting, connection: kept }),
      partner.synchronize(),
    ]);
    expect(await recordedRun(accepting, kept)).toBeDefined();
    run.onExchangeCompleted?.();
    expect(await recordedRun(accepting, kept)).toBeUndefined();
    await run.connection.close();
    await partner.close();
    expect(await recordedRun(accepting, kept)).toBeUndefined();
  });
});

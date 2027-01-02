// Writing without renaming (docs/spec/FILE_SYNC_RUN.md, Writing without
// renaming): with the option on, every write site writes its final name
// directly, pre-tracks it in delete mode, and issues no rename; with it off,
// a rename the server refuses ends the run naming the option.

import { describe, expect, test } from "vitest";

import {
  FileSyncConnection,
  type FileTransportClient,
} from "../src/fileSyncConnection.ts";

import {
  failureCauseError,
  failureCauseOf,
} from "@alcove/failure-causes/failureCause";
import {
  HostKeyRefusedError,
  TransportOperationStalledError,
  TransportWriteIndeterminateError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";

import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { makeMockClient } from "../src/testing/memoryFileTransport.ts";
import { renameOwnTemp } from "../src/internal/fileSyncWrite.ts";
import { abortMarkerName } from "../src/abortMarker.ts";
import { sessionLostAgainError } from "../src/sftpOperationRecovery.ts";
import {
  LOCK_HELLO_BODY,
  helloBodyFor,
  helloName,
  joiningName,
  responsibleFilesOf,
  withCapturedLines,
} from "../src/testing/fileSyncConnectionFixture.ts";

const ID_A = "00000000-0000-4000-8000-000000000001";
const ID_B = "ffffffff-ffff-4fff-bfff-ffffffffffff";
const DIR = "/test";

const baseName = (p: string): string => p.slice(p.lastIndexOf("/") + 1);

// The ack `ackerId` writes of `helloWriterId`'s lockless hello.
const locklessHelloAckName = (ackerId: string, helloWriterId: string): string =>
  `${ackerId}-${helloName(
    helloWriterId,
    helloBodyFor({ locklessRendezvous: true, retainFiles: false }),
  ).slice(0, -".json".length)}-ack.json`;

// One party's view of the shared in-memory directory, recording every write,
// rename and delete it issues by file name. `failPutTo` makes a put write its
// bytes and then reject, as a connection lost after the server created the
// file does. `holdDelete` parks a delete until the returned promise settles.
// `failDeleteOnce` makes the first delete of that name reject without deleting.
function recordingClient(
  files: Map<string, Buffer>,
  opts: {
    failPutTo?: (name: string) => boolean;
    holdDelete?: (name: string) => Promise<void> | undefined;
    failDeleteOnce?: string;
    renameError?: Error;
  } = {},
): {
  client: FileTransportClient;
  ops: string[];
  written: Map<string, Buffer>;
} {
  const { client } = makeMockClient({
    files,
    ...(opts.renameError !== undefined
      ? { renameError: opts.renameError }
      : {}),
  });
  const ops: string[] = [];
  const written = new Map<string, Buffer>();
  let deleteFailurePending = opts.failDeleteOnce !== undefined;
  return {
    ops,
    written,
    client: {
      ...client,
      put: async (src, dest, putOptions) => {
        ops.push(`put:${baseName(dest)}`);
        await client.put(src, dest, putOptions);
        written.set(baseName(dest), files.get(dest)!);
        if (opts.failPutTo?.(baseName(dest)))
          throw new Error("connection lost after the write began");
      },
      rename: async (from, to) => {
        ops.push(`rename:${baseName(from)}->${baseName(to)}`);
        return client.rename(from, to);
      },
      delete: async (p) => {
        ops.push(`delete:${baseName(p)}`);
        if (deleteFailurePending && baseName(p) === opts.failDeleteOnce) {
          deleteFailurePending = false;
          throw Object.assign(new Error("_delete: Permission denied"), {
            code: 3,
          });
        }
        await opts.holdDelete?.(baseName(p));
        return client.delete(p);
      },
      safeDelete: async (p) => {
        ops.push(`safeDelete:${baseName(p)}`);
        return client.safeDelete(p);
      },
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
    pollingFrequency: 10,
    timeToLive: new Date(Date.now() + 10_000),
    verbose: -1,
    ...opts,
  });
  conn.id = id;
  conn.connected = true;
  conn.path = DIR;
  return conn;
}

const RETAIN = {
  locklessRendezvous: true,
  retainFiles: true,
  timestampInFilename: true,
};

function nextData(conn: FileSyncConnection): Promise<unknown> {
  return new Promise((resolve) => conn.once("data", resolve));
}

// Runs one message each way, plus a second from A so a retain-mode sender
// waits on the receiver's ack, then closes both parties.
async function exchangeAndClose(
  a: FileSyncConnection,
  b: FileSyncConnection,
): Promise<void> {
  const bGotFirst = nextData(b);
  const aGot = nextData(a);
  a.start();
  b.start();
  await a.send({ from: "a", n: 1 });
  expect(await bGotFirst).toEqual({ from: "a", n: 1 });
  await b.send({ from: "b" });
  expect(await aGot).toEqual({ from: "b" });
  const bGotSecond = nextData(b);
  await a.send({ from: "a", n: 2 });
  expect(await bGotSecond).toEqual({ from: "a", n: 2 });
  await Promise.all([a.close(), b.close()]);
}

function expectNoRenameOrTemp(ops: string[]): void {
  expect(ops.filter((op) => op.startsWith("rename:"))).toEqual([]);
  expect(ops.filter((op) => op.includes("temp-"))).toEqual([]);
}

describe("both parties write without renaming", () => {
  test("lock path: the joiner writes its sentinel, deletes the peer hello, writes its hello, then deletes the sentinel", async () => {
    const files = new Map<string, Buffer>();
    const a = recordingClient(files);
    const b = recordingClient(files);
    const connA = party(ID_A, a.client, { writeWithoutRenaming: true });
    const connB = party(ID_B, b.client, { writeWithoutRenaming: true });

    const syncA = connA.synchronize();
    await expect.poll(() => files.has(`${DIR}/${helloName(ID_A)}`)).toBe(true);
    await Promise.all([syncA, connB.synchronize()]);

    expect(a.ops[0]).toBe(`put:${helloName(ID_A)}`);
    expect(b.ops.slice(0, 4)).toEqual([
      `put:${joiningName(ID_B)}`,
      `delete:${helloName(ID_A)}`,
      `put:${helloName(ID_B)}`,
      `delete:${joiningName(ID_B)}`,
    ]);

    await exchangeAndClose(connA, connB);
    expectNoRenameOrTemp([...a.ops, ...b.ops]);
    expect([...files.keys()]).toEqual([]);
  });

  test("lockless rendezvous: hellos, acks and messages are written to their final names", async () => {
    const files = new Map<string, Buffer>();
    const a = recordingClient(files);
    const b = recordingClient(files);
    const opts = { writeWithoutRenaming: true, locklessRendezvous: true };
    const connA = party(ID_A, a.client, opts);
    const connB = party(ID_B, b.client, opts);

    await Promise.all([connA.synchronize(), connB.synchronize()]);
    expect(a.ops).toContain(`put:${locklessHelloAckName(ID_A, ID_B)}`);
    expect(b.ops).toContain(`put:${locklessHelloAckName(ID_B, ID_A)}`);

    await exchangeAndClose(connA, connB);
    expectNoRenameOrTemp([...a.ops, ...b.ops]);
    expect([...files.keys()]).toEqual([]);
  });

  test("retain mode: messages and message acks are written to their final names and kept", async () => {
    const files = new Map<string, Buffer>();
    const a = recordingClient(files);
    const b = recordingClient(files);
    const opts = { writeWithoutRenaming: true, ...RETAIN };
    const connA = party(ID_A, a.client, opts);
    const connB = party(ID_B, b.client, opts);

    await Promise.all([connA.synchronize(), connB.synchronize()]);
    await exchangeAndClose(connA, connB);

    expectNoRenameOrTemp([...a.ops, ...b.ops]);
    const messageAcks = b.ops.filter(
      (op) => op.startsWith(`put:${ID_B}-${ID_A}-`) && op.endsWith("-ack.json"),
    );
    // The hello ack and one ack per message from A.
    expect(messageAcks.length).toBe(3);
    expect(responsibleFilesOf(connA).size).toBe(0);
    expect(files.size).toBeGreaterThan(0);
  });

  test("the abort marker is written to its final name", async () => {
    const files = new Map<string, Buffer>();
    const a = recordingClient(files);
    const conn = party(ID_A, a.client, { writeWithoutRenaming: true });
    conn.peerId = ID_B;
    const selfToken = new Uint8Array(32).fill(1);
    conn.armAbort(selfToken, new Uint8Array(32).fill(2));
    await conn.writeAbortMarker();
    const markerName = abortMarkerName(ID_A, selfToken);
    expect(a.ops).toEqual([`put:${markerName}`]);
    expect(files.has(`${DIR}/${markerName}`)).toBe(true);
  });
});

describe("a lock joiner writing without renaming, against a peer without the mode", () => {
  test("the peer completes rendezvous and runs its loop while the joiner's sentinel is still listed", async () => {
    const files = new Map<string, Buffer>();
    let releaseSentinelDelete!: () => void;
    const sentinelDeleteHeld = new Promise<void>(
      (resolve) => (releaseSentinelDelete = resolve),
    );
    const a = recordingClient(files);
    const b = recordingClient(files, {
      holdDelete: (name) =>
        name === joiningName(ID_B) ? sentinelDeleteHeld : undefined,
    });
    const connA = party(ID_A, a.client, {});
    const connB = party(ID_B, b.client, { writeWithoutRenaming: true });
    const errorsA: unknown[] = [];
    connA.on("error", (err) => errorsA.push(err));

    const syncA = connA.synchronize();
    await expect.poll(() => files.has(`${DIR}/${helloName(ID_A)}`)).toBe(true);
    const syncB = connB.synchronize();

    // A sees B's hello beside B's sentinel, completes, and polls its loop
    // with the sentinel still present.
    await syncA;
    expect(connA.peerId).toBe(ID_B);
    expect(files.has(`${DIR}/${joiningName(ID_B)}`)).toBe(true);
    connA.start();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(errorsA).toEqual([]);

    releaseSentinelDelete();
    await syncB;
    expect(connB.peerId).toBe(ID_A);
    expect(files.has(`${DIR}/${joiningName(ID_B)}`)).toBe(false);

    const aGot = nextData(connA);
    const bGot = nextData(connB);
    connB.start();
    await connB.send({ from: "b" });
    expect(await aGot).toEqual({ from: "b" });
    await connA.send({ from: "a" });
    expect(await bGot).toEqual({ from: "a" });
    await Promise.all([connA.close(), connB.close()]);

    expectNoRenameOrTemp(b.ops);
    expect(a.ops.some((op) => op.startsWith("rename:"))).toBe(true);
    expect(errorsA).toEqual([]);
    expect([...files.keys()]).toEqual([]);
  });
});

test("a lock joiner whose sentinel delete fails after its hello is written completes, logs it, and removes the sentinel at close", async () => {
  const files = new Map<string, Buffer>();
  const sentinel = joiningName(ID_B);
  const a = recordingClient(files);
  const b = recordingClient(files, { failDeleteOnce: sentinel });
  const errorsB: unknown[] = [];

  // The parties are built inside the capture so their loggers bind to it, B
  // at verbose 0 so its info line reaches the capture.
  const logs = await withCapturedLines("INFO", async () => {
    const connA = party(ID_A, a.client, {});
    const connB = party(ID_B, b.client, {
      writeWithoutRenaming: true,
      verbose: 0,
    });
    connB.on("error", (err) => errorsB.push(err));
    const syncA = connA.synchronize();
    await expect.poll(() => files.has(`${DIR}/${helloName(ID_A)}`)).toBe(true);
    await Promise.all([syncA, connB.synchronize()]);

    expect(connB.peerId).toBe(ID_A);
    expect(files.has(`${DIR}/${sentinel}`)).toBe(true);
    expect(responsibleFilesOf(connB).has(sentinel)).toBe(true);

    // B's loop lists its own lingering sentinel without reporting it.
    const aGot = nextData(connA);
    const bGot = nextData(connB);
    connA.start();
    connB.start();
    await connB.send({ from: "b" });
    expect(await aGot).toEqual({ from: "b" });
    await connA.send({ from: "a" });
    expect(await bGot).toEqual({ from: "a" });
    await Promise.all([connA.close(), connB.close()]);
  });

  expect(errorsB).toEqual([]);
  expect(files.has(`${DIR}/${sentinel}`)).toBe(false);
  const lines = logs.filter((entry) => entry.message.includes(sentinel));
  expect(lines).toHaveLength(1);
  expect(lines[0].message).toContain("Permission denied");
});

describe("a direct write that throws leaves its final name tracked for cleanup()", () => {
  test("the hello", async () => {
    const files = new Map<string, Buffer>();
    const hello = helloName(ID_A);
    const a = recordingClient(files, {
      failPutTo: (name) => name === hello,
    });
    const conn = party(ID_A, a.client, { writeWithoutRenaming: true });

    await expect(conn.synchronize()).rejects.toThrow(/connection lost/);
    expect(responsibleFilesOf(conn).has(hello)).toBe(true);
    await conn.cleanup();
    expect(files.has(`${DIR}/${hello}`)).toBe(false);
  });

  test("the joining sentinel, before the peer hello is deleted", async () => {
    const files = new Map<string, Buffer>();
    files.set(`${DIR}/${helloName(ID_A)}`, LOCK_HELLO_BODY);
    const sentinel = joiningName(ID_B);
    const b = recordingClient(files, { failPutTo: (n) => n === sentinel });
    const conn = party(ID_B, b.client, { writeWithoutRenaming: true });

    await expect(conn.synchronize()).rejects.toThrow(/connection lost/);
    expect(responsibleFilesOf(conn).has(sentinel)).toBe(true);
    await conn.cleanup();
    expect(files.has(`${DIR}/${sentinel}`)).toBe(false);
    expect(files.has(`${DIR}/${helloName(ID_A)}`)).toBe(true);
  });

  test("the joiner's hello, leaving the sentinel for the peer's recovery", async () => {
    const files = new Map<string, Buffer>();
    files.set(`${DIR}/${helloName(ID_A)}`, LOCK_HELLO_BODY);
    const hello = helloName(ID_B);
    const b = recordingClient(files, { failPutTo: (n) => n === hello });
    const conn = party(ID_B, b.client, { writeWithoutRenaming: true });

    await expect(conn.synchronize()).rejects.toThrow(/connection lost/);
    expect(responsibleFilesOf(conn).has(hello)).toBe(true);
    expect(responsibleFilesOf(conn).has(joiningName(ID_B))).toBe(false);
    await conn.cleanup();
    expect(files.has(`${DIR}/${hello}`)).toBe(false);
    expect(files.has(`${DIR}/${joiningName(ID_B)}`)).toBe(true);
  });

  test("the lockless hello ack, swept by the rendezvous rollback", async () => {
    const files = new Map<string, Buffer>();
    const ackName = locklessHelloAckName(ID_A, ID_B);
    const a = recordingClient(files, { failPutTo: (n) => n === ackName });
    const b = recordingClient(files);
    const opts = { writeWithoutRenaming: true, locklessRendezvous: true };
    const connA = party(ID_A, a.client, opts);
    const connB = party(ID_B, b.client, {
      ...opts,
      timeToLive: new Date(Date.now() + 300),
    });

    const results = await Promise.allSettled([
      connA.synchronize(),
      connB.synchronize(),
    ]);
    expect(results[0].status).toBe("rejected");
    expect(a.ops).toContain(`safeDelete:${ackName}`);
    expect(files.has(`${DIR}/${ackName}`)).toBe(false);
    await connB.close();
  });

  test("a message, which is reported as an unsettled write and spends its seq", async () => {
    const files = new Map<string, Buffer>();
    const a = recordingClient(files, {
      failPutTo: (n) => n.startsWith(`${ID_A}-`) && n !== helloName(ID_A),
    });
    const conn = party(ID_A, a.client, { writeWithoutRenaming: true });
    conn.peerId = ID_B;

    const err = await conn.send({ m: 1 }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(TransportWriteIndeterminateError);
    expect(statesItsOwnNextStep(err)).toBe(true);
    expect(((err as Error).cause as Error).message).toMatch(/connection lost/);
    const written = [...files.keys()].map(baseName);
    expect(written.length).toBe(1);
    expect(responsibleFilesOf(conn).has(written[0])).toBe(true);
    await expect(conn.send({ m: 2 })).rejects.toThrow(
      /sequence number 0 was spent/,
    );
    await conn.cleanup();
    expect(files.size).toBe(0);
  });
});

test("a direct write ended by a refused host key raises that refusal and still spends its seq", async () => {
  const a = recordingClient(new Map<string, Buffer>());
  const refusal = new HostKeyRefusedError("refused key");
  a.client.put = () => Promise.reject(refusal);
  const conn = party(ID_A, a.client, { writeWithoutRenaming: true });
  conn.peerId = ID_B;

  await expect(conn.send({ m: 1 })).rejects.toBe(refusal);
  expect(conn.failedSendMayHaveArrived()).toBe(true);
  await expect(conn.send({ m: 2 })).rejects.toThrow(
    /sequence number 0 was spent/,
  );
});

test.each<[string, Error]>([
  ["a refused host key", new HostKeyRefusedError("refused key")],
  [
    "a refused sign-in",
    failureCauseError({ kind: "sftp-sign-in-refused", username: "alice" }),
  ],
  ["a second lost session", sessionLostAgainError(new Error("dropped"))],
])(
  "a lock joiner's sentinel delete ended by %s ends the rendezvous",
  async (_name, refusal) => {
    const files = new Map<string, Buffer>();
    files.set(`${DIR}/${helloName(ID_A)}`, LOCK_HELLO_BODY);
    const b = recordingClient(files);
    const performDelete = b.client.delete;
    b.client.delete = (p) =>
      baseName(p) === joiningName(ID_B)
        ? Promise.reject(refusal)
        : performDelete(p);
    const conn = party(ID_B, b.client, { writeWithoutRenaming: true });

    await expect(conn.synchronize()).rejects.toBe(refusal);
  },
);

describe("with the mode off, a refused rename is the rename-refused cause", () => {
  const noSuchFile = (): Error =>
    Object.assign(new Error("_rename: No such file"), { code: 2 });

  function expectRenameRefused(
    err: unknown,
    link: string,
    finalName: unknown,
    refusal: unknown,
  ): void {
    const error = err as Error;
    expect(failureCauseOf(error)).toEqual({ kind: "rename-refused" });
    expect(error.message).toBe(
      "A file this side wrote under a temporary name could not be renamed " +
        "into place, so the server may not allow renames.",
    );
    const cause = error.cause as Error;
    expect(cause.message).toBe(link);
    const named = cause.cause as Error;
    expect(named.message).toEqual(finalName);
    expect(named.cause).toBe(refusal);
  }

  test("at the hello write", async () => {
    const files = new Map<string, Buffer>();
    const refusal = noSuchFile();
    const a = recordingClient(files, { renameError: refusal });
    const conn = party(ID_A, a.client, {});

    const err = await conn.synchronize().then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expectRenameRefused(
      err,
      'the rename failed with "no such file"',
      `renamed to: ${helloName(ID_A)}`,
      refusal,
    );
    expect(a.ops[0]).toMatch(/^put:temp-hello-/);
  });

  test("at a message write", async () => {
    const files = new Map<string, Buffer>();
    const refusal = Object.assign(new Error("ENOENT"), {
      code: "ENOENT",
      syscall: "rename",
    });
    const a = recordingClient(files, { renameError: refusal });
    const conn = party(ID_A, a.client, {});
    conn.peerId = ID_B;

    expectRenameRefused(
      await conn.send({ m: 1 }).catch((e: unknown) => e),
      'the rename failed with "no such file"',
      expect.stringMatching(new RegExp(`^renamed to: ${ID_A}-.*\\.json$`)),
      refusal,
    );
  });

  test.each([
    {
      refusal: "SFTP permission denied",
      error: () =>
        Object.assign(new Error("_rename: Permission denied"), { code: 3 }),
      quoted: "with SFTP status 3 (_rename: Permission denied)",
    },
    {
      refusal: "a folder's EPERM",
      error: () =>
        Object.assign(
          new Error("EPERM: operation not permitted, rename 'a' -> 'b'"),
          { code: "EPERM", syscall: "rename" },
        ),
      quoted: "(EPERM: operation not permitted, rename 'a' -> 'b')",
    },
    {
      refusal: "the generic SFTP failure",
      error: () => Object.assign(new Error("_rename: Failure"), { code: 4 }),
      quoted: "with SFTP status 4 (_rename: Failure)",
    },
  ])(
    "a rename refused with $refusal is quoted in a cause link",
    async ({ error, quoted }) => {
      const files = new Map<string, Buffer>();
      const refusal = error();
      const a = recordingClient(files, { renameError: refusal });
      const conn = party(ID_A, a.client, {});

      const err = await conn.synchronize().then(
        () => undefined,
        (e: unknown) => e as Error,
      );
      expectRenameRefused(
        err,
        `the rename failed ${quoted}`,
        `renamed to: ${helloName(ID_A)}`,
        refusal,
      );
    },
  );

  test("the longest final name is shown on a line of its own", async () => {
    const name = `${"\u0001".repeat(250)}.json`;
    const { client } = makeMockClient();
    client.rename = () => Promise.reject(noSuchFile());

    const err = await renameOwnTemp(client, "t", `${DIR}/${name}`, name).catch(
      (e: unknown) => e,
    );

    expect(
      sanitizeErrorForDisplay(err).split("\ncaused by: ").slice(1),
    ).toEqual([
      'the rename failed with "no such file"',
      `renamed to: ${"\\x01".repeat(250)}.json`,
      "_rename: No such file",
    ]);
  });

  test("a rename failure that states its own next step is reported as itself", async () => {
    const files = new Map<string, Buffer>();
    const stalled = new TransportOperationStalledError("file rename stalled");
    const a = recordingClient(files, { renameError: stalled });
    const conn = party(ID_A, a.client, {});

    await expect(conn.synchronize()).rejects.toBe(stalled);
  });

  test("a rename cut off with the server then out of reach is reported as itself", async () => {
    const files = new Map<string, Buffer>();
    const lost = Object.assign(new Error("The server could not be reached"), {
      code: "ECONNREFUSED",
    });
    const a = recordingClient(files, { renameError: lost });
    const conn = party(ID_A, a.client, {});

    await expect(conn.synchronize()).rejects.toBe(lost);
  });

  test("a rename failure with no status or error code, a refused host key on re-dial, is reported as itself", async () => {
    const files = new Map<string, Buffer>();
    const hostDenied = new Error("Host denied (verification failed)");
    const a = recordingClient(files, { renameError: hostDenied });
    const conn = party(ID_A, a.client, {});

    await expect(conn.synchronize()).rejects.toBe(hostDenied);
  });
});

describe("with the mode off, a rename cut off twice names the server's limit first", () => {
  const locklessHello = helloBodyFor({
    locklessRendezvous: true,
    retainFiles: false,
  });

  test.each<{
    file: string;
    name: string;
    partnerHello?: [string, Buffer];
    options?: PartyOptions;
  }>([
    { file: "the first party's hello", name: helloName(ID_B) },
    {
      file: "the joining party's sentinel",
      name: joiningName(ID_B),
      partnerHello: [helloName(ID_A), LOCK_HELLO_BODY],
    },
    {
      file: "the joining party's hello",
      name: helloName(ID_B),
      partnerHello: [helloName(ID_A), LOCK_HELLO_BODY],
    },
    {
      file: "an ack",
      name: locklessHelloAckName(ID_B, ID_A),
      partnerHello: [helloName(ID_A, locklessHello), locklessHello],
      options: { locklessRendezvous: true },
    },
  ])("at $file", async ({ name, partnerHello, options }) => {
    const files = new Map<string, Buffer>();
    if (partnerHello !== undefined)
      files.set(`${DIR}/${partnerHello[0]}`, partnerHello[1]);
    const b = recordingClient(files);
    const cutOff = sessionLostAgainError(new Error("the session dropped"));
    const performRename = b.client.rename;
    b.client.rename = (from, to) =>
      baseName(to) === name ? Promise.reject(cutOff) : performRename(from, to);
    const conn = party(ID_B, b.client, options ?? {});

    await expect(conn.synchronize()).rejects.toBe(cutOff);
  });
});

test("the mode is not advertised: the hello is byte-for-byte the same with it on or off", async () => {
  const helloBody = async (writeWithoutRenaming: boolean): Promise<Buffer> => {
    const a = recordingClient(new Map<string, Buffer>());
    const conn = party(ID_A, a.client, {
      writeWithoutRenaming,
      timeToLive: new Date(Date.now() + 30),
    });
    await conn.synchronize().catch(() => {});
    const [body] = [...a.written.values()];
    return body;
  };
  const direct = await helloBody(true);
  expect(direct.length).toBeGreaterThan(0);
  expect(direct).toEqual(await helloBody(false));
});

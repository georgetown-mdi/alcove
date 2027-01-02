import fsp from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import {
  DirectoryListingBoundsError,
  TransportOperationStalledError,
  UsageError,
} from "@alcove/errors/errors";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { SSH2SFTPClientAdapter } from "../../../src/connection/ssh2SftpAdapter";
import { MAX_FILENAME_BYTES } from "../../../src/connection/listingGuard";
import { startInProcessSftpServer } from "../../sftpServer/inProcessServer";
import { serverAuth } from "../../sftpServer/testContext";
import type {
  InjectableRequest,
  InjectedAnswer,
  InProcessSftpServer,
} from "../../sftpServer/types";

// In-process fault-injection harness for the malformed-in-flight-reply path.
//
// What this proves, that the mock-driven adapter tests cannot: when a hostile server
// sends a malformed reply to the in-flight request itself, ssh2's NAME/DATA handlers
// delete the request from `_requests` before the malformed-packet check that calls
// doFatalSFTPError runs, so cleanupRequests has nothing left to fail for that reqid.
// The in-flight list()/get() is bounded only by the adapter's own deadline, never by
// cleanupRequests (see ssh2SftpAdapter.ts and docs/spec/SFTP_CONNECTION.md).
//
// The same in-process ssh2 server the conformance suite runs against backs this test
// through its fault hooks (a malformed NAME reply to READDIR, a malformed DATA reply
// to READ, or an over-length NAME batch) -- one in-process server, not two. This
// test stands up its own instance because the fault hooks need the server in the
// same worker as the adapter, out of reach of the conformance suite's globalSetup
// server. The malformed bytes still ride ssh2's real protocol/stream boundary.

const NS = "fatal";

async function connectAdapter(
  srv: InProcessSftpServer,
  stallDeadlineMs?: number,
  maxReconnectAttempts = 0,
): Promise<SSH2SFTPClientAdapter> {
  const adapter =
    stallDeadlineMs === undefined
      ? new SSH2SFTPClientAdapter()
      : // Internal-only test hook: shortens the per-op liveness deadline so the
        // "ultimately bounded" half of the proof runs in milliseconds rather than
        // the real 60 s. It is a non-configurable options field, never wired to
        // any config or CLI surface, so production keeps the fixed bound.
        new SSH2SFTPClientAdapter({ stallDeadlineMs });
  await adapter.connect({
    host: srv.handle.host,
    port: srv.handle.port,
    ...serverAuth(srv.handle.usera),
    maxReconnectAttempts,
  });
  return adapter;
}

// Track a promise's settlement without awaiting it, so the test can assert it is
// still pending after a short window.
function track<T>(p: Promise<T>): { settled: () => boolean } {
  let done = false;
  // Swallow rejection here so a later rejection (after the deadline) is not an
  // unhandled rejection; the test inspects `settled()` for promptness only.
  void p.then(
    () => (done = true),
    () => (done = true),
  );
  return { settled: () => done };
}

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

describe("malformed in-flight SFTP reply", () => {
  let srv: InProcessSftpServer;
  let backingNamespace: string;
  let adapters: SSH2SFTPClientAdapter[];

  beforeAll(async () => {
    srv = await startInProcessSftpServer();
    backingNamespace = path.join(srv.handle.backingDir, NS);
    await fsp.mkdir(backingNamespace, { recursive: true });
  });

  afterAll(async () => {
    await srv.stop();
  });

  beforeEach(() => {
    adapters = [];
    // Reset every fault field, not just the ones this suite drives today, so a
    // later test setting withholdOn/renameFailuresRemaining/readdirBatchSize
    // cannot leak into the next test on the shared server instance.
    srv.inject.answerInstead = null;
    srv.inject.malformedNameOnNextReaddir = false;
    srv.inject.malformedDataOnNextRead = false;
    srv.inject.malformedHandleOnNextOpen = false;
    srv.inject.oversizeNameOnNextReaddir = null;
    srv.inject.nameReplyFilenameBytesOnNextReaddir = null;
    srv.inject.withholdOn = null;
    srv.inject.renameFailuresRemaining = 0;
    srv.inject.readdirBatchSize = 0;
  });

  afterEach(async () => {
    await Promise.all(adapters.map((a) => a.end().catch(() => {})));
  });

  const remote = (suffix = ""): string =>
    `${srv.handle.remoteRoot}/${NS}${suffix}`;

  test("does not crash and does not settle the in-flight list() promptly", async () => {
    // (a) the malformed in-flight reply does not crash the process -- reaching the
    // assertions below is itself part of that proof. (b) the in-flight list() is not
    // settled promptly: cleanupRequests cannot fail it (ssh2 already deleted the
    // request), so it stays pending after a short window. No deadline hook here, so
    // the real 60 s bound applies and the operation hangs for the window.
    const adapter = await connectAdapter(srv);
    adapters.push(adapter);

    srv.inject.malformedNameOnNextReaddir = true;
    const tracked = track(adapter.list(remote()));
    await delay(300);
    expect(tracked.settled()).toBe(false);
  });

  test("does not crash and does not settle the in-flight get() promptly", async () => {
    // Same proof on the read path: a malformed DATA reply to the in-flight READ
    // is not failed by cleanupRequests, so get() stays pending.
    await fsp.writeFile(path.join(backingNamespace, "file"), Buffer.alloc(8));
    const adapter = await connectAdapter(srv);
    adapters.push(adapter);

    srv.inject.malformedDataOnNextRead = true;
    const tracked = track(adapter.get(remote("/file"), { maxBytes: 64 }));
    await delay(300);
    expect(tracked.settled()).toBe(false);
  });

  test("does not crash and does not settle the in-flight get() promptly on a malformed open reply", async () => {
    // Same proof on the open path: a malformed HANDLE reply to the in-flight OPEN
    // is not failed by cleanupRequests, so get() stays pending.
    await fsp.writeFile(path.join(backingNamespace, "file"), Buffer.alloc(8));
    const adapter = await connectAdapter(srv);
    adapters.push(adapter);

    srv.inject.malformedHandleOnNextOpen = true;
    const tracked = track(adapter.get(remote("/file"), { maxBytes: 64 }));
    await delay(300);
    expect(tracked.settled()).toBe(false);
  });

  test("is ultimately bounded: the deadline settles the in-flight list() terminally", async () => {
    // Completes the proof: the wall-clock deadline still bounds the hung operation,
    // raising the typed terminal TransportOperationStalledError (a UsageError).
    // Driven through the internal deadline hook (150 ms here) so the bound fires
    // fast; production uses the fixed 60 s. Together with the real-server hang
    // above, this shows the deadline -- not cleanupRequests -- is what ends it;
    // ssh2SftpAdapter.test.ts's fake-timer tests cover the deadline-logic details.
    const adapter = await connectAdapter(srv, 150);
    adapters.push(adapter);

    srv.inject.malformedNameOnNextReaddir = true;
    const err = await adapter.list(remote()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TransportOperationStalledError);
    expect(err).toBeInstanceOf(UsageError);
  });

  test("rejects a valid NAME batch whose filename exceeds the length bound", async () => {
    // The filename-length directory-listing bound, real-exercised: a real ssh2
    // Server returns a WELL-FORMED NAME packet whose filename exceeds
    // MAX_FILENAME_BYTES, and list() must refuse it with the typed
    // DirectoryListingBoundsError over real wire bytes, not the mocked readdir in
    // ssh2SftpAdapter.test.ts. (The entry-count bound stays on that mock test --
    // crossing its 8,192-entry cap needs multi-packet batching, not worth it here.)
    const adapter = await connectAdapter(srv);
    adapters.push(adapter);

    srv.inject.oversizeNameOnNextReaddir = "x".repeat(MAX_FILENAME_BYTES + 1);
    const err = await adapter.list(remote()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(DirectoryListingBoundsError);
  });

  const answerOnce = (
    op: InjectableRequest["op"],
    answer: InjectedAnswer,
  ): void => {
    srv.inject.answerInstead = (request) => {
      if (request.op !== op) return undefined;
      srv.inject.answerInstead = null;
      return answer;
    };
  };

  const expectUnusableReply = (err: unknown, suffix = ""): void => {
    expect(err).toBeInstanceOf(TransportOperationStalledError);
    const shown = sanitizeErrorForDisplay(err);
    expect(shown).toContain("a reply this run cannot use");
    expect(shown).toContain(remote(suffix));
  };

  const u32 = (value: number): Buffer => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value, 0);
    return bytes;
  };
  const sftpString = (text: string): Buffer =>
    Buffer.concat([u32(Buffer.byteLength(text)), Buffer.from(text)]);
  const packet =
    (type: number, ...body: Buffer[]) =>
    (reqid: number): Buffer => {
      const payload = Buffer.concat([Buffer.from([type]), u32(reqid), ...body]);
      return Buffer.concat([u32(payload.length), payload]);
    };
  const HANDLE = 102;
  const DATA = 103;
  const NAME = 104;

  // Each reply type that a request here can draw, but a status.
  const NOT_A_STATUS: [string, InjectedAnswer][] = [
    ["a name", "name"],
    ["attrs", "attrs"],
    ["a handle", packet(HANDLE, sftpString("h"))],
    ["data", packet(DATA, sftpString("d"))],
  ];
  const NOT_A_HANDLE: [string, InjectedAnswer][] = [
    ["a name", "name"],
    ["attrs", "attrs"],
    ["a status of OK", "ok"],
  ];
  const NOT_ATTRS: [string, InjectedAnswer][] = [
    ["a name", "name"],
    ["a handle", packet(HANDLE, sftpString("h"))],
    ["data", packet(DATA, sftpString("d"))],
    ["a status of OK", "ok"],
  ];
  const NOT_DATA = NOT_A_STATUS.filter(([type]) => type !== "data");

  interface AnsweredOperation {
    operation: string;
    request: InjectableRequest["op"];
    answers: [string, InjectedAnswer][];
    run: (adapter: SSH2SFTPClientAdapter) => Promise<unknown>;
  }
  const put = (adapter: SSH2SFTPClientAdapter): Promise<unknown> =>
    adapter.put(Buffer.from("new"), remote("/file"));
  const get = (adapter: SSH2SFTPClientAdapter): Promise<unknown> =>
    adapter.get(remote("/file"), { maxBytes: 64 });
  const OPERATIONS: AnsweredOperation[] = [
    {
      operation: "rename()",
      request: "RENAME",
      answers: NOT_A_STATUS,
      run: (adapter) => adapter.rename(remote("/file"), remote("/renamed")),
    },
    {
      operation: "delete()",
      request: "REMOVE",
      answers: NOT_A_STATUS,
      run: (adapter) => adapter.delete(remote("/file")),
    },
    {
      operation: "put()",
      request: "OPEN",
      answers: NOT_A_HANDLE,
      run: put,
    },
    {
      operation: "put()",
      request: "WRITE",
      answers: NOT_A_STATUS,
      run: put,
    },
    {
      operation: "put()",
      request: "CLOSE",
      answers: NOT_A_STATUS,
      run: put,
    },
    {
      operation: "put() of a stream",
      request: "WRITE",
      answers: NOT_A_STATUS,
      run: (adapter) =>
        adapter.put(Readable.from([Buffer.from("new")]), remote("/file")),
    },
    {
      operation: "get()",
      request: "OPEN",
      answers: NOT_A_HANDLE,
      run: get,
    },
    {
      operation: "get()",
      request: "READ",
      answers: NOT_DATA,
      run: get,
    },
    {
      operation: "exists()",
      request: "LSTAT",
      answers: NOT_ATTRS,
      run: (adapter) => adapter.exists(remote("/file")),
    },
  ];

  describe("an operation on a file answered with a well-formed reply of another type", () => {
    beforeEach(async () => {
      await fsp.writeFile(path.join(backingNamespace, "file"), "old");
      srv.sessionControls.requests.reset();
    });

    // The default 60 s deadline is in force, so only the check on the reply
    // can settle these within the test's own timeout.
    test.each(
      OPERATIONS.flatMap((operation) =>
        operation.answers.map(([type, answer]) => ({
          ...operation,
          type,
          answer,
        })),
      ),
    )(
      "$operation rejects at once on $type to its $request, sends it once, and the session stays usable",
      async ({ request, answer, run }) => {
        const adapter = await connectAdapter(srv);
        adapters.push(adapter);
        answerOnce(request, answer);
        expectUnusableReply(
          await run(adapter).catch((e: unknown) => e),
          "/file",
        );
        expect(srv.inject.answerInstead).toBeNull();
        expect(srv.sessionControls.requests.read().receivedByOp[request]).toBe(
          1,
        );
        await expect(adapter.list(remote())).resolves.toBeInstanceOf(Array);
      },
    );

    test.each(NOT_A_STATUS)(
      "createExclusive() rejects at once on %s to its CLOSE",
      async (_, answer) => {
        const adapter = await connectAdapter(srv);
        adapters.push(adapter);
        await fsp.rm(path.join(backingNamespace, "new-lock.json"), {
          force: true,
        });
        answerOnce("CLOSE", answer);
        expectUnusableReply(
          await adapter
            .createExclusive(remote("/new-lock.json"))
            .catch((e: unknown) => e),
          "/new-lock.json",
        );
      },
    );

    test.each(NOT_A_STATUS)(
      "safeDelete() resolves on %s and leaves the session usable",
      async (_, answer) => {
        const adapter = await connectAdapter(srv);
        adapters.push(adapter);
        answerOnce("REMOVE", answer);
        await expect(
          adapter.safeDelete(remote("/file")),
        ).resolves.toBeUndefined();
        await expect(adapter.list(remote())).resolves.toBeInstanceOf(Array);
      },
    );

    test.each(NOT_A_STATUS)(
      "get() keeps the bytes it read on %s to its CLOSE",
      async (_, answer) => {
        const adapter = await connectAdapter(srv);
        adapters.push(adapter);
        answerOnce("CLOSE", answer);
        await expect(get(adapter)).resolves.toEqual(Buffer.from("old"));
        await expect(adapter.list(remote())).resolves.toBeInstanceOf(Array);
      },
    );

    test("put() rejects on a name to a WRITE after the first", async () => {
      const adapter = await connectAdapter(srv);
      adapters.push(adapter);
      let writes = 0;
      srv.inject.answerInstead = ({ op }) =>
        op === "WRITE" && ++writes === 2 ? "name" : undefined;
      expectUnusableReply(
        await adapter
          .put(Buffer.alloc(1024 * 1024), remote("/file"))
          .catch((e: unknown) => e),
        "/file",
      );
      expect(writes).toBeGreaterThanOrEqual(2);
    });

    test("a delete tried again after such a reply deletes the file it read", async () => {
      const adapter = await connectAdapter(srv);
      adapters.push(adapter);
      await get(adapter);
      answerOnce("REMOVE", "name");
      expectUnusableReply(
        await adapter.delete(remote("/file")).catch((e: unknown) => e),
        "/file",
      );
      await adapter.delete(remote("/file"));
      expect(await fsp.readdir(backingNamespace)).not.toContain("file");
    });
  });

  describe("a put the server refuses after its file is open", () => {
    const REFUSALS = [
      { status: 3, message: "Permission denied", attempts: 1 },
      { status: 4, message: "Failure", attempts: 6 },
      { status: 14, message: "No space left on device", attempts: 1 },
      { status: 15, message: "Disk quota exceeded", attempts: 1 },
    ];

    const sendsTwoWrites = Buffer.alloc(40_000, 1);

    beforeEach(() => srv.sessionControls.requests.reset());

    test.each(
      (
        [
          ["first write", "WRITE", 1],
          ["second write", "WRITE", 2],
          ["close", "CLOSE", 1],
        ] as const
      ).flatMap(([refused, request, nth]) =>
        REFUSALS.map((refusal) => ({ ...refusal, refused, request, nth })),
      ),
    )(
      "status $status to the $refused fails it with that status, after $attempts attempt(s)",
      async ({ status, message, attempts, request, nth }) => {
        const adapter = await connectAdapter(srv);
        adapters.push(adapter);
        let inThisFile = 0;
        srv.inject.answerInstead = ({ op }) => {
          if (op === "OPEN") inThisFile = 0;
          if (op !== request || ++inThisFile !== nth) return undefined;
          return { status, message };
        };
        const err = await adapter
          .put(sendsTwoWrites, remote("/file"))
          .catch((e: unknown) => e);
        expect(err).toBeInstanceOf(Error);
        expect(err).not.toBeInstanceOf(UsageError);
        expect(err).toMatchObject({ code: status });
        expect(sanitizeErrorForDisplay(err)).toContain(message);
        expect(sanitizeErrorForDisplay(err)).toContain(remote("/file"));
        expect(srv.sessionControls.requests.read().receivedByOp.OPEN).toBe(
          attempts,
        );
        srv.inject.answerInstead = null;
        await expect(adapter.list(remote())).resolves.toBeInstanceOf(Array);
      },
    );

    test("a write refused once with a failure is sent again, and the file is whole", async () => {
      const adapter = await connectAdapter(srv);
      adapters.push(adapter);
      answerOnce("WRITE", "failure");
      await adapter.put(sendsTwoWrites, remote("/file"));
      expect(await fsp.readFile(path.join(backingNamespace, "file"))).toEqual(
        sendsTwoWrites,
      );
      expect(adapter.transportRetryCount).toBe(1);
    });

    test("createExclusive() fails on a failure to its CLOSE", async () => {
      const adapter = await connectAdapter(srv);
      adapters.push(adapter);
      await fsp.rm(path.join(backingNamespace, "refused-lock.json"), {
        force: true,
      });
      answerOnce("CLOSE", "failure");
      await expect(
        adapter.createExclusive(remote("/refused-lock.json")),
      ).rejects.toMatchObject({ code: 4 });
    });
  });

  describe("an open answered with a well-formed reply of another type", () => {
    const WRONG_TYPES = ["name", "attrs", "ok"] as const;

    // The default 60 s deadline is in force, so only the check on the reply
    // can settle these within the test's own timeout.
    test.each(WRONG_TYPES)(
      "list() rejects at once on %s and the session stays usable",
      async (answer) => {
        const adapter = await connectAdapter(srv);
        adapters.push(adapter);
        answerOnce("OPENDIR", answer);
        expectUnusableReply(
          await adapter.list(remote()).catch((e: unknown) => e),
        );
        await expect(adapter.list(remote())).resolves.toBeInstanceOf(Array);
      },
    );

    test.each(WRONG_TYPES)(
      "createExclusive() rejects at once on %s and the session stays usable",
      async (answer) => {
        const adapter = await connectAdapter(srv);
        adapters.push(adapter);
        answerOnce("OPEN", answer);
        expectUnusableReply(
          await adapter
            .createExclusive(remote("/wrong-type-lock.json"))
            .catch((e: unknown) => e),
          "/wrong-type-lock.json",
        );
        await expect(adapter.list(remote())).resolves.toBeInstanceOf(Array);
      },
    );

    test.each(WRONG_TYPES)(
      "a %s that arrives after the listing's deadline leaves the session usable",
      async (answer) => {
        const adapter = await connectAdapter(srv, 150);
        adapters.push(adapter);
        let release!: () => void;
        const released = new Promise<InjectedAnswer>((resolve) => {
          release = () => resolve(answer);
        });
        srv.inject.answerInstead = ({ op }) => {
          if (op !== "OPENDIR") return undefined;
          srv.inject.answerInstead = null;
          return released;
        };
        const err = await adapter.list(remote()).catch((e: unknown) => e);
        expect(sanitizeErrorForDisplay(err)).toContain("withheld");
        release();
        // Answered on the same connection after the late reply.
        await expect(adapter.list(remote())).resolves.toBeInstanceOf(Array);
      },
    );
  });

  describe("a folder read answered with something other than a list of names", () => {
    const NO_ATTRS = u32(0);
    const wholeEntry = Buffer.concat([
      sftpString("x"),
      sftpString("x"),
      NO_ATTRS,
    ]);

    // The default 60 s deadline is in force, so only the check on the reply
    // can settle these within the test's own timeout.
    test.each<[string, InjectedAnswer]>([
      ["attrs", "attrs"],
      ["a handle", packet(HANDLE, sftpString("h"))],
      ["data", packet(DATA, sftpString("d"))],
      [
        "a file name length past the packet, with bytes after it that parse",
        packet(NAME, u32(1), u32(0xffff), sftpString("x"), NO_ATTRS),
      ],
      [
        "a file name length of 2^31, with bytes after it that parse",
        packet(NAME, u32(1), u32(0x80000000), sftpString("x"), NO_ATTRS),
      ],
      [
        "such a file name after a whole entry",
        packet(
          NAME,
          u32(2),
          wholeEntry,
          u32(0xffff),
          sftpString("x"),
          NO_ATTRS,
        ),
      ],
    ])(
      "list() rejects at once on %s, closes the folder, and the session stays usable",
      async (_, answer) => {
        const adapter = await connectAdapter(srv);
        adapters.push(adapter);
        srv.sessionControls.requests.reset();
        answerOnce("READDIR", answer);
        expectUnusableReply(
          await adapter.list(remote()).catch((e: unknown) => e),
        );
        await expect(adapter.list(remote())).resolves.toBeInstanceOf(Array);
        // A listing settles before its close reaches the server.
        await vi.waitFor(() =>
          expect(
            srv.sessionControls.requests.read().receivedByOp,
          ).toMatchObject({ OPENDIR: 2, CLOSE: 2 }),
        );
      },
    );

    // ssh2 drops the callback for these, so the deadline ends the listing.
    test.each<[string, InjectedAnswer, string]>([
      ["a status of OK", "ok", "dropped mid-exchange"],
      [
        "a file name length past the packet and nothing after it",
        packet(NAME, u32(1), u32(0xffff)),
        "Malformed NAME packet",
      ],
      [
        "a file name length of 2^31 and nothing after it",
        packet(NAME, u32(1), u32(0x80000000)),
        "Malformed NAME packet",
      ],
    ])(
      "list() ends at its deadline on %s, and the next operation fails at once",
      async (_, answer, next) => {
        const adapter = await connectAdapter(srv, 500);
        adapters.push(adapter);
        answerOnce("READDIR", answer);
        const startedAt = Date.now();
        const err = await adapter.list(remote()).catch((e: unknown) => e);
        // A timer can fire a millisecond early.
        expect(Date.now() - startedAt).toBeGreaterThanOrEqual(499);
        expect(err).toBeInstanceOf(TransportOperationStalledError);
        expect(sanitizeErrorForDisplay(err)).toContain("withheld");
        const after = Date.now();
        const nextErr = await adapter.list(remote()).catch((e: unknown) => e);
        expect(Date.now() - after).toBeLessThan(400);
        expect(sanitizeErrorForDisplay(nextErr)).toContain(next);
      },
    );

    test("list() after a status of OK connects again where the run may", async () => {
      const adapter = await connectAdapter(srv, 500, 1);
      adapters.push(adapter);
      answerOnce("READDIR", "ok");
      const err = await adapter.list(remote()).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(TransportOperationStalledError);
      await expect(adapter.list(remote())).resolves.toBeInstanceOf(Array);
    });
  });

  // ssh2 reads the length prefix as a signed number, so these pass its own
  // length check and fail inside its parser: the connection ends, and no error
  // reaches the wrapper's listener.
  test.each([0x80000000, 0xffffffff])(
    "a packet length of %i ends the connection at once and the run with it",
    async (length) => {
      const adapter = await connectAdapter(srv);
      adapters.push(adapter);
      srv.inject.answerInstead = ({ op }) => {
        if (op !== "READDIR") return undefined;
        srv.inject.answerInstead = null;
        return () => {
          const packet = Buffer.alloc(9);
          packet.writeUInt32BE(length, 0);
          return packet;
        };
      };
      const err = await adapter.list(remote()).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UsageError);
      expect(sanitizeErrorForDisplay(err)).toContain("dropped mid-exchange");
    },
  );
});

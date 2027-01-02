import { Readable } from "node:stream";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  FrameSizeExceededError,
  HostKeyRefusedError,
  TransportOperationStalledError,
  TransportWriteIndeterminateError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  SFTP_HEARTBEAT_INTERVAL_MS,
  SFTP_PUT_PROGRESS_CHUNK_BYTES,
  SFTP_RECONNECT_DELAY_MS,
  SFTP_STALL_DEADLINE_MS,
} from "@alcove/file-sync/transportOperationBounds";
import {
  failureCauseOf,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { DEFAULT_MAX_RECONNECT_ATTEMPTS } from "@alcove/connection-settings/connection";
import { getLogger } from "@alcove/untrusted-text/logger";
import { renameCutOffTwice } from "@alcove/file-sync/sftpOperationRecovery";

import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshHostKeyRefusedError,
  BrowserSshPasswordRefusedError,
  BrowserSshRelayClosedError,
  BrowserSshSignInUnfinishedError,
  BrowserSshUnreadLimitError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  SftpFailureError,
  SftpNameCountOverCapError,
  SftpPacketTooLargeError,
  SftpProtocolError,
  SftpSessionClosedError,
} from "@psi/transport/browserSsh/sftp/sftpErrors";
import { BrowserSftpTransport } from "@psi/transport/browserSsh/browserSftpTransport";
import { sftpRelayFailureOf } from "@psi/transport/browserSsh/browserSftpRelayFailure";

import { FakeSftp } from "./fakeSftp";

import type { BrowserSshConnectOptions } from "@psi/transport/browserSsh/browserSshClient";
import type { Operation } from "./fakeSftp";
import type { SftpReconnectState } from "@psi/transport/browserSsh/browserSftpTransport";

const ROOT = "/exchange";
const TEMP = `${ROOT}/temp-0b8f6c2e-6a36-4f0e-9d53-3b1a4f2f7c11.tmp`;
const MESSAGE = `${ROOT}/0001.json`;
const LOCK = `${ROOT}/lock.json`;
const PINNED_KEY = Uint8Array.of(1, 2, 3);
const OTHER_KEY = Uint8Array.of(9, 9, 9);

const bytes = (length: number, fill = 7) => new Uint8Array(length).fill(fill);
/** A payload of several WRITEs, so that a cut can fall inside it. */
const LARGE = bytes(3 * SFTP_PUT_PROGRESS_CHUNK_BYTES);

/** What one dial after the first does: signs in, or fails. */
type DialStep = (options: BrowserSshConnectOptions) => Promise<void>;

const failing = (error: Error) => () => Promise.reject(error);
/** Never answers, but for the abort of its signal. */
const hanging: DialStep = ({ signal }) =>
  new Promise((_, reject) =>
    signal?.addEventListener("abort", () => reject(signal.reason as Error)),
  );
const RELAY_GONE = new BrowserSshRelayClosedError(1006, "", false);

/** A server whose files outlast its sessions, and a transport dialing it. */
class Server {
  readonly files = new Map<string, Uint8Array>();
  readonly sessions: Array<FakeSftp> = [];
  /** What each dial after the first does, in turn; once empty, signs in. */
  redials: Array<DialStep> = [];
  /** What each session after the first is cut off at. */
  laterCuts: FakeSftp["cuts"] = [];
  dials = 0;
  /** Whether SFTP starts on a session signed in to. */
  sftpStarts = true;
  /** What the start of SFTP fails with, if it does. */
  sftpStartError: Error | undefined;
  hostKey = PINNED_KEY;
  readonly states: Array<SftpReconnectState> = [];
  readonly run = new AbortController();
  /** The relay sockets this side closed. */
  disposed = 0;
  /** The dials whose sign-in was reached. */
  signIns = 0;

  readonly transport: BrowserSftpTransport;

  constructor(options: { connectionPerPoll?: boolean } = {}) {
    this.transport = this.transportWith(options);
  }

  private transportWith = (own: { connectionPerPoll?: boolean }) =>
    new BrowserSftpTransport({
      ...own,
      password: "typed at the run",
      relayUrl: "wss://relay.test/sftp",
      signal: this.run.signal,
      onReconnect: (state) => this.states.push(state),
      dial: async (options) => {
        this.dials += 1;
        const step = this.dials === 1 ? undefined : this.redials.shift();
        const key = { algorithm: "ssh-ed25519", blob: this.hostKey.slice() };
        if (!(await options.onHostKey(key)))
          throw new BrowserSshHostKeyRefusedError();
        this.signIns += 1;
        await step?.(options);
        return {
          channel: {} as never,
          hostKey: key,
          close: () => Promise.resolve(),
          dispose: () => {
            this.disposed += 1;
          },
        };
      },
      startSftp: () => {
        if (!this.sftpStarts) return new Promise(() => {});
        if (this.sftpStartError !== undefined)
          return Promise.reject(this.sftpStartError);
        const session = new FakeSftp(this.files);
        if (this.sessions.length > 0) session.cuts = this.laterCuts.splice(0);
        this.sessions.push(session);
        return Promise.resolve(session);
      },
    });

  get live(): FakeSftp {
    return this.sessions[this.sessions.length - 1];
  }

  async connect(options: Record<string, unknown> = {}): Promise<this> {
    let refused: string | undefined;
    await this.transport.connect({
      username: "alice",
      readyTimeout: 30_000,
      hostVerifier: (blob: Uint8Array, verdict: (ok: boolean) => void) => {
        refused = undefined;
        // Answered later, as the connection's own check is.
        void Promise.resolve().then(() => {
          const same = blob.every((byte, at) => byte === PINNED_KEY[at]);
          if (!same) refused = "the server presented another host key";
          verdict(same);
        });
      },
      explainHostKeyRefusal: (cause: unknown) =>
        refused === undefined
          ? undefined
          : markFailureCause(new HostKeyRefusedError(refused, { cause }), {
              kind: "sftp-host-key-changed",
              presented: "SHA256:other",
            }),
      ...options,
    });
    return this;
  }

  /** Drop the live session and let its operations hear of it. */
  async drop(): Promise<void> {
    this.live.endSession();
    await vi.advanceTimersByTimeAsync(0);
  }
}

const connected = (options?: Record<string, unknown>) =>
  new Server().connect(options);

/** The rejection of `promise`, failing the case if it resolves. */
const failure = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );

/** The outcome of `promise` once every wait between dials has run out. */
async function afterTheWaits<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {});
  await vi.advanceTimersByTimeAsync(10 * SFTP_RECONNECT_DELAY_MS);
  return promise;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const stops = {
  end: (server: Server) => void server.transport.end(),
  "an abort of the run": (server: Server) => server.run.abort(),
};

type Transport = BrowserSftpTransport;
const names = async (transport: Transport) =>
  (await transport.list(ROOT)).map(({ name }) => name);

describe("an operation a dropped session cuts off", () => {
  const cases: Array<{
    name: string;
    at: Operation;
    run: (transport: Transport) => Promise<unknown>;
    before?: Record<string, Uint8Array>;
    result?: unknown;
    after: Record<string, Uint8Array>;
  }> = [
    ...(["opendir", "readdir"] as const).map((at) => ({
      name: "list",
      at,
      run: names,
      before: { [MESSAGE]: bytes(4) },
      result: ["0001.json"],
      after: { [MESSAGE]: bytes(4) },
    })),
    ...(["open", "read"] as const).map((at) => ({
      name: "get",
      at,
      run: (transport: Transport) =>
        transport.get(MESSAGE, { maxBytes: 100 }).then((data) => data.length),
      before: { [MESSAGE]: bytes(40) },
      result: 40,
      after: { [MESSAGE]: bytes(40) },
    })),
    {
      name: "exists",
      at: "stat",
      run: (transport) => transport.exists(MESSAGE),
      before: { [MESSAGE]: bytes(1) },
      result: true,
      after: { [MESSAGE]: bytes(1) },
    },
    ...(["open", "write", "close"] as const).map((at) => ({
      name: "put of a temporary file",
      at,
      run: (transport: Transport) => transport.put(Buffer.from(LARGE), TEMP),
      after: { [TEMP]: LARGE },
    })),
    {
      name: "put of a final name",
      at: "write",
      run: (transport) => transport.put([Buffer.from(LARGE)], MESSAGE),
      after: { [MESSAGE]: LARGE },
    },
    {
      name: "delete",
      at: "remove",
      run: (transport) => transport.delete(MESSAGE),
      before: { [MESSAGE]: bytes(4) },
      after: {},
    },
    {
      name: "rename",
      at: "rename",
      run: (transport) => transport.rename(TEMP, MESSAGE),
      before: { [TEMP]: bytes(4) },
      after: { [MESSAGE]: bytes(4) },
    },
    ...(["open", "close"] as const).map((at) => ({
      name: "exclusive create",
      at,
      run: (transport: Transport) => transport.createExclusive(LOCK),
      after: { [LOCK]: bytes(0) },
    })),
  ];
  const cuts = cases.flatMap((each) =>
    (["none", "done"] as const).map((effect) => ({ ...each, effect })),
  );

  test.each(cuts)(
    "$name completes, cut at its $at with the request's effect $effect",
    async ({ at, effect, run, before = {}, result, after }) => {
      const server = await connected();
      for (const [path, data] of Object.entries(before))
        server.files.set(path, data);
      server.live.cuts = [{ operation: at, effect }];
      expect(await run(server.transport)).toEqual(result);
      expect(Object.fromEntries(server.files)).toEqual(after);
      expect(server.dials).toBe(2);
      expect(server.states).toEqual(["started", "succeeded"]);
    },
  );

  test("a whole file already at its final name is not written again", async () => {
    const server = await connected();
    server.live.cuts = [{ operation: "close", effect: "done" }];
    await server.transport.put(Buffer.from(LARGE), MESSAGE);
    expect(server.live.calls.map(({ operation }) => operation)).toEqual([
      "stat",
    ]);
  });

  test("a final name with nothing at it leaves the write undetermined", async () => {
    const server = await connected();
    server.live.cuts = [{ operation: "close", effect: "done" }];
    const writing = failure(server.transport.put(Buffer.from(LARGE), MESSAGE));
    server.redials = [
      () => {
        // The partner read the message and removed it.
        server.files.delete(MESSAGE);
        return Promise.resolve();
      },
    ];
    expect(await writing).toBeInstanceOf(TransportWriteIndeterminateError);
    expect(server.files.size).toBe(0);
  });

  test("a rename whose file the partner has since removed is undetermined", async () => {
    const server = await connected();
    server.files.set(TEMP, bytes(4));
    server.live.cuts = [{ operation: "rename", effect: "done" }];
    server.redials = [
      () => {
        server.files.delete(MESSAGE);
        return Promise.resolve();
      },
    ];
    expect(
      await failure(server.transport.rename(TEMP, MESSAGE)),
    ).toBeInstanceOf(TransportWriteIndeterminateError);
  });

  test.each([
    {
      write: "a rename",
      at: "rename",
      run: (transport: Transport) => transport.rename(TEMP, MESSAGE),
    },
    {
      write: "a write to a final name",
      at: "close",
      run: (transport: Transport) => transport.put(Buffer.from(LARGE), MESSAGE),
    },
  ] as const)(
    "$write whose check is cut off too is undetermined",
    async ({ at, run }) => {
      const server = await connected();
      server.files.set(TEMP, bytes(4));
      server.live.cuts = [{ operation: at, effect: "done" }];
      server.laterCuts = [{ operation: "stat", effect: "none" }];
      expect(await failure(run(server.transport))).toBeInstanceOf(
        TransportWriteIndeterminateError,
      );
      expect(server.live.count("stat")).toBe(1);
      expect(server.dials).toBe(2);
    },
  );

  test.each(["none", "done"] as const)(
    "a rename cut off again at its repeat, its effect %s, is one cut off twice, and names the server's limit",
    async (effect) => {
      const server = await connected();
      server.files.set(TEMP, bytes(4));
      server.live.cuts = [{ operation: "rename", effect: "none" }];
      server.laterCuts = [{ operation: "rename", effect }];
      const error = await failure(server.transport.rename(TEMP, MESSAGE));
      expect(renameCutOffTwice(error)).toBe(true);
      expect(failureCauseOf(error)).toEqual({ kind: "sftp-sessions-cut-off" });
      expect(server.live.count("stat")).toBe(0);
      expect(server.dials).toBe(2);
    },
  );

  test("a repeated rename answered with the generic failure, its session then lost at the check, is undetermined", async () => {
    const server = await connected();
    server.files.set(TEMP, bytes(4));
    server.files.set(MESSAGE, bytes(4));
    server.live.cuts = [{ operation: "rename", effect: "none" }];
    server.laterCuts = [{ operation: "stat", effect: "none" }];
    const error = await failure(server.transport.rename(TEMP, MESSAGE));
    expect(error).toBeInstanceOf(TransportWriteIndeterminateError);
    expect((error as Error).cause).toBeInstanceOf(SftpFailureError);
    expect(server.live.count("stat")).toBe(1);
    expect(server.dials).toBe(2);
  });

  describe("a delete of the message last read", () => {
    const read = Uint8Array.of(1, 0, 0, 4, ...bytes(200));
    const next = Uint8Array.of(1, 0, 0, 5, ...bytes(200));
    const cutDelete = async (effect: "none" | "done") => {
      const server = await connected();
      server.files.set(MESSAGE, read);
      await server.transport.get(MESSAGE, { maxBytes: 1_000 });
      server.live.cuts = [{ operation: "remove", effect }];
      return server;
    };

    test("removes it once, when it is still there", async () => {
      const server = await cutDelete("none");
      await server.transport.delete(MESSAGE);
      expect(server.files.size).toBe(0);
    });

    test("is done, when it is gone", async () => {
      const server = await cutDelete("done");
      await server.transport.delete(MESSAGE);
      expect(server.live.count("remove")).toBe(0);
    });

    test.each([
      { name: "whole", there: next },
      { name: "still being written", there: next.subarray(0, 3) },
      { name: "empty so far", there: bytes(0) },
    ])(
      "leaves the partner's next message under its name, $name",
      async ({ there }) => {
        const server = await cutDelete("done");
        server.redials = [
          () => {
            server.files.set(MESSAGE, there);
            return Promise.resolve();
          },
        ];
        await server.transport.delete(MESSAGE);
        expect(server.files.get(MESSAGE)).toBe(there);
      },
    );

    test("leaves the next message when the exchange repeats a delete whose repeat was cut too", async () => {
      const server = await cutDelete("done");
      server.laterCuts = [{ operation: "open", effect: "none" }];
      expect(
        failureCauseOf(await failure(server.transport.delete(MESSAGE)))?.kind,
      ).toBe("sftp-sessions-cut-off");
      server.files.set(MESSAGE, next);
      await server.transport.delete(MESSAGE);
      expect(server.files.get(MESSAGE)).toBe(next);
      await server.transport.get(MESSAGE, { maxBytes: 1_000 });
      await server.transport.delete(MESSAGE);
      expect(server.files.size).toBe(0);
    });
  });

  test("an exclusive create cut at its check of the file is repeated", async () => {
    const server = await connected();
    server.files.set(LOCK, bytes(0));
    server.live.cuts = [{ operation: "stat", effect: "none" }];
    await server.transport.createExclusive(LOCK);
    expect(server.dials).toBe(2);
  });

  test("an append and a stream are not repeated and connect nothing", async () => {
    for (const write of [
      (transport: Transport) =>
        transport.put(Buffer.from(bytes(4)), MESSAGE, { flags: "a" }),
      (transport: Transport) =>
        transport.put(Readable.from([Buffer.from(bytes(4))]), TEMP),
    ]) {
      const server = await connected();
      server.live.cuts = [{ operation: "write", effect: "none" }];
      expect(await failure(write(server.transport))).toBeInstanceOf(
        SftpSessionClosedError,
      );
      expect(server.dials).toBe(1);
    }
  });

  test("safeDelete neither rejects nor connects", async () => {
    const server = await connected();
    await server.drop();
    await server.transport.safeDelete(MESSAGE);
    expect(server.dials).toBe(1);
  });
});

describe("one reconnect", () => {
  test("serves every operation the drop cut off", async () => {
    const server = await connected();
    server.files.set(MESSAGE, bytes(4));
    for (const operation of ["opendir", "remove", "stat"] as const)
      server.live.withheld.add(operation);
    const cut = Promise.all([
      names(server.transport),
      server.transport.delete(`${ROOT}/gone.json`),
      server.transport.exists(MESSAGE),
    ]);
    await server.drop();
    expect(await cut).toEqual([["0001.json"], undefined, true]);
    expect(server.dials).toBe(2);
    expect(server.states).toEqual(["started", "succeeded"]);
  });

  test("lets an operation issued meanwhile wait and run as a first attempt", async () => {
    const server = await connected();
    server.redials = [failing(RELAY_GONE)];
    await server.drop();
    const listing = names(server.transport);
    // A repeat of this write would find no file and call it undetermined.
    const writing = server.transport.put(Buffer.from(bytes(4)), MESSAGE);
    await afterTheWaits(Promise.all([listing, writing]));
    expect(server.files.get(MESSAGE)).toEqual(bytes(4));
    expect(server.dials).toBe(3);
  });

  test("repeats each operation once: a drop during the repeat stands", async () => {
    const server = await connected();
    server.live.cuts = [{ operation: "opendir", effect: "none" }];
    server.laterCuts = [{ operation: "opendir", effect: "none" }];
    const again = await failure(server.transport.list(ROOT));
    expect(failureCauseOf(again)).toEqual({ kind: "sftp-sessions-cut-off" });
    expect((again as Error).cause).toBeInstanceOf(SftpSessionClosedError);
    expect(server.dials).toBe(2);
    expect(await names(server.transport)).toEqual([]);
    expect(server.dials).toBe(3);
  });

  test("repeats once an operation that waited for it and was then cut off", async () => {
    const cut = { operation: "opendir", effect: "none" } as const;
    const server = await connected();
    server.laterCuts = [cut];
    await server.drop();
    expect(await names(server.transport)).toEqual([]);
    expect(server.dials).toBe(3);

    const cutTwice = await connected();
    cutTwice.laterCuts = [cut];
    cutTwice.redials = [
      () => Promise.resolve(),
      () => {
        cutTwice.laterCuts = [cut];
        return Promise.resolve();
      },
    ];
    await cutTwice.drop();
    expect(
      failureCauseOf(await failure(cutTwice.transport.list(ROOT)))?.kind,
    ).toBe("sftp-sessions-cut-off");
    expect(cutTwice.dials).toBe(3);
  });

  test("dials again after a pause where a dial fails", async () => {
    const server = await connected();
    server.redials = [failing(RELAY_GONE), failing(RELAY_GONE)];
    await server.drop();
    const listing = names(server.transport);
    await vi.advanceTimersByTimeAsync(SFTP_RECONNECT_DELAY_MS - 1);
    expect(server.dials).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.dials).toBe(3);
    await vi.advanceTimersByTimeAsync(SFTP_RECONNECT_DELAY_MS);
    expect(await listing).toEqual([]);
    expect(server.states).toEqual(["started", "succeeded"]);
  });
});

test.each([
  { build: "a production build", dev: false, logged: 0 },
  { build: "a development build", dev: true, logged: 1 },
])(
  "$build logs a failed dial, which can hold the server's text, $logged times",
  async ({ dev, logged }) => {
    vi.stubEnv("DEV", dev);
    vi.stubGlobal("localStorage", { getItem: () => null });
    const warned = vi
      .spyOn(getLogger("browserSftpTransport"), "warn")
      .mockImplementation(() => {});
    const server = await connected();
    server.redials = [failing(new Error("the server's own text"))];
    await server.drop();
    expect(await afterTheWaits(names(server.transport))).toEqual([]);
    expect(warned).toHaveBeenCalledTimes(logged);
  },
);

describe("what ends the run instead", () => {
  test("a changed host key, with the run's own refusal and no further dial", async () => {
    const server = await connected();
    server.hostKey = OTHER_KEY;
    await server.drop();
    const refusal = await failure(server.transport.list(ROOT));
    expect(refusal).toBeInstanceOf(HostKeyRefusedError);
    expect(statesItsOwnNextStep(refusal as Error)).toBe(true);
    expect((refusal as Error).cause).toBeInstanceOf(
      BrowserSshHostKeyRefusedError,
    );
    server.transport.beginTeardown();
    expect(await failure(server.transport.delete(MESSAGE))).toBe(refusal);
    expect(server.dials).toBe(2);
    expect(server.states).toEqual(["started", "failed"]);
  });

  test("a changed host key on a connection that closes while it is checked", async () => {
    const server = new Server();
    let dials = 0;
    const transport = new BrowserSftpTransport({
      password: "typed at the run",
      relayUrl: "wss://relay.test/sftp",
      dial: async (options) => {
        dials += 1;
        const hostKey = {
          algorithm: "ssh-ed25519",
          blob: (dials === 1 ? PINNED_KEY : OTHER_KEY).slice(),
        };
        const verdict = options.onHostKey(hostKey);
        if (dials > 1) throw RELAY_GONE;
        await verdict;
        return {
          channel: {} as never,
          hostKey,
          close: () => Promise.resolve(),
          dispose: () => {},
        };
      },
      startSftp: () => Promise.resolve(server.sessions[0]),
    });
    server.sessions.push(new FakeSftp());
    await Server.prototype.connect.call({ transport } as Server);
    server.sessions[0].endSession();
    expect(await failure(transport.list(ROOT))).toBeInstanceOf(
      HostKeyRefusedError,
    );
    expect(dials).toBe(2);
  });

  test.each([
    new BrowserSshPasswordRefusedError("alice"),
    new BrowserSshAuthenticationRefusedError("alice", "key-file"),
    new BrowserSshSignInUnfinishedError("alice", "password"),
  ])("one failed sign-in: $name", async (refused) => {
    const server = await connected();
    server.redials = [failing(refused)];
    await server.drop();
    expect(await failure(server.transport.list(ROOT))).toBe(refused);
    expect(statesItsOwnNextStep(refused)).toBe(true);
    server.transport.beginTeardown();
    expect(
      await failure(server.transport.put(Buffer.from(bytes(1)), MESSAGE)),
    ).toBe(refused);
    expect(server.dials).toBe(2);
  });

  test("a sign-in this browser could not finish, whatever error it raised", async () => {
    const server = await connected();
    const unusable = new Error("the key cannot sign");
    server.redials = [
      ({ onSigningIn }) => {
        onSigningIn?.(true);
        return Promise.reject(unusable);
      },
    ];
    await server.drop();
    expect(await failure(server.transport.list(ROOT))).toBe(unusable);
    expect(server.dials).toBe(2);
  });

  test.each([
    new SftpProtocolError("a malformed packet"),
    new SftpPacketTooLargeError(1_000_000, 262_144),
    new SftpNameCountOverCapError(10_000, 8_192),
  ])("a session ended over what the server sent: $name", async (ending) => {
    const server = await connected();
    server.live.withheld.add("stat");
    const checking = failure(server.transport.exists(MESSAGE));
    server.live.endSession(ending);
    expect(await checking).toBe(ending);
    // The client answers every later request with the closed session.
    server.live.stat = () =>
      Promise.reject(new SftpSessionClosedError({ cause: ending }));
    expect(await failure(server.transport.exists(MESSAGE))).toBeInstanceOf(
      SftpSessionClosedError,
    );
    expect(server.dials).toBe(1);
  });

  test("a stall and an oversized file, though the session then drops", async () => {
    const server = await connected();
    server.live.withheld.add("stat");
    const stalled = failure(server.transport.exists(MESSAGE));
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS);
    expect(await stalled).toBeInstanceOf(TransportOperationStalledError);
    server.files.set(MESSAGE, bytes(11));
    const oversized = failure(server.transport.get(MESSAGE, { maxBytes: 10 }));
    await vi.advanceTimersByTimeAsync(0);
    await server.drop();
    expect(await oversized).toBeInstanceOf(FrameSizeExceededError);
    expect(server.dials).toBe(1);
  });
});

describe("the limits", () => {
  test.each([1, DEFAULT_MAX_RECONNECT_ATTEMPTS])(
    "at the last of the %i sessions it may lose, a run goes over to a session for each poll",
    async (allowed) => {
      const server = await connected({ maxReconnectAttempts: allowed });
      for (let lost = 1; lost <= allowed; lost++) {
        // The mode is off until then.
        await server.transport.releaseForIdle();
        expect(server.live.count("end")).toBe(0);
        expect(server.transport.switchedToSessionPerPoll()).toBe(false);
        // Two operations of the one loss count it once.
        const cut = Promise.all([
          names(server.transport),
          server.transport.exists(MESSAGE),
        ]);
        await server.drop();
        expect(await cut).toEqual([[], false]);
        expect(server.dials).toBe(1 + lost);
      }
      expect(server.transport.switchedToSessionPerPoll()).toBe(true);
      expect(server.states.slice(-2)).toEqual(["started", "switched"]);

      for (let more = 1; more <= 4; more++) {
        await server.transport.releaseForIdle();
        expect(server.live.count("end")).toBe(1);
        expect(await server.transport.ensureConnected()).toBe(true);
        await server.drop();
        expect(await afterTheWaits(names(server.transport))).toEqual([]);
      }
      // One for each poll and one for each loss.
      expect(server.dials).toBe(1 + allowed + 2 * 4);
      expect(server.states.filter((state) => state === "switched")).toEqual([
        "switched",
      ]);
    },
  );

  test("a switch whose reconnect lands once the run is closing is not shown", async () => {
    const server = await connected({ maxReconnectAttempts: 1 });
    let signIn = () => {};
    server.redials = [
      () =>
        new Promise((resolve) => {
          signIn = resolve;
        }),
    ];
    await server.drop();
    const listing = names(server.transport);
    await vi.advanceTimersByTimeAsync(10);
    server.transport.beginTeardown();
    signIn();
    expect(await listing).toEqual([]);
    expect(server.transport.switchedToSessionPerPoll()).toBe(true);
    expect(server.states).toEqual(["started", "succeeded"]);
  });

  test("a switch whose reconnect failed is not shown by a reconnect of the run's close", async () => {
    const server = await connected({ maxReconnectAttempts: 1 });
    server.redials = [failing(RELAY_GONE), failing(RELAY_GONE)];
    await server.drop();
    await failure(afterTheWaits(server.transport.list(ROOT)));
    server.transport.beginTeardown();
    expect(await afterTheWaits(names(server.transport))).toEqual([]);
    expect(server.states).toEqual(["started", "failed"]);
  });

  test("the setting itself is no switch, whatever is lost", async () => {
    const server = await polling({ maxReconnectAttempts: 1 });
    for (let lost = 1; lost <= 3; lost++) {
      await server.drop();
      await afterTheWaits(names(server.transport));
    }
    expect(server.transport.switchedToSessionPerPoll()).toBe(false);
    expect(server.states).not.toContain("switched");
  });

  test.each([
    [
      "a changed host key",
      0,
      (server: Server): void => {
        server.hostKey = OTHER_KEY;
      },
    ],
    [
      "a refused sign-in",
      1,
      (server: Server): void => {
        server.redials = [failing(new BrowserSshPasswordRefusedError("alice"))];
      },
    ],
  ] as const)(
    "%s at a poll after the switch ends the run with no further dial",
    async (_, signInsAfter, refuse) => {
      const server = await connected({ maxReconnectAttempts: 1 });
      await server.drop();
      await names(server.transport);
      await server.transport.releaseForIdle();
      const signIns = server.signIns;
      refuse(server);
      const refusal = await failure(server.transport.ensureConnected());
      expect(server.signIns - signIns).toBe(signInsAfter);
      const { dials } = server;
      for (let poll = 1; poll <= 3; poll++) {
        expect(
          await failure(afterTheWaits(server.transport.ensureConnected())),
        ).toBe(refusal);
        expect(await failure(afterTheWaits(server.transport.list(ROOT)))).toBe(
          refusal,
        );
      }
      expect(server.dials).toBe(dials);
    },
  );

  test("a reconnect dials once and as many times more, and is made once for a lost session", async () => {
    const server = await connected();
    server.redials = Array.from({ length: 10 }, () => failing(RELAY_GONE));
    await server.drop();
    const lost = await failure(afterTheWaits(server.transport.list(ROOT)));
    expect(lost).toBeInstanceOf(SftpSessionClosedError);
    expect(sftpRelayFailureOf(lost)).toBeUndefined();
    expect(server.dials).toBe(2 + DEFAULT_MAX_RECONNECT_ATTEMPTS);
    await failure(afterTheWaits(server.transport.list(ROOT)));
    expect(server.dials).toBe(2 + DEFAULT_MAX_RECONNECT_ATTEMPTS);
    expect(server.states).toEqual(["started", "failed"]);
  });

  test("the connection's own maxReconnectAttempts sets both", async () => {
    const server = await connected({ maxReconnectAttempts: 0 });
    await server.drop();
    expect(await failure(server.transport.list(ROOT))).toBeInstanceOf(
      SftpSessionClosedError,
    );
    expect(server.dials).toBe(1);
  });

  test("an SFTP start that runs out of time is not tried again", async () => {
    const server = await connected();
    await server.drop();
    server.sftpStarts = false;
    const listing = failure(server.transport.list(ROOT));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await listing).toBeInstanceOf(SftpSessionClosedError);
    expect(server.dials).toBe(2);
  });

  test.each([
    new SftpProtocolError("a malformed packet"),
    new SftpPacketTooLargeError(1_000_000, 262_144),
  ])("an SFTP start that fails on $name is not tried again", async (error) => {
    const server = await connected();
    await server.drop();
    server.sftpStartError = error;
    expect(
      await failure(afterTheWaits(server.transport.list(ROOT))),
    ).toBeInstanceOf(SftpSessionClosedError);
    expect(server.dials).toBe(2);
  });

  test.each([
    [
      "ends a session in use",
      1,
      (server: Server, error: Error) => server.live.endSession(error),
    ],
    [
      "meets a reconnect's sign-in",
      2,
      async (server: Server, error: Error) => {
        server.redials = [failing(error)];
        await server.drop();
      },
    ],
    [
      "meets a reconnect's SFTP start",
      2,
      async (server: Server, error: Error) => {
        server.sftpStartError = error;
        await server.drop();
      },
    ],
  ] as const)(
    "a server over the unread limit that %s ends the run with no further dial",
    async (_, dials, meet) => {
      const error = new BrowserSshUnreadLimitError(1);
      for (const server of [await connected(), await polling()]) {
        await meet(server, error);
        for (let poll = 1; poll <= 3; poll++)
          expect(
            await failure(afterTheWaits(server.transport.list(ROOT))),
          ).toBe(error);
        expect(server.transport.endedForGood()).toBe(true);
        expect(server.dials).toBe(dials);
      }
    },
  );

  test("the reconnects of the run's close are exempt and unannounced", async () => {
    const server = await connected({ maxReconnectAttempts: 0 });
    server.files.set(MESSAGE, bytes(4));
    await server.drop();
    await failure(server.transport.list(ROOT));
    server.transport.beginTeardown();
    await server.transport.delete(MESSAGE);
    expect(server.files.size).toBe(0);
    expect(server.dials).toBe(2);
    expect(server.states).toEqual([]);
  });
});

describe("stopping a reconnect", () => {
  test.each(Object.entries(stops))(
    "%s stops a dial at once, and nothing dials after it",
    async (_name, stop) => {
      const server = await connected();
      server.redials = [hanging];
      await server.drop();
      const listing = failure(server.transport.list(ROOT));
      await vi.advanceTimersByTimeAsync(10);
      expect(server.dials).toBe(2);
      stop(server);
      await vi.advanceTimersByTimeAsync(0);
      expect(await listing).toBeInstanceOf(SftpSessionClosedError);
      server.transport.beginTeardown();
      await failure(server.transport.delete(MESSAGE));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(server.dials).toBe(2);
    },
  );

  test.each(Object.entries(stops))(
    "%s stops the pause between dials at once",
    async (_name, stop) => {
      const server = await connected();
      server.redials = [failing(RELAY_GONE)];
      await server.drop();
      const listing = failure(server.transport.list(ROOT));
      await vi.advanceTimersByTimeAsync(10);
      stop(server);
      await vi.advanceTimersByTimeAsync(0);
      expect(await listing).toBeInstanceOf(SftpSessionClosedError);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(server.dials).toBe(2);
    },
  );

  test("an abort before the drop lets no reconnect start, and leaves the live session open", async () => {
    const server = await connected();
    server.run.abort();
    expect(await names(server.transport)).toEqual([]);
    expect(server.transport.endedForGood()).toBe(false);
    await server.drop();
    expect(await failure(server.transport.list(ROOT))).toBeInstanceOf(
      SftpSessionClosedError,
    );
    expect(server.dials).toBe(1);
    expect(server.transport.endedForGood()).toBe(true);
  });
});

/** A connected server whose transport lets its session go between polls. */
const polling = (options?: Record<string, unknown>) =>
  new Server({ connectionPerPoll: true }).connect(options);

describe("a session let go between polls", () => {
  test("closes at the end of a poll, and the next poll dials", async () => {
    const server = await polling({ maxReconnectAttempts: 0 });
    for (let poll = 1; poll <= 5; poll++) {
      expect(await server.transport.ensureConnected()).toBe(true);
      expect(await names(server.transport)).toEqual([]);
      expect(server.dials).toBe(poll);
      await server.transport.releaseForIdle();
      expect(server.live.count("end")).toBe(1);
      expect(server.disposed).toBe(poll);
    }
    // More dials than the run may lose sessions, and no line about a loss.
    expect(server.states).toEqual([]);
  });

  test("is held without the setting", async () => {
    const server = await connected();
    await server.transport.releaseForIdle();
    expect(await server.transport.ensureConnected()).toBe(true);
    expect(server.live.count("end")).toBe(0);
    expect(await names(server.transport)).toEqual([]);
    expect(server.dials).toBe(1);
  });

  test("is followed by one the server may drop any number of times, each shown and none counted against the limit", async () => {
    const server = await polling({ maxReconnectAttempts: 0 });
    for (let drops = 1; drops <= 5; drops++) {
      await server.transport.releaseForIdle();
      await server.transport.ensureConnected();
      await server.drop();
      expect(await afterTheWaits(names(server.transport))).toEqual([]);
      expect(server.dials).toBe(1 + 2 * drops);
      expect(server.states).toHaveLength(2 * drops);
    }
    expect(new Set(server.states)).toEqual(new Set(["started", "succeeded"]));
  });

  test("is followed by a pause where the server drops each session at once", async () => {
    const server = await polling();
    for (let dials = 1; dials <= 6; dials++) {
      await server.drop();
      const listing = names(server.transport);
      await vi.advanceTimersByTimeAsync(SFTP_RECONNECT_DELAY_MS - 1);
      expect(server.dials).toBe(dials);
      await vi.advanceTimersByTimeAsync(1);
      expect(server.dials).toBe(dials + 1);
      expect(await listing).toEqual([]);
    }
  });

  test("is followed by no pause where the server drops a session that has lasted", async () => {
    const server = await polling();
    await vi.advanceTimersByTimeAsync(SFTP_RECONNECT_DELAY_MS);
    await server.drop();
    const listing = names(server.transport);
    await vi.advanceTimersByTimeAsync(0);
    expect(server.dials).toBe(2);
    expect(await listing).toEqual([]);
  });

  test.each(Object.entries(stops))(
    "%s stops the pause after a drop, and nothing dials after it",
    async (_name, stop) => {
      const server = await polling();
      await server.drop();
      const listing = failure(server.transport.list(ROOT));
      await vi.advanceTimersByTimeAsync(10);
      stop(server);
      await vi.advanceTimersByTimeAsync(0);
      expect(await listing).toBeInstanceOf(SftpSessionClosedError);
      server.transport.beginTeardown();
      await failure(afterTheWaits(server.transport.list(ROOT)));
      expect(server.dials).toBe(1);
      expect(server.states).toEqual(["started", "failed"]);
    },
  );

  test("sends no heartbeat while it is gone, and its successor does", async () => {
    const server = await polling();
    await server.transport.releaseForIdle();
    await vi.advanceTimersByTimeAsync(3 * SFTP_HEARTBEAT_INTERVAL_MS);
    expect(server.live.count("realpath")).toBe(0);
    expect(server.dials).toBe(1);
    await server.transport.ensureConnected();
    await vi.advanceTimersByTimeAsync(SFTP_HEARTBEAT_INTERVAL_MS);
    expect(server.live.count("realpath")).toBe(1);
  });

  test("goes with a heartbeat still unanswered, which fails nothing", async () => {
    const server = await polling();
    server.live.withheld.add("realpath");
    await vi.advanceTimersByTimeAsync(SFTP_HEARTBEAT_INTERVAL_MS);
    expect(server.live.count("realpath")).toBe(1);
    await server.transport.releaseForIdle();
    expect(server.live.count("end")).toBe(1);
    expect(await server.transport.ensureConnected()).toBe(true);
    expect(server.states).toEqual([]);
  });

  test.each([
    {
      name: "a read",
      operation: "stat",
      run: (transport: Transport) => transport.exists(MESSAGE),
    },
    {
      name: "a removal that never rejects",
      operation: "remove",
      run: (transport: Transport) => transport.safeDelete(MESSAGE),
    },
    {
      name: "a write that is never repeated",
      operation: "write",
      run: (transport: Transport) =>
        transport.put(Buffer.from(bytes(4)), MESSAGE, { flags: "a" }),
    },
  ] as const)(
    "stays while $name is unsettled, and goes at the next poll's end",
    async ({ operation, run }) => {
      const server = await polling();
      server.live.withheld.add(operation);
      const running = run(server.transport).catch(() => {});
      await vi.advanceTimersByTimeAsync(0);
      await server.transport.releaseForIdle();
      expect(server.live.count("end")).toBe(0);
      await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS);
      await running;
      await server.transport.releaseForIdle();
      expect(server.live.count("end")).toBe(1);
    },
  );

  test("stays while an operation waits for its reconnect", async () => {
    const server = await polling();
    server.live.cuts = [{ operation: "opendir", effect: "none" }];
    server.redials = [failing(RELAY_GONE)];
    const listing = names(server.transport);
    await vi.advanceTimersByTimeAsync(10);
    await server.transport.releaseForIdle();
    expect(await afterTheWaits(listing)).toEqual([]);
    expect(server.live.count("end")).toBe(0);
    expect(server.states).toEqual(["started", "succeeded"]);
  });

  test("that the server had already dropped is left to the next operation, and shown as a drop", async () => {
    const server = await polling();
    await server.drop();
    await server.transport.releaseForIdle();
    expect(await server.transport.ensureConnected()).toBe(true);
    expect(server.dials).toBe(1);
    expect(await afterTheWaits(names(server.transport))).toEqual([]);
    expect(server.dials).toBe(2);
    expect(server.states).toEqual(["started", "succeeded"]);
  });

  test("ended over what the server sent is not dialed for", async () => {
    const server = await polling();
    server.live.endSession(new SftpProtocolError("a malformed packet"));
    await vi.advanceTimersByTimeAsync(0);
    await server.transport.releaseForIdle();
    await server.transport.ensureConnected();
    await failure(server.transport.list(ROOT));
    expect(server.dials).toBe(1);
    expect(server.transport.endedForGood()).toBe(true);
  });

  test("is dialed for by an operation that comes before the next poll, as a first attempt", async () => {
    const server = await polling();
    await server.transport.releaseForIdle();
    // A repeat of this write would find no file and call it undetermined.
    await Promise.all([
      server.transport.put(Buffer.from(bytes(4)), MESSAGE),
      server.transport.ensureConnected(),
      server.transport.exists(LOCK),
    ]);
    expect(server.files.get(MESSAGE)).toEqual(bytes(4));
    expect(server.dials).toBe(2);
    expect(server.states).toEqual([]);
  });

  test("is dialed for by the writes of the run's close, and stays from then on", async () => {
    const server = await polling({ maxReconnectAttempts: 0 });
    await server.transport.releaseForIdle();
    server.transport.beginTeardown();
    await server.transport.put(Buffer.from(bytes(4)), TEMP);
    await server.transport.releaseForIdle();
    await server.transport.rename(TEMP, MESSAGE);
    expect([...server.files.keys()]).toEqual([MESSAGE]);
    expect(server.dials).toBe(2);
    expect(server.states).toEqual([]);
  });

  describe("and the dial for the next poll", () => {
    test("asks the run's own check of the key, and a changed key ends the run before any sign-in", async () => {
      const server = await polling();
      await server.transport.releaseForIdle();
      server.hostKey = OTHER_KEY;
      const refusal = await failure(server.transport.ensureConnected());
      expect(refusal).toBeInstanceOf(HostKeyRefusedError);
      expect(server.signIns).toBe(1);
      server.transport.beginTeardown();
      expect(await failure(server.transport.delete(MESSAGE))).toBe(refusal);
      expect(await failure(server.transport.ensureConnected())).toBe(refusal);
      expect(server.dials).toBe(2);
      expect(server.states).toEqual([]);
    });

    test("ends the run at one failed sign-in", async () => {
      const server = await polling();
      const refused = new BrowserSshPasswordRefusedError("alice");
      server.redials = [failing(refused)];
      await server.transport.releaseForIdle();
      expect(server.transport.endedForGood()).toBe(false);
      expect(await failure(server.transport.ensureConnected())).toBe(refused);
      expect(server.transport.endedForGood()).toBe(true);
      expect(await failure(server.transport.ensureConnected())).toBe(refused);
      expect(server.dials).toBe(2);
    });

    test("ends the run where the server took the sign-in and SFTP did not start", async () => {
      const server = await polling();
      const cause = new SftpProtocolError("a malformed packet");
      await server.transport.releaseForIdle();
      server.sftpStartError = cause;
      const ending = await failure(server.transport.ensureConnected());
      expect(ending).toBeInstanceOf(SftpSessionClosedError);
      expect((ending as Error).cause).toBe(cause);
      server.transport.beginTeardown();
      expect(await failure(server.transport.list(ROOT))).toBe(ending);
      expect(server.dials).toBe(2);
    });

    test("that reaches no server skips the poll, and the next poll dials again", async () => {
      const server = await polling({ maxReconnectAttempts: 1 });
      const named = markFailureCause(new Error("timed out"), {
        kind: "sftp-connect-timed-out",
        phase: "handshake",
        timedOutMs: 30_000,
      });
      await server.transport.releaseForIdle();
      server.redials = [failing(named), failing(RELAY_GONE)];
      expect(await afterTheWaits(server.transport.ensureConnected())).toBe(
        false,
      );
      expect(server.dials).toBe(3);
      expect(server.transport.lastReconnectFailure()).toBe(named);
      await server.transport.releaseForIdle();
      expect(await server.transport.ensureConnected()).toBe(true);
      expect(server.transport.lastReconnectFailure()).toBeUndefined();
      expect(server.states).toEqual([]);
    });

    test("stops at end(), and nothing dials after it", async () => {
      const server = await polling();
      await server.transport.releaseForIdle();
      server.redials = [hanging];
      const dialing = server.transport.ensureConnected();
      await vi.advanceTimersByTimeAsync(10);
      void server.transport.end();
      expect(await dialing).toBe(false);
      await failure(server.transport.ensureConnected());
      await failure(server.transport.list(ROOT));
      expect(server.dials).toBe(2);
    });

    test("outlives an abort of the run, for the close's writes, and is the last", async () => {
      const server = await polling();
      await server.transport.releaseForIdle();
      let signIn = () => {};
      server.redials = [() => new Promise((resolve) => (signIn = resolve))];
      const dialing = server.transport.ensureConnected();
      await vi.advanceTimersByTimeAsync(10);
      server.run.abort();
      server.transport.beginTeardown();
      const marker = server.transport.put(Buffer.from(bytes(4)), MESSAGE);
      signIn();
      expect(await dialing).toBe(true);
      await marker;
      expect(server.files.has(MESSAGE)).toBe(true);
      await server.drop();
      await failure(server.transport.list(ROOT));
      expect(server.dials).toBe(2);
    });

    test("is the last where an abort meets it under way and it then fails", async () => {
      const server = await polling();
      await server.transport.releaseForIdle();
      let fail = () => {};
      server.redials = [
        () => new Promise((_, reject) => (fail = () => reject(RELAY_GONE))),
      ];
      const dialing = server.transport.ensureConnected();
      await vi.advanceTimersByTimeAsync(10);
      server.run.abort();
      server.transport.beginTeardown();
      const marker = failure(server.transport.list(ROOT));
      fail();
      expect(await afterTheWaits(dialing)).toBe(false);
      expect(await marker).toBeInstanceOf(SftpSessionClosedError);
      await failure(afterTheWaits(server.transport.list(ROOT)));
      expect(server.dials).toBe(2);
    });

    // The close's first write can come at any step of the reconnect the abort
    // is ending.
    test.each([0, 1, 2, 3, 8])(
      "is made once for the run's close, begun %i steps after an abort in the pause between two dials",
      async (steps) => {
        const server = await polling();
        await server.transport.releaseForIdle();
        server.redials = [failing(RELAY_GONE)];
        const polled = server.transport.ensureConnected();
        await vi.advanceTimersByTimeAsync(10);
        expect(server.dials).toBe(2);
        server.run.abort();
        for (let step = 0; step < steps; step++) await Promise.resolve();
        server.transport.beginTeardown();
        await server.transport.put(Buffer.from(bytes(4)), MESSAGE);
        await polled;
        expect(server.files.has(MESSAGE)).toBe(true);
        expect(server.dials).toBe(3);
        await server.drop();
        await failure(afterTheWaits(server.transport.list(ROOT)));
        expect(server.dials).toBe(3);
        expect(server.states).toEqual([]);
      },
    );

    test("is not made after end() in the pause between two dials", async () => {
      const server = await polling();
      await server.transport.releaseForIdle();
      server.redials = [failing(RELAY_GONE)];
      const polled = server.transport.ensureConnected();
      await vi.advanceTimersByTimeAsync(10);
      server.transport.beginTeardown();
      void server.transport.end();
      expect(await afterTheWaits(polled)).toBe(false);
      await failure(server.transport.list(ROOT));
      expect(server.dials).toBe(2);
    });

    test("is made once after an abort, for the run's close alone", async () => {
      const server = await polling();
      await server.transport.releaseForIdle();
      server.run.abort();
      expect(await server.transport.ensureConnected()).toBe(false);
      expect(server.dials).toBe(1);
      server.transport.beginTeardown();
      server.redials = [failing(RELAY_GONE)];
      await failure(afterTheWaits(server.transport.list(ROOT)));
      await failure(afterTheWaits(server.transport.list(ROOT)));
      expect(server.dials).toBe(2);
    });
  });

  describe("and a temporary file this side could not remove meanwhile", () => {
    test("is removed at the next poll, and another file is left", async () => {
      const server = await polling();
      for (const path of [TEMP, MESSAGE, LOCK])
        server.files.set(path, bytes(1));
      await server.transport.releaseForIdle();
      for (const path of [TEMP, MESSAGE, LOCK])
        await server.transport.safeDelete(path);
      expect(server.files.size).toBe(3);
      expect(server.dials).toBe(1);
      await server.transport.ensureConnected();
      expect([...server.files.keys()]).toEqual([MESSAGE, LOCK]);
      expect(server.live.count("remove")).toBe(1);
      await server.transport.releaseForIdle();
      await server.transport.ensureConnected();
      expect(server.live.count("remove")).toBe(0);
    });

    test("is removed too where a drop cut its removal off", async () => {
      const server = await polling();
      server.files.set(TEMP, bytes(1));
      server.live.cuts = [{ operation: "remove", effect: "none" }];
      await server.transport.safeDelete(TEMP);
      await afterTheWaits(names(server.transport));
      await server.transport.ensureConnected();
      expect(server.files.size).toBe(0);
    });

    test("is asked for once where it was already gone", async () => {
      const server = await polling();
      await server.transport.safeDelete(TEMP);
      await server.transport.ensureConnected();
      expect(server.live.count("remove")).toBe(1);
      // Its removal, cut off after the server had made it.
      server.files.set(TEMP, bytes(1));
      server.live.cuts = [{ operation: "remove", effect: "done" }];
      await server.transport.safeDelete(TEMP);
      await afterTheWaits(names(server.transport));
      await server.transport.ensureConnected();
      await server.transport.ensureConnected();
      expect(server.live.count("remove")).toBe(1);
    });

    test("is left without the setting", async () => {
      const server = await connected();
      server.files.set(TEMP, bytes(1));
      server.live.cuts = [{ operation: "remove", effect: "none" }];
      await server.transport.safeDelete(TEMP);
      await names(server.transport);
      await server.transport.ensureConnected();
      expect(server.files.size).toBe(1);
    });
  });
});

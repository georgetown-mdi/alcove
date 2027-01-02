import * as v8 from "node:v8";
import * as vm from "node:vm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  DirectoryListingBoundsError,
  FrameSizeExceededError,
  InternalConsistencyError,
  TransportOperationStalledError,
  UsageError,
} from "@alcove/errors/errors";
import {
  MAX_DIRECTORY_ENTRIES,
  MAX_LISTING_READDIR_BATCHES,
  SFTP_HEARTBEAT_INTERVAL_MS,
  SFTP_PUT_PROGRESS_CHUNK_BYTES,
  SFTP_STALL_DEADLINE_MS,
} from "@alcove/file-sync/transportOperationBounds";
import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { DEFAULT_SERVER_CONNECT_TIMEOUT_MS } from "@alcove/connection-settings/connection";
import { MAX_FILE_NAME_BYTES } from "@alcove/file-sync/fileSyncRendezvous";

import {
  BrowserSftpConnectTimeoutError,
  BrowserSftpTransport,
  InFlight,
  OperationClock,
  SFTP_TRANSFER_WINDOW,
} from "@psi/transport/browserSsh/browserSftpTransport";
import {
  SftpFailureError,
  SftpNameCountOverCapError,
  SftpPermissionDeniedError,
  SftpSessionClosedError,
} from "@psi/transport/browserSsh/sftp/sftpErrors";
import { BrowserSftpPasswordMissingError } from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { SFTP_MAX_READ_BYTES } from "@psi/transport/browserSsh/sftp/sftpClient";
import { SIGN_IN_KEY_STEP } from "@psi/transport/browserSsh/browserSshErrors";
import { SshRelayStream } from "@psi/transport/browserSsh/sshRelayStream";
import { sftpRelayFailureOf } from "@psi/transport/browserSsh/browserSftpRelayFailure";

import { FakeSftp, entry } from "./fakeSftp";
import { FakeRelaySocket } from "./fakeRelaySocket";

import type {
  BrowserSshConnectOptions,
  BrowserSshCredential,
  BrowserSshSftpSession,
} from "@psi/transport/browserSsh/browserSshClient";
import type { NonExtractableEcdsaP256KeyPair } from "@psi/transport/browserSsh/nonExtractableEcdsaKey";
import type { SftpOperations } from "@psi/transport/browserSsh/browserSftpTransport";

const never = <T>(): Promise<T> => new Promise<T>(() => {});

function bytes(length: number, fill = 7): Uint8Array {
  return new Uint8Array(length).fill(fill);
}

const KEY = {} as NonExtractableEcdsaP256KeyPair;
const HOST_KEY = { algorithm: "ssh-ed25519", blob: Uint8Array.of(1, 2, 3) };
const ROOT = "/exchange";

interface Harness {
  transport: BrowserSftpTransport;
  sftp: FakeSftp;
  dials: Array<BrowserSshConnectOptions>;
  disposed: () => number;
}

function harness(
  overrides: {
    dial?: (
      options: BrowserSshConnectOptions,
    ) => Promise<BrowserSshSftpSession>;
    startSftp?: () => Promise<SftpOperations>;
    transferWindow?: number;
    credential?: BrowserSshCredential;
  } = {},
): Harness {
  const sftp = new FakeSftp();
  const dials: Array<BrowserSshConnectOptions> = [];
  let disposals = 0;
  const transport = new BrowserSftpTransport({
    ...(overrides.credential ?? { key: KEY }),
    relayUrl: "wss://relay.test/sftp",
    dial:
      overrides.dial ??
      (async (options) => {
        dials.push(options);
        if (!(await options.onHostKey(HOST_KEY)))
          throw new Error("host key refused");
        return {
          channel: {} as BrowserSshSftpSession["channel"],
          hostKey: HOST_KEY,
          close: () => Promise.resolve(),
          dispose: () => {
            disposals += 1;
          },
        };
      }),
    startSftp: overrides.startSftp ?? (() => Promise.resolve(sftp)),
    ...(overrides.transferWindow === undefined
      ? {}
      : { transferWindow: overrides.transferWindow }),
  });
  return { transport, sftp, dials, disposed: () => disposals };
}

const acceptingVerifier = (
  _blob: Uint8Array,
  verdict: (permitted: boolean) => void,
) => verdict(true);

const CONNECT_OPTIONS = {
  host: "sftp.example.org",
  username: "alice",
  readyTimeout: 30_000,
  hostVerifier: acceptingVerifier,
};

async function connected(transferWindow?: number): Promise<Harness> {
  const opened = harness({ transferWindow });
  await opened.transport.connect(CONNECT_OPTIONS);
  return opened;
}

/** The rejection of `promise`, failing the case if it resolves. */
async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );
}

/** Whether `promise` is still pending after the microtasks run. */
async function pending(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  await vi.advanceTimersByTimeAsync(0);
  return !settled;
}

/** Each READ's offset and length, in the order the transport sent them. */
function readsAsked(sftp: FakeSftp): Array<[number, number]> {
  return sftp.calls
    .filter((call) => call.operation === "read")
    .map((call) => [call.args[1] as number, call.args[2] as number]);
}

/**
 * Holds every READ until the case answers it from the file, the first or the
 * last one sent of those still waiting.
 */
function withheldReplies(sftp: FakeSftp): {
  waiting: () => number;
  answerFirst: () => void;
  answerLast: () => void;
} {
  const held: Array<() => void> = [];
  sftp.readReply = (offset, length) =>
    new Promise((resolve) =>
      held.push(() => {
        const file = [...sftp.files.values()][0];
        resolve(
          offset >= file.length ? null : file.slice(offset, offset + length),
        );
      }),
    );
  return {
    waiting: () => held.length,
    answerFirst: () => held.shift()!(),
    answerLast: () => held.pop()!(),
  };
}

const realSetImmediate = globalThis.setImmediate;

/** One turn of the real event loop, with every microtask before it. */
const realTurn = () =>
  new Promise<void>((resolve) => void realSetImmediate(resolve));

/** The heap in use after repeated full collections. */
function heapUsed(): number {
  v8.setFlagsFromString("--expose-gc");
  const collect = vm.runInNewContext("gc") as () => void;
  for (let pass = 0; pass < 5; pass++) collect();
  return process.memoryUsage().heapUsed;
}

/** The rejections nothing handles from here to the returned call. */
function watchUnhandledRejections(): () => Promise<Array<unknown>> {
  const seen: Array<unknown> = [];
  const onRejection = (reason: unknown) => seen.push(reason);
  process.on("unhandledRejection", onRejection);
  return async () => {
    await realTurn();
    await realTurn();
    process.off("unhandledRejection", onRejection);
    return seen;
  };
}

/** A promise a case settles by hand. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onValue, onError) => {
    resolve = onValue;
    reject = onError;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the clock of an operation", () => {
  const DEADLINE_MS = 1_000;
  const expired = new Error("deadline passed");
  const startClock = () => new OperationClock(DEADLINE_MS, () => expired);

  test("a deadline that passes while nothing waits fails the next wait, and each later one", async () => {
    const unhandled = watchUnhandledRejections();
    const clock = startClock();
    expect(await clock.race(Promise.resolve("before"))).toBe("before");
    await vi.advanceTimersByTimeAsync(DEADLINE_MS);
    expect(await failure(clock.race(never()))).toBe(expired);
    clock.arm();
    expect(await failure(clock.race(never()))).toBe(expired);
    clock.stop();
    expect(await unhandled()).toEqual([]);
  });

  test("a deadline that passes during a wait fails it, whatever the work then does", async () => {
    const unhandled = watchUnhandledRejections();
    for (const end of ["resolve", "reject"] as const) {
      const clock = startClock();
      const work = deferred<Error>();
      const waiting = failure(clock.race(work.promise));
      await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1);
      expect(await pending(waiting)).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(await waiting).toBe(expired);
      work[end](new Error("too late"));
    }
    expect(await unhandled()).toEqual([]);
  });

  test("of work and a deadline in one turn, the one that came first decides", async () => {
    const unhandled = watchUnhandledRejections();
    const answeredFirst = startClock();
    const answer = deferred<string>();
    const answered = answeredFirst.race(answer.promise);
    answer.resolve("answer");
    vi.advanceTimersByTime(DEADLINE_MS);
    expect(await answered).toBe("answer");
    expect(await answeredFirst.race(Promise.resolve("settled"))).toBe(
      "settled",
    );

    const expiredFirst = startClock();
    const late = deferred<string>();
    const refused = failure(expiredFirst.race(late.promise));
    vi.advanceTimersByTime(DEADLINE_MS);
    late.resolve("late");
    expect(await refused).toBe(expired);
    expect(await unhandled()).toEqual([]);
  });

  test("work that fails rejects its wait, and the clock goes on", async () => {
    const clock = startClock();
    const refused = new Error("refused");
    expect(await failure(clock.race(Promise.reject(refused)))).toBe(refused);
    await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1);
    clock.arm();
    await vi.advanceTimersByTimeAsync(DEADLINE_MS - 1);
    expect(await clock.race(Promise.resolve("on time"))).toBe("on time");
    await vi.advanceTimersByTimeAsync(1);
    expect(await failure(clock.race(never()))).toBe(expired);
  });
});

describe("the requests in flight", () => {
  const startClock = () =>
    new OperationClock(1_000, () => new Error("deadline passed"));

  test("are taken in the order they settle, and count until taken", async () => {
    const clock = startClock();
    const inFlight = new InFlight<string>();
    const [first, second, third] = [1, 2, 3].map(() => deferred<string>());
    for (const { promise } of [first, second, third]) inFlight.add(promise);
    third.resolve("third");
    first.resolve("first");
    expect(await inFlight.next(clock)).toBe("third");
    expect(inFlight.size).toBe(2);
    expect(await inFlight.next(clock)).toBe("first");
    const waiting = inFlight.next(clock);
    expect(await pending(waiting)).toBe(true);
    expect(inFlight.size).toBe(1);
    second.resolve("second");
    expect(await waiting).toBe("second");
    expect(inFlight.size).toBe(0);
  });

  test("one rejected while another is handled fails the next wait, with the rest unanswered", async () => {
    const unhandled = watchUnhandledRejections();
    const clock = startClock();
    const inFlight = new InFlight<string>();
    const [answered, refused, alsoRefused] = [1, 2, 3].map(() =>
      deferred<string>(),
    );
    for (const { promise } of [answered, refused, alsoRefused])
      inFlight.add(promise);
    inFlight.add(never());
    const handling = inFlight.next(clock);
    answered.resolve("answer");
    expect(await handling).toBe("answer");
    const error = new Error("refused");
    refused.reject(error);
    alsoRefused.reject(new Error("refused too"));
    await realTurn();
    expect(await failure(inFlight.next(clock))).toBe(error);
    expect(await unhandled()).toEqual([]);
  });
});

describe("connect", () => {
  test("dials the relay as the configured user and checks the host key with the verifier", async () => {
    const { transport, dials } = harness();
    const seen: Array<Uint8Array> = [];
    await transport.connect({
      ...CONNECT_OPTIONS,
      hostVerifier: (blob: Uint8Array, verdict: (ok: boolean) => void) => {
        seen.push(blob);
        verdict(true);
      },
    });
    expect(dials).toHaveLength(1);
    expect(dials[0]).toMatchObject({
      relayUrl: "wss://relay.test/sftp",
      username: "alice",
      key: KEY,
    });
    expect(seen).toEqual([HOST_KEY.blob]);
  });

  test("dials with the password a password transport holds, and no key", async () => {
    const { transport, dials } = harness({
      credential: { password: "typed at the run" },
    });
    await transport.connect(CONNECT_OPTIONS);
    expect(dials[0]?.password).toBe("typed at the run");
    expect(dials[0]?.key).toBeUndefined();
  });

  test("refuses an empty password before dialing", async () => {
    const { transport, dials } = harness({ credential: { password: "" } });
    const refusal = transport.connect(CONNECT_OPTIONS);
    await expect(refusal).rejects.toBeInstanceOf(UsageError);
    await expect(refusal).rejects.toBeInstanceOf(
      BrowserSftpPasswordMissingError,
    );
    expect(dials).toEqual([]);
  });

  test("a host key the verifier refuses fails the dial", async () => {
    const { transport } = harness();
    await expect(
      transport.connect({
        ...CONNECT_OPTIONS,
        hostVerifier: (_blob: Uint8Array, verdict: (ok: boolean) => void) =>
          verdict(false),
      }),
    ).rejects.toThrow("host key refused");
  });

  test.each([
    [
      "returns a promise that rejects",
      () => Promise.reject(new Error("verifier failed")),
    ],
    [
      "throws",
      () => {
        throw new Error("verifier failed");
      },
    ],
  ])(
    "answers the host-key hook through the shared adaptor, which refuses the key when the verifier %s",
    async (_name, hostVerifier) => {
      const answers: Array<boolean | "no answer"> = [];
      const { transport } = harness({
        dial: async (options) => {
          answers.push(
            await Promise.race([
              options.onHostKey(HOST_KEY),
              new Promise<"no answer">((resolve) =>
                setTimeout(() => resolve("no answer"), 1_000),
              ),
            ]),
          );
          throw new Error("dial stopped");
        },
      });
      const stopped = failure(
        transport.connect({ ...CONNECT_OPTIONS, hostVerifier }),
      );
      await vi.advanceTimersByTimeAsync(1_000);
      await stopped;
      expect(answers).toEqual([false]);
    },
  );

  test("refuses a config with no username, and a dial with no verifier", async () => {
    await expect(
      harness().transport.connect({ ...CONNECT_OPTIONS, username: undefined }),
    ).rejects.toBeInstanceOf(UsageError);
    await expect(
      harness().transport.connect({
        ...CONNECT_OPTIONS,
        hostVerifier: undefined,
      }),
    ).rejects.toBeInstanceOf(InternalConsistencyError);
  });

  test("refuses a second dial, and a dial after end", async () => {
    const { transport } = await connected();
    await expect(transport.connect(CONNECT_OPTIONS)).rejects.toBeInstanceOf(
      InternalConsistencyError,
    );
    await transport.end();
    await expect(transport.connect(CONNECT_OPTIONS)).rejects.toBeInstanceOf(
      InternalConsistencyError,
    );
  });

  test("refuses a second dial while the first is in flight, and allows a retry after a failure", async () => {
    let attempts = 0;
    let failFirst: (error: Error) => void = () => {};
    const { transport, sftp } = harness({
      dial: () => {
        attempts += 1;
        return attempts === 1
          ? new Promise((_, reject) => (failFirst = reject))
          : Promise.resolve({
              channel: {} as BrowserSshSftpSession["channel"],
              hostKey: HOST_KEY,
              close: () => Promise.resolve(),
              dispose: () => {},
            });
      },
    });
    const first = failure(transport.connect(CONNECT_OPTIONS));
    await expect(transport.connect(CONNECT_OPTIONS)).rejects.toBeInstanceOf(
      InternalConsistencyError,
    );
    expect(attempts).toBe(1);
    failFirst(new Error("relay unreachable"));
    expect(await first).toMatchObject({ message: "relay unreachable" });
    await transport.connect(CONNECT_OPTIONS);
    expect(attempts).toBe(2);
    expect(await transport.exists("/x")).toBe(false);
    expect(sftp.count("stat")).toBe(1);
  });

  test("end during the handshake aborts the dial at once and rejects connect", async () => {
    let signal: AbortSignal | undefined;
    const { transport } = harness({
      dial: (options) => {
        signal = options.signal;
        return new Promise((_, reject) =>
          options.signal?.addEventListener("abort", () =>
            reject(options.signal?.reason as Error),
          ),
        );
      },
    });
    const connecting = failure(transport.connect(CONNECT_OPTIONS));
    await vi.advanceTimersByTimeAsync(1);
    expect(signal?.aborted).toBe(false);
    await transport.end();
    expect(signal?.aborted).toBe(true);
    expect(await connecting).toBeInstanceOf(SftpSessionClosedError);
    await expect(transport.exists("/x")).rejects.toBeInstanceOf(
      SftpSessionClosedError,
    );
  });

  test("end after the dial but before SFTP starts disposes the session and rejects connect", async () => {
    const opened = harness({ startSftp: never });
    const connecting = failure(opened.transport.connect(CONNECT_OPTIONS));
    await vi.advanceTimersByTimeAsync(1);
    expect(opened.disposed()).toBe(0);
    await opened.transport.end();
    expect(opened.disposed()).toBe(1);
    expect(await connecting).toBeInstanceOf(SftpSessionClosedError);
    expect(opened.disposed()).toBe(1);
    await expect(opened.transport.exists("/x")).rejects.toBeInstanceOf(
      SftpSessionClosedError,
    );
  });

  test("end while the dial ignores the abort still disposes the session it returns", async () => {
    let finish: () => void = () => {};
    let disposals = 0;
    const { transport } = harness({
      dial: () =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              channel: {} as BrowserSshSftpSession["channel"],
              hostKey: HOST_KEY,
              close: () => Promise.resolve(),
              dispose: () => {
                disposals += 1;
              },
            });
        }),
    });
    const connecting = failure(transport.connect(CONNECT_OPTIONS));
    await transport.end();
    finish();
    expect(await connecting).toBeInstanceOf(SftpSessionClosedError);
    expect(disposals).toBe(1);
  });

  test.each([
    { readyTimeout: 12_000, bound: 12_000 },
    { readyTimeout: undefined, bound: DEFAULT_SERVER_CONNECT_TIMEOUT_MS },
  ])(
    "aborts a handshake still running after $bound ms",
    async ({ readyTimeout, bound }) => {
      let signal: AbortSignal | undefined;
      const { transport } = harness({
        dial: (options) => {
          signal = options.signal;
          return new Promise((_, reject) =>
            options.signal?.addEventListener("abort", () =>
              reject(options.signal?.reason as Error),
            ),
          );
        },
      });
      const connecting = failure(
        transport.connect({ ...CONNECT_OPTIONS, readyTimeout }),
      );
      await vi.advanceTimersByTimeAsync(bound - 1);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const error = await connecting;
      expect(error).toBeInstanceOf(BrowserSftpConnectTimeoutError);
      expect(error).toMatchObject({ phase: "handshake", timeoutMs: bound });
    },
  );

  test.each([
    {
      when: "while the sign-in is unanswered",
      states: [true],
      cause: {
        kind: "sftp-sign-in-unfinished",
        username: CONNECT_OPTIONS.username,
        credential: "key",
        timedOutMs: CONNECT_OPTIONS.readyTimeout,
      },
      message:
        "The connection to the SFTP server ended during the sign-in for user " +
        "alice: the sign-in did not finish within 30 seconds. " +
        SIGN_IN_KEY_STEP,
    },
    {
      when: "once the server has accepted the sign-in",
      states: [true, false],
      cause: {
        kind: "sftp-connect-timed-out",
        phase: "handshake",
        timedOutMs: CONNECT_OPTIONS.readyTimeout,
      },
      message: failureCauseSentence({
        kind: "sftp-connect-timed-out",
        phase: "handshake",
        timedOutMs: 30_000,
      }),
    },
  ])(
    "states a deadline that runs out $when",
    async ({ states, cause, message }) => {
      const { transport } = harness({
        dial: (options) => {
          for (const signingIn of states) options.onSigningIn?.(signingIn);
          return new Promise((_, reject) =>
            options.signal?.addEventListener("abort", () =>
              reject(options.signal?.reason as Error),
            ),
          );
        },
      });
      const connecting = failure(transport.connect(CONNECT_OPTIONS));
      await vi.advanceTimersByTimeAsync(CONNECT_OPTIONS.readyTimeout);
      const error = await connecting;
      expect(failureCauseOf(error)).toEqual(cause);
      expect((error as Error).message).toBe(message);
    },
  );

  test.each([
    { relay: "never opened", opens: false, kind: "relay-not-reached" },
    { relay: "opened", opens: true, kind: undefined },
  ])(
    "a deadline that runs out on a relay that $relay says so of the relay",
    async ({ opens, kind }) => {
      const socket = new FakeRelaySocket();
      const { transport } = harness({
        dial: async ({ relayUrl, signal }) => {
          await SshRelayStream.open(relayUrl, () => socket, signal);
          return new Promise((_, reject) =>
            signal?.addEventListener("abort", () =>
              reject(signal.reason as Error),
            ),
          );
        },
      });
      const connecting = failure(transport.connect(CONNECT_OPTIONS));
      await vi.advanceTimersByTimeAsync(1);
      if (opens) socket.open();
      await vi.advanceTimersByTimeAsync(CONNECT_OPTIONS.readyTimeout);
      const error = await connecting;
      expect(failureCauseOf(error)?.kind).toBe("sftp-connect-timed-out");
      expect(sftpRelayFailureOf(error)?.kind).toBe(kind);
    },
  );

  test("bounds the SFTP protocol start by the same window and closes the session", async () => {
    const opened = harness({ startSftp: never });
    const connecting = failure(opened.transport.connect(CONNECT_OPTIONS));
    await vi.advanceTimersByTimeAsync(CONNECT_OPTIONS.readyTimeout - 1);
    expect(opened.disposed()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await connecting).toMatchObject({
      name: "BrowserSftpConnectTimeoutError",
      phase: "sftp-start",
    });
    expect(opened.disposed()).toBe(1);
  });
});

describe("list", () => {
  test("lists every entry, with its size and its time in milliseconds, and closes the handle", async () => {
    const { transport, sftp } = await connected();
    sftp.batches = [[entry("a.json", 3, 1_700_000_000)], [entry("b.json", 4)]];
    expect(await transport.list(ROOT)).toEqual([
      { name: "a.json", size: 3, modifyTime: 1_700_000_000_000 },
      { name: "b.json", size: 4, modifyTime: 0 },
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(sftp.closedHandles).toBe(1);
  });

  test(`refuses a directory of more than ${MAX_DIRECTORY_ENTRIES} entries`, async () => {
    const { transport, sftp } = await connected();
    const names = (count: number, from = 0) =>
      Array.from({ length: count }, (_, index) => entry(`f${from + index}`));
    sftp.batches = [names(MAX_DIRECTORY_ENTRIES - 1), names(1, 9_000)];
    expect(await transport.list(ROOT)).toHaveLength(MAX_DIRECTORY_ENTRIES);
    sftp.batches = [names(MAX_DIRECTORY_ENTRIES), names(1, 9_000)];
    const error = await failure(transport.list(ROOT));
    expect(error).toBeInstanceOf(DirectoryListingBoundsError);
    expect((error as Error).message).toContain(
      `more than ${MAX_DIRECTORY_ENTRIES} entries`,
    );
  });

  test("reports a NAME reply over the entry cap as a directory too large", async () => {
    const { transport, sftp } = await connected();
    sftp.readdir = () =>
      Promise.reject(
        new SftpNameCountOverCapError(
          MAX_DIRECTORY_ENTRIES + 1,
          MAX_DIRECTORY_ENTRIES,
        ),
      );
    const error = await failure(transport.list(ROOT));
    expect(error).toBeInstanceOf(DirectoryListingBoundsError);
    expect((error as Error).message).toContain(
      `more than ${MAX_DIRECTORY_ENTRIES} entries`,
    );
  });

  test(`refuses a name over ${MAX_FILE_NAME_BYTES} bytes of UTF-8`, async () => {
    const { transport, sftp } = await connected();
    // 128 two-byte characters: 128 code units, 256 bytes.
    sftp.batches = [[entry("é".repeat(127))], [entry("é".repeat(128))]];
    const error = await failure(transport.list(ROOT));
    expect(error).toBeInstanceOf(DirectoryListingBoundsError);
    expect((error as Error).message).toContain(
      `filename is 256 bytes, exceeding the maximum of ${MAX_FILE_NAME_BYTES}`,
    );
  });

  test(`stops after ${MAX_LISTING_READDIR_BATCHES} empty batches`, async () => {
    const { transport, sftp } = await connected();
    sftp.batches = Array.from(
      { length: MAX_LISTING_READDIR_BATCHES + 5 },
      () => [],
    );
    const error = await failure(transport.list(ROOT));
    expect(error).toBeInstanceOf(TransportOperationStalledError);
    expect(sftp.count("readdir")).toBe(MAX_LISTING_READDIR_BATCHES);
  });

  test(`fails a listing still unanswered after ${SFTP_STALL_DEADLINE_MS} ms`, async () => {
    const { transport, sftp } = await connected();
    sftp.withheld.add("readdir");
    const listing = failure(transport.list(ROOT));
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS - 1);
    expect(await pending(listing)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    const error = await listing;
    expect(error).toBeInstanceOf(TransportOperationStalledError);
    expect((error as Error).message).toBe(
      "SFTP directory listing stalled; refusing to wait on the server further",
    );
    expect(sftp.closedHandles).toBe(1);
  });

  test("closes a directory handle the server returns after the deadline", async () => {
    const { transport, sftp } = await connected();
    let answer: ((handle: Uint8Array) => void) | undefined;
    const opendir = sftp.opendir.bind(sftp);
    sftp.opendir = (path) => {
      const opened = opendir(path);
      return new Promise((resolve) => (answer = resolve)).then(() => opened);
    };
    const listing = failure(transport.list(ROOT));
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS);
    expect(await listing).toBeInstanceOf(TransportOperationStalledError);
    answer?.(new Uint8Array());
    await vi.advanceTimersByTimeAsync(0);
    expect(sftp.closedHandles).toBe(1);
  });
});

describe("get", () => {
  test("reads a file across several reads", async () => {
    const { transport, sftp } = await connected();
    const data = bytes(2 * SFTP_MAX_READ_BYTES + 10);
    sftp.files.set(`${ROOT}/m.json`, data);
    const read = await transport.get(`${ROOT}/m.json`, { maxBytes: 1 << 20 });
    expect(new Uint8Array(read)).toEqual(data);
    // Five reads cover the cap and the byte past it; the short reply at
    // 2 * SFTP_MAX_READ_BYTES has the rest of its range asked for again.
    expect(readsAsked(sftp)).toEqual([
      [0, SFTP_MAX_READ_BYTES],
      [SFTP_MAX_READ_BYTES, SFTP_MAX_READ_BYTES],
      [2 * SFTP_MAX_READ_BYTES, SFTP_MAX_READ_BYTES],
      [3 * SFTP_MAX_READ_BYTES, SFTP_MAX_READ_BYTES],
      [4 * SFTP_MAX_READ_BYTES, (1 << 20) + 1 - 4 * SFTP_MAX_READ_BYTES],
      [2 * SFTP_MAX_READ_BYTES + 10, SFTP_MAX_READ_BYTES - 10],
    ]);
  });

  test("starts with one read and allows one more per reply holding data, up to the window", async () => {
    const { transport, sftp } = await connected(4);
    sftp.files.set(`${ROOT}/m.json`, bytes(10 * SFTP_MAX_READ_BYTES));
    const replies = withheldReplies(sftp);
    const reading = transport.get(`${ROOT}/m.json`, {
      maxBytes: 10 * SFTP_MAX_READ_BYTES,
    });
    await vi.advanceTimersByTimeAsync(0);
    const waiting = [replies.waiting()];
    while (replies.waiting() > 0) {
      replies.answerFirst();
      await vi.advanceTimersByTimeAsync(0);
      waiting.push(replies.waiting());
    }
    expect(waiting).toEqual([1, 2, 3, 4, 4, 4, 4, 4, 3, 2, 1, 0]);
    expect((await reading).length).toBe(10 * SFTP_MAX_READ_BYTES);
  });

  test("assembles replies that arrive out of order", async () => {
    const { transport, sftp } = await connected(4);
    const data = new Uint8Array(10 * SFTP_MAX_READ_BYTES);
    for (let index = 0; index < data.length; index++) data[index] = index % 251;
    sftp.files.set(`${ROOT}/m.json`, data);
    const replies = withheldReplies(sftp);
    const reading = transport.get(`${ROOT}/m.json`, {
      maxBytes: data.length,
    });
    await vi.advanceTimersByTimeAsync(0);
    while (replies.waiting() > 0) {
      replies.answerLast();
      await vi.advanceTimersByTimeAsync(0);
      expect(replies.waiting()).toBeLessThanOrEqual(4);
    }
    expect(new Uint8Array(await reading)).toEqual(data);
  });

  test(`allows ${SFTP_TRANSFER_WINDOW} reads in flight by default`, async () => {
    const { transport, sftp } = await connected();
    const maxBytes = 2 * SFTP_TRANSFER_WINDOW * SFTP_MAX_READ_BYTES;
    sftp.files.set(`${ROOT}/m.json`, bytes(maxBytes));
    const replies = withheldReplies(sftp);
    const reading = transport.get(`${ROOT}/m.json`, { maxBytes });
    let most = 0;
    await vi.advanceTimersByTimeAsync(0);
    while (replies.waiting() > 0) {
      most = Math.max(most, replies.waiting());
      replies.answerFirst();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(most).toBe(SFTP_TRANSFER_WINDOW);
    expect((await reading).length).toBe(maxBytes);
  });

  test.each([0, 1.5, Number.NaN])(
    "refuses a transfer window of %d",
    (transferWindow) => {
      expect(
        () =>
          new BrowserSftpTransport({
            relayUrl: "wss://relay.test/sftp",
            key: KEY,
            transferWindow,
          }),
      ).toThrow(InternalConsistencyError);
    },
  );

  test("ends the file at the lowest offset answered with end-of-file", async () => {
    const { transport, sftp } = await connected(4);
    const data = bytes(SFTP_MAX_READ_BYTES + 3);
    sftp.files.set(`${ROOT}/m.json`, data);
    const replies = withheldReplies(sftp);
    const reading = transport.get(`${ROOT}/m.json`, {
      maxBytes: 4 * SFTP_MAX_READ_BYTES,
    });
    await vi.advanceTimersByTimeAsync(0);
    while (replies.waiting() > 0) {
      replies.answerLast();
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(new Uint8Array(await reading)).toEqual(data);
  });

  test("asks again for the rest of a short reply and for the whole of an empty one", async () => {
    const { transport, sftp } = await connected();
    const data = bytes(3 * SFTP_MAX_READ_BYTES);
    sftp.files.set(`${ROOT}/m.json`, data);
    const shorted = new Set<number>();
    sftp.readReply = (offset, length) => {
      const file = sftp.files.get(`${ROOT}/m.json`)!;
      if (offset >= file.length) return Promise.resolve(null);
      if (offset === SFTP_MAX_READ_BYTES && !shorted.has(offset)) {
        shorted.add(offset);
        return Promise.resolve(new Uint8Array());
      }
      if (offset === 2 * SFTP_MAX_READ_BYTES)
        return Promise.resolve(file.slice(offset, offset + 100));
      return Promise.resolve(file.slice(offset, offset + length));
    };
    const read = await transport.get(`${ROOT}/m.json`, {
      maxBytes: 3 * SFTP_MAX_READ_BYTES,
    });
    expect(new Uint8Array(read)).toEqual(data);
    const asked = readsAsked(sftp);
    expect(asked.filter(([offset]) => offset === SFTP_MAX_READ_BYTES)).toEqual([
      [SFTP_MAX_READ_BYTES, SFTP_MAX_READ_BYTES],
      [SFTP_MAX_READ_BYTES, SFTP_MAX_READ_BYTES],
    ]);
    expect(asked).toContainEqual([
      2 * SFTP_MAX_READ_BYTES + 100,
      SFTP_MAX_READ_BYTES - 100,
    ]);
  });

  test("holds the bytes of a read within a small multiple of maxBytes however small the replies", async () => {
    v8.setFlagsFromString("--expose-gc");
    const collect = vm.runInNewContext("gc") as () => void;
    const { transport, sftp } = await connected();
    const maxBytes = 20_000;
    const packetBytes = 4096;
    const data = new Uint8Array(maxBytes).map((_, index) => index % 251);
    sftp.files.set(`${ROOT}/m.json`, data);
    let replies = 0;
    let retained = 0;
    const baseline = (collect(), process.memoryUsage().arrayBuffers);
    sftp.readReply = (offset) => {
      if (offset >= maxBytes) return Promise.resolve(null);
      replies += 1;
      // Repeated passes let the collector finish freeing buffers it swept.
      if (replies === (3 * maxBytes) / 4) {
        for (let pass = 0; pass < 5; pass++) collect();
        retained = process.memoryUsage().arrayBuffers - baseline;
      }
      const packet = new Uint8Array(packetBytes);
      packet[7] = data[offset];
      return Promise.resolve(packet.subarray(7, 8));
    };
    const read = await transport.get(`${ROOT}/m.json`, { maxBytes });
    expect(new Uint8Array(read)).toEqual(data);
    expect(replies).toBeGreaterThan(maxBytes / 2);
    expect(retained).toBeLessThan(8 * maxBytes);
  });

  test.each([
    ["every READ answered", SFTP_TRANSFER_WINDOW],
    ["half of the READs never answered", SFTP_TRANSFER_WINDOW / 2],
  ])(
    "takes no more heap with each reply, with %s",
    async (_name, answeredRanges) => {
      vi.useRealTimers();
      const { transport, sftp } = await connected();
      const maxBytes = SFTP_TRANSFER_WINDOW * SFTP_MAX_READ_BYTES;
      sftp.files.set(`${ROOT}/m.json`, bytes(1));
      let replies = 0;
      let allowed = 0;
      let refusing = false;
      const held: Array<() => void> = [];
      const unanswered = new Set<number>();
      const answer = () => {
        replies += 1;
        return bytes(1);
      };
      // In place of the fake's own read, which records each call.
      sftp.read = (_handle, offset) => {
        const range = Math.floor(offset / SFTP_MAX_READ_BYTES);
        if (range >= answeredRanges) {
          unanswered.add(range);
          return never();
        }
        if (replies < allowed) return Promise.resolve(answer());
        return new Promise((resolve, reject) =>
          held.push(() =>
            refusing
              ? reject(new SftpPermissionDeniedError("", { name: "read" }))
              : resolve(answer()),
          ),
        );
      };
      const heapAfter = async (count: number): Promise<number> => {
        allowed = count;
        for (const reply of held.splice(0)) reply();
        await realTurn();
        expect(replies).toBeGreaterThanOrEqual(count);
        return heapUsed();
      };
      const reading = failure(transport.get(`${ROOT}/m.json`, { maxBytes }));
      await realTurn();
      const before = await heapAfter(10_000);
      const after = await heapAfter(50_000);
      expect(unanswered.size).toBe(SFTP_TRANSFER_WINDOW - answeredRanges);
      expect(held.length).toBe(answeredRanges);
      expect((after - before) / 40_000).toBeLessThan(64);
      refusing = true;
      for (const reply of held.splice(0)) reply();
      expect(await reading).toBeInstanceOf(SftpPermissionDeniedError);
      await transport.end();
    },
  );

  test("refuses a reply holding the byte past the cap before earlier replies arrive", async () => {
    const { transport, sftp } = await connected();
    const maxBytes = 2 * SFTP_MAX_READ_BYTES;
    sftp.files.set(`${ROOT}/m.json`, bytes(maxBytes + 1));
    const replies = withheldReplies(sftp);
    const reading = failure(transport.get(`${ROOT}/m.json`, { maxBytes }));
    await vi.advanceTimersByTimeAsync(0);
    replies.answerFirst();
    await vi.advanceTimersByTimeAsync(0);
    expect(readsAsked(sftp).slice(1)).toEqual([
      [SFTP_MAX_READ_BYTES, SFTP_MAX_READ_BYTES],
      [maxBytes, 1],
    ]);
    replies.answerLast();
    expect(await reading).toBeInstanceOf(FrameSizeExceededError);
    expect(replies.waiting()).toBe(1);
    expect(sftp.closedHandles).toBe(1);
  });

  test(`with several reads in flight, fails once none brings data for ${SFTP_STALL_DEADLINE_MS} ms`, async () => {
    const { transport, sftp } = await connected();
    sftp.files.set(`${ROOT}/m.json`, bytes(4 * SFTP_MAX_READ_BYTES));
    const replies = withheldReplies(sftp);
    const reading = failure(
      transport.get(`${ROOT}/m.json`, { maxBytes: 4 * SFTP_MAX_READ_BYTES }),
    );
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS - 1);
    replies.answerFirst();
    await vi.advanceTimersByTimeAsync(0);
    expect(replies.waiting()).toBe(2);
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS - 1);
    expect(await pending(reading)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await reading).toBeInstanceOf(TransportOperationStalledError);
    expect(replies.waiting()).toBe(2);
    expect(sftp.closedHandles).toBe(1);
  });

  test("reads a file of exactly maxBytes and refuses one byte more, asking for no more than maxBytes + 1", async () => {
    const { transport, sftp } = await connected();
    sftp.files.set(`${ROOT}/m.json`, bytes(100));
    expect(
      (await transport.get(`${ROOT}/m.json`, { maxBytes: 100 })).length,
    ).toBe(100);
    sftp.files.set(`${ROOT}/m.json`, bytes(101));
    sftp.calls.length = 0;
    const error = await failure(
      transport.get(`${ROOT}/m.json`, { maxBytes: 100 }),
    );
    expect(error).toBeInstanceOf(FrameSizeExceededError);
    expect((error as Error).message).toContain(
      "maximum frame size of 100 bytes",
    );
    const asked = sftp.calls
      .filter((call) => call.operation === "read")
      .reduce((sum, call) => sum + (call.args[2] as number), 0);
    expect(asked).toBe(101);
  });

  test("refuses a file that grows past the cap however its listing reported it", async () => {
    const { transport, sftp } = await connected();
    sftp.files.set(`${ROOT}/m.json`, bytes(1));
    sftp.readReply = (_offset, length) => Promise.resolve(bytes(length));
    const error = await failure(
      transport.get(`${ROOT}/m.json`, { maxBytes: 3 * SFTP_MAX_READ_BYTES }),
    );
    expect(error).toBeInstanceOf(FrameSizeExceededError);
    expect(sftp.count("read")).toBe(4);
  });

  test("rejects a maxBytes that is not a positive number", async () => {
    const { transport } = await connected();
    await expect(
      transport.get(`${ROOT}/m.json`, { maxBytes: 0 }),
    ).rejects.toBeInstanceOf(InternalConsistencyError);
  });

  test(`fails once the server sends no data for ${SFTP_STALL_DEADLINE_MS} ms, and a trickle does not`, async () => {
    const { transport, sftp } = await connected();
    sftp.files.set(`${ROOT}/m.json`, bytes(1));
    let reads = 0;
    sftp.readReply = async () => {
      reads += 1;
      if (reads > 3) return never();
      await new Promise((resolve) =>
        setTimeout(resolve, SFTP_STALL_DEADLINE_MS - 1),
      );
      return bytes(1);
    };
    const reading = failure(transport.get(`${ROOT}/m.json`, { maxBytes: 10 }));
    await vi.advanceTimersByTimeAsync(3 * (SFTP_STALL_DEADLINE_MS - 1));
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS - 1);
    expect(await pending(reading)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    const error = await reading;
    expect(error).toBeInstanceOf(TransportOperationStalledError);
    expect((error as Error).message).toBe(
      "SFTP file read stalled; refusing to wait on the server further",
    );
    expect(sftp.closedHandles).toBe(1);
  });

  test("fails at once on a refused read, with every other read unanswered or answered in the same turn", async () => {
    for (const answeredWithIt of [0, 3]) {
      const unhandled = watchUnhandledRejections();
      const { transport, sftp } = await connected();
      const maxBytes = 2 * SFTP_TRANSFER_WINDOW * SFTP_MAX_READ_BYTES;
      sftp.files.set(`${ROOT}/m.json`, bytes(1));
      const reads: Array<{
        length: number;
        reply: ReturnType<typeof deferred<Uint8Array | null>>;
      }> = [];
      sftp.readReply = (_offset, length) => {
        const reply = deferred<Uint8Array | null>();
        reads.push({ length, reply });
        return reply.promise;
      };
      const answerFirst = () => {
        const { length, reply } = reads.shift()!;
        reply.resolve(bytes(length));
      };
      const reading = failure(transport.get(`${ROOT}/m.json`, { maxBytes }));
      await vi.advanceTimersByTimeAsync(0);
      while (reads.length < SFTP_TRANSFER_WINDOW) {
        answerFirst();
        await vi.advanceTimersByTimeAsync(0);
      }
      const refused = new SftpPermissionDeniedError("", { name: "read" });
      for (let count = 0; count < answeredWithIt; count++) answerFirst();
      reads.pop()!.reply.reject(refused);
      await realTurn();
      expect(sftp.closedHandles).toBe(1);
      expect(await reading).toBe(refused);
      for (const { reply } of reads)
        reply.reject(new Error("refused after the read failed"));
      expect(await unhandled()).toEqual([]);
      await transport.end();
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  test("an answer in the turn before the deadline keeps the read going, and one after it does not", async () => {
    const unhandled = watchUnhandledRejections();
    const { transport, sftp } = await connected();
    sftp.files.set(`${ROOT}/m.json`, bytes(1));
    const delays = [SFTP_STALL_DEADLINE_MS, SFTP_STALL_DEADLINE_MS + 1];
    // Each timer starts before the clock's own, so at the same time it is first.
    const replies = delays.map((delay) => {
      const reply = deferred<Uint8Array | null>();
      return {
        promise: reply.promise,
        start: () => setTimeout(() => reply.resolve(bytes(1)), delay),
      };
    });
    replies[0].start();
    let asked = 0;
    sftp.readReply = () => {
      const reply = replies.at(asked++);
      if (reply === undefined) return never();
      if (asked > 1) reply.start();
      return reply.promise;
    };
    const reading = failure(transport.get(`${ROOT}/m.json`, { maxBytes: 10 }));
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS);
    expect(asked).toBe(2);
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS - 1);
    expect(await pending(reading)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(await reading).toBeInstanceOf(TransportOperationStalledError);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toBe(2);
    expect(await unhandled()).toEqual([]);
  });

  test("an empty data reply is not progress", async () => {
    const { transport, sftp } = await connected();
    sftp.files.set(`${ROOT}/m.json`, bytes(1));
    sftp.readReply = async () => {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      return new Uint8Array();
    };
    const reading = failure(transport.get(`${ROOT}/m.json`, { maxBytes: 10 }));
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS);
    expect(await reading).toBeInstanceOf(TransportOperationStalledError);
  });
});

describe("put", () => {
  test(`writes a buffer and a chunk list in ${SFTP_PUT_PROGRESS_CHUNK_BYTES}-byte writes, then closes`, async () => {
    const { transport, sftp } = await connected();
    const data = bytes(SFTP_PUT_PROGRESS_CHUNK_BYTES + 5, 3);
    await transport.put(Buffer.from(data), `${ROOT}/a.tmp`);
    expect(sftp.files.get(`${ROOT}/a.tmp`)).toEqual(data);
    expect(
      sftp.calls
        .filter((call) => call.operation === "write")
        .map((call) => call.args[2]),
    ).toEqual([SFTP_PUT_PROGRESS_CHUNK_BYTES, 5]);
    expect(sftp.closedHandles).toBe(1);

    await transport.put(
      [Uint8Array.of(1, 2), Uint8Array.of(3)],
      `${ROOT}/a.tmp`,
    );
    expect(sftp.files.get(`${ROOT}/a.tmp`)).toEqual(Uint8Array.of(1, 2, 3));
    await transport.put([Uint8Array.of(4)], `${ROOT}/a.tmp`, { flags: "a" });
    expect(sftp.files.get(`${ROOT}/a.tmp`)).toEqual(Uint8Array.of(1, 2, 3, 4));
    await transport.put(Buffer.alloc(0), `${ROOT}/ack.json`);
    expect(sftp.files.get(`${ROOT}/ack.json`)).toEqual(new Uint8Array());
  });

  test(`fails once the server acknowledges no write for ${SFTP_STALL_DEADLINE_MS} ms`, async () => {
    const { transport, sftp } = await connected();
    let writes = 0;
    sftp.writeReply = async () => {
      writes += 1;
      if (writes > 1) return never();
      await new Promise((resolve) =>
        setTimeout(resolve, SFTP_STALL_DEADLINE_MS - 1),
      );
    };
    const writing = failure(
      transport.put(
        Buffer.from(bytes(2 * SFTP_PUT_PROGRESS_CHUNK_BYTES)),
        `${ROOT}/a.tmp`,
      ),
    );
    await vi.advanceTimersByTimeAsync(2 * (SFTP_STALL_DEADLINE_MS - 1));
    expect(await pending(writing)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    const error = await writing;
    expect(error).toBeInstanceOf(TransportOperationStalledError);
    expect((error as Error).message).toBe(
      "SFTP file write stalled; refusing to wait on the server further",
    );
  });

  test("a withheld close fails the write", async () => {
    const { transport, sftp } = await connected();
    sftp.withheld.add("close");
    const writing = failure(
      transport.put(Buffer.from(bytes(4)), `${ROOT}/a.tmp`),
    );
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS);
    expect(await writing).toBeInstanceOf(TransportOperationStalledError);
  });

  test(`keeps ${SFTP_TRANSFER_WINDOW} writes in flight, acknowledged in any order, and closes after the last`, async () => {
    const { transport, sftp } = await connected();
    const acks: Array<() => void> = [];
    sftp.writeReply = () => new Promise<void>((resolve) => acks.push(resolve));
    const chunks = 2 * SFTP_TRANSFER_WINDOW + 1;
    const writing = transport.put(
      Buffer.from(bytes(chunks * SFTP_PUT_PROGRESS_CHUNK_BYTES)),
      `${ROOT}/a.tmp`,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(acks).toHaveLength(SFTP_TRANSFER_WINDOW);
    while (acks.length > 0) {
      expect(sftp.count("close")).toBe(0);
      acks.pop()!();
      await vi.advanceTimersByTimeAsync(0);
      expect(acks.length).toBeLessThanOrEqual(SFTP_TRANSFER_WINDOW);
    }
    await writing;
    expect(
      sftp.calls
        .filter((call) => call.operation === "write")
        .map((call) => call.args[1]),
    ).toEqual(
      Array.from(
        { length: chunks },
        (_, index) => index * SFTP_PUT_PROGRESS_CHUNK_BYTES,
      ),
    );
    expect(sftp.count("close")).toBe(1);
  });

  test("an append sends one write at a time", async () => {
    const { transport, sftp } = await connected();
    const acks: Array<() => void> = [];
    sftp.writeReply = () => new Promise<void>((resolve) => acks.push(resolve));
    const writing = transport.put(
      Buffer.from(bytes(3 * SFTP_PUT_PROGRESS_CHUNK_BYTES)),
      `${ROOT}/a.tmp`,
      { flags: "a" },
    );
    for (let write = 1; write <= 3; write++) {
      await vi.advanceTimersByTimeAsync(0);
      expect(sftp.count("write")).toBe(write);
      expect(acks).toHaveLength(1);
      acks.pop()!();
    }
    await writing;
  });

  test("a refused write fails the put, and its handle is closed", async () => {
    const { transport, sftp } = await connected();
    let writes = 0;
    sftp.writeReply = () => {
      writes += 1;
      return writes === 2
        ? Promise.reject(new SftpPermissionDeniedError("", { name: "write" }))
        : never();
    };
    const error = await failure(
      transport.put(
        Buffer.from(bytes(4 * SFTP_PUT_PROGRESS_CHUNK_BYTES)),
        `${ROOT}/a.tmp`,
      ),
    );
    expect(error).toBeInstanceOf(SftpPermissionDeniedError);
    expect(sftp.closedHandles).toBe(1);
  });
});

describe("the idle heartbeat", () => {
  test(`sends one path lookup after ${SFTP_HEARTBEAT_INTERVAL_MS} ms with no operation, and again after each interval`, async () => {
    const { sftp } = await connected();
    await vi.advanceTimersByTimeAsync(SFTP_HEARTBEAT_INTERVAL_MS - 1);
    expect(sftp.count("realpath")).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(sftp.calls.filter((call) => call.operation === "realpath")).toEqual([
      { operation: "realpath", args: ["."] },
    ]);
    await vi.advanceTimersByTimeAsync(SFTP_HEARTBEAT_INTERVAL_MS);
    expect(sftp.count("realpath")).toBe(2);
  });

  test("an operation restarts the idle interval", async () => {
    const { transport, sftp } = await connected();
    await vi.advanceTimersByTimeAsync(SFTP_HEARTBEAT_INTERVAL_MS - 10);
    await transport.exists(`${ROOT}/a`);
    await vi.advanceTimersByTimeAsync(SFTP_HEARTBEAT_INTERVAL_MS - 1);
    expect(sftp.count("realpath")).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(sftp.count("realpath")).toBe(1);
  });

  test("sends nothing while an operation is in flight", async () => {
    const { transport, sftp } = await connected();
    sftp.withheld.add("opendir");
    const listing = failure(transport.list(ROOT));
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS - 1);
    expect(sftp.count("realpath")).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await listing).toBeInstanceOf(TransportOperationStalledError);
    await vi.advanceTimersByTimeAsync(SFTP_HEARTBEAT_INTERVAL_MS);
    expect(sftp.count("realpath")).toBe(1);
  });

  test("a failed or withheld beat reaches no operation, and the beats go on", async () => {
    const { transport, sftp } = await connected();
    sftp.withheld.add("realpath");
    await vi.advanceTimersByTimeAsync(SFTP_HEARTBEAT_INTERVAL_MS);
    expect(sftp.count("realpath")).toBe(1);
    await vi.advanceTimersByTimeAsync(
      SFTP_STALL_DEADLINE_MS + SFTP_HEARTBEAT_INTERVAL_MS,
    );
    expect(sftp.count("realpath")).toBe(2);
    sftp.withheld.delete("realpath");
    expect(await transport.exists(`${ROOT}/a`)).toBe(false);
  });

  test("end stops the beats", async () => {
    const { transport, sftp } = await connected();
    await transport.end();
    await vi.advanceTimersByTimeAsync(3 * SFTP_HEARTBEAT_INTERVAL_MS);
    expect(sftp.count("realpath")).toBe(0);
  });

  test("a session the server ends sends no further beat, and end is still safe", async () => {
    const { transport, sftp } = await connected();
    await vi.advanceTimersByTimeAsync(SFTP_HEARTBEAT_INTERVAL_MS);
    expect(sftp.count("realpath")).toBe(1);
    sftp.endSession();
    await vi.advanceTimersByTimeAsync(3 * SFTP_HEARTBEAT_INTERVAL_MS);
    expect(sftp.count("realpath")).toBe(1);
    await expect(transport.end()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(3 * SFTP_HEARTBEAT_INTERVAL_MS);
    expect(sftp.count("realpath")).toBe(1);
  });
});

describe("metadata operations", () => {
  test("delete, rename and exists act on the server and report its status codes", async () => {
    const { transport, sftp } = await connected();
    sftp.files.set(`${ROOT}/a`, bytes(1));
    expect(await transport.exists(`${ROOT}/a`)).toBe(true);
    await transport.rename(`${ROOT}/a`, `${ROOT}/b`);
    expect(await transport.exists(`${ROOT}/a`)).toBe(false);
    await transport.delete(`${ROOT}/b`);
    expect(sftp.files.size).toBe(0);
    await expect(transport.delete(`${ROOT}/b`)).rejects.toMatchObject({
      code: 2,
    });
  });

  test("exists rejects on any error but a missing file", async () => {
    const { transport, sftp } = await connected();
    sftp.stat = () =>
      Promise.reject(
        new SftpPermissionDeniedError("", { name: "stat", path: "/x" }),
      );
    await expect(transport.exists("/x")).rejects.toBeInstanceOf(
      SftpPermissionDeniedError,
    );
  });

  test.each([
    { operation: "remove", run: (t: BrowserSftpTransport) => t.delete("/x") },
    {
      operation: "rename",
      run: (t: BrowserSftpTransport) => t.rename("/x", "/y"),
    },
    { operation: "stat", run: (t: BrowserSftpTransport) => t.exists("/x") },
  ] as const)(
    `a withheld $operation fails after ${SFTP_STALL_DEADLINE_MS} ms`,
    async ({ operation, run }) => {
      const { transport, sftp } = await connected();
      sftp.withheld.add(operation);
      const running = failure(run(transport));
      await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS - 1);
      expect(await pending(running)).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(await running).toBeInstanceOf(TransportOperationStalledError);
    },
  );

  test("safeDelete never rejects", async () => {
    const opened = harness();
    await opened.transport.safeDelete("/x");
    await opened.transport.connect(CONNECT_OPTIONS);
    await opened.transport.safeDelete("/missing");
    opened.sftp.withheld.add("remove");
    const deleting = opened.transport.safeDelete("/x");
    await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS);
    await expect(deleting).resolves.toBeUndefined();
  });
});

describe("createExclusive", () => {
  test("creates an empty file and closes it", async () => {
    const { transport, sftp } = await connected();
    await transport.createExclusive(`${ROOT}/lock.json`);
    expect(sftp.files.get(`${ROOT}/lock.json`)).toEqual(new Uint8Array());
    expect(sftp.closedHandles).toBe(1);
  });

  test("reports an existing file as EEXIST, after checking it is there", async () => {
    const { transport, sftp } = await connected();
    sftp.files.set(`${ROOT}/lock.json`, new Uint8Array());
    const error = await failure(transport.createExclusive(`${ROOT}/lock.json`));
    expect(error).toMatchObject({ code: "EEXIST" });
    expect((error as Error).cause).toBeInstanceOf(SftpFailureError);
    expect(sftp.count("stat")).toBe(1);
  });

  test("a failure with no file there is a server error, not a lock race", async () => {
    const { transport, sftp } = await connected();
    sftp.open = (path) =>
      Promise.reject(new SftpFailureError("disk full", { name: "open", path }));
    const error = await failure(transport.createExclusive(`${ROOT}/lock.json`));
    expect(error).not.toMatchObject({ code: "EEXIST" });
    expect((error as Error).message).toContain("no file is there");
  });

  test("a stat that fails too reports the open's error", async () => {
    const { transport, sftp } = await connected();
    sftp.files.set(`${ROOT}/lock.json`, new Uint8Array());
    sftp.stat = (path) =>
      Promise.reject(new SftpPermissionDeniedError("", { name: "stat", path }));
    expect(
      await failure(transport.createExclusive(`${ROOT}/lock.json`)),
    ).toBeInstanceOf(SftpFailureError);
  });

  test.each(["open", "stat", "close"] as const)(
    `a withheld %s fails it after ${SFTP_STALL_DEADLINE_MS} ms`,
    async (operation) => {
      const { transport, sftp } = await connected();
      if (operation === "stat") sftp.files.set(`${ROOT}/lock.json`, bytes(0));
      sftp.withheld.add(operation);
      const creating = failure(transport.createExclusive(`${ROOT}/lock.json`));
      await vi.advanceTimersByTimeAsync(SFTP_STALL_DEADLINE_MS - 1);
      expect(await pending(creating)).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(await creating).toBeInstanceOf(TransportOperationStalledError);
    },
  );
});

describe("the session's end", () => {
  test.each([
    [
      "read",
      (transport: BrowserSftpTransport) =>
        transport.get(`${ROOT}/m.json`, { maxBytes: 1 << 20 }),
    ],
    [
      "write",
      (transport: BrowserSftpTransport) =>
        transport.put(
          Buffer.from(bytes(4 * SFTP_PUT_PROGRESS_CHUNK_BYTES)),
          `${ROOT}/a.tmp`,
        ),
    ],
  ] as const)(
    "end during a %s fails it at once, and leaves no timer and no unhandled rejection",
    async (operation, start) => {
      const unhandled = watchUnhandledRejections();
      const { transport, sftp } = await connected();
      sftp.files.set(`${ROOT}/m.json`, bytes(1));
      sftp.withheld.add(operation);
      const running = failure(start(transport));
      await vi.advanceTimersByTimeAsync(1);
      expect(sftp.count(operation)).toBe(operation === "read" ? 1 : 4);
      await transport.end();
      expect(await running).toBeInstanceOf(SftpSessionClosedError);
      expect(vi.getTimerCount()).toBe(0);
      expect(await unhandled()).toEqual([]);
    },
  );

  test("end closes the session at once and later operations reject", async () => {
    const opened = await connected();
    opened.sftp.withheld.add("end");
    await opened.transport.end();
    expect(opened.disposed()).toBe(1);
    expect(opened.sftp.count("end")).toBe(1);
    await expect(opened.transport.list(ROOT)).rejects.toBeInstanceOf(
      SftpSessionClosedError,
    );
    await opened.transport.end();
    expect(opened.disposed()).toBe(1);
  });
});

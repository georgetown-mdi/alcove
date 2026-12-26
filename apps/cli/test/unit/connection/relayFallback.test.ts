import { afterEach, expect, test, vi } from "vitest";
import logLibrary from "loglevel";

import { raceWebRtcAgainstRelays } from "@alcove/core/connection/relayFallback";
import {
  AuthenticationError,
  ConnectionError,
  UsageError,
} from "@alcove/errors/errors";
import {
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { setDiagnosticSink, setLogLevel } from "@alcove/untrusted-text/logger";
import {
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { failureRemedy } from "../../../src/failureRemedy";
import { snapshotDiagnosticSinkAndLevel } from "../../loggingTestSupport";

import type { MessageConnection } from "@alcove/connection/messageConnection";
import type {
  ParkedRelay,
  WebRtcPathFailure,
} from "@alcove/core/connection/relayFallback";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";

// The CLI's side of core's fallback race: what it resolves with, which
// failure stays fatal, what it closes and how it logs. The race itself is
// held in packages/core/test/connection/relayFallback.test.ts.

const webRtcDials = vi.hoisted(() => [] as Array<Record<string, unknown>>);

/** Rejects each WebRTC open in {@link webRtcDials}. */
const webRtcRejects = vi.hoisted(() => [] as Array<(error: unknown) => void>);

/** Relays handed out in place of dialed ones, while any are left. */
const relaysToPark = vi.hoisted(() => [] as Array<ParkedRelay>);

vi.mock(
  "../../../src/connection/webrtc/websocketRelayConnection",
  async (importActual) => {
    const actual =
      await importActual<
        typeof import("../../../src/connection/webrtc/websocketRelayConnection")
      >();
    return {
      ...actual,
      parkWebSocketRelay: (
        ...args: Parameters<typeof actual.parkWebSocketRelay>
      ) => relaysToPark.shift() ?? actual.parkWebSocketRelay(...args),
    };
  },
);

vi.mock(
  "../../../src/connection/webrtc/webrtcMessageConnection",
  async (importActual) => ({
    ...(await importActual<
      typeof import("../../../src/connection/webrtc/webrtcMessageConnection")
    >()),
    openWebRtcMessageConnection: vi.fn(
      (options: Record<string, unknown>) =>
        new Promise<MessageConnection>((_resolve, reject) => {
          webRtcDials.push(options);
          webRtcRejects.push(reject);
        }),
    ),
  }),
);

const {
  CLI_RELAY_FALLBACK,
  SecretsReplacedWhileWaitingError,
  openWebRtcWithRelayFallback,
} = await import("../../../src/connection/webrtc/relayFallback");
const { StoredSecretsReplacedError } =
  await import("../../../src/connection/webrtc/weriftPeer");

snapshotDiagnosticSinkAndLevel();

afterEach(() => {
  webRtcDials.length = 0;
  webRtcRejects.length = 0;
  relaysToPark.length = 0;
});

/** Capture every logged line at `level` and above. */
function captureLines(level: logLibrary.LogLevelNumbers): Array<string> {
  const lines: Array<string> = [];
  setDiagnosticSink((_method, _prefix, args) => {
    lines.push(args.map(String).join(" "));
  });
  setLogLevel(level);
  return lines;
}

/** A connection that records its close. */
function fakeConnection(): MessageConnection & { closes: number } {
  const connection = {
    closes: 0,
    send: async () => {},
    receive: async () => undefined,
    close: async () => {
      connection.closes += 1;
    },
  };
  return connection;
}

/**
 * A parked relay as made: its start opens at once where the partner is
 * paired and started on it, and waits otherwise until it fails.
 */
class FakeRelay implements ParkedRelay {
  unanswered = false;
  failure: ConnectionError | undefined;
  closeCalls = 0;
  readonly connection = fakeConnection();
  private readonly listeners = new Set<() => void>();
  private resolveStart: ((connection: MessageConnection) => void) | undefined;
  private rejectStart: ((error: unknown) => void) | undefined;

  constructor(
    readonly url: string,
    readonly paired = false,
    readonly partnerStarted = false,
  ) {}

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  start(): Promise<MessageConnection> {
    if (this.paired && this.partnerStarted)
      return Promise.resolve(this.connection);
    return new Promise((resolve, reject) => {
      this.resolveStart = resolve;
      this.rejectStart = reject;
    });
  }

  /** Open a start that was waiting, as a partner's start reaching the relay does. */
  open(): void {
    this.resolveStart?.(this.connection);
  }

  close(): void {
    this.closeCalls += 1;
  }

  fail(message: string): void {
    this.failure = new ConnectionError(message, "transport");
    this.rejectStart?.(this.failure);
    for (const listener of [...this.listeners]) listener();
  }
}

/** A WebRTC path the test drives, rejecting on its signal as the real one does. */
function fakeWebRtc({ ignoresAbort = false } = {}) {
  let resolve!: (connection: MessageConnection) => void;
  let reject!: (error: unknown) => void;
  let onPathFailed: ((failure: WebRtcPathFailure) => void) | undefined;
  const connection = fakeConnection();
  const open = (hooks: {
    signal: AbortSignal;
    onPathFailed: (failure: WebRtcPathFailure) => void;
  }): Promise<MessageConnection> =>
    new Promise((res, rej) => {
      onPathFailed = hooks.onPathFailed;
      resolve = res;
      reject = rej;
      if (ignoresAbort) return;
      hooks.signal.addEventListener("abort", () =>
        rej(
          new ConnectionError("the WebRTC rendezvous was cancelled", "closed"),
        ),
      );
    });
  return {
    open,
    connection,
    pathFails: () => onPathFailed?.("channel-not-opened"),
    opens: () => resolve(connection),
    fails: (error: unknown) => reject(error),
  };
}

function race(
  role: RendezvousRole,
  relays: Array<FakeRelay>,
  webRtc = fakeWebRtc(),
) {
  const outcome = raceWebRtcAgainstRelays(
    { role, relays, openWebRtc: webRtc.open },
    CLI_RELAY_FALLBACK,
  );
  outcome.catch(() => {});
  return { outcome, webRtc };
}

/** Let promise callbacks run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a relay that carries the exchange resolves with its own connection", async () => {
  const relay = new FakeRelay("wss://a.test/relay", true, true);
  const { outcome } = race("inviter", [relay]);
  const result = await outcome;
  expect(result.path).toEqual({ kind: "websocket-relay", url: relay.url });
  expect(result.connection).toBe(relay.connection);
});

test("a signaling certificate that did not verify stays fatal after a path failure", async () => {
  const relay = new FakeRelay("wss://a.test/relay", true);
  const { outcome, webRtc } = race("acceptor", [relay]);
  webRtc.pathFails();
  await settle();
  const refusal = new AuthenticationError("certificate did not verify");
  webRtc.fails(refusal);
  await expect(outcome).rejects.toBe(refusal);
  expect(relay.closeCalls).toBe(1);
});

test("a refused lossy partner channel ends the run after a path failure, even where the relay then opens", async () => {
  const relay = new FakeRelay("wss://a.test/relay", true);
  const { outcome, webRtc } = race("acceptor", [relay]);
  webRtc.pathFails();
  await settle();
  const cause = { kind: "partner-channel-not-reliable" } as const;
  const refusal = markFailureCause(
    new ConnectionError(failureCauseSentence(cause), "protocol"),
    cause,
  );
  webRtc.fails(refusal);
  relay.open();
  await expect(outcome).rejects.toBe(refusal);
  expect(failureCauseOf(refusal)).toEqual(cause);
  expect(relay.closeCalls).toBe(1);
});

test("a refusal over replaced secrets ends the run after a path failure", async () => {
  const relay = new FakeRelay("wss://a.test/relay", true);
  const { outcome, webRtc } = race("acceptor", [relay]);
  webRtc.pathFails();
  await settle();
  const refusal = new StoredSecretsReplacedError();
  webRtc.fails(refusal);
  await expect(outcome).rejects.toBe(refusal);
  expect(relay.closeCalls).toBe(1);
});

test("both budgets expiring together fail with the WebRTC failure and log each relay's refusal", async () => {
  const lines = captureLines(logLibrary.levels.INFO);
  const a = new FakeRelay("wss://a.test/relay");
  const b = new FakeRelay("wss://b.test/relay", true);
  const { outcome, webRtc } = race("inviter", [a, b]);
  webRtc.pathFails();
  const webRtcFailure = new ConnectionError(
    "channel did not open",
    "transport",
  );
  webRtc.fails(webRtcFailure);
  a.fail("relay a refused");
  b.fail("relay b refused");
  await expect(outcome).rejects.toBe(webRtcFailure);
  expect(lines.some((line) => line.includes("relay a refused"))).toBe(true);
  expect(lines.some((line) => line.includes("relay b refused"))).toBe(true);
});

test("a relay's address and the WebRTC failure are logged escaped", async () => {
  const lines = captureLines(logLibrary.levels.DEBUG);
  const url = "wss://a.test/relay\u001b[2J";
  const relay = new FakeRelay(url);
  const { outcome, webRtc } = race("inviter", [relay]);
  webRtc.pathFails();
  webRtc.fails(new ConnectionError("no channel\u001b[2J", "transport"));
  await settle();
  relay.fail("refused");
  await expect(outcome).rejects.toMatchObject({ kind: "transport" });
  expect(
    lines.some((line) =>
      line.includes(
        `the WebSocket relay at ${redactAndSanitizeForDisplay(url)} ended`,
      ),
    ),
  ).toBe(true);
  expect(
    lines.some((line) =>
      line.includes("; the exchange can still start on the WebSocket relay"),
    ),
  ).toBe(true);
  expect(lines.some((line) => line.includes("\u001b"))).toBe(false);
});

test("a relay refusal logged beside a WebRTC failure is followed by the CLI's remedy", () => {
  const cause = { kind: "relay-key-refused", state: "other-key" } as const;
  const refusal = markFailureCause(
    new ConnectionError(failureCauseSentence(cause), "transport"),
    cause,
  );
  const remedy = failureRemedy(refusal);
  expect(remedy).toContain("--replace-relay-key");
  expect(CLI_RELAY_FALLBACK.displayRefusal(refusal)).toBe(
    `${sanitizeErrorForDisplay(refusal)} ${remedy}`,
  );
});

test("a refusal with no remedy is logged as its sanitized sentence alone", () => {
  const refusal = new ConnectionError("relay refused\u001b[2J", "transport");
  expect(failureRemedy(refusal)).toBeUndefined();
  expect(CLI_RELAY_FALLBACK.displayRefusal(refusal)).toBe(
    sanitizeErrorForDisplay(refusal),
  );
});

test("a channel that opens after the relay carried the exchange is closed", async () => {
  const relay = new FakeRelay("wss://a.test/relay", true, true);
  const { outcome, webRtc } = race(
    "inviter",
    [relay],
    fakeWebRtc({ ignoresAbort: true }),
  );
  await outcome;
  webRtc.opens();
  await settle();
  expect(webRtc.connection.closes).toBe(1);
});

const BROKER = {
  host: "broker.test",
  port: 443,
  path: "/",
  key: "peerjs",
  secure: true,
};

test("an empty relay list opens WebRTC alone and dials no relay socket", async () => {
  const socketFactory = vi.fn((): WebSocket => {
    throw new Error("no relay socket may be dialed");
  });
  void openWebRtcWithRelayFallback(
    {
      location: BROKER,
      role: "inviter",
      sharedSecret: "secret",
    },
    [],
    { socketFactory },
  );
  await settle();
  expect(webRtcDials).toHaveLength(1);
  expect(webRtcDials[0]).not.toHaveProperty("onPathFailed");
  expect(webRtcDials[0]).not.toHaveProperty("webSocketRelayListed");
  expect(socketFactory).not.toHaveBeenCalled();
});

/** Open an acceptor's run whose one relay opens after a WebRTC path failure. */
async function openOverRelay(options: {
  idTaken: boolean;
  unanswered?: boolean;
  loadedSecretsStored: () => Promise<boolean>;
}) {
  const relay = new FakeRelay("wss://relay.test/relay", true);
  relay.unanswered = options.unanswered === true;
  relaysToPark.push(relay);
  const opening = openWebRtcWithRelayFallback(
    {
      location: BROKER,
      role: "acceptor",
      sharedSecret: "secret",
      previousSharedSecret: "previous",
      loadedSecretsStored: options.loadedSecretsStored,
    },
    [
      {
        url: relay.url,
        source: "own",
        exchangeId: "exchange",
        relayKey: "0".repeat(64),
        role: "acceptor",
      },
    ],
  );
  opening.catch(() => {});
  await vi.waitFor(() => expect(webRtcDials).toHaveLength(1));
  const dial = webRtcDials[0] as {
    onIdTaken: () => void;
    onPathFailed: (failure: WebRtcPathFailure) => void;
  };
  expect(dial).toHaveProperty("webSocketRelayListed", true);
  if (options.idTaken) dial.onIdTaken();
  dial.onPathFailed("signaling-unreachable");
  relay.open();
  return { opening, relay };
}

test("a relay that opens in a run refused at the coordination server is closed where the key store holds other secrets", async () => {
  const { opening, relay } = await openOverRelay({
    idTaken: true,
    loadedSecretsStored: () => Promise.resolve(false),
  });
  await expect(opening).rejects.toBeInstanceOf(StoredSecretsReplacedError);
  expect(relay.connection.closes).toBe(1);
});

test("a relay that opens in a run refused at the coordination server carries the exchange where the key store holds the same secrets", async () => {
  const { opening, relay } = await openOverRelay({
    idTaken: true,
    loadedSecretsStored: () => Promise.resolve(true),
  });
  expect(await opening).toBe(relay.connection);
  expect(relay.connection.closes).toBe(0);
});

test("a relay that opens in a run never refused carries the exchange with no read of the key store", async () => {
  const loadedSecretsStored = vi.fn(() => Promise.resolve(false));
  const { opening, relay } = await openOverRelay({
    idTaken: false,
    loadedSecretsStored,
  });
  expect(await opening).toBe(relay.connection);
  expect(loadedSecretsStored).not.toHaveBeenCalled();
});

test("a relay that opens after a partner there did not answer is closed where another run replaced the secrets", async () => {
  const { opening, relay } = await openOverRelay({
    idTaken: false,
    unanswered: true,
    loadedSecretsStored: () => Promise.resolve(false),
  });
  await expect(opening).rejects.toBeInstanceOf(
    SecretsReplacedWhileWaitingError,
  );
  expect(relay.connection.closes).toBe(1);
});

/** A socket the test drives in place of the relay's. */
class DrivenSocket extends EventTarget {
  binaryType = "blob";
  readyState = 0;
  bufferedAmount = 0;
  readonly closeCodes: Array<number | undefined> = [];
  send = (_data?: unknown): void => {};
  close(code?: number): void {
    this.readyState = 3;
    this.closeCodes.push(code);
  }
  pair(): void {
    this.opens();
    this.paired();
  }
  opens(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  paired(): void {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify({ type: "paired" }) }),
    );
  }
}

/** An acceptor's run whose relay paired it with a partner that never starts,
 * its store then answering `stored` before each further dial. */
async function runWithUnansweredPairing(
  stored: () => Promise<boolean>,
  rendezvousTimeoutMs?: number,
) {
  const sockets: Array<DrivenSocket> = [];
  const loadedSecretsStored = vi.fn(stored);
  const interrupt = new AbortController();
  const opening = openWebRtcWithRelayFallback(
    {
      location: BROKER,
      role: "acceptor",
      sharedSecret: "secret",
      signal: interrupt.signal,
      channelOpenTimeoutMs: 20,
      ...(rendezvousTimeoutMs !== undefined && { rendezvousTimeoutMs }),
      loadedSecretsStored,
    },
    [
      {
        url: "wss://relay.test/relay",
        source: "own",
        exchangeId: "exchange",
        relayKey: "0".repeat(64),
        role: "acceptor",
      },
    ],
    {
      redialIntervalMs: 5,
      socketFactory: () => {
        const socket = new DrivenSocket();
        sockets.push(socket);
        return socket as unknown as WebSocket;
      },
    },
  );
  opening.catch(() => {});
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const dial = webRtcDials[0] as {
    onPathFailed: (failure: WebRtcPathFailure) => void;
  };
  dial.onPathFailed("channel-not-opened");
  expect(loadedSecretsStored).not.toHaveBeenCalled();
  sockets[0].pair();
  return { opening, sockets, loadedSecretsStored, interrupt };
}

test("a run whose relay partner did not answer dials again while its key store holds the secrets it loaded", async () => {
  const { opening, sockets, loadedSecretsStored, interrupt } =
    await runWithUnansweredPairing(() => Promise.resolve(true));
  await vi.waitFor(() => expect(sockets).toHaveLength(2));
  expect(loadedSecretsStored).toHaveBeenCalledTimes(1);
  expect(sockets[0].closeCodes).toEqual([4000]);
  interrupt.abort();
  await expect(opening).rejects.toMatchObject({ kind: "closed" });
});

test("a run whose relay partner did not answer ends, dialing nothing more, once another run has replaced its secrets", async () => {
  const { opening, sockets } = await runWithUnansweredPairing(() =>
    Promise.resolve(false),
  );
  const failure = await opening.catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(SecretsReplacedWhileWaitingError);
  expect((failure as Error).message).not.toContain("coordination server");
  expect(webRtcDials[0]).toMatchObject({ signal: { aborted: true } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(sockets).toHaveLength(1);
});

test("a run whose key store fails one read after its relay partner did not answer reads it again, then dials", async () => {
  let reads = 0;
  const { opening, sockets, loadedSecretsStored, interrupt } =
    await runWithUnansweredPairing(() => {
      reads += 1;
      return reads === 1
        ? Promise.reject(new UsageError("the key store did not answer"))
        : Promise.resolve(true);
    });
  await vi.waitFor(() => expect(sockets).toHaveLength(2), 10_000);
  expect(loadedSecretsStored).toHaveBeenCalledTimes(2);
  interrupt.abort();
  await expect(opening).rejects.toMatchObject({ kind: "closed" });
}, 30_000);

test("a run whose key store is never readable again ends with that read's own failure, not the WebRTC one, and dials nothing more", async () => {
  const unread = new UsageError("the key store did not answer");
  const { opening, sockets, loadedSecretsStored } =
    await runWithUnansweredPairing(() => Promise.reject(unread), 2_000);
  webRtcRejects[0](new ConnectionError("channel did not open", "transport"));
  await expect(opening).rejects.toBe(unread);
  expect(loadedSecretsStored.mock.calls.length).toBeGreaterThan(1);
  expect(sockets).toHaveLength(1);
}, 30_000);

/** An acceptor holding a previous secret, dialing one relay under each: the
 * first pairs it with a partner that never starts, and the second then closes
 * its socket with a code that is dialed again on. */
async function runWithTwoDials(
  stored: () => Promise<boolean>,
  rendezvousTimeoutMs?: number,
) {
  const sockets: Array<{ socket: DrivenSocket; exchangeId: string }> = [];
  const loadedSecretsStored = vi.fn(stored);
  const interrupt = new AbortController();
  const opening = openWebRtcWithRelayFallback(
    {
      location: BROKER,
      role: "acceptor",
      sharedSecret: "secret",
      previousSharedSecret: "previous",
      signal: interrupt.signal,
      channelOpenTimeoutMs: 20,
      ...(rendezvousTimeoutMs !== undefined && { rendezvousTimeoutMs }),
      loadedSecretsStored,
    },
    ["current", "previous"].map((exchangeId) => ({
      url: "wss://relay.test/relay",
      source: "own" as const,
      exchangeId,
      relayKey: "0".repeat(64),
      role: "acceptor" as const,
    })),
    {
      redialIntervalMs: 5,
      socketFactory: () => {
        const socket = new DrivenSocket();
        const entry = { socket, exchangeId: "" };
        socket.send = (data?: unknown) => {
          const frame = JSON.parse(String(data)) as { exchangeId?: string };
          if (frame.exchangeId !== undefined)
            entry.exchangeId = frame.exchangeId;
        };
        sockets.push(entry);
        return socket as unknown as WebSocket;
      },
    },
  );
  opening.catch(() => {});
  await vi.waitFor(() => expect(sockets).toHaveLength(2));
  const dialsUnder = (exchangeId: string) =>
    sockets.filter((entry) => entry.exchangeId === exchangeId);
  for (const { socket } of sockets) socket.opens();
  /** Close the newest socket under the previous secret as the relay does when it restarts. */
  const closePrevious = () =>
    dialsUnder("previous")
      .at(-1)
      ?.socket.dispatchEvent(new CloseEvent("close", { code: 1012 }));
  const pathFails = () =>
    (
      webRtcDials[0] as {
        onPathFailed: (failure: WebRtcPathFailure) => void;
      }
    ).onPathFailed("channel-not-opened");
  return {
    opening,
    sockets,
    dialsUnder,
    closePrevious,
    pathFails,
    loadedSecretsStored,
    interrupt,
  };
}

test("a dial before any partner went unanswered reads no key store, and one after reads it whichever secret it is under", async () => {
  const run = await runWithTwoDials(() => Promise.resolve(true));
  run.closePrevious();
  await vi.waitFor(() => expect(run.sockets).toHaveLength(3));
  expect(run.loadedSecretsStored).not.toHaveBeenCalled();
  run.sockets[2].socket.opens();
  run.pathFails();
  run.dialsUnder("current")[0].socket.paired();
  await vi.waitFor(() => expect(run.sockets).toHaveLength(4));
  expect(run.loadedSecretsStored).toHaveBeenCalledTimes(1);
  run.closePrevious();
  await vi.waitFor(() => expect(run.sockets).toHaveLength(5));
  expect(run.loadedSecretsStored).toHaveBeenCalledTimes(2);
  run.interrupt.abort();
  await expect(run.opening).rejects.toMatchObject({ kind: "closed" });
});

test("once a partner went unanswered under one secret, a store that cannot be read holds back the dial under the other too", async () => {
  const unread = new UsageError("the key store did not answer");
  const run = await runWithTwoDials(() => Promise.reject(unread), 2_000);
  run.pathFails();
  webRtcRejects[0](new ConnectionError("channel did not open", "transport"));
  run.dialsUnder("current")[0].socket.paired();
  await vi.waitFor(() => expect(run.loadedSecretsStored).toHaveBeenCalled());
  run.closePrevious();
  await expect(run.opening).rejects.toBe(unread);
  expect(run.sockets).toHaveLength(2);
}, 30_000);

test("once a partner went unanswered under one secret, secrets another run replaced end the run before the dial under the other", async () => {
  let reads = 0;
  const run = await runWithTwoDials(() => {
    reads += 1;
    return Promise.resolve(reads === 1);
  });
  run.pathFails();
  run.dialsUnder("current")[0].socket.paired();
  await vi.waitFor(() => expect(run.sockets).toHaveLength(3));
  run.closePrevious();
  await expect(run.opening).rejects.toBeInstanceOf(
    SecretsReplacedWhileWaitingError,
  );
  expect(run.sockets).toHaveLength(3);
});

test("a relay that opens after a partner there did not answer is closed where the key store cannot be read", async () => {
  const unread = new UsageError("the key store did not answer");
  const { opening, relay } = await openOverRelay({
    idTaken: false,
    unanswered: true,
    loadedSecretsStored: () => Promise.reject(unread),
  });
  await expect(opening).rejects.toBe(unread);
  expect(relay.connection.closes).toBe(1);
});

test("a listed relay is dialed as the WebRTC rendezvous starts", async () => {
  const dialed: string[] = [];
  const socketFactory = vi.fn((url: string): WebSocket => {
    dialed.push(url);
    const socket = new EventTarget() as unknown as WebSocket;
    Object.assign(socket, { readyState: 0, close: () => {}, send: () => {} });
    return socket;
  });
  const interrupt = new AbortController();
  const opening = openWebRtcWithRelayFallback(
    {
      location: BROKER,
      role: "acceptor",
      sharedSecret: "secret",
      signal: interrupt.signal,
    },
    [
      {
        url: "wss://relay.test/relay",
        source: "own",
        exchangeId: "exchange",
        relayKey: "0".repeat(64),
        role: "acceptor",
      },
    ],
    { socketFactory },
  );
  opening.catch(() => {});
  await vi.waitFor(() => expect(dialed).toEqual(["wss://relay.test/relay"]));
  expect(webRtcDials).toHaveLength(1);
  expect(webRtcDials[0]).toHaveProperty("onPathFailed");
  interrupt.abort();
  await expect(opening).rejects.toMatchObject({ kind: "closed" });
});

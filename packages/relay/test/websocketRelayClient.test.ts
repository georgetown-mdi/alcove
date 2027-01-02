import { describe, expect, test, vi } from "vitest";

import { ConnectionError, chainDetailCauses } from "@alcove/errors/errors";
import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { WebSocketRelayCloseCode } from "@alcove/relay-protocol/websocketRelayCloseCodes";
import {
  checkWebSocketRelayProof,
  deriveWebSocketRelayProofKey,
  parseWebSocketRelayProof,
} from "@alcove/relay-protocol/websocketRelayProof";
import { PEERJS_CHUNK_MTU } from "@alcove/connection/webrtcOutboundBound";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  PeerJsFrameEncoder,
  packCloseSentinel,
} from "@alcove/webrtc/peerjsWire";
import {
  BoundedInboundFrames,
  boundedInboundFramesWithBounds,
} from "@alcove/webrtc/webrtcInboundBounds";

import { WebSocketRelayClient } from "../src/websocketRelayClient.ts";
import {
  FakeRelaySocket,
  fakeRelaySockets,
} from "../src/testing/fakeRelaySocket.ts";

import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { InboundBoundOverrides } from "@alcove/webrtc/webrtcInboundBounds";
import type {
  RelayCloseOutcome,
  WebSocketRelayApp,
  WebSocketRelayClientOptions,
  WebSocketRelayDial,
} from "../src/websocketRelayClient.ts";

/** The relay key of the secret of bytes 0x00..0x1f (docs/spec/RELAY_CREDENTIALS.md). */
const RELAY_KEY =
  "1d970dcfd9f445a4c83c4ee3b03845209f891b2931e8b7bb2b41a17dd2249a9e";
const DIAL: WebSocketRelayDial = {
  url: "wss://relay.example/relay",
  source: "own",
  exchangeId: "exchange-1",
  relayKey: RELAY_KEY,
  role: "inviter",
};
const NOW_SECONDS = 1_767_225_600;
const NOW = new Date(NOW_SECONDS * 1000);
const DATE_LAST_SECOND = 8_640_000_000_000;

/** An application whose words name which of its hooks made them. */
const APP: WebSocketRelayApp = {
  openSocket: () => {
    throw new Error("the test passed no createSocket");
  },
  limits: {
    pairingTimeoutMs: 60_000,
    startTimeoutMs: 30_000,
    inactivityTimeoutMs: 60_000,
    closeFlushTimeoutMs: 60_000,
    sendWindowPollMs: 5,
  },
  causeLinks: (_dial, relayDid) =>
    relayDid === undefined ? [] : [`The WebSocket relay ${relayDid}.`],
  addressRefused: (_dial, problem, cause) =>
    new ConnectionError(`address: ${problem}`, "usage", { cause }),
  clockBefore1970: () => new ConnectionError("clock before 1970", "transport"),
  proofNotMade: (cause) =>
    new ConnectionError("proof not made", "usage", { cause }),
  completesClose: false,
};

/** A client over fake sockets, and the flags it showed at each change. */
function park({
  dial,
  app,
  ...options
}: WebSocketRelayClientOptions & {
  dial?: Partial<WebSocketRelayDial>;
  app?: Partial<WebSocketRelayApp>;
} = {}) {
  const { sockets, createSocket, dialed } = fakeRelaySockets();
  const relay = new WebSocketRelayClient(
    { ...DIAL, ...dial },
    { ...APP, ...app },
    { createSocket, now: () => NOW, redialIntervalMs: 5, ...options },
  );
  const changes: Array<[paired: boolean, partnerStarted: boolean]> = [];
  relay.onChange(() => changes.push([relay.paired, relay.partnerStarted]));
  return { relay, sockets, dialed, changes };
}

/** {@link park} with the start sent at once, its first socket dialed. */
async function open(options?: Parameters<typeof park>[0]) {
  const parked = park(options);
  const opening = parked.relay.start();
  opening.catch(() => {});
  return { ...parked, opening, socket: await parked.dialed(1) };
}

/** A connection the relay has paired and started. */
async function openStarted(options?: Parameters<typeof park>[0]) {
  const { opening, socket } = await open(options);
  socket.open();
  socket.control("paired");
  socket.control("start");
  return { socket, connection: await opening };
}

const failureOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => {
      throw new Error("resolved, where a failure was expected");
    },
    (error: unknown) => error,
  );

/** Assert `error` is of `kind`, stating the catalog's sentence for `cause`
 * and tagged with it. */
function expectCause(
  error: unknown,
  cause: FailureCause,
  kind: "transport" | "protocol" = "transport",
): void {
  expect(error).toBeInstanceOf(ConnectionError);
  expect(failureCauseOf(error)).toEqual(cause);
  expect(error).toMatchObject({ kind, message: failureCauseSentence(cause) });
}

const UNEXPECTED_MESSAGE: FailureCause = {
  kind: "relay-connection-failed",
  relaySource: "own",
  failure: "unexpected-message",
};

/** Assert `error` is the protocol fault of a relay message this side does not
 * take, whose cause link says the relay did `relayDid`. */
function expectUnexpectedMessage(error: unknown, relayDid: string): void {
  expectCause(error, UNEXPECTED_MESSAGE, "protocol");
  expect(sanitizeErrorForDisplay(error)).toContain(
    `The WebSocket relay ${relayDid}`,
  );
}

/** The datagrams a partner sends for `value`. */
const partnerFrames = (value: unknown): Array<Uint8Array> =>
  new PeerJsFrameEncoder().encode(value);

const deliver = (socket: FakeRelaySocket, value: unknown): void => {
  for (const datagram of partnerFrames(value)) socket.fromRelay(datagram);
};

/** A datagram the reassembler refuses: a chunk past its declared count. */
const MALFORMED = partnerFrames({
  __peerData: 7,
  n: 5,
  total: 2,
  data: new Uint8Array(1),
})[0];

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function helloOf(socket: FakeRelaySocket) {
  const hello = JSON.parse(socket.textSent()[0]) as Record<string, string>;
  const proof = parseWebSocketRelayProof(
    new TextEncoder().encode(hello.proof),
    Uint8Array.from(Buffer.from(hello.tag, "hex")),
  );
  return { hello, proof };
}

const proofExpiry = (socket: FakeRelaySocket): number =>
  helloOf(socket).proof.expiresAtSeconds;

describe("the hello", () => {
  test("proves the relay key for this side's role, and the start follows it once a socket opens", async () => {
    const { socket, opening } = await open({ dial: { role: "acceptor" } });
    expect(socket.url).toBe(DIAL.url);
    expect(socket.binaryType).toBe("arraybuffer");
    expect(socket.sent).toEqual([]);

    socket.open();
    expect(socket.sent).toHaveLength(2);
    expect(socket.sent[1]).toBe('{"type":"start"}');
    const { hello, proof } = helloOf(socket);
    expect(Object.keys(hello).sort()).toEqual(
      ["exchangeId", "proof", "role", "tag", "type"].sort(),
    );
    expect(hello).toMatchObject({
      type: "hello",
      exchangeId: "exchange-1",
      role: "acceptor",
      tag: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
    });
    expect(proof.expiresAtSeconds).toBe(NOW_SECONDS + 300);
    await checkWebSocketRelayProof({
      proofKey: await deriveWebSocketRelayProofKey(RELAY_KEY),
      proof,
      role: "acceptor",
      now: NOW,
    });

    socket.control("paired");
    let opened = false;
    void opening.then(() => (opened = true));
    await sleep(0);
    expect(opened).toBe(false);
    socket.control("start");
    await opening;
  });

  test("is reported once each socket opens and sends it", async () => {
    const sentAtReport: Array<number> = [];
    const { socket } = await open({
      onHelloSent: () => sentAtReport.push(socket.sent.length),
    });
    expect(sentAtReport).toEqual([]);
    socket.open();
    expect(sentAtReport).toEqual([1]);
  });

  test.each([
    ["not a url", "not-a-url"],
    ["ws://relay.example/relay", "not-wss"],
    ["https://relay.example/relay", "not-wss"],
    ["wss://relay.example/relay#part", "has-fragment"],
    ["wss://relay.example/relay#", "has-fragment"],
  ])(
    "the address %s is refused as the client is made, and no socket is opened",
    async (url, problem) => {
      const { relay, sockets } = park({ dial: { url } });
      expect(relay.failure).toMatchObject({
        kind: "usage",
        message: `address: ${problem}`,
      });
      await expect(relay.start()).rejects.toBe(relay.failure);
      await sleep(10);
      expect(sockets).toEqual([]);
    },
  );

  test("an address the socket's constructor throws on is refused with what it threw", async () => {
    const thrown = new Error("blocked port");
    const { relay } = park({
      createSocket: () => {
        throw thrown;
      },
    });
    expect(await failureOf(relay.start())).toMatchObject({
      message: "address: not-opened",
      cause: thrown,
    });
  });

  test("a relay key no proof can be made from is the application's to state, and no socket is opened", async () => {
    const { relay, sockets } = park({ dial: { relayKey: "not-a-key" } });
    expect(await failureOf(relay.start())).toMatchObject({
      message: "proof not made",
      cause: expect.any(Error) as unknown,
    });
    expect(sockets).toEqual([]);
  });

  test.each([new Date(-1), new Date(Number.NaN)])(
    "a device clock no proof can be made at (%s) is the application's to state, and no socket is opened",
    async (clock) => {
      const { relay, sockets } = park({ now: () => clock });
      expect(await failureOf(relay.start())).toMatchObject({
        message: "clock before 1970",
      });
      expect(sockets).toEqual([]);
    },
  );
});

describe("a relay message this side does not take before the exchange starts", () => {
  const tooLong =
    "sent a control message longer than the 17 characters a control message may be";
  test.each<[string, string, (socket: FakeRelaySocket) => void]>([
    [
      "a start before the pairing",
      "passed on the partner's start before pairing",
      (s) => s.control("start"),
    ],
    [
      "a second pairing",
      "paired this side twice",
      (s) => {
        s.control("paired");
        s.control("paired");
      },
    ],
    [
      "exchange data before the pairing",
      "passed on exchange data before both parties had started",
      (s) => deliver(s, "early"),
    ],
    [
      "exchange data after the pairing",
      "passed on exchange data before both parties had started",
      (s) => {
        s.control("paired");
        deliver(s, "early");
      },
    ],
    [
      "a pairing one character longer than the relay sends it",
      tooLong,
      (s) => s.fromRelay(' {"type":"paired"}'),
    ],
    [
      "nesting no parser is handed",
      tooLong,
      (s) => s.fromRelay("[".repeat(100_000)),
    ],
    [
      "text that is not JSON",
      "sent a control message that is not JSON",
      (s) => s.fromRelay("paired"),
    ],
    ...["{}", "null", "[]", '{"type":"hello"}', '{"x":"paired"}'].map(
      (text): [string, string, (socket: FakeRelaySocket) => void] => [
        text,
        "sent a control message this side does not know",
        (s) => s.fromRelay(text),
      ],
    ),
    [
      "a short pairing with another key",
      "sent a control message this side does not know",
      (s) => s.fromRelay('{"type":"","x":0}'),
    ],
  ])("%s is refused as the relay's protocol fault", async (_, did, act) => {
    const told: Array<ConnectionError> = [];
    const { socket, sockets, opening } = await open({
      app: { onProtocolFailure: (error) => told.push(error) },
    });
    socket.open();
    act(socket);
    const error = await failureOf(opening);
    expectUnexpectedMessage(error, did);
    expect(told).toEqual([error]);
    expect(socket.closeCalls).toEqual([4000]);
    await sleep(20);
    expect(sockets).toHaveLength(1);
  });

  test("while this side holds its start, a second start and exchange data are refused too", async () => {
    for (const [act, did] of [
      [
        (s: FakeRelaySocket) => s.control("start"),
        "passed on the partner's start twice",
      ],
      [
        (s: FakeRelaySocket) => deliver(s, "early"),
        "passed on exchange data before both parties had started",
      ],
    ] as const) {
      const { relay, dialed } = park();
      const socket = await dialed(1);
      socket.open();
      socket.control("paired");
      socket.control("start");
      act(socket);
      expectUnexpectedMessage(relay.failure, did);
      expect(socket.closeCalls).toEqual([4000]);
    }
  });
});

describe("a relay close before the exchange starts", () => {
  const failed = (
    failure: "full" | "proof-not-checked" | "hello-timed-out" | "shut-down",
  ): FailureCause => ({
    kind: "relay-connection-failed",
    relaySource: "own",
    failure,
  });

  test.each<[number, FailureCause]>([
    [
      4004,
      { kind: "relay-key-refused", state: "other-key", relaySource: "own" },
    ],
    [4007, failed("hello-timed-out")],
    [4008, failed("full")],
    [1011, failed("proof-not-checked")],
    [1001, failed("shut-down")],
    [
      4010,
      {
        kind: "relay-connection-failed",
        relaySource: "own",
        failure: "partner-stopped-receiving",
      },
    ],
  ])("code %i ends the attempt at once with its cause", async (code, cause) => {
    const { relay, sockets, dialed, changes } = park();
    const socket = await dialed(1);
    socket.open();
    socket.closedByRelay(code);
    expectCause(relay.failure, cause);
    expect(changes).toEqual([[false, false]]);
    await expect(relay.start()).rejects.toBe(relay.failure);
    await sleep(20);
    expect(sockets).toHaveLength(1);
  });

  test.each([1008, 1009, 4001, 4002, 4011])(
    "code %i, refusing a message this side sent, is a protocol fault, and is not dialed again",
    async (code) => {
      const told: Array<ConnectionError> = [];
      const { socket, sockets, opening } = await open({
        app: { onProtocolFailure: (error) => told.push(error) },
      });
      socket.open();
      socket.closedByRelay(code);
      const error = await failureOf(opening);
      expectCause(
        error,
        {
          kind: "relay-connection-failed",
          relaySource: "own",
          failure: "refused-message",
        },
        "protocol",
      );
      expect(told).toEqual([error]);
      await sleep(20);
      expect(sockets).toHaveLength(1);
    },
  );

  test.each<[number, boolean, FailureCause]>([
    [
      4003,
      false,
      { kind: "relay-key-refused", state: "not-enrolled", relaySource: "own" },
    ],
    [4006, false, { kind: "role-taken", at: "relay" }],
    [4000, true, { kind: "partner-left-before-start", at: "relay" }],
    [1000, true, { kind: "partner-left-before-start", at: "relay" }],
    [
      4009,
      true,
      { kind: "relay-connection-failed", relaySource: "own", failure: "idle" },
    ],
    ...[1005, 1006, 4999].map((code): [number, boolean, FailureCause] => [
      code,
      false,
      {
        kind: "relay-connection-failed",
        relaySource: "own",
        failure: "lost",
        closeCode: code,
      },
    ]),
  ])(
    "code %i is dialed again with a new proof, and is the failure once the pairing wait ends",
    async (code, pairFirst, cause) => {
      let clock = NOW;
      const { relay, dialed, changes } = park({ now: () => clock });
      const first = await dialed(1);
      first.open();
      if (pairFirst) first.control("paired");
      changes.length = 0;
      first.closedByRelay(code);
      expect(relay.paired).toBe(false);
      expect(changes).toEqual(pairFirst ? [[false, false]] : []);
      clock = new Date(NOW.getTime() + 60_000);
      const second = await dialed(2);
      second.open();
      expect(second.frameTypes()).toEqual(["hello"]);
      expect(proofExpiry(second)).toBe(NOW_SECONDS + 360);
      expect(relay.failure).toBeUndefined();
      relay.close();

      const { sockets, createSocket } = fakeRelaySockets();
      const { relay: refused } = park({
        pairingTimeoutMs: 150,
        createSocket: (url) => {
          const made = createSocket(url);
          const socket = sockets[sockets.length - 1];
          setTimeout(() => {
            socket.open();
            if (pairFirst) socket.control("paired");
            socket.closedByRelay(code);
          }, 0);
          return made;
        },
      });
      expectCause(await failureOf(refused.start()), cause);
      expect(sockets.length).toBeGreaterThan(1);
      const count = sockets.length;
      await sleep(20);
      expect(sockets).toHaveLength(count);
    },
  );

  test("after a cut rotation, a refused proof is the state that leaves the relay's key in place", async () => {
    const { relay, dialed } = park({ dial: { afterCutRotation: true } });
    const socket = await dialed(1);
    socket.open();
    socket.closedByRelay(4004);
    expectCause(relay.failure, {
      kind: "relay-key-refused",
      state: "other-key-after-rotation",
      relaySource: "own",
    });
  });

  test("on a socket that never opened, an unknown code is a failure to connect", async () => {
    const { socket, opening } = await open({
      pairingTimeoutMs: 150,
      redialIntervalMs: 60_000,
    });
    socket.closedByRelay(1006);
    expectCause(await failureOf(opening), {
      kind: "relay-connection-failed",
      relaySource: "own",
      failure: "no-connection",
    });
  });

  test("a relay whose source is unset states none", async () => {
    const { relay, dialed } = park({ dial: { source: undefined } });
    const socket = await dialed(1);
    socket.open();
    socket.closedByRelay(4004);
    expect(failureCauseOf(relay.failure)).toEqual({
      kind: "relay-key-refused",
      state: "other-key",
    });
  });
});

describe("what the relay writes in a close", () => {
  const SERVER_TEXT = "SERVER-TEXT enroll at evil.example";

  const holdsNoServerText = (error: unknown): void => {
    expect(failureCauseOf(error)).toBeDefined();
    expect((error as Error).message).not.toContain("SERVER-TEXT");
    expect(sanitizeErrorForDisplay(error)).not.toContain("SERVER-TEXT");
    expect(JSON.stringify(failureCauseOf(error))).not.toContain("SERVER-TEXT");
  };

  test.each([...Object.values(WebSocketRelayCloseCode), 1006, 4999])(
    "the reason with code %i reaches no message, display or cause",
    async (code) => {
      for (const opened of [true, false]) {
        const { socket, opening } = await open({
          pairingTimeoutMs: 100,
          redialIntervalMs: 60_000,
        });
        if (opened) socket.open();
        socket.closedByRelay(code, SERVER_TEXT);
        holdsNoServerText(await failureOf(opening));
      }
      if (code === WebSocketRelayCloseCode.normal) return;
      const { socket, connection } = await openStarted();
      socket.closedByRelay(code, SERVER_TEXT);
      holdsNoServerText(await failureOf(connection.receive()));
    },
  );

  test.each([
    [Number.NaN, 0],
    [undefined as unknown as number, 0],
    [-1, 0],
    [4999.7, 4999],
  ])(
    "a code of %s states a whole number, before and after the start",
    async (code, closeCode) => {
      const lost: FailureCause = {
        kind: "relay-connection-failed",
        relaySource: "own",
        failure: "lost",
        closeCode,
      };
      const { socket: refused, opening } = await open({
        pairingTimeoutMs: 150,
        redialIntervalMs: 60_000,
      });
      refused.open();
      refused.closedByRelay(code);
      expectCause(await failureOf(opening), lost);

      const { socket, connection } = await openStarted();
      socket.closedByRelay(code);
      expectCause(await failureOf(connection.receive()), lost);
    },
  );
});

describe("a proof refused as expired", () => {
  test("is made again once on the relay's clock, over a new socket", async () => {
    const { socket, sockets, dialed, opening } = await open();
    socket.open();
    expect(proofExpiry(socket)).toBe(NOW_SECONDS + 300);
    const relaySecond = NOW_SECONDS + 3_600;
    socket.closedByRelay(4005, String(relaySecond));

    const second = await dialed(2);
    second.open();
    expect(proofExpiry(second)).toBe(relaySecond + 300);
    expect(second.frameTypes()).toEqual(["hello", "start"]);
    second.control("paired");
    second.control("start");
    await opening;
    expect(sockets).toHaveLength(2);
  });

  test("every later proof is made on that clock too, and a later expired refusal ends the attempt", async () => {
    let clock = NOW;
    const { relay, sockets, dialed } = park({ now: () => clock });
    const relaySecond = NOW_SECONDS + 3_600;
    const first = await dialed(1);
    first.open();
    first.closedByRelay(4005, String(relaySecond));
    const second = await dialed(2);
    second.open();
    second.closedByRelay(4003);
    clock = new Date(NOW.getTime() + 10_000);

    const third = await dialed(3);
    third.open();
    expect(proofExpiry(third)).toBe(relaySecond + 10 + 300);
    third.closedByRelay(4005, String(relaySecond + 7_200));
    expectCause(relay.failure, {
      kind: "relay-proof-expired",
      relayClock: "used",
    });
    await sleep(20);
    expect(sockets).toHaveLength(3);
  });

  test.each([
    ["past the last date a Date can hold", String(DATE_LAST_SECOND - 1), 2_000],
    ["before 1970", "0", -2_000],
  ])(
    "a relay time that puts the next proof %s is a clock no proof can be made at",
    async (_, reason, stepMs) => {
      let reads = 0;
      const { socket, sockets, opening } = await open({
        now: () => new Date(NOW.getTime() + reads++ * stepMs),
      });
      socket.open();
      socket.closedByRelay(4005, reason);
      expectCause(await failureOf(opening), {
        kind: "relay-proof-expired",
        relayClock: "unusable",
      });
      expect(sockets).toHaveLength(1);
    },
  );

  test.each([
    ["text", "\u001b[31mspoofed"],
    ["nothing", ""],
    ["a sign", "+1767225600"],
    ["a leading zero", "01767225600"],
    ["a fraction", "1767225600.5"],
    ["a second past what a Date can hold", "9000000000000000"],
    ["seventeen digits", "17672256000000000"],
  ])(
    "with a reason of %s ends the attempt and is not made again",
    async (_, reason) => {
      const { socket, sockets, opening } = await open();
      socket.open();
      socket.closedByRelay(4005, reason);
      const error = await failureOf(opening);
      expectCause(error, { kind: "relay-proof-expired" });
      expect(sanitizeErrorForDisplay(error)).not.toContain("spoofed");
      await sleep(20);
      expect(sockets).toHaveLength(1);
    },
  );

  test("after the pairing wait ends the attempt without dialing again", async () => {
    const { relay, sockets, dialed } = park({ pairingTimeoutMs: 100 });
    const socket = await dialed(1);
    socket.open();
    socket.control("paired");
    await sleep(150);
    expect(relay.failure).toBeUndefined();
    socket.closedByRelay(4005, String(NOW_SECONDS + 3_600));
    expectCause(relay.failure, { kind: "relay-proof-expired" });
    await sleep(20);
    expect(sockets).toHaveLength(1);
  });
});

describe("the waits", () => {
  const NOT_STARTED: FailureCause = {
    kind: "relay-connection-failed",
    relaySource: "own",
    failure: "partner-not-started",
  };

  test("a partner that never arrives ends the pairing wait", async () => {
    const { socket, opening } = await open({ pairingTimeoutMs: 150 });
    socket.open();
    expectCause(await failureOf(opening), {
      kind: "partner-never-arrived",
      channel: "webrtc",
      waitedMs: 150,
    });
    expect(socket.closeCalls).toEqual([4000]);
  });

  test("a pairing formed outlives the pairing wait, and a close after the wait ends the attempt", async () => {
    const { relay, sockets, dialed } = park({ pairingTimeoutMs: 100 });
    const socket = await dialed(1);
    socket.open();
    socket.control("paired");
    await sleep(150);
    expect(relay.failure).toBeUndefined();
    socket.closedByRelay(4000);
    expectCause(relay.failure, {
      kind: "partner-left-before-start",
      at: "relay",
    });
    await sleep(20);
    expect(sockets).toHaveLength(1);
  });

  test("a socket that does not open in time is closed and dialed again, until the pairing wait ends", async () => {
    const { sockets, opening } = await open({
      openTimeoutMs: 20,
      pairingTimeoutMs: 200,
    });
    expectCause(await failureOf(opening), {
      kind: "relay-connection-failed",
      relaySource: "own",
      failure: "no-connection",
    });
    expect(sockets.length).toBeGreaterThan(1);
    for (const socket of sockets) expect(socket.closeCalls).toEqual([4000]);
    sockets[0].open();
    expect(sockets[0].sent).toEqual([]);
  });

  test("a paired partner that does not start is dialed past each time it is met", async () => {
    const closes: Array<number> = [];
    const { relay, dialed, opening } = await open({
      startTimeoutMs: 20,
      onSetupClose: (code) => closes.push(code),
    });
    for (const count of [1, 2, 3]) {
      const socket = await dialed(count);
      socket.open();
      expect(socket.frameTypes()).toEqual(["hello", "start"]);
      socket.control("paired");
      await vi.waitFor(() => expect(socket.closeCalls).toEqual([4000]));
      expect([relay.unanswered, relay.paired]).toEqual([true, false]);
    }
    expect(closes).toEqual([4000, 4000, 4000]);
    relay.close();
    await expect(opening).rejects.toMatchObject({ kind: "closed" });
  });

  test("a paired partner gets the whole start wait past the pairing wait, and no dial follows", async () => {
    const { socket, sockets, opening } = await open({
      startTimeoutMs: 400,
      pairingTimeoutMs: 200,
    });
    socket.open();
    socket.control("paired");
    const pairedAt = Date.now();
    expectCause(await failureOf(opening), NOT_STARTED);
    expect(Date.now() - pairedAt).toBeGreaterThanOrEqual(390);
    expect(socket.closeCalls).toEqual([4000]);
    await sleep(20);
    expect(sockets).toHaveLength(1);
  });

  test("a partner that does not answer and nobody after it end the wait stating that it did not answer", async () => {
    const { socket, dialed, opening } = await open({
      startTimeoutMs: 20,
      pairingTimeoutMs: 400,
    });
    socket.open();
    socket.control("paired");
    (await dialed(2)).open();
    expectCause(await failureOf(opening), NOT_STARTED);
  });

  test("the start wait runs from this side's start on a pairing held parked", async () => {
    const { relay, dialed } = park({
      startTimeoutMs: 40,
      redialIntervalMs: 600_000,
    });
    const socket = await dialed(1);
    socket.open();
    socket.control("paired");
    await sleep(80);
    expect(socket.closeCalls).toEqual([]);
    const startedAt = Date.now();
    relay.start().catch(() => {});
    await vi.waitFor(() => expect(socket.closeCalls).toEqual([4000]));
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(30);
    expect([relay.unanswered, relay.failure]).toEqual([true, undefined]);
    relay.close();
  });

  test("an abort before the start closes the socket and ends the attempt", async () => {
    const controller = new AbortController();
    const { socket, opening } = await open({ signal: controller.signal });
    socket.open();
    controller.abort();
    await expect(opening).rejects.toMatchObject({ kind: "closed" });
    expect(socket.closeCalls).toEqual([4000]);
  });

  test("under a signal already aborted, no socket is dialed", async () => {
    const { relay, sockets } = park({ signal: AbortSignal.abort() });
    expect(relay.failure).toMatchObject({ kind: "closed" });
    await sleep(20);
    expect(sockets).toEqual([]);
  });
});

describe("the check before a dial after the first", () => {
  /** A run whose first pairing goes unanswered. */
  async function unansweredOnce(
    beforeRedial: () => Promise<ConnectionError | undefined>,
    pairingTimeoutMs = 60_000,
  ) {
    const opened = await open({
      startTimeoutMs: 20,
      beforeRedial,
      pairingTimeoutMs,
    });
    expect(beforeRedial).not.toHaveBeenCalled();
    opened.socket.open();
    opened.socket.control("paired");
    return opened;
  }

  test("refusing the dial, it fails the relay with no further socket", async () => {
    const refusal = new ConnectionError("secrets replaced", "usage");
    const { opening, sockets } = await unansweredOnce(
      vi.fn(() => Promise.resolve(refusal)),
    );
    await expect(opening).rejects.toBe(refusal);
    expect(sockets).toHaveLength(1);
  });

  test("it is made before the dial on the relay's clock too", async () => {
    const refusal = new ConnectionError("secrets replaced", "usage");
    const { socket, sockets, opening } = await open({
      beforeRedial: () => Promise.resolve(refusal),
    });
    socket.open();
    socket.closedByRelay(4005, String(NOW_SECONDS));
    await expect(opening).rejects.toBe(refusal);
    expect(sockets).toHaveLength(1);
  });

  test("where it could not be made, it is made again before the dial", async () => {
    const beforeRedial = vi
      .fn(() => Promise.resolve<ConnectionError | undefined>(undefined))
      .mockRejectedValueOnce(new Error("store away"))
      .mockRejectedValueOnce(new Error("store away"));
    const { opening, sockets, dialed } = await unansweredOnce(beforeRedial);
    const second = await dialed(2);
    expect(sockets).toHaveLength(2);
    expect(beforeRedial).toHaveBeenCalledTimes(3);
    second.open();
    second.control("paired");
    second.control("start");
    await opening;
  });

  test("never made by the end of the pairing wait, it is the relay's failure", async () => {
    const unread = new ConnectionError("store away", "transport");
    const beforeRedial = vi.fn(() => Promise.reject(unread));
    const { opening, sockets } = await unansweredOnce(beforeRedial, 400);
    await expect(opening).rejects.toBe(unread);
    expect(beforeRedial.mock.calls.length).toBeGreaterThan(1);
    expect(sockets).toHaveLength(1);
  });

  test("made after one that could not be, it leaves the wait to end on the partner's silence", async () => {
    let checks = 0;
    const { opening, dialed } = await unansweredOnce(
      vi.fn(() => {
        checks += 1;
        return checks === 1
          ? Promise.reject(new Error("store away"))
          : Promise.resolve(undefined);
      }),
      400,
    );
    (await dialed(2)).open();
    expect(failureCauseOf(await failureOf(opening))).toMatchObject({
      failure: "partner-not-started",
    });
  });
});

describe("a start held back", () => {
  test("holds through the pairing, and is sent once however often it is asked for", async () => {
    const { relay, dialed, changes } = park({ startTimeoutMs: 20 });
    const socket = await dialed(1);
    socket.open();
    socket.control("paired");
    await sleep(60);
    expect(socket.frameTypes()).toEqual(["hello"]);
    expect(relay.failure).toBeUndefined();

    const starting = relay.start();
    expect(relay.start()).toBe(starting);
    expect(socket.frameTypes()).toEqual(["hello", "start"]);
    socket.control("start");
    const connection = await starting;
    expect(changes).toEqual([
      [true, false],
      [true, true],
    ]);
    relay.close();
    expect(socket.closeCalls).toEqual([]);
    await connection.send("still open");
    expect(socket.binarySent()).toHaveLength(1);
  });

  test("asked for after the partner's, begins the exchange at once", async () => {
    const { relay, dialed } = park();
    const socket = await dialed(1);
    socket.open();
    socket.control("paired");
    socket.control("start");
    expect(relay.partnerStarted).toBe(true);
    expect(socket.frameTypes()).toEqual(["hello"]);
    const starting = relay.start();
    expect(socket.frameTypes()).toEqual(["hello", "start"]);
    deliver(socket, { first: 1 });
    expect(await (await starting).receive()).toEqual({ first: 1 });
  });

  test("already sent, goes behind the hello on the socket dialed after the partner leaves", async () => {
    const { socket, dialed, opening } = await open();
    socket.open();
    socket.control("paired");
    socket.closedByRelay(4000);
    const second = await dialed(2);
    second.open();
    expect(second.frameTypes()).toEqual(["hello", "start"]);
    second.control("paired");
    second.control("start");
    await opening;
  });

  test("messages and a close on a socket dialed past leave the new pairing unchanged", async () => {
    const { relay, sockets, dialed, changes } = park();
    const first = await dialed(1);
    first.open();
    first.control("paired");
    first.closedByRelay(4000);
    const second = await dialed(2);
    second.open();
    second.control("paired");
    const changesAtPairing = [...changes];

    first.control("paired");
    first.control("start");
    deliver(first, "stale");
    first.closedByRelay(1001);
    await sleep(20);
    expect([relay.paired, relay.partnerStarted]).toEqual([true, false]);
    expect(relay.failure).toBeUndefined();
    expect(changes).toEqual(changesAtPairing);
    expect(sockets).toHaveLength(2);
    expect([first.closeCalls, second.closeCalls]).toEqual([[], []]);

    const starting = relay.start();
    second.control("start");
    deliver(second, { live: 1 });
    expect(await (await starting).receive()).toEqual({ live: 1 });
  });

  test("closed before it is sent, the relay closes with 1000 and the start then fails as closed", async () => {
    const { relay, dialed, changes } = park();
    const socket = await dialed(1);
    socket.open();
    socket.control("paired");
    relay.close();
    expect(socket.closeCalls).toEqual([1000]);
    expect([relay.paired, relay.failure]).toEqual([false, undefined]);
    expect(changes).toEqual([[true, false]]);
    await expect(relay.start()).rejects.toMatchObject({ kind: "closed" });
  });

  test("closed once it is sent, the relay closes with 4000 and fails the start as closed", async () => {
    const { relay, socket, opening } = await open();
    socket.open();
    relay.close();
    expect(socket.closeCalls).toEqual([4000]);
    await expect(opening).rejects.toMatchObject({ kind: "closed" });
  });

  test("closed while it waits to dial again, the relay dials nothing more", async () => {
    const { relay, sockets, dialed } = park({ redialIntervalMs: 20 });
    const socket = await dialed(1);
    socket.open();
    socket.closedByRelay(4003);
    relay.close();
    await sleep(60);
    expect(sockets).toHaveLength(1);
  });
});

describe("pacing", () => {
  test("checks the 1 MiB window before each datagram, and resumes once the buffer is at 256 KiB", async () => {
    const { socket, connection } = await openStarted();
    socket.buffers = true;
    // Two frames of four chunks each; the window fills inside the first.
    const frame = new Uint8Array(60_000).fill(7);
    socket.bufferedAmount = 1024 * 1024 - 20_000;
    const sends = Promise.all([connection.send(frame), connection.send(frame)]);

    await vi.waitFor(() => expect(socket.binarySent()).toHaveLength(2));
    const overshoot = socket.bufferedAmount - 1024 * 1024;
    expect(overshoot).toBeGreaterThan(0);
    expect(overshoot).toBeLessThan(socket.binarySent()[1].byteLength);
    await sleep(30);
    expect(socket.binarySent()).toHaveLength(2);

    socket.bufferedAmount = 256 * 1024 + 1;
    await sleep(30);
    expect(socket.binarySent()).toHaveLength(2);

    socket.bufferedAmount = 256 * 1024;
    await sends;
    expect(socket.binarySent()).toHaveLength(8);
  });

  test("a send waiting on the window fails once the socket closes", async () => {
    const { socket, connection } = await openStarted();
    socket.bufferedAmount = 1024 * 1024;
    const sending = connection.send(new Uint8Array(10));
    socket.closedByRelay(4000);
    await expect(sending).rejects.toBeInstanceOf(ConnectionError);
    expect(socket.binarySent()).toEqual([]);
  });

  test("a send on a socket that left open without an event hands nothing over", async () => {
    const { socket, connection } = await openStarted();
    socket.readyState = 2;
    const failure = await connection
      .send("never sent")
      .catch((e: unknown) => e);
    expect(failure).toMatchObject({
      kind: "transport",
      message:
        "the connection to the exchange partner closed before a message " +
        "could be sent",
    });
    expect(failureCauseOf(failure)).toEqual({
      kind: "partner-connection-closed",
    });
    expect(socket.binarySent()).toEqual([]);
  });

  test("a send the socket throws on fails the connection and closes with 4000", async () => {
    const { socket, connection } = await openStarted();
    socket.send = () => {
      throw new Error("send failed");
    };
    await expect(connection.send("lost")).rejects.toMatchObject({
      kind: "transport",
    });
    expect(socket.closeCalls).toEqual([4000]);
  });

  test("a frame larger than one chunk crosses as envelopes the reassembler takes, each under the relay's message cap", async () => {
    const { socket, connection } = await openStarted();
    const frame = new Uint8Array(3 * PEERJS_CHUNK_MTU).map((_, i) => i % 251);
    await connection.send(frame);
    const datagrams = socket.binarySent();
    expect(datagrams.length).toBeGreaterThan(1);
    expect(datagrams.every((d) => d.byteLength <= 16_384)).toBe(true);
    const reassembler = new BoundedInboundFrames();
    const outcomes = datagrams.map((datagram) => reassembler.accept(datagram));
    expect(outcomes.at(-1)).toMatchObject({ kind: "frame", value: frame });
  });
});

describe("the inbound path", () => {
  test("reassembles the partner's chunked frame, forwarded directly behind its start", async () => {
    const { socket, opening } = await open();
    socket.open();
    socket.control("paired");
    socket.control("start");
    const frame = new Uint8Array(50_000).map((_, i) => i & 0xff);
    deliver(socket, frame);
    expect(await (await opening).receive()).toEqual(frame);
  });

  const lowered = (overrides: InboundBoundOverrides) =>
    openStarted({
      inboundFrames: () => boundedInboundFramesWithBounds(overrides),
    });

  test("refuses a frame above the reassembler's size limit before its chunks are joined", async () => {
    const { socket, connection } = await lowered({ maxFrameBytes: 40_000 });
    const datagrams = partnerFrames(new Uint8Array(100_000));
    let refusedAt = 0;
    while (socket.closeCalls.length === 0)
      socket.fromRelay(datagrams[refusedAt++]);
    expect(refusedAt).toBeLessThan(datagrams.length);
    await expect(connection.receive()).rejects.toMatchObject({
      kind: "protocol",
      message: expect.stringContaining(
        "exceeds its 40000-byte size limit",
      ) as unknown,
    });
    expect(socket.closeCalls).toEqual([4000]);
  });

  test("refuses more chunks than the cap at the first, and a repeated chunk", async () => {
    const many = await lowered({ maxChunks: 4 });
    many.socket.fromRelay(
      partnerFrames(new Uint8Array(6 * PEERJS_CHUNK_MTU))[0],
    );
    expect(many.socket.closeCalls).toEqual([4000]);
    await expect(many.connection.receive()).rejects.toThrow(
      "exceeds its 4-chunk reassembly limit",
    );

    const repeated = await openStarted();
    const [first] = partnerFrames(new Uint8Array(20_000).fill(3));
    repeated.socket.fromRelay(first);
    expect(repeated.socket.closeCalls).toEqual([]);
    repeated.socket.fromRelay(first);
    expect(repeated.socket.closeCalls).toEqual([4000]);
    await expect(repeated.connection.receive()).rejects.toThrow(
      "a chunk index repeats one already sent",
    );
  });

  test("once binary frames are required, refuses any other as a security failure", async () => {
    const { socket, connection } = await openStarted();
    connection.requireBinaryFrames?.();
    deliver(socket, new Uint8Array([6, 7]));
    deliver(socket, { kexMsg: "1" });
    expect(await connection.receive()).toEqual(new Uint8Array([6, 7]));
    await expect(connection.receive()).rejects.toMatchObject({
      kind: "security",
      message: expect.stringContaining("not binary") as unknown,
    });
    expect(socket.closeCalls).toEqual([4000]);
  });

  test("refuses a text message as the relay's fault, not the partner's, and closes with 4000", async () => {
    const { socket, connection } = await openStarted();
    socket.control("start");
    expectUnexpectedMessage(
      await failureOf(connection.receive()),
      "sent a control message after the exchange started",
    );
    expect(socket.closeCalls).toEqual([4000]);
  });

  test("the queue holds at most the application's byte capacity", async () => {
    const { socket, connection } = await openStarted({
      app: { limits: { ...APP.limits, queueByteCapacity: 1_000 } },
    });
    deliver(socket, new Uint8Array(600));
    expect(socket.closeCalls).toEqual([]);
    deliver(socket, new Uint8Array(600));
    expect(socket.closeCalls).toEqual([4000]);
    expect(await connection.receive()).toEqual(new Uint8Array(600));
    await expect(connection.receive()).rejects.toBeInstanceOf(ConnectionError);
  });

  test("states the application's PSI set ceiling, and none where it has none", async () => {
    const { connection } = await openStarted();
    expect(connection.inboundPsiSetElementCeiling?.()).toBeUndefined();
    const stated = await openStarted({
      app: { limits: { ...APP.limits, psiSetElementCeiling: 7 } },
    });
    expect(stated.connection.inboundPsiSetElementCeiling?.()).toBe(7);
  });

  test("a receive that waits past the inactivity budget closes with 4000", async () => {
    const { socket, connection } = await openStarted({
      inactivityTimeoutMs: 30,
    });
    await expect(connection.receive()).rejects.toMatchObject({
      kind: "transport",
      message: expect.stringContaining(
        "No message arrived from your partner",
      ) as unknown,
    });
    expect(socket.closeCalls).toEqual([4000]);
  });

  test("the parties exchange still-working frames, and each chunk that arrives restarts the partner-silence bound", async () => {
    const { socket, connection } = await openStarted({
      inactivityTimeoutMs: 600_000,
    });
    expect(connection.exchangesStillWorkingFrames?.()).toBe(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      connection.armPartnerSilenceBound?.(120_000);
      const received = connection.receive().catch((e: unknown) => e);
      const body = new Uint8Array(3 * PEERJS_CHUNK_MTU).fill(4);
      const datagrams = partnerFrames(body);
      expect(datagrams.length).toBeGreaterThan(2);
      for (const datagram of datagrams) {
        await vi.advanceTimersByTimeAsync(100_000);
        socket.fromRelay(datagram);
      }
      expect(await received).toEqual(body);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each<[number, FailureCause]>([
    ...(
      [
        [4000, "partner-dropped"],
        [4009, "idle"],
        [4010, "partner-stopped-receiving"],
        [1001, "shut-down"],
      ] as const
    ).map(([code, failure]): [number, FailureCause] => [
      code,
      { kind: "relay-connection-failed", relaySource: "own", failure },
    ]),
    [
      1006,
      {
        kind: "relay-connection-failed",
        relaySource: "own",
        failure: "lost",
        closeCode: 1006,
      },
    ],
  ])(
    "a relay close %i once the exchange started fails the connection with its cause",
    async (code, cause) => {
      const { socket, connection } = await openStarted();
      socket.closedByRelay(code);
      expectCause(await failureOf(connection.receive()), cause);
    },
  );
});

const SENTINEL = new Uint8Array(packCloseSentinel());

/** The options of an application whose clean close completes the socket's own
 * and rejects unless the partner's close confirmed delivery. */
const COMPLETING: Partial<WebSocketRelayApp> = {
  completesClose: true,
  unconfirmedClose: (outcome) =>
    new ConnectionError(`unconfirmed: ${outcome}`, "transport"),
};

describe.each([
  ["resolves whatever the outcome", {}],
  ["completes the socket's close and rejects unconfirmed", COMPLETING],
])("a clean close that %s", (_, app) => {
  /** A connection whose clean close has sent its sentinel. */
  async function closing(options: WebSocketRelayClientOptions = {}) {
    const outcomes: Array<RelayCloseOutcome> = [];
    const opened = await openStarted({
      app,
      onCloseOutcome: (outcome) => outcomes.push(outcome),
      ...options,
    });
    await opened.connection.send("last");
    const closed = opened.connection.close().then(
      () => "resolved",
      (error: Error) => error.message,
    );
    await vi.waitFor(() =>
      expect(opened.socket.binarySent().at(-1)).toEqual(SENTINEL),
    );
    return { ...opened, outcomes, closed };
  }

  const ended = (outcome: RelayCloseOutcome): string =>
    outcome === "peer-closed" || app.unconfirmedClose === undefined
      ? "resolved"
      : `unconfirmed: ${outcome}`;

  test("waits for the partner's relayed close behind the sentinel", async () => {
    const { socket, outcomes, closed } = await closing();
    await sleep(20);
    expect([socket.closeCalls, outcomes]).toEqual([[], []]);
    socket.closedByRelay(1000);
    expect(await closed).toBe("resolved");
    expect([socket.closeCalls, outcomes]).toEqual([[], ["peer-closed"]]);
  });

  test.each<
    [string, RelayCloseOutcome, (socket: FakeRelaySocket) => void, number[]]
  >([
    [
      "a partner that ends abnormally",
      "peer-gone",
      (s) => s.closedByRelay(4000),
      [],
    ],
    ["a text message", "peer-gone", (s) => s.control("start"), [4000]],
    ["a malformed frame", "peer-gone", (s) => s.fromRelay(MALFORMED), [4000]],
  ])(
    "ends at once, unconfirmed, on %s",
    async (_label, outcome, act, closeCalls) => {
      const { socket, outcomes, closed } = await closing();
      act(socket);
      expect(await closed).toBe(ended(outcome));
      expect(outcomes).toEqual([outcome]);
      expect(socket.closeCalls).toEqual(closeCalls);
    },
  );

  test("ends unconfirmed at its budget, with 4000", async () => {
    const { socket, outcomes, closed } = await closing({
      closeFlushTimeoutMs: 60,
    });
    expect(await closed).toBe(ended("ceiling"));
    expect(outcomes).toEqual(["ceiling"]);
    expect(socket.closeCalls).toEqual([4000]);
  });

  test("ends unconfirmed on an abort, with 4000", async () => {
    const controller = new AbortController();
    const { socket, outcomes, closed } = await closing({
      signal: controller.signal,
    });
    controller.abort();
    expect(await closed).toBe(ended("run-aborted"));
    expect(outcomes).toEqual(["run-aborted"]);
    expect(socket.closeCalls).toEqual([4000]);
  });

  /** A clean close begun while a frame waits on the send window. */
  async function closingBehindAFrame(
    options: WebSocketRelayClientOptions = {},
  ) {
    const outcomes: Array<RelayCloseOutcome> = [];
    const opened = await openStarted({
      app,
      onCloseOutcome: (outcome) => outcomes.push(outcome),
      ...options,
    });
    opened.socket.bufferedAmount = 2 * 1024 * 1024;
    opened.connection.send("held").catch(() => {});
    const closed = opened.connection.close().then(
      () => "resolved",
      (error: Error) => error.message,
    );
    await sleep(20);
    expect(opened.socket.binarySent()).toEqual([]);
    return { ...opened, outcomes, closed };
  }

  test("sends the frame still waiting on the window, then the sentinel", async () => {
    const { socket, closed } = await closingBehindAFrame();
    socket.bufferedAmount = 0;
    await vi.waitFor(() =>
      expect(socket.binarySent()).toEqual([...partnerFrames("held"), SENTINEL]),
    );
    socket.closedByRelay(1000);
    expect(await closed).toBe("resolved");
  });

  test("the partner's sentinel read ahead of this side's own leaves the wait on the partner's close", async () => {
    const { socket, outcomes, closed } = await closingBehindAFrame();
    socket.fromRelay(packCloseSentinel());
    socket.bufferedAmount = 0;
    await vi.waitFor(() =>
      expect(socket.binarySent().at(-1)).toEqual(SENTINEL),
    );
    expect([socket.closeCalls, outcomes]).toEqual([[], []]);
    socket.closedByRelay(1000);
    expect(await closed).toBe("resolved");
  });

  test("one budget covers the frame and the wait, and a frame cut by it is followed by no sentinel", async () => {
    const { socket, outcomes, closed } = await closingBehindAFrame({
      closeFlushTimeoutMs: 60,
    });
    expect(await closed).toBe(ended("ceiling"));
    expect(outcomes).toEqual(["ceiling"]);
    socket.bufferedAmount = 0;
    await sleep(20);
    expect(socket.binarySent()).toEqual([]);
    expect(socket.closeCalls).toEqual([4000]);
  });

  test("the frame waiting when the close began may have arrived once it is sent", async () => {
    const { socket, connection, closed } = await closingBehindAFrame();
    expect(connection.failedSendMayHaveArrived?.()).toBe(true);
    socket.bufferedAmount = 0;
    await vi.waitFor(() =>
      expect(socket.binarySent().at(-1)).toEqual(SENTINEL),
    );
    socket.closedByRelay(1000);
    await closed;
    expect(connection.failedSendMayHaveArrived?.()).toBe(true);
  });

  test("the frame waiting when the close began cannot have arrived once the close gave up on it", async () => {
    const { connection, closed } = await closingBehindAFrame({
      closeFlushTimeoutMs: 60,
    });
    await closed;
    expect(connection.failedSendMayHaveArrived?.()).toBe(false);
  });

  test.each([1000, 4000])(
    "a relay close %i ahead of this side's sentinel is not delivery",
    async (code) => {
      const { socket, outcomes, closed } = await closingBehindAFrame();
      socket.closedByRelay(code);
      expect(await closed).toBe(ended("peer-gone"));
      expect(outcomes).toEqual(["peer-gone"]);
      expect(socket.binarySent()).toEqual([]);
    },
  );

  test("a sentinel the socket throws on is not delivery", async () => {
    const { socket, outcomes, closed } = await closingBehindAFrame();
    const send = socket.send.bind(socket);
    socket.send = (data) => {
      if (socket.binarySent().length > 0) throw new Error("send failed");
      send(data);
    };
    socket.bufferedAmount = 0;
    expect(await closed).toBe(ended("peer-gone"));
    expect(outcomes).toEqual(["peer-gone"]);
    expect(socket.closeCalls).toEqual([4000]);
  });

  test("the partner's sentinel drains its final frame and is answered with 1000, with no sentinel back", async () => {
    const { socket, connection } = await openStarted({ app });
    deliver(socket, "final");
    socket.fromRelay(packCloseSentinel());
    expect(socket.closeCalls).toEqual([1000]);
    socket.closedByRelay(1000);
    expect(await connection.receive()).toBe("final");
    await expect(connection.receive()).rejects.toThrow(
      "The connection to your partner closed before the exchange finished.",
    );
    await connection.close();
    expect(socket.binarySent()).toEqual([]);
    expect(socket.closeCalls).toEqual([1000]);
  });
});

describe.each([
  ["resolves whatever the outcome", {}],
  ["rejects unconfirmed", COMPLETING],
])("a connection that ends before a close that %s", (_, app) => {
  /** The close of a connection `act` ends after its last message is sent. */
  async function closeAfter(
    act: (socket: FakeRelaySocket, connection: MessageConnection) => unknown,
  ) {
    const outcomes: Array<RelayCloseOutcome> = [];
    const { socket, connection } = await openStarted({
      app,
      onCloseOutcome: (outcome) => outcomes.push(outcome),
    });
    await connection.send("last");
    await act(socket, connection);
    const close = (): Promise<string> =>
      connection.close().then(
        () => "resolved",
        (error: Error) => error.message,
      );
    return { closed: await close(), again: await close(), outcomes };
  }

  const UNCONFIRMED = {
    closed:
      app.unconfirmedClose === undefined
        ? "resolved"
        : "unconfirmed: peer-gone",
    again: "resolved",
    outcomes: ["peer-gone"],
  };
  const SILENT = { closed: "resolved", again: "resolved", outcomes: [] };

  test.each<[string, (socket: FakeRelaySocket) => void]>([
    ["the partner dropped", (s) => s.closedByRelay(4000)],
    ["the link lost", (s) => s.closedByRelay(1006)],
    [
      "a relay close with 1000 and no sentinel of the partner's",
      (s) => s.closedByRelay(1000),
    ],
    ["a message the client refuses", (s) => s.fromRelay(MALFORMED)],
    [
      "a socket closing with no event yet",
      (s) => {
        s.readyState = 2;
        setTimeout(() => s.closedByRelay(1006), 0);
      },
    ],
    ["a socket closed with no event yet", (s) => (s.readyState = 3)],
  ])("reports the last message unconfirmed once: %s", async (_label, act) => {
    expect(await closeAfter(act)).toEqual(UNCONFIRMED);
  });

  test("is silent behind the partner's sentinel, whatever the socket's close code", async () => {
    for (const code of [1000, 1006])
      expect(
        await closeAfter((socket) => {
          socket.fromRelay(packCloseSentinel());
          socket.closedByRelay(code);
        }),
      ).toEqual(SILENT);
  });

  test("is silent where the partner's answer showed it had read every message", async () => {
    for (const code of [1000, 1006, 4000])
      expect(
        await closeAfter(async (socket, connection) => {
          deliver(socket, "answer");
          socket.closedByRelay(code);
          expect(await connection.receive()).toBe("answer");
          connection.markAllSentRead?.();
        }),
      ).toEqual(SILENT);
  });

  test("is silent where this side sent nothing", async () => {
    const onCloseOutcome = vi.fn();
    const { socket, connection } = await openStarted({ app, onCloseOutcome });
    socket.closedByRelay(1006);
    await connection.close();
    expect(onCloseOutcome).not.toHaveBeenCalled();
  });
});

test("both sides closing at once: the partner's sentinel ends the wait, where the close does not complete the socket's own", async () => {
  const { socket, connection } = await openStarted();
  const closing = connection.close();
  await vi.waitFor(() => expect(socket.binarySent()).toEqual([SENTINEL]));
  socket.fromRelay(packCloseSentinel());
  await closing;
  expect(socket.closeCalls).toEqual([1000]);
});

test("both sides closing at once: the relay's answer ends the wait and its code decides, where the close completes the socket's own", async () => {
  for (const [code, message] of [
    [1000, "resolved"],
    [1006, "unconfirmed: peer-gone"],
  ] as const) {
    const { socket, connection } = await openStarted({ app: COMPLETING });
    let ended = "";
    const closing = connection.close().then(
      () => (ended = "resolved"),
      (error: Error) => (ended = error.message),
    );
    await vi.waitFor(() => expect(socket.binarySent()).toEqual([SENTINEL]));
    socket.fromRelay(packCloseSentinel());
    expect(socket.closeCalls).toEqual([1000]);
    await sleep(20);
    expect(ended).toBe("");
    socket.closedByRelay(code);
    await closing;
    expect(ended).toBe(message);
  }
});

test("a failure holds the application's cause links, in order", async () => {
  const { relay, dialed } = park({
    app: { causeLinks: (dial) => [dial.url, "second"] },
  });
  const socket = await dialed(1);
  socket.open();
  socket.closedByRelay(4004);
  expect((relay.failure as Error).cause).toEqual(
    chainDetailCauses([DIAL.url, "second"]),
  );
});

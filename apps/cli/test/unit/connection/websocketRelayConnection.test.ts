import { expect, test, vi } from "vitest";

import {
  ConnectionError,
  UsageError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  deriveRelayExchangeId,
  deriveRelayKey,
} from "@alcove/relay/relayCredential";
import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { packCloseSentinel, packValue } from "@alcove/webrtc/peerjsWire";
import { fakeRelaySockets } from "@alcove/relay/testing/fakeRelaySocket";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  FINAL_FRAME_UNCONFIRMED_LINK_LOST_MESSAGE,
  FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_MESSAGE,
  FinalFrameUnconfirmedError,
} from "../../../src/connection/webrtc/webrtcMessageConnection";
import {
  exitCodeForError,
  renderFailureForOperator,
} from "../../../src/util/exit";
import {
  openWebSocketRelayMessageConnection,
  parkWebSocketRelay,
} from "../../../src/connection/webrtc/websocketRelayConnection";
import {
  webSocketRelayDialFor,
  webSocketRelayDialsFor,
  websocketRelayNeedsSecretMessage,
} from "../../../src/connection/webrtc/websocketRelayDial";
import { failureRemedy } from "../../../src/failureRemedy";

import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { FakeRelaySocket } from "@alcove/relay/testing/fakeRelaySocket";
import type { WebSocketRelayClientOptions } from "@alcove/relay/websocketRelayClient";
import type { WebSocketRelayDial } from "../../../src/connection/webrtc/websocketRelayConnection";

/**
 * What the CLI passes the shared relay client, whose own suite is
 * packages/relay/test/websocketRelayClient.test.ts. The real relay is driven
 * end to end in test/integration/webrtc/websocketRelay.test.ts.
 */

const SECRET = Buffer.from(
  Array.from({ length: 32 }, (_, index) => index),
).toString("base64url");
const RELAY_URL = "wss://relay.example.org/relay";
const NOW = new Date("2026-01-01T00:00:00Z");
const RELAY_CLOCK = String(NOW.getTime() / 1000 + 3_600);

async function relayDial(
  overrides: Partial<WebSocketRelayDial> = {},
): Promise<WebSocketRelayDial> {
  const dial = await webSocketRelayDialFor(
    { websocketRelay: RELAY_URL },
    SECRET,
    "acceptor",
  );
  if (dial === undefined) throw new Error("no relay dial");
  return { ...dial, ...overrides };
}

/** The dial of a relay the partner's invitation named. */
async function invitationRelayDial(): Promise<WebSocketRelayDial> {
  const [dial] = await webSocketRelayDialsFor(
    { invitationRelay: { websocket: RELAY_URL } },
    SECRET,
    "acceptor",
  );
  return dial;
}

/** Start opening a connection, with its first socket dialed and open. */
async function opening(
  dial: WebSocketRelayDial,
  options: WebSocketRelayClientOptions = {},
) {
  const { sockets, createSocket, dialed } = fakeRelaySockets();
  const pending = openWebSocketRelayMessageConnection(dial, {
    createSocket,
    now: () => NOW,
    redialIntervalMs: 5,
    ...options,
  });
  pending.catch(() => {});
  const socket = await dialed(1);
  socket.open();
  return { pending, socket, sockets, dialed };
}

async function startedConnection(
  options: WebSocketRelayClientOptions = {},
  dial?: WebSocketRelayDial,
) {
  const { pending, socket } = await opening(
    dial ?? (await relayDial()),
    options,
  );
  socket.control("paired");
  socket.control("start");
  return { connection: await pending, socket };
}

/** What the first socket fails with once `act` has acted on it. A code dialed
 * again on is the failure when the pairing wait ends. */
async function setupFailure(
  dial: WebSocketRelayDial,
  act: (socket: FakeRelaySocket) => void,
): Promise<unknown> {
  const { pending, socket } = await opening(dial, {
    pairingTimeoutMs: 100,
    redialIntervalMs: 60_000,
  });
  act(socket);
  return pending.catch((err: unknown) => err);
}

/**
 * Assert `error` states the catalog's sentence for `cause`, holds it with the
 * own relay as its source, links the relay's address, and has the CLI's remedy
 * containing `remedy`.
 */
function expectRelayCause(
  error: unknown,
  cause: FailureCause,
  remedy: string,
): void {
  expect(error).toBeInstanceOf(ConnectionError);
  expect(failureCauseOf(error)).toEqual(
    cause.kind === "relay-connection-failed" ||
      cause.kind === "relay-key-refused"
      ? { ...cause, relaySource: "own" }
      : cause,
  );
  expect((error as Error).message).toBe(failureCauseSentence(cause));
  expect(sanitizeErrorForDisplay(error)).toContain(
    `WebSocket relay address: ${RELAY_URL}`,
  );
  expect(failureRemedy(error)).toContain(remedy);
}

/** A chunk past the count it declares. */
const MALFORMED_FRAME = new Uint8Array(
  packValue({ __peerData: 7, n: 5, total: 2, data: new Uint8Array(1) }),
);

test("a run with no shared secret refuses the relay before dialing", async () => {
  const dialing = webSocketRelayDialFor(
    { websocketRelay: RELAY_URL },
    undefined,
    "inviter",
  );
  await expect(dialing).rejects.toBeInstanceOf(UsageError);
  await expect(dialing).rejects.toThrow(
    websocketRelayNeedsSecretMessage({ websocketRelay: RELAY_URL }),
  );
});

test("a connection naming no relay resolves no dial, secret or not", async () => {
  expect(await webSocketRelayDialFor({}, undefined, "inviter")).toBeUndefined();
  expect(await webSocketRelayDialFor({}, SECRET, "inviter")).toBeUndefined();
});

test("the dial names the exchange id derived from the secret, or relay_registrar's when one is set", async () => {
  expect(await relayDial()).toMatchObject({
    exchangeId: await deriveRelayExchangeId(SECRET),
  });
  const dial = await webSocketRelayDialFor(
    {
      websocketRelay: RELAY_URL,
      relayRegistrar: {
        url: "https://registrar.example.org",
        exchangeId: "acme-weekly",
      },
    },
    SECRET,
    "acceptor",
  );
  expect(dial).toEqual({
    url: RELAY_URL,
    source: "own",
    exchangeId: "acme-weekly",
    relayKey: await deriveRelayKey(SECRET),
    role: "acceptor",
  });
});

const failed = (
  failure:
    | "full"
    | "hello-timed-out"
    | "idle"
    | "partner-dropped"
    | "partner-stopped-receiving"
    | "proof-not-checked"
    | "refused-message"
    | "shut-down"
    | "unexpected-message",
): FailureCause => ({ kind: "relay-connection-failed", failure });

test.each<[number, FailureCause, string]>([
  [
    4003,
    { kind: "relay-key-refused", state: "not-enrolled" },
    "alcove relay enroll",
  ],
  [
    4004,
    { kind: "relay-key-refused", state: "other-key" },
    "--replace-relay-key",
  ],
  [4005, { kind: "relay-proof-expired" }, "Correct this device's clock"],
  [4006, { kind: "role-taken", at: "relay" }, "connection.role"],
  [4000, { kind: "partner-left-before-start", at: "relay" }, "Agree on a time"],
  [4009, failed("idle"), "Agree on a time"],
  [4008, failed("full"), "Wait a few minutes"],
  [1011, failed("proof-not-checked"), "ask whoever runs the relay to check it"],
  [1001, failed("shut-down"), "once the relay is back"],
  [4007, failed("hello-timed-out"), "network connection"],
  [
    4010,
    failed("partner-stopped-receiving"),
    "Ask your partner to check their run",
  ],
  [
    1006,
    { kind: "relay-connection-failed", failure: "lost", closeCode: 1006 },
    "can reach the WebSocket relay",
  ],
])(
  "a relay close %i before the start states its cause, the relay's address and the CLI's remedy",
  async (code, cause, remedy) => {
    const error = await setupFailure(await relayDial(), (socket) =>
      socket.closedByRelay(code),
    );
    expectRelayCause(error, cause, remedy);
    expect(error).toMatchObject({ kind: "transport" });
    expect(statesItsOwnNextStep(error)).toBe(false);
  },
);

test.each<[string, FailureCause, (socket: FakeRelaySocket) => void]>([
  [
    "a refusal of a message this side sent",
    failed("refused-message"),
    (socket) => socket.closedByRelay(4001),
  ],
  [
    "a message out of turn",
    failed("unexpected-message"),
    (socket) => socket.control("start"),
  ],
])("%s is a protocol fault stating its own remedy", async (_, cause, act) => {
  const error = await setupFailure(await relayDial(), act);
  expectRelayCause(
    error,
    cause,
    "connection.websocket_relay names an Alcove WebSocket relay",
  );
  expect(error).toMatchObject({ kind: "protocol" });
  expect(statesItsOwnNextStep(error)).toBe(true);
});

test("a proof refused as expired on the relay's own clock is the relay's to check", async () => {
  const { pending, socket, dialed } = await opening(await relayDial());
  socket.closedByRelay(4005, RELAY_CLOCK);
  const second = await dialed(2);
  second.open();
  second.closedByRelay(4005, RELAY_CLOCK);
  expectRelayCause(
    await pending.catch((err: unknown) => err),
    { kind: "relay-proof-expired", relayClock: "used" },
    "ask whoever runs the relay to check it",
  );
});

test("the waits for the partner to arrive, to start, and for the socket to open state their remedies", async () => {
  const waits: Array<
    [WebSocketRelayClientOptions, FailureCause, string, boolean]
  > = [
    [
      { pairingTimeoutMs: 20 },
      { kind: "partner-never-arrived", channel: "webrtc", waitedMs: 20 },
      "Check that your partner has started their side",
      false,
    ],
    [
      { pairingTimeoutMs: 20, startTimeoutMs: 60 },
      { kind: "relay-connection-failed", failure: "partner-not-started" },
      "Ask your partner to check their run",
      true,
    ],
  ];
  for (const [options, cause, remedy, paired] of waits) {
    const { pending, socket } = await opening(await relayDial(), options);
    if (paired) socket.control("paired");
    expectRelayCause(await pending.catch((err: unknown) => err), cause, remedy);
  }

  const { createSocket } = fakeRelaySockets();
  const relay = parkWebSocketRelay(await relayDial(), {
    createSocket,
    openTimeoutMs: 20,
    pairingTimeoutMs: 60,
    redialIntervalMs: 60_000,
  });
  expectRelayCause(
    await relay.start().catch((err: unknown) => err),
    { kind: "relay-connection-failed", failure: "no-connection" },
    "connection.websocket_relay names its address and path",
  );
});

test("a refused proof after a cut rotation says to leave the relay's key in place, not to replace it", async () => {
  const error = await setupFailure(
    await relayDial({ role: "inviter", afterCutRotation: true }),
    (socket) => socket.closedByRelay(4004),
  );
  expectRelayCause(
    error,
    { kind: "relay-key-refused", state: "other-key-after-rotation" },
    "Leave the relay's key in place.",
  );
  expect(failureRemedy(error)).not.toContain("--replace-relay-key");
  expect(failureRemedy(error)).not.toMatch(/\bsince\b|\bstill\b/);
});

const INVITATION_REMEDY =
  "The relay came from your partner's invitation " +
  "(connection.invitation_relay). Ask them to check it or to send a new " +
  "invitation.";

test("a refused hello, a message out of turn and a drop after the start each state that the relay came from the invitation", async () => {
  const dial = await invitationRelayDial();
  const { connection, socket } = await startedConnection({}, dial);
  socket.closedByRelay(1006);
  const failures = [
    await setupFailure(dial, (s) => s.closedByRelay(4001)),
    await setupFailure(dial, (s) => s.control("start")),
    await connection.receive().catch((err: unknown) => err),
  ];
  expect(failures.map(failureCauseOf)).toMatchObject([
    { failure: "refused-message", relaySource: "invitation" },
    { failure: "unexpected-message", relaySource: "invitation" },
    { failure: "lost", relaySource: "invitation" },
  ]);
  for (const error of failures.slice(0, 2))
    expect(failureRemedy(error)).toBe(INVITATION_REMEDY);
});

test("a refused key names the enroll command for this side's own relay, and the partner for one their invitation named", async () => {
  const refused = async (
    dial: WebSocketRelayDial,
    code: number,
  ): Promise<string | undefined> =>
    failureRemedy(await setupFailure(dial, (s) => s.closedByRelay(code)));
  const own = await relayDial();
  const invited = await invitationRelayDial();
  for (const [code, partnerStep] of [
    [
      4003,
      "Ask your partner to enroll the exchange at its registrar, or to send " +
        "a new invitation, then run the exchange again.",
    ],
    [
      4004,
      "Ask your partner to have the key it holds for this exchange replaced " +
        "with the current one, or to send a new invitation, then run the " +
        "exchange again.",
    ],
  ] as const) {
    expect(await refused(own, code)).toContain("alcove relay enroll");
    expect(await refused(invited, code)).toBe(
      "The relay came from your partner's invitation " +
        `(connection.invitation_relay). ${partnerStep}`,
    );
  }
  expect(await refused({ ...invited, afterCutRotation: true }, 4004)).toBe(
    await refused({ ...own, afterCutRotation: true }, 4004),
  );
});

test("the address of a relay the partner's invitation named is shown escaped", async () => {
  const error = await setupFailure(
    {
      ...(await invitationRelayDial()),
      url: "wss://relay.example.org/\u001b[31m\u202erelay",
    },
    (socket) => socket.closedByRelay(4001),
  );
  const shown = renderFailureForOperator(error);
  expect(shown).toContain("WebSocket relay address: wss://relay.example.org/");
  expect(shown).toContain(INVITATION_REMEDY);
  expect(shown).not.toMatch(/[\u001b\u202e]/);
});

test("a close reason the relay sends reaches no line the operator is shown", async () => {
  const text = "SERVER-TEXT run alcove relay enroll --insecure";
  const { connection, socket } = await startedConnection();
  socket.closedByRelay(4999, text);
  const failures = [await connection.receive().catch((err: unknown) => err)];
  for (const code of [4003, 4004, 4005, 4999])
    failures.push(
      await setupFailure(await relayDial(), (s) => s.closedByRelay(code, text)),
    );
  for (const error of failures) {
    expect(failureCauseOf(error)).toBeDefined();
    expect(renderFailureForOperator(error)).not.toContain("SERVER-TEXT");
  }
});

test("a clock before 1970 is a transport failure asking to set this device's clock", async () => {
  const { sockets, createSocket } = fakeRelaySockets();
  const error = await openWebSocketRelayMessageConnection(await relayDial(), {
    createSocket,
    now: () => new Date(-1),
  }).catch((err: unknown) => err);
  expect(error).toMatchObject({
    kind: "transport",
    message:
      "This device's clock reads a time before 1970. Set it to the correct " +
      "time, then run the exchange again.",
  });
  expect(exitCodeForError(error)).toBe(69);
  expect(sockets).toEqual([]);
});

test("a relay key no proof can be made from is a transport failure", async () => {
  const { createSocket } = fakeRelaySockets();
  await expect(
    openWebSocketRelayMessageConnection(
      await relayDial({ relayKey: "not-a-key" }),
      { createSocket },
    ),
  ).rejects.toMatchObject({ name: "ConnectionError", kind: "transport" });
});

test.each([
  ["own", "Check connection.websocket_relay, then run the exchange again."],
  ["invitation", INVITATION_REMEDY],
] as const)(
  "an address no socket can be opened to is a usage failure whose step follows an %s relay",
  async (source, step) => {
    for (const url of [
      `${RELAY_URL}#part`,
      "ws://relay.example.org/relay",
      "not a url",
    ]) {
      const error = await openWebSocketRelayMessageConnection(
        await relayDial({ source, url }),
      ).catch((err: unknown) => err);
      expect(error).toMatchObject({
        kind: "usage",
        message: `The WebSocket relay's address cannot be used. ${step}`,
      });
      expect(exitCodeForError(error)).toBe(64);
      expect(sanitizeErrorForDisplay(error)).toContain(
        `WebSocket relay address: ${url}`,
      );
    }
  },
);

test("a set inactivity_timeout_ms bounds a parked receive, and the failure names its setting", async () => {
  const { connection } = await startedConnection({ inactivityTimeoutMs: 30 });
  const failure = await connection.receive().catch((e: unknown) => e);
  expect(renderFailureForOperator(failure)).toBe(
    "No message arrived from your partner within 0.03 seconds, so they " +
      "appear to have gone silent.\n" +
      "If the partner or server is only slow, run again with a longer " +
      "--inactivity-timeout, or raise inactivity_timeout_ms under " +
      "connection.options in the configuration.",
  );
});

test("a control message once the exchange has started is the relay's fault, not the partner's", async () => {
  const { connection, socket } = await startedConnection();
  socket.control("start");
  const error = await connection.receive().catch((err: unknown) => err);
  expectRelayCause(
    error,
    failed("unexpected-message"),
    "connection.websocket_relay names an Alcove WebSocket relay",
  );
  expect(error).toMatchObject({ kind: "protocol" });
  expect(statesItsOwnNextStep(error)).toBe(true);
});

test.each<[number, FailureCause, string]>([
  [4000, failed("partner-dropped"), "Ask your partner to check their run"],
  [4009, failed("idle"), "Agree on a time"],
  [1001, failed("shut-down"), "once the relay is back"],
])(
  "a relay close %i once started states its cause, the relay's address and the CLI's remedy",
  async (code, cause, remedy) => {
    const { connection, socket } = await startedConnection();
    socket.closedByRelay(code);
    expectRelayCause(
      await connection.receive().catch((err: unknown) => err),
      cause,
      remedy,
    );
  },
);

/** The failure of a clean close whose sentinel is answered by `act`. */
async function closeAnsweredBy(
  act: (socket: FakeRelaySocket) => void,
): Promise<unknown> {
  const { connection, socket } = await startedConnection();
  const closing = connection.close().catch((err: unknown) => err);
  await vi.waitFor(() => expect(socket.binarySent()).toHaveLength(1));
  act(socket);
  return closing;
}

test.each<[string, (socket: FakeRelaySocket) => void]>([
  ["the partner's abnormal end", (s) => s.closedByRelay(4000)],
  ["a control message", (s) => s.control("start")],
  ["a malformed frame", (s) => s.fromRelay(MALFORMED_FRAME)],
])(
  "a clean close answered by %s rejects as unconfirmed, the link lost",
  async (_, act) => {
    const error = await closeAnsweredBy(act);
    expect(error).toBeInstanceOf(FinalFrameUnconfirmedError);
    expect((error as Error).message).toBe(
      FINAL_FRAME_UNCONFIRMED_LINK_LOST_MESSAGE,
    );
    expect(failureCauseOf(error)).toEqual({
      kind: "final-message-unconfirmed",
      ending: "link-lost",
    });
  },
);

test("a clean close no answer reaches within its budget rejects as unconfirmed, the wait expired", async () => {
  const { connection, socket } = await startedConnection({
    closeFlushTimeoutMs: 20,
  });
  const error = await connection.close().catch((err: unknown) => err);
  expect(error).toBeInstanceOf(FinalFrameUnconfirmedError);
  expect((error as Error).message).toBe(
    FINAL_FRAME_UNCONFIRMED_WAIT_EXPIRED_MESSAGE,
  );
  expect(failureCauseOf(error)).toEqual({
    kind: "final-message-unconfirmed",
    ending: "wait-expired",
  });
  expect(socket.closeCalls).toEqual([4000]);
});

/**
 * Join two sockets as a WebSocket relay does: a binary message is forwarded
 * to the partner, and a close is answered with its own code and closes the
 * partner behind every message already forwarded to it, with 1000 for a 1000
 * and 4000 for any other code.
 */
function relayBetween(a: FakeRelaySocket, b: FakeRelaySocket): void {
  const join = (from: FakeRelaySocket, to: FakeRelaySocket): void => {
    const send = from.send.bind(from);
    from.send = (data) => {
      send(data);
      if (typeof data === "string") return;
      const copy = new Uint8Array(data);
      setTimeout(() => {
        if (to.readyState === 1) to.fromRelay(copy);
      }, 0);
    };
    const close = from.close.bind(from);
    from.close = (code) => {
      close(code);
      setTimeout(() => {
        if (from.readyState !== 3) from.closedByRelay(code ?? 1005);
        if (to.readyState !== 3) to.closedByRelay(code === 1000 ? 1000 : 4000);
      }, 0);
    };
  };
  join(a, b);
  join(b, a);
}

test("both parties closing at once each confirm delivery without waiting out the budget", async () => {
  const [inviter, acceptor] = await Promise.all([
    startedConnection(),
    startedConnection(),
  ]);
  relayBetween(inviter.socket, acceptor.socket);
  await inviter.connection.send("inviter's last");
  await acceptor.connection.send("acceptor's last");
  expect(await inviter.connection.receive()).toBe("acceptor's last");
  expect(await acceptor.connection.receive()).toBe("inviter's last");

  await Promise.all([inviter.connection.close(), acceptor.connection.close()]);
  for (const { socket } of [inviter, acceptor]) {
    expect(socket.binarySent().at(-1)).toEqual(
      new Uint8Array(packCloseSentinel()),
    );
    expect(socket.closeCalls).toEqual([1000]);
    expect(socket.readyState).toBe(3);
  }
});

test("a clean close one partner answers on reading the sentinel confirms both sides", async () => {
  const [closer, answerer] = await Promise.all([
    startedConnection(),
    startedConnection(),
  ]);
  relayBetween(closer.socket, answerer.socket);
  await closer.connection.send("final");
  const closing = closer.connection.close();
  expect(await answerer.connection.receive()).toBe("final");
  await expect(answerer.connection.receive()).rejects.toThrow(
    "The connection to your partner closed before the exchange finished.",
  );
  await closing;
  expect(closer.socket.closeCalls).toEqual([]);
  expect(answerer.socket.closeCalls).toEqual([1000]);
  expect(answerer.socket.binarySent()).toEqual([]);
});

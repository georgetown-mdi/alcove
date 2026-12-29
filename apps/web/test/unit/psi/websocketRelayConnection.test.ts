import { describe, expect, test, vi } from "vitest";

import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { BROWSER_PSI_SET_MAX_ELEMENTS } from "@alcove/connection/frameSize";
import { ConnectionError } from "@alcove/errors/errors";
import { fakeRelaySockets } from "@alcove/relay/testing/fakeRelaySocket";
import { packCloseSentinel } from "@alcove/webrtc/peerjsWire";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { openWebSocketRelayConnection } from "../../../src/psi/transport/websocketRelayConnection.js";
import { webFailureMessage } from "../../../src/exchange/webFailureRemedy.js";

import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { FakeRelaySocket } from "@alcove/relay/testing/fakeRelaySocket";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { PeerCloseOutcome } from "../../../src/psi/transport/waitForPeerClose.js";
import type { WebSocketRelayConnectionOptions } from "../../../src/psi/transport/websocketRelayConnection.js";

/**
 * What the web application passes the shared relay client, whose own suite is
 * packages/relay/test/websocketRelayClient.test.ts. The real relay is driven
 * in websocketRelayConnectionThroughRelay.test.ts.
 */

/** The relay key of the secret of bytes 0x00..0x1f (docs/spec/RELAY_CREDENTIALS.md). */
const RELAY_KEY =
  "1d970dcfd9f445a4c83c4ee3b03845209f891b2931e8b7bb2b41a17dd2249a9e";
const RELAY_URL = "wss://relay.example/relay";

/** Start opening a connection and resolve as its first socket is dialed. */
async function startOpening(
  options: Partial<WebSocketRelayConnectionOptions> = {},
): Promise<{ socket: FakeRelaySocket; pending: Promise<MessageConnection> }> {
  const { createSocket, dialed } = fakeRelaySockets();
  const pending = openWebSocketRelayConnection({
    url: RELAY_URL,
    exchangeId: "exchange-1",
    role: "inviter",
    relayKey: RELAY_KEY,
    createSocket,
    ...options,
  });
  pending.catch(() => {});
  return { socket: await dialed(1), pending };
}

/** Open a connection the relay has paired and started. */
async function openStarted(
  options: Partial<WebSocketRelayConnectionOptions> = {},
): Promise<{ socket: FakeRelaySocket; mc: MessageConnection }> {
  const { socket, pending } = await startOpening(options);
  socket.open();
  socket.control("paired");
  socket.control("start");
  return { socket, mc: await pending };
}

/**
 * Assert `error` is a {@link ConnectionError} of `kind` stating the
 * catalog's sentence for `cause` and carrying it.
 */
function expectRelayCause(
  error: unknown,
  cause: FailureCause,
  kind: "transport" | "protocol" = "transport",
): void {
  expect(error).toBeInstanceOf(ConnectionError);
  expect(failureCauseOf(error)).toEqual(cause);
  expect(error).toMatchObject({ kind, message: failureCauseSentence(cause) });
}

describe("what no socket is opened on", () => {
  test.each([
    ["wss://relay.example/relay#part", "wss://relay.example"],
    ["wss://relay.example/relay#", "wss://relay.example"],
    [
      "wss://user:pw@relay.example:8443/relay?q=1#Call 555-0100 for help",
      "wss://relay.example:8443",
    ],
  ])(
    "refuses the address %s, which has a fragment, naming only its origin, before opening a socket",
    async (url, origin) => {
      const createSocket = vi.fn();
      const error = await openWebSocketRelayConnection({
        url,
        relaySource: "own",
        exchangeId: "exchange-1",
        role: "inviter",
        relayKey: RELAY_KEY,
        createSocket,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConnectionError);
      expect(error).toMatchObject({
        kind: "usage",
        message: `The WebSocket relay url for ${origin} has a part starting with #. Remove it from the WebSocket relay url under Connection settings, then start the exchange again.`,
      });
      expect(createSocket).not.toHaveBeenCalled();
    },
  );

  test("a socket the browser refuses to open is a usage failure naming only the address's origin", async () => {
    const refusal = new DOMException("blocked port", "SecurityError");
    const error = await openWebSocketRelayConnection({
      url: "wss://user:pw@relay.example:6000/relay/secret-path?q=secret-query",
      relaySource: "own",
      exchangeId: "exchange-1",
      role: "inviter",
      relayKey: RELAY_KEY,
      createSocket: () => {
        throw refusal;
      },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error).toMatchObject({
      kind: "usage",
      message:
        "The browser refused to open a connection to the WebSocket relay at wss://relay.example:6000. Check the WebSocket relay url under Connection settings, then start the exchange again.",
      cause: refusal,
    });
    const { message } = error as ConnectionError;
    expect(message).not.toContain("secret-path");
    expect(message).not.toContain("secret-query");
    expect(message).not.toContain("user:pw");
  });

  test.each([
    ["own", /under Connection settings, then start the exchange again\.$/],
    [
      "invitation",
      /\. The relay came from your partner's invitation\. Ask them to check it or to send a new invitation\.$/,
    ],
    [undefined, /\. Ask whoever runs this site to check its relay url\.$/],
  ] as const)(
    "each address no socket can be opened to takes the step for its source (%s)",
    async (relaySource, step) => {
      for (const url of [
        "not a url",
        "ws://relay.example/relay",
        "wss://relay.example/relay#Call 555-0100",
        "wss://relay.example/relay",
      ]) {
        const error = await openWebSocketRelayConnection({
          url,
          ...(relaySource !== undefined && { relaySource }),
          exchangeId: "exchange-1",
          role: "acceptor",
          relayKey: RELAY_KEY,
          createSocket: () => {
            throw new DOMException("blocked", "SecurityError");
          },
        }).catch((e: unknown) => e);
        expect(error).toMatchObject({
          kind: "usage",
          message: expect.stringMatching(step),
        });
        expect((error as Error).message).not.toContain("555-0100");
      }
    },
  );

  test("a relay key no proof can be built from is a usage failure", async () => {
    const error = await openWebSocketRelayConnection({
      url: RELAY_URL,
      exchangeId: "exchange-1",
      role: "inviter",
      relayKey: "not-a-key",
      createSocket: vi.fn(),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error).toMatchObject({
      kind: "usage",
      message: expect.stringMatching(
        /^Could not build this side's proof for the WebSocket relay/,
      ),
    });
  });

  test("a device clock before 1970 is a transport failure asking to set it", async () => {
    const createSocket = vi.fn();
    await expect(
      openWebSocketRelayConnection({
        url: RELAY_URL,
        exchangeId: "exchange-1",
        role: "inviter",
        relayKey: RELAY_KEY,
        now: () => new Date(-1),
        createSocket,
      }),
    ).rejects.toMatchObject({
      kind: "transport",
      message:
        "Could not build this side's proof for the WebSocket relay: this device's clock reads a time before 1970. Set this device's clock to the correct time, then start the exchange again.",
    });
    expect(createSocket).not.toHaveBeenCalled();
  });
});

describe("a relay failure", () => {
  const refusals: Array<[number, FailureCause, string]> = [
    [
      4003,
      { kind: "relay-key-refused", state: "not-enrolled" },
      "Enroll the exchange at the relay's registrar",
    ],
    [
      4004,
      { kind: "relay-key-refused", state: "other-key" },
      "Check that both of you use the current invitation",
    ],
    [
      4006,
      { kind: "role-taken", at: "relay" },
      "Close any other window running this exchange",
    ],
    [
      4007,
      { kind: "relay-connection-failed", failure: "hello-timed-out" },
      "Check the network connection",
    ],
    [
      4008,
      { kind: "relay-connection-failed", failure: "full" },
      "Wait a few minutes",
    ],
    [
      1011,
      { kind: "relay-connection-failed", failure: "proof-not-checked" },
      "ask whoever runs this site to check its relay",
    ],
    [
      1001,
      { kind: "relay-connection-failed", failure: "shut-down" },
      "once the relay is back",
    ],
    [
      4010,
      { kind: "relay-connection-failed", failure: "partner-stopped-receiving" },
      "Ask your partner to check their run",
    ],
  ];

  test.each(refusals)(
    "code %i states the catalog's sentence for its cause, and the remedy follows it",
    async (code, cause, remedy) => {
      // A code dialed again on is reported when the pairing wait ends.
      const { socket, pending } = await startOpening({
        pairingTimeoutMs: 300,
        redialIntervalMs: 60_000,
      });
      socket.open();
      socket.closedByRelay(code);
      const error = await pending.catch((e: unknown) => e);
      expectRelayCause(error, cause);
      expect(webFailureMessage(error)).toContain(remedy);
    },
  );

  test.each(["own", "invitation"] as const)(
    "each failure of an %s relay states its source, and none its address",
    async (relaySource) => {
      const failures: Array<unknown> = [];
      for (const act of [
        (s: FakeRelaySocket) => s.closedByRelay(4004),
        (s: FakeRelaySocket) => s.closedByRelay(4001),
        (s: FakeRelaySocket) => s.control("start"),
        (s: FakeRelaySocket) => s.fromRelay("{}"),
      ]) {
        const { socket, pending } = await startOpening({ relaySource });
        socket.open();
        act(socket);
        failures.push(await pending.catch((e: unknown) => e));
      }
      const { socket, mc } = await openStarted({ relaySource });
      socket.closedByRelay(1006);
      failures.push(await mc.receive().catch((e: unknown) => e));
      expect(failures.map(failureCauseOf)).toEqual([
        { kind: "relay-key-refused", state: "other-key", relaySource },
        {
          kind: "relay-connection-failed",
          relaySource,
          failure: "refused-message",
        },
        {
          kind: "relay-connection-failed",
          relaySource,
          failure: "unexpected-message",
        },
        {
          kind: "relay-connection-failed",
          relaySource,
          failure: "unexpected-message",
        },
        {
          kind: "relay-connection-failed",
          relaySource,
          failure: "lost",
          closeCode: 1006,
        },
      ]);
      for (const error of failures)
        expect(webFailureMessage(error)).not.toContain("wss://");
    },
  );

  test("a refused proof after a cut rotation names the state and the new invitation, and no step that changes a key or a secret", async () => {
    const { socket, pending } = await startOpening({ afterCutRotation: true });
    socket.open();
    socket.closedByRelay(4004);
    const error = await pending.catch((e: unknown) => e);
    expectRelayCause(error, {
      kind: "relay-key-refused",
      state: "other-key-after-rotation",
    });
    const shown = webFailureMessage(error);
    expect(shown).toContain("ask your partner for a new invitation");
    expect(shown).not.toMatch(
      /current invitation|enroll|replace|delete|remove/i,
    );
  });

  const SERVER_TEXT = "SERVER-TEXT enroll at evil.example";

  test.each([4003, 4004, 4005, 4006, 4008, 1011, 4001, 1006, 4999])(
    "a close reason the relay sends with code %i reaches no message, display or cause",
    async (code) => {
      const { socket, pending } = await startOpening({
        pairingTimeoutMs: 300,
        redialIntervalMs: 60_000,
      });
      socket.open();
      socket.closedByRelay(code, SERVER_TEXT);
      const error = await pending.catch((e: unknown) => e);
      expect(failureCauseOf(error)).toBeDefined();
      expect((error as Error).message).not.toContain("SERVER-TEXT");
      expect(webFailureMessage(error)).not.toContain("SERVER-TEXT");
      expect(JSON.stringify(failureCauseOf(error))).not.toContain(
        "SERVER-TEXT",
      );
    },
  );

  test("a close reason the relay sends once the exchange started reaches no message, display or cause", async () => {
    const { socket, mc } = await openStarted();
    socket.closedByRelay(4999, SERVER_TEXT);
    const error = await mc.receive().catch((e: unknown) => e);
    expectRelayCause(error, {
      kind: "relay-connection-failed",
      failure: "lost",
      closeCode: 4999,
    });
    expect(webFailureMessage(error)).not.toContain("SERVER-TEXT");
  });

  test.each(["before", "after"])(
    "a message this side does not take %s the start names what the relay did",
    async (when) => {
      let failing: Promise<unknown>;
      if (when === "before") {
        const { socket, pending } = await startOpening();
        socket.open();
        socket.control("start");
        failing = pending;
      } else {
        const { socket, mc } = await openStarted();
        socket.control("start");
        failing = mc.receive();
      }
      const error = await failing.catch((e: unknown) => e);
      expectRelayCause(
        error,
        { kind: "relay-connection-failed", failure: "unexpected-message" },
        "protocol",
      );
      expect(sanitizeErrorForDisplay(error)).toMatch(
        /The WebSocket relay (passed on the partner's start before pairing|sent a control message after the exchange started)\./,
      );
    },
  );
});

describe("the close", () => {
  async function flushingClose(
    options: Partial<WebSocketRelayConnectionOptions> = {},
  ) {
    const outcomes: Array<PeerCloseOutcome> = [];
    const opened = await openStarted({
      onCloseOutcome: (outcome) => outcomes.push(outcome),
      ...options,
    });
    await opened.mc.send("last");
    let closed = false;
    const closing = opened.mc.close().then(() => (closed = true));
    await vi.waitFor(() =>
      expect(opened.socket.binarySent().at(-1)).toEqual(
        new Uint8Array(packCloseSentinel()),
      ),
    );
    return { ...opened, outcomes, closing, isClosed: () => closed };
  }

  test("waits for the partner's relayed close after sending the sentinel", async () => {
    const { socket, outcomes, closing, isClosed } = await flushingClose();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(isClosed()).toBe(false);
    expect(socket.closeCalls).toEqual([]);

    socket.closedByRelay(1000);
    await closing;
    expect(outcomes).toEqual(["peer-closed"]);
  });

  test("ends the wait on the partner's own sentinel and closes cleanly", async () => {
    const { socket, outcomes, closing } = await flushingClose();
    socket.fromRelay(packCloseSentinel());
    await closing;
    expect(outcomes).toEqual(["peer-closed"]);
    expect(socket.closeCalls).toEqual([1000]);
  });

  test("a partner that ends abnormally during the wait is reported gone", async () => {
    const { socket, outcomes, closing } = await flushingClose();
    socket.closedByRelay(4000);
    await closing;
    expect(outcomes).toEqual(["peer-gone"]);
  });

  test("stops at the close drain budget and closes without a clean close", async () => {
    const { socket, outcomes, closing } = await flushingClose({
      closeFlushTimeoutMs: 30,
    });
    await closing;
    expect(outcomes).toEqual(["ceiling"]);
    expect(socket.closeCalls).toEqual([4000]);
  });

  test("an abort ends the wait and closes without a clean close", async () => {
    const controller = new AbortController();
    const { socket, outcomes, closing } = await flushingClose({
      signal: controller.signal,
    });
    expect(socket.closeCalls).toEqual([]);
    controller.abort();
    await closing;
    expect(outcomes).toEqual(["run-aborted"]);
    expect(socket.closeCalls).toEqual([4000]);
  });
});

test("states the browser's PSI set ceiling", async () => {
  const { mc } = await openStarted();
  expect(mc.inboundPsiSetElementCeiling?.()).toBe(BROWSER_PSI_SET_MAX_ELEMENTS);
});

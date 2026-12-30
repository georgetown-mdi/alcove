import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { ConnectionError } from "@alcove/errors/errors";
import { RELAY_PATH } from "@alcove/websocket-relay/protocol";
import { attachWebSocketRelay } from "@alcove/websocket-relay";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { raceOffsetStarts } from "@alcove/relay/testing/relayFallbackStarts";

import {
  openWebSocketRelayConnection,
  parkWebSocketRelayConnection,
} from "../../../src/psi/transport/websocketRelayConnection.js";
import { WEB_RELAY_FALLBACK } from "../../../src/psi/transport/relayFallback.js";
import { authenticateExchange } from "../../../src/psi/authenticateExchange.js";

import type {
  ParkedWebSocketRelayConnection,
  WebSocketRelayConnectionOptions,
} from "../../../src/psi/transport/websocketRelayConnection.js";
import type { AddressInfo } from "node:net";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { OffsetStartParty } from "@alcove/relay/testing/relayFallbackStarts";
import type { PeerCloseOutcome } from "../../../src/psi/transport/waitForPeerClose.js";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";
import type { RunConnection } from "../../../src/psi/transport/runConnection.js";

/** The shared secret of bytes 0x00..0x1f, base64url. */
const SHARED_SECRET = Buffer.from(
  Array.from({ length: 32 }, (_, i) => i),
).toString("base64url");
/** The relay key of {@link SHARED_SECRET} (docs/spec/RELAY_CREDENTIALS.md). */
const RELAY_KEY =
  "1d970dcfd9f445a4c83c4ee3b03845209f891b2931e8b7bb2b41a17dd2249a9e";
const OTHER_RELAY_KEY = "fedcba9876543210".repeat(4);
const EXCHANGE_ID = "exchange-1";

/** Above the relay's 2,000,000-byte burst, so its pacing applies. */
const LARGE_FRAME_BYTES = 8 * 1024 * 1024;

interface RunningRelay {
  url: string;
  faults: Array<string>;
  /** Enroll a relay key under an exchange id while the relay runs. */
  enroll: (exchangeId: string, relayKey: string) => void;
  stop: () => Promise<void>;
}

/** The real relay on a loopback ephemeral port, `EXCHANGE_ID` enrolled. */
async function startRelay(): Promise<RunningRelay> {
  const server = createServer((_request, response) => {
    response.writeHead(404);
    response.end();
  });
  const faults: Array<string> = [];
  const enrolled = new Map([[EXCHANGE_ID, RELAY_KEY]]);
  const relay = attachWebSocketRelay(server, {
    keyTable: { lookup: (exchangeId) => enrolled.get(exchangeId) },
    reportFault: (message) => faults.push(message),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}${RELAY_PATH}`,
    faults,
    enroll(exchangeId, relayKey) {
      enrolled.set(exchangeId, relayKey);
    },
    async stop() {
      relay.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

let relay: RunningRelay;
beforeEach(async () => {
  relay = await startRelay();
});
afterEach(async () => {
  await relay.stop();
  expect(relay.faults).toEqual([]);
});

/** The options of one party, its socket dialing the loopback relay over
 * `ws`. */
function partyOptions(
  role: RendezvousRole,
  options: Partial<WebSocketRelayConnectionOptions>,
): WebSocketRelayConnectionOptions {
  return {
    url: "wss://relay.invalid/relay",
    exchangeId: EXCHANGE_ID,
    role,
    relayKey: RELAY_KEY,
    createSocket: () => new WebSocket(relay.url),
    ...options,
  };
}

/** Open one party, its socket dialing the loopback relay over `ws`. */
function openParty(
  role: RendezvousRole,
  options: Partial<WebSocketRelayConnectionOptions> = {},
) {
  return openWebSocketRelayConnection(partyOptions(role, options));
}

/** Park one party, its socket dialing the loopback relay over `ws`. */
function parkParty(
  role: RendezvousRole,
  options: Partial<WebSocketRelayConnectionOptions> = {},
) {
  return parkWebSocketRelayConnection(partyOptions(role, options));
}

/** A `createSocket` dialing the loopback relay that records each socket's
 * close code. */
function recordingCloses(closeCodes: Array<number>) {
  return () => {
    const socket = new WebSocket(relay.url);
    socket.addEventListener("close", (event) => closeCodes.push(event.code));
    return socket;
  };
}

/** Resolves once `condition` holds of `parked`, and rejects with its failure
 * first. */
function whenParked(
  parked: ParkedWebSocketRelayConnection,
  condition: (parked: ParkedWebSocketRelayConnection) => boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (parked.failure !== undefined) {
        remove();
        reject(parked.failure);
      } else if (condition(parked)) {
        remove();
        resolve();
      }
    };
    const remove = parked.onChange(check);
    check();
  });
}

const isPaired = (parked: ParkedWebSocketRelayConnection) => parked.paired;

/** The key exchange over both relayed connections, one frame each way
 * inside the AEAD envelope, and a clean close. */
async function exchangeAndClose(
  inviter: MessageConnection,
  acceptor: MessageConnection,
) {
  const [initiator, responder] = await Promise.all([
    authenticateExchange(inviter, "initiator", SHARED_SECRET),
    authenticateExchange(acceptor, "responder", SHARED_SECRET),
  ]);
  await initiator.connection.send({ from: "inviter" });
  await expect(responder.connection.receive()).resolves.toEqual({
    from: "inviter",
  });
  await responder.connection.send({ from: "acceptor" });
  await expect(initiator.connection.receive()).resolves.toEqual({
    from: "acceptor",
  });
  const closing = responder.connection.close();
  await expect(initiator.connection.receive()).rejects.toBeInstanceOf(
    ConnectionError,
  );
  await closing;
  await initiator.connection.close();
}

/** Both parties paired through the relay and wrapped in the key exchange's
 * AEAD envelope, as the web app's exchange runs them. */
async function wrappedPair(outcomes: Array<string>) {
  const record = (role: RendezvousRole) => (outcome: PeerCloseOutcome) =>
    outcomes.push(`${role}:${outcome}`);
  const [inviter, acceptor] = await Promise.all([
    openParty("inviter", { onCloseOutcome: record("inviter") }),
    openParty("acceptor", { onCloseOutcome: record("acceptor") }),
  ]);
  const [initiator, responder] = await Promise.all([
    authenticateExchange(inviter, "initiator", SHARED_SECRET),
    authenticateExchange(acceptor, "responder", SHARED_SECRET),
  ]);
  return { initiator, responder };
}

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

describe("the transport through the real relay", () => {
  test(
    "a frame above the relay's burst crosses intact inside the AEAD envelope",
    { timeout: 60_000 },
    async () => {
      const { initiator, responder } = await wrappedPair([]);
      expect(initiator.applyEncryption).toBe(true);
      expect(responder.applyEncryption).toBe(true);

      const frame = new Uint8Array(LARGE_FRAME_BYTES).map((_, i) => i * 31);
      const received = responder.connection.receive();
      await initiator.connection.send({ hello: "small" });
      await expect(received).resolves.toEqual({ hello: "small" });

      const receivedLarge = responder.connection.receive();
      await initiator.connection.send(frame);
      const large = (await receivedLarge) as Uint8Array;
      expect(large.byteLength).toBe(LARGE_FRAME_BYTES);
      expect(sha256(large)).toBe(sha256(frame));

      await Promise.all([
        initiator.connection.close(),
        responder.connection.close(),
      ]);
    },
  );

  test("the clean close delivers the final frame and resolves on the partner's relayed close", async () => {
    const outcomes: Array<string> = [];
    const { initiator, responder } = await wrappedPair(outcomes);

    await responder.connection.send("final");
    const closing = responder.connection.close();
    await expect(initiator.connection.receive()).resolves.toBe("final");
    await expect(initiator.connection.receive()).rejects.toBeInstanceOf(
      ConnectionError,
    );
    await closing;
    await initiator.connection.close();
    expect(outcomes).toEqual(["acceptor:peer-closed"]);
  });

  test("a partner that read the final frame and closed first leaves nothing to report", async () => {
    const outcomes: Array<string> = [];
    const { initiator, responder } = await wrappedPair(outcomes);

    await responder.connection.send("final");
    await expect(initiator.connection.receive()).resolves.toBe("final");
    await initiator.connection.close();
    await responder.connection.terminated?.();
    await responder.connection.close();
    expect(outcomes.filter((of) => of.startsWith("acceptor"))).toEqual([]);
  });

  test("a partner dropped before this side closes leaves the final frame reported unconfirmed", async () => {
    const outcomes: Array<string> = [];
    const sockets: Array<WebSocket> = [];
    const [, acceptor] = await Promise.all([
      openParty("inviter", {
        createSocket: () => {
          const socket = new WebSocket(relay.url);
          sockets.push(socket);
          return socket;
        },
      }),
      openParty("acceptor", {
        onCloseOutcome: (outcome) => outcomes.push(outcome),
      }),
    ]);

    await acceptor.send("final");
    for (const socket of sockets) socket.close(4000);
    await acceptor.terminated?.();
    await acceptor.close();
    expect(outcomes).toEqual(["peer-gone"]);
  });
});

describe("refusals from the real relay", () => {
  test("a proof under a key other than the enrolled one", async () => {
    await expect(
      openParty("inviter", { relayKey: OTHER_RELAY_KEY }),
    ).rejects.toMatchObject({
      kind: "transport",
      message: expect.stringMatching(
        /^The WebSocket relay refused this side's proof: the key it holds/,
      ),
    });
  });

  test(
    "an exchange id with no enrolled key is dialed again until the pairing wait ends, then refused with the enrollment step",
    { timeout: 30_000 },
    async () => {
      const closeCodes: Array<number> = [];
      const opening = openParty("inviter", {
        exchangeId: "exchange-2",
        createSocket: recordingCloses(closeCodes),
        pairingTimeoutMs: 2_000,
        redialIntervalMs: 200,
      });
      const error = await opening.catch((e: unknown) => e);
      expect(error).toMatchObject({ kind: "transport" });
      expect(failureCauseOf(error)).toEqual({
        kind: "relay-key-refused",
        state: "not-enrolled",
      });
      expect(closeCodes.length).toBeGreaterThan(1);
      expect(new Set(closeCodes)).toEqual(new Set([4003]));
    },
  );

  test("a proof that expired before it reached the relay is signed again on the relay's clock and pairs", async () => {
    const [inviter, acceptor] = await Promise.all([
      openParty("inviter", { now: () => new Date(Date.now() - 400_000) }),
      openParty("acceptor"),
    ]);
    await Promise.all([inviter.close(), acceptor.close()]);
  });

  test("a partner that never arrives", async () => {
    const opening = openParty("inviter", { pairingTimeoutMs: 300 });
    const error = await opening.catch((e: unknown) => e);
    expect(error).toMatchObject({ kind: "transport" });
    expect(failureCauseOf(error)).toEqual({
      kind: "partner-never-arrived",
      channel: "webrtc",
      waitedMs: 300,
    });
  });
});

describe("a parked socket through the real relay", () => {
  test(
    "a party refused as not enrolled pairs once the key is enrolled, and the exchange crosses",
    { timeout: 30_000 },
    async () => {
      const lateExchangeId = "exchange-late";
      const closeCodes: Array<number> = [];
      const inviter = parkParty("inviter", {
        exchangeId: lateExchangeId,
        relayKey: OTHER_RELAY_KEY,
        createSocket: recordingCloses(closeCodes),
        redialIntervalMs: 200,
      });
      await expect.poll(() => closeCodes).toContain(4003);
      relay.enroll(lateExchangeId, OTHER_RELAY_KEY);
      const acceptor = parkParty("acceptor", {
        exchangeId: lateExchangeId,
        relayKey: OTHER_RELAY_KEY,
      });
      await Promise.all([
        whenParked(inviter, isPaired),
        whenParked(acceptor, isPaired),
      ]);
      const [inviterRaw, acceptorRaw] = await Promise.all([
        inviter.start(),
        acceptor.start(),
      ]);
      await exchangeAndClose(inviterRaw, acceptorRaw);
    },
  );

  test(
    "a party whose partner leaves a parked pairing dials again and pairs with the partner's next socket",
    { timeout: 30_000 },
    async () => {
      const inviter = parkParty("inviter", { redialIntervalMs: 200 });
      const leaving = parkParty("acceptor");
      await Promise.all([
        whenParked(inviter, isPaired),
        whenParked(leaving, isPaired),
      ]);
      leaving.close();
      await whenParked(inviter, (parked) => !parked.paired);
      expect(inviter.failure).toBeUndefined();

      const acceptor = parkParty("acceptor");
      await Promise.all([
        whenParked(inviter, isPaired),
        whenParked(acceptor, isPaired),
      ]);
      const [inviterRaw, acceptorRaw] = await Promise.all([
        inviter.start(),
        acceptor.start(),
      ]);
      await exchangeAndClose(inviterRaw, acceptorRaw);
    },
  );

  test("a start one party sends while its partner holds its own reaches the partner, and the partner's start opens both", async () => {
    const closeCodes: Array<number> = [];
    const inviter = parkParty("inviter", {
      createSocket: recordingCloses(closeCodes),
    });
    const acceptor = parkParty("acceptor", {
      createSocket: recordingCloses(closeCodes),
    });
    await Promise.all([
      whenParked(inviter, isPaired),
      whenParked(acceptor, isPaired),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(inviter.partnerStarted || acceptor.partnerStarted).toBe(false);

    let inviterOpen = false;
    const inviterStarting = inviter.start().then((connection) => {
      inviterOpen = true;
      return connection;
    });
    await whenParked(acceptor, (parked) => parked.partnerStarted);
    expect(inviterOpen).toBe(false);

    const [inviterRaw, acceptorRaw] = await Promise.all([
      inviterStarting,
      acceptor.start(),
    ]);
    await exchangeAndClose(inviterRaw, acceptorRaw);
    await expect.poll(() => closeCodes).toEqual([1000, 1000]);
  });
});

describe("a pairing whose partner does not answer this side's start", () => {
  /** A party the relay holds that never starts and never dials again, as one
   * whose device lost its network. */
  const silentParty = (role: RendezvousRole) =>
    parkParty(role, { redialIntervalMs: 600_000 });

  test.each<{ role: RendezvousRole; partner: RendezvousRole }>([
    { role: "inviter", partner: "acceptor" },
    { role: "acceptor", partner: "inviter" },
  ])(
    "the $role dials again and completes with the partner that arrives after it",
    { timeout: 30_000 },
    async ({ role, partner }) => {
      const silent = silentParty(partner);
      const closeCodes: Array<number> = [];
      const party = parkParty(role, {
        createSocket: recordingCloses(closeCodes),
        startTimeoutMs: 300,
        redialIntervalMs: 200,
      });
      await Promise.all([
        whenParked(party, isPaired),
        whenParked(silent, isPaired),
      ]);
      const starting = party.start();
      const partnerCloses: Array<number> = [];
      const [ownRaw, partnerRaw] = await Promise.all([
        starting,
        openParty(partner, {
          createSocket: recordingCloses(partnerCloses),
          redialIntervalMs: 200,
        }),
      ]);
      expect(partnerCloses).toContain(4006);
      expect(closeCodes).toEqual([4000]);
      await (role === "inviter"
        ? exchangeAndClose(ownRaw, partnerRaw)
        : exchangeAndClose(partnerRaw, ownRaw));
      silent.close();
    },
  );

  test("with no partner after it, the wait ends stating that the partner did not answer at the relay", async () => {
    const silent = silentParty("acceptor");
    await whenParked(silent, () => true);
    const closeCodes: Array<number> = [];
    const error = await openParty("inviter", {
      createSocket: recordingCloses(closeCodes),
      startTimeoutMs: 200,
      redialIntervalMs: 100,
      pairingTimeoutMs: 3_000,
    }).catch((e: unknown) => e);
    expect(failureCauseOf(error)).toEqual({
      kind: "relay-connection-failed",
      failure: "partner-not-started",
    });
    await expect.poll(() => closeCodes).toEqual([4000, 4000]);
    silent.close();
  });

  test("once both starts have crossed, a partner that sends nothing more is not dialed again", async () => {
    const closeCodes: Array<number> = [];
    let dials = 0;
    const [inviter, silent] = await Promise.all([
      openParty("inviter", {
        createSocket: () => {
          dials += 1;
          return recordingCloses(closeCodes)();
        },
        startTimeoutMs: 100,
        redialIntervalMs: 50,
        inactivityTimeoutMs: 400,
      }),
      openParty("acceptor"),
    ]);
    await expect(inviter.receive()).rejects.toBeInstanceOf(ConnectionError);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(dials).toBe(1);
    await Promise.all([inviter.close(), silent.close()]);
  });
});

describe("two relays, the first held by a connection the partner has left", () => {
  test.each([-1_250, -30, 0, 30, 400, 1_250])(
    "both parties meet on the second where the acceptor's WebRTC path fails %i ms after the inviter's",
    { timeout: 30_000 },
    async (acceptorAfterMs) => {
      const secondRelay = await startRelay();
      try {
        const party: OffsetStartParty<RunConnection> = {
          adapter: WEB_RELAY_FALLBACK,
          park: (_url, role, createSocket, waits) =>
            Promise.resolve(parkParty(role, { createSocket, ...waits })),
        };
        const [inviter, acceptor] = await raceOffsetStarts({
          inviter: party,
          acceptor: party,
          relays: { left: relay.url, live: secondRelay.url },
          acceptorAfterMs,
          waits: {
            startTimeoutMs: 1_500,
            redialIntervalMs: 250,
            pairingTimeoutMs: 7_000,
          },
          legMs: 20,
        });
        expect([inviter, acceptor]).toMatchObject(
          Array(2).fill({ value: { path: { kind: "websocket-relay" } } }),
        );
        if (inviter.status !== "fulfilled" || acceptor.status !== "fulfilled")
          return;
        await exchangeAndClose(
          inviter.value.connection.connection,
          acceptor.value.connection.connection,
        );
      } finally {
        await secondRelay.stop();
      }
    },
  );
});

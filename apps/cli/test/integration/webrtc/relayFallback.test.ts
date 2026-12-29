import { RTCPeerConnection } from "werift";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import logLibrary from "loglevel";

import { authenticateConnection } from "@alcove/session/auth";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { EncryptedMessageConnection } from "@alcove/session/encryptedMessageConnection";
import {
  deriveRelayExchangeId,
  deriveRelayKey,
} from "@alcove/relay/relayCredential";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { handshakeRoleForRendezvousRole } from "@alcove/webrtc/rendezvous";
import { raceOffsetStarts } from "@alcove/relay/testing/relayFallbackStarts";
import { setDiagnosticSink, setLogLevel } from "@alcove/untrusted-text/logger";

import {
  CLI_RELAY_FALLBACK,
  openWebRtcWithRelayFallback,
} from "../../../src/connection/webrtc/relayFallback";
import { parkWebSocketRelay } from "../../../src/connection/webrtc/websocketRelayConnection";
import { webSocketRelayDialsFor } from "../../../src/connection/webrtc/websocketRelayDial";
import { snapshotDiagnosticSinkAndLevel } from "../../loggingTestSupport";
import { startBrokerProcess } from "../../signaling/brokerProcess";
import { startWebSocketRelayProcess } from "../../signaling/websocketRelayProcess";
import { startRefusingStunServer } from "./refusingStunServer";

import type { BrokerProcess } from "../../signaling/brokerProcess";
import type { WebSocketRelayProcess } from "../../signaling/websocketRelayProcess";
import type { RefusingStunServer } from "./refusingStunServer";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { OffsetStartParty } from "@alcove/relay/testing/relayFallbackStarts";
import type { RendezvousRole } from "@alcove/relay-protocol/rendezvousRoles";
import type { RTCIceServer } from "werift";

/**
 * The CLI's fallback to the WebSocket relay end to end: two CLI parties
 * meeting through the repository's real broker, each also parked at the
 * repository's real relay, with the relay list injected as a run's would be.
 * ICE is host candidates only, as in transport.test.ts.
 */

let broker: BrokerProcess;
let relay: WebSocketRelayProcess;
let stunServer: RefusingStunServer;
let hostOnlyIce: Array<RTCIceServer>;
const openConnections: Array<MessageConnection> = [];

snapshotDiagnosticSinkAndLevel();

beforeAll(async () => {
  stunServer = await startRefusingStunServer();
  hostOnlyIce = stunServer.iceServers;
  broker = await startBrokerProcess();
  relay = await startWebSocketRelayProcess({});
}, 60_000);

afterEach(async () => {
  for (const connection of openConnections.splice(0))
    await connection.close().catch(() => {
      // Already terminal.
    });
}, 60_000);

afterAll(async () => {
  await relay?.stop();
  await broker?.stop();
  await stunServer?.stop();
});

/** A fresh secret, its relay key enrolled at the relay. */
async function enrolledSecret(): Promise<string> {
  const secret = generateSharedSecret();
  relay.enroll({
    [await deriveRelayExchangeId(secret)]: await deriveRelayKey(secret),
  });
  return secret;
}

function partyOptions(sharedSecret: string, role: RendezvousRole) {
  return {
    location: {
      host: "127.0.0.1",
      port: broker.port,
      path: broker.path,
      key: broker.key,
      secure: false,
    },
    role,
    sharedSecret,
    iceServers: hostOnlyIce,
    rendezvousTimeoutMs: 60_000,
    channelOpenTimeoutMs: 3_000,
    closeFlushTimeoutMs: 5_000,
  };
}

/** A peer connection that gathers relay candidates only, and lists no relay: it never connects. */
function blockedPeerConnection(
  configuration: ConstructorParameters<typeof RTCPeerConnection>[0],
): RTCPeerConnection {
  return new RTCPeerConnection({
    ...configuration,
    iceTransportPolicy: "relay",
  });
}

/** What the relay sockets a party dials send and how they close. */
interface RelaySockets {
  createSocket: () => WebSocket;
  dialed: number;
  textSent: Array<string>;
  binarySent: number;
  closeCodes: Array<number>;
}

function recordingRelaySockets(): RelaySockets {
  const record: RelaySockets = {
    createSocket: () => {
      record.dialed += 1;
      const socket = relay.createSocket();
      const send = socket.send.bind(socket);
      socket.send = (data) => {
        if (typeof data === "string") record.textSent.push(data);
        else record.binarySent += 1;
        send(data);
      };
      socket.addEventListener("close", (event: CloseEvent) =>
        record.closeCodes.push(event.code),
      );
      return socket;
    },
    dialed: 0,
    textSent: [],
    binarySent: 0,
    closeCodes: [],
  };
  return record;
}

function captureLines(): Array<string> {
  const lines: Array<string> = [];
  setDiagnosticSink((_method, _prefix, args) => {
    lines.push(args.map((arg) => String(arg)).join(" "));
  });
  setLogLevel(logLibrary.levels.INFO);
  return lines;
}

/** Run the key exchange over both connections with the wrap requested, then one frame each way. */
async function exchangeOverWrap(
  secret: string,
  inviterRaw: MessageConnection,
  acceptorRaw: MessageConnection,
): Promise<void> {
  const wrap = async (
    connection: MessageConnection,
    role: RendezvousRole,
  ): Promise<MessageConnection> => {
    const handshakeRole = handshakeRoleForRendezvousRole(role);
    const { sessionKey, applyEncryption } = await authenticateConnection(
      connection,
      { sharedSecret: secret },
      handshakeRole,
      true,
      { history: [] },
    );
    expect(applyEncryption).toBe(true);
    return EncryptedMessageConnection.create(
      connection,
      sessionKey,
      handshakeRole,
    );
  };
  const [inviter, acceptor] = await Promise.all([
    wrap(inviterRaw, "inviter"),
    wrap(acceptorRaw, "acceptor"),
  ]);
  await inviter.send({ from: "inviter" });
  expect(await acceptor.receive()).toEqual({ from: "inviter" });
  await acceptor.send({ from: "acceptor" });
  expect(await inviter.receive()).toEqual({ from: "acceptor" });
}

test("an exchange whose WebRTC path never opens completes over the relay", async () => {
  const lines = captureLines();
  const secret = await enrolledSecret();
  const open = async (role: RendezvousRole) =>
    openWebRtcWithRelayFallback(
      {
        ...partyOptions(secret, role),
        peerConnectionFactory: blockedPeerConnection,
      },
      await webSocketRelayDialsFor({ websocketRelay: relay.url }, secret, role),
      { createSocket: relay.createSocket },
    );
  const [inviter, acceptor] = await Promise.all([
    open("inviter"),
    open("acceptor"),
  ]);
  openConnections.push(inviter, acceptor);
  await exchangeOverWrap(secret, inviter, acceptor);
  expect(
    lines.filter((line) =>
      line.startsWith("the exchange runs over the WebSocket relay at"),
    ),
  ).toHaveLength(2);
}, 120_000);

test("an exchange whose WebRTC path opens closes both relay sockets unused", async () => {
  const lines = captureLines();
  const secret = await enrolledSecret();
  const sockets = {
    inviter: recordingRelaySockets(),
    acceptor: recordingRelaySockets(),
  };
  const open = async (role: RendezvousRole) =>
    openWebRtcWithRelayFallback(
      partyOptions(secret, role),
      await webSocketRelayDialsFor({ websocketRelay: relay.url }, secret, role),
      { createSocket: sockets[role].createSocket },
    );
  const [inviter, acceptor] = await Promise.all([
    open("inviter"),
    open("acceptor"),
  ]);
  openConnections.push(inviter, acceptor);
  await exchangeOverWrap(secret, inviter, acceptor);
  expect(
    lines.filter((line) =>
      line.startsWith("the exchange runs over the WebRTC connection"),
    ),
  ).toHaveLength(2);
  for (const record of Object.values(sockets)) {
    expect(record.dialed).toBeGreaterThan(0);
    await vi.waitFor(() =>
      expect(record.closeCodes).toHaveLength(record.dialed),
    );
    expect(record.closeCodes.every((code) => code === 1000)).toBe(true);
    expect(record.binarySent).toBe(0);
    expect(record.textSent.some((text) => text.includes('"start"'))).toBe(
      false,
    );
  }
}, 120_000);

test("an empty relay list opens no relay socket", async () => {
  const secret = await enrolledSecret();
  const sockets = recordingRelaySockets();
  const open = (role: RendezvousRole) =>
    openWebRtcWithRelayFallback(partyOptions(secret, role), [], {
      createSocket: sockets.createSocket,
    });
  const [inviter, acceptor] = await Promise.all([
    open("inviter"),
    open("acceptor"),
  ]);
  openConnections.push(inviter, acceptor);
  await exchangeOverWrap(secret, inviter, acceptor);
  expect(sockets.dialed).toBe(0);
}, 120_000);

/** A party the relay holds that never starts and never dials again, as one whose
 * device lost its network. */
async function silentRelayParty(secret: string, role: RendezvousRole) {
  const [dial] = await webSocketRelayDialsFor(
    { websocketRelay: relay.url },
    secret,
    role,
  );
  return parkWebSocketRelay(dial, {
    createSocket: relay.createSocket,
    redialIntervalMs: 600_000,
  });
}

test.each<{ role: RendezvousRole; partner: RendezvousRole }>([
  { role: "inviter", partner: "acceptor" },
  { role: "acceptor", partner: "inviter" },
])(
  "a run the relay pairs with a connection that does not answer completes with the partner that arrives after it (the $role waiting)",
  async ({ role, partner }) => {
    const lines = captureLines();
    const secret = await enrolledSecret();
    const silent = await silentRelayParty(secret, partner);
    const sockets = recordingRelaySockets();
    const open = async (
      side: RendezvousRole,
      relayOptions: { createSocket?: () => WebSocket } = {},
    ) =>
      openWebRtcWithRelayFallback(
        {
          ...partyOptions(secret, side),
          rendezvousTimeoutMs: 30_000,
          channelOpenTimeoutMs: 1_000,
          peerConnectionFactory: blockedPeerConnection,
        },
        await webSocketRelayDialsFor(
          { websocketRelay: relay.url },
          secret,
          side,
        ),
        {
          createSocket: relay.createSocket,
          redialIntervalMs: 200,
          ...relayOptions,
        },
      );
    const waiting = open(role, { createSocket: sockets.createSocket });
    waiting.catch(() => {});
    await vi.waitFor(() => expect(silent.paired).toBe(true), 10_000);
    const [ownRaw, partnerRaw] = await Promise.all([waiting, open(partner)]);
    openConnections.push(ownRaw, partnerRaw);
    expect(sockets.closeCodes).toEqual([4000]);
    await (role === "inviter"
      ? exchangeOverWrap(secret, ownRaw, partnerRaw)
      : exchangeOverWrap(secret, partnerRaw, ownRaw));
    expect(
      lines.filter((line) =>
        line.startsWith("the exchange runs over the WebSocket relay at"),
      ),
    ).toHaveLength(2);
    silent.close();
  },
  60_000,
);

test("two runs whose WebRTC paths fail at once or apart meet on the second relay where a dropped connection holds the first", async () => {
  const secondRelay = await startWebSocketRelayProcess({});
  try {
    await Promise.all(
      [-1_250, -30, 0, 30, 400, 1_250].map(async (acceptorAfterMs) => {
        const secret = await enrolledSecret();
        secondRelay.enroll({
          [await deriveRelayExchangeId(secret)]: await deriveRelayKey(secret),
        });
        const party: OffsetStartParty<MessageConnection> = {
          adapter: CLI_RELAY_FALLBACK,
          park: async (url, role, createSocket, waits) => {
            const [dial] = await webSocketRelayDialsFor(
              { websocketRelay: url.replace(/^ws:/, "wss:") },
              secret,
              role,
            );
            return parkWebSocketRelay(dial, {
              createSocket,
              ...waits,
            });
          },
        };
        const [inviter, acceptor] = await raceOffsetStarts({
          inviter: party,
          acceptor: party,
          relays: { left: relay.socketUrl, live: secondRelay.socketUrl },
          acceptorAfterMs,
          waits: {
            startTimeoutMs: 1_500,
            redialIntervalMs: 250,
            pairingTimeoutMs: 7_000,
          },
          legMs: 20,
        });
        const label = `the acceptor's start ${acceptorAfterMs} ms after the inviter's`;
        expect(inviter, label).toMatchObject({
          value: { path: { url: secondRelay.url } },
        });
        expect(acceptor, label).toMatchObject({
          value: { path: { url: secondRelay.url } },
        });
        if (inviter.status !== "fulfilled" || acceptor.status !== "fulfilled")
          return;
        const [ownRaw, partnerRaw] = [
          inviter.value.connection,
          acceptor.value.connection,
        ];
        openConnections.push(ownRaw, partnerRaw);
        await exchangeOverWrap(secret, ownRaw, partnerRaw);
      }),
    );
  } finally {
    for (const connection of openConnections.splice(0))
      await connection.close().catch(() => {
        // Already terminal.
      });
    await secondRelay.stop();
  }
}, 60_000);

/** A loopback port nothing listens on. */
const UNREACHABLE_PORT = 1;

test("a run that reaches no coordination server and whose relay partner never answers fails stating that at the relay", async () => {
  const secret = await enrolledSecret();
  const silent = await silentRelayParty(secret, "inviter");
  await vi.waitFor(() => expect(silent.failure).toBeUndefined());
  const options = partyOptions(secret, "acceptor");
  const failure = await openWebRtcWithRelayFallback(
    {
      ...options,
      location: { ...options.location, port: UNREACHABLE_PORT },
      rendezvousTimeoutMs: 4_000,
      channelOpenTimeoutMs: 1_000,
    },
    await webSocketRelayDialsFor(
      { websocketRelay: relay.url },
      secret,
      "acceptor",
    ),
    { createSocket: relay.createSocket, redialIntervalMs: 200 },
  ).catch((error: unknown) => error);
  expect(failureCauseOf(failure)).toMatchObject({
    kind: "relay-connection-failed",
    failure: "partner-not-started",
  });
  expect((failure as Error).message).toContain("WebSocket relay");
  expect((failure as Error).message).not.toContain("coordination server");
  silent.close();
}, 60_000);

const FINGERPRINT_LINE = /^(a=fingerprint:\S+ )([0-9A-F:]+)$/im;

/** `sdp` with the first hex digit of its `a=fingerprint` value changed. */
function withAlteredFingerprint(sdp: string): string {
  return sdp.replace(
    FINGERPRINT_LINE,
    (_line, prefix: string, value: string) =>
      `${prefix}${value.startsWith("0") ? "1" : "0"}${value.slice(1)}`,
  );
}

/** How long the inviter's start is held back, so the acceptor's failure comes first. */
const INVITER_START_DELAY_MS = 3_000;

test("an exchange whose offer's fingerprint is changed completes over the relay without waiting out the rendezvous budget", async () => {
  const lines = captureLines();
  const secret = await enrolledSecret();
  const rendezvousTimeoutMs = 20_000;
  // The acceptor offers and the inviter is handed the offer with its
  // fingerprint changed: the inviter's peer connection reaches `failed`, the
  // acceptor's stays `connected` and only its data channel closes unopened.
  const open = async (role: RendezvousRole) =>
    openWebRtcWithRelayFallback(
      {
        ...partyOptions(secret, role),
        rendezvousTimeoutMs,
        channelOpenTimeoutMs: 15_000,
        peerConnectionFactory: (configuration) => {
          const peer = new RTCPeerConnection(configuration);
          if (role === "inviter") {
            const setRemoteDescription = peer.setRemoteDescription.bind(peer);
            vi.spyOn(peer, "setRemoteDescription").mockImplementation(
              (description) =>
                setRemoteDescription(
                  description.type === "offer" && description.sdp !== undefined
                    ? {
                        ...description,
                        sdp: withAlteredFingerprint(description.sdp),
                      }
                    : description,
                ),
            );
          }
          return peer;
        },
      },
      await webSocketRelayDialsFor({ websocketRelay: relay.url }, secret, role),
      role === "inviter"
        ? {
            createSocket: () => {
              const socket = relay.createSocket();
              const send = socket.send.bind(socket);
              socket.send = (data) => {
                if (typeof data === "string" && data.includes('"start"'))
                  setTimeout(() => {
                    try {
                      send(data);
                    } catch {
                      // The socket closed before the held start was sent.
                    }
                  }, INVITER_START_DELAY_MS);
                else send(data);
              };
              return socket;
            },
          }
        : { createSocket: relay.createSocket },
    );
  const startedAt = Date.now();
  const [inviter, acceptor] = await Promise.all([
    open("inviter"),
    open("acceptor"),
  ]);
  openConnections.push(inviter, acceptor);
  expect(Date.now() - startedAt).toBeLessThan(rendezvousTimeoutMs / 2);
  await exchangeOverWrap(secret, inviter, acceptor);
  expect(
    lines.filter((line) =>
      line.startsWith("the exchange runs over the WebSocket relay at"),
    ),
  ).toHaveLength(2);
}, 90_000);

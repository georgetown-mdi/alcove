import { RTCPeerConnection } from "werift";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { openWebRtcMessageConnection } from "../../../src/connection/webrtc/webrtcMessageConnection";
import { snapshotDiagnosticSinkAndLevel } from "../../loggingTestSupport";
import { startBrokerProcess } from "../../signaling/brokerProcess";
import { startRefusingStunServer } from "./refusingStunServer";

import type { WeriftPeerConfiguration } from "../../../src/connection/webrtc/weriftPeer";
import type { BrokerProcess } from "../../signaling/brokerProcess";
import type { RefusingStunServer } from "./refusingStunServer";
import type { MessageConnection } from "@alcove/core/connection/messageConnection";

/**
 * A CLI exchange whose path goes silent for longer than werift takes to report
 * `disconnected`, and shorter than its consent window, continues once the path
 * answers again: the session counts the partner lost only at `failed` or
 * `closed`. A party holding its main thread for about 10 s, as the largest
 * exchanges do, is silent to its partner for that long
 * (docs/spec/WEBRTC_TRANSPORT.md, The main thread on an open channel).
 */

/** werift reports `disconnected` about 6.6 s into a silence, `failed` about 30 s. */
const DISCONNECTED_WITHIN_MS = 12_000;

let broker: BrokerProcess;
let stunServer: RefusingStunServer;
const openConnections: Array<MessageConnection> = [];

snapshotDiagnosticSinkAndLevel();

beforeAll(async () => {
  stunServer = await startRefusingStunServer();
  broker = await startBrokerProcess();
}, 60_000);

afterEach(async () => {
  for (const connection of openConnections.splice(0)) {
    await connection.close().catch(() => {
      // Already terminal: the test that owned it closed or failed it.
    });
  }
}, 60_000);

afterAll(async () => {
  await broker?.stop();
  await stunServer?.stop();
});

/**
 * Drop everything `peer` sends until the returned function is called, as a
 * party whose path stops answering and then answers again would.
 */
function silence(peer: RTCPeerConnection): () => void {
  let silenced = true;
  const protocols = (
    peer.iceTransports[0]?.connection as unknown as {
      protocols: Array<{
        transport: { send: (...args: Array<unknown>) => Promise<void> };
      }>;
    }
  ).protocols;
  expect(protocols.length).toBeGreaterThan(0);
  for (const { transport } of protocols) {
    const send = transport.send.bind(transport);
    transport.send = (...args) =>
      silenced ? Promise.resolve() : send(...args);
  }
  return () => {
    silenced = false;
  };
}

test("a CLI exchange continues across a path silence that werift reports as disconnected", async () => {
  const sharedSecret = generateSharedSecret();
  const peers: Partial<Record<"inviter" | "acceptor", RTCPeerConnection>> = {};
  const open = (role: "inviter" | "acceptor"): Promise<MessageConnection> =>
    openWebRtcMessageConnection({
      location: {
        host: "127.0.0.1",
        port: broker.port,
        path: broker.path,
        key: broker.key,
        secure: false,
      },
      sharedSecret,
      role,
      iceServers: stunServer.iceServers,
      rendezvousTimeoutMs: 60_000,
      channelOpenTimeoutMs: 30_000,
      closeFlushTimeoutMs: 5_000,
      peerConnectionFactory: (configuration: WeriftPeerConfiguration) => {
        const peer = new RTCPeerConnection(configuration);
        peers[role] = peer;
        return peer;
      },
    });
  const [inviter, acceptor] = await Promise.all([
    open("inviter"),
    open("acceptor"),
  ]);
  openConnections.push(inviter, acceptor);
  await acceptor.send({ step: "before" });
  expect(await inviter.receive()).toEqual({ step: "before" });

  const inviterPeer = peers.inviter;
  const acceptorPeer = peers.acceptor;
  if (inviterPeer === undefined || acceptorPeer === undefined)
    throw new Error("a party opened its channel without building a peer");
  const inviterStates: Array<string> = [];
  inviterPeer.connectionStateChange.subscribe((state) => {
    inviterStates.push(state);
  });

  const restore = silence(acceptorPeer);
  await acceptor.send({ step: "during" });
  await vi.waitFor(() => expect(inviterStates).toContain("disconnected"), {
    timeout: DISCONNECTED_WITHIN_MS,
    interval: 100,
  });
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  restore();

  expect(await inviter.receive()).toEqual({ step: "during" });
  await inviter.send({ step: "after" });
  expect(await acceptor.receive()).toEqual({ step: "after" });
  await vi.waitFor(
    () => expect(inviterPeer.connectionState).toBe("connected"),
    {
      timeout: 10_000,
      interval: 100,
    },
  );
  expect(inviterStates).not.toContain("failed");
}, 120_000);

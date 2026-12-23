import { createSocket } from "node:dgram";

import {
  Message,
  RTCPeerConnection,
  classes,
  methods,
  parseMessage,
} from "werift";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";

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
 * werift's check of an incoming ICE Binding request, which it makes only on a
 * peer connection built with `sped`: a request with no MESSAGE-INTEGRITY is
 * dropped unanswered, and cannot switch the agent's role. Two parties meet
 * through the real broker over loopback, each building its peer connection
 * from the configuration the CLI hands its factory, so the options under test
 * are the ones a run uses. A party standing in for a CLI on werift's default
 * options -- no `sped`, DTLS 1.2 alone -- builds its peer connection from the
 * handed `iceServers` only. The assumption and its re-verification on a bump
 * are in docs/spec/WEBRTC_STACK.md.
 */

/** How long a forged request is given to draw an answer. */
const ANSWER_WINDOW_MS = 2_000;

/** werift's ICE tie-breaker is 64 bits; the largest one wins every conflict. */
const WINNING_TIE_BREAKER = 2n ** 64n - 1n;

type Role = "inviter" | "acceptor";
type PeerBuild = "cli" | "werift-default";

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

/** A connected pair, with the peer connection each party built. */
interface Pair {
  connections: Record<Role, MessageConnection>;
  peers: Record<Role, RTCPeerConnection>;
}

/**
 * Bring an inviter and an acceptor up through the broker, each building its
 * peer connection the way `builds` names, and carry one frame each way.
 */
async function connectedPair(builds: Record<Role, PeerBuild>): Promise<Pair> {
  const sharedSecret = generateSharedSecret();
  const peers: Partial<Record<Role, RTCPeerConnection>> = {};
  const open = (role: Role): Promise<MessageConnection> =>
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
        const peer =
          builds[role] === "cli"
            ? new RTCPeerConnection(configuration)
            : new RTCPeerConnection({ iceServers: configuration.iceServers });
        peers[role] = peer;
        return peer;
      },
    });
  const [inviter, acceptor] = await Promise.all([
    open("inviter"),
    open("acceptor"),
  ]);
  openConnections.push(inviter, acceptor);
  await exchangeOneFrameEachWay({ inviter, acceptor });
  const { inviter: inviterPeer, acceptor: acceptorPeer } = peers;
  if (inviterPeer === undefined || acceptorPeer === undefined)
    throw new Error("a party opened its channel without building a peer");
  return {
    connections: { inviter, acceptor },
    peers: { inviter: inviterPeer, acceptor: acceptorPeer },
  };
}

async function exchangeOneFrameEachWay(
  connections: Record<Role, MessageConnection>,
): Promise<void> {
  await connections.acceptor.send({ step: "hello", from: "acceptor" });
  expect(await connections.inviter.receive()).toEqual({
    step: "hello",
    from: "acceptor",
  });
  await connections.inviter.send({ step: "hello", from: "inviter" });
  expect(await connections.acceptor.receive()).toEqual({
    step: "hello",
    from: "inviter",
  });
}

/** What a peer's ICE agent did with one Binding request that had no integrity. */
interface ForgedRequestOutcome {
  /** Whether any answer with the request's transaction id came back. */
  answered: boolean;
  controllingBefore: boolean;
  controllingAfter: boolean;
}

/**
 * Send `peer`'s ICE agent, at its first local candidate and from a socket it
 * has never seen, a Binding request naming the session's usernames and
 * claiming the agent's own role with the winning tie-breaker, with a
 * FINGERPRINT and no MESSAGE-INTEGRITY. Answered, it switches a controlling
 * agent to controlled, or draws a 487 Role Conflict from a controlled one.
 */
async function sendUnauthenticatedBindingRequest(
  peer: RTCPeerConnection,
): Promise<ForgedRequestOutcome> {
  const agent = peer.iceTransports[0]?.connection;
  if (agent === undefined) throw new Error("the peer has no ICE transport");
  const candidate = agent.localCandidates[0];
  if (candidate === undefined)
    throw new Error("the peer's ICE agent has no local candidate");
  const controllingBefore = agent.iceControlling;
  const request = new Message(methods.BINDING, classes.REQUEST)
    .setAttribute("USERNAME", `${agent.localUsername}:${agent.remoteUsername}`)
    .setAttribute("PRIORITY", 1)
    .setAttribute(
      controllingBefore ? "ICE-CONTROLLING" : "ICE-CONTROLLED",
      WINNING_TIE_BREAKER,
    )
    .addFingerprint();
  const socket = createSocket("udp4");
  let answered = false;
  socket.on("message", (data) => {
    const reply = parseMessage(data);
    if (reply?.transactionId.equals(request.transactionId)) answered = true;
  });
  await new Promise<void>((resolve, reject) => {
    socket.send(request.bytes, candidate.port, candidate.host, (error) =>
      error ? reject(error) : resolve(),
    );
  });
  await new Promise((resolve) => setTimeout(resolve, ANSWER_WINDOW_MS));
  socket.close();
  return {
    answered,
    controllingBefore,
    controllingAfter: agent.iceControlling,
  };
}

test("each CLI party drops a Binding request with no MESSAGE-INTEGRITY and keeps its role", async () => {
  const pair = await connectedPair({ inviter: "cli", acceptor: "cli" });
  const outcomes = [
    await sendUnauthenticatedBindingRequest(pair.peers.inviter),
    await sendUnauthenticatedBindingRequest(pair.peers.acceptor),
  ];

  // One controlling and one controlled agent: both forms of the request ran.
  expect(outcomes.map((o) => o.controllingBefore).sort()).toEqual([
    false,
    true,
  ]);
  for (const outcome of outcomes) {
    expect(outcome.answered).toBe(false);
    expect(outcome.controllingAfter).toBe(outcome.controllingBefore);
  }
  await exchangeOneFrameEachWay(pair.connections);
}, 120_000);

test.each(["inviter", "acceptor"] as const)(
  "a CLI party exchanges frames with a partner on werift's default options as the %s, and only that partner answers the forged request",
  async (defaultRole) => {
    const cliRole: Role = defaultRole === "inviter" ? "acceptor" : "inviter";
    const pair = await connectedPair({
      [defaultRole]: "werift-default",
      [cliRole]: "cli",
    } as Record<Role, PeerBuild>);

    const cli = await sendUnauthenticatedBindingRequest(pair.peers[cliRole]);
    expect(cli.answered).toBe(false);
    expect(cli.controllingAfter).toBe(cli.controllingBefore);

    // The same request does reach an agent and draw an answer where `sped` is
    // off, so the silence above is the check and not a malformed request.
    const defaultPeer = await sendUnauthenticatedBindingRequest(
      pair.peers[defaultRole],
    );
    expect(defaultPeer.answered).toBe(true);

    await exchangeOneFrameEachWay(pair.connections);
  },
  120_000,
);

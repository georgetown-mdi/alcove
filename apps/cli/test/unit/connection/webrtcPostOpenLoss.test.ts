import { expect, test } from "vitest";

import { RTCPeerConnection } from "werift";

import { buildPeerConfiguration } from "../../../src/connection/webrtc/weriftPeer";

import type { RTCDataChannel } from "werift";
import type { TestContext } from "vitest";

// After the channel opens, the session counts the partner lost when the peer
// connection reaches `failed` or `closed`, and not on `disconnected`
// (weriftPeer.ts, the post-open state hook). Driven here over a real loopback
// pair built with the CLI's options: a partner silent for a few seconds takes
// this side to `disconnected`, which its packets flowing again undo; one
// silent past werift's consent window takes it on to `failed`, which they do
// not, and so does one lost while this side still reads `connecting`.

/**
 * An unreachable STUN entry: nothing listens on this loopback port, so werift
 * gathers host candidates only rather than selecting its built-in default.
 */
const HOST_ONLY_ICE = [{ urls: "stun:127.0.0.1:3478" }];

/** werift's consent window: RFC 7675's 30 s since the last answered check. */
const CONSENT_WINDOW_MS = 30_000;

/**
 * Two werift peers on loopback with a data channel open between them, closed
 * when the test that opened them ends. `prepareLocal` runs before the
 * descriptions are exchanged.
 */
async function openLoopbackPair(
  onTestFinished: TestContext["onTestFinished"],
  prepareLocal?: (local: RTCPeerConnection) => void,
): Promise<{
  local: RTCPeerConnection;
  remote: RTCPeerConnection;
  channel: RTCDataChannel;
}> {
  const local = new RTCPeerConnection(buildPeerConfiguration(HOST_ONLY_ICE));
  const remote = new RTCPeerConnection(buildPeerConfiguration(HOST_ONLY_ICE));
  onTestFinished(async () => {
    for (const peer of [local, remote]) await peer.close().catch(() => {});
  });
  local.onicecandidate = ({ candidate }) => {
    if (candidate) void remote.addIceCandidate(candidate);
  };
  remote.onicecandidate = ({ candidate }) => {
    if (candidate) void local.addIceCandidate(candidate);
  };
  prepareLocal?.(local);
  const channel = local.createDataChannel("loss", { ordered: true });
  const opened = new Promise<void>((resolve) => {
    channel.onopen = () => resolve();
  });
  // Trickled rather than gathered first, so the unreachable STUN entry's
  // timeout is not spent before the descriptions are exchanged.
  const offer = await local.createOffer();
  void local.setLocalDescription(offer);
  await remote.setRemoteDescription(offer);
  const answer = await remote.createAnswer();
  void remote.setLocalDescription(answer);
  await local.setRemoteDescription(answer);
  await opened;
  return { local, remote, channel };
}

/**
 * Drop everything `peer` sends -- ICE checks, their answers and data alike --
 * until the returned function is called, as a partner cut off from the network
 * and then reconnected would.
 */
function silence(peer: RTCPeerConnection): () => void {
  let silenced = true;
  const protocols = (
    peer as unknown as {
      iceTransports: Array<{
        connection: {
          protocols: Array<{
            transport: { send: (...args: Array<unknown>) => Promise<void> };
          }>;
        };
      }>;
    }
  ).iceTransports[0].connection.protocols;
  expect(protocols.length).toBeGreaterThan(0);
  for (const protocol of protocols) {
    const send = protocol.transport.send.bind(protocol.transport);
    protocol.transport.send = (...args) =>
      silenced ? Promise.resolve() : send(...args);
  }
  return () => {
    silenced = false;
  };
}

/**
 * Keep `peer` at `connecting` with its channel open. werift reports
 * `connected` once its own start of the SCTP association returns, some
 * milliseconds after the channel can open; this start never returns.
 */
function holdAtConnecting(peer: RTCPeerConnection): void {
  const { sctpManager } = peer as unknown as {
    sctpManager: { connectSctp: () => Promise<void> };
  };
  const connectSctp = sctpManager.connectSctp.bind(sctpManager);
  sctpManager.connectSctp = () => {
    void connectSctp().catch(() => {});
    return new Promise<void>(() => {});
  };
}

/**
 * Record `peer`'s connection states from this call on, with a wait for the
 * first one equal to `state` that fails after `timeoutMs`.
 */
function watchStates(peer: RTCPeerConnection): {
  states: Array<string>;
  reached: (state: string, timeoutMs: number) => Promise<void>;
} {
  const states: Array<string> = [];
  const waiters: Array<() => void> = [];
  peer.onconnectionstatechange = () => {
    states.push(peer.connectionState);
    for (const wake of waiters.splice(0)) wake();
  };
  const reached = async (state: string, timeoutMs: number): Promise<void> => {
    const deadline = Date.now() + timeoutMs;
    while (!states.includes(state)) {
      if (Date.now() >= deadline)
        throw new Error(`no ${state} within ${timeoutMs} ms: ${states}`);
      await new Promise<void>((resolve) => {
        waiters.push(resolve);
        setTimeout(resolve, 250);
      });
    }
  };
  return { states, reached };
}

// These tests mostly wait on werift's clock, each on its own pair of peers, so
// they wait side by side.
test.concurrent(
  "a partner silent for a few seconds takes the connection to disconnected, which its answering again undoes",
  async ({ expect, onTestFinished }) => {
    const { local, remote } = await openLoopbackPair(onTestFinished);
    expect(local.connectionState).toBe("connected");
    const watched = watchStates(local);

    const restore = silence(remote);
    await watched.reached("disconnected", CONSENT_WINDOW_MS - 10_000);
    restore();
    await watched.reached("connected", 10_000);
    expect(watched.states).toEqual(["disconnected", "connected"]);
  },
  CONSENT_WINDOW_MS + 15_000,
);

test.concurrent(
  "a partner silent past the consent window fails the connection, which does not recover",
  async ({ expect, onTestFinished }) => {
    const { local, remote } = await openLoopbackPair(onTestFinished);
    expect(local.connectionState).toBe("connected");
    const watched = watchStates(local);
    const states = watched.states;

    const restore = silence(remote);
    const silencedAt = Date.now();
    await watched.reached("failed", CONSENT_WINDOW_MS + 10_000);
    // The window runs from the last answered check, up to one check interval
    // (at most 6 s) before the silence began, so the failure lands well past
    // any single unanswered check.
    expect(Date.now() - silencedAt).toBeGreaterThanOrEqual(
      CONSENT_WINDOW_MS - 10_000,
    );
    expect(states).toEqual(["disconnected", "failed"]);

    // More than one consent-check interval (werift: about 5 s) with the
    // partner answering again.
    restore();
    await new Promise((resolve) => setTimeout(resolve, 7_000));
    expect(local.connectionState).toBe("failed");
    expect(states).toEqual(["disconnected", "failed"]);
  },
  CONSENT_WINDOW_MS + 120_000,
);

test.concurrent(
  "a partner lost while the state still reads connecting fails the connection",
  async ({ expect, onTestFinished }) => {
    const { local, remote, channel } = await openLoopbackPair(
      onTestFinished,
      holdAtConnecting,
    );
    expect(channel.readyState).toBe("open");
    expect(local.connectionState).toBe("connecting");
    const watched = watchStates(local);

    silence(remote);
    await watched.reached("failed", CONSENT_WINDOW_MS + 10_000);
    expect(watched.states).toEqual(["failed"]);
  },
  CONSENT_WINDOW_MS + 15_000,
);

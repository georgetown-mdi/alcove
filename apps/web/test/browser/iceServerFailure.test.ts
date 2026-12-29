/// <reference types="@vitest/browser-playwright/context" />

import { expect, inject, test } from "vitest";

import Peer from "peerjs";

import { ConnectionError } from "@alcove/errors/errors";
import { deriveRendezvousPeerId } from "@alcove/webrtc/rendezvous";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  PartnerNoShowError,
  waitForIncomingConnection,
} from "@psi/transport/waitForConnection";
import { DEFAULT_RELAY_SWITCH_LABEL } from "@psi/transport/defaultRelaySwitch";
import { NO_DIRECT_CONNECTION_TITLE } from "@exchange/webFailureRemedy";
import { dialAsAcceptor } from "@psi/transport/rendezvous";
import { failedWithDefaultRelayOff } from "@psi/transport/iceGathering";
import { failureFor } from "@exchange/runFailure";
import { guardInboundConnections } from "@psi/transport/inboundConnections";
import { openPeerMessageConnection } from "@psi/transport/peerMessageConnection";

import { canReachServer } from "../utils/pspiFixtures.js";

import type { PeerOptions } from "peerjs";

/**
 * A browser exchange whose only relay cannot be reached, in real Chromium over
 * the standalone broker: both seats fail naming the relay url and the error the
 * browser reported for it, rather than a bare open timeout. A seat with no
 * relay, the site's relay switched off, fails with an alert whose own message
 * names the switch instead.
 *
 * Both peers run on one machine, where a host candidate would connect them
 * whatever the relay does, so each is held to relay candidates alone -- the
 * position of a party whose network leaves the relay as the only path.
 */

// Published by the browser project's globalSetup; absent, the probe below
// skips the suite.
const brokerPort = inject("signalingBrokerPort") ?? 0;
const brokerHost = "127.0.0.1";
const hostString = `http://${brokerHost}:${String(brokerPort)}`;

/** A TLS relay under a reserved name that never resolves (RFC 6761), which
 * Chromium reports as an `icecandidateerror` within a fraction of a second. */
const UNREACHABLE_RELAY_URL = "turns:relay.invalid:443";

/** Well past Chromium's report of the unresolvable relay, short of the
 * defaults. */
const OPEN_TIMEOUT_MS = 8_000;

function relayOnly(options: PeerOptions): PeerOptions {
  return {
    ...options,
    config: { ...options.config, iceTransportPolicy: "relay" },
  };
}

function expectNamesRelay(error: unknown): void {
  expect(error).toBeInstanceOf(ConnectionError);
  const message = (error as ConnectionError).message;
  expect(message).toContain("no relay candidate was gathered");
  expect(message).toContain(UNREACHABLE_RELAY_URL);
  expect(message).toMatch(/\(error \d+: [^)]+\)/);
  expect(message).not.toContain("timed out");
  expect(failureCauseOf(error)).toEqual({
    kind: "no-direct-connection",
    relay: "turn",
  });
}

test(
  "both seats name the unreachable relay and the browser's error",
  { timeout: 60_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const secret = generateSharedSecret();
    const relay = { turn: [UNREACHABLE_RELAY_URL], stun: [] };

    const inviterPeer = new Peer(
      await deriveRendezvousPeerId(secret, "inviter"),
      relayOnly({
        host: brokerHost,
        port: brokerPort,
        path: "/api/",
        config: {
          iceServers: [
            { urls: [UNREACHABLE_RELAY_URL], username: "u", credential: "c" },
          ],
        },
      }),
    );
    guardInboundConnections(
      inviterPeer,
      await deriveRendezvousPeerId(secret, "acceptor"),
    );
    try {
      await new Promise<void>((resolve, reject) => {
        inviterPeer.once("open", () => resolve());
        inviterPeer.once("error", reject);
      });
      const reached: Array<string> = [];
      const inviterSide = waitForIncomingConnection(inviterPeer, {
        onPartnerReached: () => reached.push("inviter"),
      }).then((conn) =>
        openPeerMessageConnection(conn, { openTimeoutMs: OPEN_TIMEOUT_MS }),
      );
      const acceptorSide = dialAsAcceptor(
        secret,
        {
          channel: "webrtc",
          host: brokerHost,
          port: brokerPort,
          path: "/api/",
        },
        {
          relay,
          openTimeoutMs: OPEN_TIMEOUT_MS,
          onPartnerReached: () => reached.push("acceptor"),
          peerFactory: (id, options) => new Peer(id, relayOnly(options)),
        },
      );
      const [inviterResult, acceptorResult] = await Promise.allSettled([
        inviterSide,
        acceptorSide,
      ]);
      expect(inviterResult.status).toBe("rejected");
      expect(acceptorResult.status).toBe("rejected");
      if (inviterResult.status === "rejected")
        expectNamesRelay(inviterResult.reason);
      if (acceptorResult.status === "rejected")
        expectNamesRelay(acceptorResult.reason);
      // Each seat was told of a partner no connection opened to.
      expect(reached.sort()).toEqual(["acceptor", "inviter"]);
    } finally {
      inviterPeer.destroy();
    }
  },
);

test(
  "a dial to an inviter that never registers reaches no partner",
  { timeout: 60_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    let reached = 0;
    const failure: unknown = await dialAsAcceptor(
      generateSharedSecret(),
      {
        channel: "webrtc",
        host: brokerHost,
        port: brokerPort,
        path: "/api/",
      },
      {
        retryDelayMs: 120_000,
        totalTimeoutMs: 40_000,
        onPartnerReached: () => (reached += 1),
      },
    ).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(PartnerNoShowError);
    expect(reached).toBe(0);
  },
);

test(
  "a run with the site's relay switched off that does not connect names the setting that turns it on",
  { timeout: 60_000 },
  async (ctx) => {
    if (!(await canReachServer(hostString)))
      return ctx.skip(
        `PeerJS coordination server at ${hostString} unreachable`,
      );
    const secret = generateSharedSecret();
    const inviterPeer = new Peer(
      await deriveRendezvousPeerId(secret, "inviter"),
      relayOnly({ host: brokerHost, port: brokerPort, path: "/api/" }),
    );
    try {
      await new Promise<void>((resolve, reject) => {
        inviterPeer.once("open", () => resolve());
        inviterPeer.once("error", reject);
      });
      const failure: unknown = await dialAsAcceptor(
        secret,
        {
          channel: "webrtc",
          host: brokerHost,
          port: brokerPort,
          path: "/api/",
        },
        {
          defaultRelayOff: true,
          openTimeoutMs: 3_000,
          totalTimeoutMs: 20_000,
          peerFactory: (id, options) => new Peer(id, relayOnly(options)),
        },
      ).catch((err: unknown) => err);
      expect(failure).toBeInstanceOf(Error);
      expect(failedWithDefaultRelayOff(failure)).toBe(true);
      expect((failure as Error).message).not.toContain(
        DEFAULT_RELAY_SWITCH_LABEL,
      );
      const alert = failureFor("exchange", failure, {
        channel: "browser",
        seat: "acceptor",
      });
      expect(alert.title).toBe(NO_DIRECT_CONNECTION_TITLE);
      expect(alert.retryStep).toContain(
        `Turn on "${DEFAULT_RELAY_SWITCH_LABEL}" below`,
      );
      expect(alert.reportedCause).toBe(
        "timed out opening a connection to the inviter",
      );
    } finally {
      inviterPeer.destroy();
    }
  },
);

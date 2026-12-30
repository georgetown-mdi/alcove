/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, inject, test, vi } from "vitest";

import Peer from "peerjs";

import { deriveRendezvousPeerId } from "@alcove/webrtc/rendezvous";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { dialAsAcceptor, listenAsInviter } from "@psi/transport/rendezvous";
import { boundPeerSignaling } from "@psi/transport/signalingBounds";
import { waitForIncomingConnection } from "@psi/transport/waitForConnection";

import { canReachServer } from "../utils/pspiFixtures.js";

import type { PeerOptions } from "peerjs";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";

/**
 * A run whose id the coordination server holds for another connection, in real
 * Chromium over the standalone broker. No ICE server is contacted: each peer
 * is built with none, and both run on one machine.
 */

// Published by the browser project's globalSetup; absent, the probe below
// skips the suite.
const brokerPort = inject("signalingBrokerPort") ?? 0;
const brokerHost = "127.0.0.1";
const hostString = `http://${brokerHost}:${String(brokerPort)}`;
const endpoint: WebRTCEndpoint = {
  channel: "webrtc",
  host: brokerHost,
  port: brokerPort,
  path: "/api/",
};

const peers: Array<Peer> = [];

function hermeticPeer(id: string, options: PeerOptions): Peer {
  const peer = boundPeerSignaling(
    new Peer(id, { ...options, config: { ...options.config, iceServers: [] } }),
  );
  peers.push(peer);
  return peer;
}

/** Take `id` at the broker, as a run that was cut off still holds its own. */
async function hold(id: string): Promise<Peer> {
  const holder = hermeticPeer(id, {
    host: brokerHost,
    port: brokerPort,
    path: "/api/",
  });
  await new Promise<void>((resolve, reject) => {
    holder.once("open", () => resolve());
    holder.once("error", reject);
  });
  return holder;
}

afterEach(() => {
  for (const peer of peers.splice(0)) peer.destroy();
});

describe.each(["inviter", "acceptor"] as const)("the %s", (side) => {
  /** Hold this side's id, then start its run and wait for the refusal. */
  async function startHeld() {
    const secret = generateSharedSecret();
    const holder = await hold(await deriveRendezvousPeerId(secret, side));
    const cancel = new AbortController();
    const onIdHeld = vi.fn();
    const onIdFreed = vi.fn();
    const options = {
      signal: cancel.signal,
      peerFactory: hermeticPeer,
      onIdHeld,
      onIdFreed,
    };
    const startPartner = async () => {
      if (side !== "acceptor") return;
      const partner = await listenAsInviter(secret, endpoint, {
        peerFactory: hermeticPeer,
      });
      waitForIncomingConnection(partner).catch(() => undefined);
    };
    const run =
      side === "inviter"
        ? listenAsInviter(secret, endpoint, options)
        : dialAsAcceptor(secret, endpoint, options).then(([peer]) => peer);
    const settled = run.then(
      (peer) => ({ peer }),
      (error: unknown) => ({ error }),
    );
    await vi.waitFor(() => expect(onIdHeld).toHaveBeenCalled(), {
      timeout: 10_000,
    });
    return { holder, cancel, onIdHeld, onIdFreed, startPartner, settled };
  }

  test(
    "states the refusal once, and its admission before any partner",
    { timeout: 60_000 },
    async (ctx) => {
      if (!(await canReachServer(hostString)))
        return ctx.skip(`coordination server at ${hostString} unreachable`);
      const { holder, onIdHeld, onIdFreed, startPartner, settled } =
        await startHeld();
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      expect(onIdFreed).not.toHaveBeenCalled();
      holder.destroy();
      await vi.waitFor(() => expect(onIdFreed).toHaveBeenCalledTimes(1), {
        timeout: 20_000,
      });
      await startPartner();
      expect(await settled).toMatchObject({ peer: { open: true } });
      expect(onIdHeld).toHaveBeenCalledTimes(1);
      expect(onIdFreed).toHaveBeenCalledTimes(1);
    },
  );

  test(
    "stops trying when it is cancelled",
    { timeout: 60_000 },
    async (ctx) => {
      if (!(await canReachServer(hostString)))
        return ctx.skip(`coordination server at ${hostString} unreachable`);
      const { cancel, settled } = await startHeld();
      cancel.abort();
      const ended = await settled;
      expect(ended).toMatchObject({
        error: { message: "connecting to the coordination server was aborted" },
      });
      expect(
        failureCauseOf("error" in ended ? ended.error : undefined),
      ).toBeUndefined();
    },
  );
});

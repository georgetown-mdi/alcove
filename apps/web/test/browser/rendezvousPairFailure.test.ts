/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, inject, test, vi } from "vitest";

import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { canReachServer } from "../utils/pspiFixtures.js";
import { connectRendezvousPair } from "../utils/rendezvousPair.js";

/**
 * The pair helper the real-stack WebRTC suites stand on: a WebRTC step that
 * fails on the inviter's side must fail the helper at once, naming the
 * browser's exception, rather than leave the acceptor waiting out the test's
 * timeout with the inviter's error unhandled.
 */

const addressInfo = {
  address: "127.0.0.1",
  port: inject("signalingBrokerPort") ?? 0,
};
const hostString = `http://${addressInfo.address}:${String(addressInfo.port)}`;

afterEach(() => {
  vi.restoreAllMocks();
});

test("an inviter that cannot answer fails the pair at once, naming the exception", async (ctx) => {
  if (!(await canReachServer(hostString)))
    return ctx.skip(`PeerJS coordination server at ${hostString} unreachable`);
  vi.spyOn(RTCPeerConnection.prototype, "createAnswer").mockRejectedValue(
    new DOMException("answer refused by the test", "InvalidStateError"),
  );

  const started = performance.now();
  await expect(
    connectRendezvousPair(generateSharedSecret(), addressInfo),
  ).rejects.toThrow(
    /the inviter's peer failed before the pair connected: .*InvalidStateError: answer refused by the test/,
  );
  // Well under any test timeout: the failure is reported, not waited out.
  expect(performance.now() - started).toBeLessThan(10_000);
});

import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { MIN_CHUNK_RESIDENT_BYTES } from "@alcove/connection/binaryPackBounds";
import { encodeBinaryPackValue } from "../../src/connection/binaryPackEncode.ts";
import {
  PEERJS_CHUNK_MTU,
  PSI_ENCODED_ELEMENT_BYTES,
  PSI_REQUEST_FRAMING_BYTES,
  PSI_SET_MAX_FRAMING_BYTES,
  binaryPackByteStringLength,
  webrtcFrameReceiveCharge,
} from "@alcove/connection/webrtcOutboundBound";
import { InProcessPsiEngine } from "../../src/psi/psiEngine.ts";

const psiLibrary = await PSI();

// The largest frame, and the largest set, the bound admits. Derived by walking
// the charge rather than restated from the spec, and pinned so a change to the
// charge or the bound is a deliberate edit here and in
// docs/spec/LINKAGE_MEMORY.md.
// The fewest bytes the packed frame of a set of `n` elements can take.
function minimumPsiSetFrameBytes(n: number): number {
  return binaryPackByteStringLength(n * PSI_ENCODED_ELEMENT_BYTES);
}

test("a byte array packs to the length the encoder writes", () => {
  for (const length of [0, 1, 15, 16, 0xffff, 0x10000, 70_000]) {
    expect(binaryPackByteStringLength(length)).toBe(
      encodeBinaryPackValue(new Uint8Array(length)).byteLength,
    );
  }
});

test("the charge covers the widest chunk envelope PeerJS can write", () => {
  // The envelope PeerJS wraps each slice in, with every integer at the widest
  // marker BinaryPack has: the most any chunk of a frame can cost a receiver
  // that counts whole datagrams.
  const widest = 2 ** 52;
  const envelope = (slice: number): number =>
    encodeBinaryPackValue({
      __peerData: widest,
      n: widest,
      data: new Uint8Array(slice),
      total: widest,
    }).byteLength;
  const charged = (slice: number): number =>
    Math.max(envelope(slice), MIN_CHUNK_RESIDENT_BYTES);
  for (const lastSlice of [1, 15, 16, 200, 250, PEERJS_CHUNK_MTU]) {
    for (const chunks of [2, 3, 17]) {
      const frame = (chunks - 1) * PEERJS_CHUNK_MTU + lastSlice;
      expect(webrtcFrameReceiveCharge(frame)).toBeGreaterThanOrEqual(
        (chunks - 1) * charged(PEERJS_CHUNK_MTU) + charged(lastSlice),
      );
    }
  }
  // Exact for a full slice: the charge is the widest envelope, no more.
  expect(webrtcFrameReceiveCharge(2 * PEERJS_CHUNK_MTU)).toBe(
    2 * charged(PEERJS_CHUNK_MTU),
  );
});

test("every set frame the PSI library builds is within the lengths the checks assume", async () => {
  // The largest set one frame holds is the largest count whose fewest bytes
  // fit one frame, so it holds only while every frame the library builds is
  // at least that long.
  // Driven against the real serializer, every message a round sends a set in.
  for (const n of [0, 1, 4, 100, 1000]) {
    const values = Array.from({ length: n }, (_unused, i) => `value-${i}`);
    const sender = new InProcessPsiEngine(
      psiLibrary,
      "starter",
      "server",
      "identifier-revealing",
    );
    const receiver = new InProcessPsiEngine(
      psiLibrary,
      "joiner",
      "client",
      "identifier-revealing",
    );
    const { setup } = await sender.createServerSetup(values);
    const request = await receiver.createClientRequest(values);
    const response = await sender.processClientRequest(request);
    for (const frame of [setup, request, response]) {
      expect(
        binaryPackByteStringLength(frame.byteLength),
      ).toBeGreaterThanOrEqual(minimumPsiSetFrameBytes(n));
      // The set byte bound a receiver holds a set to rests on this ceiling.
      expect(frame.byteLength).toBeLessThanOrEqual(
        n * PSI_ENCODED_ELEMENT_BYTES + PSI_SET_MAX_FRAMING_BYTES,
      );
    }
    // The response is exactly the per-element bytes: the bound is tight.
    expect(response.byteLength).toBe(n * PSI_ENCODED_ELEMENT_BYTES);
    // The single-pass request cap and the reply's response term rest on these.
    expect(request.byteLength).toBe(
      n * PSI_ENCODED_ELEMENT_BYTES + PSI_REQUEST_FRAMING_BYTES,
    );
    sender.dispose();
    receiver.dispose();
  }
}, 30_000);

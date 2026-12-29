import { expect, test } from "vitest";

import { runKex, supportedVersions } from "@alcove/session/kex";
import { KEX_MESSAGE_MAX_BYTES } from "@alcove/connection/frameSize";
import { encodeHello } from "@alcove/connection/versionHello";

import { BEHIND_NOTICE_MAX_COUNT } from "@alcove/session/rotationHistory";
import { toBase64Url } from "@alcove/crypto-primitives/crypto";
import { AuthenticationError, ConnectionError } from "@alcove/errors/errors";
import {
  createMessagePipe,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import { packValue } from "@alcove/webrtc/peerjsWire";

import { BoundedInboundFrames } from "@alcove/webrtc/webrtcInboundBounds";

// Generic, non-oracular failure message every authentication failure raises.
const GENERIC_FAILURE = "key exchange authentication failed";

// Two distinct 32-byte pre-shared secrets for the matching / mismatching cases.
const PSK_A = new Uint8Array(32).fill(0x42);

const ECDH_P256 = { name: "ECDH", namedCurve: "P-256" } as const;

// --- P-256 helpers -----------------------------------------------------------

/** A fresh ephemeral pair, mirroring what runKex generates internally. */
async function generateEphemeral(): Promise<{
  privateKey: CryptoKey;
  publicKey: Uint8Array<ArrayBuffer>;
}> {
  const pair = await crypto.subtle.generateKey(ECDH_P256, false, ["deriveKey"]);
  return {
    privateKey: pair.privateKey,
    publicKey: new Uint8Array(
      await crypto.subtle.exportKey("raw", pair.publicKey),
    ),
  };
}

// --- Version hello helpers ---------------------------------------------------

// The hello runKex sends by default, which a hand-rolled peer sends too, and
// the prologue the two then share.
const HELLO = encodeHello(supportedVersions());
const HELLO_WIRE = toBase64Url(HELLO);
const SUITE = String(supportedVersions().kex[0]);

/** A hello at the hello's 1,024-byte limit, as base64url. */
const HELLO_AT_LIMIT = "A".repeat(Math.ceil(1024 / 3) * 4);

/** The three messages of a completed handshake offering `offer`, each hello
 * replaced by one at the hello's limit. */
async function handshakeMessagesWithHelloAtLimit(
  offer: ReturnType<typeof supportedVersions>,
): Promise<Array<Record<string, unknown>>> {
  const [connA, connB] = createMessagePipe();
  const sent: Array<Record<string, unknown>> = [];
  for (const conn of [connA, connB]) {
    const send = conn.send.bind(conn);
    conn.send = (message) => {
      sent.push(message as Record<string, unknown>);
      return send(message);
    };
  }
  const results = await Promise.allSettled([
    runKex(connA, "initiator", PSK_A, false, { history: [] }, offer),
    runKex(connB, "responder", PSK_A, false, { history: [] }, offer),
  ]);
  expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
  expect(sent.map((m) => m.kexMsg)).toEqual(["1", "2", "3"]);
  return sent.map((m) => ("hello" in m ? { ...m, hello: HELLO_AT_LIMIT } : m));
}

test.each([
  ["suite 3", supportedVersions(), [1490, 1662, 150]],
  [
    "suites 3 and 4",
    supportedVersions({ mlKem1024Available: true }),
    [3673, 3753, 150],
  ],
])(
  "each key-exchange message offering %s, packed for a WebRTC or relay channel with its hello at the hello's limit, fits KEX_MESSAGE_MAX_BYTES",
  async (_name, offer, handshakeSizes) => {
    // A WebRTC or relay channel packs each message with BinaryPack and holds a
    // frame that is not binary to KEX_MESSAGE_MAX_BYTES until the channel is
    // encrypted.
    const sent = await handshakeMessagesWithHelloAtLimit(offer);
    const proof = "A".repeat(43);
    const aborts: Array<Record<string, unknown>> = [
      { kexMsg: "abort" },
      { kexMsg: "abort", hello: HELLO_AT_LIMIT },
      { kexMsg: "abort", historyProof: proof },
      {
        kexMsg: "abort",
        behindNotice: { count: BEHIND_NOTICE_MAX_COUNT, tag: proof },
      },
    ];
    const handshake = sent.map((m) => packValue(m).byteLength);
    const abortSizes = aborts.map((m) => packValue(m).byteLength);
    expect(handshake).toEqual(handshakeSizes);
    expect(abortSizes).toEqual([14, 1391, 73, 89]);
    expect(Math.max(...handshake, ...abortSizes)).toBe(handshakeSizes[1]);
    expect(Math.max(...handshake, ...abortSizes)).toBeLessThanOrEqual(
      KEX_MESSAGE_MAX_BYTES,
    );
  },
);

// --- Message 1 through the WebRTC and relay decoder ---------------------------

// The transports behind a WebRTC or relay exchange deliver message 1 through
// `@alcove/webrtc`'s BinaryPack encoder and the bounded inbound decoder, so
// these tests send it the same way.

/** BinaryPack text-string bytes for a short key or value. */
function packText(text: string): number[] {
  const bytes = [...new TextEncoder().encode(text)];
  if (bytes.length > 15) throw new Error("text too long for the short form");
  return [0xb0 + bytes.length, ...bytes];
}

/** BinaryPack bytes for a map, which may repeat a key; a null value is nil. */
function packMapBytes(pairs: Array<[string, string | null | number[]]>) {
  const out = [0x80 + pairs.length];
  for (const [key, value] of pairs) {
    out.push(...packText(key));
    if (value === null) out.push(0xc0);
    else if (typeof value === "string") out.push(...bigText(value));
    else out.push(...value);
  }
  return out;
}

/** BinaryPack text-string bytes using the 16-bit length form. */
function bigText(text: string): number[] {
  const bytes = [...new TextEncoder().encode(text)];
  if (bytes.length <= 15) return packText(text);
  return [0xd8, bytes.length >> 8, bytes.length & 0xff, ...bytes];
}

/** Decode one datagram as a WebRTC or relay data channel does. */
function decodeAsTransport(bytes: Uint8Array): unknown {
  const outcome = new BoundedInboundFrames().accept(bytes);
  if (outcome.kind !== "frame") throw new Error(`not a frame: ${outcome.kind}`);
  return outcome.value;
}

test("a responder refuses a decoder-delivered message 1 whose share map repeats the reserved key", async () => {
  const eph = await generateEphemeral();
  const share = toBase64Url(eph.publicKey);
  const map = packMapBytes([
    ["__proto__", null],
    ["__proto__", "x"],
    [SUITE, share],
  ]);
  const bytes = Uint8Array.from(
    packMapBytes([
      ["kexMsg", "1"],
      ["hello", HELLO_WIRE],
      ["e", map],
      ["reqEnc", [0xc2]],
    ]),
  );
  const delivered = decodeAsTransport(bytes) as { e: object };
  // The decoder yields the repeated key as an own member.
  expect(Object.getOwnPropertyNames(delivered.e)).toContain("__proto__");
  const [connA, connB] = createMessagePipe();
  const responder = runKex(connB, "responder", PSK_A, false);
  responder.catch(() => {});
  await connA.send(delivered);
  const err = await responder.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(AuthenticationError);
  expect((err as ConnectionError).message).toBe(GENERIC_FAILURE);
  expect(await connA.receive()).toEqual({ kexMsg: "abort" });
});

test("a decoder-delivered message 1 whose share map carries the reserved key once beside the listed suites cannot change the session key", async () => {
  const [iEnd, iPeer] = createMessagePipe();
  const [rPeer, rEnd] = createMessagePipe();
  const initiator = runKex(iEnd, "initiator", PSK_A, false);
  const responder = runKex(rEnd, "responder", PSK_A, false);
  const msg1 = (await iPeer.receive()) as {
    kexMsg: string;
    hello: string;
    e: Record<string, string>;
    reqEnc: boolean;
  };
  const wire: unknown = JSON.parse(
    JSON.stringify(msg1).replace('"e":{', '"e":{"__proto__":"x",'),
  );
  const delivered = decodeAsTransport(packValue(wire)) as {
    e: Record<string, string>;
  };
  // The decoder does not yield the member as an own member of the share map.
  expect(Object.getOwnPropertyNames(delivered.e)).toEqual(
    Object.getOwnPropertyNames(msg1.e),
  );
  await rPeer.send(delivered);
  const forward = async (
    from: MessageConnection,
    to: MessageConnection,
  ): Promise<void> => {
    try {
      for (;;) await to.send(await from.receive());
    } catch {
      // The pipe closed.
    }
  };
  const forwards = [forward(rPeer, iPeer), forward(iPeer, rPeer)];
  const [a, b] = await Promise.all([initiator, responder]);
  await Promise.allSettled([
    iEnd.close(),
    rEnd.close(),
    iPeer.close(),
    rPeer.close(),
  ]);
  await Promise.allSettled(forwards);
  expect(b.sessionKey).toEqual(a.sessionKey);
});

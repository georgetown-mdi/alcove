import { afterEach, expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";

import { MAX_WEBRTC_FRAME_BYTES } from "@alcove/connection/binaryPackBounds";
import {
  CHUNKED_ENVELOPE_VERSION,
  EncryptedMessageConnection,
} from "@alcove/session/encryptedMessageConnection";
import {
  AEAD_ENVELOPE_OVERHEAD_BYTES,
  aeadEnvelopeOverheadBytes,
} from "@alcove/connection/envelopeSize";
import { fileSyncMessageFileBytes } from "@alcove/connection/fileSyncOutboundBound";
import {
  MAX_FRAME_SIZE_BYTES,
  MAX_PSI_DECODE_ELEMENTS,
} from "@alcove/connection/frameSize";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { PSI_ELEMENT_BYTES } from "@alcove/connection/psiElementScan";
import {
  binaryPackByteStringLength,
  webrtcFrameExceedsBound,
} from "@alcove/connection/webrtcOutboundBound";
import { PeerAbortError } from "@alcove/errors/errors";
import {
  PSI_SET_TOO_LARGE_ABORT_REASON,
  sendAbort,
} from "@alcove/connection/partnerAbortFrame";
import { PSIParticipant } from "@alcove/psi/participant";

import { InProcessPsiEngine } from "@alcove/psi/psiEngine";
import {
  PSI_SET_PART_HEADER_BYTES,
  psiSetByteBound,
  psiSetPartPayloadBytes,
  psiSetParts,
  receivePsiSet,
} from "@alcove/psi/psiSetParts";
import { UNBOUNDED_PSI_ELEMENTS } from "@alcove/psi/testing/psiElementBounds";
import { readPartFrame } from "@alcove/psi/testing/matchedListPartFrames";

import type { MessageConnection } from "@alcove/connection/messageConnection";

const psiLibrary = await PSI();

const SESSION_KEY = new Uint8Array(32).fill(0x42) as Uint8Array<ArrayBuffer>;

afterEach(() => {
  vi.restoreAllMocks();
});

function bytes(count: number): Uint8Array {
  return Uint8Array.from({ length: count }, (_unused, i) => (i * 7) % 256);
}

/** `conn` stating the given partner bounds. */
function withBounds(
  conn: MessageConnection,
  bounds: { webRtc?: number; fileSync?: number },
): MessageConnection {
  return {
    send: (data) => conn.send(data),
    receive: (timeoutMs) => conn.receive(timeoutMs),
    close: () => conn.close(),
    outboundWebRtcFrameBound: () => bounds.webRtc,
    outboundFileSyncFrameBound: () => bounds.fileSync,
  };
}

function partsOf(set: Uint8Array, payloadBytes: number): Array<Uint8Array> {
  return [...psiSetParts(set, payloadBytes)];
}

test("a joined set's check that the partner's close ends raises the abort queued behind the set's parts", async () => {
  const [rawA, rawB] = createMessagePipe();
  const sessionKey = new Uint8Array(32).fill(7);
  const [a, b] = await Promise.all([
    EncryptedMessageConnection.create(rawA, sessionKey, "initiator"),
    EncryptedMessageConnection.create(rawB, sessionKey, "responder"),
  ]);
  for (const part of partsOf(bytes(25), 10)) await a.send(part);
  const received = receivePsiSet(
    b,
    "client",
    "response",
    25,
    undefined,
    async (_setBytes, connectionEnd) => {
      await sendAbort(a, [PSI_SET_TOO_LARGE_ABORT_REASON]);
      await a.close();
      await vi.waitFor(() => expect(connectionEnd()).toBeDefined());
      throw connectionEnd()!;
    },
  );
  const failure = await received.catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(PeerAbortError);
  expect((failure as PeerAbortError).partnerReason).toBe(
    PSI_SET_TOO_LARGE_ABORT_REASON,
  );
});

test("a part fills the transport's bound to the byte", () => {
  const [raw] = createMessagePipe();
  for (const envelope of [0, AEAD_ENVELOPE_OVERHEAD_BYTES]) {
    const overhead = PSI_SET_PART_HEADER_BYTES + envelope;
    const conn = (bounds: { webRtc?: number; fileSync?: number }) => ({
      ...withBounds(raw, bounds),
      outboundFrameOverheadBytes: () => envelope,
    });

    for (const webRtc of [4096, 70_000, MAX_WEBRTC_FRAME_BYTES]) {
      const payload = psiSetPartPayloadBytes(conn({ webRtc }));
      const fits = (p: number) =>
        !webrtcFrameExceedsBound(
          binaryPackByteStringLength(p + overhead),
          webRtc,
        );
      expect(fits(payload)).toBe(true);
      expect(fits(payload + 1)).toBe(false);
    }

    for (const fileSync of [4096, MAX_FRAME_SIZE_BYTES]) {
      const payload = psiSetPartPayloadBytes(conn({ fileSync }));
      expect(
        fileSyncMessageFileBytes(payload + PSI_SET_PART_HEADER_BYTES, envelope),
      ).toBe(fileSync);
    }

    expect(psiSetPartPayloadBytes(conn({ webRtc: 4096, fileSync: 2000 }))).toBe(
      psiSetPartPayloadBytes(conn({ fileSync: 2000 })),
    );
    expect(psiSetPartPayloadBytes(conn({}))).toBe(
      MAX_FRAME_SIZE_BYTES - overhead,
    );
  }
  expect(() =>
    psiSetPartPayloadBytes(withBounds(raw, { fileSync: 26 })),
  ).toThrow(/leaves no room for a PSI set part/);
});

test("at the real bounds, the largest set the decode admits goes in two message files or four WebRTC messages", () => {
  const [raw] = createMessagePipe();
  const largestSet = psiSetByteBound(Number.POSITIVE_INFINITY);
  expect(largestSet).toBe(MAX_PSI_DECODE_ELEMENTS * PSI_ELEMENT_BYTES);
  expect(largestSet).toBe(822_083_584);

  const fileSync = psiSetPartPayloadBytes({
    ...withBounds(raw, { fileSync: MAX_FRAME_SIZE_BYTES }),
    outboundFrameOverheadBytes: () => AEAD_ENVELOPE_OVERHEAD_BYTES,
  });
  expect(fileSync).toBe(536_870_832);
  expect(Math.ceil(largestSet / fileSync)).toBe(2);

  const webRtc = psiSetPartPayloadBytes(
    withBounds(raw, { webRtc: MAX_WEBRTC_FRAME_BYTES }),
  );
  expect(webRtc).toBe(267_532_665);
  expect(Math.ceil(largestSet / webRtc)).toBe(4);

  const wrappedWebRtc = psiSetPartPayloadBytes({
    ...withBounds(raw, { webRtc: MAX_WEBRTC_FRAME_BYTES }),
    outboundFrameOverheadBytes: () => AEAD_ENVELOPE_OVERHEAD_BYTES,
  });
  expect(AEAD_ENVELOPE_OVERHEAD_BYTES).toBe(30);
  expect(wrappedWebRtc).toBe(267_532_635);
  expect(Math.ceil(largestSet / wrappedWebRtc)).toBe(4);

  // Under the chunked envelope the overhead grows with the frame, 16 bytes a
  // chunk of 2^24, and is taken at the bound.
  const chunked = (frameBytes: number) =>
    aeadEnvelopeOverheadBytes(CHUNKED_ENVELOPE_VERSION, frameBytes);
  expect(chunked(MAX_FRAME_SIZE_BYTES)).toBe(10 + 16 * 32);
  const chunkedFileSync = psiSetPartPayloadBytes({
    ...withBounds(raw, { fileSync: MAX_FRAME_SIZE_BYTES }),
    outboundFrameOverheadBytes: chunked,
  });
  expect(chunkedFileSync).toBe(536_870_340);
  expect(Math.ceil(largestSet / chunkedFileSync)).toBe(2);
  const chunkedWebRtc = psiSetPartPayloadBytes({
    ...withBounds(raw, { webRtc: MAX_WEBRTC_FRAME_BYTES }),
    outboundFrameOverheadBytes: chunked,
  });
  expect(chunkedWebRtc).toBe(267_532_399);
  expect(Math.ceil(largestSet / chunkedWebRtc)).toBe(4);
});

test("under the chunked envelope a part's frame, its envelope taken at its own size, fits the bound", () => {
  const [raw] = createMessagePipe();
  const chunked = (frameBytes: number) =>
    aeadEnvelopeOverheadBytes(CHUNKED_ENVELOPE_VERSION, frameBytes);
  for (const fileSync of [4096, 33_554_500, MAX_FRAME_SIZE_BYTES]) {
    const payload = psiSetPartPayloadBytes({
      ...withBounds(raw, { fileSync }),
      outboundFrameOverheadBytes: chunked,
    });
    const frame = payload + PSI_SET_PART_HEADER_BYTES;
    expect(fileSyncMessageFileBytes(frame, chunked(frame))).toBeLessThanOrEqual(
      fileSync,
    );
  }
});

function values(count: number, prefix: string): Array<string> {
  return Array.from({ length: count }, (_unused, i) => `${prefix}-${i}`);
}

type Bounds = { webRtc?: number; fileSync?: number };

/**
 * One round between a starter holding `starterSet` and a joiner holding
 * `joinerSet`, over AEAD-wrapped connections stating `bounds`, recording every
 * frame each side sends. Resolves to each side's table, pairs sorted.
 */
async function round(
  starterSet: Array<string>,
  joinerSet: Array<string>,
  bounds: Bounds,
  countOnly = false,
): Promise<{ starter: unknown; joiner: unknown; sent: Array<unknown> }> {
  const [rawA, rawB] = createMessagePipe();
  const sent: Array<unknown> = [];
  // Recorded above the envelope, where each frame is what a round sent.
  const recording = (conn: EncryptedMessageConnection): MessageConnection => ({
    send: (data) => {
      sent.push(data);
      return conn.send(data);
    },
    receive: (timeoutMs) => conn.receive(timeoutMs),
    close: () => conn.close(),
    outboundWebRtcFrameBound: () => conn.outboundWebRtcFrameBound(),
    outboundFileSyncFrameBound: () => conn.outboundFileSyncFrameBound(),
    outboundFrameOverheadBytes: (frameBytes) =>
      conn.outboundFrameOverheadBytes(frameBytes),
  });
  const [a, b] = (
    await Promise.all([
      EncryptedMessageConnection.create(
        withBounds(rawA, bounds),
        SESSION_KEY,
        "initiator",
      ),
      EncryptedMessageConnection.create(
        withBounds(rawB, bounds),
        SESSION_KEY,
        "responder",
      ),
    ])
  ).map(recording);
  const mode = countOnly ? "count-only-permuted" : "identifier-revealing";
  const declared = {
    senderRecords: starterSet.length,
    receiverRecords: joinerSet.length,
  };
  const participant = (role: "starter" | "joiner") =>
    new PSIParticipant(
      role === "starter" ? "server" : "client",
      psiLibrary,
      { role, verbose: -1 },
      UNBOUNDED_PSI_ELEMENTS,
      new InProcessPsiEngine(
        psiLibrary,
        role,
        role === "starter" ? "server" : "client",
        mode,
      ),
    );
  const starter = participant("starter");
  const joiner = participant("joiner");
  const run = (
    p: PSIParticipant,
    conn: MessageConnection,
    set: Array<string>,
  ) =>
    countOnly
      ? p
          .countPermutedRound(conn, set, declared)
          .then(() => (p === joiner ? p.finishPermutedCount(1) : undefined))
      : p
          .identifyIntersection(conn, set)
          .then(([local, partner]) =>
            local.map((l, i) => [l, partner[i]]).sort((x, y) => x[0] - y[0]),
          );
  const [starterEnd, joinerEnd] = await Promise.all([
    run(starter, a, starterSet),
    run(joiner, b, joinerSet),
  ]);
  await a.close();
  await b.close();
  starter.dispose();
  joiner.dispose();
  return { starter: starterEnd, joiner: joinerEnd, sent };
}

/** The sent binary frames, the PSI set parts among them. */
function binaryFrames(sent: Array<unknown>): Array<Uint8Array> {
  return sent.filter(
    (frame): frame is Uint8Array => frame instanceof Uint8Array,
  );
}

test.each([
  ["a WebRTC message", { webRtc: 2048 }],
  ["a message file", { fileSync: 2048 }],
])(
  "a round whose sets exceed %s sends them in parts and matches as one-part sets do",
  async (_label, bounds: Bounds) => {
    const starterSet = values(300, "v");
    const joinerSet = [...values(150, "v"), ...values(150, "w")];
    const whole = await round(starterSet, joinerSet, {});
    const parted = await round(starterSet, joinerSet, bounds);

    expect(parted.starter).toEqual(whole.starter);
    expect(parted.joiner).toEqual(whole.joiner);
    expect((parted.starter as Array<unknown>).length).toBe(150);
    // Three sets of about 10 KiB in parts of about 2 KiB, every frame within
    // the bound once the envelope is added. The round's three index lists, of
    // 150 short entries each, are one part each.
    expect(
      binaryFrames(whole.sent).filter((frame) => !readPartFrame(frame)),
    ).toHaveLength(3);
    expect(
      binaryFrames(whole.sent).filter((frame) => readPartFrame(frame)),
    ).toHaveLength(3);
    expect(binaryFrames(parted.sent).length).toBeGreaterThan(15);
    for (const frame of binaryFrames(parted.sent)) {
      const envelope = aeadEnvelopeOverheadBytes(
        CHUNKED_ENVELOPE_VERSION,
        frame.byteLength,
      );
      if (bounds.webRtc !== undefined)
        expect(
          webrtcFrameExceedsBound(
            binaryPackByteStringLength(frame.byteLength + envelope),
            bounds.webRtc,
          ),
        ).toBe(false);
      else
        expect(
          fileSyncMessageFileBytes(frame.byteLength, envelope),
        ).toBeLessThanOrEqual(bounds.fileSync!);
    }

    const counted = await round(starterSet, joinerSet, bounds, true);
    expect(counted).toMatchObject({ starter: undefined, joiner: 150 });
  },
  60_000,
);

test("a round whose match table exceeds a WebRTC message sends it in parts and matches as a one-part table does", async () => {
  const starterSet = values(300, "v");
  const joinerSet = [...values(150, "v"), ...values(150, "w")];
  const whole = await round(starterSet, joinerSet, {});
  const parted = await round(starterSet, joinerSet, { webRtc: 512 });

  expect(parted.starter).toEqual(whole.starter);
  expect(parted.joiner).toEqual(whole.joiner);
  // The table's two index lists and the original-index list, 150 entries of
  // up to three digits each, every one of them in several parts.
  const lists = binaryFrames(parted.sent).flatMap((frame) => {
    const read = readPartFrame(frame);
    return read === undefined || read.header.index > 0 ? [] : [read.header];
  });
  expect(lists).toHaveLength(3);
  for (const header of lists) {
    expect(header.entries).toBe(150);
    expect(header.count).toBeGreaterThan(1);
  }
}, 30_000);

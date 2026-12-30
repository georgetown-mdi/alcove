import { describe, expect, test, vi } from "vitest";

import { EncryptedMessageConnection } from "@alcove/session/encryptedMessageConnection";
import { SINGLE_CALL_ENVELOPE_VERSION } from "@alcove/connection/envelopeSize";

import {
  fromEventConnection,
  type MessageConnection,
} from "@alcove/connection/messageConnection";

import { makeRendezvousPair } from "@alcove/file-sync/testing/fileSyncConnectionFixture";

// The inbound frame-size bound, lowered for one describe block so a frame of
// a few dozen bytes reaches it; every other test runs at the real bound.
const frameBound = vi.hoisted(() => ({
  lowered: undefined as number | undefined,
}));
vi.mock("@alcove/connection/frameSize", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@alcove/connection/frameSize")>();
  return {
    ...actual,
    get MAX_FRAME_SIZE_BYTES() {
      return frameBound.lowered ?? actual.MAX_FRAME_SIZE_BYTES;
    },
  };
});

// Views that state a length they do not hold. `binaryBytes` builds a fresh
// view of every value, which reads the real length, so these few are handed
// through as they are; every other value takes the real `binaryBytes`.
const statedLengthViews = vi.hoisted(() => new WeakSet<object>());
vi.mock("@alcove/connection/binaryValue", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@alcove/connection/binaryValue")>();
  return {
    ...actual,
    binaryBytes: (value: unknown) =>
      typeof value === "object" &&
      value !== null &&
      statedLengthViews.has(value)
        ? (value as Uint8Array<ArrayBuffer>)
        : actual.binaryBytes(value),
  };
});

// Fixed 32-byte session key for deterministic tests.
const SESSION_KEY = new Uint8Array(32).fill(0x42) as Uint8Array<ArrayBuffer>;

// This file drives envelope version 1, the single-call envelope; version 2,
// the chunked one, is driven in chunkedEnvelope.test.ts.
const V1_KEYING = {
  sessionKey: SESSION_KEY,
  negotiated: { kex: 3, protocol: 1, envelope: SINGLE_CALL_ENVELOPE_VERSION },
};

describe("over a file-sync connection", () => {
  async function wrapFileSync() {
    const { connA } = makeRendezvousPair(
      "00000000-0000-4000-8000-000000000001",
      {},
      "ffffffff-ffff-4fff-bfff-ffffffffffff",
      {},
      { pollingFrequency: 37 },
    );
    const markLastSentUnread = vi.spyOn(connA, "markLastSentUnread");
    const conn: MessageConnection = await EncryptedMessageConnection.create(
      fromEventConnection(connA),
      V1_KEYING,
      "initiator",
    );
    return { conn, markLastSentUnread };
  }

  test("the transport's inbound poll interval is read through the wrapper", async () => {
    const { conn } = await wrapFileSync();
    expect(conn.inboundPollIntervalMs?.()).toBe(37);
    await conn.close();
  });

  test("marking the last frame sent as unread reaches the transport", async () => {
    const { conn, markLastSentUnread } = await wrapFileSync();
    conn.markLastSentUnread?.();
    expect(markLastSentUnread).toHaveBeenCalledOnce();
    await conn.close();
  });
});

import { expect, test } from "vitest";

import { MAX_PEER_ID_BYTES } from "@alcove/connection-settings/connection";

import { peerIdLengthRefusal } from "../src/fileSyncRendezvous.ts";

test("MAX_PEER_ID_BYTES is the longest id whose derived names fit beside a one-byte partner id", () => {
  const partner = "x";
  expect(
    peerIdLengthRefusal("p".repeat(MAX_PEER_ID_BYTES), partner),
  ).toBeUndefined();
  expect(
    peerIdLengthRefusal("p".repeat(MAX_PEER_ID_BYTES + 1), partner),
  ).toBeDefined();
});

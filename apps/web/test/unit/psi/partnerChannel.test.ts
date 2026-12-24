import { describe, expect, test } from "vitest";

import { default as EventEmitter } from "eventemitter3";

import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";

import { partnerChannelRefusal } from "../../../src/psi/transport/partnerChannel.js";
import { waitForConnectionOpen } from "../../../src/psi/transport/waitForOpen.js";

import type { DataConnection } from "peerjs";

interface ChannelSettings {
  ordered?: boolean;
  maxRetransmits?: number | null;
  maxPacketLifeTime?: number | null;
}

class FakeConn extends EventEmitter {
  open = false;
  dataChannel: ChannelSettings | undefined;
}

function connWith(channel: ChannelSettings | undefined): {
  fake: FakeConn;
  conn: DataConnection;
} {
  const fake = new FakeConn();
  fake.dataChannel = channel;
  return { fake, conn: fake as unknown as DataConnection };
}

const RELIABLE = {
  ordered: true,
  maxRetransmits: null,
  maxPacketLifeTime: null,
};

const LOSSY: ReadonlyArray<[string, ChannelSettings]> = [
  ["unordered", { ...RELIABLE, ordered: false }],
  ["with maxRetransmits 0", { ...RELIABLE, maxRetransmits: 0 }],
  ["with maxRetransmits 3", { ...RELIABLE, maxRetransmits: 3 }],
  ["with maxPacketLifeTime 500", { ...RELIABLE, maxPacketLifeTime: 500 }],
  [
    "unordered with both limits",
    { ordered: false, maxRetransmits: 0, maxPacketLifeTime: 500 },
  ],
];

describe("partnerChannelRefusal", () => {
  test("takes an ordered channel that sets neither limit", () => {
    expect(partnerChannelRefusal(connWith(RELIABLE).conn)).toBeUndefined();
  });

  test("takes a channel that reports no limit as absent", () => {
    expect(
      partnerChannelRefusal(connWith({ ordered: true }).conn),
    ).toBeUndefined();
  });

  test.each(LOSSY)("refuses a channel %s", (_name, channel) => {
    const refusal = partnerChannelRefusal(connWith(channel).conn);
    expect(refusal?.kind).toBe("protocol");
    expect(failureCauseOf(refusal)).toEqual({
      kind: "partner-channel-not-reliable",
    });
    expect(refusal?.message).toBe(
      failureCauseSentence({ kind: "partner-channel-not-reliable" }),
    );
  });

  test("refuses a connection that holds no channel to read", () => {
    expect(
      failureCauseOf(partnerChannelRefusal(connWith(undefined).conn)),
    ).toEqual({ kind: "partner-channel-not-reliable" });
  });

  test.each(["ordered", "maxRetransmits", "maxPacketLifeTime"] as const)(
    "refuses a channel whose %s cannot be read",
    (setting) => {
      const channel = { ...RELIABLE };
      Object.defineProperty(channel, setting, {
        get() {
          throw new Error("the setting cannot be read");
        },
      });
      const refusal = partnerChannelRefusal(connWith(channel).conn);
      expect(refusal?.kind).toBe("protocol");
      expect(failureCauseOf(refusal)).toEqual({
        kind: "partner-channel-not-reliable",
      });
    },
  );
});

describe("waitForConnectionOpen with a refusal of the opened channel", () => {
  test("rejects with the refusal as it is when a lossy channel opens, reporting no path failure", async () => {
    const { fake, conn } = connWith({ ...RELIABLE, ordered: false });
    const failures: Array<string> = [];
    const opened = waitForConnectionOpen(
      conn,
      5000,
      (failure) => failures.push(failure),
      partnerChannelRefusal,
    );
    fake.emit("open");
    const error = await opened.catch((e: unknown) => e);
    expect(failureCauseOf(error)).toEqual({
      kind: "partner-channel-not-reliable",
    });
    expect(failures).toEqual([]);
    expect(fake.listenerCount("open")).toBe(0);
    expect(fake.listenerCount("error")).toBe(0);
    expect(fake.listenerCount("close")).toBe(0);
  });

  test("resolves when an ordered reliable channel opens", async () => {
    const { fake, conn } = connWith(RELIABLE);
    const opened = waitForConnectionOpen(
      conn,
      5000,
      undefined,
      partnerChannelRefusal,
    );
    fake.emit("open");
    await expect(opened).resolves.toBeUndefined();
  });

  test("refuses a lossy channel that is already open", async () => {
    const { fake, conn } = connWith({ ...RELIABLE, maxRetransmits: 0 });
    fake.open = true;
    const error = await waitForConnectionOpen(
      conn,
      5000,
      undefined,
      partnerChannelRefusal,
    ).catch((e: unknown) => e);
    expect(failureCauseOf(error)).toEqual({
      kind: "partner-channel-not-reliable",
    });
  });

  test("reads no settings where no refusal is asked for", async () => {
    const { fake, conn } = connWith({ ...RELIABLE, ordered: false });
    const opened = waitForConnectionOpen(conn);
    fake.emit("open");
    await expect(opened).resolves.toBeUndefined();
  });
});

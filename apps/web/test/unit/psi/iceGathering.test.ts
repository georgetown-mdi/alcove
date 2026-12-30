import { afterEach, describe, expect, test, vi } from "vitest";

import { default as EventEmitter } from "eventemitter3";

import { ConnectionError } from "@alcove/errors/errors";
import { classifyFailure } from "@alcove/connection/failureClass";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  MAX_RECORDED_ICE_ERRORS,
  failedWithDefaultRelayOff,
  iceGatheringRecordFor,
  recordRelaysLeftOut,
  relayFailureMessage,
  watchIceGathering,
  watchPartnerAnswer,
} from "../../../src/psi/transport/iceGathering.js";
import { ALLOWED_RELAYS_REMEDY } from "../../../src/psi/transport/relayRestriction.js";
import { DEFAULT_RELAY_SWITCH_LABEL } from "../../../src/psi/transport/defaultRelaySwitch.js";
import { dialAsAcceptor } from "../../../src/psi/transport/rendezvous.js";
import { waitForConnectionOpen } from "../../../src/psi/transport/waitForOpen.js";

import type { DataConnection } from "peerjs";
import type { NoDirectConnectionRelay } from "@alcove/failure-causes/failureCause";
import type Peer from "peerjs";

const RELAY_URL = "turns:relay.example.org:443";

/** A peer connection holding only what the watch reads. */
class FakePeerConnection extends EventTarget {
  iceGatheringState: RTCIceGatheringState = "new";
  remoteDescription: { type: "answer" } | null = null;
  constructor(private readonly iceServers: Array<RTCIceServer>) {
    super();
  }
  getConfiguration(): RTCConfiguration {
    return { iceServers: this.iceServers };
  }
  gather(type: RTCIceCandidateType): void {
    this.dispatchEvent(
      Object.assign(new Event("icecandidate"), { candidate: { type } }),
    );
  }
  /** The partner's session description arrives. */
  partnerAnswers(): void {
    this.remoteDescription = { type: "answer" };
    this.dispatchEvent(new Event("signalingstatechange"));
  }
  finishGathering(): void {
    this.iceGatheringState = "complete";
    this.dispatchEvent(
      Object.assign(new Event("icecandidate"), { candidate: null }),
    );
  }
  fail(url: string, errorCode: number, errorText: string): void {
    this.dispatchEvent(
      Object.assign(new Event("icecandidateerror"), {
        url,
        errorCode,
        errorText,
      }),
    );
  }
}

class FakeConn extends EventEmitter {
  open = false;
  close = vi.fn();
  constructor(
    readonly peerConnection: FakePeerConnection,
    readonly provider?: object,
  ) {
    super();
  }
}

function relayConn(
  iceServers: Array<RTCIceServer> = [
    { urls: [RELAY_URL], username: "u", credential: "c" },
  ],
): { fake: FakeConn; pc: FakePeerConnection; conn: DataConnection } {
  const pc = new FakePeerConnection(iceServers);
  const fake = new FakeConn(pc);
  return { fake, pc, conn: fake as unknown as DataConnection };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("watchPartnerAnswer", () => {
  test("reports the partner's answer once, and not this party's own offer", () => {
    const { pc, conn } = relayConn();
    const onDescribed = vi.fn();
    watchPartnerAnswer(conn, onDescribed);
    pc.dispatchEvent(new Event("signalingstatechange"));
    expect(onDescribed).not.toHaveBeenCalled();
    pc.partnerAnswers();
    pc.partnerAnswers();
    expect(onDescribed).toHaveBeenCalledTimes(1);
  });

  test("reports nothing once stopped, or for a connection with no peer connection", () => {
    const { pc, conn } = relayConn();
    const onDescribed = vi.fn();
    watchPartnerAnswer(conn, onDescribed)();
    pc.partnerAnswers();
    watchPartnerAnswer({} as DataConnection, onDescribed)();
    expect(onDescribed).not.toHaveBeenCalled();
  });
});

describe("waitForConnectionOpen with a relay configured", () => {
  test("a timeout with every server healthy keeps the open-timeout wording", async () => {
    vi.useFakeTimers();
    const { pc, conn } = relayConn([
      { urls: ["stun:stun.example.org:3478"] },
      { urls: [RELAY_URL], username: "u", credential: "c" },
    ]);
    const opening = waitForConnectionOpen(conn, 1000);
    pc.gather("host");
    pc.gather("srflx");
    pc.gather("relay");
    pc.finishGathering();
    vi.advanceTimersByTime(1000);
    const error: unknown = await opening.catch((err: unknown) => err);
    expect((error as Error).message).toBe("connection open timed out");
    expect(error).not.toBeInstanceOf(ConnectionError);
  });

  test("a relay candidate outweighs a STUN server's error", async () => {
    vi.useFakeTimers();
    const { pc, conn } = relayConn([
      { urls: ["stun:stun.example.org:3478"] },
      { urls: [RELAY_URL], username: "u", credential: "c" },
    ]);
    const opening = waitForConnectionOpen(conn, 1000);
    pc.gather("relay");
    pc.fail("stun:stun.example.org:3478", 701, "STUN host lookup failed");
    vi.advanceTimersByTime(1000);
    await expect(opening).rejects.toThrow(/^connection open timed out$/);
  });

  test("a timeout with no relay configured keeps the open-timeout wording", async () => {
    vi.useFakeTimers();
    const { pc, conn } = relayConn([{ urls: ["stun:stun.example.org:3478"] }]);
    const opening = waitForConnectionOpen(conn, 1000);
    pc.fail("stun:stun.example.org:3478", 701, "STUN host lookup failed");
    pc.finishGathering();
    vi.advanceTimersByTime(1000);
    await expect(opening).rejects.toThrow(/^connection open timed out$/);
  });

  test("a relay error names the relay and the browser's error text", async () => {
    vi.useFakeTimers();
    const { pc, conn } = relayConn();
    const opening = waitForConnectionOpen(conn, 1000);
    pc.fail(
      `${RELAY_URL}?transport=tcp`,
      701,
      "Failed to establish connection",
    );
    vi.advanceTimersByTime(1000);
    const error: unknown = await opening.catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ConnectionError);
    expect((error as ConnectionError).kind).toBe("transport");
    expect((error as Error).message).toBe(
      "The connection did not open: no relay candidate was gathered. The " +
        `browser reported an error for relay server ${RELAY_URL}?transport=tcp ` +
        "(error 701: Failed to establish connection). Check that the relay " +
        "address is correct and that this network allows connections to it, " +
        "then try again.",
    );
  });

  test("a timeout with the relay silent names the relay without an error", async () => {
    vi.useFakeTimers();
    const { conn } = relayConn();
    const opening = waitForConnectionOpen(conn, 1000);
    vi.advanceTimersByTime(1000);
    await expect(opening).rejects.toThrow(
      `Relay server ${RELAY_URL} did not give a relay address.`,
    );
  });

  test("an early close with the relay still gathering keeps its own error", async () => {
    const { fake, conn } = relayConn();
    const opening = waitForConnectionOpen(conn, 1000);
    fake.emit("close");
    await expect(opening).rejects.toThrow(/^connection closed before open$/);
  });

  test("a partner close with relays left out keeps its own error and class, and adds the note", async () => {
    const leftOut = "turn:partner.example.net:3478";
    const provider = {};
    recordRelaysLeftOut(provider, [leftOut]);
    const pc = new FakePeerConnection([{ urls: ["stun:stun.example.org"] }]);
    const fake = new FakeConn(pc, provider);
    const opening = waitForConnectionOpen(fake as unknown as DataConnection);
    fake.emit("close");
    const error: unknown = await opening.catch((err: unknown) => err);
    expect(error).not.toBeInstanceOf(ConnectionError);
    expect(classifyFailure(error)).toBe("unavailable");
    expect((error as Error).message).toBe(
      `connection closed before open. Your allowed relays left out ${leftOut}. ` +
        ALLOWED_RELAYS_REMEDY,
    );
  });

  test("a channel error with relays left out keeps its kind", async () => {
    const provider = {};
    recordRelaysLeftOut(provider, ["turn:partner.example.net:3478"]);
    const pc = new FakePeerConnection([{ urls: ["stun:stun.example.org"] }]);
    const fake = new FakeConn(pc, provider);
    const opening = waitForConnectionOpen(fake as unknown as DataConnection);
    fake.emit("error", new ConnectionError("the partner refused.", "protocol"));
    const error: unknown = await opening.catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ConnectionError);
    expect(classifyFailure(error)).toBe("partner-refused");
    expect((error as Error).message).toMatch(
      /^the partner refused\. Your allowed relays left out turn:partner/,
    );
  });

  test("a close on a connection with no gathering record still adds the relays left out", async () => {
    const leftOut = "turn:partner.example.net:3478";
    const provider = {};
    recordRelaysLeftOut(provider, [leftOut]);
    const fake = new FakeConn(null as unknown as FakePeerConnection, provider);
    const conn = fake as unknown as DataConnection;
    const opening = waitForConnectionOpen(conn);
    expect(iceGatheringRecordFor(conn)).toBeUndefined();
    fake.emit("close");
    const error: unknown = await opening.catch((err: unknown) => err);
    expect(error).not.toBeInstanceOf(ConnectionError);
    expect((error as Error).message).toBe(
      `connection closed before open. Your allowed relays left out ${leftOut}. ` +
        ALLOWED_RELAYS_REMEDY,
    );
  });

  test("a close in a run that left the default relay off is marked so, and its text names only the relays left out", async () => {
    const leftOut = "turn:partner.example.net:3478";
    const provider = {};
    recordRelaysLeftOut(provider, [leftOut], true);
    const pc = new FakePeerConnection([{ urls: ["stun:stun.example.org"] }]);
    const fake = new FakeConn(pc, provider);
    const opening = waitForConnectionOpen(fake as unknown as DataConnection);
    fake.emit("close");
    const error: unknown = await opening.catch((err: unknown) => err);
    expect(failedWithDefaultRelayOff(error)).toBe(true);
    expect((error as Error).message).toBe(
      `connection closed before open. Your allowed relays left out ${leftOut}. ` +
        ALLOWED_RELAYS_REMEDY,
    );
  });

  test("a relay failure in a run that left the default relay off is marked so", async () => {
    vi.useFakeTimers();
    const pc = new FakePeerConnection([
      { urls: [RELAY_URL], username: "u", credential: "c" },
    ]);
    const provider = {};
    recordRelaysLeftOut(provider, [], true);
    const conn = new FakeConn(pc, provider) as unknown as DataConnection;
    const opening = waitForConnectionOpen(conn, 1000);
    pc.fail(RELAY_URL, 401, "Unauthorized");
    vi.advanceTimersByTime(1000);
    const error: unknown = await opening.catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ConnectionError);
    expect(failedWithDefaultRelayOff(error)).toBe(true);
    expect((error as Error).message).not.toContain(DEFAULT_RELAY_SWITCH_LABEL);
  });

  test("a close in a run that listed the default relay, or names none, is not marked", async () => {
    const provider = {};
    recordRelaysLeftOut(provider, []);
    const pc = new FakePeerConnection([{ urls: ["stun:stun.example.org"] }]);
    const fake = new FakeConn(pc, provider);
    const opening = waitForConnectionOpen(fake as unknown as DataConnection);
    fake.emit("close");
    const error: unknown = await opening.catch((err: unknown) => err);
    expect(failedWithDefaultRelayOff(error)).toBe(false);
    expect((error as Error).message).toBe("connection closed before open");
  });

  test("an early close after a relay error names the relay", async () => {
    const { fake, pc, conn } = relayConn();
    const opening = waitForConnectionOpen(conn, 1000);
    pc.fail(RELAY_URL, 401, "Unauthorized");
    fake.emit("close");
    await expect(opening).rejects.toThrow(
      `relay server ${RELAY_URL} (error 401: Unauthorized)`,
    );
  });
});

describe("relayFailureMessage", () => {
  test("names each failed relay once and bounds how many it lists", () => {
    const { pc, conn } = relayConn([
      {
        urls: ["a", "b", "c", "d"].map((host) => `turn:${host}.example:3478`),
        username: "u",
        credential: "c",
      },
    ]);
    watchIceGathering(conn);
    for (const host of ["a", "a", "b", "c", "d"])
      pc.fail(
        `turn:${host}.example:3478`,
        701,
        "TURN allocate request timed out",
      );
    const record = iceGatheringRecordFor(conn);
    if (record === undefined) throw new Error("no record");
    const message = relayFailureMessage(record, true) ?? "";
    expect(message.match(/turn:a\.example/g)).toHaveLength(1);
    expect(message).toContain("turn:c.example");
    expect(message).not.toContain("turn:d.example");
    expect(message).toContain("and 1 more");
  });

  test("names a relay once with each distinct error code in first-seen order", () => {
    const { pc, conn } = relayConn();
    watchIceGathering(conn);
    pc.fail(RELAY_URL, 401, "Unauthorized");
    pc.fail(RELAY_URL, 701, "TURN allocate request timed out");
    pc.fail(RELAY_URL, 401, "Unauthorized again");
    pc.fail(RELAY_URL, 438, "");
    const record = iceGatheringRecordFor(conn);
    if (record === undefined) throw new Error("no record");
    expect(record.turnErrors).toHaveLength(3);
    const message = relayFailureMessage(record, true) ?? "";
    expect(message).toContain("reported errors for relay server");
    expect(message).not.toContain("reported an error");
    expect(message).toContain(
      `${RELAY_URL} (error 401: Unauthorized; error 701: TURN allocate request timed out; error 438)`,
    );
    expect(message.match(/error 401/g)).toHaveLength(1);
    expect(message).not.toContain("Unauthorized again");
  });

  test("keeps at most the bounded number of errors", () => {
    const { pc, conn } = relayConn();
    watchIceGathering(conn);
    for (let index = 0; index < MAX_RECORDED_ICE_ERRORS + 5; index += 1)
      pc.fail(RELAY_URL, 700 + index, `timed out ${String(index)}`);
    expect(iceGatheringRecordFor(conn)?.turnErrors).toHaveLength(
      MAX_RECORDED_ICE_ERRORS,
    );
  });

  test("records an error only for a configured relay url", () => {
    const { pc, conn } = relayConn();
    watchIceGathering(conn);
    pc.fail("turns:elsewhere.example:443", 701, "unconfigured");
    pc.fail(`${RELAY_URL}?transport=udp&x=1`, 701, "extra query");
    pc.fail(`${RELAY_URL}?transport=tcp`, 701, "configured");
    const record = iceGatheringRecordFor(conn);
    if (record === undefined) throw new Error("no record");
    expect(record.turnErrors.map((error) => error.url)).toEqual([
      `${RELAY_URL}?transport=tcp`,
    ]);
    const message = relayFailureMessage(record, true) ?? "";
    expect(message).toContain(
      `${RELAY_URL}?transport=tcp (error 701: configured)`,
    );
    expect(message).not.toContain("elsewhere.example");
    expect(message).not.toContain("x=1");
  });
});

describe("dialAsAcceptor with a relay configured", () => {
  /** `connect` gathers on the next microtask, as PeerJS does only after an
   * asynchronous offer. */
  class FakePeer extends EventEmitter {
    destroy = vi.fn();
    disconnect = vi.fn();
    constructor(
      private readonly gather: (pc: FakePeerConnection, peer: FakePeer) => void,
      private readonly iceServers: Array<RTCIceServer>,
    ) {
      super();
    }
    connect = vi.fn(() => {
      const pc = new FakePeerConnection(this.iceServers);
      queueMicrotask(() => this.gather(pc, this));
      return new FakeConn(pc, this) as unknown as DataConnection;
    });
  }

  /** A PeerJS peer-level error: an `Error` subclass with a `type`. */
  class FakePeerError extends Error {
    constructor(
      readonly type: string,
      message: string,
    ) {
      super(message);
    }
  }

  async function dialFailure(
    gather: (pc: FakePeerConnection, peer: FakePeer) => void,
    timeouts: {
      openTimeoutMs: number;
      totalTimeoutMs?: number;
      retryDelayMs?: number;
    } = {
      openTimeoutMs: 20,
    },
    relaysLeftOut: ReadonlyArray<string> = [],
    iceServers: Array<RTCIceServer> = [
      { urls: [RELAY_URL], username: "u", credential: "c" },
    ],
    defaultRelayOff = false,
    websocketRelays?: NonNullable<
      Parameters<typeof dialAsAcceptor>[2]
    >["websocketRelays"],
  ): Promise<unknown> {
    const fake = new FakePeer(gather, iceServers);
    const dialing = dialAsAcceptor(
      generateSharedSecret(),
      { channel: "webrtc", host: "127.0.0.1", port: 3000, path: "/api/" },
      {
        peerFactory: () => fake as unknown as Peer,
        relaysLeftOut,
        defaultRelayOff,
        websocketRelays,
        ...timeouts,
      },
    ).catch((err: unknown) => err);
    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "acceptor");
    return dialing;
  }

  test("an attempt timeout with the relay healthy keeps its wording", async () => {
    const error = await dialFailure((pc) => pc.gather("relay"));
    expect((error as Error).message).toBe(
      "timed out opening a connection to the inviter",
    );
  });

  test("an attempt timeout after a relay error names the relay", async () => {
    const error = await dialFailure((pc) =>
      pc.fail(RELAY_URL, 701, "TURN host lookup received error."),
    );
    expect(error).toBeInstanceOf(ConnectionError);
    expect((error as Error).message).toContain(
      `relay server ${RELAY_URL} (error 701: TURN host lookup received error.)`,
    );
  });

  test("an attempt clamped by the total budget does not blame a silent relay", async () => {
    const error = await dialFailure(() => undefined, {
      openTimeoutMs: 1000,
      totalTimeoutMs: 20,
    });
    expect(error).not.toBeInstanceOf(ConnectionError);
    expect((error as Error).message).toBe(
      "timed out opening a connection to the inviter",
    );
  });

  test("an attempt that runs the full open timeout names a silent relay", async () => {
    const error = await dialFailure(() => undefined);
    expect(error).toBeInstanceOf(ConnectionError);
    expect((error as Error).message).toContain(
      `Relay server ${RELAY_URL} did not give a relay address.`,
    );
  });

  const STUN_ONLY = [{ urls: ["stun:stun.example.org:3478"] }];

  const A_WEBSOCKET_RELAY = [
    {
      url: "wss://relay.example.org/relay",
      source: "own",
      exchangeId: "exchange",
      relayKey: "0".repeat(64),
    },
  ] as const;

  test.each<{
    run: string;
    servers?: Array<RTCIceServer>;
    leftOut?: Array<string>;
    websocketRelays?: typeof A_WEBSOCKET_RELAY;
    relay: NoDirectConnectionRelay;
  }>([
    { run: "a STUN server", servers: STUN_ONLY, relay: "none" },
    {
      run: "a TURN server beside a WebSocket relay",
      websocketRelays: A_WEBSOCKET_RELAY,
      relay: "turn",
    },
    {
      run: "a WebSocket relay",
      servers: STUN_ONLY,
      websocketRelays: A_WEBSOCKET_RELAY,
      relay: "websocket",
    },
    {
      run: "a relay its allowed relays left out",
      servers: STUN_ONLY,
      leftOut: ["turn:partner.example.net:3478"],
      relay: "left-out",
    },
  ])(
    "a partner who answered and an open that ran out its time is the no-direct-connection cause with relay $relay for a run with $run",
    async ({ servers, leftOut, websocketRelays, relay }) => {
      const error = await dialFailure(
        (pc) => {
          pc.partnerAnswers();
          pc.gather(relay === "turn" ? "relay" : "host");
        },
        undefined,
        leftOut,
        servers,
        false,
        websocketRelays,
      );
      expect(failureCauseOf(error)).toEqual({
        kind: "no-direct-connection",
        relay,
      });
      expect((error as Error).message).toContain(
        "timed out opening a connection to the inviter",
      );
    },
  );

  test("a partner who answered with a relay that gave no address keeps the relay's own account beside the cause", async () => {
    const error = await dialFailure((pc) => {
      pc.partnerAnswers();
      pc.fail(RELAY_URL, 401, "Unauthorized");
    });
    expect((error as Error).message).toContain("(error 401: Unauthorized)");
    expect(failureCauseOf(error)).toEqual({
      kind: "no-direct-connection",
      relay: "turn",
    });
  });

  test("an open that ran out its time with no answer from the partner names no cause", async () => {
    const error = await dialFailure(
      (pc) => pc.gather("host"),
      undefined,
      [],
      STUN_ONLY,
    );
    expect(failureCauseOf(error)).toBeUndefined();
  });

  test("an attempt the total budget cut short names no cause", async () => {
    const error = await dialFailure(
      (pc) => pc.partnerAnswers(),
      { openTimeoutMs: 1000, totalTimeoutMs: 20 },
      [],
      STUN_ONLY,
    );
    expect(failureCauseOf(error)).toBeUndefined();
  });

  test.each([
    { type: "negotiation-failed", named: true },
    { type: "connection-closed", named: false },
  ])(
    "a $type connection error after the partner answered names the cause: $named",
    async ({ type, named }) => {
      const pc = new FakePeerConnection(STUN_ONLY);
      pc.partnerAnswers();
      const fake = new FakeConn(pc);
      const opening = waitForConnectionOpen(fake as unknown as DataConnection);
      fake.emit("error", new FakePeerError(type, "Negotiation failed."));
      // PeerJS drops its peer connection in the turn it reports the failure.
      Object.assign(fake, { peerConnection: null });
      const error: unknown = await opening.catch((err: unknown) => err);
      expect(failureCauseOf(error)).toEqual(
        named ? { kind: "no-direct-connection", relay: "none" } : undefined,
      );
      expect((error as Error).message).toBe("Negotiation failed.");
    },
  );

  test("a failed open names the relays the allowed relays left out, and the remedy, after any relay failure", async () => {
    const leftOut = "turn:partner.example.net:3478";
    const error = await dialFailure(() => undefined, undefined, [leftOut]);
    expect(error).toBeInstanceOf(ConnectionError);
    expect((error as Error).message).toBe(
      `The connection did not open: no relay candidate was gathered. ` +
        `Relay server ${RELAY_URL} did not give a relay address. Check that ` +
        "the relay address is correct and that this network allows " +
        "connections to it, then try again. Your allowed relays left out " +
        `${leftOut}. ${ALLOWED_RELAYS_REMEDY}`,
    );
  });

  test("a failed open with no relay kept keeps its own error and adds the relays left out", async () => {
    const leftOut = "turn:partner.example.net:3478";
    const error = await dialFailure(
      (pc) => pc.gather("host"),
      undefined,
      [leftOut],
      [{ urls: ["stun:stun.example.org:3478"] }],
    );
    expect(error).not.toBeInstanceOf(ConnectionError);
    expect((error as Error).message).toBe(
      "timed out opening a connection to the inviter. Your allowed relays " +
        `left out ${leftOut}. ${ALLOWED_RELAYS_REMEDY}`,
    );
  });

  test("an attempt that runs out the open bound with the default relay off keeps its text and is marked so", async () => {
    const error = await dialFailure(
      (pc) => pc.gather("host"),
      undefined,
      [],
      [{ urls: ["stun:stun.example.org:3478"] }],
      true,
    );
    expect((error as Error).message).toBe(
      "timed out opening a connection to the inviter",
    );
    expect(failedWithDefaultRelayOff(error)).toBe(true);
  });

  test.each(["negotiation-failed", "webrtc"])(
    "a %s peer error during the dial keeps its own error and class, adds the relays left out, and is marked with the default relay off",
    async (type) => {
      const leftOut = "turn:partner.example.net:3478";
      const error = await dialFailure(
        (pc, peer) => {
          pc.gather("host");
          peer.emit("error", new FakePeerError(type, "Negotiation failed"));
        },
        { openTimeoutMs: 1000 },
        [leftOut],
        [{ urls: ["stun:stun.example.org:3478"] }],
        true,
      );
      expect(error).toBeInstanceOf(FakePeerError);
      expect((error as FakePeerError).type).toBe(type);
      expect((error as Error).message).toBe(
        `Negotiation failed. Your allowed relays left out ${leftOut}. ` +
          ALLOWED_RELAYS_REMEDY,
      );
      expect(failedWithDefaultRelayOff(error)).toBe(true);
    },
  );

  test.each([
    ["network", "Lost connection to server."],
    ["server-error", "Could not get an ID from the server."],
    ["socket-error", "Socket error"],
    ["socket-closed", "Underlying socket is already closed."],
    ["unavailable-id", 'ID "x" is taken'],
    [
      "disconnected",
      "Cannot connect to new Peer after disconnecting from server.",
    ],
  ])(
    "a coordination-server error (%s) during the dial carries neither note",
    async (type, message) => {
      const error = await dialFailure(
        (pc, peer) => {
          pc.gather("host");
          peer.emit("error", new FakePeerError(type, message));
        },
        { openTimeoutMs: 1000 },
        ["turn:partner.example.net:3478"],
        [{ urls: ["stun:stun.example.org:3478"] }],
        true,
      );
      expect(error).toBeInstanceOf(FakePeerError);
      expect((error as Error).message).toBe(message);
      expect(failedWithDefaultRelayOff(error)).toBe(false);
    },
  );

  test.each([
    { restriction: "no relays left out", relaysLeftOut: [] },
    {
      restriction: "relays left out",
      relaysLeftOut: ["turn:partner.example.net:3478"],
    },
  ])(
    "a coordination-server error after a relay error keeps its own error and class, with $restriction",
    async ({ relaysLeftOut }) => {
      const error = await dialFailure(
        (pc, peer) => {
          pc.fail(RELAY_URL, 701, "TURN host lookup failed");
          peer.emit(
            "error",
            new FakePeerError("network", "Lost connection to server"),
          );
        },
        { openTimeoutMs: 1000 },
        relaysLeftOut,
      );
      expect(error).toBeInstanceOf(FakePeerError);
      expect(error).not.toBeInstanceOf(ConnectionError);
      expect((error as FakePeerError).type).toBe("network");
      expect((error as Error).message).toBe("Lost connection to server");
    },
  );

  test("a coordination-server error while the dial waits to retry carries neither note", async () => {
    const leftOut = "turn:partner.example.net:3478";
    const error = await dialFailure(
      (_pc, peer) => {
        peer.emit(
          "error",
          new FakePeerError("peer-unavailable", "the inviter is not listening"),
        );
        setTimeout(() =>
          peer.emit(
            "error",
            new FakePeerError("network", "Lost connection to server"),
          ),
        );
      },
      { openTimeoutMs: 1000, retryDelayMs: 50 },
      [leftOut],
      [{ urls: ["stun:stun.example.org:3478"] }],
      true,
    );
    expect(error).toBeInstanceOf(FakePeerError);
    expect((error as Error).message).toBe("Lost connection to server");
    expect(failedWithDefaultRelayOff(error)).toBe(false);
  });
});

import { afterEach, describe, expect, test, vi } from "vitest";

import { default as EventEmitter } from "eventemitter3";

import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { ConnectionError } from "@alcove/errors/errors";
import { deriveRendezvousPeerId } from "@alcove/webrtc/rendezvous";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import {
  BROKER_REGISTRATION_TIMEOUT_MS,
  WEBRTC_ENDPOINT_HOST_REFUSED,
  WEBRTC_ENDPOINT_PATH_REFUSED,
  dialAsAcceptor,
  listenAsInviter,
} from "../../../src/psi/transport/rendezvous.js";
import {
  PartnerNoShowError,
  waitForIncomingConnection,
} from "../../../src/psi/transport/waitForConnection.js";
import { failureFor } from "../../../src/exchange/runFailure.js";
import { webRemedyForCause } from "../../../src/exchange/webFailureRemedy.js";

import type { DataConnection, PeerOptions } from "peerjs";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type Peer from "peerjs";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";

// A fake PeerJS data channel: just the events and methods the rendezvous touches.
class FakeConn extends EventEmitter {
  close = vi.fn();
}

// A fake PeerJS peer. `connect` hands back a fresh FakeConn each call (and
// records them) so a test can drive the open/error of a specific dial attempt.
class FakePeer extends EventEmitter {
  destroy = vi.fn();
  disconnect = vi.fn();
  conns: Array<FakeConn> = [];
  connect = vi.fn(() => {
    const conn = new FakeConn();
    this.conns.push(conn);
    return conn as unknown as DataConnection;
  });
}

/** Capture the (id, options) the rendezvous constructs its Peer with. */
function captureFactory(fake: FakePeer): {
  factory: (id: string, options: unknown) => Peer;
  id: () => string;
} {
  let capturedId: string | undefined;
  return {
    factory: (id) => {
      capturedId = id;
      return fake as unknown as Peer;
    },
    id: () => {
      if (capturedId === undefined) throw new Error("peer not constructed");
      return capturedId;
    },
  };
}

/** An error as PeerJS emits one: a `type`, and the server's text as its message. */
function peerJsError(type: string, message: string): Error {
  return Object.assign(new Error(message), { type });
}

const endpoint: WebRTCEndpoint = {
  channel: "webrtc",
  host: "127.0.0.1",
  port: 3000,
  path: "/api/",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function stubWindow(): void {
  vi.stubGlobal("window", {
    location: { hostname: "localhost", port: "3000", protocol: "http:" },
  });
}

describe("listenAsInviter", () => {
  test("registers on the derived inviter id and resolves on open", async () => {
    stubWindow();
    const secret = generateSharedSecret();
    const expectedId = await deriveRendezvousPeerId(secret, "inviter");

    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const promise = listenAsInviter(secret, endpoint, {
      peerFactory: cap.factory,
    });

    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    expect(cap.id()).toBe(expectedId);

    fake.emit("open", expectedId);
    expect(await promise).toBe(fake as unknown as Peer);
    expect(fake.destroy).not.toHaveBeenCalled();
  });

  test("destroys the peer and rejects on a pre-open error", async () => {
    stubWindow();
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const promise = listenAsInviter(generateSharedSecret(), endpoint, {
      peerFactory: cap.factory,
    });

    await vi.waitFor(() =>
      expect(fake.listenerCount("error")).toBeGreaterThan(0),
    );
    fake.emit("error", peerJsError("server-error", "the server refused"));

    const rejection = await promise.catch((e: unknown) => e);
    expect(rejection).toMatchObject({
      name: "ConnectionError",
      kind: "transport",
      message: failureCauseSentence({
        kind: "coordination-server-connection-failed",
        failure: "server-error",
      }),
    });
    expect((rejection as Error).message).not.toContain("the server refused");
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  test("redacts derived ids from a rejected pre-open error", async () => {
    stubWindow();
    const secret = generateSharedSecret();
    const inviterId = await deriveRendezvousPeerId(secret, "inviter");
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const promise = listenAsInviter(secret, endpoint, {
      peerFactory: cap.factory,
    });

    await vi.waitFor(() =>
      expect(fake.listenerCount("error")).toBeGreaterThan(0),
    );
    // PeerJS emits the peer's own derived id in this error; it must not survive
    // to the caller's error sink (console.error / the failure alert).
    fake.emit("error", new Error(`ID "${inviterId}" is taken`));

    const rejection = await promise.catch((e: unknown) => e);
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).not.toContain(inviterId);
    expect((rejection as Error).message).toContain("[redacted-peer-id]");
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  test("rejects before constructing a peer when already aborted", async () => {
    stubWindow();
    const controller = new AbortController();
    controller.abort();
    const fake = new FakePeer();
    const cap = captureFactory(fake);

    await expect(
      listenAsInviter(generateSharedSecret(), endpoint, {
        signal: controller.signal,
        peerFactory: cap.factory,
      }),
    ).rejects.toThrow(/aborted/i);

    // No peer was constructed, so no derived id reached the broker.
    expect(() => cap.id()).toThrow("peer not constructed");
    expect(fake.destroy).not.toHaveBeenCalled();
  });
});

describe("dialAsAcceptor", () => {
  test("registers under the acceptor id and dials the inviter id", async () => {
    stubWindow();
    const secret = generateSharedSecret();
    const inviterId = await deriveRendezvousPeerId(secret, "inviter");
    const acceptorId = await deriveRendezvousPeerId(secret, "acceptor");

    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const promise = dialAsAcceptor(secret, endpoint, {
      peerFactory: cap.factory,
    });

    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    expect(cap.id()).toBe(acceptorId);
    fake.emit("open", acceptorId);

    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalled());
    expect(fake.connect).toHaveBeenCalledWith(inviterId, { reliable: true });
    const conn = fake.conns[0];
    await vi.waitFor(() =>
      expect(conn.listenerCount("open")).toBeGreaterThan(0),
    );
    conn.emit("open");

    const [peer, resolved] = await promise;
    expect(peer).toBe(fake as unknown as Peer);
    expect(resolved).toBe(conn as unknown as DataConnection);
    expect(fake.destroy).not.toHaveBeenCalled();
  });

  test("rejects before constructing a peer when already aborted", async () => {
    stubWindow();
    const controller = new AbortController();
    controller.abort();
    const fake = new FakePeer();
    const cap = captureFactory(fake);

    await expect(
      dialAsAcceptor(generateSharedSecret(), endpoint, {
        signal: controller.signal,
        peerFactory: cap.factory,
      }),
    ).rejects.toThrow(/aborted/i);

    expect(() => cap.id()).toThrow("peer not constructed");
    expect(fake.destroy).not.toHaveBeenCalled();
  });

  test("retries when the inviter is not yet available, then connects", async () => {
    stubWindow();
    const secret = generateSharedSecret();
    const inviterId = await deriveRendezvousPeerId(secret, "inviter");

    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const promise = dialAsAcceptor(secret, endpoint, {
      peerFactory: cap.factory,
      retryDelayMs: 1,
    });

    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "acceptor");

    // First attempt: the inviter has not registered yet -> peer-unavailable.
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(1));
    fake.emit("error", { type: "peer-unavailable" });
    expect(fake.conns[0].close).toHaveBeenCalled();

    // After the backoff, it re-dials the same inviter id and this time opens.
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(2));
    expect(fake.connect).toHaveBeenLastCalledWith(inviterId, {
      reliable: true,
    });
    const conn = fake.conns[1];
    await vi.waitFor(() =>
      expect(conn.listenerCount("open")).toBeGreaterThan(0),
    );
    conn.emit("open");

    const [, resolved] = await promise;
    expect(resolved).toBe(conn as unknown as DataConnection);
    expect(fake.destroy).not.toHaveBeenCalled();
  });

  test("rejects on a fatal error that arrives between retries", async () => {
    stubWindow();
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const promise = dialAsAcceptor(generateSharedSecret(), endpoint, {
      peerFactory: cap.factory,
      retryDelayMs: 10,
    });

    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "acceptor");

    // First attempt: the inviter has not registered yet -> peer-unavailable,
    // then the loop enters its backoff with no attempt in flight.
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(1));
    fake.emit("error", { type: "peer-unavailable" });
    expect(fake.conns[0].close).toHaveBeenCalled();

    // A fatal broker error during that backoff window must still reject the dial
    // (a per-attempt listener would have dropped it) and must not start another
    // attempt.
    fake.emit("error", { type: "network", message: "broker dropped" });

    await expect(promise).rejects.toThrow();
    expect(fake.connect).toHaveBeenCalledTimes(1);
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  test("destroys the peer and rejects on a fatal dial error", async () => {
    stubWindow();
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const promise = dialAsAcceptor(generateSharedSecret(), endpoint, {
      peerFactory: cap.factory,
    });

    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "acceptor");
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalled());
    // A non-`peer-unavailable` error is fatal to the dial.
    fake.emit("error", { type: "network", message: "broker dropped" });

    await expect(promise).rejects.toThrow();
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  test("destroys the peer and rejects on a channel-level error", async () => {
    stubWindow();
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const promise = dialAsAcceptor(generateSharedSecret(), endpoint, {
      peerFactory: cap.factory,
    });

    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "acceptor");
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalled());

    // The channel itself errors without the peer re-emitting it: the attempt must
    // fail fast rather than hang until the open timeout.
    fake.conns[0].emit("error", new Error("channel failed"));

    await expect(promise).rejects.toThrow("channel failed");
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  test("a spent retry budget rejects as the no-show condition", async () => {
    stubWindow();
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    // The backoff outlasts the total budget, so the first `peer-unavailable`
    // spends it and the no-show branch is reached without any timer expiring.
    // The budget is nonetheless wide, because the per-attempt open timeout is
    // clamped to what is left of it: a budget near `vi.waitFor`'s own poll
    // interval leaves the two racing within a millisecond, and a loaded runner
    // then fails the dial on the open timeout instead.
    const rejection = dialAsAcceptor(generateSharedSecret(), endpoint, {
      peerFactory: cap.factory,
      retryDelayMs: 120_000,
      totalTimeoutMs: 60_000,
    }).catch((error: unknown) => error);

    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "acceptor");

    // Every attempt the budget allowed was answered "the inviter's id is not
    // registered": the partner's runner was never there at all.
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(1));
    fake.emit("error", { type: "peer-unavailable" });

    expect(await rejection).toBeInstanceOf(PartnerNoShowError);
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  test("reports the partner once, on the attempt the inviter answers", async () => {
    stubWindow();
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const onPartnerReached = vi.fn();
    const promise = dialAsAcceptor(generateSharedSecret(), endpoint, {
      peerFactory: cap.factory,
      retryDelayMs: 1,
      onPartnerReached,
    });
    const peerConnections: Array<
      EventTarget & { remoteDescription: object | null }
    > = [];
    fake.connect.mockImplementation(() => {
      const pc = Object.assign(new EventTarget(), {
        remoteDescription: null,
        iceGatheringState: "new",
        getConfiguration: () => ({ iceServers: [] }),
      });
      peerConnections.push(pc);
      const conn = Object.assign(new FakeConn(), { peerConnection: pc });
      fake.conns.push(conn);
      return conn as unknown as DataConnection;
    });

    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "acceptor");
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(1));
    fake.emit("error", { type: "peer-unavailable" });
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(2));
    expect(onPartnerReached).not.toHaveBeenCalled();

    peerConnections[1].remoteDescription = { type: "answer" };
    peerConnections[1].dispatchEvent(new Event("signalingstatechange"));
    expect(onPartnerReached).toHaveBeenCalledTimes(1);
    fake.conns[1].emit("open");
    await promise;
    peerConnections[1].dispatchEvent(new Event("signalingstatechange"));
    expect(onPartnerReached).toHaveBeenCalledTimes(1);
  });

  test("a channel that will not open is a transport fault, not a no-show", async () => {
    stubWindow();
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const rejection = dialAsAcceptor(generateSharedSecret(), endpoint, {
      peerFactory: cap.factory,
      openTimeoutMs: 5,
    }).catch((error: unknown) => error);

    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "acceptor");
    // The dial is answered -- no peer-unavailable -- so the inviter is present
    // and the channel simply never opens; that is not the partner's no-show.
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(1));

    const settled = await rejection;
    expect(settled).toBeInstanceOf(Error);
    expect(settled).not.toBeInstanceOf(PartnerNoShowError);
    expect((settled as Error).message).toContain("timed out opening");
  });

  describe("the overall limit reached inside an attempt", () => {
    // Fake timers, so the attempt the limit cuts short is the one each test
    // means whatever the runner's load.
    const TOTAL_MS = 60_000;

    interface DialedConn {
      emit: (event: string) => void;
      answer: () => void;
    }

    async function startDial(openTimeoutMs: number) {
      vi.useFakeTimers();
      stubWindow();
      const fake = new FakePeer();
      const conns: Array<DialedConn> = [];
      fake.connect.mockImplementation(() => {
        const pc = Object.assign(new EventTarget(), {
          remoteDescription: null as object | null,
          iceGatheringState: "new",
          getConfiguration: () => ({ iceServers: [] }),
        });
        const conn = Object.assign(new FakeConn(), { peerConnection: pc });
        conns.push({
          emit: (event) => conn.emit(event),
          answer: () => {
            pc.remoteDescription = { type: "answer" };
            pc.dispatchEvent(new Event("signalingstatechange"));
          },
        });
        return conn as unknown as DataConnection;
      });
      const onPathFailed = vi.fn();
      const rejection = dialAsAcceptor(generateSharedSecret(), endpoint, {
        peerFactory: captureFactory(fake).factory,
        retryDelayMs: 100,
        openTimeoutMs,
        totalTimeoutMs: TOTAL_MS,
        onPathFailed,
      }).catch((error: unknown) => error);
      await vi.waitFor(() =>
        expect(fake.listenerCount("open")).toBeGreaterThan(0),
      );
      fake.emit("open", "acceptor");
      const attempt = async (count: number): Promise<void> => {
        await vi.waitFor(() => expect(conns).toHaveLength(count));
      };
      await attempt(1);
      return { fake, conns, onPathFailed, rejection, attempt };
    }

    test("after an answer that the inviter is not there is its no-show", async () => {
      const dial = await startDial(TOTAL_MS);
      dial.fake.emit("error", { type: "peer-unavailable" });
      await dial.attempt(2);
      await vi.advanceTimersByTimeAsync(TOTAL_MS);

      const settled = await dial.rejection;
      expect(settled).toBeInstanceOf(PartnerNoShowError);
      expect(
        failureFor("exchange", settled, { seat: "acceptor" }),
      ).toMatchObject({ partnerNoShow: true });
      expect(dial.onPathFailed).not.toHaveBeenCalled();
      expect(dial.fake.destroy).toHaveBeenCalledTimes(1);
    });

    test("with the inviter's answer to that attempt is no no-show", async () => {
      const dial = await startDial(TOTAL_MS);
      dial.fake.emit("error", { type: "peer-unavailable" });
      await dial.attempt(2);
      dial.conns[1].answer();
      await vi.advanceTimersByTimeAsync(TOTAL_MS);

      const settled = await dial.rejection;
      expect(settled).not.toBeInstanceOf(PartnerNoShowError);
      expect((settled as Error).message).toContain("timed out opening");
    });

    test("with no answer that the inviter was away is no no-show", async () => {
      const dial = await startDial(2 * TOTAL_MS);
      await vi.advanceTimersByTimeAsync(TOTAL_MS);

      const settled = await dial.rejection;
      expect(settled).not.toBeInstanceOf(PartnerNoShowError);
      expect((settled as Error).message).toContain("timed out opening");
    });

    test("a blocked channel after an earlier absence stays a path failure", async () => {
      const dial = await startDial(10_000);
      dial.fake.emit("error", { type: "peer-unavailable" });
      await dial.attempt(2);
      await vi.advanceTimersByTimeAsync(10_000);

      const settled = await dial.rejection;
      expect(settled).not.toBeInstanceOf(PartnerNoShowError);
      expect((settled as Error).message).toContain("timed out opening");
      expect(dial.onPathFailed).toHaveBeenCalledWith("channel-not-opened");
    });
  });

  test("aborts the dial via the signal and destroys the peer", async () => {
    stubWindow();
    const controller = new AbortController();
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const promise = dialAsAcceptor(generateSharedSecret(), endpoint, {
      peerFactory: cap.factory,
      signal: controller.signal,
    });

    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    controller.abort();

    const rejection = await promise.catch((error: unknown) => error);
    expect((rejection as Error).message).toContain("aborted");
    // The dial was stopped rather than answered: the partner's absence was never
    // established, so this is not the no-show condition.
    expect(rejection).not.toBeInstanceOf(PartnerNoShowError);
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });

  test("redacts derived ids from a rejected fatal dial error", async () => {
    stubWindow();
    const secret = generateSharedSecret();
    const inviterId = await deriveRendezvousPeerId(secret, "inviter");
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const promise = dialAsAcceptor(secret, endpoint, {
      peerFactory: cap.factory,
    });

    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "acceptor");
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalled());
    // PeerJS interpolates the dialed (remote) id into this fatal error.
    fake.emit(
      "error",
      new Error(`Negotiation of connection to ${inviterId} failed.`),
    );

    const rejection = await promise.catch((e: unknown) => e);
    expect(rejection).toBeInstanceOf(Error);
    expect((rejection as Error).message).not.toContain(inviterId);
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });
});

describe("the inbound connections a registered peer holds", () => {
  /** An inbound connection as PeerJS hands one out. */
  function offered(peer: string, serialization = "binary") {
    return { peer, serialization, close: vi.fn() };
  }

  test("the inviter takes one connection, from the acceptor id of its secret, and closes every other", async () => {
    stubWindow();
    const secret = generateSharedSecret();
    const acceptorId = await deriveRendezvousPeerId(secret, "acceptor");
    const fake = new FakePeer();
    const promise = listenAsInviter(secret, endpoint, {
      peerFactory: captureFactory(fake).factory,
    });
    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "inviter-id");
    const peer = await promise;

    const waiting = waitForIncomingConnection(peer, { timeoutMs: 1000 });
    const foreign = offered("someone-else");
    const json = offered(acceptorId, "json");
    const taken = offered(acceptorId);
    const second = offered(acceptorId);
    for (const conn of [foreign, json, taken, second])
      fake.emit("connection", conn);

    expect(await waiting).toBe(taken);
    expect(taken.close).not.toHaveBeenCalled();
    for (const refused of [foreign, json, second])
      expect(refused.close).toHaveBeenCalledTimes(1);
  });

  test("the acceptor closes every inbound connection, its partner's id included", async () => {
    stubWindow();
    const secret = generateSharedSecret();
    const inviterId = await deriveRendezvousPeerId(secret, "inviter");
    const fake = new FakePeer();
    void dialAsAcceptor(secret, endpoint, {
      peerFactory: captureFactory(fake).factory,
    }).catch(() => undefined);
    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );

    const fromInviter = offered(inviterId);
    const foreign = offered("someone-else");
    fake.emit("connection", fromInviter);
    fake.emit("connection", foreign);

    expect(fromInviter.close).toHaveBeenCalledTimes(1);
    expect(foreign.close).toHaveBeenCalledTimes(1);
    await expect(
      waitForIncomingConnection(fake as unknown as Peer, { timeoutMs: 10 }),
    ).rejects.toBeInstanceOf(PartnerNoShowError);
  });
});

describe("a signaling server that never confirms registration", () => {
  test("the spec's 30 s bound is the default", () => {
    expect(BROKER_REGISTRATION_TIMEOUT_MS).toBe(30_000);
  });

  test("the acceptor gives up at the bound and destroys the peer", async () => {
    stubWindow();
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const rejection = await dialAsAcceptor(generateSharedSecret(), endpoint, {
      peerFactory: cap.factory,
      registrationTimeoutMs: 5,
    }).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(ConnectionError);
    expect(rejection).toMatchObject({
      kind: "transport",
      message:
        "The coordination server did not accept this side within 0.005 seconds.",
    });
    expect(failureCauseOf(rejection)).toEqual({
      kind: "coordination-server-connection-failed",
      failure: "no-confirmation",
      timedOutMs: 5,
    });
    expect(rejection).not.toBeInstanceOf(PartnerNoShowError);
    expect(fake.connect).not.toHaveBeenCalled();
    expect(fake.destroy).toHaveBeenCalledTimes(1);
    expect(fake.listenerCount("open")).toBe(0);
  });

  test("the inviter gives up at the bound and destroys the peer", async () => {
    stubWindow();
    const fake = new FakePeer();
    const cap = captureFactory(fake);
    const rejection = await listenAsInviter(generateSharedSecret(), endpoint, {
      peerFactory: cap.factory,
      registrationTimeoutMs: 5,
    }).catch((error: unknown) => error);

    expect(rejection).toMatchObject({
      kind: "transport",
      message:
        "The coordination server did not accept this side within 0.005 seconds.",
    });
    expect(fake.destroy).toHaveBeenCalledTimes(1);
  });
});

describe("a registration a PeerJS error ends", () => {
  const SERVER_TEXT = "text the coordination server chose";
  const connectionFailed = (
    failure: "no-connection" | "closed" | "server-error",
  ): FailureCause => ({
    kind: "coordination-server-connection-failed",
    failure,
  });
  const cases: Array<[string, string, string, FailureCause, string]> = [
    [
      "server-error",
      "server-error",
      SERVER_TEXT,
      connectionFailed("server-error"),
      "transport",
    ],
    [
      "a server-error naming an invalid key",
      "server-error",
      "Invalid key provided",
      { kind: "coordination-key-refused" },
      "usage",
    ],
    [
      "invalid-key",
      "invalid-key",
      SERVER_TEXT,
      { kind: "coordination-key-refused" },
      "usage",
    ],
    [
      "unavailable-id",
      "unavailable-id",
      SERVER_TEXT,
      { kind: "role-taken", at: "coordination-server" },
      "usage",
    ],
    [
      "network",
      "network",
      SERVER_TEXT,
      connectionFailed("no-connection"),
      "transport",
    ],
    [
      "socket-error",
      "socket-error",
      SERVER_TEXT,
      connectionFailed("no-connection"),
      "transport",
    ],
    [
      "socket-closed",
      "socket-closed",
      SERVER_TEXT,
      connectionFailed("closed"),
      "transport",
    ],
  ];

  async function rejectionOf(
    role: "inviter" | "acceptor",
    error: Error,
  ): Promise<unknown> {
    stubWindow();
    const fake = new FakePeer();
    // No budget to try a taken id again in.
    const options = {
      peerFactory: captureFactory(fake).factory,
      totalTimeoutMs: 0,
    };
    const settled =
      role === "inviter"
        ? listenAsInviter(generateSharedSecret(), endpoint, options)
        : dialAsAcceptor(generateSharedSecret(), endpoint, options);
    const rejection = settled.catch((e: unknown) => e);
    await vi.waitFor(() =>
      expect(fake.listenerCount("error")).toBeGreaterThan(0),
    );
    fake.emit("error", error);
    const result = await rejection;
    expect(fake.destroy).toHaveBeenCalledTimes(1);
    return result;
  }

  describe.each(["inviter", "acceptor"] as const)("as the %s", (role) => {
    test.each(cases)(
      "%s states the catalog's sentence for its cause and none of the server's text",
      async (_name, type, text, cause, kind) => {
        const rejection = await rejectionOf(role, peerJsError(type, text));
        expect(rejection).toBeInstanceOf(ConnectionError);
        expect(rejection).toMatchObject({
          kind,
          message: failureCauseSentence(cause),
        });
        expect(failureCauseOf(rejection)).toEqual(cause);
        expect(webRemedyForCause(cause)).toEqual(expect.any(String));
        expect((rejection as Error).message).not.toContain(text);
      },
    );

    test.each([
      ["invalid-key", "invalid-key"],
      ["a server-error naming an invalid key", "server-error"],
    ])(
      "%s reaches the run's alert as the sentence and this app's remedy",
      async (_name, type) => {
        const rejection = await rejectionOf(
          role,
          peerJsError(type, "Invalid key provided"),
        );
        expect(failureFor("exchange", rejection, { seat: role })).toMatchObject(
          {
            title: "The coordination server refused this connection",
            message:
              "The coordination server refused this side's API key. " +
              (role === "inviter"
                ? "Choose Start over with a fresh invitation, change the " +
                  "Coordination server under Connection settings, and send " +
                  "your partner the new invitation."
                : "Ask your partner for a new invitation that uses another " +
                  "coordination server."),
          },
        );
      },
    );

    // A refused key meets the same refusal on every retry, so the alert
    // withholds Try again and leaves a fresh invitation as the way on. A
    // passing network fault, or a stale registration that expires, can
    // succeed on a retry, which stays offered with no fresh invitation.
    test.each([
      ["invalid-key", "invalid-key", "withheld", true],
      ["server-error", "server-error", "offered", false],
      ["unavailable-id", "unavailable-id", "offered", false],
    ] as const)(
      "a %s registration failure's alert has its retry %s",
      async (_name, type, retry, freshInvitationOnly) => {
        const rejection = await rejectionOf(role, peerJsError(type, "x"));
        const failure = failureFor("exchange", rejection, { seat: role });
        expect(failure.retry).toBe(retry);
        expect(failure.settingsCannotResolve === true).toBe(
          freshInvitationOnly,
        );
        expect(failure.category).toBe(
          freshInvitationOnly ? "config" : "exchange",
        );
        expect(failure.freshInvitationBesideRetry).toBeUndefined();
      },
    );

    test("a type with a message of PeerJS's own keeps it", async () => {
      const rejection = await rejectionOf(
        role,
        peerJsError("browser-incompatible", "no WebRTC here"),
      );
      expect(rejection).toMatchObject({ message: "no WebRTC here" });
      expect(failureCauseOf(rejection)).toBeUndefined();
    });
  });
});

describe("the path failures a relay fallback starts on", () => {
  test.each([
    ["a socket error", { type: "socket-error" }, ["signaling-unreachable"]],
    ["a closed socket", { type: "socket-closed" }, ["signaling-unreachable"]],
    ["an id the server refused", { type: "unavailable-id" }, []],
  ])(
    "an inviter's registration failing on %s",
    async (_name, error, expected) => {
      stubWindow();
      const fake = new FakePeer();
      const failures: Array<string> = [];
      const rejection = listenAsInviter(generateSharedSecret(), endpoint, {
        peerFactory: captureFactory(fake).factory,
        totalTimeoutMs: 0,
        onPathFailed: (failure) => failures.push(failure),
      }).catch(() => undefined);
      await vi.waitFor(() =>
        expect(fake.listenerCount("error")).toBeGreaterThan(0),
      );
      fake.emit("error", error);
      await rejection;
      expect(failures).toEqual(expected);
    },
  );

  test("a registration the server never confirms", async () => {
    stubWindow();
    const failures: Array<string> = [];
    await dialAsAcceptor(generateSharedSecret(), endpoint, {
      peerFactory: captureFactory(new FakePeer()).factory,
      registrationTimeoutMs: 5,
      onPathFailed: (failure) => failures.push(failure),
    }).catch(() => undefined);
    expect(failures).toEqual(["signaling-unreachable"]);
  });

  test.each([
    ["the channel-open bound passing", () => {}, ["channel-not-opened"]],
    [
      "a channel error",
      (fake: FakePeer) => fake.conns[0].emit("error", new Error("ice")),
      ["connection-failed"],
    ],
    [
      "the coordination server lost",
      (fake: FakePeer) => fake.emit("error", { type: "network" }),
      ["signaling-unreachable"],
    ],
  ])("an acceptor's dial ending on %s", async (_name, fault, expected) => {
    stubWindow();
    const fake = new FakePeer();
    const failures: Array<string> = [];
    const rejection = dialAsAcceptor(generateSharedSecret(), endpoint, {
      peerFactory: captureFactory(fake).factory,
      openTimeoutMs: 50,
      onPathFailed: (failure) => failures.push(failure),
    }).catch(() => undefined);
    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "acceptor");
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(1));
    fault(fake);
    await rejection;
    expect(failures).toEqual(expected);
  });

  test("an inviter that never registers is no path failure", async () => {
    stubWindow();
    const fake = new FakePeer();
    const failures: Array<string> = [];
    const rejection = dialAsAcceptor(generateSharedSecret(), endpoint, {
      peerFactory: captureFactory(fake).factory,
      retryDelayMs: 120_000,
      totalTimeoutMs: 60_000,
      onPathFailed: (failure) => failures.push(failure),
    }).catch(() => undefined);
    await vi.waitFor(() =>
      expect(fake.listenerCount("open")).toBeGreaterThan(0),
    );
    fake.emit("open", "acceptor");
    await vi.waitFor(() => expect(fake.connect).toHaveBeenCalledTimes(1));
    fake.emit("error", { type: "peer-unavailable" });
    await rejection;
    expect(failures).toEqual([]);
  });
});

describe("peer logging wiring", () => {
  // Assert the wired-in logFunction redacts every id in `ids` -- in particular
  // the remote id, which is the one PeerJS interpolates into its warnings, so it
  // must be in the redaction set, not just the local id the peer registers under.
  function expectRedactsAll(
    options: PeerOptions | undefined,
    ids: Array<string>,
  ): void {
    expect(typeof options?.debug).toBe("number");
    expect(typeof options?.logFunction).toBe("function");
    const logFn = options?.logFunction as unknown as (
      level: number,
      ...rest: Array<unknown>
    ) => void;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const id of ids)
        logFn(2, `You received a malformed message from ${id}`);
      const printed = warnSpy.mock.calls.flat().join(" ");
      expect(printed).toContain("[redacted-peer-id]");
      for (const id of ids) expect(printed).not.toContain(id);
    } finally {
      warnSpy.mockRestore();
    }
  }

  test("listenAsInviter installs a logFunction redacting both derived ids", async () => {
    stubWindow();
    const secret = generateSharedSecret();
    const [inviterId, acceptorId] = await Promise.all([
      deriveRendezvousPeerId(secret, "inviter"),
      deriveRendezvousPeerId(secret, "acceptor"),
    ]);

    let capturedOptions: PeerOptions | undefined;
    const controller = new AbortController();
    const promise = listenAsInviter(secret, endpoint, {
      signal: controller.signal,
      peerFactory: (_id, options) => {
        capturedOptions = options;
        return new FakePeer() as unknown as Peer;
      },
    });

    await vi.waitFor(() => expect(capturedOptions).toBeDefined());
    expectRedactsAll(capturedOptions, [inviterId, acceptorId]);

    // Drain the otherwise-pending listen so the test leaves nothing hanging.
    controller.abort();
    await expect(promise).rejects.toThrow(/aborted/i);
  });

  test("dialAsAcceptor installs a logFunction redacting both derived ids", async () => {
    stubWindow();
    const secret = generateSharedSecret();
    const [inviterId, acceptorId] = await Promise.all([
      deriveRendezvousPeerId(secret, "inviter"),
      deriveRendezvousPeerId(secret, "acceptor"),
    ]);

    let capturedOptions: PeerOptions | undefined;
    const controller = new AbortController();
    const promise = dialAsAcceptor(secret, endpoint, {
      signal: controller.signal,
      peerFactory: (_id, options) => {
        capturedOptions = options;
        return new FakePeer() as unknown as Peer;
      },
    });

    await vi.waitFor(() => expect(capturedOptions).toBeDefined());
    expectRedactsAll(capturedOptions, [inviterId, acceptorId]);

    controller.abort();
    await expect(promise).rejects.toThrow(/aborted/i);
  });
});

// The endpoint is written by the remote partner and the operator cannot
// inspect it, so a host or path whose shape could put the signaling socket on
// another server is refused outright rather than dialed. What each shape does
// to the address the real PeerJS client assembles is measured in
// test/browser/webrtcEndpointAuthority.test.ts.
describe("an invitation endpoint that could move the dialed address", () => {
  const refusedHosts: Array<[string, string]> = [
    ["userinfo", "inviter.example.org@evil.example.org"],
    ["a path of its own", "inviter.example.org/x"],
    ["a query", "inviter.example.org?x"],
    ["a fragment", "inviter.example.org#x"],
    ["a backslash", "inviter.example.org\\evil.example.org"],
    ["a space", "inviter.example.org evil.example.org"],
    ["a tab", "inviter.example.org\tevil.example.org"],
    // The bare-authority rule `alcove accept` applies: a port belongs in the
    // endpoint's own port field.
    ["a port", "h.example:99"],
    ["the scheme's default port", "h.example:443"],
    ["an unterminated IPv6 literal", "[::1"],
  ];

  const refusedPaths: Array<[string, string]> = [
    ["userinfo", "/api/@evil.example.org"],
    ["a query", "/api/?x"],
    ["a fragment", "/api/#x"],
    ["a backslash", "/api\\evil.example.org"],
    ["a space", "/api /"],
    ["a tab", "/api\t/"],
    ["no leading separator", "api/"],
  ];

  test.each(refusedHosts)(
    "a host carrying %s is refused before a peer is constructed",
    async (_shape, host) => {
      stubWindow();
      const fake = new FakePeer();
      const cap = captureFactory(fake);

      await expect(
        dialAsAcceptor(
          generateSharedSecret(),
          { ...endpoint, host },
          { peerFactory: cap.factory },
        ),
      ).rejects.toThrow(WEBRTC_ENDPOINT_HOST_REFUSED);

      // Nothing was registered with any broker, so the refusal cost the
      // rendezvous nothing and disclosed neither derived id.
      expect(() => cap.id()).toThrow("peer not constructed");
    },
  );

  test.each(refusedPaths)(
    "a path carrying %s is refused before a peer is constructed",
    async (_shape, path) => {
      stubWindow();
      const fake = new FakePeer();
      const cap = captureFactory(fake);

      await expect(
        dialAsAcceptor(
          generateSharedSecret(),
          { ...endpoint, path },
          { peerFactory: cap.factory },
        ),
      ).rejects.toThrow(WEBRTC_ENDPOINT_PATH_REFUSED);

      expect(() => cap.id()).toThrow("peer not constructed");
    },
  );

  test("the refusal repeats neither the host nor the path it refused", async () => {
    stubWindow();
    const host = "inviter.example.org@evil.example.org";
    const rejection = await dialAsAcceptor(
      generateSharedSecret(),
      { ...endpoint, host },
      { peerFactory: captureFactory(new FakePeer()).factory },
    ).catch((e: unknown) => e);

    expect((rejection as Error).message).not.toContain("evil.example.org");
  });

  test("a bracketed IPv6 literal host is dialed as written", async () => {
    stubWindow();
    const fake = new FakePeer();
    let capturedOptions: PeerOptions | undefined;
    const controller = new AbortController();
    const promise = dialAsAcceptor(
      generateSharedSecret(),
      { ...endpoint, host: "[2001:db8::1]" },
      {
        signal: controller.signal,
        peerFactory: (_id, options) => {
          capturedOptions = options;
          return fake as unknown as Peer;
        },
      },
    );

    await vi.waitFor(() => expect(capturedOptions).toBeDefined());
    expect(capturedOptions?.host).toBe("[2001:db8::1]");

    controller.abort();
    await expect(promise).rejects.toThrow(/aborted/i);
  });

  test("an endpoint omitting the path takes this app's own mount point", async () => {
    stubWindow();
    const fake = new FakePeer();
    let capturedOptions: PeerOptions | undefined;
    const controller = new AbortController();
    const promise = dialAsAcceptor(
      generateSharedSecret(),
      { channel: "webrtc", host: "inviter.example.org", port: 3000 },
      {
        signal: controller.signal,
        peerFactory: (_id, options) => {
          capturedOptions = options;
          return fake as unknown as Peer;
        },
      },
    );

    await vi.waitFor(() => expect(capturedOptions).toBeDefined());
    expect(capturedOptions?.path).toBe("/api/");

    controller.abort();
    await expect(promise).rejects.toThrow(/aborted/i);
  });
});

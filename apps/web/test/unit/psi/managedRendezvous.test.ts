import { afterEach, describe, expect, test, vi } from "vitest";

import { default as EventEmitter } from "eventemitter3";

import { deriveRendezvousPeerId } from "@alcove/webrtc/rendezvous";
import { enrollRelayKeyWithinWait } from "@alcove/relay/relayRegistrarClient";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  BROKER_REGISTRATION_TIMEOUT_MS,
  HELD_ID_RETRY_WINDOW_MS,
  buildIceServers,
  dialAsAcceptor,
  listenAsInviter,
} from "@psi/transport/rendezvous";
import {
  ManagedSignalingEndpointRefusedError,
  assertManagedRendezvousPossible,
  assertManagedRerunDispatchable,
  beginManagedRendezvous,
  managedRendezvousPreviousSecret,
  managedRunRelayPlan,
  managedSignalingEndpoint,
} from "@psi/managed/managedRendezvous";
import { PartnerNoShowError } from "@psi/transport/waitForConnection";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { defaultRelayNotEnrolledNotice } from "@psi/transport/defaultRelayRefusal";

import type { DataConnection } from "peerjs";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type Peer from "peerjs";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

import type {
  ManagedRendezvousFlows,
  ManagedRendezvousRecord,
} from "@psi/managed/managedRendezvous";
import type { ManagedExchangeSide } from "@psi/managed/managedExchangeRecord";

// The side-dispatched rendezvous, tested in Node with the rendezvous flows faked:
// the record's local `side` selects listenAsInviter vs dialAsAcceptor, the
// current sharedSecret goes to whichever runs (its peer id derives fresh, never
// from storage), and both sides reach the signaling server the record saved,
// never the app's own location.

const LABEL = "Riverbend quarterly";

/** Plan the relays of a record of `side` holding `sharedSecret` and
 * `exchangeFile`, then begin its rendezvous on them, as a run does. */
async function begin(
  side: ManagedExchangeSide,
  sharedSecret: string,
  file: ExchangeSpec,
  options: Parameters<typeof managedRunRelayPlan>[1] &
    Omit<Parameters<typeof beginManagedRendezvous>[1], "relayPlan"> = {},
  local: Pick<ManagedRendezvousRecord, "ownRelay" | "defaultRelayOn"> = {},
) {
  const record = {
    id: "rendezvous-record",
    side,
    sharedSecret,
    exchangeFile: file,
    label: LABEL,
    ...local,
  };
  const relayPlan = await managedRunRelayPlan(record, options);
  return beginManagedRendezvous(record, { ...options, relayPlan });
}

// Every locator field differs from the stubbed app location below, so an
// assertion on the dial endpoint distinguishes the two sources.
const webrtcLocator: WebRTCExchangeLocator = {
  channel: "webrtc",
  host: "signaling.example.org",
  port: 9999,
  path: "/stored-locator/",
};

function exchangeFile(
  locator: WebRTCExchangeLocator = webrtcLocator,
): ExchangeSpec {
  return composeManagedExchangeFile({
    connection: locator,
    linkageTerms: getDefaultLinkageTerms("County Health Dept"),
  });
}

/** A fake peer the flows resolve, distinct per flow so a test can tell which ran. */
function fakePeer(tag: string): Peer {
  return { tag } as unknown as Peer;
}

function fakeConn(): DataConnection {
  return {} as unknown as DataConnection;
}

/** Recording flows: capture the (secret, endpoint) each flow was called with, so a
 * test asserts the side dispatch and the current-secret pass-through. */
function recordingFlows(): {
  flows: ManagedRendezvousFlows;
  inviterCalls: Array<{
    secret: string;
    endpoint: WebRTCEndpoint;
    options: Parameters<ManagedRendezvousFlows["listenAsInviter"]>[2];
  }>;
  acceptorCalls: Array<{
    secret: string;
    endpoint: WebRTCEndpoint;
    options: Parameters<ManagedRendezvousFlows["dialAsAcceptor"]>[2];
  }>;
} {
  const inviterCalls: Array<{
    secret: string;
    endpoint: WebRTCEndpoint;
    options: Parameters<ManagedRendezvousFlows["listenAsInviter"]>[2];
  }> = [];
  const acceptorCalls: Array<{
    secret: string;
    endpoint: WebRTCEndpoint;
    options: Parameters<ManagedRendezvousFlows["dialAsAcceptor"]>[2];
  }> = [];
  const flows: ManagedRendezvousFlows = {
    listenAsInviter: (secret, endpoint, options) => {
      inviterCalls.push({ secret, endpoint, options });
      return Promise.resolve(fakePeer("inviter"));
    },
    dialAsAcceptor: (secret, endpoint, options) => {
      acceptorCalls.push({ secret, endpoint, options });
      return Promise.resolve([fakePeer("acceptor"), fakeConn()]);
    },
  };
  return { flows, inviterCalls, acceptorCalls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The app's own location, stubbed: what the acceptor's dial endpoint must derive
 * from. */
function stubAppLocation(): void {
  vi.stubGlobal("window", {
    location: {
      origin: "https://app.example.test:3000",
      hostname: "app.example.test",
      port: "3000",
      protocol: "https:",
    },
  });
}

describe("beginManagedRendezvous: side dispatch", () => {
  test("side inviter runs listenAsInviter with the current secret, not dialAsAcceptor", async () => {
    const secret = generateSharedSecret();
    const { flows, inviterCalls, acceptorCalls } = recordingFlows();

    const acquisition = await begin("inviter", secret, exchangeFile(), {
      flows,
    });

    expect(acquisition.side).toBe("inviter");
    expect(inviterCalls.map((call) => call.secret)).toEqual([secret]);
    // The acceptor flow was never reached: the dispatch is on `side`.
    expect(acceptorCalls).toHaveLength(0);
  });

  test("side acceptor runs dialAsAcceptor with the current secret", async () => {
    stubAppLocation();
    const secret = generateSharedSecret();
    const { flows, inviterCalls, acceptorCalls } = recordingFlows();

    const acquisition = await begin("acceptor", secret, exchangeFile(), {
      flows,
    });

    expect(acquisition.side).toBe("acceptor");
    expect(inviterCalls).toHaveLength(0);
    expect(acceptorCalls).toHaveLength(1);
    expect(acceptorCalls[0].secret).toBe(secret);
  });

  test("the acceptor dials the signaling server its record saved, not the app's own", async () => {
    stubAppLocation();
    const { flows, acceptorCalls } = recordingFlows();

    await begin("acceptor", generateSharedSecret(), exchangeFile(), { flows });

    expect(acceptorCalls[0].endpoint).toEqual({
      channel: "webrtc",
      host: webrtcLocator.host,
      port: webrtcLocator.port,
      path: webrtcLocator.path,
    });
  });

  test("the inviter registers at the signaling server its record saved, not the app's own", async () => {
    stubAppLocation();
    const { flows, inviterCalls } = recordingFlows();

    await begin("inviter", generateSharedSecret(), exchangeFile(), { flows });

    expect(inviterCalls[0].endpoint).toEqual({
      channel: "webrtc",
      host: webrtcLocator.host,
      port: webrtcLocator.port,
      path: webrtcLocator.path,
    });
  });

  test("a saved address with no port or path is dialled as saved, the defaults left to the dial", async () => {
    const { flows, acceptorCalls } = recordingFlows();

    await begin(
      "acceptor",
      generateSharedSecret(),
      exchangeFile({ channel: "webrtc", host: "signaling.example.org" }),
      { flows },
    );

    expect(acceptorCalls[0].endpoint).toEqual({
      channel: "webrtc",
      host: "signaling.example.org",
    });
  });

  test("passes a supplied peer-wait bound into the inviter's retry of a taken id", async () => {
    stubAppLocation();
    const { flows, inviterCalls } = recordingFlows();

    await begin("inviter", generateSharedSecret(), exchangeFile(), {
      flows,
      peerWaitTimeoutMs: 90_000,
    });

    expect(inviterCalls[0].options?.totalTimeoutMs).toBe(90_000);
  });

  test("passes a supplied peer-wait bound into the acceptor's dial budget", async () => {
    stubAppLocation();
    const { flows, acceptorCalls } = recordingFlows();

    await begin("acceptor", generateSharedSecret(), exchangeFile(), {
      flows,
      peerWaitTimeoutMs: 90_000,
    });

    expect(acceptorCalls[0].options?.totalTimeoutMs).toBe(90_000);
  });

  test("hands the partner's arrival to the acceptor's dial", async () => {
    stubAppLocation();
    const { flows, acceptorCalls } = recordingFlows();
    const onPartnerReached = vi.fn();

    await begin("acceptor", generateSharedSecret(), exchangeFile(), {
      flows,
      onPartnerReached,
    });

    expect(acceptorCalls[0].options?.onPartnerReached).toBe(onPartnerReached);
  });

  test("supplies no dial budget of its own when none is given", async () => {
    stubAppLocation();
    const { flows, acceptorCalls } = recordingFlows();

    await begin("acceptor", generateSharedSecret(), exchangeFile(), { flows });

    // Absent rather than an explicit undefined, and absent rather than a bound
    // this module picked: the dial keeps the flows' own shared default, and the
    // only policy that overrides it is the scheduled runner's window clamp.
    expect(acceptorCalls[0].options).not.toHaveProperty("totalTimeoutMs");
  });

  test("a non-webrtc stored connection cannot re-run and fails before any flow", async () => {
    // A record whose connection is not webrtc is not live-coordinated; the dispatch
    // must fail before either flow runs, on either side.
    const notWebrtc = {
      ...exchangeFile(),
      connection: { channel: "filedrop" },
    } as unknown as ExchangeSpec;
    const { flows, inviterCalls, acceptorCalls } = recordingFlows();
    await expect(
      begin("acceptor", generateSharedSecret(), notWebrtc, {
        flows,
      }),
    ).rejects.toThrow(/webrtc/);
    await expect(
      begin("inviter", generateSharedSecret(), notWebrtc, {
        flows,
      }),
    ).rejects.toThrow(/webrtc/);
    expect(inviterCalls).toHaveLength(0);
    expect(acceptorCalls).toHaveLength(0);
  });
});

describe("beginManagedRendezvous: registration bound", () => {
  function registrationBoundFlows(): {
    flows: ManagedRendezvousFlows;
    options: Array<{ registrationTimeoutMs?: number } | undefined>;
  } {
    const options: Array<{ registrationTimeoutMs?: number } | undefined> = [];
    const flows: ManagedRendezvousFlows = {
      listenAsInviter: (_secret, _endpoint, flowOptions) => {
        options.push(flowOptions);
        return Promise.resolve(fakePeer("inviter"));
      },
      dialAsAcceptor: (_secret, _endpoint, flowOptions) => {
        options.push(flowOptions);
        return Promise.resolve([fakePeer("acceptor"), fakeConn()]);
      },
    };
    return { flows, options };
  }

  test.each(["inviter", "acceptor"] as const)(
    "the %s's registration ends with a peer wait shorter than its default",
    async (side) => {
      stubAppLocation();
      const { flows, options } = registrationBoundFlows();
      const peerWaitTimeoutMs = BROKER_REGISTRATION_TIMEOUT_MS - 18_000;

      await begin(side, generateSharedSecret(), exchangeFile(), {
        flows,
        peerWaitTimeoutMs,
      });

      expect(options).toHaveLength(1);
      expect(options[0]?.registrationTimeoutMs).toBe(peerWaitTimeoutMs);
    },
  );

  test.each(["inviter", "acceptor"] as const)(
    "the %s's registration keeps its default under a longer peer wait",
    async (side) => {
      stubAppLocation();
      const { flows, options } = registrationBoundFlows();

      await begin(side, generateSharedSecret(), exchangeFile(), {
        flows,
        peerWaitTimeoutMs: 90_000,
      });

      expect(options[0]?.registrationTimeoutMs).toBe(
        BROKER_REGISTRATION_TIMEOUT_MS,
      );
    },
  );

  test.each(["inviter", "acceptor"] as const)(
    "the %s's registration bound is left to the flow with no peer wait",
    async (side) => {
      stubAppLocation();
      const { flows, options } = registrationBoundFlows();

      await begin(side, generateSharedSecret(), exchangeFile(), { flows });

      expect(options[0]).not.toHaveProperty("registrationTimeoutMs");
    },
  );
});

describe("a saved signaling address that fails validation", () => {
  /** A record whose saved `connection.server` is `server`, as storage could
   * hold it past the type. */
  function withSavedServer(server: Record<string, unknown>): ExchangeSpec {
    const file = exchangeFile();
    return {
      ...file,
      connection: { ...file.connection, server },
    } as unknown as ExchangeSpec;
  }

  const refused: Array<[string, Record<string, unknown>, RegExp]> = [
    [
      "a host holding @",
      { host: "partner.example@attacker.example", port: 443, path: "/api/" },
      /names a host that is not a host name or IP address alone/,
    ],
    [
      "a host holding /",
      { host: "attacker.example/x", path: "/api/" },
      /names a host that is not a host name or IP address alone/,
    ],
    [
      "a path not starting with /",
      { host: "signaling.example.org", path: "api/" },
      /names a path that could move the connection/,
    ],
    [
      "a path holding ?",
      { host: "signaling.example.org", path: "/api/?x=" },
      /names a path that could move the connection/,
    ],
    [
      "port 0",
      { host: "signaling.example.org", port: 0 },
      /is not a complete host, port, and path/,
    ],
    [
      "an empty path",
      { host: "signaling.example.org", path: "" },
      /is not a complete host, port, and path/,
    ],
    ["no host", { path: "/api/" }, /is not a complete host, port, and path/],
  ];

  const sides = ["acceptor", "inviter"] as const;

  test.each(
    sides.flatMap((side) =>
      refused.map(
        ([name, server, reason]) => [side, name, server, reason] as const,
      ),
    ),
  )(
    "an %s's %s refuses the re-run, naming the exchange, before any flow runs",
    async (side, _name, server, reason) => {
      const { flows, inviterCalls, acceptorCalls } = recordingFlows();
      const file = withSavedServer(server);

      const rejection: unknown = await begin(
        side,
        generateSharedSecret(),
        file,
        { flows },
      ).catch((error: unknown) => error);

      expect(rejection).toBeInstanceOf(ManagedSignalingEndpointRefusedError);
      const message = (rejection as Error).message;
      expect(message).toMatch(/^The saved exchange "Riverbend quarterly"/);
      expect(message).toMatch(reason);
      if (typeof server.host === "string")
        expect(message).not.toContain(server.host);
      expect(acceptorCalls).toHaveLength(0);
      expect(inviterCalls).toHaveLength(0);
      expect(() =>
        assertManagedRendezvousPossible({
          side,
          exchangeFile: file,
          label: LABEL,
        }),
      ).toThrow(ManagedSignalingEndpointRefusedError);
    },
  );

  test("an unlabelled exchange is named as this saved exchange", () => {
    expect(() =>
      managedSignalingEndpoint({
        side: "acceptor",
        exchangeFile: withSavedServer({ host: "a@b" }),
        label: " ",
      }),
    ).toThrow(/^This saved exchange cannot run/);
  });

  test.each([
    ["acceptor", "Ask your partner for a new invitation and accept it."],
    [
      "inviter",
      "Change the coordination server under Connection settings on this exchange's page.",
    ],
  ] as const)("an %s's refusal ends on its own remedy", (side, remedy) => {
    expect(() =>
      managedSignalingEndpoint({
        side,
        exchangeFile: withSavedServer({ host: "a@b" }),
        label: LABEL,
      }),
    ).toThrow(remedy);
  });
});

describe("assertManagedRerunDispatchable", () => {
  test("accepts a webrtc record and rejects any other channel", () => {
    expect(() => assertManagedRerunDispatchable(exchangeFile())).not.toThrow();
    const notWebrtc = {
      ...exchangeFile(),
      connection: { channel: "sftp" },
    } as unknown as ExchangeSpec;
    expect(() => assertManagedRerunDispatchable(notWebrtc)).toThrow(/sftp/);
  });
});

// --- Per-run peer-id derivation from the CURRENT secret (real listenAsInviter) --

class FakePeer extends EventEmitter {
  destroy = vi.fn();
  disconnect = vi.fn();
}

describe("per-run peer id derives fresh from the current secret", () => {
  test("the inviter registers on deriveRendezvousPeerId(currentSecret, inviter)", async () => {
    vi.stubGlobal("window", {
      location: { hostname: "localhost", port: "3000", protocol: "http:" },
    });
    const secret = generateSharedSecret();
    const expected = await deriveRendezvousPeerId(secret, "inviter");

    // The real listenAsInviter with an injected peer factory: capture the id it
    // registers, which must be the derivation over THIS secret (never a stored id).
    let constructedId: string | undefined;
    const flows: ManagedRendezvousFlows = {
      listenAsInviter: (s, endpoint, options) =>
        listenAsInviter(s, endpoint, {
          ...options,
          peerFactory: (id) => {
            constructedId = id;
            const peer = new FakePeer();
            queueMicrotask(() => peer.emit("open"));
            return peer as unknown as Peer;
          },
        }),
      dialAsAcceptor: () => {
        throw new Error("acceptor flow must not run for side inviter");
      },
    };

    await begin("inviter", secret, exchangeFile(), { flows });
    expect(constructedId).toBe(expected);

    // A different secret derives a different id: the id is not read from storage.
    const otherSecret = generateSharedSecret();
    const otherExpected = await deriveRendezvousPeerId(otherSecret, "inviter");
    expect(otherExpected).not.toBe(expected);
  });

  test("the inviter's registered peer closes a connection from any id but the acceptor id of the current secret", async () => {
    vi.stubGlobal("window", {
      location: { hostname: "localhost", port: "3000", protocol: "http:" },
    });
    const secret = generateSharedSecret();
    const previousAcceptorId = await deriveRendezvousPeerId(
      generateSharedSecret(),
      "acceptor",
    );
    const fake = new FakePeer();
    const flows: ManagedRendezvousFlows = {
      listenAsInviter: (s, endpoint, options) =>
        listenAsInviter(s, endpoint, {
          ...options,
          peerFactory: () => {
            queueMicrotask(() => fake.emit("open"));
            return fake as unknown as Peer;
          },
        }),
      dialAsAcceptor: () => {
        throw new Error("acceptor flow must not run for side inviter");
      },
    };

    const acquisition = await begin("inviter", secret, exchangeFile(), {
      flows,
    });
    if (acquisition.side !== "inviter") throw new Error("not the inviter");
    const { waitForIncomingConnection } =
      await import("@psi/transport/waitForConnection");
    const waiting = waitForIncomingConnection(acquisition.peer, {
      timeoutMs: 1000,
    });
    const offered = (peer: string) => ({
      peer,
      serialization: "binary",
      close: vi.fn(),
    });
    const fromAnotherSecret = offered(previousAcceptorId);
    const fromCurrentSecret = offered(
      await deriveRendezvousPeerId(secret, "acceptor"),
    );
    fake.emit("connection", fromAnotherSecret);
    fake.emit("connection", fromCurrentSecret);

    expect(await waiting).toBe(fromCurrentSecret);
    expect(fromAnotherSecret.close).toHaveBeenCalledTimes(1);
    expect(fromCurrentSecret.close).not.toHaveBeenCalled();
  });
});

describe("beginManagedRendezvous: relay", () => {
  const ownRelay = {
    turn: ["turns:relay.example.org:443?transport=tcp"],
    stun: [],
  };

  /** A relay the old relay page left in storage naming `turn`, which no
   * run reads. */
  function stubBrowserRelay(turn: Array<string>): void {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) =>
        key === "alcove-own-relay"
          ? JSON.stringify({ version: 1, turn, stun: [] })
          : null,
    });
  }

  test.each(["inviter", "acceptor"] as const)(
    "the %s's flow gathers against the exchange's own relay, not one left in storage",
    async (side) => {
      stubAppLocation();
      stubBrowserRelay(["turns:browser-relay.example.org:443"]);
      const relays: Array<unknown> = [];
      const flows: ManagedRendezvousFlows = {
        listenAsInviter: (_secret, _endpoint, options) => {
          relays.push(options?.relay);
          return Promise.resolve(fakePeer("inviter"));
        },
        dialAsAcceptor: (_secret, _endpoint, options) => {
          relays.push(options?.relay);
          return Promise.resolve([fakePeer("acceptor"), fakeConn()]);
        },
      };

      await begin(side, generateSharedSecret(), exchangeFile(), { flows });
      await begin(
        side,
        generateSharedSecret(),
        exchangeFile(),
        { flows },
        { ownRelay },
      );

      expect(relays).toEqual([undefined, ownRelay]);
    },
  );

  test("an acceptor's record lists its own relay, then the one its invitation named", async () => {
    stubAppLocation();
    const named = {
      turn: ["turns:partner-relay.example.org:443?transport=tcp"],
      stun: ["stun:partner-relay.example.org:3478"],
    };
    const { flows, acceptorCalls } = recordingFlows();

    await begin(
      "acceptor",
      generateSharedSecret(),
      exchangeFile({ ...webrtcLocator, relay: named }),
      { flows },
      { ownRelay },
    );

    expect(acceptorCalls[0].options?.relay).toEqual({
      turn: [...ownRelay.turn, ...named.turn],
      stun: named.stun,
    });
  });

  test("an acceptor's record lists the build's default relay last once this run enrolled there", async () => {
    stubAppLocation();
    const defaultTurnUrl = "turns:turn.example.org:443?transport=tcp";
    const named = {
      turn: [
        "turns:partner-relay.example.org:443?transport=tcp",
        defaultTurnUrl,
      ],
    };
    const { flows, acceptorCalls } = recordingFlows();
    const onRunNotice = vi.fn();

    await begin(
      "acceptor",
      generateSharedSecret(),
      exchangeFile({ ...webrtcLocator, relay: named }),
      {
        flows,
        onRunNotice,
        defaultRelay: {
          setting: () => ({
            turnUrl: defaultTurnUrl,
            registrarUrl: "https://registrar.example.org",
          }),
          enroll: () => Promise.resolve({ kind: "enrolled", lapsesAt: null }),
        },
      },
      { ownRelay },
    );

    expect(acceptorCalls[0].options?.relay).toEqual({
      turn: [...ownRelay.turn, named.turn[0], defaultTurnUrl],
      stun: [],
    });
    expect(onRunNotice).not.toHaveBeenCalled();
  });

  test("an acceptor's record lists only the relays its own allowed relays keep, and says which", async () => {
    stubAppLocation();
    const named = {
      turn: ["turns:partner-relay.example.org:443?transport=tcp"],
    };
    const { flows, acceptorCalls } = recordingFlows();
    const onRunNotice = vi.fn();

    await begin(
      "acceptor",
      generateSharedSecret(),
      composeManagedExchangeFile({
        connection: { ...webrtcLocator, relay: named },
        linkageTerms: getDefaultLinkageTerms("County Health Dept"),
        allowedRelays: ["partner-relay.example.org"],
      }),
      { flows, onRunNotice },
      { ownRelay },
    );

    expect(acceptorCalls[0].options?.relay).toEqual({
      turn: named.turn,
      stun: [],
    });
    expect(acceptorCalls[0].options?.relaysLeftOut).toEqual(ownRelay.turn);
    expect(onRunNotice).toHaveBeenCalledWith(
      expect.stringContaining(`leave out ${ownRelay.turn[0]}`),
    );
  });

  test("this browser's stored allowed relays do not narrow a record's run", async () => {
    stubAppLocation();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => {
        if (key === "alcove-relay-restriction")
          return JSON.stringify({
            version: 1,
            allowedRelays: ["elsewhere.example.org"],
          });
        return null;
      },
    });
    const { flows, acceptorCalls } = recordingFlows();

    await begin(
      "acceptor",
      generateSharedSecret(),
      exchangeFile(),
      { flows },
      { ownRelay },
    );

    expect(acceptorCalls[0].options?.relay).toEqual(ownRelay);
    expect(acceptorCalls[0].options?.relaysLeftOut).toEqual([]);
  });

  test("a record's run lists the STUN urls its own relay names and the invitation's, in place of the default", async () => {
    stubAppLocation();
    const ownStun = "stun:own-stun.example.org:3478";
    const named = { stun: ["stun:partner-relay.example.org:3478"] };
    const { flows, acceptorCalls } = recordingFlows();
    const file = exchangeFile({ ...webrtcLocator, relay: named });
    const stunListed = async (call: number) => {
      const [stun] = await buildIceServers(
        acceptorCalls[call].options?.relay,
        generateSharedSecret(),
        new Date(),
      );
      return stun.urls;
    };

    await begin(
      "acceptor",
      generateSharedSecret(),
      file,
      { flows },
      { ownRelay: { ...ownRelay, stun: [ownStun] } },
    );
    await begin(
      "acceptor",
      generateSharedSecret(),
      file,
      { flows },
      { ownRelay },
    );
    await begin(
      "acceptor",
      generateSharedSecret(),
      exchangeFile(),
      { flows },
      { ownRelay },
    );

    expect(await stunListed(0)).toEqual([ownStun, ...named.stun]);
    expect(await stunListed(1)).toEqual(named.stun);
    expect(await stunListed(2)).toEqual(["stun:stun.l.google.com:19302"]);
  });

  test("a record's plan states which side's settings named each WebSocket relay it lists", async () => {
    const own = "wss://own-relay.example.org/relay";
    const named = "wss://partner-relay.example.org/relay";
    const listed = async (
      side: ManagedExchangeSide,
      file: ExchangeSpec,
      local: Pick<ManagedRendezvousRecord, "ownRelay"> = {},
    ) => {
      const { websocketRelays } = await managedRunRelayPlan({
        id: "rendezvous-record",
        side,
        sharedSecret: generateSharedSecret(),
        exchangeFile: file,
        label: LABEL,
        ...local,
      });
      return websocketRelays.map(({ url, source }) => [url, source]);
    };

    expect(
      await listed("inviter", exchangeFile(), {
        ownRelay: { turn: [], stun: [], websocket: own },
      }),
    ).toEqual([[own, "own"]]);
    expect(
      await listed(
        "acceptor",
        exchangeFile({ ...webrtcLocator, relay: { websocket: named } }),
      ),
    ).toEqual([[named, "invitation"]]);
  });

  test("with no own relay the flows get none", async () => {
    stubAppLocation();
    const { flows, acceptorCalls } = recordingFlows();

    await begin("acceptor", generateSharedSecret(), exchangeFile(), { flows });

    expect(acceptorCalls[0].options?.relay).toBeUndefined();
  });

  test.each(["inviter", "acceptor"] as const)(
    "the %s's run says once, before its flow starts, that the default relay could not be set up when its registrar never answers",
    async (side) => {
      stubAppLocation();
      const events: Array<unknown> = [];
      const flows: ManagedRendezvousFlows = {
        listenAsInviter: (_secret, _endpoint, options) => {
          events.push({ relay: options?.relay });
          return Promise.resolve(fakePeer("inviter"));
        },
        dialAsAcceptor: (_secret, _endpoint, options) => {
          events.push({ relay: options?.relay });
          return Promise.resolve([fakePeer("acceptor"), fakeConn()]);
        },
      };

      await begin(side, generateSharedSecret(), exchangeFile(), {
        flows,
        onRunNotice: (message) => events.push(message),
        defaultRelay: {
          setting: () => ({
            turnUrl: "turns:turn.example.org:443?transport=tcp",
            registrarUrl: "https://registrar.example.org",
          }),
          enroll: (params, options) =>
            enrollRelayKeyWithinWait(params, {
              ...options,
              fetch: (_input, init) =>
                new Promise<never>((_resolve, reject) => {
                  init?.signal?.addEventListener("abort", () =>
                    reject(init.signal?.reason as Error),
                  );
                }),
            }),
          dialWaitMs: 50,
        },
      });

      expect(events).toEqual([
        defaultRelayNotEnrolledNotice({ cause: "unreachable" }),
        { relay: undefined },
      ]);
    },
  );
});

describe("managedRendezvousPreviousSecret", () => {
  const NOW = Date.parse("2026-07-14T12:00:00.000Z");
  const current = generateSharedSecret();
  const previous = generateSharedSecret();

  test("an acceptor offers the previous secret it holds while it is in force", () => {
    expect(
      managedRendezvousPreviousSecret(
        {
          exchangeFile: exchangeFile(),
          side: "acceptor",
          sharedSecret: current,
          previousSharedSecret: previous,
          previousExpires: "2026-08-01T00:00:00.000Z",
        },
        NOW,
      ),
    ).toBe(previous);
  });

  test.each(["inviter", "acceptor"] as const)(
    "over SFTP, the %s offers the previous secret it holds",
    (side) => {
      expect(
        managedRendezvousPreviousSecret(
          {
            exchangeFile: composeManagedExchangeFile({
              connection: {
                channel: "sftp",
                server: {
                  host: "sftp.example.org",
                  username: "alice",
                  path: "/exchange",
                },
              },
              linkageTerms: getDefaultLinkageTerms("County Health Dept"),
            }),
            side,
            sharedSecret: current,
            previousSharedSecret: previous,
          },
          NOW,
        ),
      ).toBe(previous);
    },
  );

  test("offers none for an inviter over WebRTC, a record holding none, an expired previous secret, or one equal to the current", () => {
    expect(
      managedRendezvousPreviousSecret(
        {
          exchangeFile: exchangeFile(),
          side: "inviter",
          sharedSecret: current,
          previousSharedSecret: previous,
        },
        NOW,
      ),
    ).toBeUndefined();
    expect(
      managedRendezvousPreviousSecret(
        {
          exchangeFile: exchangeFile(),
          side: "acceptor",
          sharedSecret: current,
        },
        NOW,
      ),
    ).toBeUndefined();
    expect(
      managedRendezvousPreviousSecret(
        {
          exchangeFile: exchangeFile(),
          side: "acceptor",
          sharedSecret: current,
          previousSharedSecret: previous,
          previousExpires: "2026-07-01T00:00:00.000Z",
        },
        NOW,
      ),
    ).toBeUndefined();
    expect(
      managedRendezvousPreviousSecret(
        {
          exchangeFile: exchangeFile(),
          side: "acceptor",
          sharedSecret: current,
          previousSharedSecret: current,
        },
        NOW,
      ),
    ).toBeUndefined();
  });
});

describe("beginManagedRendezvous: an acceptor holding a previous secret", () => {
  /** A peer whose `destroy` a test can watch. */
  function destroyablePeer(tag: string): Peer {
    return { tag, destroy: vi.fn() } as unknown as Peer;
  }

  /** Acceptor flows whose dial under each secret ends as `outcomes` says,
   * once its signal is checked: `"open"` resolves at once, `"hold"` waits for
   * the leg's signal to abort, a `PartnerNoShowError` or another error after a
   * tick. */
  function legFlows(outcomes: Record<string, "open" | "hold" | Error>): {
    flows: ManagedRendezvousFlows;
    calls: Array<{ secret: string; relaySecret: string | undefined }>;
    peers: Record<string, Peer>;
    aborted: Array<string>;
  } {
    const calls: Array<{ secret: string; relaySecret: string | undefined }> =
      [];
    const peers: Record<string, Peer> = {};
    const aborted: Array<string> = [];
    const flows: ManagedRendezvousFlows = {
      listenAsInviter: () => Promise.reject(new Error("not the inviter")),
      dialAsAcceptor: (secret, _endpoint, options) => {
        calls.push({ secret, relaySecret: options?.relaySecret });
        const peer = destroyablePeer(secret);
        peers[secret] = peer;
        const outcome = outcomes[secret];
        const signal = options?.signal;
        signal?.addEventListener("abort", () => aborted.push(secret));
        if (outcome === "open") return Promise.resolve([peer, fakeConn()]);
        if (outcome === "hold")
          return new Promise((resolve) => {
            signal?.addEventListener("abort", () =>
              resolve([peer, fakeConn()]),
            );
          });
        return new Promise((_resolve, reject) =>
          setTimeout(() => reject(outcome), 0),
        );
      },
    };
    return { flows, calls, peers, aborted };
  }

  test("dials under both secrets at once, minting the relay credential from the current one", async () => {
    stubAppLocation();
    const current = generateSharedSecret();
    const previous = generateSharedSecret();
    const { flows, calls } = legFlows({
      [current]: "hold",
      [previous]: "open",
    });

    const acquisition = await begin("acceptor", current, exchangeFile(), {
      flows,
      previousSharedSecret: previous,
    });

    expect(calls).toEqual([
      { secret: current, relaySecret: current },
      { secret: previous, relaySecret: current },
    ]);
    expect(acquisition.side === "acceptor" && acquisition.peer).toMatchObject({
      tag: previous,
    });
  });

  test("the first channel to open is the run's, and the other dial is stopped and its peer destroyed", async () => {
    stubAppLocation();
    const current = generateSharedSecret();
    const previous = generateSharedSecret();
    const { flows, peers, aborted } = legFlows({
      [current]: "open",
      [previous]: "hold",
    });

    const acquisition = await begin("acceptor", current, exchangeFile(), {
      flows,
      previousSharedSecret: previous,
    });

    expect(acquisition.side === "acceptor" && acquisition.peer).toBe(
      peers[current],
    );
    expect(aborted).toEqual([previous]);
    expect(peers[previous].destroy).toHaveBeenCalledOnce();
    expect(peers[current].destroy).not.toHaveBeenCalled();
  });

  test("a partner that does not arrive under one secret leaves the outcome to the other", async () => {
    stubAppLocation();
    const current = generateSharedSecret();
    const previous = generateSharedSecret();
    const opened = legFlows({
      [current]: new PartnerNoShowError("nobody arrived"),
      [previous]: "open",
    });
    const acquisition = await begin("acceptor", current, exchangeFile(), {
      flows: opened.flows,
      previousSharedSecret: previous,
    });
    expect(acquisition.side === "acceptor" && acquisition.peer).toBe(
      opened.peers[previous],
    );

    const noShow = new PartnerNoShowError("nobody arrived");
    const neither = legFlows({ [current]: noShow, [previous]: noShow });
    await expect(
      begin("acceptor", current, exchangeFile(), {
        flows: neither.flows,
        previousSharedSecret: previous,
      }),
    ).rejects.toBe(noShow);
  });

  test("any other failure ends both dials", async () => {
    stubAppLocation();
    const current = generateSharedSecret();
    const previous = generateSharedSecret();
    const failure = new Error("the signaling server refused the dial");
    const { flows, peers, aborted } = legFlows({
      [current]: "hold",
      [previous]: failure,
    });

    await expect(
      begin("acceptor", current, exchangeFile(), {
        flows,
        previousSharedSecret: previous,
      }),
    ).rejects.toBe(failure);
    expect(aborted).toEqual([current]);
    expect(peers[current].destroy).toHaveBeenCalledOnce();
  });

  test("a run's cancel reaches both dials", async () => {
    stubAppLocation();
    const current = generateSharedSecret();
    const previous = generateSharedSecret();
    const { flows, aborted } = legFlows({
      [current]: "hold",
      [previous]: "hold",
    });
    const run = new AbortController();

    const begun = begin("acceptor", current, exchangeFile(), {
      flows,
      previousSharedSecret: previous,
      signal: run.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    run.abort();
    await begun;

    expect(aborted.sort()).toEqual([current, previous].sort());
  });

  test("an inviter registers under its current secret alone", async () => {
    const current = generateSharedSecret();
    const { flows, inviterCalls, acceptorCalls } = recordingFlows();
    await begin("inviter", current, exchangeFile(), {
      flows,
      previousSharedSecret: generateSharedSecret(),
    });
    expect(inviterCalls.map((call) => call.secret)).toEqual([current]);
    expect(acceptorCalls).toHaveLength(0);
  });
});

describe("beginManagedRendezvous: an id the server still holds from a dropped run", () => {
  const SERVER_HOLD_MS = 90_000;
  const CURRENT = generateSharedSecret();
  const PREVIOUS = generateSharedSecret();
  const REFUSAL_LATENCY_MS = 100;

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The scripted coordination server: it refuses an id in `heldMs` until that
   * long after the start, and answers a dial of an inviter id in `present`
   * by opening the channel, of any other as `peer-unavailable`. A refusal
   * takes `refusalLatencyMs` to arrive; `silentRetries` answers only the
   * first registration under each id. */
  function scriptedServer(
    heldMs: Record<string, number>,
    present: Set<string>,
    answers: { refusalLatencyMs?: number; silentRetries?: boolean },
  ): {
    flows: ManagedRendezvousFlows;
    peers: Array<{
      id: string;
      at: number;
      destroy: ReturnType<typeof vi.fn>;
    }>;
  } {
    const startedAt = Date.now();
    const peers: Array<{
      id: string;
      at: number;
      destroy: ReturnType<typeof vi.fn>;
    }> = [];
    const peerFactory = (id: string): Peer => {
      const peer = Object.assign(new EventEmitter(), {
        id,
        at: Date.now(),
        destroy: vi.fn(),
        disconnect: vi.fn(),
        connect: (inviterId: string) => {
          const conn = Object.assign(new EventEmitter(), { close: vi.fn() });
          queueMicrotask(() => {
            if (present.has(inviterId)) conn.emit("open");
            else peer.emit("error", { type: "peer-unavailable" });
          });
          return conn;
        },
      });
      const retry = peers.some((other) => other.id === id);
      peers.push(peer);
      const refused = Date.now() - startedAt < (heldMs[id] ?? 0);
      const refuse = () => peer.emit("error", { type: "unavailable-id" });
      if (retry && answers.silentRetries === true)
        return peer as unknown as Peer;
      if (!refused) queueMicrotask(() => peer.emit("open", id));
      else if (answers.refusalLatencyMs === undefined) queueMicrotask(refuse);
      else setTimeout(refuse, answers.refusalLatencyMs);
      return peer as unknown as Peer;
    };
    const flows: ManagedRendezvousFlows = {
      listenAsInviter: (secret, endpoint, options) =>
        listenAsInviter(secret, endpoint, { ...options, peerFactory }),
      dialAsAcceptor: (secret, endpoint, options) =>
        dialAsAcceptor(secret, endpoint, { ...options, peerFactory }),
    };
    return { flows, peers };
  }

  /** Begin a run, as the acceptor unless `side` says otherwise, on a clock the
   * test advances. */
  async function beginHeld(options: {
    side?: ManagedExchangeSide;
    held: ReadonlyArray<string>;
    heldMs: number;
    present?: Set<string>;
    peerWaitTimeoutMs?: number;
    previousSharedSecret?: string;
    refusalLatencyMs?: number;
    silentRetries?: boolean;
    signal?: AbortSignal;
    onPathFailed?: () => void;
  }) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    stubAppLocation();
    const side = options.side ?? "acceptor";
    const heldIds = await Promise.all(
      options.held.map((secret) => deriveRendezvousPeerId(secret, side)),
    );
    const onIdHeld = vi.fn();
    const onIdFreed = vi.fn();
    const { flows, peers } = scriptedServer(
      Object.fromEntries(heldIds.map((id) => [id, options.heldMs])),
      options.present ?? new Set(),
      options,
    );
    let outcome: { value: unknown } | { error: unknown } | undefined;
    void begin(side, CURRENT, exchangeFile(), {
      flows,
      onIdHeld,
      onIdFreed,
      ...(options.signal !== undefined && { signal: options.signal }),
      ...(options.previousSharedSecret !== undefined && {
        previousSharedSecret: options.previousSharedSecret,
      }),
      ...(options.peerWaitTimeoutMs !== undefined && {
        peerWaitTimeoutMs: options.peerWaitTimeoutMs,
      }),
      onPathFailed: options.onPathFailed,
    }).then(
      (value) => (outcome = { value }),
      (error: unknown) => (outcome = { error }),
    );
    const legs = options.previousSharedSecret === undefined ? 1 : 2;
    await vi.waitFor(() =>
      expect(new Set(peers.map((peer) => peer.id)).size).toBe(legs),
    );
    await vi.advanceTimersByTimeAsync(0);
    return { peers, outcome: () => outcome, onIdHeld, onIdFreed };
  }

  const heldCases = [
    { held: "the previous secret's id", secrets: [PREVIOUS] },
    { held: "each secret's id", secrets: [CURRENT, PREVIOUS] },
  ];

  test.each(
    heldCases.flatMap((held) => [
      { ...held, partner: "current", partnerSecret: CURRENT },
      { ...held, partner: "previous", partnerSecret: PREVIOUS },
    ]),
  )(
    "with $held held, the wait goes on and meets a partner on the $partner secret",
    async ({ secrets, partnerSecret }) => {
      const present = new Set<string>();
      const { peers, outcome, onIdHeld } = await beginHeld({
        held: secrets,
        heldMs: SERVER_HOLD_MS,
        present,
        previousSharedSecret: PREVIOUS,
      });
      await vi.advanceTimersByTimeAsync(HELD_ID_RETRY_WINDOW_MS + 1_000);
      expect(outcome()).toBeUndefined();
      expect(onIdHeld).toHaveBeenCalledTimes(1);

      present.add(await deriveRendezvousPeerId(partnerSecret, "inviter"));
      await vi.advanceTimersByTimeAsync(2_000);
      const acceptorId = await deriveRendezvousPeerId(
        partnerSecret,
        "acceptor",
      );
      expect(outcome()).toMatchObject({
        value: { side: "acceptor", peer: { id: acceptorId } },
      });
      const kept = peers.filter((peer) => peer.destroy.mock.calls.length === 0);
      expect(kept.map((peer) => peer.id)).toEqual([acceptorId]);
    },
  );

  test("a partner on the current secret is met while the previous secret's id is still held", async () => {
    const present = new Set<string>();
    const { peers, outcome } = await beginHeld({
      held: [PREVIOUS],
      heldMs: SERVER_HOLD_MS,
      present,
      previousSharedSecret: PREVIOUS,
    });
    present.add(await deriveRendezvousPeerId(CURRENT, "inviter"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(outcome()).toMatchObject({ value: { side: "acceptor" } });

    const registered = peers.length;
    await vi.advanceTimersByTimeAsync(SERVER_HOLD_MS);
    expect(peers).toHaveLength(registered);
  });

  test.each([
    ...heldCases.map((held) => ({
      ...held,
      ends: "the retry window",
      peerWaitTimeoutMs: undefined,
      endsAtMs: HELD_ID_RETRY_WINDOW_MS,
    })),
    {
      held: "each secret's id",
      secrets: [CURRENT, PREVIOUS],
      ends: "a shorter wait",
      peerWaitTimeoutMs: 60_000,
      endsAtMs: 60_000,
    },
  ])(
    "$held still refused at the end of $ends ends the wait as a refused registration",
    async ({ secrets, peerWaitTimeoutMs, endsAtMs }) => {
      const onPathFailed = vi.fn();
      const { peers, outcome } = await beginHeld({
        held: secrets,
        heldMs: Infinity,
        previousSharedSecret: PREVIOUS,
        peerWaitTimeoutMs,
        refusalLatencyMs: REFUSAL_LATENCY_MS,
        onPathFailed,
      });
      await vi.advanceTimersByTimeAsync(endsAtMs - 1_000);
      expect(outcome()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_000 + 2 * REFUSAL_LATENCY_MS);

      const ended = outcome();
      expect(
        failureCauseOf(ended !== undefined && "error" in ended && ended.error),
      ).toEqual({ kind: "role-taken", at: "coordination-server" });
      expect(peers.every((peer) => peer.destroy.mock.calls.length === 1)).toBe(
        true,
      );
      expect(onPathFailed).not.toHaveBeenCalled();
    },
  );

  test("no registration starts once the wait has passed", async () => {
    const peerWaitTimeoutMs = 60_000;
    const { peers, outcome } = await beginHeld({
      held: [CURRENT, PREVIOUS],
      heldMs: Infinity,
      previousSharedSecret: PREVIOUS,
      peerWaitTimeoutMs,
      refusalLatencyMs: REFUSAL_LATENCY_MS,
    });
    await vi.advanceTimersByTimeAsync(peerWaitTimeoutMs + 1_000);
    expect(outcome()).toBeDefined();
    const waitEndsAt = peers[0].at + REFUSAL_LATENCY_MS + peerWaitTimeoutMs;
    expect(Math.max(...peers.map((peer) => peer.at))).toBeLessThan(waitEndsAt);
  });

  test("a retry the end of the wait cuts short, unanswered, ends the wait as a refused registration", async () => {
    const peerWaitTimeoutMs = 10_000;
    const onPathFailed = vi.fn();
    const { peers, outcome } = await beginHeld({
      held: [CURRENT, PREVIOUS],
      heldMs: Infinity,
      previousSharedSecret: PREVIOUS,
      peerWaitTimeoutMs,
      silentRetries: true,
      onPathFailed,
    });
    await vi.advanceTimersByTimeAsync(peerWaitTimeoutMs);
    const ended = outcome();
    expect(
      failureCauseOf(ended !== undefined && "error" in ended && ended.error),
    ).toEqual({ kind: "role-taken", at: "coordination-server" });
    expect(peers.length).toBeGreaterThan(2);
    expect(onPathFailed).not.toHaveBeenCalled();
  });

  test("a retry unanswered for its whole registration bound ends the wait as an unconfirmed registration", async () => {
    const onPathFailed = vi.fn();
    const { outcome } = await beginHeld({
      held: [CURRENT, PREVIOUS],
      heldMs: Infinity,
      previousSharedSecret: PREVIOUS,
      silentRetries: true,
      onPathFailed,
    });
    await vi.advanceTimersByTimeAsync(BROKER_REGISTRATION_TIMEOUT_MS + 1_000);
    const ended = outcome();
    expect(
      failureCauseOf(ended !== undefined && "error" in ended && ended.error),
    ).toMatchObject({
      kind: "coordination-server-connection-failed",
      failure: "no-confirmation",
      timedOutMs: BROKER_REGISTRATION_TIMEOUT_MS,
    });
    expect(onPathFailed).toHaveBeenCalledWith("signaling-unreachable");
  });

  test("the wait for a partner ends when it would have, however long the ids were held", async () => {
    const peerWaitTimeoutMs = 5 * 60_000;
    const { outcome } = await beginHeld({
      held: [CURRENT, PREVIOUS],
      heldMs: SERVER_HOLD_MS,
      previousSharedSecret: PREVIOUS,
      peerWaitTimeoutMs,
    });
    await vi.advanceTimersByTimeAsync(peerWaitTimeoutMs - 5_000);
    expect(outcome()).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(outcome()).toMatchObject({ error: { name: "PartnerNoShowError" } });
  });

  describe.each(["inviter", "acceptor"] as const)(
    "the %s on one secret",
    (side) => {
      test("an id that frees during the retry lets the run go on, stated once", async () => {
        const { peers, outcome, onIdHeld, onIdFreed } = await beginHeld({
          side,
          held: [CURRENT],
          heldMs: SERVER_HOLD_MS,
          present: new Set([await deriveRendezvousPeerId(CURRENT, "inviter")]),
        });
        expect(onIdHeld).toHaveBeenCalledTimes(1);
        expect(onIdFreed).not.toHaveBeenCalled();
        expect(outcome()).toBeUndefined();
        await vi.advanceTimersByTimeAsync(HELD_ID_RETRY_WINDOW_MS);
        expect(onIdFreed).toHaveBeenCalledTimes(1);

        expect(outcome()).toMatchObject({
          value: {
            side,
            peer: { id: await deriveRendezvousPeerId(CURRENT, side) },
          },
        });
        expect(
          peers.filter((peer) => peer.destroy.mock.calls.length === 0),
        ).toHaveLength(1);
        expect(onIdHeld).toHaveBeenCalledTimes(1);
      });

      test("an id still refused after 2 minutes ends the run as a refused registration", async () => {
        const onPathFailed = vi.fn();
        const { peers, outcome, onIdHeld, onIdFreed } = await beginHeld({
          side,
          held: [CURRENT],
          heldMs: Infinity,
          refusalLatencyMs: REFUSAL_LATENCY_MS,
          onPathFailed,
        });
        await vi.advanceTimersByTimeAsync(119_000);
        expect(outcome()).toBeUndefined();
        await vi.advanceTimersByTimeAsync(1_000 + 2 * REFUSAL_LATENCY_MS);

        const ended = outcome();
        expect(
          failureCauseOf(
            ended !== undefined && "error" in ended && ended.error,
          ),
        ).toEqual({ kind: "role-taken", at: "coordination-server" });
        expect(
          peers.every((peer) => peer.destroy.mock.calls.length === 1),
        ).toBe(true);
        expect(onPathFailed).not.toHaveBeenCalled();
        expect(onIdHeld).toHaveBeenCalledTimes(1);
        expect(onIdFreed).not.toHaveBeenCalled();
      });

      test("a cancel ends the retry at once", async () => {
        const cancel = new AbortController();
        const { peers, outcome } = await beginHeld({
          side,
          held: [CURRENT],
          heldMs: SERVER_HOLD_MS,
          signal: cancel.signal,
        });
        await vi.advanceTimersByTimeAsync(20_000);
        const registered = peers.length;
        cancel.abort();
        await vi.advanceTimersByTimeAsync(0);
        expect(outcome()).toMatchObject({
          error: {
            message: "connecting to the coordination server was aborted",
          },
        });
        await vi.advanceTimersByTimeAsync(SERVER_HOLD_MS);
        expect(peers).toHaveLength(registered);
      });

      test("an id the server takes at once states nothing", async () => {
        const { onIdHeld, onIdFreed } = await beginHeld({
          side,
          held: [],
          heldMs: 0,
        });
        expect(onIdHeld).not.toHaveBeenCalled();
        expect(onIdFreed).not.toHaveBeenCalled();
      });
    },
  );
});

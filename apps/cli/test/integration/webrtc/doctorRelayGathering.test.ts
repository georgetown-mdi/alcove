import { createSocket } from "node:dgram";
import type { Socket } from "node:dgram";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import { createServer } from "node:net";
import type { Server } from "node:net";

import tls from "node:tls";

import { afterEach, beforeAll, expect, test, vi } from "vitest";

import {
  loopbackTlsCert,
  requireLoopbackTlsCert,
} from "@alcove/testkit/loopbackTlsCert";

import { NO_RELAY_CANDIDATE_GATHERED } from "../../../src/connection/webrtc/iceDiagnostics";
import {
  gatherRelayCandidate,
  WERIFT_BUILT_IN_STUN_URI,
} from "../../../src/connection/webrtc/weriftPeer";
import { relayCheckPlan, runRelayCheck } from "../../../src/doctor/relay";

/**
 * `alcove relay check` against real werift peers: loopback sockets on
 * ephemeral ports stand in for a TURN server, so what the check reports, how
 * long it takes, which transports werift tries, and which of the listed relays
 * it contacts are measured rather than read from its source. Nothing here
 * reaches the network.
 */

/** RFC 5389 section 6: the fixed header every STUN message opens with. */
const STUN_HEADER_BYTES = 20;
const STUN_MAGIC_COOKIE = 0x2112a442;
const ALLOCATE_REQUEST = 0x0003;
const ALLOCATE_ERROR_RESPONSE = 0x0113;
const ERROR_CODE_ATTRIBUTE = 0x0009;
const UNAUTHORIZED = 401;
const ERROR_REASON = Buffer.from("Unauthorized");

const CREDENTIAL = {
  username: "alcove",
  credential: "placeholder-not-a-secret",
};

const FILES = { configFile: "alcove.yaml", keyFile: ".alcove.key" };

/** How `turn_1`'s meaning opens for each outcome the check reports. */
const CREDENTIAL_REFUSED_MEANING = /^the relay answered and refused /;
const NOT_REACHED_MEANING = /^nothing on this host reached this relay: /;
const CERTIFICATE_OR_NOT_REACHED_MEANING =
  /^nothing on this host reached this relay, or the relay presented a TLS certificate /;
const CAUSE_NOT_REPORTED_MEANING = /the reason is not reported/;

/**
 * werift gives up on a TURN server that never answers its allocation after
 * 6.4 s (6366 to 6372 ms over three runs), and the check's own bound is
 * longer, so a check ending inside this ended on the server's refusal.
 */
const ENDED_ON_REFUSAL_WITHIN_MS = 5_000;

/**
 * How many TCP ports the TURN stand-in tries before its UDP bind is taken as
 * failed. With half the ephemeral range held by UDP sockets, every try
 * collides about once in 65,000 stand-ins.
 */
const TURN_STAND_IN_PORT_ATTEMPTS = 16;

/**
 * An allocate error response (401) to `request`, echoing its transaction id.
 * It names no realm or nonce, so werift does not retry with credentials.
 */
function allocateErrorResponse(request: Buffer): Buffer {
  const valueBytes = 4 + ERROR_REASON.length;
  const paddedValueBytes = Math.ceil(valueBytes / 4) * 4;
  const response = Buffer.alloc(STUN_HEADER_BYTES + 4 + paddedValueBytes);
  response.writeUInt16BE(ALLOCATE_ERROR_RESPONSE, 0);
  response.writeUInt16BE(4 + paddedValueBytes, 2);
  request.copy(response, 4, 4, STUN_HEADER_BYTES);
  response.writeUInt16BE(ERROR_CODE_ATTRIBUTE, STUN_HEADER_BYTES);
  response.writeUInt16BE(valueBytes, STUN_HEADER_BYTES + 2);
  response.writeUInt8(Math.floor(UNAUTHORIZED / 100), STUN_HEADER_BYTES + 6);
  response.writeUInt8(UNAUTHORIZED % 100, STUN_HEADER_BYTES + 7);
  ERROR_REASON.copy(response, STUN_HEADER_BYTES + 8);
  return response;
}

/** A loopback UDP socket standing in for a TURN server, counting what it is sent. */
interface LoopbackTurnSocket {
  port: number;
  allocateRequests: () => number;
}

const openSockets: Array<Socket> = [];
const openServers: Array<Server> = [];

// gatherRelayCandidate loads werift on its first call, CPU work that took 1.6
// to 1.9 s against a 3 to 33 ms gather on a CPU shared six ways. Loading it
// here keeps it out of the elapsed times below, within the 15 s the first
// test had for it.
beforeAll(async () => {
  await import("werift");
}, 15_000);

afterEach(async () => {
  await Promise.all([
    ...openSockets
      .splice(0)
      .map((socket) => new Promise<void>((done) => socket.close(() => done()))),
    ...openServers
      .splice(0)
      .map((server) => new Promise<void>((done) => server.close(() => done()))),
  ]);
});

/**
 * Bind a UDP socket on loopback `port`, an ephemeral one when it is 0. With
 * `refuse`, it answers every allocate request with a 401; without it, it
 * answers nothing.
 */
async function startTurnSocket(
  refuse: boolean,
  port = 0,
): Promise<LoopbackTurnSocket> {
  const socket = createSocket("udp4");
  openSockets.push(socket);
  let allocateRequests = 0;
  socket.on("message", (message, from) => {
    if (
      message.length < STUN_HEADER_BYTES ||
      message.readUInt16BE(0) !== ALLOCATE_REQUEST ||
      message.readUInt32BE(4) !== STUN_MAGIC_COOKIE
    )
      return;
    allocateRequests += 1;
    if (refuse)
      socket.send(
        allocateErrorResponse(message),
        from.port,
        from.address,
        () => {
          // A peer closed before its answer landed has no request left to end.
        },
      );
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("error", reject);
    socket.bind(port, "127.0.0.1", () => {
      socket.off("error", reject);
      resolve();
    });
  });
  return {
    port: socket.address().port,
    allocateRequests: () => allocateRequests,
  };
}

/** A loopback TCP listener standing in for a TURN server's TCP side. */
interface LoopbackTurnListener {
  port: number;
  connected: Promise<void>;
  connections: () => number;
}

/**
 * Listen for TCP on an ephemeral loopback port, closing each connection at
 * once, and resolve `connected` on the first one.
 */
async function listenTcp(): Promise<LoopbackTurnListener> {
  let connections = 0;
  let onConnection = (): void => undefined;
  const connected = new Promise<void>((resolve) => {
    onConnection = resolve;
  });
  const server = createServer((connection) => {
    connections += 1;
    connection.on("error", () => undefined);
    connection.destroy();
    onConnection();
  });
  openServers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string")
    throw new Error("the TCP listener has no port");
  return { port: address.port, connected, connections: () => connections };
}

/**
 * A TURN stand-in listening for UDP and TCP on one loopback port. TCP takes
 * the port the OS assigns and UDP binds that number: a TCP client's port,
 * open or in TIME_WAIT, refuses a TCP listen on it but not a UDP bind, so a
 * TCP listen on a port a UDP bind was given can collide. The two protocols
 * share the ephemeral range, so a UDP socket of werift's or another process
 * can hold the number TCP was given; that bind is refused and the pair is
 * taken again on a new TCP port, the refused listener kept open until the
 * test ends so the OS cannot hand its port back.
 */
async function startTurnStandIn(
  refuse: boolean,
): Promise<{ relay: LoopbackTurnSocket; tcp: LoopbackTurnListener }> {
  for (let attempt = 1; ; attempt += 1) {
    const tcp = await listenTcp();
    try {
      return { relay: await startTurnSocket(refuse, tcp.port), tcp };
    } catch (error) {
      const inUse = (error as NodeJS.ErrnoException).code === "EADDRINUSE";
      if (!inUse || attempt === TURN_STAND_IN_PORT_ATTEMPTS) throw error;
    }
  }
}

function ownPlan(...urls: Array<string>) {
  return relayCheckPlan(
    { turn: urls.map((url) => ({ url, ...CREDENTIAL })) },
    undefined,
  );
}

test("a relay that answers each allocate request with a 401 is reported as refusing the credential", async () => {
  const relay = await startTurnSocket(true);
  const url = `turn:127.0.0.1:${relay.port}`;
  const started = Date.now();

  const report = await runRelayCheck(ownPlan(url), gatherRelayCandidate, {
    files: FILES,
    enrollMissing: undefined,
    boundMs: 10_000,
  });

  expect(Date.now() - started).toBeLessThan(ENDED_ON_REFUSAL_WITHIN_MS);
  expect(relay.allocateRequests()).toBeGreaterThanOrEqual(1);
  expect(report.checks).toHaveLength(1);
  expect(report.checks[0]).toMatchObject({
    id: "turn_1",
    status: "fail",
    url,
    outcome: "not_admitted",
  });
  expect(report.checks[0]?.summary).toBe(
    `${url} over UDP, then TCP, the relay a run allocates on: the relay ` +
      `refused the credential; ${NO_RELAY_CANDIDATE_GATHERED}.`,
  );
  expect(report.checks[0]?.meaning).toMatch(CREDENTIAL_REFUSED_MEANING);
}, 15_000);

test("a relay that never answers is reported not reached when the bound expires, not after werift's own gathering", async () => {
  const relay = await startTurnSocket(false);
  const url = `turn:127.0.0.1:${relay.port}`;
  const started = Date.now();

  const report = await runRelayCheck(ownPlan(url), gatherRelayCandidate, {
    files: FILES,
    enrollMissing: undefined,
    boundMs: 2_000,
  });

  const elapsed = Date.now() - started;
  expect(elapsed).toBeGreaterThanOrEqual(1_900);
  expect(elapsed).toBeLessThan(4_000);
  expect(relay.allocateRequests()).toBeGreaterThanOrEqual(1);
  expect(report.checks[0]).toMatchObject({ id: "turn_1", status: "fail", url });
  expect(report.checks[0]?.summary).toContain(NO_RELAY_CANDIDATE_GATHERED);
  expect(report.checks[0]?.meaning).toMatch(CAUSE_NOT_REPORTED_MEANING);
}, 15_000);

test("a TCP port nothing listens on is reported not reached, by its error code", async () => {
  const port = await new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address !== null
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });
  const url = `turn:127.0.0.1:${port}?transport=tcp`;
  const started = Date.now();

  const report = await runRelayCheck(ownPlan(url), gatherRelayCandidate, {
    files: FILES,
    enrollMissing: undefined,
    boundMs: 10_000,
  });

  // 34 ms measured on werift 0.29.4: the refusal, not the bound, ends it.
  expect(Date.now() - started).toBeLessThan(ENDED_ON_REFUSAL_WITHIN_MS);
  expect(report.checks[0]).toMatchObject({
    id: "turn_1",
    status: "fail",
    url,
    outcome: "not_reached",
  });
  expect(report.checks[0]?.meaning).toMatch(NOT_REACHED_MEANING);
  expect(report.checks[0]?.summary).toBe(
    `${url} over TCP, the relay a run allocates on: not reached (error ` +
      `701); ${NO_RELAY_CANDIDATE_GATHERED}.`,
  );
}, 15_000);

test("a UDP port no socket is bound to is reported not reached once werift gives up, not at the bound", async () => {
  const port = await new Promise<number>((resolve, reject) => {
    const socket = createSocket("udp4");
    socket.once("error", reject);
    socket.bind(0, "127.0.0.1", () => {
      const { port: bound } = socket.address();
      socket.close(() => resolve(bound));
    });
  });
  const url = `turn:127.0.0.1:${port}`;
  const started = Date.now();

  const report = await runRelayCheck(ownPlan(url), gatherRelayCandidate, {
    files: FILES,
    enrollMissing: undefined,
    boundMs: 20_000,
  });

  // About 6.4 s on werift 0.29.4, against the 20 s bound given here.
  expect(Date.now() - started).toBeLessThan(10_000);
  expect(report.checks[0]).toMatchObject({
    id: "turn_1",
    status: "fail",
    url,
    outcome: "not_reached",
  });
  expect(report.checks[0]?.summary).not.toContain("within");
}, 25_000);

// werift verifies a turns: relay's certificate, and a certificate that does
// not verify ends the allocation with the code of a relay not reached, 701,
// with no code of its own: the check reports the two as one outcome.
test.skipIf(loopbackTlsCert === null)(
  "a turns: relay whose certificate does not verify on this host is reported with the unreachable relay, by its error code",
  async () => {
    const { key, cert } = requireLoopbackTlsCert();
    let handshakes = 0;
    const front = tls.createServer({ key, cert }, (socket) => {
      handshakes += 1;
      socket.destroy();
    });
    front.on("tlsClientError", () => undefined);
    openServers.push(front);
    await new Promise<void>((resolve) =>
      front.listen(0, "127.0.0.1", () => resolve()),
    );
    const address = front.address();
    if (address === null || typeof address === "string")
      throw new Error("the TLS listener has no port");
    const url = `turns:localhost:${address.port}?transport=tcp`;

    const report = await runRelayCheck(ownPlan(url), gatherRelayCandidate, {
      files: FILES,
      enrollMissing: undefined,
      boundMs: 10_000,
    });

    expect(handshakes).toBe(0);
    expect(report.checks[0]).toMatchObject({
      id: "turn_1",
      status: "fail",
      url,
      transport: "tls",
    });
    expect(report.checks[0]?.meaning).toMatch(
      CERTIFICATE_OR_NOT_REACHED_MEANING,
    );
  },
  15_000,
);

test.each(["", "?transport=udp"])(
  "a turn: url naming %j retries a refused UDP allocation over TCP to the same port",
  async (query) => {
    const { relay, tcp } = await startTurnStandIn(true);
    const bound = new AbortController();
    const ceiling = setTimeout(() => bound.abort(), 10_000);
    void tcp.connected.then(() => bound.abort());

    try {
      const { gathered } = await gatherRelayCandidate(
        { urls: `turn:127.0.0.1:${relay.port}${query}`, ...CREDENTIAL },
        bound.signal,
      );
      expect(gathered).toBe(false);
    } finally {
      clearTimeout(ceiling);
    }

    expect(relay.allocateRequests()).toBeGreaterThanOrEqual(1);
    expect(tcp.connections()).toBeGreaterThanOrEqual(1);
  },
  15_000,
);

test("a turn: url naming transport=tcp asks over TCP alone", async () => {
  const { relay, tcp } = await startTurnStandIn(true);
  const bound = new AbortController();
  const ceiling = setTimeout(() => bound.abort(), 10_000);
  void tcp.connected.then(() => bound.abort());

  try {
    await gatherRelayCandidate(
      { urls: `turn:127.0.0.1:${relay.port}?transport=tcp`, ...CREDENTIAL },
      bound.signal,
    );
  } finally {
    clearTimeout(ceiling);
  }

  expect(tcp.connections()).toBeGreaterThanOrEqual(1);
  expect(relay.allocateRequests()).toBe(0);
}, 15_000);

test("a configuration listing two relays sends requests to the first alone, and reports the second skipped", async () => {
  const [first, { relay: second, tcp: secondTcp }] = await Promise.all([
    startTurnSocket(true),
    startTurnStandIn(true),
  ]);
  const firstUrl = `turn:127.0.0.1:${first.port}?transport=udp`;
  const secondUrl = `turn:127.0.0.1:${second.port}?transport=udp`;

  const report = await runRelayCheck(
    ownPlan(firstUrl, secondUrl),
    gatherRelayCandidate,
    { files: FILES, enrollMissing: undefined, boundMs: 10_000 },
  );

  expect(first.allocateRequests()).toBeGreaterThanOrEqual(1);
  expect(second.allocateRequests()).toBe(0);
  expect(secondTcp.connections()).toBe(0);
  expect(report.checks.map((check) => [check.id, check.status])).toEqual([
    ["turn_1", "fail"],
    ["turn_2", "skipped"],
  ]);
  expect(report.checks[1]?.url).toBe(secondUrl);
}, 15_000);

test("the relay check resolves no hostname of werift's built-in STUN server", async () => {
  const builtInStunHost = /^stuns?:(?<host>[^:?]+)/.exec(
    WERIFT_BUILT_IN_STUN_URI,
  )?.groups?.host;
  expect(builtInStunHost).toBeDefined();
  const relay = await startTurnSocket(true);
  // Every lookup fails at once, so nothing reaches the network. werift's ESM
  // build imports `node:dns/promises` as a namespace, which sees the spies
  // only once syncBuiltinESMExports copies them into it; the callback form is
  // hooked too so that werift moving to it cannot blind the test.
  const lookedUp: Array<string> = [];
  const promiseLookup = vi
    .spyOn(dns.promises, "lookup")
    .mockImplementation((hostname: string) => {
      lookedUp.push(hostname);
      return Promise.reject(new Error("lookup refused by the test"));
    });
  const callbackLookup = vi
    .spyOn(dns, "lookup")
    .mockImplementation((hostname: string, ...rest: Array<unknown>) => {
      lookedUp.push(hostname);
      const callback = rest.at(-1) as (error: Error) => void;
      callback(new Error("lookup refused by the test"));
    });
  syncBuiltinESMExports();
  const bound = new AbortController();
  const ceiling = setTimeout(() => bound.abort(), 10_000);

  try {
    await gatherRelayCandidate(
      { urls: `turn:127.0.0.1:${relay.port}?transport=udp`, ...CREDENTIAL },
      bound.signal,
    );
  } finally {
    clearTimeout(ceiling);
    promiseLookup.mockRestore();
    callbackLookup.mockRestore();
    syncBuiltinESMExports();
  }

  expect(relay.allocateRequests()).toBeGreaterThanOrEqual(1);
  expect(lookedUp).not.toContain(builtInStunHost);
}, 15_000);

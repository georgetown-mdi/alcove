import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer as createHttpServer } from "node:http";
import {
  connect as connectTcp,
  createServer as createTcpServer,
} from "node:net";
import type { AddressInfo, Server as TcpServer, Socket } from "node:net";

import { Client } from "ssh2";
import type { SFTPWrapper } from "ssh2";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, createWebSocketStream } from "ws";

import { attachSftpRelay } from "@alcove/sftp-relay";
import type {
  SftpRelayObservedConnection,
  SftpRelayOptions,
  SftpRelayTarget,
} from "@alcove/sftp-relay";
import {
  SFTP_RELAY_BUFFERED_BOUND_BYTES,
  SFTP_RELAY_MAX_MESSAGE_BYTES,
  SFTP_RELAY_MAX_MESSAGE_FRAGMENTS,
  SFTP_RELAY_PATH,
  SFTP_RELAY_SEND_BUFFER_HIGH_BYTES,
  SftpRelayCloseCode,
} from "@alcove/sftp-relay/protocol";
import { REFUSED_LOOPBACK_PORT } from "@alcove/testkit/refusedPort";

import {
  ensureNamespace,
  remotePath,
  serverAuth,
  sftpServer,
} from "../sftpServer/testContext";
import { waitFor } from "../support";

// The SFTP relay (packages/sftp-relay) against the suite's SFTP server, and
// against a loopback target the case controls where a check needs a target
// that stops reading, counts its connections, or closes on cue: S7's checks
// (docs/notes/web-websocket-transport.md, The spikes), each failing when its
// behavior breaks. The wire: docs/spec/SFTP_RELAY.md.

const APP_ORIGIN = "http://app.test:8080";
const CASE_TIMEOUT_MS = 30_000;
const SETTLE_MS = 200;
const MESSAGE_BYTES = 64 * 1024;
const BROWSER_WINDOW_BYTES = 4 * 1024 * 1024;
const PENDING_MESSAGES = 3;
const ENDED_CONNECTIONS = 8;
const PRESSURE_MS = 2_000;
const FLOOD_HELD_MS = 25_000;
// Far above what the loopback socket buffers and the relay's bound hold
// between them, and far below what an unbounded relay takes in PRESSURE_MS.
const TAKEN_CEILING_BYTES = 64 * 1024 * 1024;

/** The size of a client frame holding `payloadBytes` (RFC 6455, 5.2): two
 * bytes, a 2- or 8-byte extended length when the payload needs one, and a
 * 4-byte mask ahead of the payload. */
function clientFrameBytes(payloadBytes: number): number {
  let extendedLength = 0;
  if (payloadBytes > 0xffff) extendedLength = 8;
  else if (payloadBytes > 125) extendedLength = 2;
  return 2 + extendedLength + 4 + payloadBytes;
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Target {
  target: SftpRelayTarget;
  sockets: Socket[];
}

async function startTarget(onSocket?: (socket: Socket) => void) {
  const sockets: Socket[] = [];
  const server: TcpServer = createTcpServer((socket) => {
    sockets.push(socket);
    socket.on("error", () => {});
    onSocket?.(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    server.close();
    await once(server, "close");
  });
  const { port } = server.address() as AddressInfo;
  const started: Target = { target: { host: "127.0.0.1", port }, sockets };
  return started;
}

/**
 * One connection as the relay holds it, and the most it has held for each
 * direction: toward the target, the memory the relay holds for bytes read from
 * the browser's socket and not yet written into the target's; toward the
 * browser, those bytes. The count assumes the browser sends no control frame.
 */
interface RelayConnection extends SftpRelayObservedConnection {
  forwardedToTarget: number;
  peaks: { toTarget: number; toBrowser: number; writesInFlight: number };
  /** Read the held bytes now, as well as after each read. */
  sample(): void;
}

function trackConnection(
  observed: SftpRelayObservedConnection,
): RelayConnection {
  const { browserSocket, browser, target } = observed;
  let readFromBrowser = 0;
  let parsedFromBrowser = 0;
  const connection: RelayConnection = {
    ...observed,
    forwardedToTarget: 0,
    peaks: { toTarget: 0, toBrowser: 0, writesInFlight: 0 },
    sample() {
      const towardTarget = observed.towardTarget();
      const unparsed = readFromBrowser - parsedFromBrowser;
      connection.peaks.toTarget = Math.max(
        connection.peaks.toTarget,
        browserSocket.readableLength + unparsed + towardTarget.allocatedBytes,
      );
      connection.peaks.writesInFlight = Math.max(
        connection.peaks.writesInFlight,
        towardTarget.writesInFlight,
      );
      connection.peaks.toBrowser = Math.max(
        connection.peaks.toBrowser,
        target.readableLength + browser.bufferedAmount,
      );
    },
  };
  // Registered after the relay's own listeners, so each runs once the relay
  // has forwarded what it read.
  browser.on("message", (data: Buffer) => {
    connection.forwardedToTarget += 1;
    parsedFromBrowser += clientFrameBytes(data.length);
  });
  browserSocket.on("data", (chunk: Buffer) => {
    readFromBrowser += chunk.length;
    connection.sample();
  });
  target.on("data", () => connection.sample());
  return connection;
}

interface Relay {
  url: string;
  faults: string[];
  connections: RelayConnection[];
  stop(): void;
}

async function startRelay(
  target: SftpRelayTarget,
  testing: Omit<NonNullable<SftpRelayOptions["testing"]>, "observer"> = {},
): Promise<Relay> {
  const server = createHttpServer((_request, response) => {
    response.writeHead(404);
    response.end();
  });
  const faults: string[] = [];
  const connections: RelayConnection[] = [];
  const relay = attachSftpRelay(server, {
    target,
    allowedOrigins: [APP_ORIGIN],
    reportFault: (message) => faults.push(message),
    testing: {
      ...testing,
      observer: {
        connection: (observed) => connections.push(trackConnection(observed)),
      },
    },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(async () => {
    relay.close();
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  });
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}${SFTP_RELAY_PATH}`,
    faults,
    connections,
    stop: () => relay.close(),
  };
}

function browser(
  url: string,
  headers: Record<string, string | string[]> = { Origin: APP_ORIGIN },
  protocols: string[] = [],
): WebSocket {
  const socket = new WebSocket(url, protocols, { headers });
  socket.on("error", () => {});
  cleanups.push(() => socket.terminate());
  return socket;
}

/**
 * A browser's WebSocket written by hand over TCP, for floods of frames that
 * `ws` would queue one write each in this process. What the relay sends it is
 * dropped.
 */
async function rawBrowser(url: string): Promise<Socket> {
  const { hostname, port, pathname } = new URL(url);
  const socket = connectTcp({ host: hostname, port: Number(port) });
  socket.on("error", () => {});
  cleanups.push(() => {
    socket.destroy();
  });
  await once(socket, "connect");
  socket.write(
    [
      `GET ${pathname} HTTP/1.1`,
      `Host: ${hostname}:${port}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
      "Sec-WebSocket-Version: 13",
      `Origin: ${APP_ORIGIN}`,
      "",
      "",
    ].join("\r\n"),
  );
  const [response] = (await once(socket, "data")) as [Buffer];
  expect(response.toString("latin1")).toMatch(/^HTTP\/1\.1 101 /);
  socket.on("data", () => {});
  return socket;
}

/** A client's binary frame holding `payload` (RFC 6455, 5.2), under a zero
 * mask so the payload is written as is. */
function binaryFrame(payload: Buffer): Buffer {
  const header = Buffer.alloc(
    clientFrameBytes(payload.length) - payload.length,
  );
  header[0] = 0x82;
  if (payload.length > 0xffff) {
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  } else if (payload.length > 125) {
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header[1] = 0x80 | payload.length;
  }
  return Buffer.concat([header, payload]);
}

/**
 * Send `connection` messages from `send`, one at a time, until a write to the
 * target does not complete: the target reads nothing, so its socket buffers
 * are full.
 */
async function fillTargetSocket(
  connection: RelayConnection,
  send: () => void,
): Promise<void> {
  for (let sent = 0; connection.target.writableLength === 0; sent += 1) {
    if (sent * MESSAGE_BYTES > TAKEN_CEILING_BYTES) {
      throw new Error("the target's socket never queued a byte");
    }
    const forwarded = once(connection.browser, "message");
    send();
    await forwarded;
  }
}

/**
 * Leave one write to a target that reads nothing in flight, and `messages`
 * messages in the pending buffer behind it. Returns every byte sent.
 */
async function leaveWaiting(
  connection: RelayConnection,
  socket: WebSocket,
  messages: number,
): Promise<Buffer> {
  const sent: Buffer[] = [];
  const send = (): void => {
    const message = randomBytes(MESSAGE_BYTES);
    sent.push(message);
    socket.send(message);
  };
  await fillTargetSocket(connection, send);
  const forwarded = connection.forwardedToTarget + messages;
  for (let index = 0; index < messages; index += 1) send();
  await waitFor(() => connection.forwardedToTarget === forwarded, {
    timeoutMs: 5_000,
    what: `${messages} messages behind the write in flight`,
  });
  expect(connection.towardTarget()).toMatchObject({
    writesInFlight: 1,
    pendingBytes: messages * MESSAGE_BYTES,
  });
  return Buffer.concat(sent);
}

/** The status an upgrade was answered with: 101 when it opened. */
function upgradeStatus(socket: WebSocket): Promise<number> {
  return new Promise((resolve) => {
    socket.once("open", () => resolve(101));
    socket.once("unexpected-response", (_request, response) => {
      resolve(response.statusCode ?? 0);
      response.resume();
    });
  });
}

function closeCode(socket: WebSocket): Promise<number> {
  return new Promise((resolve) =>
    socket.once("close", (code) => resolve(code)),
  );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));

function fingerprint(key: Buffer): string {
  return `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
}

describe("SFTP and SSH through the relay", () => {
  it(
    "writes a file over SFTP to the suite's server and reads it back unchanged",
    async () => {
      const server = sftpServer();
      const relay = await startRelay({ host: server.host, port: server.port });
      const namespace = `sftp-relay-${randomBytes(4).toString("hex")}`;
      await ensureNamespace(server, namespace);
      const filePath = `${remotePath(server, namespace)}/through-relay.bin`;
      const content = randomBytes(1024 * 1024);

      const socket = browser(relay.url);
      expect(await upgradeStatus(socket)).toBe(101);
      const auth = serverAuth(server.usera);
      const client = new Client();
      cleanups.push(() => {
        client.end();
      });
      const ready = once(client, "ready");
      client.on("error", () => {});
      client.connect({
        sock: createWebSocketStream(socket),
        username: auth.username,
        password: auth.password,
        privateKey: auth.privateKey,
        hostVerifier: (key: Buffer) =>
          fingerprint(key) === auth.hostKeyFingerprint,
      });
      await ready;
      const sftp = await new Promise<SFTPWrapper>((resolve, reject) =>
        client.sftp((error, wrapper) =>
          error ? reject(error) : resolve(wrapper),
        ),
      );
      await new Promise<void>((resolve, reject) =>
        sftp.writeFile(filePath, content, (error) =>
          error ? reject(error) : resolve(),
        ),
      );
      const read = await new Promise<Buffer>((resolve, reject) =>
        sftp.readFile(filePath, (error, data) =>
          error ? reject(error) : resolve(data),
        ),
      );
      expect(read.equals(content)).toBe(true);
    },
    CASE_TIMEOUT_MS,
  );
});

describe("the Origin check", () => {
  it(
    "upgrades the allowed origin alone, refusing every other before a TCP connection opens",
    async () => {
      const { target, sockets } = await startTarget();
      const relay = await startRelay(target);
      const refused: Array<Record<string, string | string[]>> = [
        {},
        { Origin: "https://other.example" },
        { Origin: "null" },
        { Origin: `${APP_ORIGIN}.evil.example` },
        { Origin: `${APP_ORIGIN}/path` },
        { Origin: "http://APP.test:8080" },
        { Origin: [APP_ORIGIN, APP_ORIGIN] },
      ];
      for (const headers of refused) {
        expect(await upgradeStatus(browser(relay.url, headers))).toBe(403);
      }
      await settle();
      expect(sockets).toHaveLength(0);

      expect(await upgradeStatus(browser(relay.url))).toBe(101);
      await waitFor(() => sockets.length === 1, {
        timeoutMs: 5_000,
        what: "the allowed upgrade's TCP connection",
      });
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "connects to the fixed target whatever the upgrade names",
    async () => {
      const fixed = await startTarget();
      const decoy = await startTarget();
      const relay = await startRelay(fixed.target);
      const decoyAddress = `${decoy.target.host}:${decoy.target.port}`;
      const socket = browser(
        `${relay.url}?target=${decoyAddress}&host=${decoy.target.host}&port=${decoy.target.port}`,
        { Origin: APP_ORIGIN, Host: decoyAddress },
        [decoyAddress.replace(/[:.]/g, "-")],
      );
      expect(await upgradeStatus(socket)).toBe(101);
      await waitFor(() => fixed.sockets.length === 1, {
        timeoutMs: 5_000,
        what: "the fixed target's connection",
      });
      await settle();
      expect(decoy.sockets).toHaveLength(0);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "refuses another path with 404 and opens no TCP connection",
    async () => {
      const { target, sockets } = await startTarget();
      const relay = await startRelay(target);
      const otherPath = relay.url.replace(SFTP_RELAY_PATH, "/relay");
      expect(await upgradeStatus(browser(otherPath))).toBe(404);
      await settle();
      expect(sockets).toHaveLength(0);
    },
    CASE_TIMEOUT_MS,
  );
});

describe("backpressure", () => {
  it(
    "stops reading the browser while the target reads nothing, and delivers every byte once it reads",
    async () => {
      let received = 0;
      const { target, sockets } = await startTarget((socket) => {
        socket.pause();
        socket.on("data", (chunk: Buffer) => {
          received += chunk.length;
        });
      });
      const relay = await startRelay(target);
      const socket = browser(relay.url);
      expect(await upgradeStatus(socket)).toBe(101);
      const [connection] = relay.connections;
      const message = randomBytes(MESSAGE_BYTES);
      let queued = 0;
      const deadline = performance.now() + PRESSURE_MS;
      while (performance.now() < deadline) {
        while (socket.bufferedAmount < BROWSER_WINDOW_BYTES) {
          socket.send(message);
          queued += message.length;
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        connection.sample();
      }
      const taken = queued - socket.bufferedAmount;

      expect(connection.peaks.toTarget).toBeGreaterThan(
        SFTP_RELAY_SEND_BUFFER_HIGH_BYTES,
      );
      expect(connection.peaks.toTarget).toBeLessThanOrEqual(
        SFTP_RELAY_BUFFERED_BOUND_BYTES,
      );
      expect(taken).toBeLessThan(TAKEN_CEILING_BYTES);

      sockets[0].resume();
      await waitFor(() => received === queued, {
        timeoutMs: 15_000,
        what: `every one of ${queued} bytes at the target`,
      });
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "stops reading the target while the browser reads nothing, and delivers every byte once it reads",
    async () => {
      let written = 0;
      let writing = true;
      const chunk = randomBytes(1024 * 1024);
      const { target } = await startTarget((socket) => {
        const write = (): void => {
          while (writing && socket.write(chunk)) written += chunk.length;
          if (writing) {
            written += chunk.length;
            socket.once("drain", write);
          }
        };
        write();
      });
      const relay = await startRelay(target);
      const socket = browser(relay.url);
      let received = 0;
      socket.on("message", (data: Buffer) => {
        received += data.length;
      });
      expect(await upgradeStatus(socket)).toBe(101);
      socket.pause();
      const [connection] = relay.connections;
      const deadline = performance.now() + PRESSURE_MS;
      while (performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        connection.sample();
      }
      writing = false;

      expect(connection.peaks.toBrowser).toBeGreaterThan(
        SFTP_RELAY_SEND_BUFFER_HIGH_BYTES,
      );
      expect(connection.peaks.toBrowser).toBeLessThanOrEqual(
        SFTP_RELAY_BUFFERED_BOUND_BYTES,
      );
      expect(written).toBeLessThan(TAKEN_CEILING_BYTES);

      socket.resume();
      await waitFor(() => received === written, {
        timeoutMs: 15_000,
        what: `every one of ${written} bytes at the browser`,
      });
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "holds a flood of 1-byte messages at the high mark behind one write to a target that reads nothing",
    async () => {
      const { target } = await startTarget((socket) => socket.pause());
      const relay = await startRelay(target);
      const raw = await rawBrowser(relay.url);
      await waitFor(() => relay.connections.length === 1, {
        timeoutMs: 5_000,
        what: "the relay's connection",
      });
      const [connection] = relay.connections;
      const largeFrame = binaryFrame(randomBytes(MESSAGE_BYTES));
      await fillTargetSocket(connection, () => raw.write(largeFrame));

      const floodFrames = Buffer.concat(
        Array.from({ length: 4096 }, () => binaryFrame(Buffer.of(0x5a))),
      );
      const flood = (): void => {
        for (
          let writes = 0;
          writes < 64 && raw.writableLength < BROWSER_WINDOW_BYTES;
          writes += 1
        ) {
          raw.write(floodFrames);
        }
        connection.sample();
      };
      // The relay reads over a million messages to reach the mark, which takes
      // a loaded machine longer than the pressure below lasts.
      await waitFor(
        () => {
          flood();
          return connection.browser.isPaused;
        },
        {
          timeoutMs: FLOOD_HELD_MS,
          intervalMs: 5,
          what: "the relay's hold on the flooding browser",
        },
      );
      const deadline = performance.now() + PRESSURE_MS;
      while (performance.now() < deadline) {
        flood();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      connection.sample();

      expect(connection.browser.isPaused).toBe(true);
      expect(connection.peaks.writesInFlight).toBe(1);
      expect(connection.peaks.toTarget).toBeGreaterThan(
        SFTP_RELAY_SEND_BUFFER_HIGH_BYTES,
      );
      expect(connection.peaks.toTarget).toBeLessThanOrEqual(
        SFTP_RELAY_BUFFERED_BOUND_BYTES,
      );
    },
    CASE_TIMEOUT_MS,
  );
});

describe("order and integrity", () => {
  const finishes: Array<[string, (socket: WebSocket) => void]> = [
    ["a browser close", (socket) => socket.close(1000)],
    ["a text message", (socket) => socket.send("SSH-2.0-text")],
  ];

  it.each(finishes)(
    "writes small and large messages to the target byte for byte and in order, ending after them on %s",
    async (_finish, finish) => {
      const received: Buffer[] = [];
      const { target, sockets } = await startTarget((tcp) => {
        tcp.pause();
        tcp.on("data", (chunk: Buffer) => received.push(chunk));
      });
      const relay = await startRelay(target);
      const socket = browser(relay.url);
      expect(await upgradeStatus(socket)).toBe(101);
      const [connection] = relay.connections;
      const sent: Buffer[] = [];
      const send = (message: Buffer): void => {
        sent.push(message);
        socket.send(message);
      };
      await fillTargetSocket(connection, () =>
        send(randomBytes(MESSAGE_BYTES)),
      );

      // Under the high mark with the write in flight, so the relay reads the
      // close behind them while they wait.
      const forwardedBefore = connection.forwardedToTarget;
      let mixed = 0;
      for (let index = 0; index < 400; index += 1) {
        const size =
          index % 40 === 0 ? MESSAGE_BYTES - index : 1 + (index % 97);
        send(randomBytes(size));
        mixed += 1;
      }
      await waitFor(
        () => connection.forwardedToTarget === forwardedBefore + mixed,
        { timeoutMs: 5_000, what: `the ${mixed} mixed messages at the relay` },
      );
      expect(connection.towardTarget().pendingBytes).toBeGreaterThan(0);

      const relayClosed = once(connection.browser, "close");
      finish(socket);
      await relayClosed;
      expect(connection.target.writableEnded).toBe(true);

      const ended = once(sockets[0], "end");
      sockets[0].resume();
      await ended;
      expect(Buffer.concat(received).equals(Buffer.concat(sent))).toBe(true);
    },
    CASE_TIMEOUT_MS,
  );
});

describe("close mapping", () => {
  async function connected(
    onSocket?: (socket: Socket) => void,
    testing: Parameters<typeof startRelay>[1] = {},
  ) {
    const started = await startTarget(onSocket);
    const relay = await startRelay(started.target, testing);
    const socket = browser(relay.url);
    expect(await upgradeStatus(socket)).toBe(101);
    await waitFor(() => started.sockets.length === 1, {
      timeoutMs: 5_000,
      what: "the target's connection",
    });
    return { socket, relay, tcp: started.sockets[0] };
  }

  it(
    "ends the TCP connection on the browser's close",
    async () => {
      const { socket, tcp } = await connected();
      tcp.resume();
      const ended = once(tcp, "end");
      socket.close(1000);
      await ended;
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "ends the TCP connection when the browser's socket drops with no close frame",
    async () => {
      const { socket, tcp } = await connected();
      tcp.resume();
      const ended = once(tcp, "end");
      socket.terminate();
      await ended;
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "closes the WebSocket with 1000 behind the target's last bytes when the target ends",
    async () => {
      const { socket, tcp } = await connected();
      const last = randomBytes(1024);
      const messages: Buffer[] = [];
      socket.on("message", (data: Buffer) => messages.push(data));
      const code = closeCode(socket);
      tcp.end(last);
      expect(await code).toBe(SftpRelayCloseCode.targetClosed);
      expect(Buffer.concat(messages).equals(last)).toBe(true);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "closes the WebSocket with 4000 when the target resets",
    async () => {
      const { socket, tcp } = await connected();
      const code = closeCode(socket);
      tcp.resetAndDestroy();
      expect(await code).toBe(SftpRelayCloseCode.targetFailed);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "closes the WebSocket with 4001 and reports once when the target refuses",
    async () => {
      const relay = await startRelay({
        host: "127.0.0.1",
        port: REFUSED_LOOPBACK_PORT,
      });
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const socket = browser(relay.url);
        const code = closeCode(socket);
        expect(await code).toBe(SftpRelayCloseCode.targetUnreachable);
      }
      expect(relay.faults).toHaveLength(1);
      expect(relay.faults[0]).toContain(`port ${REFUSED_LOOPBACK_PORT}:`);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "closes the WebSocket with 1003 on a text message and ends the TCP connection",
    async () => {
      const { socket, tcp } = await connected();
      tcp.resume();
      const ended = once(tcp, "end");
      const code = closeCode(socket);
      socket.send("SSH-2.0-text");
      expect(await code).toBe(SftpRelayCloseCode.textMessage);
      await ended;
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "closes the WebSocket with 1009 on a message above the cap and ends the TCP connection",
    async () => {
      const { socket, tcp } = await connected();
      tcp.resume();
      const ended = once(tcp, "end");
      const code = closeCode(socket);
      socket.send(Buffer.alloc(SFTP_RELAY_MAX_MESSAGE_BYTES + 1));
      expect(await code).toBe(SftpRelayCloseCode.messageTooBig);
      await ended;
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "closes the WebSocket with 1008 on a message in two fragments, forwards none of it, and ends the TCP connection",
    async () => {
      const { socket, tcp } = await connected();
      let forwarded = 0;
      tcp.on("data", (chunk: Buffer) => {
        forwarded += chunk.length;
      });
      const ended = once(tcp, "end");
      const code = closeCode(socket);
      for (
        let fragment = 0;
        fragment <= SFTP_RELAY_MAX_MESSAGE_FRAGMENTS;
        fragment++
      ) {
        socket.send(Buffer.from([fragment & 0xff]), {
          binary: true,
          fin: fragment === SFTP_RELAY_MAX_MESSAGE_FRAGMENTS,
        });
      }
      expect(await code).toBe(SftpRelayCloseCode.tooManyFragments);
      await ended;
      expect(forwarded).toBe(0);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "closes every WebSocket with 1001 and drops every TCP connection when the relay stops",
    async () => {
      const { socket, relay, tcp } = await connected();
      tcp.resume();
      const code = closeCode(socket);
      const dropped = once(tcp, "close");
      relay.stop();
      expect(await code).toBe(SftpRelayCloseCode.goingAway);
      await dropped;
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "drops the TCP connection once its end has waited the close wait behind bytes the target does not read",
    async () => {
      const closeWaitMs = 300;
      const { socket, relay } = await connected((tcp) => tcp.pause(), {
        closeWaitMs,
      });
      const [connection] = relay.connections;
      const message = randomBytes(MESSAGE_BYTES);
      // One message at a time, so the relay is never held and reads the
      // close below.
      await fillTargetSocket(connection, () => socket.send(message));
      expect(connection.target.writableLength).toBeLessThanOrEqual(
        SFTP_RELAY_SEND_BUFFER_HIGH_BYTES,
      );

      const relayClosed = once(connection.browser, "close");
      const targetDropped = once(connection.target, "close");
      socket.close(1000);
      await relayClosed;
      expect(connection.target.writableEnded).toBe(true);
      expect(connection.target.destroyed).toBe(false);
      const endedAt = performance.now();
      await targetDropped;
      expect(performance.now() - endedAt).toBeGreaterThan(closeWaitMs / 2);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "writes every waiting byte to a target that ends its side and then reads, and closes the WebSocket with 1000",
    async () => {
      const received: Buffer[] = [];
      const { socket, relay, tcp } = await connected((accepted) => {
        accepted.pause();
        accepted.on("data", (chunk: Buffer) => received.push(chunk));
      });
      const [connection] = relay.connections;
      const sent = await leaveWaiting(connection, socket, PENDING_MESSAGES);

      const code = closeCode(socket);
      const targetEnded = once(connection.target, "end");
      tcp.end();
      await targetEnded;
      await settle();
      expect(socket.readyState).toBe(WebSocket.OPEN);

      const relayEnded = once(tcp, "end");
      tcp.resume();
      await relayEnded;
      expect(Buffer.concat(received).equals(sent)).toBe(true);
      expect(await code).toBe(SftpRelayCloseCode.targetClosed);
    },
    CASE_TIMEOUT_MS,
  );

  it.each([
    ["bytes pending behind a write in flight", PENDING_MESSAGES],
    ["only a write in flight", 0],
  ])(
    "drops a target that ends its side and never reads once the close wait passes, with %s, and closes the WebSocket with 1000",
    async (_waiting, messages) => {
      const closeWaitMs = 300;
      const { socket, relay, tcp } = await connected(
        (accepted) => accepted.pause(),
        { closeWaitMs, maxConnections: 1 },
      );
      const [connection] = relay.connections;
      await leaveWaiting(connection, socket, messages);

      const code = closeCode(socket);
      const targetEnded = once(connection.target, "end");
      const targetDropped = once(connection.target, "close");
      tcp.end();
      await targetEnded;
      const endedAt = performance.now();
      expect(await upgradeStatus(browser(relay.url))).toBe(503);
      await targetDropped;
      expect(performance.now() - endedAt).toBeGreaterThan(closeWaitMs / 2);
      expect(await code).toBe(SftpRelayCloseCode.targetClosed);
      await waitFor(
        async () => (await upgradeStatus(browser(relay.url))) === 101,
        {
          timeoutMs: 5_000,
          intervalMs: 50,
          what: "an upgrade once the target was dropped",
        },
      );
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "reads the close of a browser it was holding once the target ends its side",
    async () => {
      const { socket, relay, tcp } = await connected((accepted) =>
        accepted.pause(),
      );
      const [connection] = relay.connections;
      await fillTargetSocket(connection, () =>
        socket.send(randomBytes(MESSAGE_BYTES)),
      );
      const overHighMark = SFTP_RELAY_SEND_BUFFER_HIGH_BYTES / MESSAGE_BYTES;
      for (let sent = 0; sent <= overHighMark; sent += 1) {
        socket.send(randomBytes(MESSAGE_BYTES));
      }
      await waitFor(() => connection.browser.isPaused, {
        timeoutMs: 5_000,
        what: "the relay's hold on the browser",
      });

      const relayClosed = once(connection.browser, "close");
      socket.close(1000);
      tcp.end();
      await relayClosed;
      expect(connection.target.writableEnded).toBe(true);
      expect(connection.target.destroyed).toBe(false);
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "closes the WebSocket with 1001 and drops a target that ended its side and has bytes waiting when the relay stops",
    async () => {
      const { socket, relay, tcp } = await connected((accepted) =>
        accepted.pause(),
      );
      const [connection] = relay.connections;
      await leaveWaiting(connection, socket, PENDING_MESSAGES);
      const targetEnded = once(connection.target, "end");
      tcp.end();
      await targetEnded;

      const code = closeCode(socket);
      relay.stop();
      expect(connection.target.destroyed).toBe(true);
      expect(await code).toBe(SftpRelayCloseCode.goingAway);
    },
    CASE_TIMEOUT_MS,
  );

  interface Ending {
    ending: string;
    /** What the browser sees: 1006 where its own socket dropped. */
    code: number;
    end(socket: WebSocket, tcp: Socket): void;
  }
  const endings: Ending[] = [
    {
      ending: "the browser closes",
      code: 1000,
      end: (socket) => socket.close(1000),
    },
    {
      ending: "the browser's socket drops",
      code: 1006,
      end: (socket) => socket.terminate(),
    },
    {
      ending: "the target ends its side",
      code: SftpRelayCloseCode.targetClosed,
      end: (_socket, tcp) => tcp.end(),
    },
    {
      ending: "the target resets",
      code: SftpRelayCloseCode.targetFailed,
      end: (_socket, tcp) => tcp.resetAndDestroy(),
    },
    {
      ending: "both ends close at once",
      code: 1000,
      end: (socket, tcp) => {
        tcp.end();
        socket.close(1000);
      },
    },
    {
      ending: "the target ends as the browser drops",
      code: 1006,
      end: (socket, tcp) => {
        tcp.end();
        socket.terminate();
      },
    },
  ];

  it.each(
    endings.flatMap((ending) => [
      {
        ...ending,
        state: "before the browser's first message",
        waiting: false,
      },
      { ...ending, state: "with bytes waiting for the target", waiting: true },
    ]),
  )(
    "closes both sockets and frees the place of each connection when $ending $state",
    async ({ code, end, waiting }) => {
      const { target, sockets } = await startTarget((tcp) => tcp.pause());
      const relay = await startRelay(target, {
        closeWaitMs: 300,
        maxConnections: ENDED_CONNECTIONS,
      });
      const browsers: WebSocket[] = [];
      for (let index = 0; index < ENDED_CONNECTIONS; index += 1) {
        const socket = browser(relay.url);
        browsers.push(socket);
        expect(await upgradeStatus(socket)).toBe(101);
        await waitFor(() => sockets.length === index + 1, {
          timeoutMs: 5_000,
          what: "the target's connection",
        });
        if (waiting) {
          await leaveWaiting(
            relay.connections[index],
            socket,
            PENDING_MESSAGES,
          );
        }
      }

      const codes = Promise.all(browsers.map(closeCode));
      browsers.forEach((socket, index) => end(socket, sockets[index]));
      expect(await codes).toEqual(browsers.map(() => code));
      await waitFor(
        () =>
          relay.connections.every(
            (connection) =>
              connection.target.closed &&
              connection.browser.readyState === WebSocket.CLOSED,
          ),
        { timeoutMs: 5_000, what: "both sockets of every connection closed" },
      );
      for (let index = 0; index < ENDED_CONNECTIONS; index += 1) {
        expect(await upgradeStatus(browser(relay.url))).toBe(101);
      }
    },
    CASE_TIMEOUT_MS,
  );
});

describe("quotas and keepalive", () => {
  it(
    "refuses an upgrade above the connection cap with 503, opening no TCP connection, until one has closed",
    async () => {
      const { target, sockets } = await startTarget((tcp) => tcp.resume());
      const relay = await startRelay(target, { maxConnections: 2 });
      const first = browser(relay.url);
      expect(await upgradeStatus(first)).toBe(101);
      expect(await upgradeStatus(browser(relay.url))).toBe(101);
      expect(await upgradeStatus(browser(relay.url))).toBe(503);
      await settle();
      expect(sockets).toHaveLength(2);

      first.close(1000);
      await waitFor(
        async () => (await upgradeStatus(browser(relay.url))) === 101,
        {
          timeoutMs: 5_000,
          intervalMs: 50,
          what: "an upgrade once one closed",
        },
      );
    },
    CASE_TIMEOUT_MS,
  );

  it(
    "pings each WebSocket at the ping interval",
    async () => {
      const { target } = await startTarget();
      const relay = await startRelay(target, { pingIntervalMs: 50 });
      const socket = browser(relay.url);
      let pings = 0;
      socket.on("ping", () => {
        pings += 1;
      });
      expect(await upgradeStatus(socket)).toBe(101);
      await waitFor(() => pings >= 3, {
        timeoutMs: 5_000,
        what: "three pings",
      });
    },
    CASE_TIMEOUT_MS,
  );
});

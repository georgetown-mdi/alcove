import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  ChannelCloseMessage,
  ChannelDataMessage,
  ChannelExtendedDataMessage,
  ChannelOpenMessage,
} from "@microsoft/dev-tunnels-ssh/messages/connectionMessages";
import { SshDataWriter } from "@microsoft/dev-tunnels-ssh/io/sshData";
import { SshProtocol } from "@microsoft/dev-tunnels-ssh/io/sshProtocol";

import {
  Buffer,
  SshAlgorithms,
  SshChannel,
  SshChannelOpenFailureReason,
  SshClientSession,
} from "@psi/transport/browserSsh/sshLibrary";
import {
  SSH_PACKETS_OUTSIDE_WINDOW_BYTES,
  createBrowserSshConfiguration,
  largestOneByteDataPacket,
  sshUnreadLimitBytes,
} from "@psi/transport/browserSsh/sshSessionConfiguration";
import {
  connectBrowserSsh,
  provideBufferGlobal,
} from "@psi/transport/browserSsh/browserSshClient";
import { BrowserSftpTransport } from "@psi/transport/browserSsh/browserSftpTransport";
import { BrowserSshUnreadLimitError } from "@psi/transport/browserSsh/browserSshErrors";
import { SshRelayStream } from "@psi/transport/browserSsh/sshRelayStream";

import {
  T,
  concat,
  dataPacket,
  handlePacket,
  statusPacket,
  versionPacket,
} from "./sftp/sftpWire";
import { sealPacket, startLibraryServer } from "./libraryServer";

import type { BrowserSshSftpSession } from "@psi/transport/browserSsh/browserSshClient";
import type { LibraryServer } from "./libraryServer";

// The SSH library names the global object as a browser does.
vi.hoisted(() => {
  (globalThis as { self?: unknown }).self = globalThis;
});

/**
 * What the client keeps of what a server sends, against the library's own
 * server session over a fake relay socket: no channel the server opens, and no
 * more unread bytes than the limit.
 */

const MIB = 1024 * 1024;
const WINDOW = SshChannel.defaultMaxWindowSize;
/** Smaller windows for the cases that fill one: the limit follows it. */
const SMALL_WINDOW = 16 * 1024;
const TINY_WINDOW = 4 * 1024;
const FILE = Buffer.from("the file's contents");
const HANDLE = Uint8Array.of(0, 0, 0, 1);

const windowStatic = SshChannel as unknown as { defaultMaxWindowSize: number };
const disposals: Array<() => void> = [];
const settle = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));

beforeEach(() => provideBufferGlobal());

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  windowStatic.defaultMaxWindowSize = WINDOW;
  vi.restoreAllMocks();
});

/** Serve SFTP on `channel`: {@link FILE} to every read from its start, and OK
 * to a write or a close. */
function serveSftp(channel: SshChannel): void {
  let unread = Buffer.alloc(0);
  channel.onDataReceived((data) => {
    unread = Buffer.concat([unread, data]);
    channel.adjustWindow(data.length);
    while (unread.length >= 4) {
      const length = unread.readUInt32BE(0);
      if (unread.length < 4 + length) return;
      const request = unread.subarray(4, 4 + length);
      unread = unread.subarray(4 + length);
      void channel.send(Buffer.from(sftpReply(request as Buffer)));
    }
  });
}

function sftpReply(request: Buffer): Uint8Array {
  if (request[0] === T.init) return versionPacket(3);
  const id = request.readUInt32BE(1);
  if (request[0] === T.open) return handlePacket(id, HANDLE);
  if (request[0] !== T.read) return statusPacket(id, 0);
  const offset = Number(request.readBigUInt64BE(1 + 4 + 4 + HANDLE.length));
  return offset < FILE.length
    ? dataPacket(id, FILE.subarray(offset))
    : statusPacket(id, 1);
}

/** The relay streams opened from here on. */
function watchStreams(): () => Promise<SshRelayStream> {
  const open = vi.spyOn(SshRelayStream, "open");
  return () => open.mock.results[0].value as Promise<SshRelayStream>;
}

async function startServer(
  ...args: Parameters<typeof startLibraryServer>
): Promise<LibraryServer> {
  const library = await startLibraryServer(...args);
  disposals.push(library.dispose);
  return library;
}

async function connect(
  library: LibraryServer,
  options: { signal?: AbortSignal } = {},
): Promise<BrowserSshSftpSession> {
  const session = await connectBrowserSsh({
    relayUrl: "wss://relay.example",
    username: "ana",
    password: "right",
    onHostKey: () => true,
    createSocket: library.createSocket,
    ...options,
  });
  disposals.push(() => session.dispose());
  return session;
}

/** A transport on `library`'s server, and how often it has dialed. */
async function connectTransport(
  library: LibraryServer,
  stallDeadlineMs?: number,
): Promise<{ transport: BrowserSftpTransport; dials: () => number }> {
  const dial = vi.fn((options: Parameters<typeof connectBrowserSsh>[0]) =>
    connectBrowserSsh({ ...options, createSocket: library.createSocket }),
  );
  const transport = new BrowserSftpTransport({
    password: "right",
    relayUrl: "wss://relay.example",
    dial,
    ...(stallDeadlineMs !== undefined && { stallDeadlineMs }),
  });
  disposals.push(() => void transport.end());
  await transport.connect({
    username: "ana",
    hostVerifier: (_: Uint8Array, verdict: (ok: boolean) => void) =>
      verdict(true),
  });
  return { transport, dials: () => dial.mock.calls.length };
}

function failureOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

/** Ask the client for a channel, and resolve with why it refused. */
function openChannel({ server }: LibraryServer): Promise<unknown> {
  return server.openChannel("session").then(
    () => "opened",
    (error: { reason?: unknown }) => error.reason,
  );
}

/** The channels a client session holds, by the library's private fields. */
function channelsHeld(session: SshClientSession): number {
  const { channels, connectionService } = session as unknown as {
    channels: Array<unknown>;
    connectionService: { nonAcceptedChannels: Map<unknown, unknown> };
  };
  return channels.length + connectionService.nonAcceptedChannels.size;
}

/** The client sessions that connect from here on. */
function watchSessions(): Array<SshClientSession> {
  const sessions: Array<SshClientSession> = [];
  const original = SshClientSession.prototype.connect;
  vi.spyOn(SshClientSession.prototype, "connect").mockImplementation(function (
    this: SshClientSession,
    ...args
  ) {
    sessions.push(this);
    return original.apply(this, args);
  });
  return sessions;
}

describe("channels the server opens", () => {
  test("are all refused on a signed-in session, none is kept, and a file is then read", async () => {
    const sessions = watchSessions();
    const library = await startServer(serveSftp);
    const serverSession = library.server as unknown as {
      handleMessage: (message: unknown) => void;
    };
    const handled = vi.spyOn(serverSession, "handleMessage");
    const { transport, dials } = await connectTransport(library);

    const refusals = await Promise.all(
      Array.from({ length: 200 }, () => openChannel(library)),
    );

    expect(new Set(refusals)).toEqual(
      new Set([SshChannelOpenFailureReason.administrativelyProhibited]),
    );
    expect(channelsHeld(sessions[0])).toBe(1);
    expect(await transport.get("/file", { maxBytes: 100 }).then(String)).toBe(
      String(FILE),
    );
    expect(
      handled.mock.calls.filter(
        ([message]) => message instanceof ChannelCloseMessage,
      ),
    ).toEqual([]);
    expect(dials()).toBe(1);
  });

  test("are refused while the answer to the sign-in is pending", async () => {
    const sessions = watchSessions();
    const library = await startServer(serveSftp);
    let answer: (value: object) => void = () => undefined;
    const asked = new Promise<void>((resolve) =>
      library.server.onAuthenticating((event) => {
        event.authenticationPromise = new Promise((settled) => {
          answer = settled;
        });
        resolve();
      }),
    );
    const connecting = connect(library);
    await asked;
    const open = new ChannelOpenMessage();
    open.channelType = "session";
    open.senderChannel = 77;
    await library.server.sendMessage(open);
    await settle();
    expect(channelsHeld(sessions[0])).toBe(0);
    answer({});
    await connecting;
    expect(channelsHeld(sessions[0])).toBe(1);
  });
});

describe("the limit on unread bytes", () => {
  test("is a window full of the largest packets one byte can take, and one packet of the longest", () => {
    expect(WINDOW).toBe(MIB);
    expect(largestOneByteDataPacket()).toBe(338);
    expect(SSH_PACKETS_OUTSIDE_WINDOW_BYTES).toBe(
      (SshProtocol as unknown as { maxPacketLength: number }).maxPacketLength,
    );
    expect(sshUnreadLimitBytes()).toBe(355_467_264);
  });

  const { encryption, hmac } = SshAlgorithms;
  /** Each with the bytes one byte of data takes, as data and as extended
   * data, with the padding the library adds and with the most SSH allows. */
  const offered = [
    ["aes256-gcm", encryption.aes256Gcm, null, [36, 52], [276, 276]],
    [
      "aes256-ctr, hmac-sha2-512-etm",
      encryption.aes256Ctr,
      hmac.hmacSha512Etm,
      [84, 100],
      [324, 324],
    ],
    [
      "aes256-ctr, hmac-sha2-256-etm",
      encryption.aes256Ctr,
      hmac.hmacSha256Etm,
      [52, 68],
      [292, 292],
    ],
    [
      "aes256-ctr, hmac-sha2-512",
      encryption.aes256Ctr,
      hmac.hmacSha512,
      [96, 96],
      [320, 336],
    ],
    [
      "aes256-ctr, hmac-sha2-256",
      encryption.aes256Ctr,
      hmac.hmacSha256,
      [64, 64],
      [288, 304],
    ],
  ] as const;

  test("covers every cipher and MAC the client offers", () => {
    const { encryptionAlgorithms, hmacAlgorithms } =
      createBrowserSshConfiguration();
    expect(new Set(offered.map(([, cipher]) => cipher))).toEqual(
      new Set(encryptionAlgorithms),
    );
    expect(
      new Set(offered.flatMap(([, , mac]) => (mac === null ? [] : [mac]))),
    ).toEqual(new Set(hmacAlgorithms));
  });

  test.each(offered)(
    "has no packet of one byte of data over its term: %s",
    async (_name, cipher, mac, least, most) => {
      const library = await startServer(serveSftp, (config) => {
        config.encryptionAlgorithms.splice(0, Infinity, cipher);
        if (mac !== null) config.hmacAlgorithms.splice(0, Infinity, mac);
      });
      const session = await connect(library);
      const sizes: Array<number> = [];
      library.towardClient.deliver = (data) => sizes.push(data.length);
      const { channelId } = session.channel;
      await library.server.sendMessage(oneByte("data", channelId));
      await library.server.sendMessage(oneByte("extended data", channelId));
      await vi.waitFor(() => expect(sizes).toEqual(least));
      const padded = [
        await sealOneByte(library, "data", channelId),
        await sealOneByte(library, "extended data", channelId),
      ].map((packet) => packet.length);
      expect(padded).toEqual(most);
      expect(Math.max(...padded)).toBeLessThanOrEqual(
        largestOneByteDataPacket(),
      );
    },
  );

  test.each(["data", "extended data"] as const)(
    "is never reached by a window full of one-byte packets of %s with the most padding, while nothing is read",
    async (kind) => {
      windowStatic.defaultMaxWindowSize = TINY_WINDOW;
      const streams = watchStreams();
      const library = await startServer(
        (channel) => {
          channel.maxWindowSize = 16 * MIB;
          channel.onDataReceived((data) => channel.adjustWindow(data.length));
        },
        (config) => {
          config.encryptionAlgorithms.splice(0, Infinity, encryption.aes256Ctr);
          config.hmacAlgorithms.splice(0, Infinity, hmac.hmacSha512);
        },
      );
      const session = await connect(library);
      const stream = await streams();
      let received = 0;
      session.channel.onDataReceived((data) => {
        received += data.length;
        session.channel.adjustWindow(data.length);
      });

      library.socket.bufferedAmount = Infinity;
      const writing = session.channel.send(Buffer.alloc(200_000));
      const packets: Array<Buffer> = [];
      for (let sent = 0; sent < TINY_WINDOW; sent += 1)
        packets.push(
          await sealOneByte(library, kind, session.channel.channelId),
        );
      const wire = Buffer.concat(packets);
      for (let at = 0; at < wire.length; at += 65_536)
        library.socket.receive(wire.subarray(at, at + 65_536));
      await settle();

      // One packet was already being read as the write stalled.
      expect(wire.length).toBe(TINY_WINDOW * (kind === "data" ? 320 : 336));
      expect(stream.unreadBytes).toBeGreaterThan(wire.length - 2 * 336);
      expect(stream.unreadBytes).toBeLessThan(
        sshUnreadLimitBytes() - SSH_PACKETS_OUTSIDE_WINDOW_BYTES,
      );
      expect(stream.isDisposed).toBe(false);

      library.socket.bufferedAmount = 0;
      await writing;
      await vi.waitFor(() => expect(stream.unreadBytes).toBe(0), 20_000);
      await vi.waitFor(() =>
        expect(received).toBe(kind === "data" ? TINY_WINDOW : 0),
      );
      await session.channel.send(Buffer.from("still open"));
      expect(stream.isDisposed).toBe(false);
    },
    30_000,
  );

  /** Send the client zeros until it closes its socket, or `bytes` of them, and
   * resolve with how many. */
  async function flood(
    library: LibraryServer,
    bytes: number,
    everyMs = 0,
  ): Promise<number> {
    const zeros = new Uint8Array(MIB);
    let sent = 0;
    while (sent < bytes && library.socket.closedWith === undefined) {
      library.socket.receive(zeros);
      sent += zeros.length;
      await settle(everyMs);
    }
    return sent;
  }

  test("closes the socket and ends the run where the server goes on sending during a stalled write, with no second dial", async () => {
    windowStatic.defaultMaxWindowSize = SMALL_WINDOW;
    const streams = watchStreams();
    const library = await startServer(serveSftp);
    const { transport, dials } = await connectTransport(library);
    const stream = await streams();

    const writing = failureOf(transport.put(Buffer.alloc(4 * MIB), "/file"));
    await vi.waitFor(() =>
      expect(library.socket.sent.length).toBeGreaterThan(20),
    );
    library.socket.bufferedAmount = Infinity;
    const sent = await flood(library, 10 * sshUnreadLimitBytes());

    expect(await writing).toBeInstanceOf(BrowserSshUnreadLimitError);
    expect(library.socket.closedWith).toBe(1000);
    expect(sent).toBeLessThanOrEqual(sshUnreadLimitBytes() + 2 * MIB);
    expect(stream.endError).toBeInstanceOf(BrowserSshUnreadLimitError);
    for (const later of [
      transport.exists("/file"),
      transport.put(Buffer.alloc(1), "/other"),
      transport.list("/"),
    ])
      expect(await failureOf(later)).toBeInstanceOf(BrowserSshUnreadLimitError);
    expect(transport.endedForGood()).toBe(true);
    expect(dials()).toBe(1);
  });

  test("ends the run where acknowledgements queued ahead keep starting the write's deadline again", async () => {
    windowStatic.defaultMaxWindowSize = SMALL_WINDOW;
    const deadlineMs = 800;
    const library = await startServer((channel) => {
      channel.maxWindowSize = 64 * MIB;
      serveSftp(channel);
    });
    const { transport, dials } = await connectTransport(library, deadlineMs);
    const { socket, towardClient } = library;

    const writing = failureOf(transport.put(Buffer.alloc(16 * MIB), "/file"));
    let sentBytes = 0;
    const deliver = socket.onSend;
    socket.onSend = (data) => {
      sentBytes += data.length;
      deliver?.(data);
    };
    // The write has its acknowledgements to come for all it may have under way.
    await vi.waitFor(() => expect(sentBytes).toBeGreaterThan(0));
    towardClient.hold();
    await vi.waitFor(async () => {
      const before = sentBytes;
      await settle(100);
      expect(sentBytes).toBe(before);
    });
    // From here on the socket takes one message at a time.
    socket.onSend = (data) => {
      socket.bufferedAmount = Infinity;
      deliver?.(data);
    };
    towardClient.release();
    await vi.waitFor(() => expect(socket.bufferedAmount).toBe(Infinity));
    const started = performance.now();
    const releases = setInterval(() => (socket.bufferedAmount = 0), 50);
    await flood(library, 10 * sshUnreadLimitBytes(), 300);
    clearInterval(releases);

    expect(performance.now() - started).toBeGreaterThan(deadlineMs);
    expect(await writing).toBeInstanceOf(BrowserSshUnreadLimitError);
    expect(socket.closedWith).toBe(1000);
    expect(dials()).toBe(1);
  }, 30_000);

  test("is the failure of a connect whose server goes over it during the sign-in", async () => {
    windowStatic.defaultMaxWindowSize = SMALL_WINDOW;
    const library = await startServer(serveSftp);
    library.server.onAuthenticating((event) => {
      event.authenticationPromise = new Promise(() => undefined);
    });
    const signingIn: Array<boolean> = [];
    const connecting = failureOf(
      connectBrowserSsh({
        relayUrl: "wss://relay.example",
        username: "ana",
        password: "right",
        onHostKey: () => true,
        onSigningIn: (value) => {
          signingIn.push(value);
          library.socket.bufferedAmount = Infinity;
        },
        createSocket: library.createSocket,
      }),
    );
    await vi.waitFor(() => expect(signingIn).toEqual([true]));
    await flood(library, 10 * sshUnreadLimitBytes());
    expect(await connecting).toBeInstanceOf(BrowserSshUnreadLimitError);
    expect(library.socket.closedWith).toBe(1000);
  });
});

/** One byte of channel data, or of extended data (RFC 4254, section 5.2). */
function oneByte(
  kind: "data" | "extended data",
  channelId: number,
): ChannelDataMessage | ChannelExtendedDataMessage {
  const message =
    kind === "data"
      ? new ChannelDataMessage()
      : new ChannelExtendedDataMessage();
  message.recipientChannel = channelId;
  message.data = Buffer.alloc(1);
  if (message instanceof ChannelExtendedDataMessage) message.dataTypeCode = 1;
  return message;
}

async function sealOneByte(
  { server }: LibraryServer,
  ...message: Parameters<typeof oneByte>
): Promise<Buffer> {
  const writer = new SshDataWriter(Buffer.alloc(32));
  oneByte(...message).write(writer);
  return sealPacket(server, Buffer.from(writer.toBuffer()));
}

/** docs/spec/DEPENDENCY_PINS.md, The internal assumptions. */
describe("what the SSH library leaves to the client", () => {
  test("accepts a channel the server opens where no handler refuses it", async () => {
    const library = await startServer(serveSftp);
    const config = createBrowserSshConfiguration("password");
    const session = new SshClientSession(config);
    disposals.push(() => session.dispose());
    session.onAuthenticating((event) => {
      event.authenticationPromise = Promise.resolve({});
    });
    await session.connect(
      await SshRelayStream.open("wss://relay.example", library.createSocket),
    );
    await session.authenticateServer();
    await session.authenticateClient({ username: "ana", password: "right" });

    expect(await openChannel(library)).toBe("opened");
    expect(channelsHeld(session)).toBeGreaterThan(0);
  });

  test("delivers channel data past the window and in packets over the size it advertises", async () => {
    windowStatic.defaultMaxWindowSize = SMALL_WINDOW;
    const library = await startServer(serveSftp);
    const session = await connect(library);
    const sizes: Array<number> = [];
    session.channel.onDataReceived((data) => sizes.push(data.length));
    const size = 2 * SshChannel.defaultMaxPacketSize;
    for (let sent = 0; sent < 3; sent += 1) {
      const message = new ChannelDataMessage();
      message.recipientChannel = session.channel.channelId;
      message.data = Buffer.alloc(size);
      await library.server.sendMessage(message);
    }
    await vi.waitFor(() => expect(sizes).toEqual([size, size, size]));
    expect(size).toBeGreaterThan(SMALL_WINDOW);
  });

  test("drops an empty packet under AES-GCM, which nothing authenticates, and reads on", async () => {
    const library = await startServer(serveSftp);
    const session = await connect(library);
    const received: Array<string> = [];
    session.channel.onDataReceived((data) => received.push(data.toString()));
    library.socket.receive(new Uint8Array(4));
    await session.channel.send(
      Buffer.from(concat(Uint8Array.of(0, 0, 0, 5, T.init, 0, 0, 0, 3))),
    );
    await vi.waitFor(() =>
      expect(received).toEqual([Buffer.from(versionPacket(3)).toString()]),
    );
    expect(session.channel.isClosed).toBe(false);
  });
});

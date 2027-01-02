import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  ChannelCloseMessage,
  ChannelDataMessage,
  ChannelExtendedDataMessage,
  ChannelOpenMessage,
} from "@microsoft/dev-tunnels-ssh/messages/connectionMessages";
import {
  IgnoreMessage,
  SessionRequestMessage,
  UnimplementedMessage,
} from "@microsoft/dev-tunnels-ssh/messages/transportMessages";
import { SFTP_PUT_PROGRESS_CHUNK_BYTES } from "@alcove/file-sync/transportOperationBounds";
import { SshDataWriter } from "@microsoft/dev-tunnels-ssh/io/sshData";
import { SshProtocol } from "@microsoft/dev-tunnels-ssh/io/sshProtocol";

import {
  BrowserSftpTransport,
  SFTP_TRANSFER_WINDOW,
} from "@psi/transport/browserSsh/browserSftpTransport";
import {
  BrowserSshKeptMessagesLimitError,
  BrowserSshUnreadLimitError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  Buffer,
  SshAlgorithms,
  SshChannel,
  SshChannelOpenFailureReason,
  SshClientSession,
} from "@psi/transport/browserSsh/sshLibrary";
import {
  SSH_KEPT_MESSAGES_LIMIT,
  SSH_PACKETS_OUTSIDE_WINDOW_BYTES,
  createBrowserSshConfiguration,
  largestOneByteDataPacket,
  sshUnreadLimitBytes,
} from "@psi/transport/browserSsh/sshSessionConfiguration";
import {
  connectBrowserSsh,
  provideBufferGlobal,
} from "@psi/transport/browserSsh/browserSshClient";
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
import type { SshSessionConfiguration } from "@psi/transport/browserSsh/sshLibrary";

// The SSH library names the global object as a browser does.
vi.hoisted(() => {
  (globalThis as { self?: unknown }).self = globalThis;
});

/**
 * What the client keeps of what a server sends, against the library's own
 * server session over a fake relay socket: no channel the server opens, no
 * more unread bytes than the limit, no more messages during a key exchange than
 * the limit, and no session past a packet with no message in it.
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

/** A server configuration that offers this cipher and MAC alone. */
function choose(
  cipher: (typeof offered)[number][1],
  mac: (typeof offered)[number][2],
): (config: SshSessionConfiguration) => void {
  return (config) => {
    config.encryptionAlgorithms.splice(0, Infinity, cipher);
    if (mac !== null) config.hmacAlgorithms.splice(0, Infinity, mac);
  };
}

describe("the limit on unread bytes", () => {
  test("is a window full of the largest packets one byte can take, and one packet of the longest", () => {
    expect(WINDOW).toBe(MIB);
    expect(largestOneByteDataPacket()).toBe(338);
    expect(SSH_PACKETS_OUTSIDE_WINDOW_BYTES).toBe(
      (SshProtocol as unknown as { maxPacketLength: number }).maxPacketLength,
    );
    expect(sshUnreadLimitBytes()).toBe(355_467_264);
  });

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
      const library = await startServer(serveSftp, choose(cipher, mac));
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
        choose(encryption.aes256Ctr, hmac.hmacSha512),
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
    // Packets behind the acknowledgements, so that the client does not read as
    // far as the zeros, which are none.
    for (let sent = 0; sent < 200; sent += 1)
      await library.server.sendMessage(new IgnoreMessage());
    // From here on the socket takes one message at a time.
    socket.onSend = (data) => {
      socket.bufferedAmount = Infinity;
      deliver?.(data);
    };
    towardClient.release();
    await vi.waitFor(() => expect(socket.bufferedAmount).toBe(Infinity));
    const started = performance.now();
    const releases = setInterval(() => (socket.bufferedAmount = 0), 50);
    await flood(library, 10 * sshUnreadLimitBytes(), 200);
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
    const dial = vi.fn((options: Parameters<typeof connectBrowserSsh>[0]) =>
      connectBrowserSsh({
        ...options,
        onSigningIn: (value) => {
          options.onSigningIn?.(value);
          signingIn.push(value);
          library.socket.bufferedAmount = Infinity;
        },
        createSocket: library.createSocket,
      }),
    );
    const transport = new BrowserSftpTransport({
      password: "right",
      relayUrl: "wss://relay.example",
      dial,
    });
    disposals.push(() => void transport.end());
    const connecting = failureOf(
      transport.connect({
        username: "ana",
        hostVerifier: (_: Uint8Array, verdict: (ok: boolean) => void) =>
          verdict(true),
      }),
    );
    await vi.waitFor(() => expect(signingIn).toEqual([true]));
    await flood(library, 10 * sshUnreadLimitBytes());
    expect(await connecting).toBeInstanceOf(BrowserSshUnreadLimitError);
    expect(library.socket.closedWith).toBe(1000);
    expect(dial).toHaveBeenCalledTimes(1);
  });
});

describe("the limit on messages kept during a key exchange", () => {
  /** The messages the library holds back, by its private field. */
  const kept = (session: SshClientSession) =>
    (session as unknown as { blockedMessages: Array<unknown> }).blockedMessages
      .length;

  const exchanging = (session: SshClientSession) =>
    (session as unknown as { kexService: { exchanging: boolean } }).kexService
      .exchanging;

  /** Requests the client answers, sent past the server's own key exchange. */
  async function request({ server }: LibraryServer, count: number) {
    for (let sent = 0; sent < count; sent += 1)
      await server.protocol.sendMessage(new SessionRequestMessage("x", true));
  }

  async function startServerExchange({ server }: LibraryServer) {
    const [init] = await server.kexService.startKeyExchange(false);
    await server.protocol.sendMessage(init);
  }

  /** Have the client start an exchange, as it does after 512 MiB. */
  async function startClientExchange(
    { server }: LibraryServer,
    session: SshClientSession,
  ) {
    (
      session.config as unknown as { keyRotationThreshold: number }
    ).keyRotationThreshold = 1;
    await server.protocol.sendMessage(new IgnoreMessage());
  }

  test("is 32 times what a put and a get have in flight, over packets of 32 KiB", async () => {
    expect(SSH_KEPT_MESSAGES_LIMIT).toBe(4_096);
    const sessions = watchSessions();
    const writes: Array<number> = [];
    let channel: SshChannel | undefined;
    const library = await startServer((opened) => {
      channel = opened;
      opened.maxWindowSize = 64 * MIB;
      let unread = Buffer.alloc(0);
      opened.onDataReceived((data) => {
        unread = Buffer.concat([unread, data]);
        opened.adjustWindow(data.length);
        while (unread.length >= 4 + unread.readUInt32BE(0)) {
          const end = 4 + unread.readUInt32BE(0);
          const message = unread.subarray(4, end) as Buffer;
          unread = unread.subarray(end);
          if (message[0] === T.write) writes.push(message.readUInt32BE(1));
          else void opened.send(Buffer.from(sftpReply(message)));
          if (unread.length < 4) return;
        }
      });
    });
    const { transport } = await connectTransport(library);
    const writing = failureOf(
      transport.put(Buffer.alloc(2 * 32 * SFTP_PUT_PROGRESS_CHUNK_BYTES), "/f"),
    );
    await vi.waitFor(() => expect(writes).toHaveLength(SFTP_TRANSFER_WINDOW));

    library.towardServer.hold();
    await startServerExchange(library);
    for (const id of writes) {
      const answer = new ChannelDataMessage();
      answer.recipientChannel = channel!.remoteChannelId;
      answer.data = Buffer.from(statusPacket(id, 0));
      await library.server.protocol.sendMessage(answer);
    }
    await vi.waitFor(() => expect(kept(sessions[0])).toBeGreaterThan(90));
    await settle();
    expect(kept(sessions[0])).toBe(3 * SFTP_TRANSFER_WINDOW);
    expect(SSH_KEPT_MESSAGES_LIMIT).toBe(
      32 * (kept(sessions[0]) + SFTP_TRANSFER_WINDOW),
    );
    await transport.end();
    await writing;
  });

  test.each(["server", "client"] as const)(
    "ends the run past it, with no second dial, where the %s started an exchange the server does not end",
    async (side) => {
      const sessions = watchSessions();
      const library = await startServer(serveSftp);
      const { transport, dials } = await connectTransport(library);
      library.towardServer.hold();
      if (side === "server") await startServerExchange(library);
      else await startClientExchange(library, sessions[0]);
      await vi.waitFor(() => expect(exchanging(sessions[0])).toBe(true));
      const pending = failureOf(transport.exists("/file"));
      await vi.waitFor(() => expect(kept(sessions[0])).toBe(1));
      await request(library, SSH_KEPT_MESSAGES_LIMIT - 1);
      await vi.waitFor(
        () => expect(kept(sessions[0])).toBe(SSH_KEPT_MESSAGES_LIMIT),
        10_000,
      );
      expect(library.socket.closedWith).toBeUndefined();
      await request(library, 1);

      expect(await pending).toBeInstanceOf(BrowserSshKeptMessagesLimitError);
      expect(library.socket.closedWith).toBe(1000);
      expect(kept(sessions[0])).toBe(SSH_KEPT_MESSAGES_LIMIT);
      expect(await failureOf(transport.exists("/file"))).toBeInstanceOf(
        BrowserSshKeptMessagesLimitError,
      );
      expect(transport.endedForGood()).toBe(true);
      expect(dials()).toBe(1);
    },
    30_000,
  );

  test("starts again when an exchange ends", async () => {
    const sessions = watchSessions();
    const library = await startServer(serveSftp);
    const { transport, dials } = await connectTransport(library);
    for (let exchange = 0; exchange < 2; exchange += 1) {
      library.towardServer.hold();
      await startServerExchange(library);
      await request(library, SSH_KEPT_MESSAGES_LIMIT);
      await vi.waitFor(
        () => expect(kept(sessions[0])).toBe(SSH_KEPT_MESSAGES_LIMIT),
        10_000,
      );
      library.towardServer.release();
      await vi.waitFor(() => expect(kept(sessions[0])).toBe(0), 10_000);
    }
    expect(await transport.get("/file", { maxBytes: 100 }).then(String)).toBe(
      String(FILE),
    );
    expect(dials()).toBe(1);
  }, 40_000);

  test("is the failure of a connect whose server goes over it during the sign-in", async () => {
    const library = await startServer(serveSftp);
    const asked = new Promise<void>((resolve) =>
      library.server.onAuthenticating((event) => {
        event.authenticationPromise = new Promise(() => undefined);
        resolve();
      }),
    );
    const connecting = failureOf(connect(library));
    await asked;
    library.towardServer.hold();
    await startServerExchange(library);
    await request(library, SSH_KEPT_MESSAGES_LIMIT + 1);
    expect(await connecting).toBeInstanceOf(BrowserSshKeptMessagesLimitError);
    expect(library.socket.closedWith).toBe(1000);
  }, 30_000);
});

/** A packet that declares a length of zero, as the server would encrypt it,
 * with bytes after it for a MAC. */
async function emptyPacket({ server }: LibraryServer): Promise<Uint8Array> {
  const { cipher, messageSigner } = server.protocol.algorithms;
  return messageSigner.encryptThenMac || messageSigner.authenticatedEncryption
    ? new Uint8Array(4)
    : concat(await cipher.transform(Buffer.alloc(16)), new Uint8Array(100));
}

describe("a packet with no message in it", () => {
  test.each(offered)(
    "that declares a length of zero ends the session: %s",
    async (_name, cipher, mac) => {
      const library = await startServer(serveSftp, choose(cipher, mac));
      const session = await connect(library);
      const closed = new Promise<Error | undefined>((resolve) =>
        session.channel.onClosed(({ error }) => resolve(error)),
      );
      library.socket.receive(await emptyPacket(library));
      expect((await closed)?.message).toMatch(
        /^Invalid (packet length\.|MAC)$/,
      );
      await vi.waitFor(() => expect(library.socket.closedWith).toBe(1000));
    },
  );

  test("is not an answer that a message of the client is unknown, after which the session goes on", async () => {
    const library = await startServer(serveSftp);
    const { transport, dials } = await connectTransport(library);
    const answer = new UnimplementedMessage();
    answer.sequenceNumber = 3;
    await library.server.sendMessage(answer);
    expect(await transport.get("/file", { maxBytes: 100 }).then(String)).toBe(
      String(FILE),
    );
    expect(dials()).toBe(1);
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
  /** The library's own client session, signed in. */
  async function libraryClient(
    library: LibraryServer,
  ): Promise<SshClientSession> {
    const session = new SshClientSession(
      createBrowserSshConfiguration("password"),
    );
    disposals.push(() => session.dispose());
    session.onAuthenticating((event) => {
      event.authenticationPromise = Promise.resolve({});
    });
    await session.connect(
      await SshRelayStream.open("wss://relay.example", library.createSocket),
    );
    await session.authenticateServer();
    await session.authenticateClient({ username: "ana", password: "right" });
    return session;
  }

  test("accepts a channel the server opens where no handler refuses it", async () => {
    const library = await startServer(serveSftp);
    const session = await libraryClient(library);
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

  test.each(offered.slice(0, 3))(
    "reads on past a packet that declares a length of zero, which it does not check: %s",
    async (_name, cipher, mac) => {
      const library = await startServer(serveSftp, choose(cipher, mac));
      const session = await libraryClient(library);
      const { inboundPacketSequence: before } = clientProtocol(session);
      library.socket.receive(await emptyPacket(library));
      await vi.waitFor(() =>
        expect(clientProtocol(session).inboundPacketSequence).toBe(before + 1),
      );
      await settle();
      expect(session.isClosed).toBe(false);
    },
  );

  function clientProtocol(session: SshClientSession) {
    return (
      session as unknown as { protocol: { inboundPacketSequence: number } }
    ).protocol;
  }
});

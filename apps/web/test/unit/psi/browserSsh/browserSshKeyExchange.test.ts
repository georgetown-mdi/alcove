import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ChannelWindowAdjustMessage } from "@microsoft/dev-tunnels-ssh/messages/connectionMessages";
import { SshServerSession } from "@microsoft/dev-tunnels-ssh/sshServerSession";

import {
  BaseStream,
  Buffer,
  SshAlgorithms,
} from "@psi/transport/browserSsh/sshLibrary";
import {
  connectBrowserSsh,
  provideBufferGlobal,
} from "@psi/transport/browserSsh/browserSshClient";
import { BrowserSshHostKeyRefusedError } from "@psi/transport/browserSsh/browserSshErrors";
import { createBrowserSshConfiguration } from "@psi/transport/browserSsh/sshSessionConfiguration";

import {
  CHANNEL_DATA,
  keyExchangesIn,
  logSshSessions,
} from "../../../utils/sshPacketLog";

import { FakeRelaySocket } from "./fakeRelaySocket";

import type {
  BrowserSshConnectOptions,
  BrowserSshSftpSession,
} from "@psi/transport/browserSsh/browserSshClient";
import type { LoggedSshSession } from "../../../utils/sshPacketLog";

// The SSH library names the global object as a browser does.
vi.hoisted(() => {
  (globalThis as { self?: unknown }).self = globalThis;
});

/**
 * Later key exchanges on an open session, against the library's own server
 * session over a fake relay socket. Each direction can be held, so a case
 * decides what each side has sent before the other's message arrives.
 */

/** Messages one way between the two sides, delivered in order, each in its
 * own task, unless held. */
class Direction {
  #held: Array<Uint8Array> | undefined;
  deliver: (data: Uint8Array) => void = () => undefined;

  send(data: Uint8Array): void {
    const copy = new Uint8Array(data);
    if (this.#held !== undefined) this.#held.push(copy);
    else setImmediate(() => this.deliver(copy));
  }

  hold(): void {
    this.#held ??= [];
  }

  release(): void {
    const held = this.#held ?? [];
    this.#held = undefined;
    for (const data of held) this.send(data);
  }
}

class ServerStream extends BaseStream {
  constructor(private readonly towardClient: Direction) {
    super();
  }
  push(data: Uint8Array): void {
    this.onData(Buffer.from(data));
  }
  write(data: Buffer): Promise<void> {
    this.towardClient.send(data);
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.disposed = true;
    return Promise.resolve();
  }
}

/** The library's server session, with the members a case drives. */
type DrivenServer = Pick<SshServerSession, "sendMessage" | "credentials"> & {
  kexService: NonNullable<SshServerSession["kexService"]>;
};

interface Connection {
  server: DrivenServer;
  socket: FakeRelaySocket;
  towardClient: Direction;
  towardServer: Direction;
  /** The channel data the server received, in order. */
  received: Array<string>;
  session: Promise<BrowserSshSftpSession>;
  client: () => LoggedSshSession;
}

const disposals: Array<() => void> = [];

beforeEach(() => provideBufferGlobal());

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.restoreAllMocks();
});

async function connect(
  options: Partial<Pick<BrowserSshConnectOptions, "onHostKey" | "signal">> = {},
): Promise<Connection> {
  const sessions = logSshSessions();
  const socket = new FakeRelaySocket();
  const towardClient = new Direction();
  const towardServer = new Direction();
  const stream = new ServerStream(towardClient);
  const server = new SshServerSession(
    createBrowserSshConfiguration("password"),
  );
  server.credentials.publicKeys = [await newHostKey()];
  server.onAuthenticating((event) => {
    event.authenticationPromise = Promise.resolve({});
  });
  const received: Array<string> = [];
  server.onChannelOpening(({ channel }) => {
    channel.onRequest((event) => (event.isAuthorized = true));
    channel.onDataReceived((data) => {
      received.push(data.toString());
      channel.adjustWindow(data.length);
      void channel.send(Buffer.from(`reply to ${data.toString()}`));
    });
  });
  socket.onSend = (data) => towardServer.send(data);
  towardServer.deliver = (data) => stream.push(data);
  towardClient.deliver = (data) => socket.receive(data);
  void server.connect(stream).catch(() => undefined);
  disposals.push(() => server.dispose());

  const session = connectBrowserSsh({
    relayUrl: "wss://relay.example",
    username: "ana",
    password: "right",
    onHostKey: () => true,
    createSocket: () => {
      setTimeout(() => socket.open());
      return socket;
    },
    ...options,
  });
  session.then(
    (opened) => disposals.push(() => opened.dispose()),
    () => undefined,
  );
  return {
    server: server as unknown as DrivenServer,
    socket,
    towardClient,
    towardServer,
    received,
    session,
    client: () => sessions[0],
  };
}

function newHostKey() {
  return SshAlgorithms.publicKey.ecdsaSha2Nistp384!.generateKeyPair();
}

async function startServerExchange({ server }: Connection): Promise<void> {
  const [kexInit] = await server.kexService.startKeyExchange(false);
  await server.sendMessage(kexInit);
}

/** Send `name` and resolve with the server's reply to it. */
function replyTo(session: BrowserSshSftpSession, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const subscription = session.channel.onDataReceived((data) => {
      session.channel.adjustWindow(data.length);
      if (data.toString() !== `reply to ${name}`) return;
      subscription.dispose();
      resolve();
    });
    session.channel.send(Buffer.from(name)).catch(reject);
  });
}

function sentBy({ packets }: LoggedSshSession): Array<string> {
  return packets
    .filter(({ direction }) => direction === "sent")
    .map(({ name }) => name);
}

const KEY_EXCHANGE_SENT = [
  "KeyExchangeInitMessage",
  "KeyExchangeDhInitMessage",
  "NewKeysMessage",
];

test("joins an exchange the server starts, and channel data waits until it ends", async () => {
  const connection = await connect();
  const session = await connection.session;
  const client = connection.client();
  await replyTo(session, "before");
  const sentBefore = sentBy(client).length;

  await startServerExchange(connection);
  connection.towardClient.hold();
  await vi.waitFor(() =>
    expect(sentBy(client).slice(sentBefore)).toEqual(
      KEY_EXCHANGE_SENT.slice(0, 2),
    ),
  );
  const replies = ["one", "two", "three"].map((name) => replyTo(session, name));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(sentBy(client).slice(sentBefore)).toEqual(
    KEY_EXCHANGE_SENT.slice(0, 2),
  );

  connection.towardClient.release();
  await Promise.all(replies);
  expect(connection.received).toEqual(["before", "one", "two", "three"]);
  expect(sentBy(client).slice(sentBefore, sentBefore + 4)).toEqual([
    ...KEY_EXCHANGE_SENT,
    CHANNEL_DATA,
  ]);
  expect(keyExchangesIn(client.packets)).toEqual({
    completed: 2,
    startedByServer: 1,
    sentDuring: [],
  });
});

test("sends the messages it took before the exchange ahead of its own KEXINIT", async () => {
  const connection = await connect();
  const session = await connection.session;
  const client = connection.client();
  const sentBefore = sentBy(client).length;
  // A full socket holds the first message's write, so the others are still
  // waiting when the server's KEXINIT is read.
  connection.socket.bufferedAmount = Infinity;
  const waiting = Array.from({ length: 200 }, () => {
    const adjust = new ChannelWindowAdjustMessage();
    adjust.recipientChannel = session.channel.remoteChannelId;
    adjust.bytesToAdd = 1;
    return client.session.sendMessage(adjust);
  });
  await startServerExchange(connection);
  await new Promise((resolve) => setTimeout(resolve, 50));
  connection.socket.bufferedAmount = 0;
  await Promise.all(waiting);
  await replyTo(session, "after");
  expect(sentBy(client).slice(sentBefore)).toEqual([
    ...waiting.map(() => "ChannelWindowAdjustMessage"),
    ...KEY_EXCHANGE_SENT,
    CHANNEL_DATA,
  ]);
});

test("continues where both sides start an exchange at once", async () => {
  const connection = await connect();
  const session = await connection.session;
  const client = connection.client();
  await replyTo(session, "before");
  connection.towardClient.hold();
  connection.towardServer.hold();
  // Any packet takes the client past this limit, so its next one starts an
  // exchange.
  const config = client.session.config as unknown as {
    keyRotationThreshold: number;
  };
  const limit = config.keyRotationThreshold;
  config.keyRotationThreshold = 1;
  const replies = [replyTo(session, "one")];
  await vi.waitFor(() =>
    expect(sentBy(client).at(-1)).toBe("KeyExchangeInitMessage"),
  );
  config.keyRotationThreshold = limit;
  await startServerExchange(connection);
  replies.push(replyTo(session, "two"));
  connection.towardServer.release();
  connection.towardClient.release();
  await Promise.all(replies);

  expect(connection.received).toEqual(["before", "one", "two"]);
  expect(keyExchangesIn(client.packets)).toMatchObject({
    completed: 2,
    sentDuring: [],
  });
});

test("joins one exchange after another with data in flight", async () => {
  const connection = await connect();
  const session = await connection.session;
  const names: Array<string> = [];
  for (let round = 0; round < 6; round += 1) {
    const parts = [0, 1, 2].map((part) => `round ${round} part ${part}`);
    names.push(...parts);
    const replies = parts.map((name) => replyTo(session, name));
    await startServerExchange(connection);
    await Promise.all(replies);
    await vi.waitFor(() =>
      expect(keyExchangesIn(connection.client().packets).completed).toBe(
        round + 2,
      ),
    );
  }
  expect(connection.received).toEqual(names);
  expect(keyExchangesIn(connection.client().packets)).toEqual({
    completed: 7,
    startedByServer: 6,
    sentDuring: [],
  });
});

test("a session disposed during an exchange closes and sends nothing more", async () => {
  const connection = await connect();
  const session = await connection.session;
  const client = connection.client();
  const closed = new Promise<void>((resolve) =>
    session.channel.onClosed(() => resolve()),
  );
  await startServerExchange(connection);
  connection.towardClient.hold();
  await vi.waitFor(() =>
    expect(sentBy(client).at(-1)).toBe("KeyExchangeDhInitMessage"),
  );
  const sentBefore = sentBy(client).length;
  await session.channel.send(Buffer.from("never sent"));
  session.dispose();
  await closed;
  connection.towardClient.release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(sentBy(client)).toHaveLength(sentBefore);
  expect(connection.received).toEqual([]);
});

/** A connection whose server starts an exchange under another host key while
 * the caller's answer on the first key is pending. */
async function exchangeDuringHostKeyAnswer(signal?: AbortSignal): Promise<{
  connection: Connection;
  asked: Array<Uint8Array>;
  firstKey: Uint8Array;
  answer: (accepted: boolean) => void;
}> {
  const asked: Array<Uint8Array> = [];
  let answer!: (accepted: boolean) => void;
  const connection = await connect({
    onHostKey: ({ blob }) => {
      asked.push(blob);
      return new Promise((resolve) => (answer = resolve));
    },
    ...(signal !== undefined && { signal }),
  });
  await vi.waitFor(() => expect(asked).toHaveLength(1));
  const { server } = connection;
  const [firstKey] = server.credentials.publicKeys;
  server.credentials.publicKeys = [await newHostKey()];
  await startServerExchange(connection);
  await vi.waitFor(() =>
    expect(connection.client().packets.at(-1)).toEqual({
      direction: "received",
      name: "KeyExchangeInitMessage",
    }),
  );
  return {
    connection,
    asked,
    firstKey: new Uint8Array((await firstKey.getPublicKeyBytes())!),
    answer: (accepted) => answer(accepted),
  };
}

test("joins an exchange only once the first one's host key is accepted", async () => {
  const { connection, asked, firstKey, answer } =
    await exchangeDuringHostKeyAnswer();
  const client = connection.client();
  const sentBefore = sentBy(client).length;
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(sentBy(client)).toHaveLength(sentBefore);

  answer(true);
  const session = await connection.session;
  await replyTo(session, "after");
  expect(asked).toEqual([firstKey]);
  expect(session.hostKey.blob).toEqual(firstKey);
  expect(keyExchangesIn(client.packets)).toEqual({
    completed: 2,
    startedByServer: 1,
    sentDuring: [],
  });
});

test("a refused host key ends the session with a server's exchange waiting", async () => {
  const { connection, answer } = await exchangeDuringHostKeyAnswer();
  const sentBefore = sentBy(connection.client()).length;
  answer(false);
  await expect(connection.session).rejects.toBeInstanceOf(
    BrowserSshHostKeyRefusedError,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(sentBy(connection.client()).slice(sentBefore)).toEqual([
    "DisconnectMessage",
  ]);
});

test("an abort with a server's exchange waiting sends nothing more", async () => {
  const controller = new AbortController();
  const { connection } = await exchangeDuringHostKeyAnswer(controller.signal);
  const sentBefore = sentBy(connection.client()).length;
  const reason = new Error("stopped");
  controller.abort(reason);
  await expect(connection.session).rejects.toBe(reason);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(sentBy(connection.client())).toHaveLength(sentBefore);
});

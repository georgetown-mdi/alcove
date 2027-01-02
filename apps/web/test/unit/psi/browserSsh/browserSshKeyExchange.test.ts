import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  KeyExchangeDhReplyMessage,
  NewKeysMessage,
} from "@microsoft/dev-tunnels-ssh/messages/kexMessages";
import { ChannelWindowAdjustMessage } from "@microsoft/dev-tunnels-ssh/messages/connectionMessages";
import { SshDisconnectReason } from "@microsoft/dev-tunnels-ssh/messages/transportMessages";
import { SshServerSession } from "@microsoft/dev-tunnels-ssh/sshServerSession";

import {
  BaseStream,
  Buffer,
  SshAlgorithms,
} from "@psi/transport/browserSsh/sshLibrary";
import {
  BrowserSshHostKeyRefusedError,
  BrowserSshSignInUnfinishedError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  connectBrowserSsh,
  provideBufferGlobal,
} from "@psi/transport/browserSsh/browserSshClient";
import { createBrowserSshConfiguration } from "@psi/transport/browserSsh/sshSessionConfiguration";

import {
  CHANNEL_DATA,
  keyExchangesIn,
  logSshSessions,
} from "../../../utils/sshPacketLog";

import { FakeRelaySocket } from "./fakeRelaySocket";

import type {
  BrowserSshConnectOptions,
  BrowserSshHostKey,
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

  /** Release what is held as one message. */
  releaseAtOnce(): void {
    const held = this.#held ?? [];
    this.#held = undefined;
    this.send(Buffer.concat(held));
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
type DrivenServer = Pick<
  SshServerSession,
  "sendMessage" | "credentials" | "close" | "algorithms" | "onAuthenticating"
> & {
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
  /** What the client said of its sign-in, in order. */
  signingIn: Array<boolean>;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let settle!: Omit<Deferred<T>, "promise">;
  const promise = new Promise<T>((resolve, reject) => {
    settle = { resolve, reject };
  });
  return { promise, ...settle };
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

  const signingIn: Array<boolean> = [];
  const session = connectBrowserSsh({
    relayUrl: "wss://relay.example",
    username: "ana",
    password: "right",
    onHostKey: () => true,
    onSigningIn: (value) => signingIn.push(value),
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
    signingIn,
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

/** What the client sends from connecting until its first sign-in message. */
const SENT_BEFORE_SIGN_IN = [
  ...KEY_EXCHANGE_SENT,
  "ExtensionInfoMessage",
  ...KEY_EXCHANGE_SENT,
];

/** How far the server's exchange has come when the caller answers. */
const exchangeProgress = {
  "its KEXINIT is on the way": 4,
  "the client has joined it": 6,
  "it has ended": 7,
};
type ExchangeProgress = keyof typeof exchangeProgress;

/**
 * A connection whose server starts an exchange under a host key of another
 * type while the caller's answer on the first one is pending, held at
 * `progress` by what the client has sent.
 */
async function exchangeBeforeAnswer(
  progress: ExchangeProgress,
  signal?: AbortSignal,
): Promise<{
  connection: Connection;
  asked: Array<BrowserSshHostKey>;
  firstKey: BrowserSshHostKey;
  answer: Deferred<boolean>;
}> {
  const asked: Array<BrowserSshHostKey> = [];
  const answer = deferred<boolean>();
  const connection = await connect({
    onHostKey: (hostKey) => {
      asked.push(hostKey);
      return answer.promise;
    },
    ...(signal !== undefined && { signal }),
  });
  const { server, towardClient, towardServer } = connection;
  await vi.waitFor(() => expect(asked).toHaveLength(1));
  const firstKey = await hostKeyOf(server);
  server.credentials.publicKeys = [await otherHostKey()];
  if (progress === "its KEXINIT is on the way") towardClient.hold();
  if (progress === "the client has joined it") towardServer.hold();
  await startServerExchange(connection);
  await vi.waitFor(() =>
    expect(sentBy(connection.client())).toHaveLength(
      exchangeProgress[progress],
    ),
  );
  return { connection, asked, firstKey, answer };
}

function otherHostKey() {
  return SshAlgorithms.publicKey.ecdsaSha2Nistp521!.generateKeyPair();
}

async function hostKeyOf(server: DrivenServer): Promise<BrowserSshHostKey> {
  const [key] = server.credentials.publicKeys;
  return {
    algorithm: key.keyAlgorithmName,
    blob: new Uint8Array((await key.getPublicKeyBytes())!),
  };
}

/** What the client sent that no session sends ahead of its sign-in. */
function notPartOfTheExchanges(client: LoggedSshSession): Array<string> {
  return sentBy(client).filter((name) => !SENT_BEFORE_SIGN_IN.includes(name));
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

const progresses = Object.keys(exchangeProgress) as Array<ExchangeProgress>;

test.each(progresses)(
  "asks about the first host key alone, and signs in only on a yes, where the server starts an exchange under another and %s",
  async (progress) => {
    const { connection, asked, firstKey, answer } =
      await exchangeBeforeAnswer(progress);
    const client = connection.client();
    await settle();
    const sentBeforeAnswer = sentBy(client);
    expect(sentBeforeAnswer).toEqual(
      SENT_BEFORE_SIGN_IN.slice(0, exchangeProgress[progress]),
    );

    answer.resolve(true);
    await settle();
    connection.towardServer.release();
    connection.towardClient.release();
    const session = await connection.session;
    await replyTo(session, "after");
    expect(asked).toEqual([firstKey]);
    expect(session.hostKey).toEqual(firstKey);
    expect(keyExchangesIn(client.packets)).toEqual({
      completed: 2,
      startedByServer: 1,
      sentDuring: [],
    });
  },
);

test.each(
  progresses.flatMap((progress) =>
    (["a no", "an error"] as const).map((answered) => ({ progress, answered })),
  ),
)(
  "signs in nowhere on $answered where the server has started another exchange and $progress",
  async ({ progress, answered }) => {
    const { connection, asked, firstKey, answer } =
      await exchangeBeforeAnswer(progress);
    const failure = new Error("could not ask");
    if (answered === "a no") answer.resolve(false);
    else answer.reject(failure);
    const rejected = expect(connection.session).rejects;
    if (answered === "a no")
      await rejected.toBeInstanceOf(BrowserSshHostKeyRefusedError);
    else await rejected.toBe(failure);
    connection.towardServer.release();
    connection.towardClient.release();
    await settle();
    expect(asked).toEqual([firstKey]);
    expect(notPartOfTheExchanges(connection.client())).toEqual(
      answered === "a no" ? ["DisconnectMessage"] : [],
    );
  },
);

test("asks about the first host key where the server's exchange ends before its bytes are read", async () => {
  const exportKey = crypto.subtle.exportKey.bind(crypto.subtle);
  const held = deferred<void>();
  const asked: Array<BrowserSshHostKey> = [];
  const connection = await connect({
    onHostKey: (hostKey) => {
      asked.push(hostKey);
      return true;
    },
  });
  const { server } = connection;
  const firstKey = await hostKeyOf(server);
  // The client exports the first key's bytes, and only those, once its first
  // exchange has ended.
  let exportsHeld = 0;
  vi.spyOn(crypto.subtle, "exportKey").mockImplementation(
    async (...args: Parameters<typeof exportKey>) => {
      if (connection.client().session.algorithms && exportsHeld++ === 0)
        await held.promise;
      return exportKey(...args);
    },
  );
  await vi.waitFor(() => expect(exportsHeld).toBe(1));
  server.credentials.publicKeys = [await otherHostKey()];
  await startServerExchange(connection);
  await vi.waitFor(() =>
    expect(keyExchangesIn(connection.client().packets).completed).toBe(2),
  );
  expect(asked).toEqual([]);
  held.resolve();
  const session = await connection.session;
  expect(asked).toEqual([firstKey]);
  expect(session.hostKey).toEqual(firstKey);
});

/** A reply that shows another host key with that key's signature over other
 * data than the exchange. */
async function unprovenReply(): Promise<KeyExchangeDhReplyMessage> {
  const algorithm = SshAlgorithms.publicKey.ecdsaSha2Nistp521!;
  const key = await otherHostKey();
  const reply = new KeyExchangeDhReplyMessage();
  reply.hostKey = Buffer.from((await key.getPublicKeyBytes())!);
  reply.f = await SshAlgorithms.keyExchange
    .ecdhNistp256Sha256!.createKeyExchange()
    .startKeyExchange();
  reply.signature = algorithm.createSignatureData(
    await algorithm.createSigner(key).sign(Buffer.from("other data")),
  );
  return reply;
}

test.each(["at once", "after the session ended"])(
  "asks about the first host key alone where an unproven one comes right behind its exchange, and a yes %s signs in under the first or not at all",
  async (answered) => {
    const asked: Array<BrowserSshHostKey> = [];
    const answer = deferred<boolean>();
    if (answered === "at once") answer.resolve(true);
    const connection = await connect({
      onHostKey: (hostKey) => {
        asked.push(hostKey);
        return answer.promise;
      },
    });
    const { server, towardClient } = connection;
    // Everything from the server's first NEWKEYS on reaches the client at once.
    const send = server.sendMessage.bind(server);
    server.sendMessage = (message, ...rest) => {
      if (message instanceof NewKeysMessage) towardClient.hold();
      return send(message, ...rest);
    };
    await vi.waitFor(() => expect(server.algorithms).toBeTruthy());
    server.sendMessage = send;
    await startServerExchange(connection);
    await server.sendMessage(await unprovenReply());
    towardClient.releaseAtOnce();

    const client = connection.client();
    await vi.waitFor(() => expect(client.session.isClosed).toBe(true));
    answer.resolve(true);
    await expect(connection.session).rejects.toThrow();
    await settle();
    expect(asked).toEqual([await hostKeyOf(server)]);
    const joined = sentBy(client).lastIndexOf("KeyExchangeInitMessage");
    expect(joined).toBeGreaterThan(0);
    expect(sentBy(client).slice(joined)).toEqual([
      ...KEY_EXCHANGE_SENT.slice(0, 2),
      "DisconnectMessage",
    ]);
    if (answered !== "at once")
      expect(notPartOfTheExchanges(client)).toEqual(["DisconnectMessage"]);
  },
);

/** A connection whose caller said yes during an exchange the server started,
 * so the library keeps the sign-in until the exchange ends. */
async function signInKeptByExchange(): Promise<Connection> {
  const { connection, answer } = await exchangeBeforeAnswer(
    "the client has joined it",
  );
  const { session } = connection.client();
  answer.resolve(true);
  await vi.waitFor(() =>
    expect(
      (
        session as unknown as { blockedMessages: Array<object> }
      ).blockedMessages.map(({ constructor }) => constructor.name),
    ).toEqual(["ServiceRequestMessage", "PasswordRequestMessage"]),
  );
  return connection;
}

function failureOf({ session }: Connection): Promise<unknown> {
  return session.then(
    () => undefined,
    (error: unknown) => error,
  );
}

test("a sign-in kept by an exchange whose host key is not proved is not sent, and the failure is the library's", async () => {
  const connection = await signInKeptByExchange();
  await connection.server.sendMessage(await unprovenReply());
  expect(await failureOf(connection)).toMatchObject({
    message: "Server public key verification failed.",
  });
  await settle();
  expect(notPartOfTheExchanges(connection.client())).toEqual([
    "DisconnectMessage",
  ]);
  expect(connection.signingIn).toEqual([]);
});

const serverEndings = {
  disconnects: ({ server }: Connection) =>
    void server.close(SshDisconnectReason.byApplication, "the server's text"),
  "has its relay socket closed": ({ socket }: Connection) =>
    socket.remoteClose(1000),
  "is lost": ({ socket }: Connection) => socket.remoteClose(1006),
};
const endings = Object.keys(serverEndings) as Array<keyof typeof serverEndings>;
const endingMessages: Record<keyof typeof serverEndings, string> = {
  disconnects: "The SFTP server closed the connection.",
  "has its relay socket closed": "The SFTP server closed the connection.",
  "is lost": "The SFTP relay closed the connection (code 1006).",
};

test.each(endings)(
  "a sign-in kept by an exchange is not reported as one where the server %s before the exchange ends",
  async (ending) => {
    const connection = await signInKeptByExchange();
    serverEndings[ending](connection);
    const failure = await failureOf(connection);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(BrowserSshSignInUnfinishedError);
    expect((failure as Error).message).toBe(endingMessages[ending]);
    await settle();
    expect(notPartOfTheExchanges(connection.client())).toEqual(
      ending === "disconnects" ? ["DisconnectMessage"] : [],
    );
    expect(connection.signingIn).toEqual([]);
  },
);

test.each(endings)(
  "a sign-in sent once the exchange that kept it has ended did not finish where the server %s",
  async (ending) => {
    const connection = await signInKeptByExchange();
    connection.server.onAuthenticating((event) => {
      event.authenticationPromise = new Promise(() => undefined);
    });
    connection.towardServer.release();
    await vi.waitFor(() => expect(connection.signingIn).toEqual([true]));
    await settle();
    serverEndings[ending](connection);
    const failure = await failureOf(connection);
    expect(failure).toBeInstanceOf(BrowserSshSignInUnfinishedError);
    expect(failure).toMatchObject({ serverEnded: ending !== "is lost" });
    expect(notPartOfTheExchanges(connection.client()).slice(0, 2)).toEqual([
      "ServiceRequestMessage",
      "PasswordRequestMessage",
    ]);
  },
);

test.each(
  progresses
    .filter((progress) => progress !== "its KEXINIT is on the way")
    .flatMap((progress) => endings.map((ending) => ({ progress, ending }))),
)(
  "the session closes with the answer on the host key pending where the server $ending behind an exchange it started and $progress",
  async ({ progress, ending }) => {
    const { connection, answer } = await exchangeBeforeAnswer(progress);
    const client = connection.client();
    const sentBefore = sentBy(client).length;
    serverEndings[ending](connection);
    await vi.waitFor(() => expect(client.session.isClosed).toBe(true));
    answer.resolve(true);
    const failure = await failureOf(connection);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(BrowserSshSignInUnfinishedError);
    await settle();
    expect(sentBy(client).slice(sentBefore)).toEqual(
      ending === "disconnects" ? ["DisconnectMessage"] : [],
    );
  },
);

test.each(progresses)(
  "an abort with the answer pending sends nothing more where the server has started an exchange and %s",
  async (progress) => {
    const controller = new AbortController();
    const { connection } = await exchangeBeforeAnswer(
      progress,
      controller.signal,
    );
    const sentBefore = sentBy(connection.client()).length;
    const reason = new Error("stopped");
    controller.abort(reason);
    await expect(connection.session).rejects.toBe(reason);
    connection.towardServer.release();
    connection.towardClient.release();
    await settle();
    expect(sentBy(connection.client())).toHaveLength(sentBefore);
  },
);

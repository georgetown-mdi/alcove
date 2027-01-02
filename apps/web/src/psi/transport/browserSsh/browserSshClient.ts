import { untilAborted } from "@psi/untilAborted";

import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshConnectionsRefusedError,
  BrowserSshHostKeyRefusedError,
  BrowserSshKeptMessagesLimitError,
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
  BrowserSshServerExcessError,
  BrowserSshSignInUnfinishedError,
  BrowserSshSubsystemRefusedError,
  noCommonAlgorithmError,
} from "./browserSshErrors";
import {
  Buffer,
  CommandRequestMessage,
  ObjectDisposedError,
  SshAuthenticationType,
  SshChannelOpenFailureReason,
  SshClientSession,
  UnimplementedMessage,
} from "./sshLibrary";
import {
  SSH_KEPT_MESSAGES_LIMIT,
  createBrowserSshConfiguration,
} from "./sshSessionConfiguration";
import { KeyFileKeyPair } from "./keyFileKeyPair";
import { SshRelayStream } from "./sshRelayStream";

import type { SshChannel, SshSessionConfiguration } from "./sshLibrary";
import type { BrowserSshSignInKey } from "./browserSshErrors";
import type { NonExtractableEcdsaP256KeyPair } from "./nonExtractableEcdsaKey";
import type { RelaySocket } from "./sshRelayStream";

/** The server's host key as it arrived, before any credential is sent. */
export interface BrowserSshHostKey {
  /** The negotiated host-key algorithm, e.g. `ssh-ed25519`. */
  algorithm: string;
  /** The SSH wire-format public-key blob the server sent. */
  blob: Uint8Array<ArrayBuffer>;
}

/**
 * What a person gives to sign in with: the key read from their own key file
 * (./sshKeyFile.ts), which is not extractable, or their password. The transport
 * holds it for one run and writes it nowhere.
 */
export type PersonSshCredential =
  | { key: KeyFileKeyPair; password?: undefined }
  | { password: string; key?: undefined };

/** What the client signs in with: what the person gave, or a non-extractable
 * key an earlier build made in this browser for a saved exchange. */
export type BrowserSshCredential =
  | PersonSshCredential
  | { key: NonExtractableEcdsaP256KeyPair; password?: undefined };

/** What `credential` is, as the sign-in errors name it. */
export function signInCredentialKind(
  credential: BrowserSshCredential,
): "password" | BrowserSshSignInKey {
  if (credential.key === undefined) return "password";
  return credential.key instanceof KeyFileKeyPair ? "key-file" : "key";
}

/** What {@link connectBrowserSsh} needs. */
export type BrowserSshConnectOptions = BrowserSshCredential & {
  /** The SFTP relay's `ws:` or `wss:` url. */
  relayUrl: string;
  username: string;
  /**
   * Decides whether to continue with this server. Called once, after the key
   * exchange has verified the server holds the key and before the client
   * signs anything; resolving `false` ends the session.
   */
  onHostKey: (hostKey: BrowserSshHostKey) => boolean | Promise<boolean>;
  /** Called with `true` as the sign-in request goes out, and with `false` once
   * the server has answered it. */
  onSigningIn?: (signingIn: boolean) => void;
  /**
   * Stops the connection at any step, `onHostKey` included: it closes the relay
   * socket and rejects with the signal's reason, and nothing more reaches the
   * server. The SSH library's own pending steps are not cancelled, but their
   * rejections are handled here; once client authentication has begun the
   * library can still sign with the client key, though the signature is never
   * sent. It has no effect once the session is returned; close that with its
   * own `close`.
   */
  signal?: AbortSignal;
  /** @internal */
  createSocket?: (url: string) => RelaySocket;
};

/**
 * A host-key verifier in the shape the file-sync connection installs as
 * `hostVerifier`: its pin check, its no-pin refusal, or its first-use capture
 * (docs/spec/SFTP_CONNECTION.md, SFTP host-key verification).
 */
export type BrowserSshHostVerifier = (
  keyBlob: Uint8Array,
  verdict: (permitted: boolean) => void,
) => void;

/**
 * The `onHostKey` that asks `verify` about the server's key, so the session
 * continues only on its verdict. A verifier that throws, or returns a promise
 * that rejects, refuses the key.
 */
export function onHostKeyFromVerifier(
  verify: BrowserSshHostVerifier,
): BrowserSshConnectOptions["onHostKey"] {
  return (hostKey) =>
    new Promise<boolean>((resolve) => {
      try {
        const returned: unknown = verify(hostKey.blob, resolve);
        if (
          typeof (returned as PromiseLike<unknown> | undefined)?.then ===
          "function"
        )
          (returned as PromiseLike<unknown>).then(undefined, () =>
            resolve(false),
          );
      } catch {
        resolve(false);
      }
    });
}

/** An authenticated session with the `sftp` subsystem started on a channel. */
export interface BrowserSshSftpSession {
  /** The channel the SFTP protocol runs over. */
  channel: SshChannel;
  hostKey: BrowserSshHostKey;
  /** Close the channel, the session and the relay socket. */
  close: () => Promise<void>;
  /** Close the session and the relay socket at once, without waiting on the server. */
  dispose: () => void;
}

/**
 * Give the page a global `Buffer` if it has none. The SSH library reads one,
 * unimported, in its key exchange, channel and authentication code
 * (`algorithms/web/jsonWebKeyFormatter.js`, `sshChannel.js`,
 * `services/authenticationService.js`); it is the same `buffer` the library
 * imports elsewhere.
 *
 * @internal exported for testing
 */
export function provideBufferGlobal(): void {
  const scope = globalThis as { Buffer?: unknown };
  if (scope.Buffer === undefined) scope.Buffer = Buffer;
}

/**
 * Start the session's connect and handle its pending version read. The
 * library sets `versionExchangePromise` before `connect` first yields and
 * awaits it only once the key exchange starts, so a connect that fails or is
 * disposed before then leaves it rejecting with nothing handling it
 * (docs/spec/DEPENDENCY_PINS.md, Abort and the library's pending steps).
 * `onSignInSent` is called as each sign-in request goes out, read at the
 * library's protocol object: a request the library kept during a key exchange
 * goes there without the session's `sendMessage`.
 */
function connectSession(
  session: SshClientSession,
  stream: SshRelayStream,
  onSignInSent: () => void,
): Promise<void> {
  const connecting = session.connect(stream);
  const { versionExchangePromise, protocol } = session as unknown as {
    versionExchangePromise?: Promise<unknown>;
    protocol: Pick<SshClientSession, "sendMessage">;
  };
  versionExchangePromise?.catch(() => {});
  const send = protocol.sendMessage.bind(protocol);
  protocol.sendMessage = (...args) => {
    // Called before the send: one that fails part way may have reached the
    // server.
    if (args[0].messageType === USERAUTH_REQUEST_MESSAGE_TYPE) onSignInSent();
    return send(...args);
  };
  return connecting;
}

/** Close `channel` on this side alone: its `onClosed` fires with `error`, and
 * nothing is sent. The library declares no such form of `close`. */
function closeChannelLocally(channel: SshChannel, error: Error): void {
  (channel as unknown as { close: (error: Error) => void }).close(error);
}

/** How long a failed sign-in waits for the close event of a relay socket that
 * is already closing, which says who ended the connection. */
const RELAY_CLOSE_SETTLE_MS = 2_000;

/** SSH_MSG_DISCONNECT (RFC 4253, section 11.1). */
const DISCONNECT_MESSAGE_TYPE = 1;
/** SSH_MSG_KEXINIT (RFC 4253, section 7.1). */
const KEXINIT_MESSAGE_TYPE = 20;
/** SSH_MSG_NEWKEYS (RFC 4253, section 7.3). */
const NEWKEYS_MESSAGE_TYPE = 21;
/** SSH_MSG_USERAUTH_REQUEST (RFC 4252, section 5). */
const USERAUTH_REQUEST_MESSAGE_TYPE = 50;
/** SSH_MSG_USERAUTH_FAILURE (RFC 4252, section 5.1). */
const USERAUTH_FAILURE_MESSAGE_TYPE = 51;

/** Whether the library keeps a message of this type back while a key exchange is
 * under way: RFC 4253, section 7.1, allows types 1 to 4 and 20 to 49 then. */
function keptDuringKeyExchange(messageType: number): boolean {
  return messageType > 4 && (messageType < 20 || messageType > 49);
}

/** Whether the library made `message` of a packet with no message in it, such
 * as one that declares a length of zero, whose MAC it does not check. The
 * library sets the type it read, here none, on that message alone: one that
 * the server sent has no such field. */
function isOfEmptyPacket(message: object): boolean {
  return (
    message instanceof UnimplementedMessage &&
    "unimplementedMessageType" in message &&
    message.unimplementedMessageType === undefined
  );
}

/**
 * A client session that keeps what an error cannot say: the sign-in methods the
 * server's last authentication failure named, which tell a refused password
 * from a server that takes none; and whether the server disconnected. It also
 * joins a later key exchange that the server starts (RFC 4253, section 9),
 * calls `endOverLimit` where it would keep back more messages in one exchange
 * than the limit, and ends on a packet with no message in it.
 */
class BrowserSshClientSession extends SshClientSession {
  methodsServerOffered: ReadonlyArray<string> | undefined;
  serverDisconnected = false;
  #messagesKept = 0;

  constructor(
    config: SshSessionConfiguration,
    private readonly endOverLimit: (error: Error) => void,
  ) {
    super(config);
  }

  override sendMessage(
    ...args: Parameters<SshClientSession["sendMessage"]>
  ): ReturnType<SshClientSession["sendMessage"]> {
    if (
      this.kexService?.exchanging === true &&
      keptDuringKeyExchange(args[0].messageType)
    ) {
      this.#messagesKept += 1;
      if (this.#messagesKept > SSH_KEPT_MESSAGES_LIMIT) {
        const error = new BrowserSshKeptMessagesLimitError(
          SSH_KEPT_MESSAGES_LIMIT,
        );
        this.endOverLimit(error);
        return Promise.reject(error);
      }
    }
    return super.sendMessage(...args);
  }

  protected override handleMessage(
    ...args: Parameters<SshClientSession["handleMessage"]>
  ): ReturnType<SshClientSession["handleMessage"]> {
    const [message] = args;
    // The library closes the session on a throw.
    if (isOfEmptyPacket(message)) throw new Error("Invalid packet length.");
    // The server's NEWKEYS ends the exchange.
    if (message.messageType === NEWKEYS_MESSAGE_TYPE) this.#messagesKept = 0;
    if (message.messageType === DISCONNECT_MESSAGE_TYPE)
      this.serverDisconnected = true;
    if (message.messageType === USERAUTH_FAILURE_MESSAGE_TYPE)
      this.methodsServerOffered = (
        message as { methodNames?: ReadonlyArray<string> }
      ).methodNames;
    // The session has algorithms once its first key exchange is done.
    if (message.messageType === KEXINIT_MESSAGE_TYPE && this.algorithms)
      return this.#joinKeyExchange().then(() => super.handleMessage(...args));
    return super.handleMessage(...args);
  }

  /**
   * Start this side of a later key exchange unless it is under way, since the
   * library handles the server's KEXINIT only then. The KEXINIT goes through
   * `sendMessage`, behind the messages it already took; the library keeps
   * later ones until the exchange ends.
   */
  async #joinKeyExchange(): Promise<void> {
    if (this.kexService === null || this.kexService.exchanging) return;
    const [kexInit] = await this.kexService.startKeyExchange(false);
    await this.sendMessage(kexInit);
  }
}

/**
 * Authenticate with the library's callback form, whose returned promise is
 * the send of the request: the promise form starts that send without
 * awaiting it, so a send on a session disposed mid-signature rejects with
 * nothing handling it.
 */
function authenticateClient(
  session: SshClientSession,
  username: string,
  credential: BrowserSshCredential,
): Promise<boolean> {
  const credentials =
    credential.key === undefined
      ? { username, password: credential.password }
      : { username, publicKeys: [credential.key] };
  return new Promise<boolean>((resolve, reject) => {
    session
      .authenticateClient(credentials, (error, result) => {
        if (error === undefined) resolve(result === true);
        else reject(error);
      })
      .catch(reject);
  });
}

/** The error for a sign-in the server refused. */
function signInRefusal(
  session: BrowserSshClientSession,
  username: string,
  credential: BrowserSshCredential,
): Error {
  const kind = signInCredentialKind(credential);
  if (kind !== "password")
    return new BrowserSshAuthenticationRefusedError(
      username,
      kind,
      credential.key instanceof KeyFileKeyPair && credential.key.kind === "rsa",
    );
  return session.methodsServerOffered?.includes("password") === false
    ? new BrowserSshPasswordNotOfferedError(username)
    : new BrowserSshPasswordRefusedError(username);
}

/**
 * Connect to an SFTP server through the SFTP relay, check its host key with
 * the caller, sign in with the non-extractable key or the password, and start
 * the `sftp` subsystem. Rejects with a named error from ./browserSshErrors.ts
 * when the server offers no algorithm in common, the host key or the sign-in
 * is refused, the connection ends during the sign-in, the subsystem is
 * refused, the server refuses the connection in place of identifying itself,
 * the server sends too much, or the relay closes, and with the
 * signal's reason when `options.signal` aborts first. A server that sends
 * too much once the session is returned closes the returned channel with a
 * `BrowserSshServerExcessError`. A channel the server opens is refused, and
 * one it opens before the sign-in starts ends the connection.
 */
export async function connectBrowserSsh(
  options: BrowserSshConnectOptions,
): Promise<BrowserSshSftpSession> {
  const { signal } = options;
  signal?.throwIfAborted();
  provideBufferGlobal();
  const stream = await SshRelayStream.open(
    options.relayUrl,
    options.createSocket,
    signal,
  );
  const session = new BrowserSshClientSession(
    createBrowserSshConfiguration(
      options.key === undefined ? "password" : "publickey",
    ),
    (error) => void stream.close(error),
  );
  let hostKey: BrowserSshHostKey | undefined;
  let signingIn = false as boolean;
  const setSigningIn = (value: boolean) => {
    signingIn = value;
    options.onSigningIn?.(value);
  };
  session.onAuthenticating((event) => {
    if (event.authenticationType !== SshAuthenticationType.serverPublicKey)
      return;
    event.authenticationPromise = (async () => {
      // Read before the wait: a later key exchange can name another one.
      const algorithm = session.algorithms?.publicKeyAlgorithmName;
      const blob = await event.publicKey?.getPublicKeyBytes();
      if (blob === null || blob === undefined || algorithm === undefined)
        return null;
      hostKey = { algorithm, blob: new Uint8Array(blob) };
      return (await options.onHostKey(hostKey)) ? {} : null;
    })();
  });

  session.onChannelOpening((event) => {
    if (!event.isRemoteRequest) return;
    event.failureReason =
      SshChannelOpenFailureReason.administrativelyProhibited;
    // The library disposes of a channel it refused, which also sends a close
    // for it unless the channel is closed already; this form sends nothing.
    closeChannelLocally(event.channel, new Error("The channel was refused."));
  });

  let channel = undefined as SshChannel | undefined;
  const overLimit = new AbortController();
  stream.closed(({ error }) => {
    if (!(error instanceof BrowserSshServerExcessError)) return;
    overLimit.abort(error);
    if (channel !== undefined) closeChannelLocally(channel, error);
    session.dispose();
  });
  const stop =
    signal === undefined
      ? overLimit.signal
      : AbortSignal.any([signal, overLimit.signal]);

  let closedBy = null as Error | null;
  session.onClosed(({ error }) => {
    // The library's error holds the server's own text after a disconnect, and
    // does not say who closed after a 1000 of the relay.
    closedBy ??=
      session.serverDisconnected || stream.targetEnded
        ? new Error("The SFTP server closed the connection.")
        : error;
  });

  let refusal: Error | undefined;
  const establish = async (): Promise<{
    sftpChannel: SshChannel;
    acceptedHostKey: BrowserSshHostKey;
  }> => {
    // After an abort, or a server that sent too much, the session is
    // disposed, and a step called on it raises an error nothing awaits, so
    // each step first checks the signal.
    await connectSession(session, stream, () => setSigningIn(true));
    stop.throwIfAborted();
    const serverAccepted = await session.authenticateServer();
    stop.throwIfAborted();
    if (!serverAccepted || hostKey === undefined)
      throw new BrowserSshHostKeyRefusedError();
    const acceptedHostKey = hostKey;
    const authenticated = await authenticateClient(
      session,
      options.username,
      options,
    );
    stop.throwIfAborted();
    setSigningIn(false);
    if (!authenticated) {
      refusal = signInRefusal(session, options.username, options);
      throw refusal;
    }
    const sftpChannel = await session.openChannel("session");
    channel = sftpChannel;
    stop.throwIfAborted();
    const request = new CommandRequestMessage();
    request.requestType = "subsystem";
    request.command = "sftp";
    request.wantReply = true;
    const subsystemStarted = await sftpChannel.request(request);
    stop.throwIfAborted();
    if (!subsystemStarted) throw new BrowserSshSubsystemRefusedError();
    return { sftpChannel, acceptedHostKey };
  };

  let sftpChannel: SshChannel;
  let acceptedHostKey: BrowserSshHostKey;
  try {
    ({ sftpChannel, acceptedHostKey } = await untilAborted(establish(), stop));
  } catch (raised) {
    // A step on a session that has closed says only that it is disposed.
    const error =
      raised instanceof ObjectDisposedError ? (closedBy ?? raised) : raised;
    // A write to a socket the relay is closing fails before the close event.
    if (signingIn && !session.serverDisconnected && signal?.aborted !== true)
      await untilAborted(
        stream.relayCloseSettled(RELAY_CLOSE_SETTLE_MS),
        signal,
      ).catch(() => undefined);
    const serverEnded = session.serverDisconnected || stream.targetEnded;
    session.dispose();
    stream.dispose();
    if (signal?.aborted) throw signal.reason as Error;
    if (overLimit.signal.aborted) throw overLimit.signal.reason as Error;
    // Ahead of the relay's close: the server's reset after the line reaches
    // the page as a failed target.
    if (stream.connectionsRefused)
      throw new BrowserSshConnectionsRefusedError({ cause: error });
    if (signingIn)
      throw new BrowserSshSignInUnfinishedError(
        options.username,
        signInCredentialKind(options),
        { serverEnded, cause: stream.endError ?? error },
      );
    // What the server answered goes ahead of a relay close that came after it.
    // A refused subsystem does not: the library reads one into any close.
    throw (
      refusal ?? noCommonAlgorithmError(error) ?? stream.closeError ?? error
    );
  }

  return {
    channel: sftpChannel,
    hostKey: acceptedHostKey,
    async close() {
      try {
        await sftpChannel.close();
      } catch {
        // The session may already be closed; closing it below ends the channel.
      }
      session.dispose();
      stream.dispose();
    },
    dispose() {
      session.dispose();
      stream.dispose();
    },
  };
}

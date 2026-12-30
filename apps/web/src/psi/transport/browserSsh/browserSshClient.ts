import { untilAborted } from "@psi/untilAborted";

import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshConnectionsRefusedError,
  BrowserSshHostKeyRefusedError,
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
  BrowserSshSignInUnfinishedError,
  BrowserSshSubsystemRefusedError,
  noCommonAlgorithmError,
} from "./browserSshErrors";
import {
  Buffer,
  CommandRequestMessage,
  SshAuthenticationType,
  SshClientSession,
  SshProtocolExtensionNames,
} from "./sshLibrary";
import { KEY_FILE_KINDS, KeyFileKeyPair, RSA_SHA256 } from "./keyFileKeyPair";
import {
  createBrowserSshConfiguration,
  signInWithRsaSha256,
} from "./sshSessionConfiguration";
import { SshRelayStream } from "./sshRelayStream";

import type { BrowserSshSignInKey } from "./browserSshErrors";
import type { NonExtractableEcdsaP256KeyPair } from "./nonExtractableEcdsaKey";
import type { RelaySocket } from "./sshRelayStream";
import type { SshChannel } from "./sshLibrary";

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
  /** Called with `true` just before the credential is offered, and with
   * `false` once the server has answered it. */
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
 */
function connectSession(
  session: SshClientSession,
  stream: SshRelayStream,
): Promise<void> {
  const connecting = session.connect(stream);
  (
    session as unknown as { versionExchangePromise?: Promise<unknown> }
  ).versionExchangePromise?.catch(() => {});
  return connecting;
}

/** How long a failed sign-in waits for the close event of a relay socket that
 * is already closing, which says who ended the connection. */
const RELAY_CLOSE_SETTLE_MS = 2_000;

/** SSH_MSG_DISCONNECT (RFC 4253, section 11.1). */
const DISCONNECT_MESSAGE_TYPE = 1;
/** SSH_MSG_USERAUTH_REQUEST (RFC 4252, section 5). */
const USERAUTH_REQUEST_MESSAGE_TYPE = 50;
/** SSH_MSG_USERAUTH_FAILURE (RFC 4252, section 5.1). */
const USERAUTH_FAILURE_MESSAGE_TYPE = 51;

/**
 * A client session that keeps what an error cannot say: the sign-in methods the
 * server's last authentication failure named, which tell a refused password
 * from a server that takes none; whether the server disconnected; and whether
 * a sign-in request was sent.
 */
class BrowserSshClientSession extends SshClientSession {
  methodsServerOffered: ReadonlyArray<string> | undefined;
  serverDisconnected = false;
  signInSent = false;

  override sendMessage(
    ...args: Parameters<SshClientSession["sendMessage"]>
  ): ReturnType<SshClientSession["sendMessage"]> {
    // Set before the send: one that fails part way may have reached the server.
    if (args[0].messageType === USERAUTH_REQUEST_MESSAGE_TYPE)
      this.signInSent = true;
    return super.sendMessage(...args);
  }

  protected override handleMessage(
    ...args: Parameters<SshClientSession["handleMessage"]>
  ): ReturnType<SshClientSession["handleMessage"]> {
    const [message] = args;
    if (message.messageType === DISCONNECT_MESSAGE_TYPE)
      this.serverDisconnected = true;
    if (message.messageType === USERAUTH_FAILURE_MESSAGE_TYPE)
      this.methodsServerOffered = (
        message as { methodNames?: ReadonlyArray<string> }
      ).methodNames;
    return super.handleMessage(...args);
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

const AUTHENTICATION_SERVICE = "ssh-userauth";

/**
 * Choose what a key file's RSA key signs as, before it signs: rsa-sha2-256
 * where the server's `server-sig-algs` list (RFC 8308) has it and not
 * rsa-sha2-512, and rsa-sha2-512 otherwise. A server sends the list ahead of
 * its answer to the service request, so this waits for that answer, which the
 * library's own sign-in does not. Gives whether the key signs as rsa-sha2-512.
 */
async function chooseRsaSignature(session: SshClientSession): Promise<boolean> {
  await Promise.race([
    session.requestService(AUTHENTICATION_SERVICE),
    new Promise<never>((_resolve, reject) => {
      session.onClosed(({ message, error }) =>
        reject(error ?? new Error(message)),
      );
    }),
  ]);
  // Else the library requests the service again.
  session.activateService(AUTHENTICATION_SERVICE);
  const accepted = session.protocolExtensions
    ?.get(SshProtocolExtensionNames.serverSignatureAlgorithms)
    ?.split(",");
  if (
    accepted === undefined ||
    accepted.includes(KEY_FILE_KINDS.rsa.signatureName) ||
    !accepted.includes(RSA_SHA256.signatureName)
  )
    return true;
  signInWithRsaSha256(session.config);
  return false;
}

/** The error for a sign-in the server refused. */
function signInRefusal(
  session: BrowserSshClientSession,
  username: string,
  credential: BrowserSshCredential,
  signedRsaSha512: boolean,
): Error {
  const kind = signInCredentialKind(credential);
  if (kind !== "password")
    return new BrowserSshAuthenticationRefusedError(
      username,
      kind,
      signedRsaSha512,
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
 * refused, the server refuses the connection in place of identifying itself, or
 * the relay closes, and with the signal's reason when `options.signal` aborts
 * first.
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
      const blob = await event.publicKey?.getPublicKeyBytes();
      const algorithm = session.algorithms?.publicKeyAlgorithmName;
      if (blob === null || blob === undefined || algorithm === undefined)
        return null;
      hostKey = { algorithm, blob: new Uint8Array(blob) };
      return (await options.onHostKey(hostKey)) ? {} : null;
    })();
  });

  let refusal: Error | undefined;
  const establish = async (): Promise<{
    channel: SshChannel;
    acceptedHostKey: BrowserSshHostKey;
  }> => {
    // After an abort the session is disposed, and a step called on it raises
    // an error nothing awaits, so each step first checks the signal.
    await connectSession(session, stream);
    signal?.throwIfAborted();
    const serverAccepted = await session.authenticateServer();
    signal?.throwIfAborted();
    if (!serverAccepted || hostKey === undefined)
      throw new BrowserSshHostKeyRefusedError();
    const acceptedHostKey = hostKey;
    setSigningIn(true);
    const isRsaKeyFile =
      options.key instanceof KeyFileKeyPair && options.key.kind === "rsa";
    const signsRsaSha512 = isRsaKeyFile && (await chooseRsaSignature(session));
    signal?.throwIfAborted();
    const authenticated = await authenticateClient(
      session,
      options.username,
      options,
    );
    signal?.throwIfAborted();
    setSigningIn(false);
    if (!authenticated) {
      refusal = signInRefusal(
        session,
        options.username,
        options,
        signsRsaSha512,
      );
      throw refusal;
    }
    const channel = await session.openChannel("session");
    signal?.throwIfAborted();
    const request = new CommandRequestMessage();
    request.requestType = "subsystem";
    request.command = "sftp";
    request.wantReply = true;
    const subsystemStarted = await channel.request(request);
    signal?.throwIfAborted();
    if (!subsystemStarted) throw new BrowserSshSubsystemRefusedError();
    return { channel, acceptedHostKey };
  };

  let channel: SshChannel;
  let acceptedHostKey: BrowserSshHostKey;
  try {
    ({ channel, acceptedHostKey } = await untilAborted(establish(), signal));
  } catch (error) {
    // Read ahead of the disposals, which end both.
    const offeredNothing =
      !session.signInSent && !session.isClosed && stream.isOpen;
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
    // Ahead of the relay's close: the server's reset after the line reaches
    // the page as a failed target.
    if (stream.connectionsRefused)
      throw new BrowserSshConnectionsRefusedError({ cause: error });
    // With nothing offered and the connection standing, the failure is this
    // side's own, a key it cannot sign with, and is reported as itself.
    if (signingIn && !offeredNothing)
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
    channel,
    hostKey: acceptedHostKey,
    async close() {
      try {
        await channel.close();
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

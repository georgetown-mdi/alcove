/**
 * The run connection of a browser SFTP exchange: the file-sync connection
 * over the browser SFTP transport, which reaches the server through its SFTP
 * relay (docs/spec/SFTP_CONNECTION.md, The browser SFTP path). The hosted
 * inviter and acceptor load it on demand, so a page that runs no SFTP
 * exchange does not load the SSH client.
 */

import {
  BROWSER_PSI_SET_MAX_ELEMENTS,
  KEX_MESSAGE_MAX_BYTES,
} from "@alcove/connection/frameSize";
import {
  BilateralModeMismatchError,
  InternalConsistencyError,
} from "@alcove/errors/errors";
import {
  isHelloOrJoiningNameOf,
  isProtocolTempName,
} from "@alcove/file-sync/fileSyncNames";
import { DEFAULT_PEER_INACTIVITY_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import { KEY_EXCHANGE_ABORT } from "@alcove/connection/keyExchangeAbort";
import { deriveAbortToken } from "@alcove/session/auth";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { fromEventConnection } from "@alcove/connection/messageConnection";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  SftpNoSuchFileError,
  SftpPermissionDeniedError,
} from "./browserSsh/sftp/sftpErrors";
import { BrowserSftpFileHandlingMismatchError } from "./browserSftpFileHandlingMismatch";
import { BrowserSftpFolderError } from "./browserSftpFolderError";
import { BrowserSftpTransport } from "./browserSsh/browserSftpTransport";
import { hostKeyRefusedAtCloseNotice } from "./sftpRefusedHostKeyNotice";
import { markBrowserSftpRefusal } from "./browserSsh/browserSftpSignInRefusal";
import { markServerKeyUnread } from "./serverKeyReadFailure";

import type {
  BrowserSftpTransportOptions,
  SftpReconnectState,
} from "./browserSsh/browserSftpTransport";
import type { BrowserHostKeyTrustDeps } from "./browserSsh/browserHostKeyTrust";
import type { BrowserSshCredential } from "./browserSsh/browserSshClient";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";
import type { PresentedHostKey } from "@alcove/file-sync/sshHostKey";
import type { RunConnection } from "./runConnection";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

const log = getLogger("sftpRunConnection");

/**
 * Where a browser SFTP connection dials, and the key or the password it signs
 * in with.
 */
export type BrowserSftpEndpoint = BrowserSshCredential & {
  /** The SFTP relay's `ws:` or `wss:` url, which fixes the server. */
  relayUrl: string;
  /** @internal */
  transport?: (options: BrowserSftpTransportOptions) => FileTransportClient;
};

/** What {@link openSftpRunConnection} takes. */
export type SftpRunConnectionOptions = BrowserSftpEndpoint & {
  /**
   * The exchange's SFTP connection, with the pin its connect checks the
   * server against (`establishBrowserHostKeyTrust`).
   */
  connection: SFTPConnectionConfig;
  /** Stops the open at any step; the open then rejects with its reason. Once
   * open, stops a reconnect under way and any later one. */
  signal: AbortSignal;
  /** Told of each reconnect after a dropped session. */
  onReconnect?: (state: SftpReconnectState) => void;
  /** Called once the server has accepted the sign-in and started SFTP. */
  onSignedIn?: () => void;
  /** Where the exchange files are kept, meet the youngest unanswered file of
   * the partner's in the folder however old it is. */
  meetYoungestPartnerHello?: boolean;
  /** Called before the wait when the run ignores a file of the partner's for
   * its age and has no other to meet. */
  onPartnerFileTooOld?: () => void;
  /** Where the page keeps its run, so that what one left when a reload or a
   * lost connection cut it is cleared before the next meets the partner. It
   * holds runs of this side in the connection's own folders alone. */
  runRecord?: SftpRunRecord;
  /** Called where the interrupted run had met the partner, whose own run was
   * therefore ended. */
  onPartnerRunEnded?: () => void;
  /** Takes the notice of a changed host key that the close of an open that
   * failed for another reason met. Once open, the connection's
   * {@link RunConnection.refusedHostKey} tells its owner instead. */
  onHostKeyRefusedAtClose?: (notice: string) => void;
};

/** What a page keeps of its SFTP run, for the next one in the same folder. */
export interface SftpRunRecord {
  /** The last run that may have left files on the server, or a partner waiting
   * for it: its id, and that of the partner it met. */
  interrupted: () => Promise<{ id: string; partnerId?: string } | undefined>;
  /** Takes a run's id before it writes its first file. */
  began: (id: string) => void;
  partnerMet: (id: string, partnerId: string) => void;
  /** Takes the id of a run whose close found nothing left to clear, or whose
   * exchange completed. */
  nothingLeft: (id: string) => void;
  /** Takes a promise that settles once a connection opened on the record has
   * closed, whose close may still write and drop the record. */
  opened: (closed: Promise<void>) => void;
  /** Settles once every connection opened on the record has closed. */
  earlierClosed: () => Promise<void>;
}

/** A connection whose `closed` settles once its close has: the message bridge
 * can start a second close beside the first, and the later to end counts. */
class RunFileSyncConnection extends FileSyncConnection {
  readonly closed: Promise<void>;
  private settleClosed: () => void = () => {};
  private closesUnderWay = 0;

  constructor(...args: ConstructorParameters<typeof FileSyncConnection>) {
    super(...args);
    this.closed = new Promise((resolve) => {
      this.settleClosed = resolve;
    });
  }

  override async close(): Promise<void> {
    this.closesUnderWay++;
    try {
      await super.close();
    } finally {
      if (--this.closesUnderWay === 0) this.settleClosed();
    }
  }
}

function partnerRole(role: HandshakeRole): HandshakeRole {
  return role === "initiator" ? "responder" : "initiator";
}

function transportFor(
  endpoint: BrowserSftpEndpoint,
  run?: Pick<
    BrowserSftpTransportOptions,
    "signal" | "onReconnect" | "connectionPerPoll"
  >,
): FileTransportClient {
  const options: BrowserSftpTransportOptions = {
    ...(endpoint.key === undefined
      ? { password: endpoint.password }
      : { key: endpoint.key }),
    relayUrl: endpoint.relayUrl,
    ...run,
  };
  return endpoint.transport?.(options) ?? new BrowserSftpTransport(options);
}

/**
 * The folder a run stopped at, where the server answered its listing or the
 * first write into it with no such file or permission denied, else undefined.
 * A refused open is the folder's refusal where it names a file this run
 * writes: a temporary name, or the hello or joining sentinel of `ownId`,
 * which `write_without_renaming` writes at their final names. A refused open
 * of a partner's file is not.
 */
function folderErrorFor(
  error: unknown,
  ownId: string,
): BrowserSftpFolderError | undefined {
  const missing = error instanceof SftpNoSuchFileError;
  if (!missing && !(error instanceof SftpPermissionDeniedError))
    return undefined;
  const { name, path } = error.operation;
  if (path === undefined) return undefined;
  if (name === "listing")
    return new BrowserSftpFolderError(
      missing ? "missing" : "not-readable",
      path,
    );
  const slash = path.lastIndexOf("/");
  const file = path.slice(slash + 1);
  if (
    name !== "open" ||
    !(isProtocolTempName(file) || isHelloOrJoiningNameOf(file, ownId))
  )
    return undefined;
  return new BrowserSftpFolderError(
    missing ? "missing" : "not-writable",
    slash === 0 ? "/" : path.slice(0, Math.max(slash, 0)),
  );
}

/**
 * Open the {@link RunConnection} of a browser SFTP exchange: connect through
 * the relay, checking the server's host key against the connection's pin,
 * then meet the partner in the connection's folders. It returns the handshake
 * role that meeting assigned and the host key observed, for the owner to run
 * the exchange in and advertise. The connect deadline is the transport's,
 * from the connection's `server_connect_timeout_ms`.
 *
 * Atomic: when the open fails or `signal` aborts, the session is ended and
 * this party's files are removed before the promise rejects.
 */
export async function openSftpRunConnection(
  options: SftpRunConnectionOptions,
): Promise<RunConnection> {
  const {
    connection,
    signal,
    onReconnect,
    onSignedIn,
    meetYoungestPartnerHello,
    onPartnerFileTooOld,
    runRecord,
    onPartnerRunEnded,
    onHostKeyRefusedAtClose,
  } = options;
  signal.throwIfAborted();
  const transport = transportFor(options, {
    signal,
    ...(onReconnect !== undefined && { onReconnect }),
    ...(connection.options?.connectionPerPoll === true && {
      connectionPerPoll: true,
    }),
  });
  const fileSync: RunFileSyncConnection = new RunFileSyncConnection(transport, {
    maxJsonMessageBytes: KEX_MESSAGE_MAX_BYTES,
    ...(meetYoungestPartnerHello !== undefined && { meetYoungestPartnerHello }),
    ...(onPartnerFileTooOld !== undefined && {
      onPartnerHelloTooOld: onPartnerFileTooOld,
    }),
    ...(runRecord !== undefined && {
      onPartnerMet: (partnerId) => runRecord.partnerMet(fileSync.id, partnerId),
      onNothingLeftToClear: () => runRecord.nothingLeft(fileSync.id),
    }),
  });

  runRecord?.opened(fileSync.closed);

  let abandoning: Promise<void> | undefined;
  // close() ends the transport only once the connect has succeeded, so a
  // dial still in flight is stopped through the transport itself.
  const abandon = (): Promise<void> =>
    (abandoning ??= (async () => {
      if (!fileSync.connected) await transport.end().catch(() => {});
      await fileSync.close().catch((error: unknown) => {
        log.error(
          "closing an SFTP connection that did not open failed:",
          error,
        );
      });
    })());
  const onAbort = () => void abandon();
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    await fileSync.open(connection);
    onSignedIn?.();
    const interrupted = await runRecord?.interrupted();
    signal.throwIfAborted();
    if (interrupted !== undefined) {
      const outcome = await fileSync.clearInterruptedRun({
        ...interrupted,
        stopMessage: KEY_EXCHANGE_ABORT,
      });
      signal.throwIfAborted();
      if (outcome === "partner-stopped") onPartnerRunEnded?.();
    }
    runRecord?.began(fileSync.id);
    await fileSync.synchronize();
    signal.throwIfAborted();
    const handshakeRole = fileSync.handshakeRole;
    if (handshakeRole === undefined)
      throw new InternalConsistencyError(
        "the SFTP rendezvous completed without assigning a handshake role",
      );
    // Polling must run before the key exchange, whose receive the bridge
    // feeds from the poll loop's inbound frames.
    fileSync.start();
    const observedHostKey: PresentedHostKey | undefined =
      fileSync.observedHostKey;
    return {
      connection: fromEventConnection(fileSync, {
        inactivityTimeoutMs:
          connection.options?.inactivityTimeoutMs ??
          DEFAULT_PEER_INACTIVITY_TIMEOUT_MS,
        inactivityTimeoutIsDefault:
          connection.options?.inactivityTimeoutMs === undefined,
        inboundPsiSetElementCeiling: BROWSER_PSI_SET_MAX_ELEMENTS,
      }),
      release: () => {},
      handshakeRole,
      channel: "sftp",
      ...(runRecord !== undefined && {
        onExchangeCompleted: () => runRecord.nothingLeft(fileSync.id),
      }),
      ...(observedHostKey !== undefined && { observedHostKey }),
      refusedHostKey: () => fileSync.closed.then(() => fileSync.hostKeyRefusal),
      abortMarker: {
        arm: async (sessionKey, role) => {
          const [selfToken, peerToken] = await Promise.all([
            deriveAbortToken(sessionKey, role),
            deriveAbortToken(sessionKey, partnerRole(role)),
          ]);
          fileSync.armAbort(selfToken, peerToken);
        },
        write: () => fileSync.writeAbortMarker().catch(() => {}),
        seal: () => fileSync.sealAbort(),
      },
    };
  } catch (error) {
    await abandon();
    if (signal.aborted) throw signal.reason as Error;
    const notice = hostKeyRefusedAtCloseNotice(fileSync.hostKeyRefusal, error);
    if (notice !== undefined) onHostKeyRefusedAtClose?.(notice);
    const mismatch =
      error instanceof BilateralModeMismatchError
        ? failureCauseOf(error)
        : undefined;
    if (mismatch?.kind === "file-handling-mismatch")
      throw new BrowserSftpFileHandlingMismatchError(mismatch);
    const folderError = folderErrorFor(error, fileSync.id);
    if (folderError !== undefined) throw folderError;
    if (error instanceof Error) markBrowserSftpRefusal(error);
    throw error;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * The `probe` step of `establishBrowserHostKeyTrust`: `@alcove/file-sync`'s
 * host-key probe over a browser SFTP transport of its own, which reads the
 * server's key through the relay and refuses it before signing in. It takes no
 * sign-in: the transport, which dials with none, is given a stand-in.
 */
export function browserSftpHostKeyProbe({
  relayUrl,
  transport,
}: Pick<
  BrowserSftpEndpoint,
  "relayUrl" | "transport"
>): BrowserHostKeyTrustDeps["probe"] {
  return (connection) =>
    new FileSyncConnection(
      transportFor({ relayUrl, transport, password: "never sent" }),
    )
      .probeHostKeyFingerprint(connection)
      .catch((error: unknown) => {
        markServerKeyUnread(error);
        throw error;
      });
}

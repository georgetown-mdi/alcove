/**
 * The run connection of a browser SFTP exchange: core's file-sync connection
 * over the browser SFTP transport, which reaches the server through its SFTP
 * relay (docs/spec/SFTP_CONNECTION.md, The browser SFTP path). No page opens
 * one yet.
 */

import {
  AuthenticationError,
  DEFAULT_PEER_INACTIVITY_TIMEOUT_MS,
  FileSyncConnection,
  InternalConsistencyError,
  KEX_MESSAGE_MAX_BYTES,
  causeChainSome,
  fromEventConnection,
  getLogger,
  markStatesItsOwnNextStep,
} from "@alcove/core";

import { BrowserSftpTransport } from "./browserSsh/browserSftpTransport";

import type {
  FileTransportClient,
  PresentedHostKey,
  SFTPConnectionConfig,
} from "@alcove/core";
import type { BrowserHostKeyTrustDeps } from "./browserSsh/browserHostKeyTrust";
import type { BrowserSftpTransportOptions } from "./browserSsh/browserSftpTransport";
import type { NonExtractableEcdsaP256KeyPair } from "./browserSsh/nonExtractableEcdsaKey";
import type { RunConnection } from "./runConnection";

const log = getLogger("sftpRunConnection");

/**
 * The recovery step a browser party is given when the server's host key
 * matches none of the exchange's pins, in place of the command line's.
 */
export const BROWSER_HOST_KEY_MISMATCH_GUIDANCE =
  "If the server's administrator confirms the key was changed, enter the " +
  "new fingerprint in the exchange's connection settings, then run the " +
  "exchange again.";

/** Where a browser SFTP connection dials, and the key it signs in with. */
export interface BrowserSftpEndpoint {
  /** The SFTP relay's `ws:` or `wss:` url, which fixes the server. */
  relayUrl: string;
  key: NonExtractableEcdsaP256KeyPair;
  /** @internal */
  transport?: (options: BrowserSftpTransportOptions) => FileTransportClient;
}

/** What {@link openSftpRunConnection} takes. */
export interface SftpRunConnectionOptions extends BrowserSftpEndpoint {
  /**
   * The exchange's SFTP connection, with the pin its connect checks the
   * server against (`establishBrowserHostKeyTrust`).
   */
  connection: SFTPConnectionConfig;
  /** Stops the open at any step; the open then rejects with its reason. */
  signal: AbortSignal;
}

/**
 * Whether `error` is core's host-key mismatch refusal stating
 * {@link BROWSER_HOST_KEY_MISMATCH_GUIDANCE} on its cause chain.
 */
function statesBrowserHostKeyStep(
  error: unknown,
): error is AuthenticationError {
  return (
    error instanceof AuthenticationError &&
    causeChainSome(
      error,
      (link) =>
        link instanceof Error &&
        link.message === BROWSER_HOST_KEY_MISMATCH_GUIDANCE,
    )
  );
}

function transportFor(endpoint: BrowserSftpEndpoint): FileTransportClient {
  const options = { relayUrl: endpoint.relayUrl, key: endpoint.key };
  return endpoint.transport?.(options) ?? new BrowserSftpTransport(options);
}

/**
 * Open the {@link RunConnection} of a browser SFTP exchange: connect through
 * the relay, checking the server's host key against the connection's pin,
 * then meet the partner in the shared directory. It returns the handshake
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
  const { connection, signal } = options;
  signal.throwIfAborted();
  const transport = transportFor(options);
  const fileSync = new FileSyncConnection(transport, {
    maxJsonMessageBytes: KEX_MESSAGE_MAX_BYTES,
    hostKeyMismatchGuidance: BROWSER_HOST_KEY_MISMATCH_GUIDANCE,
  });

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
      }),
      release: () => {},
      handshakeRole,
      ...(observedHostKey !== undefined && { observedHostKey }),
    };
  } catch (error) {
    await abandon();
    if (signal.aborted) throw signal.reason as Error;
    // Marked so the alert shows the refusal and its browser step in place of
    // its fixed partner-verification copy (`hasRecoveryHint`).
    if (statesBrowserHostKeyStep(error)) markStatesItsOwnNextStep(error);
    throw error;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * The `probe` step of `establishBrowserHostKeyTrust`: core's host-key probe
 * over a browser SFTP transport of its own, which reads the server's key
 * through the relay and refuses it before signing in.
 */
export function browserSftpHostKeyProbe(
  endpoint: BrowserSftpEndpoint,
): BrowserHostKeyTrustDeps["probe"] {
  return (connection) =>
    new FileSyncConnection(transportFor(endpoint)).probeHostKeyFingerprint(
      connection,
    );
}

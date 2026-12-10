/**
 * First-use host-key trust for a browser SFTP run: the browser counterpart of
 * the CLI's first-use step (`apps/cli/src/hostKeyTrust.ts`). It decides the
 * pin a run connects with; the check against that pin is core's verifier,
 * which the run's connect hands the SSH client's `onHostKey`
 * ({@link ./browserSshClient.ts}). Rules: docs/spec/SFTP_CONNECTION.md, SFTP
 * host-key verification, The browser SFTP path.
 */

import { UsageError, markStatesItsOwnNextStep } from "@alcove/core";

import type { PresentedHostKey, SFTPConnectionConfig } from "@alcove/core";

/**
 * The operator declined the key the server presented at first use, or
 * closed the question. A run started again asks again. The message states the
 * next step (`markStatesItsOwnNextStep`).
 */
export class BrowserHostKeyFirstUseRefusedError extends UsageError {
  constructor(message: string) {
    super(message);
    markStatesItsOwnNextStep(this);
  }
}

/** The server a first-use question is about, as the connection names it. */
export type BrowserHostKeyServer = Pick<
  SFTPConnectionConfig["server"],
  "host" | "port"
>;

/** The run a first-use decision is made for. */
export interface BrowserHostKeyTrustContext {
  /** Whether a person is at the page to answer; a scheduled run is not. */
  attended: boolean;
}

/** The steps that reach the server or the operator, injected by the page. */
export interface BrowserHostKeyTrustDeps {
  /**
   * Read the server's host key without authenticating: core's
   * `FileSyncConnection.probeHostKeyFingerprint` over the browser transport.
   */
  probe: (connection: SFTPConnectionConfig) => Promise<PresentedHostKey>;
  /**
   * Show the key `server` presented; resolves true only on the operator's
   * yes.
   */
  confirmPresentedKey: (
    presented: PresentedHostKey,
    server: BrowserHostKeyServer,
  ) => Promise<boolean>;
}

/** What {@link establishBrowserHostKeyTrust} decided. */
export interface BrowserHostKeyTrust {
  /** The connection to open, with the pin its connect checks the server against. */
  connection: SFTPConnectionConfig;
  /**
   * The fingerprint pinned on this first use, for the caller to keep:
   * stored with a recurring exchange (`persistManagedExchangeHostKeyPin`),
   * or held in memory for a one-off invitation's later attempts; undefined
   * where a pin was already set.
   */
  newPin?: string;
}

/**
 * Decide the host-key pin an SFTP run connects with. A connection that has a
 * pin (an empty list is none) is returned unchanged, and its connect checks
 * the server against it. One with none needs a person at the page: the
 * server's key is read without authenticating, through whichever relay the
 * run dials, and pinned on the operator's yes. The returned connection is a
 * copy; `connection` is not changed.
 *
 * @throws {UsageError} when a pin is given as a file reference (an `@` entry),
 *   which only the command line resolves, or when no pin is set and the run is
 *   unattended.
 * @throws {BrowserHostKeyFirstUseRefusedError} when the operator declines or
 *   closes the question.
 * @throws what `deps.probe` throws when it reads no key.
 */
export async function establishBrowserHostKeyTrust(
  connection: SFTPConnectionConfig,
  context: BrowserHostKeyTrustContext,
  deps: BrowserHostKeyTrustDeps,
): Promise<BrowserHostKeyTrust> {
  const pins = [connection.server.hostKeyFingerprint ?? []].flat();
  if (pins.length > 0) {
    if (pins.some((entry) => entry.startsWith("@")))
      throw new UsageError(
        "The server's host key fingerprint is given as a file reference, " +
          "which the browser cannot read. Enter the fingerprint itself, a " +
          "SHA256: value, as the SFTP server's fingerprint, then run the " +
          "exchange again.",
      );
    return { connection };
  }
  if (!context.attended)
    throw new UsageError(
      "This exchange has no saved key for its SFTP server, so a scheduled " +
        "run cannot check the server and did not connect. Open the exchange, " +
        "run it once, and trust the server's key when asked.",
    );
  const newPin = await confirmedPresentedKey(connection, deps);
  return {
    connection: {
      ...connection,
      server: { ...connection.server, hostKeyFingerprint: newPin },
    },
    newPin,
  };
}

async function confirmedPresentedKey(
  connection: SFTPConnectionConfig,
  deps: BrowserHostKeyTrustDeps,
): Promise<string> {
  const presented = await deps.probe(connection);
  const { host, port } = connection.server;
  const server: BrowserHostKeyServer =
    port === undefined ? { host } : { host, port };
  if (!(await deps.confirmPresentedKey(presented, server)))
    throw new BrowserHostKeyFirstUseRefusedError(
      "The server's host key was not trusted. Check its fingerprint with the " +
        "server's administrator, then run the exchange again.",
    );
  return presented.fingerprint;
}

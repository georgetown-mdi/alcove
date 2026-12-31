/**
 * First-use host-key trust for a browser SFTP run: the browser counterpart of
 * the CLI's first-use step (`apps/cli/src/hostKeyTrust.ts`). It decides the
 * pin a run connects with; the check against that pin is `@alcove/file-sync`'s
 * verifier, which the run's connect hands the SSH client's `onHostKey`
 * ({@link ./browserSshClient.ts}). Rules: docs/spec/SFTP_CONNECTION.md, SFTP
 * host-key verification, The browser SFTP path.
 */

import { UsageError } from "@alcove/errors/errors";
import { markFailureCause } from "@alcove/failure-causes/failureCause";

import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type { PresentedHostKey } from "@alcove/file-sync/sshHostKey";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

const HOST_KEY_NOT_TRUSTED: FailureCause = {
  kind: "sftp-host-key-not-trusted",
};

const HOST_KEY_NOT_PINNED: FailureCause = { kind: "sftp-host-key-not-pinned" };

/**
 * The operator declined the key the server presented at first use, or
 * closed the question. A run started again asks again. It is tagged with the
 * `sftp-host-key-not-trusted` cause.
 */
export class BrowserHostKeyFirstUseRefusedError extends UsageError {
  constructor() {
    super(
      "The SFTP server's fingerprint was not trusted, so this run did not " +
        "sign in, and saved no fingerprint.",
    );
    markFailureCause(this, HOST_KEY_NOT_TRUSTED);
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
   * Read the server's host key without authenticating: @alcove/file-sync's
   * `FileSyncConnection.probeHostKeyFingerprint` over the browser transport.
   */
  probe: (connection: SFTPConnectionConfig) => Promise<PresentedHostKey>;
  /**
   * Show the key `server` presented; resolves true only on the operator's
   * yes. `saved` holds the fingerprints a yes replaces, where a saved
   * exchange has any; no run gives it.
   */
  confirmPresentedKey: (
    presented: PresentedHostKey,
    server: BrowserHostKeyServer,
    saved?: ReadonlyArray<string>,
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
        "The server's fingerprint is given as a file reference, " +
          "which the browser cannot read. Enter the fingerprint itself, a " +
          "SHA256: value, as the SFTP server's fingerprint, then run the " +
          "exchange again.",
      );
    return { connection };
  }
  if (!context.attended)
    throw markFailureCause(
      new UsageError(
        "No fingerprint is saved for the SFTP server, and this run cannot ask " +
          "anyone to trust the one the server presents, so it did not connect.",
      ),
      HOST_KEY_NOT_PINNED,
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
    throw new BrowserHostKeyFirstUseRefusedError();
  return presented.fingerprint;
}

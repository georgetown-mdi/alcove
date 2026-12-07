/**
 * The run connection of a recurring SFTP exchange saved in this browser: the
 * record's own connection and relay, the client key stored beside it
 * (./managedSftpClientKey.ts), and the record's host-key pin. A first use with
 * no pin asks the person at the page and stores the key they trust with the
 * record; a scheduled run with no pin is refused before it dials
 * (`establishBrowserHostKeyTrust`). Spec: docs/spec/MANAGED_EXCHANGE_RECORD.md,
 * A record that runs over SFTP.
 */

import { UsageError } from "@alcove/core";

import { establishBrowserHostKeyTrust } from "../transport/browserSsh/browserHostKeyTrust";

import { getManagedSftpClientKey } from "./managedSftpClientKey";
import { managedSftpRunTarget } from "./managedExchangeRecord";
import { persistManagedExchangeHostKeyPin } from "./managedExchangeStore";

import type { BrowserHostKeyTrustDeps } from "../transport/browserSsh/browserHostKeyTrust";
import type { RunConnection } from "../transport/runConnection";
import type { RunnableManagedExchangeRecord } from "./managedExchangeRecord";

/** What {@link openManagedSftpRunConnection} takes beside the record. */
export interface ManagedSftpRunOptions {
  /** Ends the open at any step. */
  signal: AbortSignal;
  /** How long the run waits for the partner in the shared directory;
   * absent, the connection's own wait. */
  peerWaitTimeoutMs?: number;
  /** Asks the person at the page whether to trust a server key seen for the
   * first time. Absent, the run is unattended, and a record with no pin is
   * refused. */
  confirmPresentedKey?: BrowserHostKeyTrustDeps["confirmPresentedKey"];
}

/**
 * Open the run connection of an SFTP exchange saved here: check the server's
 * key against the record's pin (or, attended and with no pin, against the key
 * the person at the page trusts, which is stored with the record before the
 * sign-in), sign in with the record's client key through its relay, and meet
 * the partner in the shared directory. The SSH client loads here.
 *
 * @throws {UsageError} where the record holds no SFTP run or this browser
 *   holds no client key for it, and what `establishBrowserHostKeyTrust` and
 *   `openSftpRunConnection` throw.
 */
export async function openManagedSftpRunConnection(
  record: RunnableManagedExchangeRecord,
  options: ManagedSftpRunOptions,
): Promise<RunConnection> {
  const target = managedSftpRunTarget(record);
  if (target === undefined)
    throw new UsageError("this exchange does not run over SFTP here");
  const key = await getManagedSftpClientKey(record.id);
  if (key === undefined)
    throw new UsageError(
      "This browser holds no SFTP sign-in key for this exchange, so it " +
        "cannot sign in to the server. Remove the exchange, then run a " +
        "one-off exchange with your partner and save it again.",
    );
  const { openSftpRunConnection, browserSftpHostKeyProbe } =
    await import("../transport/sftpRunConnection");
  const endpoint = { relayUrl: target.relayUrl, key };
  const { confirmPresentedKey, peerWaitTimeoutMs, signal } = options;
  const { connection, newPin } = await establishBrowserHostKeyTrust(
    target.connection,
    { attended: confirmPresentedKey !== undefined },
    {
      probe: browserSftpHostKeyProbe(endpoint),
      confirmPresentedKey:
        confirmPresentedKey ?? (() => Promise.resolve(false)),
    },
  );
  if (newPin !== undefined)
    await persistManagedExchangeHostKeyPin(record.id, newPin);
  signal.throwIfAborted();
  return openSftpRunConnection({
    ...endpoint,
    connection:
      peerWaitTimeoutMs === undefined
        ? connection
        : {
            ...connection,
            options: {
              ...connection.options,
              peerTimeoutMs: peerWaitTimeoutMs,
            },
          },
    signal,
  });
}

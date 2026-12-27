/**
 * The run connection of a recurring SFTP exchange saved in this browser: the
 * record's own connection and relay, the client key stored beside it
 * (./managedSftpClientKey.ts), and the record's host-key pin. A first use with
 * no pin asks the person at the page and stores the key they trust with the
 * record; a scheduled run with no pin is refused before it dials
 * (`establishBrowserHostKeyTrust`). Spec: docs/spec/MANAGED_EXCHANGE_RECORD.md,
 * A record that runs over SFTP.
 */

import { UsageError } from "@alcove/errors/errors";

import { PARTNER_FILE_TOO_OLD_RUN_NOTICE } from "../runWarnings";
import { establishBrowserHostKeyTrust } from "../transport/browserSsh/browserHostKeyTrust";
import { serverRefusalRetry } from "../transport/serverRefusalRetry";
import { withRunPeerWait } from "../transport/sftpRunPeerWait";

import { ManagedExchangeExpiredError } from "./managedExpiry";
import { managedSftpRunTarget } from "./managedExchangeRecord";
import { persistManagedExchangeHostKeyPin } from "./managedExchangeStore";
import { readOrMakeManagedSftpClientKey } from "./managedSftpClientKey";

import type { BrowserHostKeyTrustDeps } from "../transport/browserSsh/browserHostKeyTrust";
import type { ManagedSftpClientKeyOutcome } from "./managedSftpClientKey";
import type { OnServerRefusalWait } from "../transport/serverRefusalRetry";
import type { RunConnection } from "../transport/runConnection";
import type { RunnableManagedExchangeRecord } from "./managedExchangeRecord";

/** The refusal of a run whose stored record takes no client key, for each
 * reason {@link readOrMakeManagedSftpClientKey} gives. */
export const MANAGED_SFTP_KEYLESS_REFUSALS: Record<
  Exclude<ManagedSftpClientKeyOutcome, { kind: "held" }>["kind"],
  string
> = {
  "not-stored":
    "This exchange is no longer saved in this browser, so it did not run. " +
    "Import its backup file to save it here again.",
  "later-version":
    "This exchange was saved by a newer version of this app, so this page " +
    "cannot run it. Reload this page to run it.",
  unreadable:
    "This exchange's saved record cannot be read, so it did not run. Remove " +
    "it from the list of saved exchanges, then import its backup file.",
  "not-sftp":
    "This exchange's saved settings changed after the run started, and it " +
    "no longer runs over SFTP in this browser. Reload this page and run it " +
    "again.",
};

/** What {@link openManagedSftpRunConnection} takes beside the record. */
export interface ManagedSftpRunOptions {
  /** Ends the open at any step. */
  signal: AbortSignal;
  /** How long the run waits for the partner in the exchange's folders;
   * absent, the connection's own wait. */
  peerWaitTimeoutMs?: number;
  /** Asks the person at the page whether to trust a server key seen for the
   * first time. Absent, the run is unattended, and a record with no pin is
   * refused. */
  confirmPresentedKey?: BrowserHostKeyTrustDeps["confirmPresentedKey"];
  /** Shows the person at the page the wait before the run connects again to a
   * server that refused the relay's connection. Absent, as on a scheduled run,
   * a refusal ends the run, and the schedule tries again. */
  onServerRefusalWait?: OnServerRefusalWait;
  /** Raises a notice on the run. */
  onRunNotice: (message: string) => void;
}

/**
 * Open the run connection of an SFTP exchange saved here: check the server's
 * key against the record's pin (or, attended and with no pin, against the key
 * the person at the page trusts, which is stored with the record before the
 * sign-in), sign in with the record's client key through its relay, and meet
 * the partner in the exchange's folders. The SSH client loads here. An imported
 * or restored record gets its client key first
 * ({@link readOrMakeManagedSftpClientKey}).
 *
 * @throws {UsageError} where the record holds no SFTP run, or the stored
 *   record takes no key ({@link MANAGED_SFTP_KEYLESS_REFUSALS}).
 * @throws {ManagedExchangeExpiredError} in place of a dial that would start at
 *   or after the shared secret's expiry.
 * @throws what `establishBrowserHostKeyTrust` and `openSftpRunConnection`
 *   throw.
 */
export async function openManagedSftpRunConnection(
  record: RunnableManagedExchangeRecord,
  options: ManagedSftpRunOptions,
): Promise<RunConnection> {
  const target = managedSftpRunTarget(record);
  if (target === undefined)
    throw new UsageError("this exchange does not run over SFTP here");
  const outcome = await readOrMakeManagedSftpClientKey(record.id);
  if (outcome.kind !== "held")
    throw new UsageError(MANAGED_SFTP_KEYLESS_REFUSALS[outcome.kind]);
  const { key } = outcome;
  const { openSftpRunConnection, browserSftpHostKeyProbe } =
    await import("../transport/sftpRunConnection");
  const endpoint = { relayUrl: target.relayUrl, key };
  const { confirmPresentedKey, onRunNotice, peerWaitTimeoutMs, signal } =
    options;
  const probe = browserSftpHostKeyProbe(endpoint);
  const dialing = serverRefusalRetry({
    signal,
    onWait: options.onServerRefusalWait,
    expiry: {
      expires: record.expires,
      failure: (refusal) =>
        new ManagedExchangeExpiredError(record.expires as string, refusal),
    },
  });
  const { connection, newPin } = await establishBrowserHostKeyTrust(
    target.connection,
    { attended: confirmPresentedKey !== undefined },
    {
      probe: (unpinned) => dialing(() => probe(unpinned)),
      confirmPresentedKey:
        confirmPresentedKey ?? (() => Promise.resolve(false)),
    },
  );
  if (newPin !== undefined)
    await persistManagedExchangeHostKeyPin(record.id, newPin);
  signal.throwIfAborted();
  return dialing(() =>
    openSftpRunConnection({
      ...endpoint,
      connection:
        peerWaitTimeoutMs === undefined
          ? connection
          : withRunPeerWait(connection, peerWaitTimeoutMs),
      signal,
      onPartnerFileTooOld: () => onRunNotice(PARTNER_FILE_TOO_OLD_RUN_NOTICE),
    }),
  );
}

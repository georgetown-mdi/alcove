/**
 * The run connection of a recurring SFTP exchange saved in this browser: the
 * record's own connection and relay, what the person gave to sign in with or
 * what this browser remembers for it (./managedSftpCredential.ts), and the
 * record's host-key pin. A first use with
 * no pin asks the person at the page and stores the key they trust with the
 * record; a scheduled run with no pin is refused before it dials
 * (`establishBrowserHostKeyTrust`). Spec: docs/spec/MANAGED_EXCHANGE_RECORD.md,
 * A record that runs over SFTP.
 */

import { UsageError } from "@alcove/errors/errors";

import {
  ManagedSftpAccountChangedError,
  ManagedSftpSignInMissingError,
} from "../transport/browserSsh/browserSftpSignInRefusal";
import { BrowserSshSignInKeyUnusableError } from "../transport/browserSsh/browserSshErrors";
import { PARTNER_FILE_TOO_OLD_RUN_NOTICE } from "../runWarnings";
import { establishBrowserHostKeyTrust } from "../transport/browserSsh/browserHostKeyTrust";
import { serverRefusalRetry } from "../transport/serverRefusalRetry";
import { withRunPeerWait } from "../transport/sftpRunPeerWait";

import {
  managedSftpRunTarget,
  sameSftpAccountAndRelay,
} from "./managedExchangeRecord";
import {
  managedSshCredential,
  readManagedSftpCredential,
} from "./managedSftpCredential";
import { ManagedExchangeExpiredError } from "./managedExpiry";
import { persistManagedExchangeHostKeyPin } from "./managedExchangeStore";

import type {
  BrowserSshCredential,
  PersonSshCredential,
} from "../transport/browserSsh/browserSshClient";
import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { BrowserHostKeyTrustDeps } from "../transport/browserSsh/browserHostKeyTrust";
import type { ManagedSftpRecordRefusal } from "./managedSftpCredential";
import type { OnServerRefusalWait } from "../transport/serverRefusalRetry";
import type { RunConnection } from "../transport/runConnection";

/** The refusal of a run whose stored record has no SFTP run to sign in for, for
 * each reason {@link readManagedSftpCredential} gives. */
export const MANAGED_SFTP_RECORD_REFUSALS: Record<
  Exclude<ManagedSftpRecordRefusal["kind"], "account-changed">,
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

/** What the person at the page gave a run to sign in with. */
export interface GivenSftpSignIn {
  credential: PersonSshCredential;
  /** The record the page showed as they gave it, whose host, port, user name
   * and relay it is for. */
  givenFor: ManagedExchangeRecord;
  /** Called once the server has accepted it. */
  onAccepted?: () => void;
}

/** What {@link openManagedSftpRunConnection} takes beside the record. */
export interface ManagedSftpRunOptions {
  /** Ends the open at any step. */
  signal: AbortSignal;
  /** How long the run waits for the partner in the exchange's folders;
   * absent, the connection's own wait. */
  peerWaitTimeoutMs?: number;
  /** What the person at the page gave for this run. Absent, as on a
   * scheduled run, the run signs in with what this browser remembers. */
  given?: GivenSftpSignIn;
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

/** What the run of `record`'s exchange signs in with. */
async function runCredential(
  record: RunnableManagedExchangeRecord,
  given: GivenSftpSignIn | undefined,
): Promise<BrowserSshCredential> {
  if (given !== undefined && !sameSftpAccountAndRelay(given.givenFor, record))
    throw new ManagedSftpAccountChangedError();
  const read = await readManagedSftpCredential(record);
  switch (read.kind) {
    case "held":
      return given?.credential ?? (await managedSshCredential(read.credential));
    case "none":
      if (given === undefined) throw new ManagedSftpSignInMissingError();
      return given.credential;
    case "unusable":
      if (given === undefined)
        throw new BrowserSshSignInKeyUnusableError({
          cause: new Error("The remembered SFTP sign-in is not one."),
        });
      return given.credential;
    case "account-changed":
      throw new ManagedSftpAccountChangedError();
    default:
      throw new UsageError(MANAGED_SFTP_RECORD_REFUSALS[read.kind]);
  }
}

/**
 * Open the run connection of an SFTP exchange saved here: check the server's
 * key against the record's pin (or, attended and with no pin, against the key
 * the person at the page trusts, which is stored with the record before the
 * sign-in), sign in through its relay with what the person gave or this browser
 * remembers, and meet the partner in the exchange's folders. The SSH client
 * loads here.
 *
 * @throws {UsageError} where the record holds no SFTP run, or the stored
 *   record has none ({@link MANAGED_SFTP_RECORD_REFUSALS}).
 * @throws {ManagedSftpAccountChangedError} where what was given, or `record`,
 *   names another host, port, user name or relay than the stored record does.
 * @throws {ManagedSftpSignInMissingError} where nothing was given and nothing
 *   is remembered.
 * @throws {BrowserSshSignInKeyUnusableError} where nothing was given and what
 *   is remembered is not a sign-in.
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
  const credential = await runCredential(record, options.given);
  const { openSftpRunConnection, browserSftpHostKeyProbe } =
    await import("../transport/sftpRunConnection");
  const endpoint = { relayUrl: target.relayUrl, ...credential };
  const { confirmPresentedKey, onRunNotice, peerWaitTimeoutMs, signal } =
    options;
  const probe = browserSftpHostKeyProbe(endpoint);
  const dialing = serverRefusalRetry({
    signal,
    onWait: options.onServerRefusalWait,
    expiry: {
      expires: record.expires,
      expired: () => new ManagedExchangeExpiredError(record.expires as string),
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
      onSignedIn: options.given?.onAccepted,
      onPartnerFileTooOld: () => onRunNotice(PARTNER_FILE_TOO_OLD_RUN_NOTICE),
    }),
  );
}

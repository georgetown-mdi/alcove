/**
 * The run connection of a recurring SFTP exchange saved in this browser: the
 * record's own connection and relay, what the person gave to sign in with or
 * what this browser remembers for it (./managedSftpCredential.ts), and the
 * record's host-key pin. A first use with no pin asks the person at the page
 * and stores the key they trust with the record; a scheduled run with no pin is
 * held before it dials. Spec: docs/spec/MANAGED_EXCHANGE_RECORD.md, A record
 * that runs over SFTP.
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
import { sftpReconnectNotices } from "../transport/sftpReconnectNotice";
import { withRunPeerWait } from "../transport/sftpRunPeerWait";

import {
  getManagedExchange,
  persistManagedExchangeHostKeyPin,
  replaceManagedExchangeHostKeyPin,
} from "./managedExchangeStore";
import {
  managedSftpHostKeyPins,
  managedSftpRunTarget,
  sameSftpAccountAndRelay,
} from "./managedExchangeRecord";
import {
  managedSshCredential,
  readManagedSftpCredential,
} from "./managedSftpCredential";
import { ManagedExchangeExpiredError } from "./managedExpiry";
import { ManagedExchangeHeldError } from "./managedExchangeRun";
import { ManagedRunStoppedError } from "./managedWindowRuns";
import { awaitsSftpServerKey } from "./managedRunHold";
import { sameSftpServerRelayAndPins } from "./managedRecordConnection";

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
   * first time. Absent, the run is unattended, and one of a record with no pin
   * is held. */
  confirmPresentedKey?: BrowserHostKeyTrustDeps["confirmPresentedKey"];
  /** Shows the person at the page the wait before the run connects again to a
   * server that refused the relay's connection. Absent, as on a scheduled run,
   * a refusal ends the run, and the schedule tries again. */
  onServerRefusalWait?: OnServerRefusalWait;
  /** Raises a notice on the run. */
  onRunNotice: (message: string) => void;
  /** Shows a line about the run that asks nothing of the person. */
  onRunInformation?: (message: string) => void;
  /** Takes back a notice or line that no longer describes the run. */
  onRunNoticeWithdrawn?: (message: string) => void;
}

/** What the run of `record`'s exchange signs in with. */
async function runCredential(
  record: RunnableManagedExchangeRecord,
  given: GivenSftpSignIn | undefined,
  attended: boolean,
): Promise<BrowserSshCredential> {
  if (given !== undefined && !sameSftpAccountAndRelay(given.givenFor, record))
    throw new ManagedSftpAccountChangedError("given");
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
      // The run holds the lock an import takes, so the page's Connection
      // settings changed the record: the window's next attempt reads it.
      if (!attended) throw new ManagedRunStoppedError(record.id);
      throw new ManagedSftpAccountChangedError(
        given === undefined ? "remembered" : "given",
      );
    default:
      throw new UsageError(MANAGED_SFTP_RECORD_REFUSALS[read.kind]);
  }
}

/** How a check of a saved exchange's SFTP server key ended: `same` where
 * `host` presented one of the `saved` keys, `confirmed` where the person's yes
 * made the presented key the saved one, `declined` where they said no, and
 * `changed` where the record's server, port, relay or saved key was another by
 * the time the key was read or they said yes. */
export type ManagedSftpKeyCheck =
  | { kind: "same"; host: string; saved: number }
  | { kind: "confirmed"; record: ManagedExchangeRecord }
  | { kind: "declined" | "changed" };

/** The person said yes to the key a check showed, and this browser could not
 * store it. The stored record is as it was. */
export class ManagedSftpServerKeyNotSavedError extends Error {
  override readonly name = "ManagedSftpServerKeyNotSavedError";
  constructor(options: ErrorOptions) {
    super("The SFTP server's fingerprint could not be saved.", options);
  }
}

async function storedExchange(id: string): Promise<ManagedExchangeRecord> {
  const record = await getManagedExchange(id);
  if (record === undefined)
    throw new UsageError(MANAGED_SFTP_RECORD_REFUSALS["not-stored"]);
  return record;
}

/**
 * Read the key the SFTP server of the stored exchange `id` presents, without
 * signing in. One that matches no saved key is shown to the person, beside the
 * saved ones where there are any, and replaces them on a yes.
 *
 * @throws {UsageError} where the exchange is no longer stored or does not run
 *   over SFTP.
 * @throws {ManagedSftpServerKeyNotSavedError} where the store refused the key.
 * @throws what the probe throws when it reads no key.
 */
export async function checkManagedSftpServerKey(
  id: string,
  confirmPresentedKey: BrowserHostKeyTrustDeps["confirmPresentedKey"],
): Promise<ManagedSftpKeyCheck> {
  const dialed = await storedExchange(id);
  const target = managedSftpRunTarget(dialed);
  if (target === undefined)
    throw new UsageError(MANAGED_SFTP_RECORD_REFUSALS["not-sftp"]);
  const { browserSftpHostKeyProbe } =
    await import("../transport/sftpRunConnection");
  const presented = await browserSftpHostKeyProbe({
    relayUrl: target.relayUrl,
  })(target.connection);
  const record = await storedExchange(id);
  if (!sameSftpServerRelayAndPins(record, dialed)) return { kind: "changed" };
  const saved = managedSftpHostKeyPins(record);
  const { host, port } = target.connection.server;
  if (saved.includes(presented.fingerprint))
    return { kind: "same", host, saved: saved.length };
  const trusted = await confirmPresentedKey(
    presented,
    port === undefined ? { host } : { host, port },
    saved,
  );
  if (!trusted) return { kind: "declined" };
  const replaced = await replaceManagedExchangeHostKeyPin(
    id,
    presented.fingerprint,
    record,
  ).catch((cause: unknown) => {
    throw new ManagedSftpServerKeyNotSavedError({ cause });
  });
  return replaced === undefined
    ? { kind: "changed" }
    : { kind: "confirmed", record: replaced };
}

/**
 * Open the run connection of an SFTP exchange saved here: check the server's
 * key against the record's pin (or, attended and with no pin, against the key
 * the person at the page trusts, which is stored with the record before the
 * sign-in where the stored record still names the server), sign in through its
 * relay with what the person gave or this browser remembers, and meet the
 * partner in the exchange's folders. The SSH client loads here.
 *
 * @throws {UsageError} where the record holds no SFTP run, or the stored
 *   record has none ({@link MANAGED_SFTP_RECORD_REFUSALS}).
 * @throws {ManagedExchangeHeldError} where the run is unattended and `record`
 *   has no pin, before anything is read or dialed.
 * @throws {ManagedSftpAccountChangedError} where what was given, or `record`,
 *   names another host, port, user name or relay than the stored record does.
 * @throws {ManagedRunStoppedError} in its place on an unattended run.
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
  const attended = options.confirmPresentedKey !== undefined;
  if (!attended && awaitsSftpServerKey(record))
    throw new ManagedExchangeHeldError(record.id, "sftp-server-key");
  const credential = await runCredential(record, options.given, attended);
  const { openSftpRunConnection, browserSftpHostKeyProbe } =
    await import("../transport/sftpRunConnection");
  const endpoint = { relayUrl: target.relayUrl, ...credential };
  const { confirmPresentedKey, onRunNotice, peerWaitTimeoutMs, signal } =
    options;
  const probe = browserSftpHostKeyProbe({ relayUrl: target.relayUrl });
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
    { attended },
    {
      probe: (unpinned) => dialing(() => probe(unpinned)),
      confirmPresentedKey:
        confirmPresentedKey ?? (() => Promise.resolve(false)),
    },
  );
  if (newPin !== undefined)
    await persistManagedExchangeHostKeyPin(
      record.id,
      newPin,
      target.connection.server,
    );
  signal.throwIfAborted();
  const onReconnect = sftpReconnectNotices(
    options.onRunInformation,
    options.onRunNoticeWithdrawn,
  );
  return dialing(() =>
    openSftpRunConnection({
      ...endpoint,
      connection:
        peerWaitTimeoutMs === undefined
          ? connection
          : withRunPeerWait(connection, peerWaitTimeoutMs),
      signal,
      onReconnect,
      onSignedIn: options.given?.onAccepted,
      onPartnerFileTooOld: () => onRunNotice(PARTNER_FILE_TOO_OLD_RUN_NOTICE),
      onHostKeyRefusedAtClose: onRunNotice,
    }),
  );
}

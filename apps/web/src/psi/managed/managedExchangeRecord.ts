/**
 * The managed (recurring) exchange record: the browser-persisted state that lets
 * a two-party PPRL exchange run again without re-authoring or re-establishing a
 * shared secret. Pure and IndexedDB-free -- the record's shape, its Zod
 * validation, its checks and its migrations; each change to a record is in a
 * managedRecord*.ts file beside this one, and the IndexedDB CRUD layer is
 * {@link ./managedExchangeStore.ts}. Normative shape:
 * docs/spec/MANAGED_EXCHANGE_RECORD.md.
 *
 * Holds this party's exchange-file document verbatim (no `authentication`
 * block), the one at-rest secret, and a small set of local-only fields; never
 * input content or a row value. The document's terms change only as a
 * partner's terms change is taken on and as this party chooses the columns it
 * sends; the local fields beside it update in place.
 *
 * A record may hold no secret. A record without one is a CONFIGURATION ONLY --
 * settings to edit and export, running nowhere here -- and
 * {@link runnableManagedExchange} is the narrowing every path that needs a
 * secret takes (see docs/spec/MANAGED_EXCHANGE_RECORD.md, "The
 * configuration-only record"). Every record on a filedrop connection is one,
 * and holds no `side` either; so is an sftp one unless it was saved here from
 * a completed run and holds the relay its runs dial.
 */

import {
  FILE_HANDLING_SETTINGS,
  MATCHING_VALUE_TYPES,
  NO_DIRECT_CONNECTION_RELAYS,
} from "@alcove/failure-causes/failureCause";
import {
  HOST_KEY_FINGERPRINT_REGEX,
  MAX_RELAY_LOCATOR_URLS,
  RelayRegistrarSchema,
  SHARED_SECRET_REGEX,
  isTurnProviderEntry,
  readRelayUrlValue,
  relayUrlPortRefusal,
  splitRelayUrlValue,
  tokenMaxAgeDaysSchema,
} from "@alcove/connection-settings/connection";
import {
  MAX_SFTP_RELAY_URL_LENGTH,
  sftpRelayUrlRefusal,
} from "@alcove/connection-settings/sftpRelayUrl";
import {
  TURN_KEY_REFUSED_STATUSES,
  TURN_PROVIDERS,
} from "@alcove/connection-settings/turnProviders";
import {
  declaresLaterFormatVersion,
  migrateOnRead,
} from "@alcove/document-schema/formatMigration";
import { FINGERPRINT_REGEX } from "@alcove/signing/signing";
import { KEY_FILE_FIELD_SCHEMAS } from "@alcove/session/keyFile";
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import { MAX_REGISTRAR_RETRY_AFTER_SECONDS } from "@alcove/relay/relayRegistrarClient";
import { ROTATION_HISTORY_MAX_ENTRIES } from "@alcove/session/rotationHistory";
import { StoredRecordExchangeSpecSchema } from "@alcove/exchange-file/exchangeSpec";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";

import { z } from "zod";

import { APP_UPDATE_HOLDERS } from "@utils/appUpdateHolder";

import {
  StoredOwnRelaySchema,
  ownRelayUrlProblem,
} from "../transport/ownRelaySetting";
import { DEFAULT_RELAY_REFUSAL_CAUSES } from "../transport/defaultRelayRefusal";

import type {
  BlankMatchingColumn,
  FailureCauseOfKind,
  NoDirectConnectionRelay,
} from "@alcove/failure-causes/failureCause";
import type {
  ConnectionConfig,
  RelayRegistrar,
  SFTPConnectionConfig,
} from "@alcove/connection-settings/connection";
import type {
  OwnRelay,
  OwnRelayRead,
  OwnRelayUrlProblem,
} from "../transport/ownRelaySetting";
import type { AppUpdateHolder } from "@utils/appUpdateHolder";
import type { DefaultRelayRefusalCause } from "../transport/defaultRelayRefusal";
import type { DivergentPartnerCertificate } from "@alcove/exchange/signingChecks";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { FormatMigrations } from "@alcove/document-schema/formatMigration";
import type { KeyFile } from "@alcove/session/keyFile";
import type { RotationHistoryEntry } from "@alcove/session/rotationHistory";
import type { TurnKeyFailure } from "../transport/providerTurn";
import type { ZodType } from "zod";

/**
 * The `schemaVersion` literal this build writes. A reader migrates an earlier
 * version {@link MANAGED_EXCHANGE_MIGRATIONS} leads from and refuses any other
 * value. The literal moves for any change a page production has served would
 * refuse, or would read past and lose state by; a version production has not
 * served takes later changes. What v9 to v14 added, and the two
 * fields exempt from the rule: docs/spec/MANAGED_EXCHANGE_RECORD.md, Versioning.
 */
export const MANAGED_EXCHANGE_SCHEMA_VERSION = "alcove-managed-exchange/v14";

/** The v4 literal, the earliest a step leads from. */
const MANAGED_EXCHANGE_V4 = "alcove-managed-exchange/v4";

/** The v7 literal, which production builds wrote. */
const MANAGED_EXCHANGE_V7 = "alcove-managed-exchange/v7";

/** The v8 literal, which production builds wrote. */
const MANAGED_EXCHANGE_V8 = "alcove-managed-exchange/v8";

/** The v9 literal, which production builds wrote. */
const MANAGED_EXCHANGE_V9 = "alcove-managed-exchange/v9";

/** The v10 literal, which production builds wrote. */
const MANAGED_EXCHANGE_V10 = "alcove-managed-exchange/v10";

/** The v11 literal, which production builds wrote. */
const MANAGED_EXCHANGE_V11 = "alcove-managed-exchange/v11";

/** The v12 literal, which production builds wrote. */
const MANAGED_EXCHANGE_V12 = "alcove-managed-exchange/v12";

/** The v13 literal, which production builds wrote. */
const MANAGED_EXCHANGE_V13 = "alcove-managed-exchange/v13";

/**
 * The managed record's migrations, run in memory at every read of the store.
 * A migrated record is written at the current version by the next store
 * write that changes it, never by a read. A literal no step leads from is
 * refused. Why each step exists: docs/spec/MANAGED_EXCHANGE_RECORD.md,
 * Versioning.
 */
export const MANAGED_EXCHANGE_MIGRATIONS: FormatMigrations<string> =
  Object.freeze({
    fileName: "A saved exchange",
    versionField: "schemaVersion",
    current: MANAGED_EXCHANGE_SCHEMA_VERSION,
    steps: Object.freeze([
      Object.freeze({
        from: MANAGED_EXCHANGE_V4,
        to: MANAGED_EXCHANGE_SCHEMA_VERSION,
        migrate: (document: Record<string, unknown>) => ({
          ...document,
          signingIdentity: { ...NO_SIGNING_IDENTITY },
        }),
      }),
      Object.freeze({
        from: MANAGED_EXCHANGE_V7,
        to: MANAGED_EXCHANGE_SCHEMA_VERSION,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
      Object.freeze({
        from: MANAGED_EXCHANGE_V8,
        to: MANAGED_EXCHANGE_SCHEMA_VERSION,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
      Object.freeze({
        from: MANAGED_EXCHANGE_V9,
        to: MANAGED_EXCHANGE_SCHEMA_VERSION,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
      Object.freeze({
        from: MANAGED_EXCHANGE_V10,
        to: MANAGED_EXCHANGE_SCHEMA_VERSION,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
      Object.freeze({
        from: MANAGED_EXCHANGE_V11,
        to: MANAGED_EXCHANGE_SCHEMA_VERSION,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
      Object.freeze({
        from: MANAGED_EXCHANGE_V12,
        to: MANAGED_EXCHANGE_SCHEMA_VERSION,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
      Object.freeze({
        from: MANAGED_EXCHANGE_V13,
        to: MANAGED_EXCHANGE_SCHEMA_VERSION,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
    ]),
    unchangedStatement: "The saved exchange was not changed.",
    failureRemedy:
      "Remove it from the list of saved exchanges, then import its backup " +
      "file or set the exchange up again with your partner.",
  });

/**
 * The `artifactVersion` literal this build writes for the export/import
 * artifact (see {@link ./managedExchangeArtifact.ts}), versioned independently
 * of {@link MANAGED_EXCHANGE_SCHEMA_VERSION}. A reader migrates an earlier
 * version a step leads from and refuses any other value. The literal moves for
 * a member a restore needs that an older build would import the file without,
 * or that production served the current version without. What each version
 * added: docs/spec/MANAGED_EXCHANGE_CUSTODY.md, Export artifact.
 */
export const MANAGED_EXCHANGE_ARTIFACT_VERSION =
  "alcove-managed-exchange-backup/v8";

/**
 * Upper bound on the operator's {@link ManagedExchangeRecord.label}, in
 * characters (UTF-16 code units), enforced at write. The cap is the field's only
 * structural protection; keeping sensitive counterparty detail out of the label
 * is operator cooperation the app cannot enforce (see
 * docs/spec/MANAGED_EXCHANGE_RECORD.md, the `label` row).
 */
export const MAX_LABEL_LENGTH = 120;

/** The sides of a partnership. */
export const MANAGED_EXCHANGE_SIDES = ["inviter", "acceptor"] as const;

/** This party's side of the partnership, dispatching a re-run to the matching
 * rendezvous flow. Local-only: not the document's schema-only
 * `connection.role`. */
export type ManagedExchangeSide = (typeof MANAGED_EXCHANGE_SIDES)[number];

/** The channel whose command-line configuration this app runs: a live
 * browser-to-browser connection. A configuration imported on any other
 * channel holds settings only. */
export const MANAGED_RUN_CHANNEL = "webrtc";

/** The other channel a record runs over here: SFTP through the record's own
 * relay ({@link ManagedExchangeRecord.sftpRelayUrl}). */
export const MANAGED_SFTP_CHANNEL = "sftp";

/** A channel a stored document can name whose command-line configuration this
 * app does not run. */
export type ManagedElsewhereChannel = Exclude<
  ConnectionConfig["channel"],
  typeof MANAGED_RUN_CHANNEL
>;

/**
 * The channel of a configuration-only document's exchange when this app does
 * not run a configuration on it, or undefined for the channel it does. The
 * one place "does an imported configuration run here" is read off a
 * document's channel: every surface that withholds a configuration's run or
 * its key file for the channel's sake, and names the channel in saying so,
 * derives it from here. An SFTP exchange that holds a secret and a relay
 * runs ({@link managedSftpRunTarget}); its channel is not
 * read through this.
 */
export function channelThisAppDoesNotRun(
  exchangeFile: ExchangeSpec,
): ManagedElsewhereChannel | undefined {
  const { channel } = exchangeFile.connection;
  return channel === MANAGED_RUN_CHANNEL ? undefined : channel;
}

/** What an SFTP record's run connects with: its connection, whose credential
 * reference, if any, is the command line's and is not read here, and the
 * relay it reaches the server through. */
export interface ManagedSftpRunTarget {
  connection: SFTPConnectionConfig;
  relayUrl: string;
}

/**
 * The SFTP connection and relay a record's runs use, or undefined where the
 * record does not run over SFTP here. The record schema holds `sftpRelayUrl`
 * exactly beside a secret on an sftp connection.
 */
export function managedSftpRunTarget(
  record: Pick<ManagedExchangeRecord, "exchangeFile" | "sftpRelayUrl">,
): ManagedSftpRunTarget | undefined {
  if (record.sftpRelayUrl === undefined) return undefined;
  const { connection } = record.exchangeFile;
  if (connection.channel !== MANAGED_SFTP_CHANNEL) return undefined;
  return { connection, relayUrl: record.sftpRelayUrl };
}

const DEFAULT_SFTP_PORT = 22;

type SftpServerAddress = Pick<SFTPConnectionConfig["server"], "host" | "port">;

/** Whether `one` and `other` name one SFTP server: the same host text, and the
 * same port, a blank one being the default. */
export function sameSftpServer(
  one: SftpServerAddress,
  other: SftpServerAddress,
): boolean {
  return (
    one.host === other.host &&
    (one.port ?? DEFAULT_SFTP_PORT) === (other.port ?? DEFAULT_SFTP_PORT)
  );
}

/** The keys `record`'s SFTP server may present, none where none is confirmed. */
export function managedSftpHostKeyPins(
  record: Pick<ManagedExchangeRecord, "exchangeFile">,
): Array<string> {
  const { connection } = record.exchangeFile;
  return connection.channel === MANAGED_SFTP_CHANNEL
    ? [connection.server.hostKeyFingerprint ?? []].flat()
    : [];
}

/** Whether `one` and `other` hold the same host-key fingerprints, in any
 * order. */
export function sameHostKeyPins(
  one: ReadonlyArray<string>,
  other: ReadonlyArray<string>,
): boolean {
  const held = new Set(one);
  const otherHeld = new Set(other);
  return (
    held.size === otherHeld.size && [...held].every((pin) => otherHeld.has(pin))
  );
}

/** Whether both records run over SFTP here and sign in to the same host and port
 * under the same user name through the same relay, which decides the server a
 * run reaches. */
export function sameSftpAccountAndRelay(
  one: Pick<ManagedExchangeRecord, "exchangeFile" | "sftpRelayUrl">,
  other: Pick<ManagedExchangeRecord, "exchangeFile" | "sftpRelayUrl">,
): boolean {
  const target = managedSftpRunTarget(one);
  const otherTarget = managedSftpRunTarget(other);
  return (
    target !== undefined &&
    otherTarget !== undefined &&
    sameTargetAccountAndRelay(target, otherTarget)
  );
}

function sameTargetAccountAndRelay(
  one: ManagedSftpRunTarget,
  other: ManagedSftpRunTarget,
): boolean {
  const { server } = one.connection;
  const { server: otherServer } = other.connection;
  return (
    sameSftpServer(server, otherServer) &&
    server.username === otherServer.username &&
    sameSftpRelay(one, other)
  );
}

/** Whether two {@link managedSftpRunTarget} results go through one relay. */
export function sameSftpRelay(
  one: Pick<ManagedSftpRunTarget, "relayUrl">,
  other: Pick<ManagedSftpRunTarget, "relayUrl">,
): boolean {
  return new URL(one.relayUrl).href === new URL(other.relayUrl).href;
}

/** Whether two {@link managedSftpRunTarget} results sign in to one account
 * through one relay and pin the same server keys, or neither runs over SFTP
 * here. Their folders are not compared. */
export function sameSftpAccountRelayAndPins(
  one: ManagedSftpRunTarget | undefined,
  other: ManagedSftpRunTarget | undefined,
): boolean {
  if (one === undefined || other === undefined) return one === other;
  const pins = ({ connection }: ManagedSftpRunTarget) =>
    [connection.server.hostKeyFingerprint ?? []].flat();
  return (
    sameTargetAccountAndRelay(one, other) &&
    sameHostKeyPins(pins(one), pins(other))
  );
}

/** Whether `exchangeFile` runs over SFTP and names a credential, a reference
 * the command line reads and this browser does not. */
export function sftpDocumentNamesCredential(
  exchangeFile: ExchangeSpec,
): boolean {
  const { connection } = exchangeFile;
  return (
    connection.channel === MANAGED_SFTP_CHANNEL &&
    (connection.server.password !== undefined ||
      connection.server.privateKey !== undefined)
  );
}

/**
 * The browser signing identity a recurring exchange signs its receipts with:
 * the certificate fingerprint it is stored under in this browser
 * (`../signingIdentityStore.ts`), which is also this browser's own
 * fingerprint for the exchange. Its key is never in the record; a run loads
 * it by this fingerprint before connecting, and a run finding none stops
 * there.
 */
interface ManagedSigningIdentity {
  kind: "browser";
  fingerprint: string;
}

/** The `signingIdentity` of a record that signs nothing. */
interface ManagedSigningIdentityNone {
  kind: "none";
}

/** What the required `signingIdentity` field holds. */
export type ManagedSigningIdentityField =
  ManagedSigningIdentity | ManagedSigningIdentityNone;

/** The `signingIdentity` value of a record that signs nothing. */
export const NO_SIGNING_IDENTITY: ManagedSigningIdentityNone = {
  kind: "none",
};

/** The validator for the record's required `signingIdentity` field. */
const signingIdentityFieldSchema: ZodType<ManagedSigningIdentityField> =
  z.union([
    z
      .object({
        kind: z.literal("browser"),
        fingerprint: z.string().regex(FINGERPRINT_REGEX),
      })
      .strict(),
    z.object({ kind: z.literal("none") }).strict(),
  ]);

/**
 * The top-level document parts this app holds unchanged and may not run. A
 * `signing` block asks for a receipt, which this app signs only with a browser
 * identity the record names, so a run here without one would complete without
 * the receipt the document asks for -- unless its mode is `none`, which asks
 * for no receipt ({@link partAsksWhatThisAppLacks}).
 */
export const DOCUMENT_PARTS_THIS_APP_DOES_NOT_RUN = [
  "signing",
] as const satisfies ReadonlyArray<keyof ExchangeSpec>;

/** A top-level document part this app holds unchanged and cannot run. */
export type DocumentPartThisAppDoesNotRun =
  (typeof DOCUMENT_PARTS_THIS_APP_DOES_NOT_RUN)[number];

/** Whether `part`, as `exchangeFile` states it, asks for something this app
 * does not do. A `signing` block asks for a receipt unless its mode is `none`,
 * which this app meets by signing nothing; a `certificate` block is met where
 * the record names a browser identity. */
function partAsksWhatThisAppLacks(
  exchangeFile: ExchangeSpec,
  part: DocumentPartThisAppDoesNotRun,
  signingIdentity: ManagedSigningIdentityField,
): boolean {
  const stated = exchangeFile[part];
  if (stated === undefined || stated.mode === "none") return false;
  return signingIdentity.kind !== "browser";
}

/**
 * The parts of a document this app holds but cannot run, in a fixed order. The
 * one place "does this document run here" is read off its parts rather than
 * its channel: the record schema refuses a secret beside one, so a record
 * stating one is a configuration only, and every surface that withholds the
 * run for one names it from here. A part that asks for nothing this app lacks
 * -- a `signing` block whose mode is `none`, or a `certificate` one beside a
 * browser identity in `signingIdentity` -- is held unchanged and runs.
 */
export function documentPartsThisAppDoesNotRun(
  exchangeFile: ExchangeSpec,
  signingIdentity: ManagedSigningIdentityField = NO_SIGNING_IDENTITY,
): Array<DocumentPartThisAppDoesNotRun> {
  return DOCUMENT_PARTS_THIS_APP_DOES_NOT_RUN.filter((part) =>
    partAsksWhatThisAppLacks(exchangeFile, part, signingIdentity),
  );
}

/** The browser identity `record` signs with, or `undefined` where it signs
 * nothing. */
export function managedSigningFingerprint(
  record: Pick<ManagedExchangeRecord, "signingIdentity">,
): string | undefined {
  return record.signingIdentity.kind === "browser"
    ? record.signingIdentity.fingerprint
    : undefined;
}

/**
 * Upper bound on {@link ManagedExchangeSchedule.intervalDays}: an annual cadence,
 * the longest partnership recurrence the design serves. It also bounds how far
 * past any instant a window can fall, which is what lets every surface render an
 * admitted schedule without a fallback (see docs/spec/MANAGED_EXCHANGE_SCHEDULE.md,
 * the `intervalDays` row and "Every admitted schedule renders").
 */
export const MAX_SCHEDULE_INTERVAL_DAYS = 366;

/**
 * Upper bound on {@link ManagedExchangeSchedule.windowSeconds}, in seconds: half
 * a day. It is below the shortest period {@link MAX_SCHEDULE_INTERVAL_DAYS}'s
 * companion floor of one day admits, so no schedule this schema accepts can
 * place two windows over the same instant (see
 * docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, the `windowSeconds` row).
 */
export const MAX_SCHEDULE_WINDOW_SECONDS = 43_200;

/** How many run outcomes {@link ManagedExchangeRecord.recentRuns} keeps; the
 * oldest falls off as each new one is recorded. */
export const MAX_RECENT_RUNS = 10;

/** The recurrence period, run window, and miss bookkeeping the unattended path
 * executes. Every field is a timestamp, an integer duration, or a count -- no
 * free text, so the object cannot accumulate schedule narrative. */
export interface ManagedExchangeSchedule {
  /** ISO 8601 UTC instant of the first agreed window's open, the phase the
   * recurrence counts from. Both parties persist the same value. */
  anchor: string;
  /** Recurrence period in whole days (1 through
   * {@link MAX_SCHEDULE_INTERVAL_DAYS}): the run window opens every
   * `intervalDays` after `anchor`. */
  intervalDays: number;
  /** Run window width in seconds (1 through
   * {@link MAX_SCHEDULE_WINDOW_SECONDS}): window n is open from
   * `anchor + n * intervalDays` for this many seconds. */
  windowSeconds: number;
  /** ISO 8601 UTC open instant of the next window the runner plans to attempt,
   * persisted rather than recomputed so a reader sees the planned attempt. */
  nextWindow: string;
  /** Count of consecutive agreed windows that passed without a completed
   * handshake (at least 0), regardless of which side was absent. */
  consecutiveMisses: number;
  /** What is known of why those windows were missed. Absent where there are
   * none, or where an earlier build counted them. */
  missCauses?: ManagedScheduleMissCauses;
}

/** What is known of why the windows {@link
 * ManagedExchangeSchedule.consecutiveMisses} counts were missed. A window whose
 * cause is not known is in none of the counts. */
export interface ManagedScheduleMissCauses {
  /** The windows in which an attempt found no partner. */
  partnerAbsent: number;
  /** The windows that passed while this app was not running. */
  notRunning: number;
}

/** The causes of misses of which nothing is known. */
export const NO_KNOWN_MISS_CAUSES: ManagedScheduleMissCauses = {
  partnerAbsent: 0,
  notRunning: 0,
};

const MANAGED_EXCHANGE_RUN_OUTCOMES = [
  "succeeded",
  "failed",
  "desynced",
  "missed",
  "skipped",
] as const;

/** The outcome of a run, or of an agreed window no run occupied. Closed enum: a
 * benign `"missed"` window (a no-show on either side) is distinct from a
 * handshake that ran and failed (`"failed"`/`"desynced"`), and both are distinct
 * from `"skipped"` -- a due window an earlier build's scheduled runner declined
 * to open while the exchange was on hold, which connected to nobody and rotated
 * nothing. This build writes none and reads the ones a record lists. */
export type ManagedExchangeRunOutcome =
  (typeof MANAGED_EXCHANGE_RUN_OUTCOMES)[number];

const MANAGED_EXCHANGE_FAILURE_KINDS = [
  "auth",
  "transport",
  "storage",
  "custody-unreadable",
  "input",
  "terms-shortfall",
  "matching-column-blank",
  "too-large",
  "partner-set-too-large",
  "partner-refused-set",
  "partner-storage",
  "partner-refused-terms",
  "partner-protocol-refusal",
  "partner-data-unusable",
  "partner-refused-certificate",
  "partner-channel-not-reliable",
  "refused-partner-certificate",
  "partner-stopped-signing",
  "signing-identity-missing",
  "turn-provider-credential",
  "partner-stop-at-matching-start",
  "partner-stopped-responding",
  "shard-stalled",
  "shared-name",
  "message-write-unconfirmed",
  "sftp-connections-refused",
  "sftp-sessions-cut-off",
  "sftp-server-sent-too-much",
  "sftp-sign-in",
  "sftp-sign-in-key-unusable",
  "sftp-sign-in-missing",
  "sftp-server-key-changed",
  "other-run-files",
  "file-handling-mismatch",
  "no-direct-connection",
  "terms-change",
  "cancelled",
] as const;

/** For a non-succeeded outcome, the kind of failure. When each is recorded,
 * what the run sent, and its remedy: docs/spec/MANAGED_EXCHANGE_RUNS.md,
 * "The failure kinds". */
export type ManagedExchangeFailureKind =
  (typeof MANAGED_EXCHANGE_FAILURE_KINDS)[number];

const TOO_LARGE_BOUNDS = ["partner-ceiling", "webrtc-message"] as const;

/** Which bound a `"too-large"` refusal found a set over: `"partner-ceiling"`
 * for the most values the partner stated it can receive, `"webrtc-message"`
 * for the bytes one WebRTC message holds, kept a member because stored
 * records hold it; the record schema test pins that it still parses. */
type TooLargeBound = (typeof TOO_LARGE_BOUNDS)[number];

/** The changed server key a run stopped over: the fingerprints this browser
 * held for the SFTP server and the one the server presented. The server's own
 * bytes are not kept, only their digest. */
export interface ManagedChangedServerKey {
  /** The saved fingerprints the run checked the server by, at least one. */
  saved: ReadonlyArray<string>;
  presented: string;
  /** Present where the server had presented a saved key earlier in the same
   * run, so the run may have sent data before it stopped. */
  acceptedBefore?: true;
}

/** How the two sides' handling of the exchange files differed: the catalog's
 * `file-handling-mismatch` cause without its channel. It names no folder; the
 * document holds this side's. */
export type ManagedFileHandlingMismatch = Pick<
  FailureCauseOfKind<"file-handling-mismatch">,
  "setting" | "thisSideOn" | "separateFolders"
>;

/** How many records a completed run matched, as its output told this party. */
export interface ManagedMatchedRecords {
  count: number;
  /** Present where the count is the partner's report of a count-only run, not
   * one this browser computed. */
  reportedByPartner?: true;
}

/** Run bookkeeping the failure tiers and the run history read. Every field is a
 * timestamp, a duration, a closed enum, a boolean setting of this side's, a
 * marker present only as `true`, a fingerprint of a signing certificate or an
 * SFTP server's key, a name of this party's own input column, which the
 * document's metadata holds too, or the count of matched records a completed
 * run gave this party. No field holds a row value or says which records
 * matched. What each optional member changes in what is shown:
 * docs/spec/MANAGED_EXCHANGE_RUNS.md, "The other members of an entry". */
export interface ManagedExchangeLastRun {
  /** ISO 8601 UTC instant of the run. */
  at: string;
  /** The run's outcome. */
  outcome: ManagedExchangeRunOutcome;
  /** For a non-succeeded outcome, the kind of failure; absent on success. */
  failureKind?: ManagedExchangeFailureKind;
  /** Present only on a `"terms-shortfall"` failure whose input file read as ONE
   * column -- the shape a file separated by something other than the delimiter
   * this record reads it by comes out as. */
  singleColumnInput?: true;
  /** Present on a `"matching-column-blank"` failure: the columns of this
   * party's input the keys match on that held no value in any row, without one
   * whose name is over {@link MAX_NAME_LENGTH} characters, and absent where
   * that leaves none. */
  blankColumns?: ReadonlyArray<BlankMatchingColumn>;
  /** Present only on an `"input"` failure whose input file was over the size
   * the app reads. */
  oversizedInput?: true;
  /** Present only on an `"input"` failure whose folder held no input file. */
  missingInput?: true;
  /** Present only on a `"missed"` entry the catch-up at a wake wrote for a
   * window that passed while this app was not running. */
  appNotRunning?: true;
  /** Present only on a `"too-large"` failure: which bound the set was over. */
  tooLargeBound?: TooLargeBound;
  /** Present only on a `"too-large"` failure whose run could not count the
   * set it had to send, so no bound was found crossed. */
  setUncounted?: true;
  /** Present on a `"partner-refused-set"` failure, and on a
   * `"partner-set-too-large"` one -- the partner's abort in place of its set,
   * or this browser's refusal of the set's first part -- where sets of this
   * party's may have been sent. An entry stored without it stopped at the
   * terms exchange. */
  refusedInRound?: true;
  /** Present only on a `"succeeded"` run whose key exchange completed under
   * a previous secret, this side's or its partner's: the run healed one cut
   * between the two saves of a rotation. The run history states the heal
   * ({@link ./managedHealNote.ts}). */
  healedCutRotation?: true;
  /** Present only on a `"storage"` failure whose partner saved the next
   * secret first and completed the key exchange under its previous secret,
   * which shows that it keeps one: the next run can still reach the partner
   * under the secret this run used. */
  nextRunHeals?: true;
  /** Present on a `"turn-provider-credential"` failure: which provider's TURN
   * key stopped the run, and why. */
  turnKeyFailure?: TurnKeyFailure;
  /** Present only on a `"refused-partner-certificate"` failure where the
   * partner presented a certificate other than the pin: the pin the run
   * checked and the fingerprint presented, both digests this browser holds or
   * derived (`trustablePartnerCertificate`,
   * {@link ./managedRecordPartnerCertificate.ts}). */
  partnerCertificate?: DivergentPartnerCertificate;
  /** Present on a `"sftp-server-key-changed"` failure. */
  changedServerKey?: ManagedChangedServerKey;
  /** Present only on an `"other-run-files"` failure where the run stated the
   * age, in milliseconds, past which a run ignores the files that stopped it.
   * No field holds a file's or a folder's name. */
  filesIgnoredPastAgeMs?: number;
  /** Present on a `"file-handling-mismatch"` failure. */
  fileHandling?: ManagedFileHandlingMismatch;
  /** Present on a `"succeeded"` run whose output told this party how many
   * records matched, zero included. Absent where only the partner receives the
   * result, and in an entry an earlier build wrote. */
  matchedRecords?: ManagedMatchedRecords;
  /** Present only on a `"cancelled"` run stopped over the partner's changed
   * terms, which a run meets before any linkage key or payload. */
  stoppedAtTerms?: true;
  /** Present on a `"no-direct-connection"` failure: what the run had of a
   * relay. */
  noDirectConnectionRelay?: NoDirectConnectionRelay;
  /** Present only on a `"no-direct-connection"` failure, or a `"transport"` one
   * whose connection did not open, where the build offers its own relay server
   * and the run left it off. */
  defaultRelayOff?: true;
}

/** What a `"too-large"` failure records about the set it refused. */
export type TooLargeReading = Pick<
  ManagedExchangeLastRun,
  "tooLargeBound" | "setUncounted"
>;

/** The failure kinds that raise a standing condition
 * ({@link ManagedStandingConditionKind}). */
export const MANAGED_STANDING_CONDITION_KINDS = [
  "auth",
  "storage",
  "partner-storage",
] as const satisfies ReadonlyArray<ManagedExchangeFailureKind>;

/** The failure kinds that raise a standing condition: a rotation this device
 * could not save (`"storage"`, which may have left the two parties on different
 * secrets), a rotation the partner could not save (`"partner-storage"`, which
 * did), and a handshake that failed closed (`"auth"`). A strict subset of
 * {@link ManagedExchangeFailureKind}: every other kind is answered by an act on
 * this device, so `lastRun` accounts for it whole. */
export type ManagedStandingConditionKind =
  (typeof MANAGED_STANDING_CONDITION_KINDS)[number];

/** Evidence that this device's secret may no longer be the partnership's, raised
 * by a run and unanswered since. It stands BESIDE `lastRun` rather than inside
 * it because `lastRun` holds one run: the next run's stamp replaces it, so a
 * no-show or a later success would otherwise carry the evidence off with the
 * entry that held it. No free text, like every other bookkeeping field -- two
 * instants and two closed enums at most. Its normative shape is in
 * docs/spec/MANAGED_EXCHANGE_RECORD.md, the `standingCondition` row, and what
 * clears it in docs/spec/MANAGED_EXCHANGE_RUNS.md, "The standing condition". */
export interface ManagedStandingCondition {
  /** ISO 8601 UTC instant of the run whose failure raised it. */
  since: string;
  /** The failure kind that raised it. */
  kind: ManagedStandingConditionKind;
}

/** The `standingCondition` of a record holding none. The field is required, so a
 * record states that no condition stands rather than leaving the field out, and
 * a reader never has to tell that state from a record written by something that
 * did not know the field. */
interface ManagedStandingConditionNone {
  /** The closed enum's unset member; a raised condition takes one of the
   * {@link ManagedStandingConditionKind}s, with the instant that raised it. */
  kind: "none";
}

/** What the required `standingCondition` field holds: a raised condition, or the
 * explicit none form. */
type ManagedStandingConditionField =
  ManagedStandingCondition | ManagedStandingConditionNone;

/** The `standingCondition` value of a record with none standing. */
export const NO_STANDING_CONDITION: ManagedStandingConditionNone = {
  kind: "none",
};

/** A scheduled window whose run started on the app version this page loaded
 * while a newer one was waiting, because something held the update back. Its
 * normative shape: docs/spec/MANAGED_EXCHANGE_RECORD.md, the `heldAppUpdate`
 * row. */
export interface ManagedHeldAppUpdate {
  kind: "held";
  /** ISO 8601 UTC instant the window's first attempt was about to start. */
  at: string;
  /** What held the update back, in display order, at least one. */
  holders: ReadonlyArray<AppUpdateHolder>;
}

/** The `heldAppUpdate` of a record whose last scheduled run held nothing back,
 * or that has made none. */
interface ManagedHeldAppUpdateNone {
  kind: "none";
}

/** What the required `heldAppUpdate` field holds. */
export type ManagedHeldAppUpdateField =
  ManagedHeldAppUpdate | ManagedHeldAppUpdateNone;

/** The `heldAppUpdate` value of a record holding none. */
export const NO_HELD_APP_UPDATE: ManagedHeldAppUpdateNone = { kind: "none" };

/** A scheduled window whose run went ahead without the default relay because
 * its registrar did not enroll it. Its normative shape:
 * docs/spec/MANAGED_EXCHANGE_RECORD.md, the `defaultRelayRefusal` row. */
interface ManagedDefaultRelayRefusal {
  kind: "refused";
  /** ISO 8601 UTC instant the enrollment failed. */
  at: string;
  cause: DefaultRelayRefusalCause;
  /** The registrar's `Retry-After` wait, counted from `at`, where it stated
   * one. */
  retryAfterSeconds?: number;
}

/** The `defaultRelayRefusal` of a record whose last scheduled run enrolled at
 * the default relay, or did not try to. */
interface ManagedDefaultRelayRefusalNone {
  kind: "none";
}

/** What the required `defaultRelayRefusal` field holds. */
export type ManagedDefaultRelayRefusalField =
  ManagedDefaultRelayRefusal | ManagedDefaultRelayRefusalNone;

/** The `defaultRelayRefusal` value of a record holding none. */
export const NO_DEFAULT_RELAY_REFUSAL: ManagedDefaultRelayRefusalNone = {
  kind: "none",
};

/**
 * A managed exchange record: the minimal state this party's browser retains so a
 * recurring exchange with the same partner over the same terms can run again. It
 * is not a saved copy of the exchange's inputs or outputs. See
 * docs/spec/MANAGED_EXCHANGE_RECORD.md for the field-by-field shape.
 */
export interface ManagedExchangeRecord {
  /** The v14 literal; a reader migrates an earlier version or refuses it (see
   * {@link MANAGED_EXCHANGE_SCHEMA_VERSION}). */
  schemaVersion: typeof MANAGED_EXCHANGE_SCHEMA_VERSION;
  /** Locally-generated identifier for this managed exchange, distinct from any
   * rendezvous id. Used only to name the record in local UI; never sent. */
  id: string;
  /** Operator-supplied display name, at most {@link MAX_LABEL_LENGTH}
   * characters (enforced at write). Local only; never sent. */
  label: string;
  /**
   * This party's exchange-file document, verbatim: the validated
   * {@link ExchangeSpec} both applications share. Contains no `authentication`
   * block (the secret lives in {@link sharedSecret}) and its connection block is
   * composed from a credential-free locator (see
   * `composeManagedExchangeFile`, ./managedRecordBuild.ts), except an sftp
   * record's: a
   * configuration-only one holds the imported connection with each credential
   * as an `@path` reference (./managedCommandLineDocument.ts), and one that
   * runs here holds the connection its saved run used, with no credential.
   */
  exchangeFile: ExchangeSpec;
  /** This party's side of the partnership; dispatches a webrtc re-run to the
   * matching rendezvous flow. Present exactly when the connection is webrtc or
   * the record runs over sftp here: sftp and filedrop connections name no
   * `role`, so a configuration imported on one of them has no side to record.
   * An sftp run's handshake role comes from the shared directory, not from
   * this field. */
  side?: ManagedExchangeSide;
  /** The SFTP relay's `wss:` url this exchange's runs reach the server
   * through: the relay the run it was saved from dialed. Present exactly
   * beside a {@link sharedSecret} on an sftp connection; a change to this
   * browser's own SFTP relay setting does not move it. */
  sftpRelayUrl?: string;
  /**
   * A persisted pointer to the exchange's working folder, held where the File
   * System Access API exists. A run reads its input from the one file there named
   * `input.csv` (`MANAGED_INPUT_FILE_NAME`, ./managedInputHandle.ts), resolved
   * afresh each run, and a run with nobody present writes its results CSV beside
   * it; the folder is never enumerated. A reference, never a copy: no input
   * content or row value persists. Taken under an operator gesture, never at run
   * time (the picker needs one). Absent on browsers without the API and in any
   * imported record (the handle is a device- and profile-local platform object
   * stored by structured clone, with no serialization).
   */
  workingDirectoryHandle?: FileSystemDirectoryHandle;
  /** The current rotated shared secret (base64url, 43 chars / 32 bytes), matching
   * {@link SHARED_SECRET_REGEX}. The one at-rest secret in the record.
   *
   * Absent in a CONFIGURATION-ONLY record -- one imported from a command-line
   * `alcove.yaml` whose `.alcove.key` stayed on the machine that runs it. Such
   * a record holds settings to edit and export, and its absent secret is what
   * withholds every run here: {@link runnableManagedExchange} is the one
   * narrowing to the record shape the run, rotation, re-invite, and backup paths
   * take, so a configuration-only record cannot be handed to any of them.
   * Present only on a webrtc connection, or on an sftp one beside
   * {@link sftpRelayUrl}, and only beside a document stating no part this app
   * cannot run ({@link documentPartsThisAppDoesNotRun}), so a record on
   * filedrop or stating such a part is a configuration only. */
  sharedSecret?: string;
  /** ISO 8601 UTC instant after which {@link sharedSecret} must not be used;
   * absent means no bound is in force. A re-invite stamps the earlier of its
   * invitation's expiry and the {@link tokenMaxAgeDays} stamp; a run stamps the
   * policy alone. */
  expires?: string;
  /** The operator's max-token-age policy, off by default: absent means no bound.
   * When set, each successful run stamps {@link expires} this many days out. */
  tokenMaxAgeDays?: number;
  /** The partnership-agreed run schedule the unattended path executes; absent for
   * an exchange run attended-only. */
  schedule?: ManagedExchangeSchedule;
  /** Run bookkeeping; absent until the first run records an outcome. */
  lastRun?: ManagedExchangeLastRun;
  /** The outcomes recorded in {@link lastRun}, newest first and at most
   * {@link MAX_RECENT_RUNS}, kept for the exchange's page to show. Every
   * `lastRun` write puts its entry at the head; nothing that drops `lastRun`
   * drops these. Optional: where absent, the list starts from `lastRun`.
   * The standing-condition model reads it: the rule that clears a failed-save
   * condition on a later success (`standingConditionClearedBySuccess`),
   * the rule by which an `"auth"` raise replaces one (`authRaiseReplaces`, both
   * in {@link ./managedRecordLastRun.ts}),
   * and the failure tiers (`storageReach` and `partnerStorageReach` in
   * `managedFailureTiers.ts`). So does the warning over partner data a run
   * could not use, whose entry stays listed until a run succeeds
   * (`boundedRecentRuns`). A run past {@link MAX_RECENT_RUNS} is no longer
   * listed, so those readers count it as not having happened. */
  recentRuns?: ReadonlyArray<ManagedExchangeLastRun>;
  /** ISO 8601 UTC instant a run began a key exchange that has not saved its
   * rotated secret: written before the key exchange starts and removed by the
   * write that stores the rotated secret, so it outlives a run that stopped
   * between the two. Absent while no rotation is in flight. */
  rotationInFlightSince?: string;
  /** The relay registrar this browser enrolled the exchange at: where a run
   * that relays through the exchange's own relay registers the relay key
   * derived from each rotated secret. Holds no credential; the relay-owner
   * token is asked for at enrollment and kept nowhere. Absent while the
   * exchange is not enrolled. */
  relayRegistrar?: RelayRegistrar;
  /** ISO 8601 UTC instant the secret this record holds was rotated to, while
   * the relay registrar has not confirmed that it holds the relay key derived
   * from it: written by the rotation write itself and removed once the
   * registrar confirms, so a record still holding it at the next run records a
   * registration that run retries before it dials. */
  relayRegistrationPendingSince?: string;
  /** Why the registration {@link relayRegistrationPendingSince} records cannot
   * be confirmed by a run, held only beside it: `"reinvite"` when a re-invite
   * replaced the secret and the registrar did not confirm the fresh secret's
   * key, so the key it holds is derived from a secret this record no longer
   * holds. Absent beside the marker, a registration signed under the current
   * key can confirm it. */
  relayRegistrationPendingReason?: ManagedRelayRegistrationPendingReason;
  /** The exchange's own relays: the TURN and STUN urls and the WebSocket
   * relay url its runs list beside the invitation's, and its re-invites name.
   * Holds no credential. Absent while it names none. */
  ownRelay?: OwnRelay;
  /** Present, as `true`, where the exchange's runs and re-invites use the
   * relay server a build offers switched off (`defaultRelayInUse`);
   * absent, they leave it off. */
  defaultRelayOn?: true;
  /** The verifiers of the secrets this record retired, newest first and at
   * most {@link ROTATION_HISTORY_MAX_ENTRIES}: each run's rotation write and
   * each re-invite puts the retired secret's entry at the head
   * (`rotationHistoryAfterRetiring`, ./managedRecordRotation.ts), and a record
   * saved after a
   * completed run starts with the entry of the invitation's secret that run
   * retired. Never a retired secret itself. Absent while the record has
   * retired none. */
  rotationHistory?: ReadonlyArray<RotationHistoryEntry>;
  /** The secret the last run's key exchange used, kept by that run's rotation
   * write when this side was its initiator, until the partner's first frame
   * after the terms exchange shows it saved the next secret too
   * (`applyManagedExchangePreviousSecretDropped`, ./managedRecordRotation.ts).
   * A run cut between
   * the two saves leaves it, so the next run can still meet a partner that
   * did not save. Never in an export. Absent while none is held. */
  previousSharedSecret?: string;
  /** The `expires` {@link previousSharedSecret} had as the current secret;
   * held only beside it. */
  previousExpires?: string;
  /** The unanswered standing condition an `auth`, `storage`, or
   * `partner-storage` failure raised, or
   * {@link NO_STANDING_CONDITION} while none stands. Cleared by the operator's
   * explicit clear-and-acknowledge, by a re-invite, or with the record itself --
   * never by a no-show. A successful run clears a `storage` or
   * `partner-storage` condition, and never an `auth`
   * one. */
  standingCondition: ManagedStandingConditionField;
  /** Whether the last scheduled window that made an attempt started it on this
   * page's older code while a newer version waited, and what held that version
   * back; {@link NO_HELD_APP_UPDATE} where it started on the current code or
   * no window has. Written only by the window's own bookkeeping. */
  heldAppUpdate: ManagedHeldAppUpdateField;
  /** Why the last scheduled window that made an attempt went ahead without
   * the default relay, from its latest attempt that tried to enroll there;
   * {@link NO_DEFAULT_RELAY_REFUSAL} where that attempt enrolled, none tried,
   * or no window has. Written only by the window's own bookkeeping. */
  defaultRelayRefusal: ManagedDefaultRelayRefusalField;
  /** The browser identity the exchange signs its receipts with, held exactly
   * beside a secret and a document whose `signing` block is in `certificate`
   * mode; {@link NO_SIGNING_IDENTITY} where it signs nothing. The partner pin
   * is the document's own `signing.partnerFingerprint`. */
  signingIdentity: ManagedSigningIdentityField;
}

/**
 * The canonical `schedule` validator, with the schema's own bounds
 * (`intervalDays` from 1 to {@link MAX_SCHEDULE_INTERVAL_DAYS}, `windowSeconds`
 * from 1 to {@link MAX_SCHEDULE_WINDOW_SECONDS}, `consecutiveMisses` at least 0).
 * Exported so the export/import artifact reuses it rather than re-declaring a
 * laxer copy -- a tampered artifact with `intervalDays: 0` must be rejected
 * exactly as a stored record would be.
 *
 * Within these bounds, the next window off any anchor the schema admits lands on
 * a calendar `Intl` can format, so no display has a fallback for a recurrence
 * whose instants no calendar has (see {@link ../../recurring/scheduleSurfacingModel.ts}).
 */
export const scheduleSchema: ZodType<ManagedExchangeSchedule> = z.object({
  anchor: z.iso.datetime(),
  intervalDays: z.int().min(1).max(MAX_SCHEDULE_INTERVAL_DAYS),
  windowSeconds: z.int().min(1).max(MAX_SCHEDULE_WINDOW_SECONDS),
  nextWindow: z.iso.datetime(),
  consecutiveMisses: z.int().min(0),
  missCauses: z
    .object({
      partnerAbsent: z.int().min(0),
      notRunning: z.int().min(0),
    })
    .optional(),
});

/** The instant a stored ISO datetime denotes, or `NaN` for a string the
 * validators above would not admit as one: unparseable, or having no UTC
 * designator (they take `Z`, never a bare offset). Without the designator,
 * `Date.parse` reads the wall clock against the host zone -- five hours off
 * under America/New_York -- so the same record would name a different instant
 * on every machine that read it. Shared with the schedule arithmetic, which
 * reads these same fields and must land on the same moments (see
 * {@link ./managedSchedule.ts}). */
export function parseStoredInstant(value: string): number {
  return value.endsWith("Z") ? Date.parse(value) : Number.NaN;
}

/** The canonical `lastRun` validator. Exported so the export/import artifact
 * reuses it rather than re-declaring a laxer copy. Every earlier `outcome` and
 * `failureKind` remains a member of its enum, so a record written before a value
 * was added still reads and tiers exactly as it did. A value added to either
 * enum after production served a version moves
 * {@link MANAGED_EXCHANGE_SCHEMA_VERSION}, since that version's reader refuses
 * the value. An artifact holding a value
 * this reader does not know is refused whole rather than read with the value
 * dropped -- the reader-rejects-unknown rule. `singleColumnInput`,
 * `oversizedInput`, `missingInput`, `appNotRunning`, `setUncounted`,
 * `refusedInRound`, `healedCutRotation`, `nextRunHeals`, `stoppedAtTerms`, and
 * `defaultRelayOff`
 * are admitted only as `true`, so none can hold a reading its absence already
 * states. */
export const lastRunSchema: ZodType<ManagedExchangeLastRun> = z.object({
  at: z.iso.datetime(),
  outcome: z.enum(MANAGED_EXCHANGE_RUN_OUTCOMES),
  failureKind: z.enum(MANAGED_EXCHANGE_FAILURE_KINDS).optional(),
  singleColumnInput: z.literal(true).optional(),
  blankColumns: z
    .array(
      z
        .strictObject({
          name: z.string().min(1).check(maxCodeUnits(MAX_NAME_LENGTH)),
          type: z.enum(MATCHING_VALUE_TYPES),
          lastFourOnly: z.literal(true).optional(),
        })
        .refine(
          ({ type, lastFourOnly }) =>
            lastFourOnly === undefined || type === "ssn",
          { message: "a last-four mark stands only beside the type ssn" },
        ),
    )
    .min(1)
    .optional(),
  oversizedInput: z.literal(true).optional(),
  missingInput: z.literal(true).optional(),
  appNotRunning: z.literal(true).optional(),
  tooLargeBound: z.enum(TOO_LARGE_BOUNDS).optional(),
  setUncounted: z.literal(true).optional(),
  refusedInRound: z.literal(true).optional(),
  healedCutRotation: z.literal(true).optional(),
  nextRunHeals: z.literal(true).optional(),
  turnKeyFailure: z
    .strictObject({
      provider: z.enum(TURN_PROVIDERS),
      reason: z.literal(["no-token", ...TURN_KEY_REFUSED_STATUSES]),
    })
    .optional(),
  partnerCertificate: z
    .strictObject({
      pinned: z.string().regex(FINGERPRINT_REGEX),
      presented: z.string().regex(FINGERPRINT_REGEX),
    })
    .optional(),
  changedServerKey: z
    .strictObject({
      saved: z.array(z.string().regex(HOST_KEY_FINGERPRINT_REGEX)).min(1),
      presented: z.string().regex(HOST_KEY_FINGERPRINT_REGEX),
      acceptedBefore: z.literal(true).optional(),
    })
    .optional(),
  filesIgnoredPastAgeMs: z.int().positive().optional(),
  fileHandling: z
    .strictObject({
      setting: z.enum(FILE_HANDLING_SETTINGS),
      thisSideOn: z.boolean(),
      separateFolders: z.literal(true).optional(),
    })
    .optional(),
  matchedRecords: z
    .strictObject({
      count: z.int().min(0),
      reportedByPartner: z.literal(true).optional(),
    })
    .optional(),
  stoppedAtTerms: z.literal(true).optional(),
  noDirectConnectionRelay: z.enum(NO_DIRECT_CONNECTION_RELAYS).optional(),
  defaultRelayOff: z.literal(true).optional(),
});

/** The canonical `standingCondition` validator. Exported so the export/import
 * artifact reuses it rather than re-declaring a laxer copy: the condition travels
 * with the record, since an export that dropped it would clear a state only the
 * operator, a re-invite, or a delete may clear. */
export const standingConditionSchema: ZodType<ManagedStandingCondition> = z
  .object({
    since: z.iso.datetime(),
    kind: z.enum(MANAGED_STANDING_CONDITION_KINDS),
  })
  .strict();

/** A stored record, or a backup's `local` block, that an earlier build put on
 * hold: its standing condition holds the operator's suspected-compromise
 * answer. */
const storedHoldSchema = z.object({
  standingCondition: z.strictObject({
    since: z.iso.datetime(),
    kind: z.enum(MANAGED_STANDING_CONDITION_KINDS),
    response: z.strictObject({
      kind: z.literal("compromise"),
      at: z.iso.datetime(),
    }),
  }),
});

/**
 * `value`, a stored record or a backup's `local` block, with an earlier build's
 * hold dropped and its schedule with it, so no scheduled run starts until the
 * operator turns the schedule on. The condition stays as an `"auth"` one, the
 * failure the operator answered, which no later success clears. A value holding
 * no hold is returned as it is.
 */
export function withoutStoredHold(value: unknown): unknown {
  const hold = storedHoldSchema.safeParse(value);
  if (!hold.success) return value;
  const next: Record<string, unknown> = {
    ...(value as Record<string, unknown>),
    standingCondition: {
      since: hold.data.standingCondition.since,
      kind: "auth",
    },
  };
  delete next.schedule;
  return next;
}

/** The canonical validator for the record's required `standingCondition` field:
 * a raised condition, or the none form. The artifact validates the raised shape
 * alone, its own field being optional and omitted where none stands. */
const standingConditionFieldSchema: ZodType<ManagedStandingConditionField> =
  z.union([
    standingConditionSchema,
    z.object({ kind: z.literal("none") }).strict(),
  ]);

/** The validator for the record's required `heldAppUpdate` field. */
const heldAppUpdateFieldSchema: ZodType<ManagedHeldAppUpdateField> = z.union([
  z
    .object({
      kind: z.literal("held"),
      at: z.iso.datetime(),
      holders: z
        .array(z.enum(APP_UPDATE_HOLDERS))
        .min(1)
        .refine((holders) => new Set(holders).size === holders.length, {
          message: "heldAppUpdate names each holder once",
        }),
    })
    .strict(),
  z.object({ kind: z.literal("none") }).strict(),
]);

/** The validator for the record's required `defaultRelayRefusal` field. */
const defaultRelayRefusalFieldSchema: ZodType<ManagedDefaultRelayRefusalField> =
  z.union([
    z
      .object({
        kind: z.literal("refused"),
        at: z.iso.datetime(),
        cause: z.enum(DEFAULT_RELAY_REFUSAL_CAUSES),
        retryAfterSeconds: z
          .number()
          .int()
          .min(0)
          .max(MAX_REGISTRAR_RETRY_AFTER_SECONDS)
          .optional(),
      })
      .strict(),
    z.object({ kind: z.literal("none") }).strict(),
  ]);

/**
 * `document`, the exchange-file document of a stored record or a backup, with a
 * signing mode of `session-derived` read as `none`. Builds that knew the mode
 * stored it and never signed with it. An imported alcove.yaml does not pass
 * through here, so one naming the mode is refused.
 */
export function withSessionDerivedSigningOff(document: unknown): unknown {
  if (typeof document !== "object" || document === null) return document;
  const { signing } = document as { signing?: { mode?: unknown } | null };
  return signing?.mode === "session-derived"
    ? { ...document, signing: { ...signing, mode: "none" } }
    : document;
}

/**
 * The persisted exchange-file document, validated when a record is read back: a
 * full {@link ExchangeSpec} that additionally must hold no `authentication`
 * block. The secret lives in {@link ManagedExchangeRecord.sharedSecret}, never in
 * the document, so a stored record cannot smuggle a secret through the document
 * half. Guards the read path against a hand-edited or corrupted store;
 * composition never produces the block (see `composeManagedExchangeFile`,
 * ./managedRecordBuild.ts).
 * A relay url list holding a url the library refuses is kept as stored
 * ({@link StoredRecordExchangeSpecSchema}), and {@link managedRelayUrlHold}
 * holds the record's runs while it stands.
 */
const persistedExchangeFileSchema = z.preprocess(
  withSessionDerivedSigningOff,
  StoredRecordExchangeSpecSchema.refine(
    (spec) => spec.authentication === undefined,
    { message: "exchangeFile must not contain an authentication block" },
  ),
);

/**
 * The `.alcove.key` fields ({@link KeyFile}). The artifact's key half and the
 * key file this app writes are the fields without the rotation-in-flight marker
 * ({@link ManagedExchangeKeyPair}), so a record's secret half maps onto a valid
 * `.alcove.key` and one read back maps onto a record.
 */
export type ManagedExchangeKeyFields = KeyFile;

/** The key fields without the command line's rotation-in-flight marker and
 * previous secret: what the export artifact's key block and the key file this
 * app writes hold. */
export type ManagedExchangeKeyPair = Omit<
  KeyFile,
  "rotationInFlightSince" | "previousSharedSecret" | "previousExpires"
>;

/** The rotation history's validator, for the record and the artifact's key
 * block: the key file's entry shape, at most
 * {@link ROTATION_HISTORY_MAX_ENTRIES} entries. */
const rotationHistorySchema: ZodType<Array<RotationHistoryEntry>> =
  KEY_FILE_FIELD_SCHEMAS.rotationHistory
    .unwrap()
    .max(ROTATION_HISTORY_MAX_ENTRIES);

/**
 * The key pair's validator, for the export artifact's key block:
 * `sharedSecret`, an optional ISO 8601 `expires`, an optional pending relay
 * registration, and an optional rotation history, each held to the key file's
 * own field schema. Strict, so an artifact whose key block holds the
 * rotation-in-flight marker or a previous secret, which the artifact never
 * holds, is refused rather than read with the field dropped.
 */
export const keyPairFieldsSchema: ZodType<ManagedExchangeKeyPair> = z
  .object({
    sharedSecret: KEY_FILE_FIELD_SCHEMAS.sharedSecret,
    expires: KEY_FILE_FIELD_SCHEMAS.expires,
    relayRegistrationPendingSince:
      KEY_FILE_FIELD_SCHEMAS.relayRegistrationPendingSince,
    rotationHistory: rotationHistorySchema.optional(),
  })
  .strict();

/** The record fields whose empty state is the form `{ kind: "none" }`. */
type NoneFormField = {
  [K in keyof ManagedExchangeRecord]-?: [
    Extract<ManagedExchangeRecord[K], { kind: "none" }>,
  ] extends [never]
    ? never
    : K;
}[keyof ManagedExchangeRecord];

/** A field the configuration-only rule binds to the secret's presence, with
 * the name its refusal gives it where that is not the field's own. `noneForm`
 * marks a field whose empty state is its none form rather than absence. */
type SecretBoundField = { named?: string } & (
  | { field: NoneFormField; noneForm: true }
  | {
      field: Exclude<keyof ManagedExchangeRecord, NoneFormField>;
      noneForm?: undefined;
    }
);

/**
 * The fields the configuration-only rule binds to the secret's presence: a
 * record without a `sharedSecret` holds none of them ({@link
 * secretBoundFieldHeld}).
 */
const SECRET_BOUND_FIELDS: ReadonlyArray<SecretBoundField> = [
  { field: "expires" },
  { field: "schedule" },
  { field: "lastRun" },
  { field: "recentRuns" },
  { field: "rotationInFlightSince" },
  { field: "relayRegistrar" },
  { field: "relayRegistrationPendingSince" },
  { field: "ownRelay" },
  { field: "defaultRelayOn" },
  { field: "rotationHistory" },
  { field: "previousSharedSecret" },
  { field: "heldAppUpdate", noneForm: true, named: "held app update" },
  {
    field: "defaultRelayRefusal",
    noneForm: true,
    named: "default relay refusal",
  },
  { field: "signingIdentity", noneForm: true, named: "signing key" },
  { field: "workingDirectoryHandle", named: "platform handle" },
];

/** Whether `record` holds the secret-bound field `bound` names: present, or
 * where the field has a none form, in another form. */
function secretBoundFieldHeld(
  record: ManagedExchangeRecord,
  bound: SecretBoundField,
): boolean {
  return bound.noneForm === true
    ? record[bound.field].kind !== "none"
    : record[bound.field] !== undefined;
}

/** The server fields an sftp document states a credential in. */
const SFTP_CREDENTIAL_FIELDS = [
  "password",
  "privateKey",
  "privateKeyPassphrase",
] as const satisfies ReadonlyArray<keyof SFTPConnectionConfig["server"]>;

/** Whether an sftp document states no credential but as an `@path` reference,
 * a file on the command line's machine that a run here never reads. */
function sftpDocumentStatesNoLiteralCredential(
  exchangeFile: ExchangeSpec,
): boolean {
  const { connection } = exchangeFile;
  return (
    connection.channel === MANAGED_SFTP_CHANNEL &&
    SFTP_CREDENTIAL_FIELDS.every((field) => {
      const value = connection.server[field];
      return value === undefined || value.startsWith("@");
    })
  );
}

/**
 * The record validator. The interface is defined first and the schema derived as
 * a `z.ZodType<ManagedExchangeRecord>`, per the repo's validation convention. The
 * folder handle is validated only for its presence, not its structure: a
 * `FileSystemDirectoryHandle` is an opaque platform object IndexedDB stores by
 * structured clone, so there is no serializable shape to assert -- the schema
 * treats it as an optional unknown, and the
 * no-input-content invariant is a property of the type (a handle is a pointer),
 * not a runtime check.
 *
 * The first refine holds a pending registration's reason only beside the
 * marker it explains and the registrar that marker waits on.
 *
 * The next holds the configuration-only shape together: a record with
 * no `sharedSecret` runs nothing here, so it may hold nothing a run or a secret
 * produces. Every such field is bound to the secret's presence at the schema, so
 * a record whose shape withholds the run cannot also hold a lapse instant for a
 * secret it does not have, a schedule nothing here would execute, or the
 * bookkeeping of runs it never made.
 *
 * The next four bind the secret to a document this app runs. A secret is
 * held only on a webrtc connection, or on an sftp one beside the relay its
 * runs dial, and only beside a document stating no part this app cannot run
 * ({@link documentPartsThisAppDoesNotRun}), so a record on filedrop or
 * stating such a part is a configuration only, and the narrowing that
 * withholds its run is the same one. `sftpRelayUrl` is held exactly beside a
 * secret on sftp, and such a record states a credential only as an `@path`,
 * which its runs do not read, since they sign in with what this browser
 * remembers or is given, and none of the webrtc relay fields. `side` is
 * held exactly when the connection is webrtc or the record runs over sftp.
 *
 * The last binds a browser signing identity to a `certificate` signing block,
 * the one mode it meets.
 */
const ManagedExchangeRecordSchema: ZodType<ManagedExchangeRecord> = z
  .object({
    schemaVersion: z.literal(MANAGED_EXCHANGE_SCHEMA_VERSION),
    id: z.string().min(1),
    label: z.string().check(maxCodeUnits(MAX_LABEL_LENGTH)),
    exchangeFile: persistedExchangeFileSchema,
    side: z.enum(MANAGED_EXCHANGE_SIDES).optional(),
    sftpRelayUrl: z
      .string()
      .check(maxCodeUnits(MAX_SFTP_RELAY_URL_LENGTH))
      .refine((url) => sftpRelayUrlRefusal(url, "sftpRelayUrl") === undefined, {
        message: "sftpRelayUrl must be an SFTP relay url the library accepts",
      })
      .optional(),
    workingDirectoryHandle: z.custom<FileSystemDirectoryHandle>().optional(),
    sharedSecret: z.string().regex(SHARED_SECRET_REGEX).optional(),
    expires: z.iso.datetime().optional(),
    tokenMaxAgeDays: tokenMaxAgeDaysSchema.optional(),
    schedule: scheduleSchema.optional(),
    lastRun: lastRunSchema.optional(),
    recentRuns: z.array(lastRunSchema).max(MAX_RECENT_RUNS).optional(),
    rotationInFlightSince: z.iso.datetime().optional(),
    relayRegistrar: RelayRegistrarSchema.optional(),
    relayRegistrationPendingSince: z.iso.datetime().optional(),
    relayRegistrationPendingReason: z.literal("reinvite").optional(),
    ownRelay: StoredOwnRelaySchema.optional(),
    defaultRelayOn: z.literal(true).optional(),
    rotationHistory: rotationHistorySchema.optional(),
    previousSharedSecret: z.string().regex(SHARED_SECRET_REGEX).optional(),
    previousExpires: z.iso.datetime().optional(),
    standingCondition: standingConditionFieldSchema,
    // A v4 record stored before either field existed lacks it, and recorded
    // nothing it could hold, so the absent field is read as the none form.
    heldAppUpdate: heldAppUpdateFieldSchema.default(() => ({
      ...NO_HELD_APP_UPDATE,
    })),
    defaultRelayRefusal: defaultRelayRefusalFieldSchema.default(() => ({
      ...NO_DEFAULT_RELAY_REFUSAL,
    })),
    signingIdentity: signingIdentityFieldSchema,
  })
  .refine(
    (record) =>
      record.previousExpires === undefined ||
      record.previousSharedSecret !== undefined,
    { message: "previousExpires is held only beside previousSharedSecret" },
  )
  .refine(
    (record) =>
      record.relayRegistrationPendingReason === undefined ||
      (record.relayRegistrationPendingSince !== undefined &&
        record.relayRegistrar !== undefined),
    {
      message:
        "relayRegistrationPendingReason is held only beside " +
        "relayRegistrationPendingSince and relayRegistrar",
    },
  )
  .refine(
    (record) =>
      record.sharedSecret !== undefined ||
      SECRET_BOUND_FIELDS.every(
        (bound) => !secretBoundFieldHeld(record, bound),
      ),
    {
      message:
        "a record without a sharedSecret is configuration only and must hold " +
        `no ${SECRET_BOUND_FIELDS.map(({ field, named }) => named ?? field)
          .join(", ")
          .replace(/, (?=[^,]*$)/u, ", or ")}`,
    },
  )
  .refine(
    (record) =>
      record.sharedSecret === undefined ||
      record.exchangeFile.connection.channel === MANAGED_RUN_CHANNEL ||
      record.sftpRelayUrl !== undefined,
    {
      message:
        "a record holding a sharedSecret runs in this app, which runs webrtc " +
        "exchanges and sftp ones beside an sftpRelayUrl only",
    },
  )
  .refine(
    (record) =>
      record.sftpRelayUrl === undefined ||
      (record.sharedSecret !== undefined &&
        record.exchangeFile.connection.channel === MANAGED_SFTP_CHANNEL),
    {
      message:
        "sftpRelayUrl is held only beside a sharedSecret on an sftp connection",
    },
  )
  .refine(
    (record) =>
      record.sftpRelayUrl === undefined ||
      (sftpDocumentStatesNoLiteralCredential(record.exchangeFile) &&
        record.ownRelay === undefined &&
        record.defaultRelayOn === undefined &&
        record.relayRegistrar === undefined),
    {
      message:
        "a record that runs over sftp states no literal credential, own relay, " +
        "default relay, or relay registrar",
    },
  )
  .refine(
    (record) =>
      record.sharedSecret === undefined ||
      documentPartsThisAppDoesNotRun(
        record.exchangeFile,
        record.signingIdentity,
      ).length === 0,
    {
      message:
        "a record holding a sharedSecret runs in this app, so its document " +
        `states no part this app cannot run (${DOCUMENT_PARTS_THIS_APP_DOES_NOT_RUN.join(", ")})`,
    },
  )
  .refine(
    (record) =>
      (record.side !== undefined) ===
      (record.exchangeFile.connection.channel === MANAGED_RUN_CHANNEL ||
        record.sftpRelayUrl !== undefined),
    {
      message:
        "a record holds a side exactly when its connection is webrtc, the one " +
        "channel whose document names a role, or it runs over sftp",
    },
  )
  .refine(
    (record) =>
      record.signingIdentity.kind === "none" ||
      record.exchangeFile.signing?.mode === "certificate",
    {
      message:
        "a signing key is held only beside a document whose signing " +
        "mode is certificate",
    },
  );

/**
 * Parse and validate a value read from the store as a {@link ManagedExchangeRecord}.
 * An earlier `schemaVersion` a migration reads is migrated in memory, and an
 * earlier build's hold dropped ({@link withoutStoredHold}), `raw` left as it
 * is. Throws on any other `schemaVersion`, an over-long label, a malformed
 * secret, or a document holding an `authentication` block, rather than silently
 * accepting.
 *
 * @param migrations the record's migrations; this build's by default.
 * @throws {FormatMigrationError} if a migration fails, naming its cause.
 * @throws {ZodError} if the value is not a valid v14 record.
 */
export function parseManagedExchangeRecord(
  raw: unknown,
  migrations: FormatMigrations<string> = MANAGED_EXCHANGE_MIGRATIONS,
): ManagedExchangeRecord {
  return ManagedExchangeRecordSchema.parse(
    withoutStoredHold(migrateOnRead(raw, migrations)),
  );
}

/** Non-throwing {@link parseManagedExchangeRecord}. */
export function safeParseManagedExchangeRecord(
  raw: unknown,
):
  | { success: true; data: ManagedExchangeRecord }
  | { success: false; error: unknown } {
  try {
    return { success: true, data: parseManagedExchangeRecord(raw) };
  } catch (error) {
    return { success: false, error };
  }
}

/** Whether `raw`, a value read from the store, declares a `schemaVersion`
 * later than this build's: a record a later build wrote, which this page
 * being behind explains, never a damaged one. */
export function storedRecordAheadOfThisBuild(raw: unknown): boolean {
  return declaresLaterFormatVersion(raw, MANAGED_EXCHANGE_MIGRATIONS);
}

/**
 * A record holding the secret its exchange runs on: the shape every run,
 * rotation, re-invite, and export path takes. The narrowing is the
 * type, so a configuration-only record (no {@link
 * ManagedExchangeRecord.sharedSecret}) cannot be passed to one of them at all.
 */
export type RunnableManagedExchangeRecord = ManagedExchangeRecord & {
  sharedSecret: string;
  side: ManagedExchangeSide;
};

/**
 * Whether a stored record holds the secret its exchange runs on, narrowing it to
 * {@link RunnableManagedExchangeRecord} where it does. The one place the withheld
 * run is decided, and it decides on the record's own shape rather than on a
 * stored flag: a surface offering a run narrows first and shows the
 * configuration-only state where the narrowing fails. The record schema holds a
 * secret only beside a side, on webrtc or on an sftp connection that runs
 * here, so the side is read here for the narrowed type rather than as a
 * second condition.
 */
export function runnableManagedExchange(
  record: ManagedExchangeRecord,
): record is RunnableManagedExchangeRecord {
  return record.sharedSecret !== undefined && record.side !== undefined;
}

/**
 * The same narrowing as a refusal, for a path a configuration-only record has no
 * answer for at all -- a backup of a secret that is not stored, a run or a
 * rotation of one this browser never held. The surfaces withhold those controls on the
 * record's shape; this is the boundary that refuses one reached anyway, rather
 * than composing a file with an empty secret in it.
 *
 * It is also the runtime half of the narrowing where the type is erased: a
 * store entry point takes the record's `id`, which carries no shape, so the
 * rotation and re-invite writes narrow the record they read inside the
 * transaction and abort it here rather than writing a secret onto a record that
 * holds none (see {@link ./managedExchangeStore.ts}).
 *
 * @throws {Error} if the record holds no shared secret.
 */
export function runnableManagedExchangeOrRefuse(
  record: ManagedExchangeRecord,
): RunnableManagedExchangeRecord {
  if (!runnableManagedExchange(record))
    throw new Error(
      "this exchange holds a configuration only: its shared secret stayed " +
        "with the command line, so there is nothing here to rotate, " +
        "re-invite from, back up, hand off, or run",
    );
  return record;
}

/**
 * A per-entry read of the stored list: the entries that parsed as v14 records, and
 * the stored keys of the entries that did not. The unreadable half is the STORED
 * KEY rather than the entry's own `id`, which a failed parse leaves untrusted --
 * the same reason the diagnostic read's unreadable marker holds the key (see
 * {@link ManagedExchangeDiagnosticEssentials}).
 */
export interface ManagedExchangeReadableRecords {
  /** The entries that parsed, in the order the store yielded them. */
  records: Array<ManagedExchangeRecord>;
  /** The stored keys of the entries that did not parse. */
  unreadableIds: Array<string>;
}

/**
 * Partition a store's parallel key and value arrays into the records that parse
 * and the stored keys of those that do not -- the tolerant counterpart of mapping
 * {@link parseManagedExchangeRecord} over the values, which rejects the whole read
 * on the first entry that fails.
 *
 * Tolerance here is for the UNATTENDED read (see
 * {@link ./managedScheduleRunner.ts}); the attended list read stays strict, so an
 * operator still meets the read-failed recovery surface that identifies and
 * discards the offending entry.
 *
 * Never throws: every parse is per-entry, so an unreadable value becomes a
 * reported key rather than a rejection.
 */
export function partitionReadableManagedExchanges(
  keys: ReadonlyArray<IDBValidKey>,
  values: ReadonlyArray<unknown>,
): ManagedExchangeReadableRecords {
  const records: Array<ManagedExchangeRecord> = [];
  const unreadableIds: Array<string> = [];
  for (let index = 0; index < keys.length; index += 1) {
    try {
      records.push(parseManagedExchangeRecord(values[index]));
    } catch {
      unreadableIds.push(String(keys[index]));
    }
  }
  return { records, unreadableIds };
}

/**
 * The display essentials a diagnostic read reports for one stored entry that
 * parses: only the fields a recovery listing renders -- the label, this party's
 * side or the channel this app does not run, and the last run's instant when
 * recorded. Not the whole record: the diagnostic path must never return the
 * `sharedSecret` or any document field to a component, so this type
 * structurally cannot hold secret material (see
 * docs/MANAGED_EXCHANGE.md, "Removing a managed exchange", and the read-failed
 * recovery listing). The `id` is the stored key a delete-by-key acts on.
 */
export interface ManagedExchangeDiagnosticEssentials {
  /** The stored key, the delete acts on it (matches the record's `id`). */
  id: string;
  /** The operator's display label; may be empty. */
  label: string;
  /** This party's side of the partnership; absent on a configuration on a
   * channel that names no side. */
  side?: ManagedExchangeSide;
  /** The channel the stored document runs over when this app does not run it
   * (see {@link channelThisAppDoesNotRun}), which the listing names in place
   * of a side. */
  elsewhereChannel?: ManagedElsewhereChannel;
  /** ISO 8601 UTC instant of the last recorded run, when one exists. */
  lastRunAt?: string;
}

/**
 * Extract only the display essentials from a stored value for the read-failed
 * recovery listing: the `id`, `label`, `side`, the channel this app does not
 * run, and the last-run instant, and nothing else. Structurally incapable of
 * returning secret material: it reads named scalar fields off the validated
 * record into a {@link ManagedExchangeDiagnosticEssentials}, so the
 * `sharedSecret`, the document, and the folder handle never leave this
 * function. Full record validation runs first, so a value that would fail
 * {@link parseManagedExchangeRecord} throws here exactly as it would on the
 * strict read; the caller catches that to mark the entry unreadable.
 *
 * @throws {ZodError} if the value is not a valid v14 record.
 */
export function diagnoseManagedExchangeRecord(
  raw: unknown,
): ManagedExchangeDiagnosticEssentials {
  const record = parseManagedExchangeRecord(raw);
  const elsewhereChannel = channelThisAppDoesNotRun(record.exchangeFile);
  return {
    id: record.id,
    label: record.label,
    ...(record.side !== undefined ? { side: record.side } : {}),
    ...(elsewhereChannel !== undefined ? { elsewhereChannel } : {}),
    ...(record.lastRun !== undefined ? { lastRunAt: record.lastRun.at } : {}),
  };
}

/**
 * The relays a stored document's runs may use: its webrtc connection's
 * `allowedRelays`, the command line's `connection.allowed_relays`. `undefined`
 * where it sets none or the connection is on another channel, which restricts
 * none.
 */
export function managedAllowedRelays(
  exchangeFile: ExchangeSpec,
): ReadonlyArray<string> | undefined {
  const { connection } = exchangeFile;
  return connection.channel === "webrtc" ? connection.allowedRelays : undefined;
}

/** A record's own relays in the form the run and invitation helpers of
 * ../transport/ownRelaySetting.ts read them in. */
export function managedOwnRelayRead(
  record: Pick<ManagedExchangeRecord, "ownRelay">,
): OwnRelayRead {
  return record.ownRelay !== undefined
    ? { kind: "set", relay: record.ownRelay }
    : { kind: "none" };
}

/** Where a stored relay url list's first refused url is, counted from 1: its
 * entry, and its place among the urls the entry joins with commas where it
 * joins several; or, for a list every url of which reads, the most urls the
 * list may hold, which it names more than. */
export type StoredRelayUrlPosition =
  { entry: number; url?: number } | { pastLimit: number };

/**
 * A relay url a stored record holds that the library refuses, which holds the
 * record's runs ({@link managedRelayUrlHold}), by the setting it is in, since
 * that decides the fix: the exchange's own relay, edited in its Connection
 * settings; a list of the exchange file it was set up with; or a list of the
 * relay its partner's invitation named.
 */
export type ManagedRelayUrlHold =
  | ({ setting: "own-relay" } & OwnRelayUrlProblem)
  | {
      setting: "exchange-file" | "invitation-relay";
      kind: "turn" | "stun";
      position: StoredRelayUrlPosition;
    };

function storedRelayUrlPosition(
  values: ReadonlyArray<string | undefined>,
  kind: "turn" | "stun",
  limit: number | undefined,
  judgesPorts: boolean,
): StoredRelayUrlPosition | undefined {
  const refused = (value: string): boolean => {
    const read = readRelayUrlValue(value, kind);
    return (
      read.refusals.length > 0 ||
      (judgesPorts &&
        read.urls.some((url) => relayUrlPortRefusal(url, kind) !== undefined))
    );
  };
  let urls = 0;
  for (const [index, value] of values.entries()) {
    if (value === undefined) continue;
    if (refused(value)) {
      const parts = splitRelayUrlValue(value);
      if (parts.length === 1) return { entry: index + 1 };
      return { entry: index + 1, url: parts.findIndex(refused) + 1 };
    }
    urls += readRelayUrlValue(value, kind).urls.length;
    if (limit !== undefined && urls > limit) return { pastLimit: limit };
  }
  return undefined;
}

/**
 * What holds `record`'s runs, scheduled and attended alike: the first relay
 * url it holds that the library refuses, looked for in its own relay
 * ({@link ownRelayUrlProblem}), then its exchange file's TURN and STUN lists,
 * then those of the relay its partner's invitation named. In the first two a
 * port no relay is dialed on is refused too ({@link relayUrlPortRefusal}); one
 * in the invitation's is left to the run, as the command line leaves it. Read
 * from the stored values themselves, so the write that replaces the url lifts
 * it and nothing else does. Undefined where no relay url holds the record's
 * runs; {@link ./managedRunHold.ts} reads every other setting.
 */
export function managedRelayUrlHold(
  record: Pick<ManagedExchangeRecord, "ownRelay" | "exchangeFile">,
): ManagedRelayUrlHold | undefined {
  const own =
    record.ownRelay === undefined
      ? undefined
      : ownRelayUrlProblem(record.ownRelay);
  if (own !== undefined) return { setting: "own-relay", ...own };
  const { connection } = record.exchangeFile;
  if (connection.channel !== MANAGED_RUN_CHANNEL) return undefined;
  const lists = [
    {
      setting: "exchange-file",
      kind: "turn",
      values: (connection.turn ?? []).map((entry) =>
        isTurnProviderEntry(entry) ? undefined : entry.url,
      ),
    },
    { setting: "exchange-file", kind: "stun", values: connection.stun ?? [] },
    {
      setting: "invitation-relay",
      kind: "turn",
      values: connection.invitationRelay?.turn ?? [],
      limit: MAX_RELAY_LOCATOR_URLS,
    },
    {
      setting: "invitation-relay",
      kind: "stun",
      values: connection.invitationRelay?.stun ?? [],
      limit: MAX_RELAY_LOCATOR_URLS,
    },
  ] as const;
  for (const list of lists) {
    const position = storedRelayUrlPosition(
      list.values,
      list.kind,
      "limit" in list ? list.limit : undefined,
      list.setting === "exchange-file",
    );
    if (position !== undefined)
      return { setting: list.setting, kind: list.kind, position };
  }
  return undefined;
}

/**
 * Raised where a command-line export is asked of a record whose runs a relay
 * url holds ({@link managedRelayUrlHold}): the command line refuses the url.
 * `hold` is what holds it.
 */
export class ManagedRelayUrlHeldError extends Error {
  /** The url that holds the record. */
  readonly hold: ManagedRelayUrlHold;

  constructor(hold: ManagedRelayUrlHold) {
    super(
      "This exchange holds a relay url that is not valid, so it cannot be " +
        "exported for the command line until that url is replaced.",
    );
    this.name = "ManagedRelayUrlHeldError";
    this.hold = hold;
  }
}

/**
 * Refuse to export `record` where a relay url holds its runs.
 *
 * @throws {ManagedRelayUrlHeldError} if {@link managedRelayUrlHold} holds it.
 */
export function refuseManagedRelayUrlHold(
  record: Pick<ManagedExchangeRecord, "ownRelay" | "exchangeFile">,
): void {
  const hold = managedRelayUrlHold(record);
  if (hold !== undefined) throw new ManagedRelayUrlHeldError(hold);
}

/** Set `target`'s optional `field` to `value`, remove it for `null`, and leave
 * it as it is for `undefined`. */
export function setOrDelete<TKey extends PropertyKey, TValue>(
  target: { [K in TKey]?: TValue },
  field: TKey,
  value: TValue | null | undefined,
): void {
  if (value === null) delete target[field];
  else if (value !== undefined) target[field] = value;
}

/** A copy of `fields` without the keys whose value is `undefined`. */
export function withoutUndefinedValues<T extends object>(
  fields: T,
): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

/** Why a pending relay registration cannot be confirmed by a run
 * ({@link ManagedExchangeRecord.relayRegistrationPendingReason}). */
export type ManagedRelayRegistrationPendingReason = "reinvite";

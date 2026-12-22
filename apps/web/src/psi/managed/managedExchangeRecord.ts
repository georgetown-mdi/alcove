/**
 * The managed (recurring) exchange record: the browser-persisted state that lets
 * a two-party PPRL exchange run again without re-authoring or re-establishing a
 * shared secret. Pure and IndexedDB-free -- the record's shape, its Zod
 * validation, and the credential-free document composition; the IndexedDB CRUD
 * layer is {@link ./managedExchangeStore.ts}. Normative shape:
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
  ExchangeSpecSchema,
  FINGERPRINT_REGEX,
  HOST_KEY_FINGERPRINT_REGEX,
  InternalConsistencyError,
  KEY_FILE_FIELD_SCHEMAS,
  MAX_REGISTRAR_RETRY_AFTER_SECONDS,
  MAX_RELAY_LOCATOR_URLS,
  MAX_SFTP_RELAY_URL_LENGTH,
  ROTATION_HISTORY_MAX_ENTRIES,
  RelayRegistrarSchema,
  SHARED_SECRET_REGEX,
  StoredRecordExchangeSpecSchema,
  UsageError,
  WebRTCEndpointSchema,
  assembleExchangeSpec,
  connectionFromLocator,
  declaresLaterFormatVersion,
  deriveAcceptedLinkageTerms,
  isRelayUrlRefusalIssue,
  isTurnProviderEntry,
  matchingKeyUnavailableReason,
  maxCodeUnits,
  migrateOnRead,
  offerablePrevious,
  pruneRotationHistory,
  readRelayUrlValue,
  sftpRelayUrlRefusal,
  splitRelayUrlValue,
  termsStatingDeclaredPayloadSend,
} from "@alcove/core";

import { z } from "zod";

import { APP_UPDATE_HOLDERS } from "@utils/appUpdateHolder";

import {
  OwnRelaySchema,
  StoredOwnRelaySchema,
  ownRelayUrlProblem,
} from "../transport/ownRelaySetting";
import { DEFAULT_RELAY_REFUSAL_CAUSES } from "../transport/defaultRelayRefusal";
import { applyDisclosure } from "../metadataEditing";
import { refusedSignalingEndpointField } from "../transport/signalingAddress";
import { tokenMaxAgeDaysSchema } from "../tokenMaxAge";

import { deriveEditedExpiry } from "./managedTokenAgeEdit";

import type {
  ColumnMetadata,
  ConnectionConfig,
  DivergentPartnerCertificate,
  ExchangeSpec,
  FormatMigrations,
  KeyFile,
  LinkageTerms,
  MatchingKeyUnavailableReason,
  OwnColumnSelection,
  PartnerCertificateMove,
  PartnerPredecessor,
  RelayRegistrar,
  RotationHistoryEntry,
  SFTPConnectionConfig,
  TermsUpdate,
  WebRTCEndpoint,
  WebRTCExchangeLocator,
} from "@alcove/core";
import type {
  OwnRelay,
  OwnRelayRead,
  OwnRelayUrlProblem,
} from "../transport/ownRelaySetting";
import type { AppUpdateHolder } from "@utils/appUpdateHolder";
import type { DefaultRelayRefusalCause } from "../transport/defaultRelayRefusal";
import type { DisclosureChoice } from "../metadataEditing";
import type { ZodType } from "zod";

/**
 * The `schemaVersion` literal this build writes for the v10 record. A reader
 * migrates an earlier version {@link MANAGED_EXCHANGE_MIGRATIONS} leads from
 * and refuses any other value. The literal moves for a member a build not
 * knowing it would read past and lose state by, such as the
 * {@link ManagedStandingResponse} and the {@link ManagedSigningIdentity}: such
 * a build refuses the record whole rather than running it without what the
 * member holds. It also moves for a change a served build would refuse, so
 * that build reports a record saved by a newer version rather than an
 * unreadable one: v9 admits an `@path` credential in an SFTP record that runs
 * here, which the served v8 reader refuses, and v10 admits the
 * `"partner-channel-not-reliable"` failure kind in `lastRun` and the
 * `other_id` type in `exchangeFile`, which the served v9 reader refuses. A
 * later shape change is a new literal under a new version, never an existing version holding speculative fields.
 * v5 and v6 are skipped, since staging builds wrote them before the record was
 * folded back.
 * `heldAppUpdate` and `defaultRelayRefusal` are the two exceptions: each holds
 * only what the exchange's page states about the last scheduled window, so a
 * build that drops them loses nothing a run reads
 * (docs/spec/MANAGED_EXCHANGE_RECORD.md, Versioning).
 */
export const MANAGED_EXCHANGE_SCHEMA_VERSION = "alcove-managed-exchange/v10";

/** The v4 literal, the earliest a step leads from. */
const MANAGED_EXCHANGE_V4 = "alcove-managed-exchange/v4";

/** The v7 literal, which production builds wrote. */
const MANAGED_EXCHANGE_V7 = "alcove-managed-exchange/v7";

/** The v8 literal, which production builds wrote. */
const MANAGED_EXCHANGE_V8 = "alcove-managed-exchange/v8";

/** The v9 literal, which production builds wrote. */
const MANAGED_EXCHANGE_V9 = "alcove-managed-exchange/v9";

/**
 * The managed record's migrations, run in memory at every read of the store.
 * A migrated record is written at the current version by the next store
 * write that changes it, never by a read. A v4 record signs nothing, so its
 * step adds the none form of `signingIdentity`. Every v7, v8 and v9 record is a
 * v10 one, so their steps change the version alone. The literals before v4,
 * and the v5 and v6 a staging build wrote, are development ones no step
 * leads from.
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
    ]),
    unchangedStatement: "The saved exchange was not changed.",
    failureRemedy:
      "Remove it from the list of saved exchanges, then import its backup " +
      "file or set the exchange up again with your partner.",
  });

/**
 * The `artifactVersion` literal this build writes for the v5 export/import
 * artifact (see {@link ./managedExchangeArtifact.ts}). Distinct from
 * {@link MANAGED_EXCHANGE_SCHEMA_VERSION}: the artifact is a separate on-disk
 * format (the embedded document plus the key pair plus the local block), so it
 * versions independently of the stored record. A reader migrates an earlier
 * version a step leads from and refuses any other value. The literal moves
 * for the {@link ManagedStandingResponse} nested in a raised condition: a
 * build that does not know the member reads it with a schema that drops what
 * it cannot name, so it would import a condition stripped of the operator's
 * answer and offer a fresh invitation over it. The whole file is refused on
 * the literal instead. It moves to v4 for the local block's signing identity,
 * which a restore needs to name a lost identity before the run. It moves to
 * v5 for the local block's SFTP relay, which production served v4 without;
 * v5 also holds the own relay's provider TURN key id.
 */
export const MANAGED_EXCHANGE_ARTIFACT_VERSION =
  "alcove-managed-exchange-backup/v5";

/**
 * Upper bound on the operator's {@link ManagedExchangeRecord.label}, in
 * characters (UTF-16 code units), enforced at write. The cap is the field's only
 * structural protection; keeping sensitive counterparty detail out of the label
 * is operator cooperation the app cannot enforce (see
 * docs/spec/MANAGED_EXCHANGE_RECORD.md, the `label` row).
 */
export const MAX_LABEL_LENGTH = 120;

/** This party's side of the partnership, dispatching a re-run to the matching
 * rendezvous flow. Local-only: not the document's schema-only
 * `connection.role`. */
export type ManagedExchangeSide = "inviter" | "acceptor";

/** The channel whose command-line configuration this app runs: a live
 * browser-to-browser connection. A configuration imported on any other
 * channel holds settings only. */
const MANAGED_RUN_CHANNEL = "webrtc";

/** The other channel a record runs over here: SFTP through the record's own
 * relay ({@link ManagedExchangeRecord.sftpRelayUrl}). */
const MANAGED_SFTP_CHANNEL = "sftp";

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
export interface ManagedSigningIdentity {
  kind: "browser";
  fingerprint: string;
}

/** The `signingIdentity` of a record that signs nothing. */
export interface ManagedSigningIdentityNone {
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
 * the record names a browser identity, and `session-derived` never is. */
function partAsksWhatThisAppLacks(
  exchangeFile: ExchangeSpec,
  part: DocumentPartThisAppDoesNotRun,
  signingIdentity: ManagedSigningIdentityField,
): boolean {
  const stated = exchangeFile[part];
  if (stated === undefined || stated.mode === "none") return false;
  return !(stated.mode === "certificate" && signingIdentity.kind === "browser");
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
}

/** The outcome of a run, or of an agreed window no run occupied. Closed enum: a
 * benign `"missed"` window (a no-show on either side) is distinct from a
 * handshake that ran and failed (`"failed"`/`"desynced"`), and both are distinct
 * from `"skipped"` -- a due window the scheduled runner declined to open while
 * the operator's compromise response stood, which connected to nobody and
 * rotated nothing. */
export type ManagedExchangeRunOutcome =
  "succeeded" | "failed" | "desynced" | "missed" | "skipped";

/** For a non-succeeded outcome, the kind of failure. Closed enum: the three benign
 * pre-run problems -- an `"input"` problem (the file missing from the working
 * folder, or unreadable), a `"terms-shortfall"` refusal (the file cannot satisfy
 * every linkage key the standing terms declare), and a `"custody-unreadable"`
 * refusal (the record the run read inside its lock is gone, does not validate,
 * or holds a configuration only) -- are detected before any connection and never routed through
 * desync/attack framing. A `"too-large"` refusal (a set this run had to send
 * was over the most values the partner can receive, or could not be counted
 * to check it) is benign the same way, but a round past the first can meet it
 * after data has moved. A `"terms-change"`
 * refusal (the partner's linkage terms changed and this run did not take them
 * on) is met at the terms exchange, after the handshake and before any linkage
 * key or data moves, and is benign too: its remedy is the operator's decision
 * on the change. A `"partner-set-too-large"` stop (the partner's set for a
 * linkage key holds more values than this browser can match) is met after the
 * terms exchange, when the partner refuses to send the set or this browser
 * refuses its first part, after sets of this party's may have moved, and is
 * benign the same way: its remedy is the command-line application or a
 * smaller input on the partner's side. A `"partner-refused-set"` stop (the
 * partner's run refused to send its first set for a cause other than its size)
 * is met at the same point and is benign the same way: its remedy is the
 * partner's, whose own run reported the cause. A `"partner-storage"` stop
 * (the partner's abort stated that it could not save the next secret this side
 * had stored) is met after the terms exchange, after sets of this party's may
 * have moved, and leaves the two parties on different secrets: its remedy is
 * a re-invite, never a retry, and it raises a standing condition, since no run
 * after it can reach the partner. A `"partner-refused-terms"`
 * stop (the partner's abort named linkage terms that differ from its own) is
 * met at the terms exchange, before any linkage key or data moves, and is
 * benign too: its remedy is terms agreed on with the partner through a terms
 * update. A `"partner-protocol-refusal"` stop (this party refused what the
 * partner sent as not following the exchange protocol) can be met at any point
 * from the version hello on, after sets of this party's may have moved, and is
 * benign too; a version refusal comes before the key exchange authenticates
 * anything, so whoever passes frames between the parties can cause it. A
 * `"partner-refused-certificate"` stop (the partner's run signs receipts and
 * stopped this one, which presents no signing certificate) is met after the
 * terms exchange, after sets of this party's may have moved, and is benign
 * too: its remedy is the partner's stopping signing for this exchange, or a
 * signed exchange set up again; on an exchange that signs, it means the
 * partner holds another fingerprint for this party. A
 * `"partner-channel-not-reliable"` stop (this run refused the data channel its
 * partner opened, which can lose or reorder a message) is met when the channel
 * opens, before any frame is read, and is not retryable: the partner's software
 * opens the channel the same way at every run. A
 * `"refused-partner-certificate"` stop (this run refused the certificate the
 * partner presented: unreadable, not its own, not for the partner's name, or
 * not the fingerprint the exchange pinned) is met at the terms exchange,
 * before any linkage key or data moves, and is not retryable: the same
 * certificate refuses identically until the pin or the partner's signing
 * changes. A `"partner-stopped-signing"` stop is the same refusal of a
 * partner that presented no certificate at all, held apart because a
 * re-invite does not answer it: the partner signs again, or this exchange
 * stops signing. A `"signing-identity-missing"` stop (this browser holds no
 * usable identity under the fingerprint the exchange signs with) is met
 * before connecting, with nothing sent, and refuses identically until the
 * identity is loaded or the exchange's signing changes. A
 * `"turn-provider-credential"` stop (this browser holds no API token for the
 * own relay's provider TURN key, or the provider refused the token or key id)
 * is met before connecting and refuses identically until the key id or token
 * changes under Connection settings. A
 * `"partner-stop-at-matching-start"` stop (the partner's first message of
 * matching was its local-fault abort) is met at the start of matching, after
 * sets of this party's may have moved; its remedy is the two parties running
 * the current version, then running the exchange again. A
 * `"partner-stopped-responding"` stop (nothing arrived from the partner for the
 * partner-silence bound during matching) is a connection failure with a known
 * cause, retried as `"transport"` is, and so is a `"shard-stalled"` stop (a
 * PSI worker of this browser's split encryption reported no progress for its
 * timeout). */
export type ManagedExchangeFailureKind =
  | "auth"
  | "transport"
  | "storage"
  | "custody-unreadable"
  | "input"
  | "terms-shortfall"
  | "too-large"
  | "partner-set-too-large"
  | "partner-refused-set"
  | "partner-storage"
  | "partner-refused-terms"
  | "partner-protocol-refusal"
  | "partner-refused-certificate"
  | "partner-channel-not-reliable"
  | "refused-partner-certificate"
  | "partner-stopped-signing"
  | "signing-identity-missing"
  | "turn-provider-credential"
  | "partner-stop-at-matching-start"
  | "partner-stopped-responding"
  | "shard-stalled"
  | "terms-change"
  | "cancelled";

/** Which bound a `"too-large"` refusal found a set over: `"partner-ceiling"`
 * for the most values the partner stated it can receive, `"webrtc-message"`
 * for the bytes one WebRTC message holds, kept a member because stored
 * records hold it; the record schema test pins that it still parses. */
export type TooLargeBound = "partner-ceiling" | "webrtc-message";

/** Run bookkeeping the backup state and the desync UX read. Every field is a
 * timestamp, a closed enum, a marker present only as `true`, or a signing
 * certificate fingerprint -- no free-text field, so the record structurally
 * cannot hold a match result, a count, or a row value. */
export interface ManagedExchangeLastRun {
  /** ISO 8601 UTC instant of the run. */
  at: string;
  /** The run's outcome. */
  outcome: ManagedExchangeRunOutcome;
  /** For a non-succeeded outcome, the kind of failure; absent on success. */
  failureKind?: ManagedExchangeFailureKind;
  /** Present only on a `"terms-shortfall"` failure whose input file read as ONE
   * column -- the shape a file separated by something other than the delimiter
   * this record reads it by comes out as. The next visit's summary and the
   * between-visit notice state the delimiter remedy where it is set and the
   * agreed-keys copy where it is absent. */
  singleColumnInput?: true;
  /** Present only on a `"too-large"` failure: which bound the set was over.
   * The next visit's summary and the between-visit notice name that bound and
   * its figure, and name no bound where it is absent. */
  tooLargeBound?: TooLargeBound;
  /** Present only on a `"too-large"` failure whose run could not count the
   * set it had to send, so no bound was found crossed. The next visit's
   * summary and the between-visit notice say the set could not be counted
   * and name no bound, even beside a `tooLargeBound`. */
  setUncounted?: true;
  /** Present only on a `"partner-set-too-large"` failure stopped inside a
   * round rather than at the terms exchange -- the partner's abort in place of
   * its set, or this browser's refusal of the set's first part -- or on a
   * `"partner-refused-set"` failure, so sets of this party's may have been
   * sent. The run history then states the uncertain
   * disclosure line rather than that nothing was disclosed. */
  refusedInRound?: true;
  /** Present only on a `"succeeded"` run whose key exchange completed under
   * a previous secret, this side's or its partner's: the run healed one cut
   * between the two saves of a rotation. The run history states the heal
   * ({@link ./managedHealNote.ts}). */
  healedCutRotation?: true;
  /** Present only on a `"storage"` failure whose partner saved the next
   * secret first and completed the key exchange under its previous secret,
   * which shows that it keeps one: the next run can still reach the partner
   * under the secret this run used. The standing condition and the list read
   * it at later visits; where it is absent they name the re-invite. */
  nextRunHeals?: true;
  /** Present only on a `"refused-partner-certificate"` failure where the
   * partner presented a certificate other than the pin: the pin the run
   * checked and the fingerprint presented, both digests this browser holds or
   * derived. The page shows both and offers to trust the presented one while
   * the pin is still `pinned` ({@link trustablePartnerCertificate}). */
  partnerCertificate?: DivergentPartnerCertificate;
}

/** What a `"too-large"` failure records about the set it refused. */
export type TooLargeReading = Pick<
  ManagedExchangeLastRun,
  "tooLargeBound" | "setUncounted"
>;

/** The failure kinds that raise a standing condition: a rotation this device
 * could not save (`"storage"`, which may have left the two parties on different
 * secrets), a rotation the partner could not save (`"partner-storage"`, which
 * did), and a handshake that failed closed (`"auth"`). A strict subset of
 * {@link ManagedExchangeFailureKind}: every other kind is answered by an act on
 * this device, so `lastRun` accounts for it whole. */
export type ManagedStandingConditionKind =
  "auth" | "storage" | "partner-storage";

/** Evidence that this device's secret may no longer be the partnership's, raised
 * by a run and unanswered since. It stands BESIDE `lastRun` rather than inside
 * it because `lastRun` holds one run: the next run's stamp replaces it, so a
 * no-show or a later success would otherwise carry the evidence off with the
 * entry that held it. No free text, like every other bookkeeping field -- two
 * instants and two closed enums at most. Its normative shape, and what clears
 * it, are in
 * docs/spec/MANAGED_EXCHANGE_RECORD.md, the `standingCondition` row. */
export interface ManagedStandingCondition {
  /** ISO 8601 UTC instant of the run whose failure raised it. */
  since: string;
  /** The failure kind that raised it. */
  kind: ManagedStandingConditionKind;
  /** The operator's answer to the gate this condition was put through; absent
   * until one is given, and the first answer stands. */
  response?: ManagedStandingResponse;
}

/** The operator's answer at a failure gate that nothing about the failure adds
 * up: the compromise response (see docs/MANAGED_EXCHANGE.md, "Telling a desync
 * from an attack"). An instant and a closed enum, like every other bookkeeping
 * field. It is a member of the condition it answers rather than a field beside
 * it, so the three acts that clear a condition clear the answer with it and the
 * answer has no clearer of its own. */
export interface ManagedStandingResponse {
  /** The closed enum's one member: the operator treated the failure as a
   * possible compromise. */
  kind: "compromise";
  /** ISO 8601 UTC instant the operator answered. */
  at: string;
}

/** The `standingCondition` of a record holding none. The field is required, so a
 * record states that no condition stands rather than leaving the field out, and
 * a reader never has to tell that state from a record written by something that
 * did not know the field. */
export interface ManagedStandingConditionNone {
  /** The closed enum's unset member; a raised condition takes one of the
   * {@link ManagedStandingConditionKind}s, with the instant that raised it. */
  kind: "none";
}

/** What the required `standingCondition` field holds: a raised condition, or the
 * explicit none form. */
export type ManagedStandingConditionField =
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
export interface ManagedHeldAppUpdateNone {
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
export interface ManagedDefaultRelayRefusal {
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
export interface ManagedDefaultRelayRefusalNone {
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
  /** The v10 literal; a reader migrates an earlier version or refuses it (see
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
   * {@link composeManagedExchangeFile}), except an sftp record's: a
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
   * condition on a later success ({@link standingConditionClearedBySuccess}),
   * the rule by which an `"auth"` raise replaces one ({@link authRaiseReplaces}),
   * and the failure tiers (`storageReach` and `partnerStorageReach` in
   * `managedFailureTiers.ts`). A run past {@link MAX_RECENT_RUNS} is no longer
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
   * ({@link rotationHistoryAfterRetiring}), and a record saved after a
   * completed run starts with the entry of the invitation's secret that run
   * retired. Never a retired secret itself. Absent while the record has
   * retired none. */
  rotationHistory?: ReadonlyArray<RotationHistoryEntry>;
  /** The secret the last run's key exchange used, kept by that run's rotation
   * write when this side was its initiator, until the partner's first frame
   * after the terms exchange shows it saved the next secret too
   * ({@link applyManagedExchangePreviousSecretDropped}). A run cut between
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
   * `partner-storage` condition holding no response, and never an `auth`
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
 * whose instants no calendar has (see {@link ../recurring/scheduleSurfacingModel.ts}).
 */
export const scheduleSchema: ZodType<ManagedExchangeSchedule> = z.object({
  anchor: z.iso.datetime(),
  intervalDays: z.int().min(1).max(MAX_SCHEDULE_INTERVAL_DAYS),
  windowSeconds: z.int().min(1).max(MAX_SCHEDULE_WINDOW_SECONDS),
  nextWindow: z.iso.datetime(),
  consecutiveMisses: z.int().min(0),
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
 * `setUncounted`, `refusedInRound`, `healedCutRotation`, and `nextRunHeals` are
 * admitted only as `true`, so none can hold a reading its absence already
 * states. */
export const lastRunSchema: ZodType<ManagedExchangeLastRun> = z.object({
  at: z.iso.datetime(),
  outcome: z.enum(["succeeded", "failed", "desynced", "missed", "skipped"]),
  failureKind: z
    .enum([
      "auth",
      "transport",
      "storage",
      "custody-unreadable",
      "input",
      "terms-shortfall",
      "too-large",
      "partner-set-too-large",
      "partner-refused-set",
      "partner-storage",
      "partner-refused-terms",
      "partner-protocol-refusal",
      "partner-refused-certificate",
      "partner-channel-not-reliable",
      "refused-partner-certificate",
      "partner-stopped-signing",
      "signing-identity-missing",
      "turn-provider-credential",
      "partner-stop-at-matching-start",
      "partner-stopped-responding",
      "shard-stalled",
      "terms-change",
      "cancelled",
    ])
    .optional(),
  singleColumnInput: z.literal(true).optional(),
  tooLargeBound: z.enum(["partner-ceiling", "webrtc-message"]).optional(),
  setUncounted: z.literal(true).optional(),
  refusedInRound: z.literal(true).optional(),
  healedCutRotation: z.literal(true).optional(),
  nextRunHeals: z.literal(true).optional(),
  partnerCertificate: z
    .strictObject({
      pinned: z.string().regex(FINGERPRINT_REGEX),
      presented: z.string().regex(FINGERPRINT_REGEX),
    })
    .optional(),
});

/** The canonical validator for the operator's answer. Strict, so a member a
 * later shape adds is refused by a build that does not know it rather than
 * dropped from the value that build parses -- the reader-rejects-unknown rule
 * held one level down, where the condition's own `response` sits. */
const standingResponseSchema: ZodType<ManagedStandingResponse> = z
  .object({
    kind: z.literal("compromise"),
    at: z.iso.datetime(),
  })
  .strict();

/** The canonical `standingCondition` validator. Exported so the export/import
 * artifact reuses it rather than re-declaring a laxer copy: the condition travels
 * with the record, since an export that dropped it would clear a state only the
 * operator, a re-invite, or a delete may clear. */
export const standingConditionSchema: ZodType<ManagedStandingCondition> = z
  .object({
    since: z.iso.datetime(),
    kind: z.enum(["auth", "storage", "partner-storage"]),
    response: standingResponseSchema.optional(),
  })
  .strict();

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

/** The canonical `tokenMaxAgeDays` validator, re-exported for the
 * export/import artifact ({@link ../tokenMaxAge}). */
export { tokenMaxAgeDaysSchema };

/**
 * The persisted exchange-file document, validated when a record is read back: a
 * full {@link ExchangeSpec} that additionally must hold no `authentication`
 * block. The secret lives in {@link ManagedExchangeRecord.sharedSecret}, never in
 * the document, so a stored record cannot smuggle a secret through the document
 * half. Guards the read path against a hand-edited or corrupted store;
 * composition never produces the block (see {@link composeManagedExchangeFile}).
 * A relay url list holding a url core refuses is kept as stored
 * ({@link StoredRecordExchangeSpecSchema}), and {@link managedRelayUrlHold}
 * holds the record's runs while it stands.
 */
const persistedExchangeFileSchema = StoredRecordExchangeSpecSchema.refine(
  (spec) => spec.authentication === undefined,
  { message: "exchangeFile must not contain an authentication block" },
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

/**
 * The fields the configuration-only rule binds to the secret's presence, each
 * with the name its refusal gives it: a record without a `sharedSecret` holds
 * none of them, and holds the condition fields and the signing identity in
 * their none form only.
 */
const SECRET_BOUND_FIELDS = [
  { field: "expires", named: "expires" },
  { field: "schedule", named: "schedule" },
  { field: "lastRun", named: "lastRun" },
  { field: "recentRuns", named: "recentRuns" },
  { field: "rotationInFlightSince", named: "rotationInFlightSince" },
  { field: "relayRegistrar", named: "relayRegistrar" },
  {
    field: "relayRegistrationPendingSince",
    named: "relayRegistrationPendingSince",
  },
  { field: "ownRelay", named: "ownRelay" },
  { field: "defaultRelayOn", named: "defaultRelayOn" },
  { field: "rotationHistory", named: "rotationHistory" },
  { field: "previousSharedSecret", named: "previousSharedSecret" },
  { field: "heldAppUpdate", named: "held app update" },
  { field: "defaultRelayRefusal", named: "default relay refusal" },
  { field: "signingIdentity", named: "signing identity" },
  { field: "workingDirectoryHandle", named: "platform handle" },
] as const satisfies ReadonlyArray<{
  field: keyof ManagedExchangeRecord;
  named: string;
}>;

/** Whether `record` holds the secret-bound `field`: present, or for the three
 * fields with a none form, in another form. */
function secretBoundFieldHeld(
  record: ManagedExchangeRecord,
  field: (typeof SECRET_BOUND_FIELDS)[number]["field"],
): boolean {
  if (
    field === "heldAppUpdate" ||
    field === "defaultRelayRefusal" ||
    field === "signingIdentity"
  )
    return record[field].kind !== "none";
  return record[field] !== undefined;
}

/**
 * The SFTP connection a saved browser run is stored with: the server's host,
 * port, directory, username and host-key pins, and nothing else, so no
 * credential or option of the run is carried into the record.
 */
export function sftpConnectionWithoutCredential(
  connection: SFTPConnectionConfig,
): SFTPConnectionConfig {
  const { host, port, path, username, hostKeyFingerprint } = connection.server;
  return {
    channel: MANAGED_SFTP_CHANNEL,
    server: {
      host,
      ...(port !== undefined && { port }),
      ...(path !== undefined && { path }),
      username,
      ...(hostKeyFingerprint !== undefined && { hostKeyFingerprint }),
    },
  };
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
 * which its runs do not read, since they sign in with this browser's key,
 * and none of the webrtc relay fields. `side` is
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
    side: z.enum(["inviter", "acceptor"]).optional(),
    sftpRelayUrl: z
      .string()
      .check(maxCodeUnits(MAX_SFTP_RELAY_URL_LENGTH))
      .refine((url) => sftpRelayUrlRefusal(url, "sftpRelayUrl") === undefined, {
        message: "sftpRelayUrl must be an SFTP relay url core accepts",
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
        ({ field }) => !secretBoundFieldHeld(record, field),
      ),
    {
      message:
        "a record without a sharedSecret is configuration only and must hold " +
        `no ${SECRET_BOUND_FIELDS.map(({ named }) => named)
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
        "a signing identity is held only beside a document whose signing " +
        "mode is certificate",
    },
  );

/**
 * Parse and validate a value read from the store as a {@link ManagedExchangeRecord}.
 * An earlier `schemaVersion` a migration reads is migrated in memory, `raw` left
 * as it is. Throws on any other `schemaVersion`, an over-long label, a malformed
 * secret, or a document holding an `authentication` block, rather than silently
 * accepting.
 *
 * @param migrations the record's migrations; this build's by default.
 * @throws {FormatMigrationError} if a migration fails, naming its cause.
 * @throws {ZodError} if the value is not a valid v10 record.
 */
export function parseManagedExchangeRecord(
  raw: unknown,
  migrations: FormatMigrations<string> = MANAGED_EXCHANGE_MIGRATIONS,
): ManagedExchangeRecord {
  return ManagedExchangeRecordSchema.parse(migrateOnRead(raw, migrations));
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

/** The first relay url a read refused, from the error it threw (a stored
 * record's {@link parseManagedExchangeRecord}, or a backup's restore): the
 * url's kind and core's reason, which names it by position and never by its
 * text ({@link isRelayUrlRefusalIssue}). Undefined where the read failed for
 * any other reason. */
export function refusedRelayUrlOf(
  error: unknown,
): { kind: "stun" | "turn"; reason: string } | undefined {
  if (!(error instanceof z.ZodError)) return undefined;
  const issue = error.issues.find((each) => isRelayUrlRefusalIssue(each));
  if (issue === undefined) return undefined;
  const kind = [...issue.path]
    .reverse()
    .find(
      (segment): segment is "stun" | "turn" =>
        segment === "stun" || segment === "turn",
    );
  return kind === undefined ? undefined : { kind, reason: issue.message };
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
 * A per-entry read of the stored list: the entries that parsed as v10 records, and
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
 * @throws {ZodError} if the value is not a valid v10 record.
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

/** Everything a caller supplies to compose the persisted exchange-file document
 * from a credential-free webrtc locator. The linkage terms and connection locator
 * are the document's substance; the optional blocks mirror
 * {@link mintExchangeFile}'s input. */
export interface ManagedExchangeFileComposition {
  /** The credential-free webrtc rendezvous locator the connection block is
   * composed from (no credential is representable, see
   * {@link WebRTCExchangeLocator}), or the SFTP connection a saved run used,
   * of which only the server's address, directory, username and host-key
   * pins are kept. */
  connection: WebRTCExchangeLocator | SFTPConnectionConfig;
  /** The validated linkage terms both parties agreed on. */
  linkageTerms: ExchangeSpec["linkageTerms"];
  /** This party's column metadata, when authored. */
  metadata?: ExchangeSpec["metadata"];
  /** This party's per-party standardization, when authored. */
  standardization?: ExchangeSpec["standardization"];
  /** The `deduplicate` an accepted invitation declared for the partner's own
   * side -- this party's terms-side commitment. Absent for a party that accepted
   * no invitation, which has no declaration to bind. */
  expectedPartnerDeduplicate?: boolean;
  /** Which of this party's own input columns its result file holds beside the
   * partner's values, decided at the mint and held verbatim so a scheduled
   * re-run writes the same file the one-shot run did. Absent where the
   * operator chose nothing, or the terms leave it nothing to act on. */
  includeOwnColumns?: ExchangeSpec["includeOwnColumns"];
  /** Whether this party's result file ends with the `matched_on_key` column,
   * decided at the mint and held verbatim like {@link includeOwnColumns}. */
  includeMatchingKey?: ExchangeSpec["includeMatchingKey"];
  /** The field-delimiter choice this party's input file is read under and its
   * result file written with -- a character, or the reserved detect word --
   * chosen at the file step and held verbatim so a run with nobody present reads
   * the file the way the operator does. Absent reads and writes commas. */
  csvDelimiter?: ExchangeSpec["csvDelimiter"];
  /** This party's note on where its results are filed and how long they are
   * kept, written into its own exchange record at each run. Absent where the
   * operator wrote none. */
  retentionDisposition?: ExchangeSpec["retentionDisposition"];
  /** The relays this exchange's runs may use, written to the connection as
   * the command line's `connection.allowed_relays`. An empty list keeps no
   * TURN url; absent restricts none. */
  allowedRelays?: ReadonlyArray<string>;
  /** The receipt-signing block of an exchange that signs, held with no
   * identity file: the browser identity it signs with is the record's own
   * {@link ManagedExchangeRecord.signingIdentity}. */
  signing?: ExchangeSpec["signing"];
}

/**
 * Compose the persisted exchange-file document from a credential-free webrtc
 * locator, through the same {@link assembleExchangeSpec} the mint path
 * serializes, so one code path holds the assembly rule for both artifacts. The
 * connection is expanded from the locator through {@link connectionFromLocator}
 * (validated through the strict `WebRTCEndpointSchema`, so a credential-bearing
 * field is rejected rather than stripped), with `allowedRelays` beside it where
 * given; the schema's parse result, never the raw input, is what the record
 * persists, so no credential is representable in a stored document and no
 * `authentication` block is ever assembled. An SFTP connection keeps the
 * fields {@link sftpConnectionWithoutCredential} names and no other.
 *
 * @throws {ZodError} if the assembled spec fails validation (an out-of-range port,
 *   a malformed locator, a smuggled unknown key on the locator, an allowed
 *   relay not of core's entry form).
 */
export function composeManagedExchangeFile(
  composition: ManagedExchangeFileComposition,
): ExchangeSpec {
  const { connection: locator, allowedRelays, ...document } = composition;
  const connection =
    locator.channel === MANAGED_SFTP_CHANNEL
      ? sftpConnectionWithoutCredential(locator)
      : connectionFromLocator(locator);
  return assembleExchangeSpec({
    ...document,
    connection:
      allowedRelays !== undefined && connection.channel === "webrtc"
        ? { ...connection, allowedRelays: [...allowedRelays] }
        : connection,
  });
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
 * A relay url a stored record holds that core refuses, which holds the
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
  limit?: number,
): StoredRelayUrlPosition | undefined {
  let urls = 0;
  for (const [index, value] of values.entries()) {
    if (value === undefined) continue;
    const read = readRelayUrlValue(value, kind, index);
    if (read.refusals.length > 0) {
      const parts = splitRelayUrlValue(value);
      if (parts.length === 1) return { entry: index + 1 };
      const url = parts.findIndex(
        (part) => readRelayUrlValue(part, kind).refusals.length > 0,
      );
      return { entry: index + 1, url: url + 1 };
    }
    urls += read.urls.length;
    if (limit !== undefined && urls > limit) return { pastLimit: limit };
  }
  return undefined;
}

/**
 * What holds `record`'s runs, scheduled and attended alike: the first relay
 * url it holds that core refuses, looked for in its own relay
 * ({@link ownRelayUrlProblem}), then its exchange file's TURN and STUN lists,
 * then those of the relay its partner's invitation named. Read from the
 * stored values themselves, so the write that replaces the url lifts it and
 * nothing else does. Undefined where the record's runs are not held.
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
    );
    if (position !== undefined)
      return { setting: list.setting, kind: list.kind, position };
  }
  return undefined;
}

/**
 * Raised where a backup or a command-line export is asked of a record whose
 * runs a relay url holds ({@link managedRelayUrlHold}): a backup's restore
 * refuses the url, and so does the command line. `hold` is what holds it.
 */
export class ManagedRelayUrlHeldError extends Error {
  /** The url that holds the record. */
  readonly hold: ManagedRelayUrlHold;

  constructor(hold: ManagedRelayUrlHold, refused: string) {
    super(
      `This exchange holds a relay url that is not valid, so it cannot be ` +
        `${refused} until that url is replaced.`,
    );
    this.name = "ManagedRelayUrlHeldError";
    this.hold = hold;
  }
}

/**
 * Refuse `record` where a relay url holds its runs, naming what was refused.
 *
 * @throws {ManagedRelayUrlHeldError} if {@link managedRelayUrlHold} holds it.
 */
export function refuseManagedRelayUrlHold(
  record: Pick<ManagedExchangeRecord, "ownRelay" | "exchangeFile">,
  refused: "backed up" | "exported for the command line",
): void {
  const hold = managedRelayUrlHold(record);
  if (hold !== undefined) throw new ManagedRelayUrlHeldError(hold, refused);
}

/** The fields a caller supplies to create a new managed exchange record. The
 * `id` and `schemaVersion` are assigned by {@link buildManagedExchangeRecord};
 * the local policy and bookkeeping fields default to absent (the opt-in
 * policy). */
export interface NewManagedExchange {
  /** The operator's display label (validated to {@link MAX_LABEL_LENGTH}). */
  label: string;
  /** The composed exchange-file document (see
   * {@link composeManagedExchangeFile}). */
  exchangeFile: ExchangeSpec;
  /** This party's side of the partnership. Present exactly when the document's
   * connection is webrtc or the record runs over sftp (see
   * {@link ManagedExchangeRecord.side}). */
  side?: ManagedExchangeSide;
  /** The SFTP relay an sftp exchange's runs dial, beside its secret (see
   * {@link ManagedExchangeRecord.sftpRelayUrl}). */
  sftpRelayUrl?: string;
  /** The current rotated shared secret. Absent only for a configuration-only
   * record, which holds settings to edit and export and runs nothing here (see
   * {@link ManagedExchangeRecord.sharedSecret}). */
  sharedSecret?: string;
  /** A working-folder grant, when the operator has already taken one. */
  workingDirectoryHandle?: FileSystemDirectoryHandle;
  /** The max-token-age policy, when the operator opts in. */
  tokenMaxAgeDays?: number;
  /** The `expires` stamp, when a policy is already in force. */
  expires?: string;
  /** The agreed run schedule, when saved as recurring. */
  schedule?: ManagedExchangeSchedule;
  /** Prior run bookkeeping to retain. Set only by an import, which restores
   * the artifact's snapshot of `lastRun` so the first wake after an import reads the
   * same catch-up state the source had; a freshly-created record has no run yet. */
  lastRun?: ManagedExchangeLastRun;
  /** A standing condition to retain. Set only by an import, for the reason
   * `lastRun` is: an import that dropped one would be a way to clear a condition
   * only the operator, a re-invite, or a delete may clear. */
  standingCondition?: ManagedStandingCondition;
  /** The relay registrar the exchange registers at, set only by an import of
   * a backup or a command-line pair naming one. */
  relayRegistrar?: RelayRegistrar;
  /** An unconfirmed relay key registration, set only by an import of a backup
   * or a key file recording one, so the first run here retries it. */
  relayRegistrationPendingSince?: string;
  /** Why no run can confirm {@link relayRegistrationPendingSince}, set only by
   * a backup import holding it beside the marker. */
  relayRegistrationPendingReason?: ManagedRelayRegistrationPendingReason;
  /** The rotation history: the entry of the invitation's secret on a deposit
   * after a completed run, or the history a backup or key file holds on an
   * import. An empty history is stored as none. */
  rotationHistory?: ReadonlyArray<RotationHistoryEntry>;
  /** The exchange's own relays, where it has any. */
  ownRelay?: OwnRelay;
  /** `true` where the exchange uses the relay server a build offers switched
   * off. */
  defaultRelayOn?: boolean;
  /** The browser identity the exchange signs with, where it signs; absent
   * signs nothing. */
  signingIdentity?: ManagedSigningIdentityField;
}

/**
 * Build a complete {@link ManagedExchangeRecord} from the caller's fields: assign
 * a fresh `id` and the v10 `schemaVersion`, then validate the whole record through
 * the schema so the label cap, the credential-free document, and the secret
 * format are enforced at write. The optional local fields are attached only when
 * present, so an absent policy is an omitted key rather than an explicit
 * `undefined`; `standingCondition` is required, so it is always written, holding
 * {@link NO_STANDING_CONDITION} unless an import supplies one to retain, and
 * `heldAppUpdate` and `defaultRelayRefusal` hold {@link NO_HELD_APP_UPDATE}
 * and {@link NO_DEFAULT_RELAY_REFUSAL}: each is this device's alone.
 * `signingIdentity` holds {@link NO_SIGNING_IDENTITY} unless the caller names
 * one. The document and the own relay are new values, so a relay url the
 * stored record's read would keep is refused here.
 *
 * @throws {ZodError} if the assembled record is invalid (an over-long label, a
 *   malformed secret, a document holding an `authentication` block, a relay
 *   url that is not valid).
 */
export function buildManagedExchangeRecord(
  fields: NewManagedExchange,
): ManagedExchangeRecord {
  const record = {
    schemaVersion: MANAGED_EXCHANGE_SCHEMA_VERSION,
    id: crypto.randomUUID(),
    label: fields.label,
    exchangeFile: ExchangeSpecSchema.parse(fields.exchangeFile),
    ...(fields.side !== undefined ? { side: fields.side } : {}),
    ...(fields.sftpRelayUrl !== undefined
      ? { sftpRelayUrl: fields.sftpRelayUrl }
      : {}),
    ...(fields.sharedSecret !== undefined
      ? { sharedSecret: fields.sharedSecret }
      : {}),
    ...(fields.workingDirectoryHandle !== undefined
      ? { workingDirectoryHandle: fields.workingDirectoryHandle }
      : {}),
    ...(fields.tokenMaxAgeDays !== undefined
      ? { tokenMaxAgeDays: fields.tokenMaxAgeDays }
      : {}),
    ...(fields.expires !== undefined ? { expires: fields.expires } : {}),
    ...(fields.schedule !== undefined ? { schedule: fields.schedule } : {}),
    ...(fields.lastRun !== undefined ? { lastRun: fields.lastRun } : {}),
    ...(fields.relayRegistrar !== undefined
      ? { relayRegistrar: fields.relayRegistrar }
      : {}),
    ...(fields.relayRegistrationPendingSince !== undefined
      ? { relayRegistrationPendingSince: fields.relayRegistrationPendingSince }
      : {}),
    ...(fields.relayRegistrationPendingReason !== undefined
      ? {
          relayRegistrationPendingReason: fields.relayRegistrationPendingReason,
        }
      : {}),
    ...(fields.rotationHistory !== undefined &&
    fields.rotationHistory.length > 0
      ? { rotationHistory: fields.rotationHistory }
      : {}),
    ...(fields.ownRelay !== undefined
      ? { ownRelay: OwnRelaySchema.parse(fields.ownRelay) }
      : {}),
    ...(fields.defaultRelayOn === true ? { defaultRelayOn: true } : {}),
    standingCondition: fields.standingCondition ?? NO_STANDING_CONDITION,
    heldAppUpdate: NO_HELD_APP_UPDATE,
    defaultRelayRefusal: NO_DEFAULT_RELAY_REFUSAL,
    signingIdentity: fields.signingIdentity ?? NO_SIGNING_IDENTITY,
  };
  return parseManagedExchangeRecord(record);
}

/** The secret a rotation write retires: its history verifier, which the
 * caller derives before the write's transaction opens, and the instant the
 * history is pruned at. Its `expires` is the stored record's own. */
export interface RetiredSecret {
  /** {@link deriveHistoryVerifier} of the secret the write replaces. */
  verifier: string;
  /** The instant of the write, UTC milliseconds. */
  at: number;
}

/**
 * The rotation history after `record` retires its current secret: the
 * secret's entry, with its `expires`, at the head of the stored history, then
 * pruned by {@link pruneRotationHistory} at the write's instant
 * (docs/spec/MANAGED_EXCHANGE_RECORD.md, the `rotationHistory` row).
 *
 * With `retiresSharedSecret` false the write adds no entry and only prunes: a
 * key exchange completed under the previous secret, whose entry the run that
 * retired it added, and the current secret it replaces was never shared.
 */
export function rotationHistoryAfterRetiring(
  record: RunnableManagedExchangeRecord,
  retired: RetiredSecret,
  retiresSharedSecret = true,
): Array<RotationHistoryEntry> {
  return pruneRotationHistory(
    [
      ...(retiresSharedSecret
        ? [
            {
              verifier: retired.verifier,
              ...(record.expires !== undefined
                ? { expires: record.expires }
                : {}),
            },
          ]
        : []),
      ...(record.rotationHistory ?? []),
    ],
    retired.at,
    parseStoredInstant,
  );
}

/** Set `target`'s optional `field` to `value`, remove it for `null`, and leave
 * it as it is for `undefined`. */
function setOrDelete<TKey extends PropertyKey, TValue>(
  target: { [K in TKey]?: TValue },
  field: TKey,
  value: TValue | null | undefined,
): void {
  if (value === null) delete target[field];
  else if (value !== undefined) target[field] = value;
}

/** Set `next`'s rotation history, omitting an empty one. */
function setRotationHistory(
  next: ManagedExchangeRecord,
  history: ReadonlyArray<RotationHistoryEntry>,
): void {
  if (history.length === 0) delete next.rotationHistory;
  else next.rotationHistory = history;
}

/** Set `next`'s previous secret and its `expires`, removing both where
 * `previous` is absent. */
function setPreviousSecret(
  next: ManagedExchangeRecord,
  previous: ManagedExchangeRunRotation["previous"],
): void {
  delete next.previousSharedSecret;
  delete next.previousExpires;
  if (previous === undefined) return;
  next.previousSharedSecret = previous.sharedSecret;
  if (previous.expires !== undefined) next.previousExpires = previous.expires;
}

/**
 * Remove a record's previous secret, producing a validated new record, once
 * the partner's first frame after the terms exchange shows it saved the next
 * secret too. Only the previous secret and its `expires` change; the input
 * record is not mutated.
 *
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangePreviousSecretDropped(
  record: RunnableManagedExchangeRecord,
): RunnableManagedExchangeRecord {
  if (record.previousSharedSecret === undefined) return record;
  const next: ManagedExchangeRecord = { ...record };
  setPreviousSecret(next, undefined);
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/** The rotation fields a successful run advances on the stored record: the
 * rotated secret always, the `expires` bound restamped from the max-age policy
 * (a string to set it, `null` to clear any standing bound), and the pending
 * relay registration. The only fields {@link applyManagedExchangeRotation}
 * touches, so a rotation write cannot hold a stale secret or a stale document
 * -- the persist-before-success write is structurally incapable of it (see
 * docs/spec/MANAGED_EXCHANGE_RECORD.md, "Persist-before-success ordering"). */
export interface ManagedExchangeRotation {
  /** The rotated shared secret (base64url) to persist as the current secret. */
  sharedSecret: string;
  /** The restamped bound to set, or `null` to clear any standing bound. */
  expires: string | null;
  /** The pending relay registration to store: the instant of the rotation,
   * on a record that names a relay registrar. Absent, the record keeps the
   * pending registration it held
   * ({@link pendingRelayRegistrationAfterRotation}). */
  relayRegistrationPendingSince?: string;
  /** Why the pending registration cannot be confirmed by a run, stored with
   * {@link relayRegistrationPendingSince}: a re-invite's. */
  relayRegistrationPendingReason?: ManagedRelayRegistrationPendingReason;
}

/** A partner's fresh invitation taken in place: the
 * {@link ManagedExchangeRotation} fields plus what becomes of the partner
 * signing pin. */
export interface ManagedExchangeAcceptedReinviteRotation extends ManagedExchangeRotation {
  /** The inviter signing fingerprint the invitation states, to store as the
   * document's partner signing pin. */
  partnerSigningFingerprint?: string;
  /** The document's partner pin that the write replaces with
   * {@link partnerSigningFingerprint}, which it requires alongside. Absent, the write replaces no fingerprint. */
  replacesPartnerSigningFingerprint?: string;
  /** The invitation's webrtc endpoint, whose coordination server and relay
   * replace the connection's `server` and `invitationRelay` as an accept of
   * the invitation stores them: present on a webrtc exchange, absent on an
   * sftp one. */
  webrtcEndpoint?: WebRTCEndpoint;
}

/** A run's rotation: the {@link ManagedExchangeRotation} fields plus what the
 * run's key exchange decides about the previous secret
 * ({@link runRotationPrevious}). */
export interface ManagedExchangeRunRotation extends ManagedExchangeRotation {
  /** The secret the key exchange used and its own `expires`, which the
   * initiator's store keeps as the previous secret. Absent, the write keeps
   * none: the responder's store. */
  previous?: { sharedSecret: string; expires?: string };
  /** The key exchange completed under the record's previous secret, so the
   * current secret the write replaces was never shared and the history gains
   * no entry for it. */
  usedPrevious?: true;
}

/**
 * What a run's rotation write stores about the previous secret, given the
 * record the run read and which of its secrets this side's key exchange used:
 * on the initiator, the secret used and its own `expires` as the previous
 * secret; on the responder, none (docs/spec/SHARED_SECRET_ROTATION.md,
 * "The previous secret").
 *
 * @throws {InternalConsistencyError} if the key exchange used a previous
 *   secret the record does not hold.
 */
export function runRotationPrevious(
  record: RunnableManagedExchangeRecord,
  role: "initiator" | "responder",
  localSecretUsed: "current" | "previous",
): Pick<ManagedExchangeRunRotation, "previous" | "usedPrevious"> {
  const usedPrevious = localSecretUsed === "previous";
  const previousSecret = record.previousSharedSecret;
  if (usedPrevious && previousSecret === undefined)
    throw new InternalConsistencyError(
      "the key exchange used a previous secret the record does not hold",
    );
  const used =
    usedPrevious && previousSecret !== undefined
      ? { secret: previousSecret, expires: record.previousExpires }
      : { secret: record.sharedSecret, expires: record.expires };
  return {
    ...(role === "initiator" && {
      previous: {
        sharedSecret: used.secret,
        ...(used.expires !== undefined ? { expires: used.expires } : {}),
      },
    }),
    ...(usedPrevious && { usedPrevious: true as const }),
  };
}

/** A re-invite's rotation: the {@link ManagedExchangeRotation} fields plus, on
 * a webrtc exchange, the coordination server the re-invite's invitation names,
 * which replaces the stored document's webrtc `server` so the inviter's later
 * runs register where the partner's accept of that invitation dials. */
export interface ManagedExchangeReinviteRotation extends ManagedExchangeRotation {
  /** The host, port and path of the coordination server the invitation
   * names: present on a webrtc exchange, absent on an sftp one. */
  signalingServer?: Pick<WebRTCExchangeLocator, "host" | "port" | "path">;
}

/** Why a pending relay registration cannot be confirmed by a run
 * ({@link ManagedExchangeRecord.relayRegistrationPendingReason}). */
export type ManagedRelayRegistrationPendingReason = "reinvite";

/** A record's pending relay registration: the marker and its reason. */
interface PendingRelayRegistration {
  since: string;
  reason?: ManagedRelayRegistrationPendingReason;
}

/**
 * The pending relay registration a rotation write leaves: the one the
 * rotation states, else the one the record held, since a rotation confirms
 * nothing -- on a record naming no registrar only an enrollment does. A
 * reason the record held is kept with the marker, since no rotation recovers
 * the key the registrar holds.
 */
function pendingRelayRegistrationAfterRotation(
  record: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeRotation,
): PendingRelayRegistration | undefined {
  const since =
    rotation.relayRegistrationPendingSince ??
    record.relayRegistrationPendingSince;
  if (since === undefined) return undefined;
  const reason =
    rotation.relayRegistrationPendingReason ??
    record.relayRegistrationPendingReason;
  return reason === undefined ? { since } : { since, reason };
}

/**
 * Apply a rotation to a record, producing a validated new record with only the
 * rotated secret, the `expires` bound, the rotation history, the previous
 * secret, and the pending relay registration changed and the
 * rotation-in-flight marker removed in the same write -- the document, the
 * label, the schedule, the handle, and the run bookkeeping remain untouched. A
 * string `expires` sets the bound; `null` clears it (a policy dropped between
 * runs must not leave a stale bound armed). The history takes the `retired`
 * secret's entry unless the key exchange used the previous secret
 * ({@link rotationHistoryAfterRetiring}). The previous secret becomes the one
 * the rotation states, and none where it states none. The result is
 * re-validated through the schema, so a malformed rotated secret is rejected
 * here. The input record is not mutated.
 *
 * @throws {ZodError} if the rotated record is invalid (a malformed secret).
 */
export function applyManagedExchangeRotation(
  record: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeRunRotation,
  retired: RetiredSecret,
): RunnableManagedExchangeRecord {
  const next: ManagedExchangeRecord = {
    ...record,
    sharedSecret: rotation.sharedSecret,
  };
  setOrDelete(next, "expires", rotation.expires);
  setRotationHistory(
    next,
    rotationHistoryAfterRetiring(
      record,
      retired,
      rotation.usedPrevious !== true,
    ),
  );
  setPreviousSecret(next, rotation.previous);
  delete next.rotationInFlightSince;
  setPendingRelayRegistration(
    next,
    pendingRelayRegistrationAfterRotation(record, rotation),
  );
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

function setPendingRelayRegistration(
  next: ManagedExchangeRecord,
  pending: PendingRelayRegistration | undefined,
): void {
  delete next.relayRegistrationPendingSince;
  delete next.relayRegistrationPendingReason;
  if (pending === undefined) return;
  next.relayRegistrationPendingSince = pending.since;
  if (pending.reason !== undefined)
    next.relayRegistrationPendingReason = pending.reason;
}

/**
 * Raised when an enrollment's confirmation is laid over a record whose secret
 * moved while the registrar was being asked: the key it confirmed is not the
 * one the record now holds, so nothing is stored.
 */
export class ManagedRelayRegistrarStaleError extends Error {
  constructor() {
    super(
      "the exchange ran while the relay registrar was being asked, so the key " +
        "it confirmed is no longer this exchange's; enroll it again",
    );
    this.name = "ManagedRelayRegistrarStaleError";
  }
}

/**
 * Set the relay registrar a record registers at, once the registrar has
 * confirmed it holds the relay key derived from `confirmedSecret`, and drop
 * any pending registration with it; or, with `registrar` undefined, stop
 * registering, dropping the pending registration too, since nothing would
 * retry it. The input record is not mutated.
 *
 * @throws {ManagedRelayRegistrarStaleError} if `confirmedSecret` is not the
 *   secret the record holds.
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeRelayRegistrar(
  record: RunnableManagedExchangeRecord,
  registrar: RelayRegistrar | undefined,
  confirmedSecret?: string,
): RunnableManagedExchangeRecord {
  const next: ManagedExchangeRecord = { ...record };
  setPendingRelayRegistration(next, undefined);
  if (registrar === undefined) delete next.relayRegistrar;
  else {
    if (confirmedSecret !== record.sharedSecret)
      throw new ManagedRelayRegistrarStaleError();
    next.relayRegistrar = registrar;
  }
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/**
 * Drop the pending relay key registration once the registrar confirmed it
 * holds the key derived from `confirmedSecret`. A record holding another
 * secret, or no pending registration, comes back unchanged, the same object.
 *
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeRelayRegistrationConfirmed(
  record: RunnableManagedExchangeRecord,
  confirmedSecret: string,
): RunnableManagedExchangeRecord {
  if (
    record.sharedSecret !== confirmedSecret ||
    record.relayRegistrationPendingSince === undefined
  )
    return record;
  const next: ManagedExchangeRecord = { ...record };
  setPendingRelayRegistration(next, undefined);
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/**
 * Record the `payload.receive` a run filled from the partner's declared send
 * set into the record's terms, where they left it unset, so the next run holds
 * the partner to it. Everything else on the record is untouched, and the
 * result is re-validated through the schema. The input record is not mutated.
 *
 * @throws {Error} if the record's terms already state the list.
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangePayloadReceiveFill(
  record: ManagedExchangeRecord,
  columns: ReadonlyArray<string>,
): ManagedExchangeRecord {
  const terms = record.exchangeFile.linkageTerms;
  if (terms.payload?.receive !== undefined)
    throw new Error("the stored terms already state payload.receive");
  return parseManagedExchangeRecord({
    ...record,
    exchangeFile: {
      ...record.exchangeFile,
      linkageTerms: {
        ...terms,
        payload: {
          ...terms.payload,
          receive: columns.map((name) => ({ name })),
        },
      },
    },
  });
}

/**
 * How a record takes on a partner's changed linkage terms, mirroring the
 * writes the command line makes (docs/CLI.md, "When your partner's terms
 * change", and `alcove terms apply`):
 *
 * - `run`: an attended run took the change on at the terms exchange and
 *   continues under `adoptedTerms` (core's `TermsChange.adoptedTerms`), whose
 *   `payload.receive` follows the partner's send set; the `deduplicate` this
 *   party holds the partner to is left as it was, since the change is not to
 *   it.
 * - `apply`: the operator applied a change a run did not take on -- a stored
 *   proposal, or one the run could not continue under. The terms are derived
 *   from `partnerTerms` as an acceptance derives them, keeping this party's
 *   identity and `deduplicate` and mirroring the partner's `payload.send` into
 *   this party's `payload.receive`, and the partner is held to its stated
 *   `deduplicate`. A `lastRun` recording a refused
 *   terms change is dropped: the change it refused is the one applied, so a
 *   later visit has nothing left to answer.
 * - `update`: the operator applied a partner's terms update, as `alcove
 *   apply` writes one: as `apply` with the update's `linkageTerms`.
 *
 * In every scope, a stored `includeMatchingKey` the new terms do not admit
 * (`matchingKeyUnavailableReason`) is dropped with the terms change
 * ({@link matchingKeyTurnedOffBy}), since the config parse refuses the key
 * beside those terms and the operator cannot clear it first.
 */
export type ManagedTermsChangeWrite =
  | { scope: "run"; adoptedTerms: LinkageTerms; partnerTerms: LinkageTerms }
  | { scope: "apply"; partnerTerms: LinkageTerms }
  | { scope: "update"; update: TermsUpdate };

/**
 * Record a partner's changed linkage terms into the record's exchange file
 * ({@link ManagedTermsChangeWrite}); the connection, secret, and bookkeeping
 * are untouched. The result is
 * re-validated through the schema, and the input record is not mutated.
 *
 * @throws {UsageError} for an `apply` or `update` on a record whose terms
 *   name no identity for this party, or name one the terms cannot hold, or
 *   whose partner terms core's `deriveAcceptedLinkageTerms` refuses.
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangeTermsChange(
  record: ManagedExchangeRecord,
  write: ManagedTermsChangeWrite,
): ManagedExchangeRecord {
  const current = record.exchangeFile;
  const partnerTerms =
    write.scope === "update" ? write.update.linkageTerms : write.partnerTerms;
  let exchangeFile: ExchangeSpec;
  if (write.scope === "run") {
    exchangeFile = { ...current, linkageTerms: write.adoptedTerms };
  } else {
    const identity = current.linkageTerms.identity;
    if (identity === undefined)
      throw new UsageError(
        "this exchange's terms name no identity for this party, so your " +
          "partner's terms cannot be applied to it. Re-invite your partner.",
      );
    const linkageTerms = deriveAcceptedLinkageTerms(
      partnerTerms,
      identity,
      current.linkageTerms.deduplicate,
    );
    exchangeFile = {
      ...current,
      linkageTerms,
      expectedPartnerDeduplicate: partnerTerms.deduplicate,
    };
  }
  if (
    exchangeFile.includeMatchingKey === true &&
    matchingKeyUnavailableReason(exchangeFile.linkageTerms) !== undefined
  )
    delete exchangeFile.includeMatchingKey;
  const next: ManagedExchangeRecord = { ...record, exchangeFile };
  if (write.scope !== "run" && record.lastRun?.failureKind === "terms-change")
    delete next.lastRun;
  return parseManagedExchangeRecord(next);
}

/**
 * Why a terms change turned off the matched-key column, or `undefined` where
 * it did not: `before` asked for the column and `after`, the document
 * {@link applyManagedExchangeTermsChange} wrote, does not, because its terms
 * leave this party no key to name.
 */
export function matchingKeyTurnedOffBy(
  before: ExchangeSpec,
  after: ExchangeSpec,
): MatchingKeyUnavailableReason | undefined {
  if (before.includeMatchingKey !== true || after.includeMatchingKey === true)
    return undefined;
  return matchingKeyUnavailableReason(after.linkageTerms);
}

/**
 * Why `write` would turn off `record`'s matched-key column
 * ({@link matchingKeyTurnedOffBy}), or `undefined` where it would not. A
 * write {@link applyManagedExchangeTermsChange} refuses turns nothing off:
 * its refusal is reported where the write is made.
 */
export function matchingKeyTurnedOffByWrite(
  record: ManagedExchangeRecord,
  write: ManagedTermsChangeWrite,
): MatchingKeyUnavailableReason | undefined {
  if (record.exchangeFile.includeMatchingKey !== true) return undefined;
  let applied: ManagedExchangeRecord;
  try {
    applied = applyManagedExchangeTermsChange(record, write);
  } catch (error) {
    if (error instanceof UsageError || error instanceof z.ZodError)
      return undefined;
    throw error;
  }
  return matchingKeyTurnedOffBy(record.exchangeFile, applied.exchangeFile);
}

/**
 * Whether the operator can choose which of this party's own columns an
 * exchange sends: the document declares its columns (`metadata`), and its
 * terms send the partner payload columns at all -- not a count-only exchange,
 * and not one whose `output` gives the partner no result.
 */
export function managedSentColumnsEditable(
  exchangeFile: ExchangeSpec,
): boolean {
  const { algorithm, output } = exchangeFile.linkageTerms;
  return (
    exchangeFile.metadata !== undefined &&
    algorithm !== "psi-c" &&
    output.shareWithPartner
  );
}

/**
 * Whether a declared column's send choice is the operator's to change here: a
 * payload, ignored, or record identifier column. A column used to match
 * changes with the linkage terms, not here.
 */
export function sentColumnChoiceOffered(column: ColumnMetadata): boolean {
  return (
    column.role === "payload" ||
    column.role === "ignored" ||
    column.role === "identifier"
  );
}

/**
 * The disclosure an offered column ({@link sentColumnChoiceOffered}) takes when
 * it is or is not chosen to send: the record identifier stays the identifier
 * either way, and any other column is sent as payload or ignored.
 */
function sentColumnDisclosure(
  column: ColumnMetadata,
  sent: boolean,
): DisclosureChoice {
  if (column.role === "identifier")
    return sent ? "identifier-sent" : "identifier";
  return sent ? "payload" : "ignored";
}

/**
 * Set which of the record's offered columns ({@link sentColumnChoiceOffered})
 * are sent to the partner: each named in `sent` is sent, each other one is
 * not, and every other column is left as it is. The terms' `payload.send` is
 * restated from the edited metadata (`termsStatingDeclaredPayloadSend`), so
 * the next run and a terms update state the new set. The connection, secret,
 * and bookkeeping are untouched; the input record is not mutated.
 *
 * @throws {UsageError} where the exchange offers no column choice
 *   ({@link managedSentColumnsEditable}) or `sent` names a column it does not
 *   offer.
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangeSentColumns(
  record: ManagedExchangeRecord,
  sent: ReadonlyArray<string>,
): ManagedExchangeRecord {
  const current = record.exchangeFile;
  if (!managedSentColumnsEditable(current) || current.metadata === undefined)
    throw new UsageError(
      "this exchange's terms send your partner no columns, so there is no " +
        "column choice to change",
    );
  const offered = new Set(
    current.metadata
      .filter(sentColumnChoiceOffered)
      .map((column) => column.name),
  );
  if (sent.some((name) => !offered.has(name)))
    throw new UsageError(
      "a column chosen to send is one used to match, or one this exchange " +
        "does not declare; reload the page and choose again",
    );
  const chosen = new Set(sent);
  const metadata = current.metadata.map((column) =>
    sentColumnChoiceOffered(column)
      ? applyDisclosure(
          column,
          sentColumnDisclosure(column, chosen.has(column.name)),
        )
      : column,
  );
  return parseManagedExchangeRecord({
    ...record,
    exchangeFile: {
      ...current,
      metadata,
      linkageTerms: termsStatingDeclaredPayloadSend(
        current.linkageTerms,
        metadata,
      ),
    },
  });
}

/**
 * Pin `fingerprint` as a host key the record's SFTP server may present, in
 * its document's `connection.server.host_key_fingerprint`, so every later
 * run checks the server against it. Where pins are already set it is added
 * beside them, as a rotated key is staged; one already pinned changes
 * nothing. The input record is not mutated.
 *
 * @throws {UsageError} where the record is not an SFTP exchange or
 *   `fingerprint` is not a SHA256 host-key fingerprint.
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangeHostKeyPin(
  record: ManagedExchangeRecord,
  fingerprint: string,
): ManagedExchangeRecord {
  const { connection } = record.exchangeFile;
  if (connection.channel !== "sftp")
    throw new UsageError(
      "this exchange does not connect to an SFTP server, so it has no host " +
        "key to pin",
    );
  if (!HOST_KEY_FINGERPRINT_REGEX.test(fingerprint))
    throw new UsageError(
      "the host key to pin is not a SHA256 fingerprint; enter it as the " +
        "server's administrator gives it",
    );
  const current = connection.server.hostKeyFingerprint;
  const pins =
    current === undefined ? [] : Array.isArray(current) ? current : [current];
  if (pins.includes(fingerprint)) return record;
  return parseManagedExchangeRecord({
    ...record,
    exchangeFile: {
      ...record.exchangeFile,
      connection: {
        ...connection,
        server: {
          ...connection.server,
          hostKeyFingerprint:
            pins.length === 0 ? fingerprint : [...pins, fingerprint],
        },
      },
    },
  });
}

/**
 * Apply a re-invite rotation to a record: advance the rotated secret, the
 * `expires` bound, and the rotation history and remove the rotation-in-flight
 * marker exactly as
 * {@link applyManagedExchangeRotation}, AND drop the previous secret, which a
 * fresh secret ends, and any `lastRun` bookkeeping. A
 * re-invite is the recovery for the failure `lastRun` recorded; leaving that
 * entry in place would re-derive the consumed failure at the next visit, and
 * once the import marker is cleared in the same rotation, a stale `auth`
 * failure would re-derive as the attack tier. Clearing it in the same
 * field-scoped write makes the post-re-invite record treated as holding no
 * failure to tier (see {@link ./managedFailureTiers.ts}). On a webrtc
 * exchange the document's `server` becomes the rotation's `signalingServer`,
 * the coordination server the re-invite named, holding only its host, port
 * and path as a fresh invitation's expanded locator does; an sftp exchange's
 * connection is kept as stored. The signing block, its partner pin included,
 * is kept: a run that meets another partner certificate stops, and only the
 * operator's trust of the presented fingerprint
 * ({@link applyManagedExchangeTrustedPartnerCertificate}) replaces the pin. The
 * rest of the document, the label, the schedule, and the handle remain
 * untouched; the input record is not mutated.
 *
 * @throws {Error} if the record's connection is neither webrtc nor sftp, or
 *   the rotation names a coordination server on sftp or none on webrtc.
 * @throws {ZodError} if the rotated record is invalid (a malformed secret or
 *   server).
 */
export function applyManagedExchangeReinviteRotation(
  record: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeReinviteRotation,
  retired: RetiredSecret,
): RunnableManagedExchangeRecord {
  const { connection } = record.exchangeFile;
  const { signalingServer } = rotation;
  let reinvitedConnection: ConnectionConfig;
  if (connection.channel === "webrtc" && signalingServer !== undefined)
    reinvitedConnection = {
      ...connection,
      server: signalingServerLocator(signalingServer),
    };
  else if (connection.channel === "sftp" && signalingServer === undefined)
    reinvitedConnection = connection;
  else
    throw new Error(
      "a re-invite names a coordination server on a webrtc exchange and none " +
        `on an sftp one; stored connection channel is ${connection.channel}`,
    );
  const next: ManagedExchangeRecord = {
    ...record,
    exchangeFile: { ...record.exchangeFile, connection: reinvitedConnection },
  };
  return withFreshSetupSecret(next, record, rotation, retired);
}

/**
 * Whether a document with `signing` stores a partner signing fingerprint an
 * accepted re-invite states as its pin: it signs in certificate mode, or
 * already holds a pin. Any other document signs nothing and stores none.
 */
export function storesPartnerPin(signing: ExchangeSpec["signing"]): boolean {
  return (
    signing !== undefined &&
    (signing.mode === "certificate" || signing.partnerFingerprint !== undefined)
  );
}

/**
 * Whether `record` can take a fresh invitation from its partner in place
 * ({@link applyManagedExchangeAcceptedReinvite}): an acceptor-side record
 * that runs here, over SFTP or webrtc. The inviter side re-invites instead.
 */
export function takesPartnerInvitationInPlace(
  record: ManagedExchangeRecord,
): record is RunnableManagedExchangeRecord {
  return (
    record.side === "acceptor" &&
    runnableManagedExchange(record) &&
    (managedSftpRunTarget(record) !== undefined ||
      record.exchangeFile.connection.channel === MANAGED_RUN_CHANNEL)
  );
}

/**
 * Whether `record` takes its partner's fresh invitation pasted on its page:
 * one that takes it in place ({@link takesPartnerInvitationInPlace}) and runs
 * over SFTP here. A webrtc one is offered the invitation when it is opened
 * on the accept page instead.
 */
export function takesPartnerReinvite(
  record: ManagedExchangeRecord,
): record is RunnableManagedExchangeRecord {
  return (
    takesPartnerInvitationInPlace(record) &&
    managedSftpRunTarget(record) !== undefined
  );
}

/**
 * How `record` takes its partner's fresh invitation: `"pasted"` on its own
 * page ({@link takesPartnerReinvite}), `"opened"` from the accept page where
 * the operator opens the invitation link, or `"none"` where it does not take
 * one in place.
 */
export type PartnerReinviteIntake = "pasted" | "opened" | "none";

/** {@link PartnerReinviteIntake} of `record`. */
export function partnerReinviteIntake(
  record: ManagedExchangeRecord,
): PartnerReinviteIntake {
  if (takesPartnerReinvite(record)) return "pasted";
  return takesPartnerInvitationInPlace(record) ? "opened" : "none";
}

/**
 * The connection `record` holds after taking an invitation with `endpoint`:
 * on webrtc, the connection with the endpoint's coordination server and
 * relay as {@link connectionFromLocator} expands them, and the rest kept; on
 * sftp, the connection as stored.
 *
 * @throws {Error} if `endpoint` is given on sftp or missing on webrtc.
 */
function connectionAfterTake(
  connection: ConnectionConfig,
  endpoint: WebRTCEndpoint | undefined,
): ConnectionConfig {
  if (connection.channel === MANAGED_SFTP_CHANNEL && endpoint === undefined)
    return connection;
  if (connection.channel !== MANAGED_RUN_CHANNEL || endpoint === undefined)
    throw new Error(
      "taking an invitation names its webrtc endpoint on a webrtc exchange " +
        `and none on an sftp one; stored connection channel is ${connection.channel}`,
    );
  const expanded = connectionFromLocator(endpoint);
  if (expanded.channel !== MANAGED_RUN_CHANNEL)
    throw new InternalConsistencyError(
      "a webrtc endpoint expanded to another channel",
    );
  const { invitationRelay: _replaced, ...rest } = connection;
  return {
    ...rest,
    server: expanded.server,
    ...(expanded.invitationRelay !== undefined
      ? { invitationRelay: expanded.invitationRelay }
      : {}),
  };
}

/**
 * Apply the setup secret of a fresh invitation the partner sent to the
 * acceptor-side record it was checked against
 * (`readPartnerReinvite`, ./managedReinviteAccept.ts): the secret and its
 * `expires` change, and every field a re-invite rotation resets is reset as
 * {@link applyManagedExchangeReinviteRotation} resets it, in the one record
 * the write stores. On webrtc the connection also takes the invitation's
 * coordination server and relay ({@link connectionAfterTake}).
 *
 * The partner signing pin: a rotation that replaces nothing stores its
 * `partnerSigningFingerprint` where the document signs in certificate mode
 * and holds no pin, and a document that signs nothing stores none, as a saved
 * unsigned run does. A rotation naming `replacesPartnerSigningFingerprint`,
 * which must be the document's pin, stores its `partnerSigningFingerprint` in
 * the pin's place; naming it without a `partnerSigningFingerprint` is
 * refused, so no take removes a pin. The rest of the document, including an sftp
 * connection and its host-key pin, a webrtc connection's allowed relays and
 * the record's own relays, the SFTP relay, the label, the schedule and the
 * max-age policy are kept as stored; nothing else of the invitation reaches
 * the record. The input record is not mutated.
 *
 * @throws {Error} if the record does not take a partner's re-invite
 *   ({@link takesPartnerInvitationInPlace}), the rotation names a webrtc
 *   endpoint on sftp or none on webrtc, states a partner signing fingerprint
 *   other than the one the record holds without naming that one as replaced,
 *   names as replaced a fingerprint the record does not hold, or names one as
 *   replaced without stating a fingerprint to replace it.
 * @throws {ZodError} if the result is invalid (a malformed secret,
 *   fingerprint or endpoint).
 */
export function applyManagedExchangeAcceptedReinvite(
  record: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeAcceptedReinviteRotation,
  retired: RetiredSecret,
): RunnableManagedExchangeRecord {
  if (!takesPartnerInvitationInPlace(record))
    throw new Error(
      "only an acceptor-side exchange that runs here takes its partner's " +
        "fresh invitation in place",
    );
  const connection = connectionAfterTake(
    record.exchangeFile.connection,
    rotation.webrtcEndpoint,
  );
  const { signing } = record.exchangeFile;
  const stated = rotation.partnerSigningFingerprint;
  const replaced = rotation.replacesPartnerSigningFingerprint;
  const held = signing?.partnerFingerprint;
  if (replaced !== undefined && replaced !== held)
    throw new Error(
      "this exchange no longer holds the partner signing fingerprint the " +
        "invitation was confirmed against",
    );
  if (replaced !== undefined && stated === undefined)
    throw new Error(
      "an invitation naming no partner signing fingerprint cannot replace " +
        "the one this exchange holds",
    );
  if (
    replaced === undefined &&
    stated !== undefined &&
    held !== undefined &&
    stated !== held
  )
    throw new Error(
      "this exchange holds another partner signing fingerprint, which " +
        "taking an invitation replaces only once the change is confirmed",
    );
  const next: ManagedExchangeRecord = {
    ...record,
    exchangeFile: { ...record.exchangeFile, connection },
  };
  if (
    stated !== undefined &&
    stated !== signing?.partnerFingerprint &&
    signing !== undefined &&
    storesPartnerPin(signing)
  )
    next.exchangeFile = {
      ...next.exchangeFile,
      signing: { ...signing, partnerFingerprint: stated },
    };
  return withFreshSetupSecret(next, record, rotation, retired);
}

/**
 * `next` holding `rotation`'s fresh setup secret and bound, with the fields
 * a fresh setup secret ends reset: the retired secret's history entry is
 * added, and the previous secret, `lastRun`, the rotation-in-flight marker
 * and the standing condition are dropped. `record` is the record as read.
 */
function withFreshSetupSecret(
  next: ManagedExchangeRecord,
  record: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeRotation,
  retired: RetiredSecret,
): RunnableManagedExchangeRecord {
  next.sharedSecret = rotation.sharedSecret;
  setOrDelete(next, "expires", rotation.expires);
  setRotationHistory(next, rotationHistoryAfterRetiring(record, retired));
  setPreviousSecret(next, undefined);
  delete next.lastRun;
  delete next.rotationInFlightSince;
  setPendingRelayRegistration(
    next,
    pendingRelayRegistrationAfterRotation(record, rotation),
  );
  next.standingCondition = NO_STANDING_CONDITION;
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/**
 * Record the partner certificate fingerprint a run adopted at its first
 * authenticated contact as the signing block's partner pin, producing a
 * validated new record. A pin equal to it leaves the record as it is.
 * Nothing else changes; the input record is not mutated.
 *
 * @throws {Error} if the document does not sign in `certificate` mode, or
 *   already pins another fingerprint: core adopts only where none is on file,
 *   and this write replaces no pin.
 * @throws {ZodError} if `fingerprint` is malformed.
 */
export function applyManagedExchangePartnerSigningPin(
  record: RunnableManagedExchangeRecord,
  fingerprint: string,
): RunnableManagedExchangeRecord {
  const { signing } = record.exchangeFile;
  if (signing?.mode !== "certificate")
    throw new Error(
      "a partner signing pin is recorded only for an exchange that signs " +
        "in certificate mode",
    );
  if (signing.partnerFingerprint === fingerprint) return record;
  if (signing.partnerFingerprint !== undefined)
    throw new Error(
      "this exchange already pins another partner signing fingerprint, " +
        "which a run never replaces",
    );
  return runnableManagedExchangeOrRefuse(
    parseManagedExchangeRecord({
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        signing: { ...signing, partnerFingerprint: fingerprint },
      },
    }),
  );
}

/** A partner pin {@link applyManagedExchangePartnerCertificateMove} moved:
 * the record holding it, and the replaced fingerprint the move dropped where
 * the record kept another one. */
export interface ManagedPartnerCertificateMoved {
  record: RunnableManagedExchangeRecord;
  dropped?: string;
}

/**
 * Record a pin a verified succession moved (docs/spec/SIGNED_RECEIPT.md,
 * "Where the moved pin is recorded"): the signing block's
 * `partnerFingerprint` becomes `move.successor` and its `partnerPredecessor`
 * holds `move.predecessor` with `replacedOn`, in one validated new record. A
 * compare-and-set: where the document no longer pins `move.predecessor` in
 * `certificate` mode, nothing is recorded and `undefined` is returned. A
 * replaced fingerprint already kept is replaced, and returned as `dropped`
 * where it differs from `move.predecessor`. The input record is not mutated.
 *
 * @throws {ZodError} if a fingerprint or `replacedOn` is malformed.
 */
export function applyManagedExchangePartnerCertificateMove(
  record: RunnableManagedExchangeRecord,
  move: PartnerCertificateMove,
  replacedOn: string,
): ManagedPartnerCertificateMoved | undefined {
  const { signing } = record.exchangeFile;
  if (
    signing?.mode !== "certificate" ||
    signing.partnerFingerprint !== move.predecessor
  )
    return undefined;
  const kept = signing.partnerPredecessor?.fingerprint;
  const moved = runnableManagedExchangeOrRefuse(
    parseManagedExchangeRecord({
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        signing: {
          ...signing,
          partnerFingerprint: move.successor,
          partnerPredecessor: { fingerprint: move.predecessor, replacedOn },
        },
      },
    }),
  );
  return kept !== undefined && kept !== move.predecessor
    ? { record: moved, dropped: kept }
    : { record: moved };
}

/**
 * Raised when the replaced fingerprint a removal was shown is not the one the
 * record stores: a run recorded a newer move, or another write removed it, so
 * nothing is written. `found` is the replaced fingerprint the stored document
 * holds, `undefined` where it holds none.
 */
export class ManagedReplacedFingerprintChangedError extends Error {
  readonly found: PartnerPredecessor | undefined;

  constructor(found: PartnerPredecessor | undefined) {
    super(
      "the partner's replaced fingerprint changed since the removal was " +
        "shown, so nothing was written",
    );
    this.found = found;
    this.name = "ManagedReplacedFingerprintChangedError";
  }
}

/**
 * Remove the partner's replaced fingerprint from the document's signing
 * block, the operator's removal of a fingerprint whose key they no longer
 * trust, producing a validated new record: what deleting
 * `signing.partner_predecessor` does on the command line. A compare-and-set:
 * `shown` is the replaced fingerprint the operator was shown, and the write
 * refuses unless the block still holds it with the same `replacedOn`. Nothing
 * else changes; the input record is not mutated.
 *
 * @throws {ManagedReplacedFingerprintChangedError} if the block holds no
 *   replaced fingerprint, or another one or date than `shown`.
 */
export function applyManagedExchangeReplacedFingerprintRemoval(
  record: ManagedExchangeRecord,
  shown: PartnerPredecessor,
): ManagedExchangeRecord {
  const { signing } = record.exchangeFile;
  const kept = signing?.partnerPredecessor;
  if (
    signing === undefined ||
    kept?.fingerprint !== shown.fingerprint ||
    kept.replacedOn !== shown.replacedOn
  )
    throw new ManagedReplacedFingerprintChangedError(kept);
  const { partnerPredecessor: _removed, ...rest } = signing;
  return parseManagedExchangeRecord({
    ...record,
    exchangeFile: { ...record.exchangeFile, signing: rest },
  });
}

/**
 * Raised when the refusal a trust was shown for is not the refusal the record
 * stores: a later run stored another one, so nothing is written.
 */
export class ManagedPartnerCertificateRefusalChangedError extends Error {
  constructor() {
    super(
      "the refused partner certificate changed since the trust was shown, so " +
        "nothing was written",
    );
    this.name = "ManagedPartnerCertificateRefusalChangedError";
  }
}

/**
 * Replace the partner pin with the fingerprint of the certificate the record's
 * last run refused, the operator's trust of it, producing a validated new
 * record. `shown` is the refusal the operator was shown: the write refuses
 * unless the refusal the record stores in `lastRun` holds the same two
 * fingerprints, and the value written is the stored `presented`, never
 * `shown`'s. It also refuses unless the document still pins the stored
 * `pinned`, so a trust shown before another write changed the pin, or before
 * the refusal was stored, replaces nothing. Nothing else changes; the input
 * record is not mutated.
 *
 * @throws {ManagedPartnerCertificateRefusalChangedError} if the stored refusal
 *   differs from `shown` in either fingerprint.
 * @throws {Error} if the last run recorded no divergent partner certificate
 *   refusal, the document does not sign in `certificate` mode, or it pins
 *   anything but the refusal's `pinned`.
 */
export function applyManagedExchangeTrustedPartnerCertificate(
  record: RunnableManagedExchangeRecord,
  shown: DivergentPartnerCertificate,
): RunnableManagedExchangeRecord {
  const refused = trustablePartnerCertificate(record);
  const { signing } = record.exchangeFile;
  if (refused === undefined || signing?.mode !== "certificate")
    throw new Error(
      "this exchange stores no refused partner certificate that it still " +
        "pins the fingerprint of",
    );
  if (refused.pinned !== shown.pinned || refused.presented !== shown.presented)
    throw new ManagedPartnerCertificateRefusalChangedError();
  return runnableManagedExchangeOrRefuse(
    parseManagedExchangeRecord({
      ...record,
      exchangeFile: {
        ...record.exchangeFile,
        signing: { ...signing, partnerFingerprint: refused.presented },
      },
    }),
  );
}

/**
 * The divergent refusal `record`'s last run recorded that the operator can
 * still trust: its pinned fingerprint is the document's pin. `undefined` for
 * any other last run, or once the pin has changed.
 */
export function trustablePartnerCertificate(
  record: ManagedExchangeRecord,
): DivergentPartnerCertificate | undefined {
  return recordedPartnerCertificateTrust(record) === "trustable"
    ? record.lastRun?.partnerCertificate
    : undefined;
}

/**
 * Where `record` stands on the divergent refusal its last run recorded
 * ({@link partnerCertificateTrust}); `undefined` for any other last run.
 */
export function recordedPartnerCertificateTrust(
  record: ManagedExchangeRecord,
): ReturnType<typeof partnerCertificateTrust> {
  const refused = record.lastRun?.partnerCertificate;
  return refused !== undefined &&
    record.lastRun?.failureKind === "refused-partner-certificate"
    ? partnerCertificateTrust(record, refused)
    : undefined;
}

/**
 * The date `record`'s replaced fingerprint (`partnerPredecessor`) states,
 * where `refused.presented` is that fingerprint: the partner presented the
 * certificate a verified succession replaced. `undefined` otherwise. It
 * selects copy only; the trust step and its write are the same either way.
 */
export function replacedPartnerCertificateOn(
  record: ManagedExchangeRecord,
  refused: DivergentPartnerCertificate,
): string | undefined {
  const predecessor = record.exchangeFile.signing?.partnerPredecessor;
  return predecessor?.fingerprint === refused.presented
    ? predecessor.replacedOn
    : undefined;
}

/**
 * Where `record` stands on the divergent refusal `refused`: `"trustable"`
 * while it signs in certificate mode and still pins `refused.pinned`,
 * `"trusted"` once it pins `refused.presented`, and `undefined` otherwise.
 */
export function partnerCertificateTrust(
  record: ManagedExchangeRecord,
  refused: DivergentPartnerCertificate,
): "trustable" | "trusted" | undefined {
  const { signing } = record.exchangeFile;
  if (signing?.mode !== "certificate") return undefined;
  if (signing.partnerFingerprint === refused.pinned) return "trustable";
  if (signing.partnerFingerprint === refused.presented) return "trusted";
  return undefined;
}

/**
 * Mark a record's rotation as in flight at `since`, producing a validated new
 * record: the key exchange is about to start and may rotate the secret before
 * this device saves the result. A marker already present is kept with its
 * first instant, since the rotation it records has not completed since. Only
 * the marker changes; the input record is not mutated.
 *
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeRotationInFlight(
  record: RunnableManagedExchangeRecord,
  since: string,
): RunnableManagedExchangeRecord {
  if (record.rotationInFlightSince !== undefined) return record;
  return runnableManagedExchangeOrRefuse(
    parseManagedExchangeRecord({ ...record, rotationInFlightSince: since }),
  );
}

/**
 * Remove a record's rotation-in-flight marker, producing a validated new
 * record, for a responder run whose key exchange completed and which ended
 * at the terms exchange with neither side able to have stored the next
 * secret. Only the marker changes; the input record is not mutated.
 *
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeRotationInFlightCleared(
  record: RunnableManagedExchangeRecord,
): RunnableManagedExchangeRecord {
  if (record.rotationInFlightSince === undefined) return record;
  const next: ManagedExchangeRecord = { ...record };
  delete next.rotationInFlightSince;
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/**
 * Complete a configuration-only record with a record read from a command-line
 * `alcove.yaml` and its `.alcove.key`, producing a validated new record: the
 * document, `side`, max-age policy, key pair, signing identity, relay
 * registrar, own relays, pending registration, rotation history, and SFTP
 * relay come from the pair, an absent policy clearing the stored one.
 * The `id`, label, and standing condition stay as stored. A
 * configuration-only record holds no schedule, run bookkeeping, rotation
 * marker, registrar, or folder grant, so the result holds only what the pair
 * states of those. The inputs are not mutated.
 *
 * @throws {Error} if `stored` holds a shared secret.
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeCommandLinePair(
  stored: ManagedExchangeRecord,
  imported: RunnableManagedExchangeRecord,
): RunnableManagedExchangeRecord {
  if (stored.sharedSecret !== undefined)
    throw new Error(
      "a command-line pair completes only a record that holds a configuration only",
    );
  const next: ManagedExchangeRecord = {
    ...stored,
    exchangeFile: imported.exchangeFile,
    side: imported.side,
    sharedSecret: imported.sharedSecret,
    signingIdentity: imported.signingIdentity,
  };
  if (imported.expires !== undefined) next.expires = imported.expires;
  setOrDelete(next, "tokenMaxAgeDays", imported.tokenMaxAgeDays ?? null);
  if (imported.relayRegistrar !== undefined)
    next.relayRegistrar = imported.relayRegistrar;
  if (imported.relayRegistrationPendingSince !== undefined)
    next.relayRegistrationPendingSince = imported.relayRegistrationPendingSince;
  if (imported.rotationHistory !== undefined)
    next.rotationHistory = imported.rotationHistory;
  if (imported.ownRelay !== undefined) next.ownRelay = imported.ownRelay;
  if (imported.sftpRelayUrl !== undefined)
    next.sftpRelayUrl = imported.sftpRelayUrl;
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/** Which import a record came from: the app's backup file, or a command-line
 * `alcove.yaml` with its `.alcove.key`. */
export type ManagedImportSource = "backup" | "command-line";

/** The own relays a pair import leaves: a pair names only TURN urls and a
 * provider's TURN key, so the stored STUN and WebSocket relay urls stay
 * beside them. */
function ownRelayAfterPairImport(
  stored: OwnRelay | undefined,
  imported: OwnRelay | undefined,
): OwnRelay | undefined {
  if (imported === undefined) return stored;
  const { provider: _storedProvider, ...kept } = stored ?? { stun: [] };
  return {
    ...kept,
    turn: imported.turn,
    ...(imported.provider !== undefined && { provider: imported.provider }),
  };
}

/**
 * The record an import replaces `stored` with, keeping `stored`'s entry
 * (docs/spec/MANAGED_EXCHANGE_RECORD.md, "Replacing a saved copy"):
 *
 * - From the import: the document, `side`, secret, `expires`, max-age policy,
 *   relay registration, rotation history, signing identity, and SFTP relay,
 *   each absent where the import states none, and from a backup also its
 *   schedule, its own relays, and its use of this site's relay server.
 * - From `stored`: the `id`, label, working-folder grant, held app update,
 *   and default relay refusal, and from a pair
 *   import also the schedule and the use of this site's relay server, which a
 *   pair has no field for.
 * - Merged: `lastRun` is the newer of the two, and the run list holds both
 *   copies' entries, newest first. A pair import's own relays are the TURN
 *   urls and provider TURN key the pair names beside `stored`'s STUN and WebSocket relay urls, or
 *   `stored`'s where the pair names none ({@link ownRelayAfterPairImport}).
 * - Across a channel change: a pair on another channel than `stored`'s keeps
 *   none of `stored`'s own relays, use of this site's relay server, or
 *   default relay refusal, which belong to webrtc only. Every other field the record holds on
 *   one channel only (`relayRegistrar`, `sftpRelayUrl`) comes from the
 *   import alone.
 * - The standing condition: `stored`'s where one stands, so the replace clears
 *   none, else the import's.
 *
 * The rotation-in-flight marker is dropped: it belongs to the replaced
 * secret's key exchange. The inputs are not mutated.
 *
 * @throws {ZodError} if the result is not a valid record.
 */
export function applyManagedExchangeImportReplace(
  stored: ManagedExchangeRecord,
  imported: RunnableManagedExchangeRecord,
  source: ManagedImportSource,
): RunnableManagedExchangeRecord {
  const schedule = source === "backup" ? imported.schedule : stored.schedule;
  const sameChannel =
    stored.exchangeFile.connection.channel ===
    imported.exchangeFile.connection.channel;
  const ownRelay =
    source === "backup"
      ? imported.ownRelay
      : ownRelayAfterPairImport(
          sameChannel ? stored.ownRelay : undefined,
          imported.ownRelay,
        );
  const defaultRelayOn =
    source === "backup" || !sameChannel
      ? imported.defaultRelayOn
      : stored.defaultRelayOn;
  const lastRun = newerLastRun(stored.lastRun, imported.lastRun);
  const recentRuns = mergedRecentRuns(stored, imported);
  const next: ManagedExchangeRecord = {
    schemaVersion: stored.schemaVersion,
    id: stored.id,
    label: stored.label,
    exchangeFile: imported.exchangeFile,
    side: imported.side,
    sharedSecret: imported.sharedSecret,
    standingCondition:
      raisedStandingCondition(stored) ?? imported.standingCondition,
    heldAppUpdate: stored.heldAppUpdate,
    defaultRelayRefusal: sameChannel
      ? stored.defaultRelayRefusal
      : NO_DEFAULT_RELAY_REFUSAL,
    signingIdentity: imported.signingIdentity,
    ...(stored.workingDirectoryHandle !== undefined
      ? { workingDirectoryHandle: stored.workingDirectoryHandle }
      : {}),
    ...(imported.expires !== undefined ? { expires: imported.expires } : {}),
    ...(imported.tokenMaxAgeDays !== undefined
      ? { tokenMaxAgeDays: imported.tokenMaxAgeDays }
      : {}),
    ...(schedule !== undefined ? { schedule } : {}),
    ...(lastRun !== undefined ? { lastRun } : {}),
    ...(recentRuns.length > 0 ? { recentRuns } : {}),
    ...(imported.relayRegistrar !== undefined
      ? { relayRegistrar: imported.relayRegistrar }
      : {}),
    ...(imported.relayRegistrationPendingSince !== undefined
      ? {
          relayRegistrationPendingSince: imported.relayRegistrationPendingSince,
        }
      : {}),
    ...(imported.relayRegistrationPendingReason !== undefined
      ? {
          relayRegistrationPendingReason:
            imported.relayRegistrationPendingReason,
        }
      : {}),
    ...(imported.rotationHistory !== undefined
      ? { rotationHistory: imported.rotationHistory }
      : {}),
    ...(ownRelay !== undefined ? { ownRelay } : {}),
    ...(defaultRelayOn !== undefined ? { defaultRelayOn } : {}),
    ...(imported.sftpRelayUrl !== undefined
      ? { sftpRelayUrl: imported.sftpRelayUrl }
      : {}),
  };
  return runnableManagedExchangeOrRefuse(parseManagedExchangeRecord(next));
}

/** The later of two `lastRun` entries by parsed instant, `stored` on a tie. */
function newerLastRun(
  stored: ManagedExchangeLastRun | undefined,
  imported: ManagedExchangeLastRun | undefined,
): ManagedExchangeLastRun | undefined {
  if (stored === undefined) return imported;
  if (imported === undefined) return stored;
  return Date.parse(imported.at) > Date.parse(stored.at) ? imported : stored;
}

/** Both records' run lists in one, newest first, an entry the two share kept
 * once, at most {@link MAX_RECENT_RUNS}. An entry the schema refuses is left
 * out, as {@link withRecordedRun} leaves it out. */
function mergedRecentRuns(
  stored: ManagedExchangeRecord,
  imported: ManagedExchangeRecord,
): Array<ManagedExchangeLastRun> {
  const merged: Array<ManagedExchangeLastRun> = [];
  const seen = new Set<string>();
  for (const run of [...recentRunsOf(stored), ...recentRunsOf(imported)]) {
    const parsed = lastRunSchema.safeParse(run);
    if (!parsed.success) continue;
    const key = JSON.stringify(parsed.data);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(parsed.data);
  }
  return merged
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, MAX_RECENT_RUNS);
}

/** Apply a `lastRun` bookkeeping entry to a record, producing a validated new
 * record with only `lastRun` changed. The document and the secret remain
 * untouched. Separate from a rotation write so the run outcome is recorded
 * without re-touching the rotated secret. The input record is not mutated.
 *
 * Two write rules drop an entry rather than store it, both comparing parsed
 * instants rather than strings, since the schema admits ISO datetimes of
 * varying fractional precision whose lexicographic order diverges from
 * chronological.
 *
 * Monotonic on `at`: an entry older than the stored one leaves the record
 * unchanged. The run+rotate lock serializes the runs it binds, but a failing
 * run's bookkeeping tail ({@link ./managedRun.ts}) is stamped and written after
 * its lock has released, so an entry stamped behind the stored one could
 * otherwise land after -- and mask -- a newer outcome; this guard makes the
 * stale write a no-op instead.
 *
 * A standing condition the entry raises ({@link standingConditionFrom}) is
 * raised whether or not the entry itself lands: the two rules below choose which
 * of two runs' STAMPS the record keeps, while the condition is not one run's
 * stamp but evidence nobody has answered yet, so the run that met it raises it
 * even where a newer entry keeps the `lastRun` slot. A success after a
 * failed-save condition clears it the same way, whether or not its entry lands
 * ({@link withoutConditionAnsweredBySuccess}).
 *
 * A failure never overwrites a success stamped after its own run began:
 * `runStartedAtMs` is the instant the run producing `lastRun` began, and a
 * non-`"succeeded"` outcome is dropped when the stored entry is a
 * `"succeeded"` one stamped at or after it. The `at` comparison alone does not
 * cover this: a failing run's tail is stamped after its lock has released, so
 * another context can run a whole exchange under the lock and record its
 * success in between, leaving the failure as the newer stamp that would land
 * over it. A success is the unrecoverable entry -- nothing re-derives it once
 * overwritten, and a scheduled window that then folds to a miss counts one that
 * was met -- so a stamp sharing the run's start instant is kept too.
 *
 * Neither rule holds for a stored stamp later than `nowMs`, the writer's clock:
 * a stamp from the future (a clock since corrected, or an imported record)
 * would otherwise drop every outcome until wall time passed it. */
export function applyManagedExchangeLastRun(
  record: ManagedExchangeRecord,
  lastRun: ManagedExchangeLastRun,
  runStartedAtMs: number,
  nowMs: number = Date.now(),
): ManagedExchangeRecord {
  const raised = withoutAnsweredRotationInFlight(
    withRunStandingCondition(
      record,
      standingConditionFrom(lastRun),
      lastRun,
      nowMs,
    ),
    lastRun,
  );
  const stored = lastRunNotAfter(record.lastRun, nowMs);
  if (stored !== undefined && Date.parse(stored.at) > Date.parse(lastRun.at))
    return parseManagedExchangeRecord(raised);
  if (
    lastRun.outcome !== "succeeded" &&
    stored?.outcome === "succeeded" &&
    Date.parse(stored.at) >= runStartedAtMs
  )
    return parseManagedExchangeRecord(raised);
  return parseManagedExchangeRecord(withRecordedRun(raised, lastRun));
}

/** `record` with `lastRun` set to `entry` and `entry` put at the head of
 * `recentRuns`, the oldest beyond {@link MAX_RECENT_RUNS} dropped. A record
 * without `recentRuns` starts the list from the `lastRun` it holds. An earlier entry the schema refuses is left out rather than failing
 * the write: `lastRun` is the bookkeeping, and the list only displays it. The
 * input record is not mutated. */
function withRecordedRun(
  record: ManagedExchangeRecord,
  entry: ManagedExchangeLastRun,
): ManagedExchangeRecord {
  const earlier = recentRunsOf(record).filter(
    (run) => lastRunSchema.safeParse(run).success,
  );
  return {
    ...record,
    lastRun: entry,
    recentRuns: [entry, ...earlier].slice(0, MAX_RECENT_RUNS),
  };
}

/** The run outcomes the exchange's page lists, newest first: the record's
 * `recentRuns`, or where that field is absent, the one `lastRun` it holds. */
export function recentRunsOf(
  record: Pick<ManagedExchangeRecord, "lastRun" | "recentRuns">,
): ReadonlyArray<ManagedExchangeLastRun> {
  if (record.recentRuns !== undefined) return record.recentRuns;
  return record.lastRun !== undefined ? [record.lastRun] : [];
}

/** Whether a run entry holds a verdict on the secret: a failed save on this
 * device or a failed-closed handshake. */
export function runHoldsSecretVerdict(run: ManagedExchangeLastRun): boolean {
  return run.failureKind === "storage" || run.failureKind === "auth";
}

/** Whether a run the record lists ({@link recentRunsOf}) after `since` holds
 * a verdict on the secret ({@link runHoldsSecretVerdict}). */
function secretVerdictListedSince(
  record: Pick<ManagedExchangeRecord, "lastRun" | "recentRuns">,
  since: string,
): boolean {
  const sinceMs = Date.parse(since);
  return recentRunsOf(record).some(
    (run) => runHoldsSecretVerdict(run) && Date.parse(run.at) > sinceMs,
  );
}

/** Whether a run the record lists ({@link recentRunsOf}) succeeded after
 * `since`, and where `notAfterMs` is given, no later than it. */
export function runSucceededSince(
  record: Pick<ManagedExchangeRecord, "lastRun" | "recentRuns">,
  since: string,
  notAfterMs: number = Number.POSITIVE_INFINITY,
): boolean {
  const sinceMs = Date.parse(since);
  return recentRunsOf(record).some((run) => {
    const atMs = Date.parse(run.at);
    return run.outcome === "succeeded" && atMs > sinceMs && atMs <= notAfterMs;
  });
}

/** Whether the runs the record lists settle a failed save at `since`: one
 * succeeded after it and none after it holds a verdict on the secret
 * ({@link secretVerdictListedSince}), whichever of the two came first. */
export function runSucceededWithNoVerdictSince(
  record: Pick<ManagedExchangeRecord, "lastRun" | "recentRuns">,
  since: string,
): boolean {
  return (
    runSucceededSince(record, since) && !secretVerdictListedSince(record, since)
  );
}

/**
 * The previous secret a run of `record` would offer at `now`: the record's,
 * on the acceptor, the only side that can be ahead over WebRTC, where core's
 * `offerablePrevious` offers it. `undefined` on the inviter, on a record
 * holding none or no current secret, and once it has expired.
 */
export function offeredManagedPreviousSecret(
  record: Pick<
    ManagedExchangeRecord,
    "side" | "sharedSecret" | "previousSharedSecret" | "previousExpires"
  >,
  now: number,
): string | undefined {
  const previous = record.previousSharedSecret;
  if (
    record.side !== "acceptor" ||
    previous === undefined ||
    record.sharedSecret === undefined
  )
    return undefined;
  return offerablePrevious(
    {
      sharedSecret: previous,
      ...(record.previousExpires !== undefined && {
        expires: record.previousExpires,
      }),
    },
    record.sharedSecret,
    now,
  )?.sharedSecret;
}

/** The stored entry the `lastRun` write rules compare against: `undefined`
 * where it is stamped later than `nowMs`, so the incoming entry replaces it. */
function lastRunNotAfter(
  stored: ManagedExchangeLastRun | undefined,
  nowMs: number,
): ManagedExchangeLastRun | undefined {
  return stored !== undefined && Date.parse(stored.at) > nowMs
    ? undefined
    : stored;
}

/** Whether `lastRun` records an outcome that supersedes a rotation-in-flight
 * marker set at `since`: a key exchange that reached a verdict at or after the
 * marker -- it succeeded, failed closed, or could not save its rotation -- or
 * a `"terms-change"` refusal, which comes before either side stores and so
 * rotated nothing. A no-show, a dropped connection, or a refusal before
 * connecting says nothing about the secret the partner holds, and leaves the
 * marker standing. */
export function answersRotationInFlight(
  lastRun: ManagedExchangeLastRun,
  since: string,
): boolean {
  if (Date.parse(lastRun.at) < Date.parse(since)) return false;
  return (
    lastRun.outcome === "succeeded" ||
    lastRun.failureKind === "terms-change" ||
    standingConditionFrom(lastRun) !== undefined
  );
}

/** `record` with its rotation-in-flight marker removed where `lastRun`
 * supersedes it ({@link answersRotationInFlight}), removed whether or not the
 * entry itself lands, as the condition it raises is. A marker set after the
 * entry's stamp belongs to a later run and stays. */
function withoutAnsweredRotationInFlight(
  record: ManagedExchangeRecord,
  lastRun: ManagedExchangeLastRun,
): ManagedExchangeRecord {
  const since = record.rotationInFlightSince;
  if (since === undefined || !answersRotationInFlight(lastRun, since))
    return record;
  const next: ManagedExchangeRecord = { ...record };
  delete next.rotationInFlightSince;
  return next;
}

/** The standing condition a `lastRun` entry raises, or `undefined` for an entry
 * that raises none. Read off the entry's own `failureKind`, so the stamp a run
 * writes and the condition it raises cannot disagree about what failed. */
export function standingConditionFrom(
  lastRun: ManagedExchangeLastRun,
): ManagedStandingCondition | undefined {
  const kind = lastRun.failureKind;
  if (kind !== "auth" && kind !== "storage" && kind !== "partner-storage")
    return undefined;
  return { since: lastRun.at, kind };
}

/** The raised condition a record holds, or `undefined` where its
 * `standingCondition` records that none stands. The one place the none form is
 * read, so every surface asks the field the same question. */
export function raisedStandingCondition(
  record: ManagedExchangeRecord,
): ManagedStandingCondition | undefined {
  const condition = record.standingCondition;
  return condition.kind === "none" ? undefined : condition;
}

/** The compromise response standing on a record, or `undefined` where the
 * operator has answered no gate. A response rides on the condition it answers,
 * so a record holding none holds no response either. */
export function standingCompromiseResponse(
  record: ManagedExchangeRecord,
): ManagedStandingResponse | undefined {
  return raisedStandingCondition(record)?.response;
}

/** Raise a standing condition on a record, unless one already stands or there is
 * none to raise. First raise wins: the standing condition is the one the operator
 * has yet to answer, and answering it is a single act over everything that stood
 * before it, except where an `auth` raise replaces a failed save's condition
 * ({@link authRaiseReplaces}). The input record is not mutated. */
function withStandingCondition(
  record: ManagedExchangeRecord,
  condition: ManagedStandingCondition | undefined,
): ManagedExchangeRecord {
  if (condition === undefined) return record;
  const standing = raisedStandingCondition(record);
  if (standing !== undefined && !authRaiseReplaces(record, standing, condition))
    return record;
  return { ...record, standingCondition: condition };
}

/** Whether `condition`, an `auth` raise, replaces the `standing` condition
 * holding no response: a `partner-storage` one always, since the partner's
 * report is a claim that must not hide the confirmation this device's own
 * failed handshake calls for; a `storage` one where a run the record lists
 * succeeded after it and no later than the handshake, since that success put
 * both sides on one secret and the failed save no longer explains it. */
function authRaiseReplaces(
  record: ManagedExchangeRecord,
  standing: ManagedStandingCondition,
  condition: ManagedStandingCondition,
): boolean {
  if (condition.kind !== "auth" || standing.response !== undefined)
    return false;
  if (standing.kind === "partner-storage") return true;
  return (
    standing.kind === "storage" &&
    runSucceededSince(record, standing.since, Date.parse(condition.since))
  );
}

/** Whether a successful run clears the record's standing condition: a failed
 * save on either side (`"storage"` or `"partner-storage"`) holding no
 * compromise response, where no run the record lists after it holds a verdict
 * on the secret ({@link secretVerdictListedSince}), which first raise wins
 * kept off the record. An `"auth"` condition stays until the operator's act. */
export function standingConditionClearedBySuccess(
  record: ManagedExchangeRecord,
): boolean {
  const standing = raisedStandingCondition(record);
  return (
    (standing?.kind === "storage" || standing?.kind === "partner-storage") &&
    standing.response === undefined &&
    !secretVerdictListedSince(record, standing.since)
  );
}

/** `record` with a standing failed-save condition cleared where a run
 * succeeded after it and the condition is one a success clears
 * ({@link standingConditionClearedBySuccess}): `lastRun` when it is that
 * success, or a success the record already lists, which covers the failed
 * save's entry that arrives after a later success. A listed success stamped
 * later than `nowMs`, the writer's clock, does not count, so a stamp from the
 * future cannot hold off every new report. Both sides saved the next secret
 * in such a run, which answers the failed save. The input record is not
 * mutated. */
function withoutConditionAnsweredBySuccess(
  record: ManagedExchangeRecord,
  lastRun: ManagedExchangeLastRun | undefined,
  nowMs: number,
): ManagedExchangeRecord {
  const standing = raisedStandingCondition(record);
  if (standing === undefined || !standingConditionClearedBySuccess(record))
    return record;
  const succeededSince =
    (lastRun?.outcome === "succeeded" &&
      Date.parse(lastRun.at) > Date.parse(standing.since)) ||
    runSucceededSince(record, standing.since, nowMs);
  return succeededSince
    ? { ...record, standingCondition: NO_STANDING_CONDITION }
    : record;
}

/** `record` after a run's write: `condition` raised
 * ({@link withStandingCondition}), with a failed-save condition a success
 * answers cleared both before and after the raise
 * ({@link withoutConditionAnsweredBySuccess}). The clear before keeps a
 * condition a success already answered from blocking the raise and then
 * being cleared with the raise lost; the clear after removes a raised one a
 * listed success answers, as for an entry arriving after that success. */
function withRunStandingCondition(
  record: ManagedExchangeRecord,
  condition: ManagedStandingCondition | undefined,
  lastRun: ManagedExchangeLastRun | undefined,
  nowMs: number,
): ManagedExchangeRecord {
  return withoutConditionAnsweredBySuccess(
    withStandingCondition(
      withoutConditionAnsweredBySuccess(record, lastRun, nowMs),
      condition,
    ),
    lastRun,
    nowMs,
  );
}

/** Apply the operator's clear-and-acknowledge to a record, producing a validated
 * new record whose `standingCondition` is back to {@link NO_STANDING_CONDITION}
 * -- the run bookkeeping, the secret, and the document remain untouched. A record
 * holding none is returned unchanged. The input record is not mutated.
 *
 * @throws {ZodError} if the stored record is invalid. */
export function applyManagedExchangeStandingConditionCleared(
  record: ManagedExchangeRecord,
): ManagedExchangeRecord {
  return parseManagedExchangeRecord({
    ...record,
    standingCondition: NO_STANDING_CONDITION,
  });
}

/**
 * Apply the operator's compromise response -- "something does not add up" at a
 * failure gate -- to a record, producing a validated new record whose standing
 * condition holds it. The secret, the document, and the run bookkeeping remain
 * untouched, and the input record is not mutated.
 *
 * First answer stands: a record already holding one comes back unchanged, the
 * same object, so a second gate cannot restamp the instant of the first.
 *
 * The answer always has a carrier. Where no condition stands -- the raise write
 * the failure earned never landed -- this write raises one, of the `"auth"` kind
 * at the last run's instant (the failure being answered) or at `at` where the
 * record holds no run either. Without it the answer would have nowhere to live,
 * and the gate would be put again at the next visit.
 *
 * @throws {ZodError} if the stored record is invalid, or `at` is not an ISO 8601
 *   UTC instant.
 */
export function applyManagedExchangeCompromiseResponse(
  record: ManagedExchangeRecord,
  at: string,
): ManagedExchangeRecord {
  const standing = raisedStandingCondition(record);
  if (standing?.response !== undefined) return record;
  const carrier: ManagedStandingCondition = standing ?? {
    since: record.lastRun?.at ?? at,
    kind: "auth",
  };
  return parseManagedExchangeRecord({
    ...record,
    standingCondition: { ...carrier, response: { kind: "compromise", at } },
  });
}

/** Whether two stored instants denote the same moment, compared as parsed
 * instants for the precision reason {@link applyManagedExchangeLastRun} gives.
 * A string {@link parseStoredInstant} cannot read parses to `NaN`, which never
 * equals itself, so it matches nothing -- holding a conditioned write off a plan
 * it cannot read. */
function sameStoredInstant(left: string, right: string): boolean {
  return parseStoredInstant(left) === parseStoredInstant(right);
}

/** The schedule bookkeeping one closed window produces, written as a unit: the
 * advanced schedule and, when the window earned one, the run entry that goes with
 * it. `nextWindow`, `consecutiveMisses`, and `lastRun` describe a single window's
 * disposition, so a reader must never see a count advanced past a window whose
 * planned attempt has not moved, or the reverse. */
export interface ManagedExchangeScheduleAdvance {
  /** The schedule with `nextWindow` and `consecutiveMisses` advanced. Its
   * `anchor`, `intervalDays`, and `windowSeconds` are the cadence the advance was
   * computed against, and are matched against the stored record rather than
   * written (see {@link applyManagedExchangeScheduleAdvance}). */
  schedule: ManagedExchangeSchedule;
  /** The `nextWindow` the advance was computed FROM, matched against the stored
   * one exactly as the cadence is: the advance is the successor of that one
   * plan, so it lands only while the record still holds it. */
  fromNextWindow: string;
  /** The `consecutiveMisses` the advance was computed FROM, matched the same
   * way: the count is the escalation's own input, and an operator may clear it
   * on the plan the wake is running, so an advance that counted from the old
   * value must not restore it. */
  fromConsecutiveMisses: number;
  /** The window's run bookkeeping. Omitted when the window produced none -- one
   * the single-writer lock was held through, or one a run already recorded its
   * own outcome for. */
  lastRun?: ManagedExchangeLastRun;
  /** The standing condition the window's run raised, carried here so a window
   * whose run could not write its own stamp still leaves the evidence behind
   * (see {@link ./managedScheduleRunner.ts}). Omitted when the window raised
   * none. */
  standingCondition?: ManagedStandingCondition;
  /** Whether the window's first attempt started on older code a hold kept in
   * place. Omitted when the window made no attempt, which leaves the stored
   * value as it is. Not held to {@link evidenceSharedSecret}: it is about this
   * page's code, not the secret. */
  heldAppUpdate?: ManagedHeldAppUpdateField;
  /** Why the window's latest attempt to enroll at the default relay failed,
   * or none. Omitted when the window made no attempt, as
   * {@link heldAppUpdate} is, and not held to {@link evidenceSharedSecret}:
   * it is about the relay, not the secret. */
  defaultRelayRefusal?: ManagedDefaultRelayRefusalField;
  /** The secret the record held when {@link lastRun} and
   * {@link standingCondition} were read: the one the window's last attempt
   * last stored, or the one the wake read where no attempt reported one. Both land only while the stored record
   * still holds it, so a re-invite landing during the window keeps what it
   * wrote and the advance moves the plan alone. */
  evidenceSharedSecret: string | undefined;
}

/** Apply a scheduled window's bookkeeping to a record, producing a validated new
 * record with `schedule` and `lastRun` advanced together and everything else --
 * the document, the secret, the handle -- stays untouched. The input
 * record is not mutated. This is the runner's write; the attended run path
 * records `lastRun` alone and never touches `schedule`.
 *
 * Conditioned on the whole stored plan, which the operator may edit and another
 * wake may advance at any time: the write lands only while the record still
 * holds the cadence the advance was computed against (`anchor`, `intervalDays`,
 * `windowSeconds`) AND still plans the `nextWindow` and holds the
 * `consecutiveMisses` it was computed from. Any other stored schedule leaves the
 * record entirely unchanged; a wake against the stored plan recomputes both.
 *
 * The stored instants are compared as parsed moments rather than strings, for
 * the varying-ISO-precision reason {@link applyManagedExchangeLastRun} states.
 *
 * `lastRun` alone stays monotonic on `at`, the first of the rules
 * {@link applyManagedExchangeLastRun} holds: the schedule advance still applies
 * -- the window did close, whatever landed afterwards -- while a bookkeeping
 * entry staler than the stored one is dropped rather than masking a newer
 * outcome. The entry an advance carries is the catch-up walk's, stamped at an
 * already-closed window, or a skipped window's own, rather than a run in
 * flight, so the monotonic rule is what holds a newer success off it and there
 * is no run start to state.
 * Both stamps are read through {@link parseStoredInstant} rather than
 * `Date.parse`, so a stamp having no UTC designator compares as no run at all,
 * letting the window's own bookkeeping land over it. A stored stamp later than
 * `nowMs` holds nothing off, for the reason {@link applyManagedExchangeLastRun}
 * gives.
 *
 * A standing condition the advance carries is raised under the same plan
 * condition as the rest -- it is this write's second chance at evidence the
 * window's own run may not have persisted, not a guarantee.
 *
 * The `lastRun` and standing condition are also held to
 * `evidenceSharedSecret`: on a record holding another secret, a re-invite's,
 * the schedule advances, since the window was used, and nothing else is
 * written. */
export function applyManagedExchangeScheduleAdvance(
  record: ManagedExchangeRecord,
  advance: ManagedExchangeScheduleAdvance,
  nowMs: number = Date.now(),
): ManagedExchangeRecord {
  const stored = record.schedule;
  if (
    stored === undefined ||
    !sameStoredInstant(stored.anchor, advance.schedule.anchor) ||
    stored.intervalDays !== advance.schedule.intervalDays ||
    stored.windowSeconds !== advance.schedule.windowSeconds ||
    !sameStoredInstant(stored.nextWindow, advance.fromNextWindow) ||
    stored.consecutiveMisses !== advance.fromConsecutiveMisses
  )
    return parseManagedExchangeRecord(record);
  const evidenceStands = record.sharedSecret === advance.evidenceSharedSecret;
  const advanced: ManagedExchangeRecord = {
    ...(evidenceStands
      ? withRunStandingCondition(
          record,
          advance.standingCondition,
          advance.lastRun,
          nowMs,
        )
      : record),
    schedule: advance.schedule,
    ...(advance.heldAppUpdate !== undefined
      ? { heldAppUpdate: advance.heldAppUpdate }
      : {}),
    ...(advance.defaultRelayRefusal !== undefined
      ? { defaultRelayRefusal: advance.defaultRelayRefusal }
      : {}),
  };
  const storedAtMs =
    record.lastRun === undefined
      ? Number.NaN
      : parseStoredInstant(record.lastRun.at);
  if (
    evidenceStands &&
    advance.lastRun !== undefined &&
    !(
      storedAtMs > parseStoredInstant(advance.lastRun.at) && storedAtMs <= nowMs
    )
  )
    return parseManagedExchangeRecord(
      withRecordedRun(advanced, advance.lastRun),
    );
  return parseManagedExchangeRecord(advanced);
}

/**
 * Apply a working-folder grant to a record, producing a validated new record with
 * only `workingDirectoryHandle` changed. A `FileSystemDirectoryHandle` sets (or
 * re-points) the grant; `null` drops it, which leaves no run of this exchange
 * able to read its input with nobody present. Field-scoped, separate from a
 * rotation or a local edit, so taking a folder grant cannot hold a stale secret
 * or a stale document back over a concurrent write. The input record is not
 * mutated.
 *
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangeWorkingDirectory(
  record: ManagedExchangeRecord,
  handle: FileSystemDirectoryHandle | null,
): ManagedExchangeRecord {
  const next: ManagedExchangeRecord = { ...record };
  setOrDelete(next, "workingDirectoryHandle", handle);
  return parseManagedExchangeRecord(next);
}

/** The local fields an operator may edit in place without a re-invite: the
 * display label, the run schedule, the max-token-age policy, and the five
 * per-party settings of the document that are not terms (its own-columns
 * choice, its matched-key choice, its field delimiter, its retention note, and
 * its webrtc connection's allowed relays), and the connection settings: its
 * coordination server, its own relays, and its use of this site's relay
 * server. The agreed terms, the rest of the
 * connection, and the secret are not editable here: the columns this party
 * sends change in place through {@link applyManagedExchangeSentColumns}, while
 * a change to the match or identifier columns is a new exchange. */
export interface ManagedExchangeLocalEdits {
  /** A new display label (validated to {@link MAX_LABEL_LENGTH}). */
  label?: string;
  /** A new run schedule, or `null` to drop it (revert to attended-only). */
  schedule?: ManagedExchangeSchedule | null;
  /** A new max-token-age policy, or `null` to drop it. */
  tokenMaxAgeDays?: number | null;
  /** A new `includeOwnColumns` for the document, or `null` to drop it. */
  includeOwnColumns?: OwnColumnSelection | null;
  /** `true` to set the document's `includeMatchingKey`, or `null` to drop it. */
  includeMatchingKey?: true | null;
  /** A new `csvDelimiter` for the document, or `null` to drop it (a comma). */
  csvDelimiter?: string | null;
  /** A new `retentionDisposition` for the document, or `null` to drop it. */
  retentionDisposition?: string | null;
  /** New allowed relays for the document's webrtc connection, or `null` to
   * drop them so its runs use every relay they list. */
  allowedRelays?: ReadonlyArray<string> | null;
  /** New own relays for the exchange, or `null` to drop them. */
  ownRelay?: OwnRelay | null;
  /** Whether the exchange uses the relay server a build offers switched
   * off. */
  defaultRelayOn?: boolean;
  /** A new coordination server for the document's webrtc connection, held
   * to the validation its runs apply. */
  signalingServer?: Pick<WebRTCExchangeLocator, "host" | "port" | "path">;
  /** The fingerprint of the browser identity the exchange signs its receipts
   * with, or `null` to sign nothing ({@link signingWithIdentity}). */
  signingIdentity?: string | null;
}

/**
 * The record fields a receipt-setting edit sets: the browser identity and a
 * `certificate` signing block, or, for `null`, no identity and a `none` block.
 * Either keeps the partner pin and the replaced fingerprint the signing block
 * holds in any mode, so turning signing off and on again checks the partner
 * against the pin, and receipts signed before a move stay anchored; a `none`
 * block with neither to keep is left out.
 */
function signingWithIdentity(
  exchangeFile: ExchangeSpec,
  fingerprint: string | null,
): Pick<ManagedExchangeRecord, "exchangeFile" | "signingIdentity"> {
  const { signing, ...rest } = exchangeFile;
  const pin = signing?.partnerFingerprint;
  const predecessor = signing?.partnerPredecessor;
  const kept = {
    ...(pin !== undefined ? { partnerFingerprint: pin } : {}),
    ...(predecessor !== undefined ? { partnerPredecessor: predecessor } : {}),
  };
  if (fingerprint === null)
    return {
      exchangeFile:
        Object.keys(kept).length === 0
          ? rest
          : { ...rest, signing: { mode: "none", ...kept } },
      signingIdentity: NO_SIGNING_IDENTITY,
    };
  return {
    exchangeFile: { ...rest, signing: { mode: "certificate", ...kept } },
    signingIdentity: { kind: "browser", fingerprint },
  };
}

/** The edits that change the document rather than a record field. */
const LOCAL_DOCUMENT_EDIT_FIELDS = [
  "includeOwnColumns",
  "includeMatchingKey",
  "csvDelimiter",
  "retentionDisposition",
] as const satisfies ReadonlyArray<
  keyof ManagedExchangeLocalEdits & keyof ExchangeSpec
>;

/**
 * The connection `allowedRelays` sets: the webrtc connection with the list,
 * or without one for `null`. Another channel has no allowed relays, so an
 * edit naming them there is refused rather than dropped by the parse.
 */
function connectionWithAllowedRelays(
  connection: ExchangeSpec["connection"],
  allowedRelays: ReadonlyArray<string> | null,
): ExchangeSpec["connection"] {
  if (connection.channel !== MANAGED_RUN_CHANNEL)
    throw new Error(
      `allowed relays apply to a webrtc connection, not ${connection.channel}`,
    );
  const { allowedRelays: _replaced, ...rest } = connection;
  return allowedRelays === null
    ? rest
    : { ...rest, allowedRelays: [...allowedRelays] };
}

/** The stored `server` of a webrtc connection: only the host, port and path
 * of `server`, as a fresh invitation's expanded locator holds them. */
function signalingServerLocator(
  server: Pick<WebRTCExchangeLocator, "host" | "port" | "path">,
): Pick<WebRTCExchangeLocator, "host" | "port" | "path"> {
  return {
    host: server.host,
    ...(server.port !== undefined ? { port: server.port } : {}),
    ...(server.path !== undefined ? { path: server.path } : {}),
  };
}

/**
 * The connection `server` sets: the webrtc connection naming only the host,
 * port and path given, as a fresh invitation's expanded locator does. A
 * server a run would refuse (`managedSignalingEndpoint`), and an edit on
 * another channel, which has no coordination server, are refused.
 */
function connectionWithSignalingServer(
  connection: ExchangeSpec["connection"],
  server: Pick<WebRTCExchangeLocator, "host" | "port" | "path">,
): ExchangeSpec["connection"] {
  if (connection.channel !== MANAGED_RUN_CHANNEL)
    throw new Error(
      `a coordination server applies to a webrtc connection, not ${connection.channel}`,
    );
  const endpoint = WebRTCEndpointSchema.parse({ channel: "webrtc", ...server });
  if (refusedSignalingEndpointField(endpoint) !== undefined)
    throw new Error("a run would refuse this coordination server address");
  return { ...connection, server: signalingServerLocator(server) };
}

/**
 * Apply local edits to a record, producing a validated new record. Only the
 * label, schedule, max-token-age policy, the document's five per-party
 * settings, the connection settings, and the receipt setting update in place;
 * a `null` drops the corresponding optional field. The result is
 * re-validated through the schema, so an over-long label, a refused
 * delimiter, an allowed relay not of core's entry form, or an own-columns or
 * matched-key choice on terms that cannot act on it is rejected here exactly
 * as at create or import. The input record is not mutated.
 *
 * An edit to `tokenMaxAgeDays` re-derives `expires` conservatively through
 * {@link deriveEditedExpiry}: a shorter policy recomputes the bound from the
 * reconstructed advance anchor, a longer one keeps the current bound (it takes
 * effect only at the next rotation), an added policy stamps `now + days`, and a
 * cleared policy keeps the bound until the next rotation. The rule never moves
 * `expires` later, so an edit cannot stretch a stored credential's life without a
 * rotation (see {@link ./managedTokenAgeEdit.ts}). `now` is the anchor for an
 * added policy; default `Date.now()` for callers that do not inject a clock. An
 * edit that leaves `tokenMaxAgeDays` absent or equal to the stored policy (`null`
 * equal to no policy) leaves `expires` untouched.
 *
 * @throws {ZodError} if the edited record is invalid.
 * @throws {Error} if `allowedRelays` or `signalingServer` is edited on a
 *   connection other than webrtc, or `signalingServer` names a server a run
 *   would refuse.
 */
export function applyManagedExchangeLocalEdits(
  record: ManagedExchangeRecord,
  edits: ManagedExchangeLocalEdits,
  now: number = Date.now(),
): ManagedExchangeRecord {
  const next: ManagedExchangeRecord = { ...record };
  if (edits.label !== undefined) next.label = edits.label;
  setOrDelete(next, "schedule", edits.schedule);
  if (edits.allowedRelays !== undefined)
    next.exchangeFile = {
      ...next.exchangeFile,
      connection: connectionWithAllowedRelays(
        next.exchangeFile.connection,
        edits.allowedRelays,
      ),
    };
  if (edits.signalingServer !== undefined)
    next.exchangeFile = {
      ...next.exchangeFile,
      connection: connectionWithSignalingServer(
        next.exchangeFile.connection,
        edits.signalingServer,
      ),
    };
  if (edits.signingIdentity !== undefined)
    Object.assign(
      next,
      signingWithIdentity(next.exchangeFile, edits.signingIdentity),
    );
  setOrDelete(
    next,
    "ownRelay",
    edits.ownRelay === undefined || edits.ownRelay === null
      ? edits.ownRelay
      : OwnRelaySchema.parse(edits.ownRelay),
  );
  if (edits.defaultRelayOn === true) next.defaultRelayOn = true;
  else if (edits.defaultRelayOn === false) delete next.defaultRelayOn;
  if (LOCAL_DOCUMENT_EDIT_FIELDS.some((field) => edits[field] !== undefined)) {
    const exchangeFile: ExchangeSpec = { ...next.exchangeFile };
    for (const field of LOCAL_DOCUMENT_EDIT_FIELDS)
      setOrDelete(exchangeFile, field, edits[field]);
    next.exchangeFile = exchangeFile;
  }
  // The settings card sends the policy on every save, `null` while it is off,
  // so a save restating the stored policy is not an edit of it.
  if (
    edits.tokenMaxAgeDays !== undefined &&
    (edits.tokenMaxAgeDays ?? undefined) !== record.tokenMaxAgeDays
  ) {
    setOrDelete(next, "tokenMaxAgeDays", edits.tokenMaxAgeDays);
    // `expires` bounds the stored secret, so a record holding none takes the
    // policy alone: the bound is stamped by the run that gives it a secret.
    if (record.sharedSecret !== undefined)
      setOrDelete(
        next,
        "expires",
        deriveEditedExpiry(record, edits.tokenMaxAgeDays, now),
      );
  }
  return parseManagedExchangeRecord(next);
}

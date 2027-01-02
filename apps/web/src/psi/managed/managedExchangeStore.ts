/**
 * The IndexedDB-backed store for managed (recurring) exchange records,
 * origin-isolated by IndexedDB's same-origin model. A thin platform layer over
 * the pure record schema in {@link ./managedExchangeRecord.ts}: every record
 * written or read here is validated against it. The whole exchange --
 * record, secret, working-folder grant, schedule, and run
 * bookkeeping -- is one object under one key, so a delete removes it entirely;
 * there is no separate secret-only retirement (see
 * docs/spec/MANAGED_EXCHANGE_RECORD.md).
 */

import { FormatMigrationError } from "@alcove/document-schema/formatMigration";
import { canonicalString } from "@alcove/document-schema/canonical";
import { deriveHistoryVerifier } from "@alcove/session/rotationHistory";

import {
  clearUnfiledExchangeFlag,
  clearUnfiledExchangeFlags,
  flaggedExchanges,
} from "../unfiledDisclosureFlag";
import {
  unfiledDisclosureKey,
  unfiledDisclosureKeyExchange,
} from "../unfiledDisclosure";
import { mergeIntoStoredDisclosureAccounting } from "../disclosureAccounting";

import {
  ManagedExchangeLockUnavailableError,
  withManagedExchangeLock,
} from "./managedExchangeLock";
import {
  ManagedTermsProposalNotStoredError,
  parseManagedLocalState,
  parseManagedLocalStateOfKey,
  storableManagedLocalState,
} from "./managedLocalStateShape";
import {
  applyManagedExchangeAcceptedReinvite,
  applyManagedExchangeReinviteRotation,
} from "./managedRecordReinvite";
import {
  applyManagedExchangeColumnSettings,
  applyManagedExchangePayloadReceiveFill,
  applyManagedExchangeSentColumns,
  applyManagedExchangeTermsChange,
  sameManagedTermsDocument,
} from "./managedRecordTerms";
import {
  applyManagedExchangeCommandLinePair,
  applyManagedExchangeImportReplace,
} from "./managedRecordImport";
import {
  applyManagedExchangeHostKeyPin,
  applyManagedExchangeReplacedHostKeyPin,
} from "./managedRecordConnection";
import {
  applyManagedExchangeLastRun,
  applyManagedExchangeStandingConditionCleared,
  raisedStandingCondition,
} from "./managedRecordLastRun";
import {
  applyManagedExchangeLocalEdits,
  applyManagedExchangeWorkingDirectory,
  localEditsFor,
} from "./managedRecordLocalEdits";
import {
  applyManagedExchangePartnerSigningPin,
  applyManagedExchangeTrustedPartnerCertificate,
} from "./managedRecordPartnerCertificate";
import {
  applyManagedExchangePreviousSecretDropped,
  applyManagedExchangeRotation,
  applyManagedExchangeRotationInFlight,
  applyManagedExchangeRotationInFlightCleared,
} from "./managedRecordRotation";
import {
  applyManagedExchangeRelayRegistrar,
  applyManagedExchangeRelayRegistrationConfirmed,
} from "./managedRecordRelayRegistration";
import {
  applyManagedExchangeScheduleAdvance,
  withHeldWindowsPassed,
} from "./managedRecordSchedule";
import {
  chosenStoredCopy,
  decideCommandLinePairTarget,
  managedReplaceTarget,
  managedStoredCopy,
} from "./managedPairRecognition";
import {
  diagnoseManagedExchangeRecord,
  managedSftpRunTarget,
  parseManagedExchangeRecord,
  partitionReadableManagedExchanges,
  runnableManagedExchangeOrRefuse,
  safeParseManagedExchangeRecord,
  sameSftpAccountAndRelay,
  sameSftpAccountRelayAndPins,
  storedRecordAheadOfThisBuild,
} from "./managedExchangeRecord";
import {
  findRecordsByTermsAndSide,
  sameAgreedTermsAndSide,
} from "./managedLiveCopyMatch";
import { managedSignInChange, sameSignInChange } from "./managedSignInChange";
import { automaticBackupOnMarker } from "./managedBackupState";
import { buildManagedExchangeRecord } from "./managedRecordBuild";

import type { BrowserHostKeyServer } from "../transport/browserSsh/browserHostKeyTrust";
import type { DivergentPartnerCertificate } from "@alcove/exchange/signingChecks";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";

import type {
  ManagedBackupFile,
  ManagedBackupMarker,
  ManagedFolderBackupLocation,
} from "./managedBackupState";
import type {
  ManagedChosenCopy,
  ManagedPairImportOptions,
  ManagedPairTarget,
  ManagedReplaceTarget,
  ManagedStoredCopy,
} from "./managedPairRecognition";
import type {
  ManagedExchangeAcceptedReinviteRotation,
  ManagedExchangeReinviteRotation,
} from "./managedRecordReinvite";
import type {
  ManagedExchangeDiagnosticEssentials,
  ManagedExchangeLastRun,
  ManagedExchangeReadableRecords,
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type {
  ManagedExchangeRunRotationSource,
  RetiredSecret,
} from "./managedRecordRotation";
import type { ManagedExchangeLocalEditsSource } from "./managedRecordLocalEdits";
import type { ManagedExchangeScheduleAdvance } from "./managedRecordSchedule";
import type { ManagedImportSource } from "./managedRecordImport";
import type { ManagedLocalState } from "./managedLocalStateShape";
import type { ManagedSftpCredential } from "./managedSftpCredential";
import type { ManagedTermsChangeWrite } from "./managedRecordTerms";
import type { NewManagedExchange } from "./managedRecordBuild";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";
import type { StoredDisclosureAccounting } from "../disclosureAccounting";

/** The IndexedDB database name, under the app's origin. */
export const MANAGED_EXCHANGE_DB_NAME = "alcove-managed-exchanges";

/** The object store holding one {@link ManagedExchangeRecord} per key. */
export const MANAGED_EXCHANGE_STORE_NAME = "records";

/**
 * The object store holding the local sibling state for a record (the backup and
 * import markers and any terms proposal), keyed by the record's `id`. A separate
 * store, not a record field: this state must never appear in the export
 * artifact, and keeping it a sibling makes that non-inclusion structural (the
 * exporter reads only the records store). Its shape is governed by
 * {@link ./managedLocalState.ts}.
 */
export const MANAGED_EXCHANGE_LOCAL_STORE_NAME = "localState";

/**
 * The object store holding a record's accounting of disclosures -- its runs'
 * self-attested exchange records -- keyed by the record's `id`. A separate store
 * because it grows with every run and holds free text a partner authored, which
 * no record field does. A backup file holds a copy of it. Its shape is governed
 * by {@link ../disclosureAccounting.ts}.
 */
export const MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME = "disclosures";

/**
 * The object store holding the results a scheduled run left for the operator's
 * next visit, keyed by the record's `id`. A separate store for the same reason as
 * the two above, and for one more: it is the only store here that holds row
 * values, so keeping it outside the record makes its exclusion from the export
 * artifact structural rather than a rule the exporter has to follow. Its shape
 * and retention are governed by {@link ../parkedResults.ts}.
 */
export const MANAGED_EXCHANGE_RESULTS_STORE_NAME = "results";

/**
 * The object store holding what an SFTP exchange signs in to its server with,
 * where this browser remembers it, keyed by the record's `id`. A separate store
 * so the credential is never a record field, and so never in a backup or an
 * export. Its shape is governed by {@link ./managedSftpCredential.ts}.
 */
export const MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME = "sftpClientKeys";

/**
 * The object store holding the API token of the relay provider's TURN key a
 * saved exchange's own relay names, as a plain string, keyed by the record's
 * `id`. A separate store so the token is never a record field, and so never
 * in the export artifact or the command-line export. It is written and
 * deleted only in the record's own transactions
 * ({@link updateManagedExchangeLocalFields}, {@link deleteManagedExchange},
 * the import replace), and held only beside a record whose own relay names
 * a provider.
 */
export const MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME = "turnProviderTokens";

/**
 * The object store holding this browser's signing identities, each a
 * certificate and its non-extractable private key, keyed by the certificate's
 * fingerprint. No exchange owns one, so deleting or clearing exchanges leaves
 * it. Its shape is governed by {@link ../signingIdentityStore.ts}.
 */
export const SIGNING_IDENTITY_STORE_NAME = "signingIdentities";

/** The database schema version this build opens. Bump only for an IndexedDB
 * structural migration (a new object store or index), never for a change to the
 * record's own `schemaVersion`, which the record schema governs.
 * @internal */
export const IDB_VERSION = 4;

/**
 * Open (creating or upgrading) the managed-exchange database. The records store is
 * keyed by the record's `id` (an in-line key path), so a record is its own key and
 * a delete needs only that id; the local-state store is keyed out-of-line by the
 * same id. Callers usually go through the higher-level CRUD functions below rather
 * than opening the database themselves.
 */
export function openManagedExchangeDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    // Per the IndexedDB spec, `blocked` does not abort the request: this same
    // request's onupgradeneeded/onsuccess can still fire after `onblocked` already
    // settled the promise. This flag detects that case so the late success closes
    // the connection instead of leaking it or resolving a second time.
    let blocked = false;
    const request = indexedDB.open(MANAGED_EXCHANGE_DB_NAME, IDB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(MANAGED_EXCHANGE_STORE_NAME))
        db.createObjectStore(MANAGED_EXCHANGE_STORE_NAME, { keyPath: "id" });
      if (!db.objectStoreNames.contains(MANAGED_EXCHANGE_LOCAL_STORE_NAME))
        db.createObjectStore(MANAGED_EXCHANGE_LOCAL_STORE_NAME);
      if (!db.objectStoreNames.contains(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME))
        db.createObjectStore(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME);
      if (!db.objectStoreNames.contains(MANAGED_EXCHANGE_RESULTS_STORE_NAME))
        db.createObjectStore(MANAGED_EXCHANGE_RESULTS_STORE_NAME);
      if (!db.objectStoreNames.contains(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME))
        db.createObjectStore(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME);
      if (!db.objectStoreNames.contains(MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME))
        db.createObjectStore(MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME);
      if (!db.objectStoreNames.contains(SIGNING_IDENTITY_STORE_NAME))
        db.createObjectStore(SIGNING_IDENTITY_STORE_NAME);
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      // Closes on a later open's version-change, so this connection does not hold an
      // older version open and block the next build's upgrade indefinitely (the
      // condition that fires `blocked` below).
      db.onversionchange = () => db.close();
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    // A version-change open is blocked when another live connection still holds an
    // older version, and settles neither way on its own; without this handler the
    // promise would hang forever. Rejecting classifies a blocked open as
    // store-unavailable rather than hanging the caller. The state is transient --
    // the `onversionchange` close above lets the other connection yield -- so a
    // reload recovers it.
    request.onblocked = () => {
      blocked = true;
      reject(
        new Error("managed-exchange database open blocked by another tab"),
      );
    };
  });
}

/**
 * Whether the managed store can be opened at all in this browser. Opens the
 * database and closes the connection at once, since holding it open could block a
 * later version-change transaction. Distinguishes an unopenable store (private
 * mode with storage blocked, an engine without IndexedDB) from an openable one.
 * Resolves `true` on a successful open, `false` when the open rejects, and never
 * rejects itself -- a caller degrades on `false` rather than catching.
 */
export async function probeManagedStoreOpen(): Promise<boolean> {
  try {
    (await openManagedExchangeDatabase()).close();
    return true;
  } catch {
    return false;
  }
}

/**
 * Request that the browser make the origin's storage persistent, so the managed
 * store is not evicted under storage pressure. Best-effort: the grant is never
 * assumed durable, and is not shown as its own status line -- durability rests
 * on rotation, fast re-invite, and the opt-in age bound, not on this request.
 * Returns the browser's grant decision, or `false` where the API is unavailable.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  // `navigator.storage.persist` is typed as always present by the DOM lib but
  // is absent outside a browser and on older engines, where the call throws;
  // the try/catch resolves either case to the secure-by-default no-grant, the
  // same wrap isDiagnosticMode uses for localStorage.
  try {
    return await globalThis.navigator.storage.persist();
  } catch {
    return false;
  }
}

/** The results of the requests {@link ManagedStoreTransaction.readEach} waits
 * on, in order, with an untyped result read as `unknown`. */
type RequestResults<TRequests extends ReadonlyArray<IDBRequest>> = {
  [K in keyof TRequests]: TRequests[K] extends IDBRequest<infer V>
    ? 0 extends 1 & V
      ? unknown
      : V
    : never;
};

/** What {@link runTransaction} hands its body. */
export interface ManagedStoreTransaction {
  /** One of the object stores the transaction spans. */
  store: (name: string) => IDBObjectStore;
  /** Run `step` with the results of `requests` once every one of them has
   * succeeded, while the transaction is still active, so a request `step`
   * issues joins it. A throw from `step` aborts the transaction, which then
   * rejects with that error. */
  readEach: <const TRequests extends ReadonlyArray<IDBRequest>>(
    requests: TRequests,
    step: (results: RequestResults<TRequests>) => void,
  ) => void;
}

/**
 * Run `body` inside one transaction over `storeNames` of the managed-exchange
 * database, resolving with what the function `body` returns yields once the
 * transaction completes, so a caller awaiting this has every write visible to
 * a later read. A readwrite transaction asks for strict durability, requesting
 * OS writeback before it completes.
 *
 * A throw from `body` or from a {@link ManagedStoreTransaction.readEach} step
 * aborts the transaction and rejects with that error. A failed request rejects
 * with that request's own error: its error event reaches the transaction
 * before the abort that follows sets `transaction.error`. The connection is
 * closed once the transaction settles.
 */
export async function runTransaction<T>(
  storeNames: string | ReadonlyArray<string>,
  mode: IDBTransactionMode,
  body: (transaction: ManagedStoreTransaction) => () => T,
): Promise<T> {
  const db = await openManagedExchangeDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const names = typeof storeNames === "string" ? [storeNames] : storeNames;
      const transaction =
        mode === "readwrite"
          ? db.transaction(names, mode, { durability: "strict" })
          : db.transaction(names, mode);
      let failure: unknown;
      const fail = (error: unknown) => {
        failure ??= error;
        transaction.abort();
      };
      const readEach: ManagedStoreTransaction["readEach"] = (
        requests,
        step,
      ) => {
        const run = () => {
          try {
            step(
              requests.map(
                (request) => request.result as unknown,
              ) as RequestResults<typeof requests>,
            );
          } catch (error) {
            fail(error);
          }
        };
        let pending = requests.length;
        if (pending === 0) run();
        for (const request of requests)
          request.onsuccess = () => {
            pending -= 1;
            if (pending === 0) run();
          };
      };
      let settle: () => T;
      try {
        settle = body({
          store: (name) => transaction.objectStore(name),
          readEach,
        });
      } catch (error) {
        fail(error);
      }
      transaction.oncomplete = () => {
        try {
          resolve(settle());
        } catch (error) {
          reject(error);
        }
      };
      transaction.onerror = (event) =>
        reject(
          failure ??
            transactionFailure((event.target as IDBRequest | null)?.error),
        );
      transaction.onabort = () =>
        reject(failure ?? transactionFailure(transaction.error));
    });
  } finally {
    db.close();
  }
}

/** The rejection for a transaction that did not commit: the error IndexedDB
 * gave, or a stated one where it gave none. */
function transactionFailure(error: DOMException | null | undefined): Error {
  return error ?? new Error("the store write was aborted before it committed");
}

/**
 * Create and persist a new managed exchange record. The record is built and
 * validated through {@link buildManagedExchangeRecord} (which assigns `id` and
 * `schemaVersion` and enforces the label cap, the credential-free document, and
 * the secret format). The write uses `{ durability: "strict" }`, requesting OS
 * writeback before the transaction completes. Persistent storage is requested
 * alongside the write ({@link requestPersistentStorage}). Returns the persisted
 * record, including its assigned `id`.
 *
 * `turnProviderToken`, the API token of the TURN key the record's own relay
 * names, is stored beside the record in the same transaction
 * ({@link keepTurnProviderTokenBeside}), so neither is stored where either
 * write fails. `sftpCredential`, what the record's runs sign in to its SFTP
 * server with, is stored in that transaction too.
 *
 * @throws {ZodError} if the fields do not form a valid record, or name a relay
 *   url that is not valid.
 * @throws {Error} if `sftpCredential` is given and the record does not run over
 *   SFTP here.
 */
export async function createManagedExchange(
  fields: NewManagedExchange,
  turnProviderToken?: string,
  sftpCredential?: ManagedSftpCredential,
): Promise<ManagedExchangeRecord> {
  const record = buildManagedExchangeRecord(fields);
  if (
    sftpCredential !== undefined &&
    managedSftpRunTarget(record) === undefined
  )
    throw new Error("the exchange has no SFTP run to keep a sign-in for");
  return await addManagedExchange(record, {
    turnProviderToken,
    sftpCredential,
  });
}

/**
 * {@link createManagedExchange} for a backup's fields: a relay url the stored
 * record's read keeps is kept, with the runs held
 * ({@link ./managedRunHold.ts}). `accounting`, the backup's accounting of
 * disclosures, is stored under the new record's id in the same transaction, so
 * neither is stored where either write fails.
 *
 * @throws {ZodError} if the fields do not form a valid record.
 */
export async function createManagedExchangeFromBackup(
  fields: NewManagedExchange,
  accounting?: StoredDisclosureAccounting,
): Promise<ManagedExchangeRecord> {
  return await addManagedExchange(buildManagedExchangeRecord(fields, "keep"), {
    accounting,
  });
}

/** Persist `record` as a new entry, with what is given to store beside it. */
async function addManagedExchange(
  record: ManagedExchangeRecord,
  {
    turnProviderToken,
    sftpCredential,
    accounting,
  }: {
    turnProviderToken?: string | undefined;
    sftpCredential?: ManagedSftpCredential | undefined;
    accounting?: StoredDisclosureAccounting | undefined;
  },
): Promise<ManagedExchangeRecord> {
  // Fired, not awaited: the request must be made before the record lands, but a
  // browser may gate the grant behind a user prompt, and a denied, absent, or
  // pending grant must neither delay nor fail the create (the helper never
  // rejects; the grant is never assumed).
  void requestPersistentStorage();
  if (
    turnProviderToken === undefined &&
    sftpCredential === undefined &&
    accounting === undefined
  ) {
    await writeRecord((records) => records.add(record));
    return record;
  }
  await runTransaction(
    [
      MANAGED_EXCHANGE_STORE_NAME,
      ...(turnProviderToken !== undefined
        ? [MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME]
        : []),
      ...(sftpCredential !== undefined
        ? [MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME]
        : []),
      ...(accounting !== undefined
        ? [MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME]
        : []),
    ],
    "readwrite",
    ({ store }) => {
      store(MANAGED_EXCHANGE_STORE_NAME).add(record);
      if (turnProviderToken !== undefined)
        keepTurnProviderTokenBeside(
          store(MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME),
          record.id,
          {},
          record,
          turnProviderToken,
        );
      if (sftpCredential !== undefined)
        store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME).put(
          sftpCredential,
          record.id,
        );
      if (accounting !== undefined)
        store(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME).put(
          mergeIntoStoredDisclosureAccounting(undefined, accounting),
          record.id,
        );
      return () => undefined;
    },
  );
  return record;
}

/**
 * Persist a whole managed exchange record, replacing any record with the same
 * `id`. The record is re-validated through {@link parseManagedExchangeRecord}
 * before the write, so an invalid record (an over-long label, a document holding
 * an `authentication` block, a malformed secret) never reaches storage. Uses
 * `{ durability: "strict" }` -- this is the write the persist-before-success
 * ordering runs when a rotation advances the secret.
 *
 * @throws {ZodError} if the record is invalid.
 */
export async function putManagedExchange(
  record: ManagedExchangeRecord,
): Promise<ManagedExchangeRecord> {
  const validated = parseManagedExchangeRecord(record);
  await writeRecord((records) => records.put(validated));
  return validated;
}

/** Issue one write on the records store in its own readwrite transaction. */
async function writeRecord(
  write: (records: IDBObjectStore) => IDBRequest,
): Promise<void> {
  await runTransaction(
    MANAGED_EXCHANGE_STORE_NAME,
    "readwrite",
    ({ store }) => {
      write(store(MANAGED_EXCHANGE_STORE_NAME));
      return () => undefined;
    },
  );
}

/**
 * Read one managed exchange record by `id`, or `undefined` when none exists. The
 * stored value is re-validated through {@link parseManagedExchangeRecord}, which
 * migrates an earlier version in memory and leaves the stored value as it is;
 * a record whose migration fails, or whose `schemaVersion` the current build
 * does not read, rejects loudly rather than loading.
 *
 * @throws {FormatMigrationError} if the stored value's migration fails.
 * @throws {ZodError} if the stored value is not a valid v4 record.
 */
export async function getManagedExchange(
  id: string,
): Promise<ManagedExchangeRecord | undefined> {
  const raw = await runTransaction(
    MANAGED_EXCHANGE_STORE_NAME,
    "readonly",
    ({ store }) => {
      const read = store(MANAGED_EXCHANGE_STORE_NAME).get(id);
      return (): unknown => read.result;
    },
  );
  if (raw === undefined) return undefined;
  return parseManagedExchangeRecord(raw);
}

/**
 * Read every managed exchange record. Each stored value is re-validated through
 * {@link parseManagedExchangeRecord}; a single invalid record rejects the whole
 * read rather than silently dropping it, so a corrupted store, or one holding a
 * record whose migration fails, shows rather than partially loading.
 *
 * @throws {ZodError} if any stored value is not a valid v4 record.
 */
export async function listManagedExchanges(): Promise<
  Array<ManagedExchangeRecord>
> {
  const raws = await runTransaction(
    MANAGED_EXCHANGE_STORE_NAME,
    "readonly",
    ({ store }) => {
      const read = store(MANAGED_EXCHANGE_STORE_NAME).getAll();
      return (): Array<unknown> => read.result;
    },
  );
  return raws.map((raw) => parseManagedExchangeRecord(raw));
}

/**
 * Read every managed exchange record PER ENTRY: an entry this build cannot parse
 * is skipped and its stored key returned beside the records, rather than failing
 * the whole read the way {@link listManagedExchanges} does.
 *
 * This is the UNATTENDED runner's read only (see
 * {@link ./managedScheduleRunner.ts}): a wake has nobody present to meet the
 * read-failed recovery surface, so one unparseable entry must not stop every
 * other exchange's scheduled run.
 *
 * Keys and values are read in ONE transaction, so an entry that fails to parse
 * still yields the key it is stored under (its own `id` is untrusted once the
 * parse fails).
 */
export async function listReadableManagedExchanges(): Promise<ManagedExchangeReadableRecords> {
  return runTransaction(
    MANAGED_EXCHANGE_STORE_NAME,
    "readonly",
    ({ store }) => {
      const records = store(MANAGED_EXCHANGE_STORE_NAME);
      const keys = records.getAllKeys();
      const values = records.getAll();
      return () =>
        partitionReadableManagedExchanges(keys.result, values.result);
    },
  );
}

/**
 * One entry in the diagnostic read: for a stored key, either the display essentials
 * the entry parsed to (`readable`) or an unreadable marker (`unreadable`) holding
 * only the key. Both hold the stored `id`, so a delete-by-key acts on either
 * without requiring a successful parse. Both also hold whether the sibling
 * local-state store states a backup (`backedUp`), so the delete confirm's custody
 * note shows on the recovery path exactly as on the normal list. A boolean
 * suffices for the backup marker, whose timestamp is never shown here, beside
 * the folder and file of a backup a scheduled run wrote (`folderBackup`). A
 * readable entry whose sibling entry does not parse holds `stateUnreadable`:
 * its page cannot load, so nothing it holds can be exported first. An
 * unreadable entry whose migration failed holds the refusal
 * (`migrationFailure`), its message naming the versions and the cause. A
 * record whose `schemaVersion` is later than this build's is `later-version`
 * instead: a later build wrote it, and this page is behind rather than the
 * record damaged.
 */
export type ManagedExchangeDiagnosticEntry =
  | {
      kind: "readable";
      essentials: ManagedExchangeDiagnosticEssentials;
      backedUp: boolean;
      folderBackup?: ManagedFolderBackupLocation;
      stateUnreadable?: true;
    }
  | {
      kind: "unreadable";
      id: string;
      backedUp: boolean;
      folderBackup?: ManagedFolderBackupLocation;
      migrationFailure?: FormatMigrationError;
    }
  | {
      kind: "later-version";
      id: string;
      backedUp: boolean;
      folderBackup?: ManagedFolderBackupLocation;
    };

/**
 * Read every stored entry for the read-failed recovery listing, per-record and
 * NEVER rejecting wholesale -- unlike {@link listManagedExchanges}. Exists ONLY for
 * the recovery surface: it attempts {@link diagnoseManagedExchangeRecord} on each
 * raw value and returns, per stored key, either its display essentials or an
 * unreadable marker, so an operator can discard the offending record even when the
 * normal list cannot load.
 *
 * SECURITY: entries hold display essentials only (label, side, dates, key) plus
 * the sibling custody, which has no secret material and no rotation epoch, and
 * a failed migration's refusal, whose message names versions and no value; the
 * `sharedSecret`, the document, the folder handle, and the backup marker's timestamp
 * never leave the diagnostic extraction. Keyed off the store's own keys rather than
 * the parsed records, so an unreadable entry still yields a key to delete by.
 *
 * The custody is read from the sibling local-state store in the same transaction.
 * A record whose sibling entry is present but does not parse yields its
 * essentials marked `stateUnreadable` where the record itself parses, and the
 * unreadable marker where it does not, and is conservative on doubt: it is
 * treated as backed up (a wrongly-shown custody warning is harmless; a
 * wrongly-suppressed one is not).
 */
export async function listManagedExchangesDiagnostic(): Promise<
  Array<ManagedExchangeDiagnosticEntry>
> {
  const read = await runTransaction(
    [MANAGED_EXCHANGE_STORE_NAME, MANAGED_EXCHANGE_LOCAL_STORE_NAME],
    "readonly",
    ({ store }) => {
      const records = store(MANAGED_EXCHANGE_STORE_NAME);
      const local = store(MANAGED_EXCHANGE_LOCAL_STORE_NAME);
      const requests = {
        keys: records.getAllKeys(),
        values: records.getAll(),
        localKeys: local.getAllKeys(),
        localValues: local.getAll(),
      };
      return () => ({
        keys: requests.keys.result,
        values: requests.values.result as Array<unknown>,
        localKeys: requests.localKeys.result,
        localValues: requests.localValues.result as Array<unknown>,
      });
    },
  );
  const custodyByKey = siblingCustodyByKey(read.localKeys, read.localValues);
  const entries: Array<ManagedExchangeDiagnosticEntry> = [];
  for (let index = 0; index < read.keys.length; index += 1) {
    const key = String(read.keys[index]);
    const value = read.values[index];
    const sibling = custodyByKey.get(key);
    const folderBackup =
      sibling?.folderBackup !== undefined
        ? { folderBackup: sibling.folderBackup }
        : {};
    const custody =
      sibling?.siblingReadable === false
        ? { backedUp: true, stateUnreadable: true as const }
        : { backedUp: sibling?.backedUp ?? false, ...folderBackup };
    try {
      entries.push({
        kind: "readable",
        essentials: diagnoseManagedExchangeRecord(value),
        ...custody,
      });
    } catch (error) {
      // The parse failed, so the record's own `id` is untrusted; the store
      // key is the delete target instead, and the only field shown.
      if (storedRecordAheadOfThisBuild(value)) {
        entries.push({
          kind: "later-version",
          id: key,
          backedUp: custody.backedUp,
          ...folderBackup,
        });
        continue;
      }
      entries.push({
        kind: "unreadable",
        id: key,
        backedUp: custody.backedUp,
        ...folderBackup,
        ...(error instanceof FormatMigrationError
          ? { migrationFailure: error }
          : {}),
      });
    }
  }
  return entries;
}

/** What a sibling entry states about one record's custody, for the diagnostic read:
 * whether the entry parsed, and whether an exported backup remains with the
 * operator. */
interface ManagedExchangeDiagnosticCustody {
  siblingReadable: boolean;
  backedUp: boolean;
  folderBackup?: ManagedFolderBackupLocation;
}

/** Derive each record's custody from the sibling store's parallel key and value
 * arrays. CONSERVATIVE on doubt: a sibling entry that cannot be parsed is treated as
 * backed up (a wrongly-shown custody warning is harmless; a wrongly-suppressed one is
 * not). The backup marker's timestamp is never shown -- only its presence. */
function siblingCustodyByKey(
  keys: ReadonlyArray<IDBValidKey>,
  values: ReadonlyArray<unknown>,
): Map<string, ManagedExchangeDiagnosticCustody> {
  const custodyByKey = new Map<string, ManagedExchangeDiagnosticCustody>();
  for (let index = 0; index < keys.length; index += 1) {
    const key = String(keys[index]);
    try {
      const state = parseManagedLocalState(values[index], key);
      const folderBackup = automaticBackupOnMarker(state?.backup);
      custodyByKey.set(key, {
        siblingReadable: true,
        backedUp: state?.backup !== undefined,
        ...(folderBackup !== undefined ? { folderBackup } : {}),
      });
    } catch {
      custodyByKey.set(key, { siblingReadable: false, backedUp: true });
    }
  }
  return custodyByKey;
}

/** Raised when a write to a stored record finds none under the id: the exchange
 * was removed. Nothing is stored. */
export class ManagedExchangeNotStoredError extends Error {
  constructor(id: string) {
    super(`no managed exchange with id ${id}`);
    this.name = "ManagedExchangeNotStoredError";
  }
}

/** What became of a write made beside an exchange's record: `"written"`, or
 * `"removed"` where no record is stored under the id and so nothing was. */
export type StoredExchangeWrite = "written" | "removed";

/** What {@link writeWhileStored} hands its body: the sibling store, and the
 * transaction's `readEach`. */
export interface SiblingStoreTransaction {
  store: IDBObjectStore;
  readEach: ManagedStoreTransaction["readEach"];
}

/**
 * Run `write` over the sibling store `storeName` where a record is stored under
 * `id`, in the one readwrite transaction that looks for it. A removal deletes
 * the record and its sibling entries in one transaction too, so whichever of
 * the two commits first, nothing stays under a removed exchange's id.
 *
 * The record's key is looked for and its value is not parsed: an exchange this
 * build cannot read is still one it holds.
 *
 * @throws if the database does not open, if `write` throws -- the transaction
 *   aborts and nothing is written -- or if the transaction does not complete.
 */
export function writeWhileStored(
  id: string,
  storeName: string,
  write: (sibling: SiblingStoreTransaction) => void,
): Promise<StoredExchangeWrite> {
  return runTransaction(
    [MANAGED_EXCHANGE_STORE_NAME, storeName],
    "readwrite",
    ({ store, readEach }) => {
      let outcome: StoredExchangeWrite = "removed";
      readEach([store(MANAGED_EXCHANGE_STORE_NAME).getKey(id)], ([key]) => {
        if (key === undefined) return;
        outcome = "written";
        write({ store: store(storeName), readEach });
      });
      return () => outcome;
    },
  );
}

/**
 * Whether a record is stored under `id`, readable by this build or not.
 *
 * @throws if the database does not open, or the transaction does not complete.
 */
export function isManagedExchangeStored(id: string): Promise<boolean> {
  return runTransaction(
    MANAGED_EXCHANGE_STORE_NAME,
    "readonly",
    ({ store }) => {
      const read = store(MANAGED_EXCHANGE_STORE_NAME).getKey(id);
      return () => read.result !== undefined;
    },
  );
}

/** How {@link modifyStoredRecord} reads and writes. */
interface StoredRecordModification {
  /** Narrow the record read before `apply` sees it, refusing a
   * configuration only. */
  runnable?: boolean;
  /**
   * Drop the record's sibling local-state entry, and with it the backup and
   * import markers, in the same transaction as the write that replaces the
   * secret -- clearing a marker in a separate transaction would leave a window
   * where the rotated record reads over stale sibling evidence. An export
   * taken before the rotation holds the old secret, so "marker present" means
   * "an export of the current secret was taken since the last rotation." The
   * import marker clears because a rotation follows a completed handshake
   * proving both parties held the same secret, so it must not shield a later,
   * unexplained handshake failure (see {@link ./managedFailureTiers.ts}).
   */
  rotation?: boolean;
  /** Span the TURN token store and keep its entry beside the record written
   * ({@link keepTurnProviderTokenBeside}), setting `token` where given. */
  turnProviderToken?: { token?: string };
  /** Span the SFTP sign-in store and drop its entry where the record written
   * names another user name: the sign-in is the old account's. */
  sftpSignIn?: boolean;
  /** The `proposedAt` of the kept terms proposal the write answers, dropped in
   * the same transaction ({@link dropAnsweredProposal}). */
  answeredProposal?: string;
}

/**
 * Drop the terms proposal of `proposedAt` from the sibling entry `raw`, leaving
 * its other markers.
 *
 * @throws {ManagedTermsProposalNotStoredError} where the entry holds none, or
 *   another one.
 */
function dropAnsweredProposal(
  local: IDBObjectStore,
  id: string,
  raw: unknown,
  proposedAt: string,
): void {
  const { termsProposal, ...rest } = parseManagedLocalStateOfKey(raw, id) ?? {};
  if (termsProposal?.proposedAt !== proposedAt)
    throw new ManagedTermsProposalNotStoredError();
  if (Object.keys(rest).length === 0) local.delete(id);
  else local.put(storableManagedLocalState(rest), id);
}

/**
 * Keep the TURN token store's entry for `id` beside the record a transaction
 * writes: deleted where `after`'s own relay names no provider, or names
 * another key than `before`'s and no `token` is given; set to `token` where
 * one is given beside a provider; else left as it is.
 */
function keepTurnProviderTokenBeside(
  tokens: IDBObjectStore,
  id: string,
  before: Pick<ManagedExchangeRecord, "ownRelay">,
  after: Pick<ManagedExchangeRecord, "ownRelay">,
  token: string | undefined,
): void {
  const named = after.ownRelay?.provider;
  if (named === undefined) {
    tokens.delete(id);
    return;
  }
  if (token !== undefined) {
    tokens.put(token, id);
    return;
  }
  const held = before.ownRelay?.provider;
  if (held?.provider !== named.provider || held.keyId !== named.keyId)
    tokens.delete(id);
}

/** The user name `record` signs in to its SFTP server with. */
function sftpUsername({
  exchangeFile: { connection },
}: ManagedExchangeRecord): string | undefined {
  return connection.channel === "sftp" ? connection.server.username : undefined;
}

/** What a {@link modifyStoredRecord} `apply` returns to write nothing: the
 * stored record, as read. */
interface UnwrittenRecord<TRecord extends ManagedExchangeRecord> {
  unwritten: TRecord;
}

/**
 * Read the record under `id`, parse it, and write back `apply`'s result
 * inside a SINGLE strict-durability readwrite transaction, so no other write
 * can land between the read and the write-back -- a cross-transaction
 * read-modify-write would have an await gap in which a concurrent rotation
 * write could land and be silently reverted. `apply` must be synchronous (Zod
 * validation is) or the transaction would auto-commit before the write is
 * issued; it throws to abort the transaction, leaving the stored record
 * unchanged. An `apply` returning {@link UnwrittenRecord} writes nothing and
 * resolves with the record it names. The record written, and resolved with, is
 * `apply`'s with the windows that passed under a hold the write lifts settled
 * ({@link withHeldWindowsPassed}).
 *
 * @throws {Error} if no record with `id` exists, or, with `runnable`, if the
 *   stored record holds a configuration only.
 * @throws {ZodError} if the stored value is not a valid record.
 */
function modifyStoredRecord<TRecord extends ManagedExchangeRecord>(
  id: string,
  apply: (
    existing: RunnableManagedExchangeRecord,
  ) => TRecord | UnwrittenRecord<TRecord>,
  options: StoredRecordModification & { runnable: true },
): Promise<TRecord>;
function modifyStoredRecord<TRecord extends ManagedExchangeRecord>(
  id: string,
  apply: (
    existing: ManagedExchangeRecord,
  ) => TRecord | UnwrittenRecord<TRecord>,
  options?: StoredRecordModification,
): Promise<TRecord>;
function modifyStoredRecord<TRecord extends ManagedExchangeRecord>(
  id: string,
  apply: (
    existing: RunnableManagedExchangeRecord,
  ) => TRecord | UnwrittenRecord<TRecord>,
  options: StoredRecordModification = {},
): Promise<TRecord> {
  const { answeredProposal } = options;
  const storeNames = [
    MANAGED_EXCHANGE_STORE_NAME,
    ...(options.rotation === true || answeredProposal !== undefined
      ? [MANAGED_EXCHANGE_LOCAL_STORE_NAME]
      : []),
    ...(options.turnProviderToken !== undefined
      ? [MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME]
      : []),
    ...(options.sftpSignIn === true
      ? [MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME]
      : []),
  ];
  return runTransaction(storeNames, "readwrite", ({ store, readEach }) => {
    const records = store(MANAGED_EXCHANGE_STORE_NAME);
    let written: TRecord;
    readEach([records.get(id)], ([stored]) => {
      if (stored === undefined) throw new ManagedExchangeNotStoredError(id);
      const existing = parseManagedExchangeRecord(stored);
      // The overloads hand an `apply` taking any record only without `runnable`.
      const applied =
        options.runnable === true
          ? apply(runnableManagedExchangeOrRefuse(existing))
          : (
              apply as (
                existing: ManagedExchangeRecord,
              ) => TRecord | UnwrittenRecord<TRecord>
            )(existing);
      if ("unwritten" in applied) {
        written = applied.unwritten;
        return;
      }
      const next = withHeldWindowsPassed(existing, applied);
      written = next;
      records.put(next);
      // Nothing in the sibling entry is kept, so it is deleted unread: an
      // entry this build cannot parse goes too, rather than aborting a
      // rotation the partner has already made.
      if (options.rotation === true)
        store(MANAGED_EXCHANGE_LOCAL_STORE_NAME).delete(id);
      if (options.turnProviderToken !== undefined)
        keepTurnProviderTokenBeside(
          store(MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME),
          id,
          existing,
          next,
          options.turnProviderToken.token,
        );
      if (
        options.sftpSignIn === true &&
        sftpUsername(existing) !== sftpUsername(next)
      )
        store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME).delete(id);
      if (answeredProposal !== undefined) {
        const local = store(MANAGED_EXCHANGE_LOCAL_STORE_NAME);
        readEach([local.get(id)], ([sibling]) =>
          dropAnsweredProposal(local, id, sibling, answeredProposal),
        );
      }
    });
    return () => written;
  });
}

/**
 * What a run's own terms write compares the stored terms with: the terms the
 * run read when it took the lock, or the terms its own last terms write
 * stored. Accepting a kept proposal or a terms update takes no lock, so either
 * can land while the run is in flight; a run's write finding the stored terms
 * moved past these writes nothing, so the operator's write is the one kept.
 */
export interface ManagedRunRecordExpectation {
  id: string;
  linkageTerms: LinkageTerms;
}

/**
 * A run's own terms write: `apply` over the stored record, inside one
 * strict-durability readwrite transaction, only where it still holds the
 * terms `expected` names and `apply` gives a record to write.
 *
 * @returns the record written, or `undefined` where nothing was.
 * @throws {Error} if no record with the id exists.
 */
async function modifyRunRecordIfCurrent(
  expected: ManagedRunRecordExpectation,
  apply: (existing: ManagedExchangeRecord) => ManagedExchangeRecord | undefined,
): Promise<ManagedExchangeRecord | undefined> {
  const outcome = { wrote: false };
  const record = await modifyStoredRecord(expected.id, (existing) => {
    if (
      canonicalString(existing.exchangeFile.linkageTerms) !==
      canonicalString(expected.linkageTerms)
    )
      return { unwritten: existing };
    const next = apply(existing);
    outcome.wrote = next !== undefined;
    return next ?? { unwritten: existing };
  });
  return outcome.wrote ? record : undefined;
}

/**
 * Read the current stored record for `id` and its stored accounting of
 * disclosures, compose the export's bytes from them, AND stamp the record's backup
 * marker as of `backedUpAt` with the file `composeExport` returns, all
 * inside one transaction spanning the record, sibling, and disclosure stores,
 * returning the record read. The accounting is handed over unparsed, so one this
 * build cannot read does not refuse the backup. The marker attests exactly the bytes the export
 * serialized, so a stale-tab export cannot stamp a marker over a secret it did
 * not serialize. Because the mark is cross-store-atomic with the read, a
 * concurrent rotation (which clears the marker in its own cross-store
 * transaction) is never masked: this transaction either marks the pre-rotation
 * record before the rotation clears it, or marks the already-rotated secret.
 * The marker only advances forward, so a slow export's late mark cannot
 * revert a newer one; the other sibling markers are left untouched.
 *
 * `composeExport` runs synchronously here, BEFORE the mark is issued: if it throws
 * (an export that refuses the record it read), the whole transaction aborts and no
 * marker is written. It must stay synchronous and store-free, or the transaction
 * would commit out from under it.
 *
 * @throws {Error} if no record with `id` exists.
 * @throws {ZodError} if the stored record or sibling entry is invalid.
 */
export async function readRecordAndMarkBackedUp(
  id: string,
  backedUpAt: string,
  composeExport: (
    record: ManagedExchangeRecord,
    accounting: unknown,
  ) => ManagedBackupFile,
): Promise<ManagedExchangeRecord> {
  return runTransaction(
    [
      MANAGED_EXCHANGE_STORE_NAME,
      MANAGED_EXCHANGE_LOCAL_STORE_NAME,
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
    ],
    "readwrite",
    ({ store, readEach }) => {
      const local = store(MANAGED_EXCHANGE_LOCAL_STORE_NAME);
      let record: ManagedExchangeRecord;
      readEach(
        [
          store(MANAGED_EXCHANGE_STORE_NAME).get(id),
          local.get(id),
          store(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME).get(id),
        ],
        ([stored, sibling, accounting]) => {
          if (stored === undefined)
            throw new Error(`no managed exchange with id ${id}`);
          record = parseManagedExchangeRecord(stored);
          const file = composeExport(record, accounting);
          markBackupOnLocalStore(local, id, sibling, { backedUpAt, ...file });
        },
      );
      return () => record;
    },
  );
}

/**
 * Read the record and the sibling local-state entry stored under `id` in one
 * strict-durability readwrite transaction spanning both stores, and hand both
 * raw values, with the local-state store, to `decide`, resolving with what it
 * returns once the transaction completes. `decide` runs synchronously while
 * the transaction is active, so a write it issues joins it; a throw aborts it.
 */
function withRecordAndSibling<T>(
  id: string,
  decide: (
    stored: unknown,
    sibling: unknown,
    local: IDBObjectStore,
    records: IDBObjectStore,
  ) => T,
): Promise<T> {
  return runTransaction(
    [MANAGED_EXCHANGE_STORE_NAME, MANAGED_EXCHANGE_LOCAL_STORE_NAME],
    "readwrite",
    ({ store, readEach }) => {
      const records = store(MANAGED_EXCHANGE_STORE_NAME);
      const local = store(MANAGED_EXCHANGE_LOCAL_STORE_NAME);
      let outcome: T;
      readEach([records.get(id), local.get(id)], ([stored, sibling]) => {
        outcome = decide(stored, sibling, local, records);
      });
      return () => outcome;
    },
  );
}

/** How a checked backup mark turned out: `"marked"` where the stored secret was
 * the one the written backup holds and the marker was stamped, `"superseded"`
 * where the secret had moved on, and `"gone"` where no record is stored under
 * the id. The two refusals write nothing. */
export type ManagedBackupMarkOutcome = "marked" | "superseded" | "gone";

/**
 * Stamp the backup marker as of `backedUpAt`, but ONLY while the stored record
 * still holds `expectedSharedSecret`, the secret a backup already written
 * elsewhere holds. For a backup whose landing is known only after it is
 * written, so the mark cannot be issued in the step that composed it: the read,
 * the comparison, and the mark are one transaction spanning the record and
 * sibling stores, so a rotation landing after the write is seen and the marker
 * is not stamped over a secret the file does not hold. The marker only advances
 * forward, as in {@link readRecordAndMarkBackedUp}, and the other markers are kept.
 *
 * @throws {ZodError} if the stored record or sibling entry is invalid; the
 *   transaction aborts and nothing is written.
 */
export async function markManagedBackupIfCurrent(
  id: string,
  expectedSharedSecret: string,
  backedUpAt: string,
  file?: ManagedBackupFile,
): Promise<ManagedBackupMarkOutcome> {
  return withRecordAndSibling<ManagedBackupMarkOutcome>(
    id,
    (raw, sibling, local) => {
      if (raw === undefined) return "gone";
      const stored = parseManagedExchangeRecord(raw);
      if (stored.sharedSecret !== expectedSharedSecret) return "superseded";
      markBackupOnLocalStore(local, id, sibling, { backedUpAt, ...file });
      return "marked";
    },
  );
}

/**
 * Advance the backup marker on a record's sibling entry to `marker`, on an
 * already-open local-state object store inside a live transaction, preserving the
 * other markers. The marker only moves forward: a stamp older than the stored marker
 * is a no-op, so a slow export's late mark cannot revert a newer one. Compared as
 * parsed instants, since the schema admits ISO stamps of differing precision.
 * The merged entry is validated before it is written, so a marker the reader
 * would reject throws here and leaves the stored entry as it was.
 */
function markBackupOnLocalStore(
  store: IDBObjectStore,
  id: string,
  raw: unknown,
  marker: ManagedBackupMarker,
): void {
  const current = parseManagedLocalStateOfKey(raw, id);
  if (
    current?.backup !== undefined &&
    Date.parse(current.backup.backedUpAt) > Date.parse(marker.backedUpAt)
  )
    return;
  store.put(storableManagedLocalState({ ...current, backup: marker }), id);
}

/**
 * Apply local edits (the label, schedule, max-token-age policy, and the
 * document's own-columns choice, delimiter, and retention note -- the only
 * fields that update in place without a re-invite) to the stored record and
 * persist the result. The read, the edit application through
 * {@link applyManagedExchangeLocalEdits} (which re-validates), and the write-back
 * run inside one readwrite transaction ({@link modifyStoredRecord}), so the
 * edit applies to the freshest stored record and cannot reintroduce a stale
 * secret over a concurrent rotation write. A change to the agreed terms is a new
 * exchange, not an edit here: the terms, the connection, and the secret are not
 * editable through this path.
 *
 * `edits` given as a function reads the record inside the transaction, so it
 * runs over what another window has just saved.
 *
 * An edit to the max-token-age policy re-derives `expires` conservatively -- never
 * extending the stored credential's life without a rotation (see
 * {@link applyManagedExchangeLocalEdits}). The clock is captured once before the
 * transaction opens, since the field-scoped transform must be synchronous.
 *
 * The same transaction keeps the API token of the relay provider's TURN key
 * beside the record ({@link keepTurnProviderTokenBeside}): `turnProviderToken`
 * is stored where the edited record's own relay names a provider, and the
 * stored one is deleted where it names none or names another key. It also
 * deletes the exchange's saved SFTP sign-in where the edit changes the user
 * name, and keeps it over any other change to the SFTP settings, unlike an
 * import ({@link replaceManagedExchangeFromImport}): there the settings can
 * come from someone else.
 *
 * @throws {Error} if no record with `id` exists.
 * @throws {ZodError} if the stored value is not a valid v4 record or the edit
 *   produces an invalid one; the transaction aborts and nothing is written.
 */
export async function updateManagedExchangeLocalFields(
  id: string,
  edits: ManagedExchangeLocalEditsSource,
  turnProviderToken?: string,
): Promise<ManagedExchangeRecord> {
  const now = Date.now();
  return modifyStoredRecord(
    id,
    (existing) =>
      applyManagedExchangeLocalEdits(
        existing,
        localEditsFor(edits, existing),
        now,
      ),
    {
      turnProviderToken:
        turnProviderToken !== undefined ? { token: turnProviderToken } : {},
      sftpSignIn: true,
    },
  );
}

/**
 * Persist a rotation to the stored record: advance the rotated secret and the
 * `expires` bound, put the retired secret's verifier at the head of the
 * rotation history, set the previous secret the rotation states, remove the
 * rotation-in-flight marker, and set the pending relay key registration, and
 * nothing else, AND clear the record's backup
 * marker -- both in one strict-durability transaction spanning the record and
 * sibling stores ({@link modifyStoredRecord}). The record write is
 * field-scoped through {@link applyManagedExchangeRotation} (which
 * re-validates), so it cannot include a stale secret or document. This is the
 * durable write the persist-before-success ordering awaits before the data
 * exchange begins (see docs/spec/MANAGED_EXCHANGE_CUSTODY.md).
 *
 * The verifier is derived from `expectedSharedSecret` before the transaction
 * opens, since an IndexedDB transaction commits once its callbacks await
 * anything else; the secret check below makes it the stored secret's.
 *
 * The write replaces `expectedSharedSecret`, the secret the run read when it
 * took the lock, and refuses where the record read inside the transaction holds
 * another. A safety check: the re-invite and the import replace take the same
 * lock, so neither lands while the run holds it.
 *
 * `rotation` given as a function reads the record inside the transaction,
 * after that check, so the `expires` it works out follows the age limit an
 * edit has just saved. The record returned is the one written.
 *
 * @throws what `rotation` given as a function throws; the transaction aborts
 *   and nothing is written.
 * @throws {Error} if no record with `id` exists, or if the stored record holds a
 *   configuration only ({@link runnableManagedExchangeOrRefuse}): the `id` carries
 *   no shape, so the record read inside the transaction is what the rotation is
 *   narrowed on, and the transaction aborts with the record still keyless.
 * @throws {ManagedExchangeSecretChangedError} if the stored secret is not
 *   `expectedSharedSecret`; the transaction aborts and nothing is written.
 * @throws {ZodError} if the stored value is not a valid v4 record or the rotation
 *   produces an invalid one; the transaction aborts and nothing is written.
 */
export async function persistManagedExchangeRotation(
  id: string,
  expectedSharedSecret: string,
  rotation: ManagedExchangeRunRotationSource,
): Promise<RunnableManagedExchangeRecord> {
  const retired = await retiredSecret(expectedSharedSecret);
  return modifyStoredRecord(
    id,
    (existing) => {
      refuseChangedSecret(existing, expectedSharedSecret);
      return applyManagedExchangeRotation(
        existing,
        typeof rotation === "function" ? rotation(existing) : rotation,
        retired,
      );
    },
    { runnable: true, rotation: true },
  );
}

/**
 * Remove the stored record's previous secret once the partner's first frame
 * after the terms exchange shows it saved the next secret, in a
 * strict-durability transaction awaited to `complete`, made by the run inside
 * its run+rotate lock. Writes nothing where the stored secret is not
 * `sharedSecret`, the one the run's rotation stored, or no previous secret is
 * held.
 *
 * @throws {Error} if no record with `id` exists, or it holds a configuration
 *   only.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function dropManagedExchangePreviousSecret(
  id: string,
  sharedSecret: string,
): Promise<void> {
  await modifyStoredRecord(
    id,
    (existing) =>
      existing.sharedSecret !== sharedSecret ||
      existing.previousSharedSecret === undefined
        ? { unwritten: existing }
        : applyManagedExchangePreviousSecretDropped(existing),
    { runnable: true },
  );
}

/** The {@link RetiredSecret} a write replacing `sharedSecret` records, as of
 * now. */
async function retiredSecret(sharedSecret: string): Promise<RetiredSecret> {
  return {
    verifier: await deriveHistoryVerifier(sharedSecret),
    at: Date.now(),
  };
}

/**
 * Raised when a write finds the stored record holding a secret other than the
 * one its operation began from or was made under: a run's rotation, a
 * re-invite, or an import replace landed in between. The write aborts and
 * nothing is stored.
 */
export class ManagedExchangeSecretChangedError extends Error {
  constructor(id: string) {
    super(
      `the shared secret of managed exchange ${id} changed since this write began, so nothing was written`,
    );
    this.name = "ManagedExchangeSecretChangedError";
  }
}

/**
 * Raised when a terms change would store something other than what the
 * operator reviewed: the stored exchange changed in between. The write aborts
 * and nothing is stored.
 */
export class ManagedExchangeTermsNotShownError extends Error {
  constructor(id: string) {
    super(
      `managed exchange ${id} changed since this terms change was shown, so nothing was written`,
    );
    this.name = "ManagedExchangeTermsNotShownError";
  }
}

/** Refuse a secret-replacing write over a record whose secret is not the one
 * the operation began from. */
function refuseChangedSecret(
  stored: ManagedExchangeRecord,
  expectedSharedSecret: string | undefined,
): void {
  if (stored.sharedSecret !== expectedSharedSecret)
    throw new ManagedExchangeSecretChangedError(stored.id);
}

/**
 * Mark the stored record's rotation as in flight at `since`, before the key
 * exchange that may rotate its secret, in a strict-durability transaction
 * awaited to `complete` -- the marker must be on disk before the terms exchange
 * can rotate anything, or a crash between this side sending its value and its
 * rotation write would leave no trace. Field-scoped through
 * {@link applyManagedExchangeRotationInFlight}, which keeps a marker already
 * present; the rotation write ({@link persistManagedExchangeRotation}) removes
 * it (docs/spec/MANAGED_EXCHANGE_CUSTODY.md, "Persist-before-success ordering").
 *
 * @throws {Error} if no record with `id` exists, or it holds a configuration
 *   only.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function markManagedExchangeRotationInFlight(
  id: string,
  since: string,
): Promise<void> {
  await modifyStoredRecord(
    id,
    (existing) => applyManagedExchangeRotationInFlight(existing, since),
    { runnable: true },
  );
}

/**
 * Remove the stored record's rotation-in-flight marker after a responder run
 * that completed its key exchange and ended at the terms exchange with neither
 * side able to have stored the next secret
 * ({@link applyManagedExchangeRotationInFlightCleared}). Writes nothing where
 * the stored secret is not `sharedSecret`, the one the run authenticated with.
 *
 * @throws {Error} if no record with `id` exists, or it holds a configuration
 *   only.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function clearManagedExchangeRotationInFlight(
  id: string,
  sharedSecret: string,
): Promise<void> {
  await modifyStoredRecord(
    id,
    (existing) =>
      existing.sharedSecret !== sharedSecret ||
      existing.rotationInFlightSince === undefined
        ? { unwritten: existing }
        : applyManagedExchangeRotationInFlightCleared(existing),
    { runnable: true },
  );
}

/**
 * Raised when the stored record is not the one a re-invite was composed over:
 * an edit, which takes no lock, landed between the read and the write, so
 * nothing is written and the invitation must not be handed over.
 */
export class ManagedReinviteSourceChangedError extends Error {
  constructor(id: string) {
    super(
      `managed exchange ${id} was edited while its re-invite was being made, so nothing was written`,
    );
    this.name = "ManagedReinviteSourceChangedError";
  }
}

/** Whether `stored` holds everything a re-invite takes from the record it was
 * composed over: the document with its connection and terms, the relays, the
 * registrar, the signing identity, and the max-age policy its `expires` is
 * stamped by. */
function holdsReinviteSource(
  stored: ManagedExchangeRecord,
  composedOver: ManagedExchangeRecord,
): boolean {
  const source = (record: ManagedExchangeRecord): string =>
    JSON.stringify([
      record.exchangeFile,
      record.ownRelay,
      record.defaultRelayOn,
      record.sftpRelayUrl,
      record.relayRegistrar,
      record.signingIdentity,
      record.tokenMaxAgeDays,
    ]);
  return source(stored) === source(composedOver);
}

/**
 * Persist a re-invite's rotation to the stored record: advance the fresh setup
 * secret, re-derive the `expires` bound, and record the retired secret in the
 * rotation history exactly as
 * {@link persistManagedExchangeRotation}, AND drop any `lastRun` bookkeeping -- all
 * in the one cross-store transaction that also clears the backup and import markers
 * ({@link modifyStoredRecord}). Distinct from the run's rotation write because a
 * re-invite consumes the failure `lastRun` recorded: leaving it in place, with the
 * import marker now cleared, would re-derive a stale `auth` failure as the attack
 * tier, resurrecting a framing the operator already recovered from (see
 * {@link ./managedFailureTiers.ts}). On a webrtc exchange the same write stores
 * the coordination server the re-invite named as the document's `server`, where
 * the inviter's later runs register. The record write is field-scoped through
 * {@link applyManagedExchangeReinviteRotation} (which re-validates), so it cannot
 * include a stale secret or document.
 *
 * On a record whose relay registrar holds the key of the secret this replaces
 * ({@link reinviteLosesRegistrarKey}), the write stores the registration as
 * pending for the reason `"reinvite"`, and `registerReinvitedKey` is handed the
 * record as read and as written: the replaced secret is held by that call
 * alone, to sign the registration of the fresh one. What it returns is what
 * this returns.
 *
 * The caller holds the record's run+rotate lock ({@link ./managedExchangeLock.ts})
 * across the read the re-invite is composed over and this write, so no run's
 * rotation lands between them. The write replaces the secret of `composedOver`,
 * the record the re-invite was composed over, and refuses where the record read
 * inside the transaction holds another: a safety check, since the lock already
 * excludes every other secret write. An edit takes no lock, so the write also
 * refuses where the stored record no longer holds what the invitation states of
 * `composedOver` ({@link holdsReinviteSource}): the invitation handed to the
 * partner and the record name one connection.
 *
 * @throws {Error} if no record with `id` exists, or if the stored record holds a
 *   configuration only, narrowed inside the transaction exactly as
 *   {@link persistManagedExchangeRotation} narrows it.
 * @throws {ManagedExchangeSecretChangedError} if the stored secret is not that
 *   of `composedOver`; the transaction aborts and nothing is written.
 * @throws {ManagedReinviteSourceChangedError} if the stored record was edited
 *   since `composedOver` was read; the transaction aborts and nothing is
 *   written.
 * @throws {ZodError} if the stored value is not a valid v4 record or the rotation
 *   produces an invalid one; the transaction aborts and nothing is written.
 */
export async function persistManagedExchangeReinvite(
  composedOver: RunnableManagedExchangeRecord,
  rotation: ManagedExchangeReinviteRotation,
  registerReinvitedKey?: (
    replaced: RunnableManagedExchangeRecord,
    written: RunnableManagedExchangeRecord,
  ) => Promise<RunnableManagedExchangeRecord>,
): Promise<RunnableManagedExchangeRecord> {
  const { id, sharedSecret } = composedOver;
  const read: { replaced?: RunnableManagedExchangeRecord } = {};
  const retired = await retiredSecret(sharedSecret);
  const written = await modifyStoredRecord(
    id,
    (existing) => {
      refuseChangedSecret(existing, sharedSecret);
      if (!holdsReinviteSource(existing, composedOver))
        throw new ManagedReinviteSourceChangedError(id);
      read.replaced = existing;
      return applyManagedExchangeReinviteRotation(
        existing,
        reinviteLosesRegistrarKey(existing)
          ? {
              ...rotation,
              relayRegistrationPendingSince: new Date().toISOString(),
              relayRegistrationPendingReason: "reinvite",
            }
          : rotation,
        retired,
      );
    },
    { runnable: true, rotation: true },
  );
  const { replaced } = read;
  return replaced !== undefined &&
    registerReinvitedKey !== undefined &&
    reinviteLosesRegistrarKey(replaced)
    ? registerReinvitedKey(replaced, written)
    : written;
}

/** The parts of a record's document a partner's invitation is checked
 * against before it is taken: the record's linkage terms, the metadata its
 * runs state the sent columns from, and the partner deduplicate setting it
 * expects. */
export type ManagedReinviteCheckedTerms = Pick<
  ExchangeSpec,
  "linkageTerms" | "metadata" | "expectedPartnerDeduplicate"
>;

/**
 * Raised when the stored record's terms are not the ones a partner's
 * invitation was checked against: a terms write, which takes no lock, landed
 * between the read and the take, so nothing is written.
 */
export class ManagedReinviteTermsChangedError extends Error {
  constructor(id: string) {
    super(
      `the terms of managed exchange ${id} changed while the invitation was being taken, so nothing was written`,
    );
    this.name = "ManagedReinviteTermsChangedError";
  }
}

/** Whether `stored`'s document holds the terms `checked` names. */
function holdsCheckedTerms(
  stored: ExchangeSpec,
  checked: ManagedReinviteCheckedTerms,
): boolean {
  return (
    JSON.stringify(stored.linkageTerms) ===
      JSON.stringify(checked.linkageTerms) &&
    JSON.stringify(stored.metadata) === JSON.stringify(checked.metadata) &&
    stored.expectedPartnerDeduplicate === checked.expectedPartnerDeduplicate
  );
}

/**
 * Persist the setup secret of a fresh invitation the partner sent, taken into
 * the acceptor-side record it was checked against, through
 * {@link applyManagedExchangeAcceptedReinvite} in the cross-store transaction
 * that also clears the backup and import markers, as
 * {@link persistManagedExchangeReinvite} persists a re-invite. The same
 * refusal holds, decided on the record read inside the transaction: a secret
 * other than `expectedSharedSecret`, the one the caller checked the invitation
 * against under the record's run+rotate lock. Then terms other than `checkedTerms`,
 * the ones the invitation was checked against, are refused, since a terms
 * write takes no lock. On a record whose relay registrar holds the key of the
 * secret this replaces, the write stores the registration as pending for the
 * reason `"reinvite"`, as a re-invite's write does; the caller registers the
 * fresh secret's key.
 *
 * @throws {Error} if no record with `id` exists, it holds a configuration
 *   only, it does not take a partner's re-invite, or it holds a partner
 *   signing fingerprint other than the one the rotation replaces or keeps;
 *   nothing is written.
 * @throws {ManagedExchangeSecretChangedError} if the stored secret is not
 *   `expectedSharedSecret`; nothing is written.
 * @throws {ManagedReinviteTermsChangedError} if the stored terms are not
 *   `checkedTerms`; nothing is written.
 * @throws {ZodError} if the result is invalid; nothing is written.
 */
export async function persistManagedExchangeAcceptedReinvite(
  id: string,
  expectedSharedSecret: string,
  checkedTerms: ManagedReinviteCheckedTerms,
  rotation: ManagedExchangeAcceptedReinviteRotation,
): Promise<RunnableManagedExchangeRecord> {
  const retired = await retiredSecret(expectedSharedSecret);
  return modifyStoredRecord(
    id,
    (existing) => {
      refuseChangedSecret(existing, expectedSharedSecret);
      if (!holdsCheckedTerms(existing.exchangeFile, checkedTerms))
        throw new ManagedReinviteTermsChangedError(id);
      return applyManagedExchangeAcceptedReinvite(
        existing,
        reinviteLosesRegistrarKey(existing)
          ? {
              ...rotation,
              relayRegistrationPendingSince: new Date().toISOString(),
              relayRegistrationPendingReason: "reinvite",
            }
          : rotation,
        retired,
      );
    },
    { runnable: true, rotation: true },
  );
}

/**
 * Whether a re-invite of `record` replaces the secret whose relay key its
 * registrar holds: the record names a registrar.
 */
function reinviteLosesRegistrarKey(
  record: RunnableManagedExchangeRecord,
): boolean {
  return record.relayRegistrar !== undefined;
}

/**
 * Set or remove the relay registrar the stored record registers at
 * ({@link applyManagedExchangeRelayRegistrar}), in one strict-durability
 * transaction. Setting one is refused unless the record still holds
 * `confirmedSecret`, the secret whose relay key the registrar confirmed.
 *
 * @throws {Error} if no record with `id` exists, or it holds a configuration
 *   only.
 * @throws {ManagedRelayRegistrarStaleError} if the record's secret is not
 *   `confirmedSecret`; nothing is written.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function persistManagedExchangeRelayRegistrar(
  id: string,
  registrar: RelayRegistrar | undefined,
  confirmedSecret?: string,
): Promise<RunnableManagedExchangeRecord> {
  return modifyStoredRecord(
    id,
    (existing) =>
      applyManagedExchangeRelayRegistrar(existing, registrar, confirmedSecret),
    { runnable: true },
  );
}

/**
 * Drop the stored record's pending relay key registration once the registrar
 * confirmed the key derived from `confirmedSecret`
 * ({@link applyManagedExchangeRelayRegistrationConfirmed}); a record that has
 * rotated past that secret since keeps its marker. Returns the stored record.
 *
 * @throws {Error} if no record with `id` exists, or it holds a configuration
 *   only.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function clearManagedExchangeRelayRegistrationPending(
  id: string,
  confirmedSecret: string,
): Promise<RunnableManagedExchangeRecord> {
  return modifyStoredRecord(
    id,
    (existing) =>
      applyManagedExchangeRelayRegistrationConfirmed(existing, confirmedSecret),
    { runnable: true },
  );
}

/**
 * Record changed linkage terms into the stored record's exchange file
 * ({@link applyManagedExchangeTermsChange}), inside one strict-durability
 * readwrite transaction, so the write lands on the freshest stored record and
 * cannot carry a stale secret back over a rotation. Takes no lock: a run in
 * flight runs the terms it read when it took the lock, whatever this writes,
 * and its own terms writes leave this one stored
 * ({@link persistManagedRunTermsChange}).
 *
 * With `expectedSharedSecret`, the secret the change was checked under, the
 * write refuses where the record read inside the transaction holds another: a
 * run's rotation or a re-invite landed since the change was read. With
 * `shown`, the document the operator reviewed the change as, it refuses where
 * the change to the record read there makes another one
 * ({@link sameManagedTermsDocument}). With `answeredProposal`, the `proposedAt`
 * of the kept terms proposal the change was reviewed from, it drops that
 * proposal with the write, and refuses where it is not the one stored. An `own`
 * write also refuses where the stored document is not the one it was made to:
 * its result can be the one shown though a partner's change came in between,
 * which it would undo unseen.
 *
 * @throws {Error} if no record with `id` exists.
 * @throws {ManagedExchangeSecretChangedError} if the stored secret is not
 *   `expectedSharedSecret`; nothing is written.
 * @throws {ManagedExchangeTermsNotShownError} if the result is not `shown`, or
 *   an `own` write was made to another document; nothing is written.
 * @throws {ManagedTermsProposalNotStoredError} if the proposal stored is not
 *   the one of `answeredProposal`; nothing is written.
 * @throws {UsageError} for an `apply` or `update` the record's own identity
 *   cannot take.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function persistManagedExchangeTermsChange(
  id: string,
  write: ManagedTermsChangeWrite,
  expectedSharedSecret?: string,
  shown?: ExchangeSpec,
  answeredProposal?: string,
): Promise<ManagedExchangeRecord> {
  const change = (existing: ManagedExchangeRecord) => {
    if (expectedSharedSecret !== undefined)
      refuseChangedSecret(existing, expectedSharedSecret);
    if (
      write.scope === "own" &&
      !sameManagedTermsDocument(existing.exchangeFile, write.before)
    )
      throw new ManagedExchangeTermsNotShownError(id);
    const changed = applyManagedExchangeTermsChange(existing, write);
    if (
      shown !== undefined &&
      !sameManagedTermsDocument(changed.exchangeFile, shown)
    )
      throw new ManagedExchangeTermsNotShownError(id);
    return changed;
  };
  return modifyStoredRecord(id, change, { answeredProposal });
}

/**
 * A run's own terms write, the partner's changed terms an attended run took on:
 * {@link persistManagedExchangeTermsChange}, made only while the stored record
 * holds the terms `expected` names and, with `shown`, while the result is that
 * document ({@link sameManagedTermsDocument}). Where an operator's write moved
 * it past either, nothing is written and the operator's write is kept.
 *
 * @returns the record written, or `undefined` where nothing was.
 * @throws {Error} if no record with the id exists.
 * @throws {UsageError} for an `apply` the record's own identity cannot take.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function persistManagedRunTermsChange(
  expected: ManagedRunRecordExpectation,
  write: ManagedTermsChangeWrite,
  shown?: ExchangeSpec,
): Promise<ManagedExchangeRecord | undefined> {
  return modifyRunRecordIfCurrent(expected, (existing) => {
    const changed = applyManagedExchangeTermsChange(existing, write);
    return shown === undefined ||
      sameManagedTermsDocument(changed.exchangeFile, shown)
      ? changed
      : undefined;
  });
}

/**
 * Record the columns whose sending the operator changed
 * ({@link applyManagedExchangeSentColumns}), inside one strict-durability
 * readwrite transaction, as {@link persistManagedExchangeTermsChange} does.
 * Takes no lock, as that write does not. Empty `changes` write nothing.
 *
 * @throws {Error} if no record with `id` exists.
 * @throws {UsageError} where the stored exchange does not offer one of them;
 *   nothing is written.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function persistManagedExchangeSentColumns(
  id: string,
  changes: ReadonlyMap<string, boolean>,
  newColumns: ReadonlyArray<string> = [],
): Promise<ManagedExchangeRecord> {
  return modifyStoredRecord(id, (existing) =>
    changes.size === 0
      ? { unwritten: existing }
      : applyManagedExchangeSentColumns(existing, changes, newColumns),
  );
}

/**
 * Pin a host key with the stored SFTP exchange
 * ({@link applyManagedExchangeHostKeyPin}) inside one strict-durability
 * readwrite transaction, so a first use's pin, or a rotated key staged beside
 * it, is what every later run checks the server against. `readFrom` is the
 * server the key was read from.
 *
 * @returns the record as stored, or `undefined`, with nothing written, where it
 *   names another server than `readFrom`.
 * @throws {Error} if no record with `id` exists.
 * @throws {UsageError} where the exchange is not SFTP or `fingerprint` is not
 *   a host-key fingerprint.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function persistManagedExchangeHostKeyPin(
  id: string,
  fingerprint: string,
  readFrom: BrowserHostKeyServer,
): Promise<ManagedExchangeRecord | undefined> {
  const outcome = { sameServer: false };
  const record = await modifyStoredRecord(id, (existing) => {
    const pinned = applyManagedExchangeHostKeyPin(
      existing,
      fingerprint,
      readFrom,
    );
    outcome.sameServer = pinned !== undefined;
    return pinned ?? { unwritten: existing };
  });
  return outcome.sameServer ? record : undefined;
}

/**
 * Replace the host keys pinned with the stored SFTP exchange by `fingerprint`
 * ({@link applyManagedExchangeReplacedHostKeyPin}) inside one
 * strict-durability readwrite transaction. `shown` is the record the person was
 * asked about. No run calls it.
 *
 * @returns the record as stored, or `undefined`, with nothing written, where
 *   its server, port, relay or pins are no longer those of `shown`.
 * @throws {Error} if no record with `id` exists.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function replaceManagedExchangeHostKeyPin(
  id: string,
  fingerprint: string,
  shown: Pick<ManagedExchangeRecord, "exchangeFile" | "sftpRelayUrl">,
): Promise<ManagedExchangeRecord | undefined> {
  const outcome = { asShown: false };
  const record = await modifyStoredRecord(id, (existing) => {
    const replaced = applyManagedExchangeReplacedHostKeyPin(
      existing,
      fingerprint,
      shown,
    );
    outcome.asShown = replaced !== undefined;
    return replaced === undefined || replaced === existing
      ? { unwritten: existing }
      : replaced;
  });
  return outcome.asShown ? record : undefined;
}

/**
 * Record a run's `lastRun` bookkeeping on the stored record, leaving the rotated
 * secret and the document untouched. The read, the field-scoped application
 * through {@link applyManagedExchangeLastRun}, and the write-back run inside one
 * strict-durability readwrite transaction, so recording an outcome cannot revert a
 * concurrent rotation write. Separate from {@link persistManagedExchangeRotation}
 * so the outcome (succeeded, or a `storage` failure when the rotation persist
 * itself failed) is recorded without re-touching the secret.
 *
 * The write rules are {@link applyManagedExchangeLastRun}'s, so this is the one
 * call every runner -- attended and scheduled -- records an outcome through:
 * a write staler than the stored entry is a no-op, and a failure outcome is a
 * no-op against a success stamped at or after `runStartedAtMs`, the instant the
 * run producing `lastRun` began.
 *
 * With `expectedSharedSecret`, the secret the run last stored or began from,
 * the write is also a no-op where the stored record holds another: a write
 * made after the run released its lock finds a re-invite or a later run
 * replaced it, so the record is theirs and this run's outcome is not stamped
 * on it.
 *
 * @throws {Error} if no record with `id` exists.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function recordManagedExchangeLastRun(
  id: string,
  lastRun: ManagedExchangeLastRun,
  runStartedAtMs: number,
  expectedSharedSecret?: string,
): Promise<ManagedExchangeRecord> {
  return modifyStoredRecord(id, (existing) =>
    expectedSharedSecret !== undefined &&
    existing.sharedSecret !== expectedSharedSecret
      ? { unwritten: existing }
      : applyManagedExchangeLastRun(existing, lastRun, runStartedAtMs),
  );
}

/**
 * Record the `payload.receive` a run filled from the partner's declared send
 * set into the stored record's terms ({@link applyManagedExchangePayloadReceiveFill}),
 * inside one strict-durability readwrite transaction, so the write lands on
 * the freshest stored record and cannot carry a stale secret back over a
 * rotation. Awaited at the terms exchange, before any key or payload moves: a
 * rejection stops the run.
 *
 * Made only while the stored record holds the terms `expected` names. Where an
 * operator's terms write moved it past them, nothing is written and nothing is
 * thrown: the operator's write is kept, and the run goes on under the terms it
 * agreed on with the partner.
 *
 * @returns the record written, or `undefined` where nothing was.
 * @throws {Error} if no record with the id exists, or its terms already
 *   state the list.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function persistManagedRunPayloadReceiveFill(
  expected: ManagedRunRecordExpectation,
  columns: ReadonlyArray<string>,
): Promise<ManagedExchangeRecord | undefined> {
  return modifyRunRecordIfCurrent(expected, (existing) =>
    applyManagedExchangePayloadReceiveFill(existing, columns),
  );
}

/**
 * Record the blocks `add` of the columns and cleaning a completed run used,
 * which `read`, the document it ran from, lacks
 * ({@link applyManagedExchangeColumnSettings}), inside one strict-durability
 * readwrite transaction. A change made to the stored exchange's linkage fields,
 * keys, columns or cleaning since that read is kept, and nothing is written.
 *
 * @returns the record written, or `undefined` where nothing was.
 * @throws {ManagedExchangeNotStoredError} if no record with `id` exists.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function persistManagedRunColumnSettings(
  id: string,
  read: ExchangeSpec,
  add: StatedColumnSettings,
): Promise<ManagedExchangeRecord | undefined> {
  const outcome = { wrote: false };
  const record = await modifyStoredRecord(id, (existing) => {
    const next = applyManagedExchangeColumnSettings(existing, read, add);
    outcome.wrote = next !== undefined;
    return next ?? { unwritten: existing };
  });
  return outcome.wrote ? record : undefined;
}

/**
 * Record the partner certificate fingerprint a run adopted at its first
 * authenticated contact as the stored exchange's partner pin
 * ({@link applyManagedExchangePartnerSigningPin}), inside one
 * strict-durability readwrite transaction, so every later run checks the
 * partner's certificate against it. Awaited at the terms exchange, before any
 * key or payload moves: a rejection stops the run, so a run never goes on
 * with a pin it did not keep.
 *
 * @throws {Error} if no record with `id` exists, it holds a configuration
 *   only, its document does not sign in certificate mode, or it already pins
 *   another fingerprint.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function persistManagedRunPartnerSigningPin(
  id: string,
  fingerprint: string,
): Promise<RunnableManagedExchangeRecord> {
  return modifyStoredRecord(
    id,
    (existing) => applyManagedExchangePartnerSigningPin(existing, fingerprint),
    { runnable: true },
  );
}

/**
 * The operator's trust of the certificate the stored exchange's last run
 * refused: its partner pin becomes the refusal's `presented`, read from the
 * record inside one strict-durability readwrite transaction, and only while
 * that stored refusal holds the two fingerprints of `shown`, the refusal the
 * operator was shown, and the record still pins its `pinned`
 * ({@link applyManagedExchangeTrustedPartnerCertificate}). No run calls it.
 *
 * @throws {ManagedPartnerCertificateRefusalChangedError} if the stored refusal
 *   differs from `shown`.
 * @throws {Error} if no record with `id` exists, it holds a configuration
 *   only, its last run stored no divergent partner certificate refusal, or
 *   its pin is no longer the refusal's `pinned`.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function trustManagedExchangePartnerCertificate(
  id: string,
  shown: DivergentPartnerCertificate,
): Promise<RunnableManagedExchangeRecord> {
  return modifyStoredRecord(
    id,
    (existing) =>
      applyManagedExchangeTrustedPartnerCertificate(existing, shown),
    { runnable: true },
  );
}

/**
 * Clear the stored record's standing condition raised at `since`, the one the
 * operator was shown -- their explicit clear-and-acknowledge -- advancing only
 * that field inside one strict-durability readwrite transaction, so the
 * acknowledgement cannot carry a stale secret or a stale document back over a
 * concurrent rotation write. Where the stored record holds no condition, or one
 * raised at another instant, nothing is written.
 *
 * This is the only clear that is not part of another write.
 *
 * @returns the record as stored, holding a condition only where it is another
 *   one.
 * @throws {Error} if no record with `id` exists.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function clearManagedExchangeStandingCondition(
  id: string,
  since: string,
): Promise<ManagedExchangeRecord> {
  return modifyStoredRecord(id, (existing) =>
    raisedStandingCondition(existing)?.since === since
      ? applyManagedExchangeStandingConditionCleared(existing)
      : { unwritten: existing },
  );
}

/**
 * Persist a scheduled window's bookkeeping to the stored record: `nextWindow`,
 * `consecutiveMisses`, and the window's `lastRun` advance in ONE strict-durability
 * readwrite transaction ({@link modifyStoredRecord}), leaving the rotated
 * secret and the document untouched. Atomicity matters: split across two writes, a
 * wake interrupted between them would leave a planned window moved past a count
 * that has not (or the reverse), and the next wake would recount or skip the
 * difference. Field-scoped through {@link applyManagedExchangeScheduleAdvance}
 * (which re-validates and conditions on the stored cadence, planned window, and
 * miss count), so it cannot reintroduce a stale secret over a concurrent rotation,
 * overwrite a schedule edited or cleared from another tab, or rewind one a newer
 * wake already advanced.
 *
 * @throws {Error} if no record with `id` exists.
 * @throws {ZodError} if the stored value or the resulting record is invalid.
 */
export async function persistManagedExchangeScheduleAdvance(
  id: string,
  advance: ManagedExchangeScheduleAdvance,
): Promise<ManagedExchangeRecord> {
  return modifyStoredRecord(id, (existing) =>
    applyManagedExchangeScheduleAdvance(existing, advance),
  );
}

/**
 * Persist a working-folder grant onto the stored record, or drop it with `null`,
 * advancing only `workingDirectoryHandle` and nothing else. The read, the
 * field-scoped application through {@link applyManagedExchangeWorkingDirectory}
 * (which re-validates), and the write-back run inside one strict-durability
 * readwrite transaction ({@link modifyStoredRecord}), so the grant the operator
 * just took cannot carry a stale secret or document back over a concurrent
 * rotation write. Used where the operator grants or re-points the folder a run
 * reads its input from and a scheduled run writes its results into.
 *
 * @throws {Error} if no record with `id` exists.
 * @throws {ZodError} if the stored value is not a valid v4 record or the result is
 *   invalid; the transaction aborts and nothing is written.
 */
export async function persistManagedExchangeWorkingDirectory(
  id: string,
  handle: FileSystemDirectoryHandle | null,
): Promise<ManagedExchangeRecord> {
  return modifyStoredRecord(id, (existing) =>
    applyManagedExchangeWorkingDirectory(existing, handle),
  );
}

/**
 * How {@link reconcileManagedBackupImport} reconciled an artifact against the
 * records in the store. Nothing is written by any of them:
 *
 * - `"held"` -- a stored record holds the artifact's secret already: it is the
 *   same exchange. The caller refuses the import, naming that record's
 *   `label`, and whether its sibling entry does not parse
 *   (`stateUnreadable`), which keeps its page from loading.
 * - `"live-copy"` -- no stored record holds the artifact's secret, and one or
 *   more have its agreed terms and side not yet acknowledged
 *   ({@link findRecordsByTermsAndSide}), listed in `copies`. The caller names
 *   them all and imports only on the operator's word: one copy back as `into`
 *   to replace it, or every `id` in `besideIds` to install beside them.
 * - `"replace"` -- the record `into` names still matches the question
 *   ({@link chosenStoredCopy}), so the caller replaces it
 *   ({@link replaceManagedExchangeFromImport}), over what it held at this read.
 * - `"chosen-copy-changed"` -- the record `into` names is gone or no longer
 *   matches the question.
 * - `"no-match"` -- nothing above applies, so the caller installs a fresh record.
 */
export type ManagedBackupReconcileOutcome =
  | { kind: "held"; label: string; stateUnreadable?: true }
  | { kind: "live-copy"; copies: ReadonlyArray<ManagedStoredCopy> }
  | ({ kind: "replace" } & ManagedReplaceTarget)
  | { kind: "chosen-copy-changed" }
  | { kind: "no-match" };

/** What a backup import asks of the reconciliation beyond the artifact itself:
 * the operator's answer to a `"live-copy"` outcome. */
export interface ManagedBackupImportOptions {
  /** The stored record the operator chose to replace with the backup. */
  into?: ManagedChosenCopy;
  /** The stored records the operator confirmed installing beside, which the
   * terms-and-side rule then passes over. */
  besideIds?: ReadonlyArray<string>;
}

/**
 * Reconcile a reconstructed artifact against the store, in one transaction
 * reading every record and comparing each record's `sharedSecret` with
 * `reconstructed`'s in memory, so nothing secret-derived is ever persisted. A
 * stored record holding the same secret is the same exchange and refuses
 * (`"held"`): a second copy of one secret splits at the first rotation either
 * side makes. Otherwise the stored records with the artifact's agreed terms and
 * side, other than those in `besideIds`, are named together for the operator to
 * decide on ({@link findRecordsByTermsAndSide}): either secret may have rotated
 * past the other. An `into` answer is checked here ({@link chosenStoredCopy}),
 * and nothing is written: the replace is its own write.
 *
 * Each stored record is parsed on its own, and an entry this build cannot parse is
 * SKIPPED rather than failing the reconciliation: one invalid record must not block
 * an import for a different exchange, which is the way forward the read-failed
 * recovery surface offers. The invalid entry stays in the store, listed by that
 * surface's diagnostic read, until the operator discards it.
 */
export async function reconcileManagedBackupImport(
  reconstructed: ManagedExchangeRecord,
  options: ManagedBackupImportOptions = {},
): Promise<ManagedBackupReconcileOutcome> {
  const outcome = await reconcileImportedSecret(
    reconstructed,
    "",
    "backup",
    options,
  );
  if (outcome.kind === "completed" || outcome.kind === "stored-copy")
    throw new Error(
      `a backup reconciliation reported ${outcome.kind}, which only a command-line pair import reaches`,
    );
  return outcome;
}

/**
 * How {@link reconcileManagedCommandLinePair} reconciled an imported
 * command-line pair: `"held"` and `"no-match"` read as on the backup import,
 * and those only a pair reaches ({@link ManagedPairTarget}):
 *
 * - `"completed"` -- the configuration-only record the operator chose took
 *   the pair, holding the completed record.
 * - `"replace"`, `"stored-copy"`, and `"chosen-copy-changed"` -- as
 *   {@link ManagedPairTarget} states; nothing is written.
 */
export type ManagedPairReconcileOutcome =
  | Exclude<ManagedBackupReconcileOutcome, { kind: "live-copy" }>
  | { kind: "completed"; record: ManagedExchangeRecord }
  | { kind: "stored-copy"; copies: ReadonlyArray<ManagedStoredCopy> };

/**
 * Reconcile a record read from a command-line `alcove.yaml` and its
 * `.alcove.key` against the store, in the transaction the backup import's
 * {@link reconcileManagedBackupImport} uses. A stored record holding the same
 * `sharedSecret`, compared in memory, is the same exchange and refuses exactly
 * as it does there. Where none holds it, the records with its agreed terms and
 * side are looked for, and the pair lands in one only as `options.into` names
 * it ({@link decideCommandLinePairTarget}).
 *
 * A configuration-only record takes the pair's fields laid over it here, as
 * {@link applyManagedExchangeCommandLinePair} states, and is marked imported
 * as of `at`; no backup marker is stamped. A record that runs here is replaced
 * by the caller instead
 * (`"replace"`, {@link replaceManagedExchangeFromImport}), under its run lock,
 * which a configuration-only record needs no part of.
 *
 * @throws {ZodError} if the completed record is invalid; nothing is written.
 */
export async function reconcileManagedCommandLinePair(
  imported: RunnableManagedExchangeRecord,
  at: string,
  options: ManagedPairImportOptions = {},
): Promise<ManagedPairReconcileOutcome> {
  const outcome = await reconcileImportedSecret(
    imported,
    at,
    "command-line",
    {},
    options,
  );
  if (outcome.kind === "live-copy")
    throw new Error(
      `a command-line pair reconciliation reported ${outcome.kind}, which only a backup import asks for`,
    );
  return outcome;
}

/** The reconciliation both imports run, differing by `source` only where
 * {@link reconcileManagedCommandLinePair} states. A held record's sibling entry
 * is read only to report whether it parses. */
async function reconcileImportedSecret(
  reconstructed: ManagedExchangeRecord,
  at: string,
  source: ManagedImportSource,
  options: ManagedBackupImportOptions,
  pairOptions: ManagedPairImportOptions = {},
): Promise<ManagedBackupReconcileOutcome | ManagedPairReconcileOutcome> {
  return runTransaction(
    [MANAGED_EXCHANGE_STORE_NAME, MANAGED_EXCHANGE_LOCAL_STORE_NAME],
    "readwrite",
    ({ store, readEach }) => {
      const records = store(MANAGED_EXCHANGE_STORE_NAME);
      const local = store(MANAGED_EXCHANGE_LOCAL_STORE_NAME);
      let outcome: ManagedBackupReconcileOutcome | ManagedPairReconcileOutcome =
        { kind: "no-match" };
      readEach([records.getAll()], ([stored]) => {
        let held: ManagedExchangeRecord | undefined;
        const others: Array<ManagedExchangeRecord> = [];
        for (const raw of stored) {
          const parsed = safeParseManagedExchangeRecord(raw);
          if (!parsed.success) continue;
          if (parsed.data.sharedSecret === reconstructed.sharedSecret)
            held ??= parsed.data;
          else others.push(parsed.data);
        }
        if (held !== undefined) {
          const { id, label } = held;
          outcome = { kind: "held", label };
          readEach([local.get(id)], ([sibling]) => {
            if (siblingEntryUnreadable(sibling, id))
              outcome = { kind: "held", label, stateUnreadable: true };
          });
          return;
        }
        if (source === "backup") {
          outcome = decideBackupTarget(others, reconstructed, options);
          return;
        }
        const imported = runnableManagedExchangeOrRefuse(reconstructed);
        const target = decideCommandLinePairTarget(
          others,
          imported,
          pairOptions,
        );
        if (target.kind !== "complete") {
          if (target.kind !== "no-match") outcome = target;
          return;
        }
        const completed = applyManagedExchangeCommandLinePair(
          target.into,
          imported,
        );
        records.put(completed);
        local.put(
          storableManagedLocalState({ imported: { importedAt: at } }),
          target.into.id,
        );
        outcome = { kind: "completed", record: completed };
      });
      return () => outcome;
    },
  );
}

/** Where a backup lands once no stored record holds its secret: the record
 * `options.into` chose, provided the answer still holds, or else the question naming every such record not in
 * `options.besideIds`. */
function decideBackupTarget(
  records: ReadonlyArray<ManagedExchangeRecord>,
  imported: ManagedExchangeRecord,
  options: ManagedBackupImportOptions,
): ManagedBackupReconcileOutcome {
  if (options.into !== undefined) {
    const chosen = chosenStoredCopy(records, imported, options.into);
    return chosen === undefined
      ? { kind: "chosen-copy-changed" }
      : { kind: "replace", ...managedReplaceTarget(chosen, options.into) };
  }
  const liveCopies = findRecordsByTermsAndSide(
    records,
    imported,
    options.besideIds,
  );
  return liveCopies.length > 0
    ? { kind: "live-copy", copies: liveCopies.map(managedStoredCopy) }
    : { kind: "no-match" };
}

/** A stored sibling entry as parsed, or `undefined` where there is none, it is
 * discarded for its version, or it does not parse. */
function parsedSiblingEntry(
  raw: unknown,
  id: string,
): ManagedLocalState | undefined {
  try {
    return parseManagedLocalStateOfKey(raw, id);
  } catch {
    return undefined;
  }
}

/** Whether a stored sibling entry is one the schema rejects. An entry
 * discarded for its version is read as absent, not as unreadable. */
function siblingEntryUnreadable(raw: unknown, id: string): boolean {
  try {
    parseManagedLocalStateOfKey(raw, id);
    return false;
  } catch {
    return true;
  }
}

/**
 * How {@link replaceManagedExchangeFromImport} ended. `"replaced"` is the one
 * outcome that writes, holding the record that runs here from then on. The
 * refusals write nothing:
 *
 * - `"run-in-flight"` -- a run of the record holds its run+rotate lock, so a
 *   replace landing beside it would overwrite the secret it rotates.
 * - `"changed"` -- the record is gone, lacks the import's agreed terms
 *   and side, or holds another secret or SFTP account, relay or server key
 *   than the {@link ManagedReplaceTarget} names.
 * - `"sign-in-changed"` -- the replace would do to the sign-in saved for the
 *   record something else than the target says the import's question named, so
 *   the question is asked again.
 */
export type ManagedReplaceOutcome =
  | {
      kind: "replaced";
      record: RunnableManagedExchangeRecord;
      /** Set where the accounting stored here cannot be read, so the import's
       * was not merged into it and the stored one is as it was. */
      accountingNotMerged?: true;
    }
  | { kind: "run-in-flight" }
  | { kind: "changed" }
  | { kind: "sign-in-changed" };

/**
 * Replace the stored record of `target`, which the operator chose, with an imported
 * one ({@link applyManagedExchangeImportReplace}), keeping its `id`, so its
 * accounting of disclosures, any parked results, and any unfiled-run note --
 * all kept under that id -- stay with it. `accounting`, the one a backup holds,
 * is merged into the stored one in the same transaction
 * ({@link mergeIntoStoredDisclosureAccounting}), and a stored one this build
 * cannot read is left as it is rather than failing the replace.
 *
 * The sibling entry is written in the same transaction: the import marker as
 * of `at`, and from a backup the backup marker too, since the file just
 * imported is a backup of the secret it installs. A pending terms proposal is
 * kept; every other marker is dropped with the replaced secret, and an entry
 * this build cannot parse is dropped whole. What an SFTP exchange signs in with
 * is deleted in the same transaction, unless the imported record names the same
 * host, port, user name and relay ({@link sameSftpAccountAndRelay}). What the
 * replace does to it is worked out in that transaction and compared with what
 * the question said ({@link managedSignInChange}), so a sign-in saved or removed
 * since refuses the replace.
 *
 * The step takes the record's run+rotate lock ({@link ./managedExchangeLock.ts})
 * with `ifAvailable` before its transaction opens, as the re-invite does, so a
 * run holding it refuses the replace rather than having its secret replaced
 * mid-exchange. The read, the check that the record still has the import's
 * agreed terms and side, the check that it still holds the secret and the SFTP
 * account, relay and server keys of `target`, and both writes are one
 * transaction, so a re-invite, a run, or an edit of the server, which takes no
 * lock, landing between the reconciliation that chose it and this write refuses
 * the replace. An import holds no TURN token, so the stored one stays only
 * where the replaced record names the same provider key
 * ({@link keepTurnProviderTokenBeside}).
 *
 * @throws {Error} if `imported` holds no secret; nothing is written.
 * @throws {ZodError} if the stored record or the result is invalid; the
 *   transaction aborts and nothing is written.
 */
export async function replaceManagedExchangeFromImport(
  target: ManagedReplaceTarget,
  at: string,
  imported: ManagedExchangeRecord,
  source: ManagedImportSource,
  accounting?: StoredDisclosureAccounting,
): Promise<ManagedReplaceOutcome> {
  try {
    return await withManagedExchangeLock(
      target.id,
      () => replaceStoredCopy(target, at, imported, source, accounting),
      { ifAvailable: true },
    );
  } catch (error) {
    if (error instanceof ManagedExchangeLockUnavailableError)
      return { kind: "run-in-flight" };
    throw error;
  }
}

/** The replace itself, run under the record's run+rotate lock. */
async function replaceStoredCopy(
  target: ManagedReplaceTarget,
  at: string,
  imported: ManagedExchangeRecord,
  source: ManagedImportSource,
  accounting: StoredDisclosureAccounting | undefined,
): Promise<ManagedReplaceOutcome> {
  const { id, sharedSecret, sftpTarget } = target;
  const runnable = runnableManagedExchangeOrRefuse(imported);
  return runTransaction(
    [
      MANAGED_EXCHANGE_STORE_NAME,
      MANAGED_EXCHANGE_LOCAL_STORE_NAME,
      MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
      MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
      MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
    ],
    "readwrite",
    ({ store, readEach }) => {
      const records = store(MANAGED_EXCHANGE_STORE_NAME);
      const local = store(MANAGED_EXCHANGE_LOCAL_STORE_NAME);
      const disclosures = store(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME);
      let outcome: ManagedReplaceOutcome = { kind: "changed" };
      const signIns = store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME);
      const reads = [
        records.get(id),
        local.get(id),
        disclosures.get(id),
        signIns.get(id),
      ];
      readEach(reads, ([raw, sibling, storedAccounting, signIn]) => {
        if (raw === undefined) return;
        const stored = parseManagedExchangeRecord(raw);
        if (!sameAgreedTermsAndSide(stored, runnable)) return;
        if (stored.sharedSecret !== sharedSecret) return;
        if (
          !sameSftpAccountRelayAndPins(managedSftpRunTarget(stored), sftpTarget)
        )
          return;
        const replaced = withHeldWindowsPassed(
          stored,
          applyManagedExchangeImportReplace(stored, runnable, source),
        );
        if (
          !sameSignInChange(
            managedSignInChange(stored, runnable, signIn),
            target,
          )
        ) {
          outcome = { kind: "sign-in-changed" };
          return;
        }
        const termsProposal = parsedSiblingEntry(
          sibling,
          stored.id,
        )?.termsProposal;
        records.put(replaced);
        local.put(
          storableManagedLocalState({
            ...(termsProposal !== undefined ? { termsProposal } : {}),
            ...(source === "backup" ? { backup: { backedUpAt: at } } : {}),
            imported: { importedAt: at },
          }),
          id,
        );
        if (!sameSftpAccountAndRelay(stored, replaced)) signIns.delete(id);
        keepTurnProviderTokenBeside(
          store(MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME),
          id,
          stored,
          replaced,
          undefined,
        );
        const merged =
          accounting === undefined
            ? undefined
            : mergedAccounting(storedAccounting, accounting);
        if (merged?.kind === "merged") disclosures.put(merged.accounting, id);
        outcome = {
          kind: "replaced",
          record: replaced,
          ...(merged?.kind === "stored-unreadable"
            ? { accountingNotMerged: true }
            : {}),
        };
      });
      return () => outcome;
    },
  );
}

/** The stored accounting with the import's merged into it, or that the stored one
 * could not be read. */
function mergedAccounting(
  stored: unknown,
  imported: StoredDisclosureAccounting,
):
  | { kind: "merged"; accounting: StoredDisclosureAccounting }
  | { kind: "stored-unreadable" } {
  try {
    return {
      kind: "merged",
      accounting: mergeIntoStoredDisclosureAccounting(stored, imported),
    };
  } catch {
    return { kind: "stored-unreadable" };
  }
}

/** The five object stores holding entries kept beside an exchange's record,
 * each under the exchange's id, the note of its unfiled runs under
 * {@link unfiledDisclosureKey}. */
const SIBLING_STORES = [
  MANAGED_EXCHANGE_LOCAL_STORE_NAME,
  MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME,
  MANAGED_EXCHANGE_RESULTS_STORE_NAME,
  MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME,
  MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME,
];

/** The six object stores a delete, a clear or a prune spans. */
const EVERY_MANAGED_STORE = [MANAGED_EXCHANGE_STORE_NAME, ...SIBLING_STORES];

/**
 * Delete a managed exchange in one step, removing everything the browser holds
 * for it -- the record, the secret, the working-folder grant, the schedule, the run bookkeeping, the local sibling state (the backup
 * and import markers and any terms proposal), its accounting of disclosures and the note of any
 * run that could not be filed into it, the results a scheduled run parked
 * for the operator, what an SFTP exchange signs in with, AND the API token of its relay provider's TURN key -- so nothing is left behind. All of it is removed in one
 * transaction spanning the six stores, so a delete cannot leave a stranded
 * sibling entry. Idempotent: a delete of a missing id resolves without error.
 *
 * The accounting goes with the exchange: it is this exchange's own disclosure
 * history, and leaving it behind would strand cleartext partner and agreement
 * metadata under an id nothing surfaces. The unfiled-run note goes for the same
 * reason -- it retains a run's own record ({@link ../unfiledDisclosure.ts}) --
 * and its localStorage fallback flag goes with it. That flag sits in a separate
 * store, so it is dropped after the transaction completes rather than in it: a
 * delete that did not take leaves the flag standing. It is dropped here rather
 * than by a caller so no delete path can leave an id of an exchange this browser
 * no longer holds. An operator who must keep the accounting exports it before deleting;
 * the delete confirm says so. The parked results go with it for a stronger
 * reason: they are matched rows, and an id no surface offers would leave them at
 * rest with nothing to remove them but the retention.
 */
export async function deleteManagedExchange(id: string): Promise<void> {
  await runTransaction(EVERY_MANAGED_STORE, "readwrite", ({ store }) => {
    store(MANAGED_EXCHANGE_STORE_NAME).delete(id);
    store(MANAGED_EXCHANGE_LOCAL_STORE_NAME).delete(id);
    const disclosures = store(MANAGED_EXCHANGE_DISCLOSURE_STORE_NAME);
    disclosures.delete(id);
    disclosures.delete(unfiledDisclosureKey(id));
    store(MANAGED_EXCHANGE_RESULTS_STORE_NAME).delete(id);
    store(MANAGED_EXCHANGE_SFTP_KEY_STORE_NAME).delete(id);
    store(MANAGED_EXCHANGE_TURN_TOKEN_STORE_NAME).delete(id);
    return () => undefined;
  });
  await clearUnfiledExchangeFlag(id);
}

/**
 * Delete every managed exchange record, all local sibling state, every accounting
 * of disclosures with the unfiled-run notes beside them, every scheduled
 * run's parked results, every remembered SFTP sign-in, and every TURN token. Used to reset the store; all six stores are cleared in
 * one transaction, so no sibling entry outlives the records it belonged to. The
 * notes' localStorage fallback flags go too, on the same terms the single delete
 * clears one: after the transaction, so nothing is dropped for a clear that did
 * not take.
 */
export async function clearManagedExchanges(): Promise<void> {
  await runTransaction(EVERY_MANAGED_STORE, "readwrite", ({ store }) => {
    for (const name of EVERY_MANAGED_STORE) store(name).clear();
    return () => undefined;
  });
  await clearUnfiledExchangeFlags();
}

/**
 * Remove every entry kept for an exchange this browser no longer holds: one in
 * a sibling store under an id no record is stored under, the note of its
 * unfiled runs, and its localStorage fallback flag. A build that did not look
 * for the record before a run's write ({@link writeWhileStored}) could leave
 * them behind a removal.
 *
 * The records and the entries are read, and the entries deleted, in one
 * readwrite transaction over all six stores. An exchange and what is stored
 * with it are saved in one transaction too, and every later write beside it
 * looks for the record in its own, so none lands between the read and the
 * delete. The records' keys are read and no value is parsed: an exchange this
 * build cannot read keeps its entries. An entry under any other shape of key
 * is left, as is the signing-identity store, which belongs to no exchange.
 *
 * The flags are read before the transaction, so one raised for an exchange
 * saved after it is not among those compared, and dropped after it, so nothing
 * is dropped for a read that failed.
 *
 * @throws if the database does not open, or a read or the transaction fails;
 *   nothing is removed.
 */
export async function pruneRemovedExchangeEntries(): Promise<void> {
  const flagged = flaggedExchanges();
  const stored = await runTransaction(
    EVERY_MANAGED_STORE,
    "readwrite",
    ({ store, readEach }) => {
      const ids = new Set<IDBValidKey>();
      const siblings = SIBLING_STORES.map(store);
      readEach(
        [
          store(MANAGED_EXCHANGE_STORE_NAME).getAllKeys(),
          ...siblings.map((sibling) => sibling.getAllKeys()),
        ],
        ([records, ...entries]) => {
          for (const id of records) ids.add(id);
          siblings.forEach((sibling, at) => {
            for (const key of entries[at]) {
              const id =
                typeof key === "string"
                  ? key
                  : unfiledDisclosureKeyExchange(key);
              if (id !== undefined && !ids.has(id)) sibling.delete(key);
            }
          });
        },
      );
      return () => ids;
    },
  );
  for (const id of flagged)
    if (!stored.has(id)) await clearUnfiledExchangeFlag(id);
}

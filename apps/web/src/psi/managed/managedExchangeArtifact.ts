/**
 * The managed-exchange export/import artifact: the plaintext credential file that
 * is the durability backbone against silent browser-storage eviction and the
 * device-migration path (see docs/MANAGED_EXCHANGE.md, "Surviving storage
 * eviction", and docs/spec/MANAGED_EXCHANGE_CUSTODY.md, "Export artifact"). This
 * module is the pure, platform-free half: it encodes a stored
 * {@link ManagedExchangeRecord} to the artifact and parses an untrusted artifact
 * back to a runnable record, so the format and its trust boundary are unit-testable
 * without a database or a download.
 *
 * The artifact is the browser analog of handing over `alcove.yaml` plus
 * `.alcove.key` together, kept CLI-separable rather than becoming a third format:
 *
 * - `exchangeDocument` embeds the exchange-file document as a valid `alcove.yaml`,
 *   written by @alcove/exchange-file's `serializeExchangeDocument` -- the writer Alcove's own
 *   `saveConfig` uses, so the embedded half is the file the CLI would write;
 * - `key` is the `.alcove.key` pair -- `sharedSecret` and, when a bound is in
 *   force, `expires`, and any pending relay key registration -- so the secret
 *   half maps onto a valid key file;
 * - `local` holds the record fields the two CLI artifacts do not (`label`,
 *   `side`, `schedule`, `lastRun`, `standingCondition`, `tokenMaxAgeDays`, the
 *   relay registrar and the reason a pending registration has, the own
 *   relays and the use of this site's relay server, the SFTP relay, the
 *   fingerprint of the browser identity the exchange signs with, and a marker
 *   saying the source held a working folder), cleanly separable and
 *   ignorable by the CLI toolchain;
 * - `disclosureAccounting` is the exchange's accounting of disclosures as the
 *   browser stores it: its runs' exchange records, and never the verification
 *   keys, which only a parked results entry can hold.
 *
 * `recentRuns` is left out: it is the list of earlier outcomes this device's
 * page shows, and an imported record starts it again from the `lastRun` the
 * artifact holds.
 *
 * The working-folder handle is absent by design (a device- and profile-local
 * platform object with no file serialization), so the folder is granted again
 * after an import. What the artifact does hold is a marker saying the source
 * record had one, which is all an import needs to tell the operator to take the
 * grant again here. No secret-derived value and no
 * rotation epoch is written: the artifact snapshots the secret current at export
 * and holds no history (see the spec's "No anti-rollback").
 *
 * Import is a trust boundary: the artifact is untrusted structured input, so the
 * whole document is parsed through the shared sensitive-JSON chokepoint (bounded,
 * path-only errors) and then a strict reader-rejects-unknown schema, and the
 * reconstructed record is re-validated through {@link parseManagedExchangeRecord}
 * before it is a record. A malformed or tampered artifact is rejected by throwing;
 * a caller installs nothing on a rejection, so a bad import cannot corrupt the
 * store. The accounting alone is no ground for a rejection: one that does not
 * validate is left out of the import and reported
 * ({@link ImportedDisclosureAccounting}), so a damaged history cannot cost the
 * operator the exchange.
 */

import {
  RelayRegistrarSchema,
  tokenMaxAgeDaysSchema,
} from "@alcove/connection-settings/connection";
import {
  parseSensitiveJson,
  parseSensitiveYaml,
} from "@alcove/document-schema/sensitiveFile";
import { FINGERPRINT_REGEX } from "@alcove/signing/signing";
import { UsageError } from "@alcove/errors/errors";
import { keyFileFieldNameForDisplay } from "@alcove/session/keyFile";
import { migrateOnRead } from "@alcove/document-schema/formatMigration";
import { newerFormatMemberMessage } from "@alcove/document-schema/formatVersion";
import { parseStoredExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { serializeExchangeDocument } from "@alcove/exchange-file/exchangeDocument";

import { z } from "zod";

import { StoredOwnRelaySchema } from "../transport/ownRelaySetting";
import { parseImportedDisclosureAccounting } from "../disclosureAccounting";

import {
  MANAGED_EXCHANGE_ARTIFACT_VERSION,
  MANAGED_EXCHANGE_SIDES,
  keyPairFieldsSchema,
  lastRunSchema,
  parseManagedExchangeRecord,
  scheduleSchema,
  standingConditionSchema,
  withSessionDerivedSigningOff,
  withoutStoredHold,
} from "./managedExchangeRecord";
import {
  refuseDocumentNotHeld,
  refuseOwnRelayNotHeld,
  refuseProviderOptionsNotPlain,
} from "./managedCommandLineImport";
import { MAX_CONFIGURATION_IMPORT_BYTES } from "./managedCommandLineDocument";
import { buildManagedExchangeRecord } from "./managedRecordBuild";
import { raisedStandingCondition } from "./managedRecordLastRun";

import type {
  ManagedExchangeKeyPair,
  ManagedExchangeLastRun,
  ManagedExchangeRecord,
  ManagedExchangeSchedule,
  ManagedExchangeSide,
  ManagedRelayRegistrationPendingReason,
  ManagedStandingCondition,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { FormatMigrations } from "@alcove/document-schema/formatMigration";
import type { NewManagedExchange } from "./managedRecordBuild";
import type { OwnRelay } from "../transport/ownRelaySetting";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";
import type { StoredDisclosureAccounting } from "../disclosureAccounting";
import type { ZodType } from "zod";

/** The MIME type the artifact downloads as; it is a JSON document. */
export const MANAGED_EXCHANGE_ARTIFACT_MIME = "application/json";

/** Upper bound, in bytes, on an artifact file the web import path will read,
 * applied before {@link parseSensitiveJson}'s own bounded parse, and on one an
 * export writes with the accounting in it ({@link composeManagedBackup}). Sized
 * for the accounting: some thousands of runs. Everything else in the file is
 * held to {@link MAX_CONFIGURATION_IMPORT_BYTES}
 * ({@link refuseOversizedBesideAccounting}). */
export const MAX_ARTIFACT_IMPORT_BYTES = 20_000_000;

/** The record fields the artifact holds alongside the two CLI halves -- the
 * fields the CLI's config-plus-key pair does not have. Cleanly separable and
 * ignorable by the CLI toolchain. */
interface ManagedExchangeArtifactLocal {
  /** The operator's display label. */
  label: string;
  /** This party's side of the partnership, dispatching a re-run. */
  side: ManagedExchangeSide;
  /** The agreed run schedule, when saved as recurring. */
  schedule?: ManagedExchangeSchedule;
  /** The run bookkeeping retained from the imported record. */
  lastRun?: ManagedExchangeLastRun;
  /** The standing condition the source record held; omitted where none stood.
   * It travels because an export that dropped it would be another way to clear
   * a condition, and only the operator's acknowledgement, a re-invite, a
   * delete, and, for a partner-storage condition, a successful run may. */
  standingCondition?: ManagedStandingCondition;
  /** The max-token-age policy, when the operator opted in. */
  tokenMaxAgeDays?: number;
  /** The relay registrar the source record registered at. */
  relayRegistrar?: RelayRegistrar;
  /** Why no run can confirm the pending relay registration the key block
   * holds, where the source record held a reason beside it. */
  relayRegistrationPendingReason?: ManagedRelayRegistrationPendingReason;
  /** The exchange's own relays, where the source record held any. */
  ownRelay?: OwnRelay;
  /** Present where the source record used this site's relay server. */
  defaultRelayOn?: true;
  /** The SFTP relay the source record's runs dial, where it runs over SFTP;
   * held to the record's own rule when the record is rebuilt. */
  sftpRelayUrl?: string;
  /** The certificate fingerprint of the browser identity the source record
   * signs with, where it signs. The identity itself never travels: a restore
   * names it, so a browser not holding it says so before any run. */
  signingIdentity?: string;
  /** Read and never written: an artifact from a build that held a separate
   * input-file pointer sets it, and an import reads it as a held working folder,
   * since the folder is what the operator takes again here. */
  heldInputFile?: boolean;
  /** Whether the source record held a working-folder grant. Omitted rather than
   * written `false`, matching the artifact's other optional fields; the handle
   * itself cannot be written at all. */
  heldOutputFolder?: boolean;
}

/** A pointer to somewhere on this device that a record can hold and an artifact
 * cannot: the exchange's working folder, a File System Access handle taken by a
 * picker under an operator gesture and stored by structured clone, so a record
 * restored on another browser profile holds none until the operator takes it
 * again there. */
export type ManagedPlatformGrant = "working-folder";

/**
 * The export artifact: a version tag, the embedded `alcove.yaml` document as
 * text, the `.alcove.key` pair, and the separable local fields. Neither platform
 * handle is a member (no file serialization; see the module header).
 */
interface ManagedExchangeArtifact {
  /** The artifact-format literal this build writes; a reader migrates an
   * earlier version {@link MANAGED_EXCHANGE_ARTIFACT_MIGRATIONS} leads from
   * and refuses any other value. */
  artifactVersion: typeof MANAGED_EXCHANGE_ARTIFACT_VERSION;
  /** The exchange-file document embedded as a valid `alcove.yaml` (snake_case
   * YAML). The CLI half of the record. */
  exchangeDocument: string;
  /** The `.alcove.key` pair (see {@link ManagedExchangeKeyPair}). */
  key: ManagedExchangeKeyPair;
  /** The browser-only fields (see {@link ManagedExchangeArtifactLocal}). */
  local: ManagedExchangeArtifactLocal;
  /** The exchange's accounting of disclosures exactly as the store holds it, an
   * envelope with its own version; absent where the exchange has none, and
   * `null` where it was too large for the file. `unknown` because the import
   * validates it apart from the rest ({@link readImportedAccounting}). */
  disclosureAccounting?: unknown;
}

/**
 * Derive the `.alcove.key` pair from a record: the current shared secret, the
 * `expires` it lapses at when a bound is in force, the pending relay key
 * registration when one is recorded, and the rotation history when the record
 * has one. The one place a record's secret half becomes the key file's fields,
 * shared by the artifact's `key` block and the CLI cron export's key file so
 * neither can grow a field the other lacks; its type
 * ({@link ManagedExchangeKeyPair}) has no field for a previous secret. An
 * absent field is an omitted key, never an explicit `undefined` a serialize
 * step would render.
 */
export function keyFileFieldsFromRecord(
  record: RunnableManagedExchangeRecord,
): ManagedExchangeKeyPair {
  return {
    sharedSecret: record.sharedSecret,
    ...(record.expires !== undefined ? { expires: record.expires } : {}),
    ...(record.relayRegistrationPendingSince !== undefined
      ? { relayRegistrationPendingSince: record.relayRegistrationPendingSince }
      : {}),
    ...(record.rotationHistory !== undefined
      ? { rotationHistory: [...record.rotationHistory] }
      : {}),
  };
}

/**
 * Encode a stored record as the export artifact (see
 * {@link serializeExchangeDocument} for the embedded document). The
 * working-folder handle is dropped -- it does not serialize, so a record imported
 * from this artifact re-grants the folder -- and leaves behind a marker in
 * `local` recording that the source held it, so an import can name the grant to
 * take again. The record's `id` is not included either, since an import
 * mints a fresh local record rather than copying this one, nor is what an SFTP
 * exchange signs in with: a restored exchange holds no sign-in, and its page
 * asks for one.
 *
 * `accounting` is the stored accounting value, unparsed: one this build cannot
 * read travels as stored, for a build that can.
 */
export function encodeManagedExchangeArtifact(
  record: RunnableManagedExchangeRecord,
  accounting?: unknown,
): ManagedExchangeArtifact {
  const standing = raisedStandingCondition(record);
  return {
    artifactVersion: MANAGED_EXCHANGE_ARTIFACT_VERSION,
    exchangeDocument: serializeExchangeDocument(record.exchangeFile),
    key: keyFileFieldsFromRecord(record),
    local: {
      label: record.label,
      side: record.side,
      ...(record.schedule !== undefined ? { schedule: record.schedule } : {}),
      ...(record.lastRun !== undefined ? { lastRun: record.lastRun } : {}),
      ...(standing !== undefined ? { standingCondition: standing } : {}),
      ...(record.tokenMaxAgeDays !== undefined
        ? { tokenMaxAgeDays: record.tokenMaxAgeDays }
        : {}),
      ...(record.relayRegistrar !== undefined
        ? { relayRegistrar: record.relayRegistrar }
        : {}),
      ...(record.relayRegistrationPendingReason !== undefined
        ? {
            relayRegistrationPendingReason:
              record.relayRegistrationPendingReason,
          }
        : {}),
      ...(record.ownRelay !== undefined ? { ownRelay: record.ownRelay } : {}),
      ...(record.defaultRelayOn === true ? { defaultRelayOn: true } : {}),
      ...(record.sftpRelayUrl !== undefined
        ? { sftpRelayUrl: record.sftpRelayUrl }
        : {}),
      ...(record.signingIdentity.kind === "browser"
        ? { signingIdentity: record.signingIdentity.fingerprint }
        : {}),
      ...(record.workingDirectoryHandle !== undefined
        ? { heldOutputFolder: true }
        : {}),
    },
    ...(accounting !== undefined ? { disclosureAccounting: accounting } : {}),
  };
}

/**
 * Serialize the artifact to the plaintext file bytes the operator holds outside the
 * browser. Pretty-printed JSON with a trailing newline, matching the CLI key file's
 * on-disk formatting.
 */
export function serializeManagedExchangeArtifact(
  artifact: ManagedExchangeArtifact,
): string {
  return `${JSON.stringify(artifact, null, 2)}\n`;
}

/** The bytes of a backup, and whether the accounting had to stay out of them. */
export interface ComposedManagedBackup {
  /** The file's contents. */
  serialized: string;
  /** Set where the exchange has an accounting and the file does not hold it,
   * since with it the file would pass {@link MAX_ARTIFACT_IMPORT_BYTES}. */
  accountingLeftOut?: true;
}

/**
 * Compose the backup of `record` with its stored `accounting`. A file over the
 * import's cap could not be restored at all, and the shared secret in it matters
 * most, so an accounting that would take the file there is left out whole and
 * marked so, never shortened: a shortened one would restore as a false account.
 */
export function composeManagedBackup(
  record: RunnableManagedExchangeRecord,
  accounting: unknown,
): ComposedManagedBackup {
  const serialized = serializeManagedExchangeArtifact(
    encodeManagedExchangeArtifact(record, accounting),
  );
  if (
    accounting === undefined ||
    utf8Length(serialized) <= MAX_ARTIFACT_IMPORT_BYTES
  )
    return { serialized };
  return {
    serialized: serializeManagedExchangeArtifact(
      encodeManagedExchangeArtifact(record, null),
    ),
    accountingLeftOut: true,
  };
}

/** The local block's validator: reader-rejects-unknown (strict), reusing the
 * schemas the record validates `schedule`, `lastRun`, `standingCondition`,
 * `tokenMaxAgeDays`, and the relay registrar with, so the artifact cannot be
 * laxer than the record it reconstructs -- a tampered artifact with
 * `intervalDays: 0` is rejected here exactly as a stored record would be, not
 * merely at the reconstructed record's later re-validation.
 * The condition's own schema is strict too, so a member nested inside it is
 * refused rather than dropped from the reconstructed record. */
const artifactLocalSchema: ZodType<ManagedExchangeArtifactLocal> = z
  .object({
    label: z.string(),
    side: z.enum(MANAGED_EXCHANGE_SIDES),
    schedule: scheduleSchema.optional(),
    lastRun: lastRunSchema.optional(),
    standingCondition: standingConditionSchema.optional(),
    tokenMaxAgeDays: tokenMaxAgeDaysSchema.optional(),
    relayRegistrar: RelayRegistrarSchema.optional(),
    relayRegistrationPendingReason: z.literal("reinvite").optional(),
    ownRelay: StoredOwnRelaySchema.optional(),
    defaultRelayOn: z.literal(true).optional(),
    sftpRelayUrl: z.string().optional(),
    signingIdentity: z.string().regex(FINGERPRINT_REGEX).optional(),
    heldInputFile: z.boolean().optional(),
    heldOutputFolder: z.boolean().optional(),
  })
  .strict();

/** The whole-artifact validator: reader-rejects-unknown at the top level and on
 * the key and local blocks, with the embedded document parsed separately (it is
 * YAML text, validated through {@link parseStoredExchangeSpec} in
 * {@link parseManagedExchangeArtifact}). A pending registration's reason is held
 * only beside the key block's marker and the local block's registrar, as the
 * record holds it, so a backup holding it alone is refused whole. */
const artifactSchema: ZodType<ManagedExchangeArtifact> = z
  .object({
    artifactVersion: z.literal(MANAGED_EXCHANGE_ARTIFACT_VERSION),
    exchangeDocument: z.string(),
    key: keyPairFieldsSchema,
    local: artifactLocalSchema,
    disclosureAccounting: z.unknown().optional(),
  })
  .strict()
  .refine(
    (artifact) =>
      artifact.local.relayRegistrationPendingReason === undefined ||
      (artifact.key.relayRegistrationPendingSince !== undefined &&
        artifact.local.relayRegistrar !== undefined),
    {
      message:
        "local.relayRegistrationPendingReason is held only beside " +
        "key.relayRegistrationPendingSince and local.relayRegistrar",
    },
  );

/** The v3 backup literal, the earliest a step leads from. */
const MANAGED_EXCHANGE_ARTIFACT_V3 = "alcove-managed-exchange-backup/v3";

/** The v4 backup literal. */
const MANAGED_EXCHANGE_ARTIFACT_V4 = "alcove-managed-exchange-backup/v4";

/** The v5 backup literal. */
const MANAGED_EXCHANGE_ARTIFACT_V5 = "alcove-managed-exchange-backup/v5";

/** The v6 backup literal. */
const MANAGED_EXCHANGE_ARTIFACT_V6 = "alcove-managed-exchange-backup/v6";

/** The v7 backup literal. */
const MANAGED_EXCHANGE_ARTIFACT_V7 = "alcove-managed-exchange-backup/v7";

/** The backup file's migrations, run in memory at every import. A backup is
 * never rewritten: the next one an export writes is at the current version.
 * A v3 backup's exchange signs nothing, so its step moves the version alone,
 * as do the steps from v4 to v7; the tags before v3 are development ones no
 * step leads from. */
export const MANAGED_EXCHANGE_ARTIFACT_MIGRATIONS: FormatMigrations<string> =
  Object.freeze({
    fileName: "The backup file",
    versionField: "artifactVersion",
    current: MANAGED_EXCHANGE_ARTIFACT_VERSION,
    steps: Object.freeze([
      Object.freeze({
        from: MANAGED_EXCHANGE_ARTIFACT_V3,
        to: MANAGED_EXCHANGE_ARTIFACT_V4,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
      Object.freeze({
        from: MANAGED_EXCHANGE_ARTIFACT_V4,
        to: MANAGED_EXCHANGE_ARTIFACT_V5,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
      Object.freeze({
        from: MANAGED_EXCHANGE_ARTIFACT_V5,
        to: MANAGED_EXCHANGE_ARTIFACT_V6,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
      Object.freeze({
        from: MANAGED_EXCHANGE_ARTIFACT_V6,
        to: MANAGED_EXCHANGE_ARTIFACT_V7,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
      Object.freeze({
        from: MANAGED_EXCHANGE_ARTIFACT_V7,
        to: MANAGED_EXCHANGE_ARTIFACT_VERSION,
        migrate: (document: Record<string, unknown>) => ({ ...document }),
      }),
    ]),
    failureRemedy:
      "Export the backup again from the device that holds the exchange, or " +
      "set up a new exchange with your partner.",
  });

/**
 * Parse untrusted artifact bytes into a validated {@link ManagedExchangeArtifact}.
 * The whole document is parsed through the shared sensitive-JSON chokepoint
 * ({@link parseSensitiveJson}: structurally bounded before the parse, path-only
 * errors so no artifact bytes leak), migrated in memory where it is at an
 * earlier version, and then held to the strict reader-rejects-unknown
 * {@link artifactSchema}. The embedded exchange document's YAML is not validated
 * here; {@link reconstructRecordFromArtifact} validates it through the exchange-file
 * parser.
 *
 * @param migrations the backup's migrations; this build's by default.
 * @throws {UsageError} if the bytes are not parseable JSON, or hold more beside
 *   the accounting than an import reads.
 * @throws {FormatMigrationError} if the document is at an earlier version and
 *   its migration fails, naming the cause.
 * @throws {ZodError} if the parsed value is not a valid artifact.
 */
export function parseManagedExchangeArtifact(
  source: string,
  migrations: FormatMigrations<string> = MANAGED_EXCHANGE_ARTIFACT_MIGRATIONS,
): ManagedExchangeArtifact {
  const raw = parseSensitiveJson(source, "managed exchange backup");
  refuseOversizedBesideAccounting(raw);
  const parsed = artifactSchema.safeParse(
    localWithoutStoredHold(migrateOnRead(raw, migrations)),
  );
  if (parsed.success) return parsed.data;
  throw new z.ZodError(parsed.error.issues.map(unknownMembersNamedForDisplay));
}

/**
 * Refuse a backup that reaches the file's cap with anything but its accounting:
 * the embedded exchange document, which goes to the YAML parser, and the rest
 * taken together are each held to {@link MAX_CONFIGURATION_IMPORT_BYTES}.
 *
 * @throws {UsageError} if either is over it.
 */
function refuseOversizedBesideAccounting(raw: unknown): void {
  if (typeof raw !== "object" || raw === null) return;
  const {
    exchangeDocument,
    disclosureAccounting: _accounting,
    ...rest
  } = raw as Record<string, unknown>;
  for (const part of [exchangeDocument, rest])
    if (
      utf8Length(typeof part === "string" ? part : JSON.stringify(part)) >
      MAX_CONFIGURATION_IMPORT_BYTES
    )
      throw new UsageError(
        "managed exchange backup holds more than " +
          `${MAX_CONFIGURATION_IMPORT_BYTES} bytes beside its accounting`,
      );
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** The backup with an earlier build's hold dropped from its `local` block
 * ({@link withoutStoredHold}). */
function localWithoutStoredHold(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || !("local" in raw)) return raw;
  return { ...raw, local: withoutStoredHold(raw.local) };
}

const BACKUP_FILE_NEWER_REMEDY =
  "Use the version of Alcove that wrote the backup file, or a newer one.";

/** An unknown member anywhere in the artifact, refused as written by a newer
 * Alcove: Zod's own issue holds the member's name raw, and a name can hold a
 * secret. */
function unknownMembersNamedForDisplay(
  issue: z.core.$ZodIssue,
): z.core.$ZodIssue {
  if (issue.code !== "unrecognized_keys") return issue;
  return {
    code: "custom",
    path: issue.path,
    message: newerFormatMemberMessage(
      MANAGED_EXCHANGE_ARTIFACT_MIGRATIONS.fileName,
      issue.keys.map(keyFileFieldNameForDisplay),
      BACKUP_FILE_NEWER_REMEDY,
    ),
  };
}

/**
 * Reconstruct a runnable record from a validated artifact: a take-over that
 * installs the one owner. The embedded document is parsed back through
 * {@link parseSensitiveYaml} and {@link parseStoredExchangeSpec}, the secret,
 * `expires`, and any pending relay registration come from the key pair, and
 * the local fields pass through unchanged, so the first run of a restored
 * record retries a pending registration before it connects. Built through
 * {@link buildManagedExchangeRecord} -- a fresh `id`, the v14 `schemaVersion`,
 * re-validated through the record schema -- so a malformed document or secret
 * is rejected and nothing is installed. A relay url the record schema keeps is
 * kept, and a setting no run can use holds the restored record's runs
 * ({@link ./managedRunHold.ts}). Holds no working-folder handle: the operator
 * grants the folder again.
 *
 * @throws {UsageError} if the embedded document is not parseable YAML.
 * @throws {ZodError} if the embedded document or the reconstructed record is invalid.
 * @throws {ManagedConfigurationRefusedError} if the embedded document holds
 *   what a command-line import of it refuses.
 */
export function reconstructRecordFromArtifact(
  artifact: ManagedExchangeArtifact,
): ManagedExchangeRecord {
  const document = withSessionDerivedSigningOff(
    parseSensitiveYaml(
      artifact.exchangeDocument,
      "managed exchange backup document",
    ),
  );
  refuseProviderOptionsNotPlain(document, "backup");
  const exchangeFile: ExchangeSpec = parseStoredExchangeSpec(document);
  refuseDocumentNotHeld(exchangeFile, document);
  refuseOwnRelayNotHeld(artifact.local.ownRelay);
  const fields: NewManagedExchange = {
    label: artifact.local.label,
    exchangeFile,
    side: artifact.local.side,
    sharedSecret: artifact.key.sharedSecret,
    ...(artifact.key.expires !== undefined
      ? { expires: artifact.key.expires }
      : {}),
    ...(artifact.local.tokenMaxAgeDays !== undefined
      ? { tokenMaxAgeDays: artifact.local.tokenMaxAgeDays }
      : {}),
    ...(artifact.local.schedule !== undefined
      ? { schedule: artifact.local.schedule }
      : {}),
    ...(artifact.local.lastRun !== undefined
      ? { lastRun: artifact.local.lastRun }
      : {}),
    ...(artifact.local.standingCondition !== undefined
      ? { standingCondition: artifact.local.standingCondition }
      : {}),
    ...(artifact.local.relayRegistrar !== undefined
      ? { relayRegistrar: artifact.local.relayRegistrar }
      : {}),
    ...(artifact.key.relayRegistrationPendingSince !== undefined
      ? {
          relayRegistrationPendingSince:
            artifact.key.relayRegistrationPendingSince,
        }
      : {}),
    ...(artifact.local.relayRegistrationPendingReason !== undefined
      ? {
          relayRegistrationPendingReason:
            artifact.local.relayRegistrationPendingReason,
        }
      : {}),
    ...(artifact.key.rotationHistory !== undefined
      ? { rotationHistory: artifact.key.rotationHistory }
      : {}),
    ...(artifact.local.ownRelay !== undefined
      ? { ownRelay: artifact.local.ownRelay }
      : {}),
    ...(artifact.local.defaultRelayOn === true ? { defaultRelayOn: true } : {}),
    ...(artifact.local.sftpRelayUrl !== undefined
      ? { sftpRelayUrl: artifact.local.sftpRelayUrl }
      : {}),
    ...(artifact.local.signingIdentity !== undefined
      ? {
          signingIdentity: {
            kind: "browser",
            fingerprint: artifact.local.signingIdentity,
          },
        }
      : {}),
  };
  return buildManagedExchangeRecord(fields, "keep");
}

/** Which platform grants the source record held when the artifact was written.
 * Empty for a source that held none, and for an artifact written before the
 * markers existed -- both read as "nothing to say" rather than as a claim the
 * source had nothing. */
function heldPlatformGrants(
  artifact: ManagedExchangeArtifact,
): Array<ManagedPlatformGrant> {
  return [
    ...(artifact.local.heldOutputFolder === true ||
    artifact.local.heldInputFile === true
      ? (["working-folder"] as const)
      : []),
  ];
}

/** What an artifact's accounting of disclosures turned out to be: absent, held
 * and validated, left out of the file when it was written, or refused by the
 * validation a stored accounting is held to. */
export type ImportedDisclosureAccounting =
  | { kind: "none" }
  | { kind: "accounting"; accounting: StoredDisclosureAccounting }
  | { kind: "left-out" }
  | { kind: "unreadable" };

/** Read the accounting out of a validated artifact. Never throws, so what the
 * accounting holds cannot refuse the exchange beside it. */
function readImportedAccounting(
  artifact: ManagedExchangeArtifact,
): ImportedDisclosureAccounting {
  const { disclosureAccounting: raw } = artifact;
  if (raw === undefined) return { kind: "none" };
  if (raw === null) return { kind: "left-out" };
  try {
    return {
      kind: "accounting",
      accounting: parseImportedDisclosureAccounting(raw),
    };
  } catch {
    return { kind: "unreadable" };
  }
}

/** What an import gets out of the artifact's bytes: the runnable record, which
 * device-local grants the source record held that no artifact can bring with it,
 * and the accounting of disclosures. */
export interface ImportedManagedExchangeArtifact {
  /** The reconstructed record, holding neither platform handle. */
  record: ManagedExchangeRecord;
  /** The grants the source held (see {@link heldPlatformGrants}). */
  heldGrants: Array<ManagedPlatformGrant>;
  /** The accounting of disclosures the artifact holds. */
  accounting: ImportedDisclosureAccounting;
}

/**
 * Parse and reconstruct in one step: the untrusted-input entry point a caller uses
 * to turn artifact bytes into a runnable record and the grants its source held.
 * Rejects a malformed or tampered artifact by throwing, so a caller installs nothing
 * on a rejection and the store is left untouched.
 *
 * @throws {UsageError} if the bytes are not parseable JSON or the embedded document
 *   is not parseable YAML.
 * @throws {FormatMigrationError} if the bytes hold an earlier artifact version
 *   whose migration fails.
 * @throws {ZodError} if the artifact or the reconstructed record is invalid.
 */
export function importManagedExchangeArtifact(
  source: string,
): ImportedManagedExchangeArtifact {
  const artifact = parseManagedExchangeArtifact(source);
  return {
    record: reconstructRecordFromArtifact(artifact),
    heldGrants: heldPlatformGrants(artifact),
    accounting: readImportedAccounting(artifact),
  };
}

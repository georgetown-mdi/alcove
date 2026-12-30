/**
 * The shape and validation of a managed exchange's local sibling state -- the pure,
 * IndexedDB-free half of {@link ./managedLocalState.ts}. It is a separate module so
 * both the sibling-state IDB layer and the record store's rotation write (which
 * clears the backup marker in the same cross-store transaction) can validate the
 * sibling entry without an import cycle: the record store cannot import the sibling
 * IDB layer, which already imports the store for its database handle.
 *
 * The sibling state is validated on every read and write through
 * {@link managedLocalStateSchema} with the same reader-rejects-unknown discipline
 * the record store follows, so a corrupted entry rejects loudly rather than
 * loading. It is convenience state under the stored-format rule
 * (docs/RELEASES.md, "Compatibility policy"): an entry at a version other than
 * {@link MANAGED_LOCAL_STATE_VERSION} is discarded and read as absent.
 */

import { z } from "zod";

import { LinkageTermsSchema } from "@alcove/linkage-terms/linkageTermsSchema";
import { formatVersionFollows } from "@alcove/document-schema/formatMigration";
import { getLogger } from "@alcove/untrusted-text/logger";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";

import type {
  ManagedBackupLocation,
  ManagedBackupMarker,
} from "./managedBackupState";
import type {
  PartnerDeduplicateChange,
  PayloadColumnsChange,
} from "@alcove/exchange/linkageTermsNegotiation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ZodType } from "zod";

const log = getLogger("managedLocalState");

/** The stored entry's format version: the one version this build reads and
 * writes. */
export const MANAGED_LOCAL_STATE_VERSION = 1;

/** This device's import marker for a record: stamped when the record was installed
 * from a backup artifact or a command-line pair, or completed by a pair.
 * It is the evidence the desync tiering reads to tell an import-since-last-success
 * apart from an unexplained handshake failure: an imported copy can hold a secret
 * the partnership has rotated past, so a handshake failure after an import newer
 * than the last success is the benign import/restore tier, not the attack path. A
 * plain instant -- no secret material, no rotation epoch -- and a local sibling by
 * design: it is this device's own restore history, meaningless to an imported
 * copy, so it must never enter the export artifact. */
export interface ManagedImportMarker {
  /** ISO 8601 UTC instant the record was installed or completed. */
  importedAt: string;
}

/** One direction's changed payload columns, as a stored terms proposal keeps
 * them. */
export type ManagedStoredColumnsChange = PayloadColumnsChange;

/**
 * The partner terms change an unattended run refused, kept for the operator's
 * next visit to apply or decline: when the run met it, the partner's terms as
 * they crossed the wire, and how they differ from the stored exchange's
 * (@alcove/exchange's `TermsDelta`, each part present where the library states
 * it). It holds the partner's column names and diagnostics raw, as the run
 * received them; the run surface escapes them where it shows them. A local
 * sibling rather than a record field: it is this device's pending decision, not
 * a term of the partnership, and an older build reading a record that held it
 * would drop it.
 */
export interface ManagedTermsProposal {
  /** ISO 8601 UTC instant the run refused the change. */
  proposedAt: string;
  partnerTerms: LinkageTerms;
  delta: {
    received?: ManagedStoredColumnsChange;
    sent?: ManagedStoredColumnsChange;
    partnerDeduplicate?: PartnerDeduplicateChange;
    partnerDeduplicateOn?: true;
    otherTerms: Array<string>;
  };
}

/**
 * The operator answered a terms proposal that is no longer the one stored for
 * the exchange: another tab or a scheduled run applied, declined, or replaced
 * it. Nothing is written.
 */
export class ManagedTermsProposalNotStoredError extends Error {
  constructor() {
    super("the terms shown are no longer the ones stored for this exchange");
    this.name = "ManagedTermsProposalNotStoredError";
  }
}

/** The local sibling state for a record: the optional backup marker, the optional
 * import marker, and the optional terms proposal, each present independently. An
 * entry with none is meaningless and never written (a cleared state deletes the
 * entry). */
export interface ManagedLocalState {
  /** When a backup was last taken (see {@link ManagedBackupMarker}); absent until
   * the first export. */
  backup?: ManagedBackupMarker;
  /** When this device installed or completed the record from imported
   * files (see {@link ManagedImportMarker}); absent for a record created by an
   * invite/accept deposit and not imported since. */
  imported?: ManagedImportMarker;
  /** The partner terms change the last unattended run refused (see
   * {@link ManagedTermsProposal}); absent when none is pending. */
  termsProposal?: ManagedTermsProposal;
}

/** A {@link ManagedLocalState} as the store holds it, with its format
 * version. */
export interface ManagedStoredLocalState extends ManagedLocalState {
  version: typeof MANAGED_LOCAL_STATE_VERSION;
}

const storedColumnsChangeSchema: ZodType<ManagedStoredColumnsChange> = z
  .object({ added: z.array(z.string()), removed: z.array(z.string()) })
  .strict();

/** The terms proposal's own validator, reader-rejects-unknown like the rest of
 * the entry. A write validates the proposal with it before storing it. */
export const managedTermsProposalSchema: ZodType<ManagedTermsProposal> = z
  .object({
    proposedAt: z.iso.datetime(),
    partnerTerms: LinkageTermsSchema,
    delta: z
      .object({
        received: storedColumnsChangeSchema.optional(),
        sent: storedColumnsChangeSchema.optional(),
        partnerDeduplicate: z
          .object({ expected: z.boolean(), presented: z.boolean() })
          .strict()
          .optional(),
        partnerDeduplicateOn: z.literal(true).optional(),
        otherTerms: z.array(z.string()),
      })
      .strict(),
  })
  .strict();

/** The longest folder or file name a backup location holds: the common
 * file-system limit on one path component. */
const MAX_BACKUP_LOCATION_NAME_LENGTH = 255;

const backupLocationNameSchema = z
  .string()
  .min(1)
  .check(maxCodeUnits(MAX_BACKUP_LOCATION_NAME_LENGTH));

/** Whether `name` fits the bound a stored backup location's names hold to. */
export function backupLocationNameFits(name: string): boolean {
  return backupLocationNameSchema.safeParse(name).success;
}

const backupLocationSchema: ZodType<ManagedBackupLocation> = z.union([
  z
    .object({
      kind: z.literal("downloaded"),
      fileName: backupLocationNameSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("folder"),
      folderName: backupLocationNameSchema.optional(),
      fileName: backupLocationNameSchema,
    })
    .strict(),
]);

/**
 * The validator of a stored entry at {@link MANAGED_LOCAL_STATE_VERSION}:
 * reader-rejects-unknown at every level, so a corrupted entry rejects rather
 * than loading. The one exception is the terms proposal, validated on its own:
 * one that does not parse is dropped and the entry loads without it, so a
 * proposal the terms schema no longer accepts cannot take the backup and
 * import markers down with it. The version is not part of the parsed state.
 */
const managedLocalStateSchema: ZodType<ManagedLocalState> = z
  .object({
    version: z.literal(MANAGED_LOCAL_STATE_VERSION).optional(),
    termsProposal: z.unknown().optional(),
    backup: z
      .object({
        backedUpAt: z.iso.datetime(),
        savedAs: backupLocationSchema.optional(),
        accountingLeftOut: z.literal(true).optional(),
      })
      .strict()
      .optional(),
    imported: z.object({ importedAt: z.iso.datetime() }).strict().optional(),
  })
  .strict()
  .transform(
    ({ version: _version, termsProposal, ...markers }): ManagedLocalState => {
      if (termsProposal === undefined) return markers;
      const proposal = managedTermsProposalSchema.safeParse(termsProposal);
      return proposal.success
        ? { ...markers, termsProposal: proposal.data }
        : markers;
    },
  );

/** Why a stored entry is discarded unread, or `undefined` for one the schema
 * reads: an object whose `version` member is present and is not
 * {@link MANAGED_LOCAL_STATE_VERSION}. An entry with no `version` member is at
 * that version, so one written before the member existed, a handed-off state
 * among them, is still held to the schema. */
function discardedEntryCause(raw: unknown): string | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return undefined;
  if (!Object.hasOwn(raw, "version")) return undefined;
  const { version } = raw as { version: unknown };
  if (version === MANAGED_LOCAL_STATE_VERSION) return undefined;
  return formatVersionFollows(version, MANAGED_LOCAL_STATE_VERSION)
    ? "a newer version of this app saved it"
    : "this version of the app does not read its format version";
}

/**
 * Parse and validate a value of a sibling-store entry that exists as a
 * {@link ManagedLocalState}, or `undefined` where the entry is discarded for
 * its version, whose cause is logged as a warning naming the entry's `key`,
 * the record id it is stored under, where the caller has it.
 * Throws on an unknown key or a malformed instant rather than silently
 * accepting -- the reader-rejects-unknown rule -- except inside the terms
 * proposal, which is dropped instead ({@link managedLocalStateSchema}). A
 * stored `undefined` is not valid local state and throws.
 *
 * @throws {ZodError} if the value is not valid local state.
 */
export function parseManagedLocalState(
  raw: unknown,
  key?: IDBValidKey,
): ManagedLocalState | undefined {
  const cause = discardedEntryCause(raw);
  if (cause === undefined) return managedLocalStateSchema.parse(raw);
  const exchange =
    key === undefined ? "a saved exchange" : `saved exchange ${String(key)}`;
  log.warn(
    `ignored ${exchange}'s backup and import markers and pending ` +
      `terms change: ${cause}`,
  );
  return undefined;
}

/**
 * {@link parseManagedLocalState} for the result of a `get` of one key, where
 * `undefined` means the key holds nothing and reads as absent.
 *
 * @throws {ZodError} if the value is not valid local state.
 */
export function parseManagedLocalStateOfKey(
  raw: unknown,
  key: IDBValidKey,
): ManagedLocalState | undefined {
  return raw === undefined ? undefined : parseManagedLocalState(raw, key);
}

/**
 * Validate `state` and give it the form the store holds, at
 * {@link MANAGED_LOCAL_STATE_VERSION}. Every write to the sibling store goes
 * through this, so no write stores an entry the reader would reject.
 *
 * @throws {ZodError} if `state` is not valid local state.
 */
export function storableManagedLocalState(
  state: ManagedLocalState,
): ManagedStoredLocalState {
  return {
    version: MANAGED_LOCAL_STATE_VERSION,
    ...managedLocalStateSchema.parse({
      ...state,
      version: MANAGED_LOCAL_STATE_VERSION,
    }),
  };
}

/** The sibling entries a per-entry read could parse, and the stored keys of
 * those it could not. */
export interface ManagedReadableLocalState {
  /** Each parsed entry, keyed by the record id it is stored under. */
  states: Map<string, ManagedLocalState>;
  /** The stored keys of the entries that did not parse. */
  unreadableIds: Array<string>;
}

/**
 * Parse every entry of a sibling store's parallel key and value arrays, as a
 * map from record id to state, leaving out an entry discarded for its
 * version: the attended list's read, which rejects wholesale on an entry the
 * schema rejects.
 *
 * @throws {ZodError} if any stored value is not valid local state.
 */
export function parseManagedLocalStateEntries(
  keys: ReadonlyArray<IDBValidKey>,
  values: ReadonlyArray<unknown>,
): Map<string, ManagedLocalState> {
  const states = new Map<string, ManagedLocalState>();
  for (let index = 0; index < keys.length; index += 1) {
    const state = parseManagedLocalState(values[index], keys[index]);
    if (state !== undefined) states.set(String(keys[index]), state);
  }
  return states;
}

/**
 * Partition a sibling store's parallel key and value arrays into the entries
 * that parse and the keys of those that do not: the tolerant counterpart of
 * {@link parseManagedLocalStateEntries}, for the unattended read
 * (docs/spec/MANAGED_EXCHANGE_SCHEDULE.md, "Every admitted schedule renders").
 * An entry discarded for its version is in neither. Never throws.
 */
export function partitionReadableManagedLocalState(
  keys: ReadonlyArray<IDBValidKey>,
  values: ReadonlyArray<unknown>,
): ManagedReadableLocalState {
  const states = new Map<string, ManagedLocalState>();
  const unreadableIds: Array<string> = [];
  for (let index = 0; index < keys.length; index += 1) {
    let state: ManagedLocalState | undefined;
    try {
      state = parseManagedLocalState(values[index], keys[index]);
    } catch {
      unreadableIds.push(String(keys[index]));
      continue;
    }
    if (state !== undefined) states.set(String(keys[index]), state);
  }
  return { states, unreadableIds };
}

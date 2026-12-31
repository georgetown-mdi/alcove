/**
 * The managed-exchange import: one control over two files (see
 * {@link importManagedExchangeFile}), routed by what the file holds rather than
 * by which control the operator used.
 *
 * - The app's own BACKUP artifact installs its exchange on this device (the
 *   rest of this header).
 * - A command-line `alcove.yaml` installs a CONFIGURATION-ONLY record: settings
 *   to edit and export again, with no secret and no run here (see
 *   {@link ./managedCommandLineImport.ts}). It reconciles against nothing -- it
 *   brings no secret to match a stored record on -- and stamps no marker: the
 *   import marker is evidence of a restored secret, and the backup marker
 *   attests a file this browser restores a secret from. A file holding neither
 *   is that record's own backup, on the machine that runs it.
 * - A command-line `alcove.yaml` WITH the `.alcove.key` beside it installs a
 *   runnable record ({@link importManagedCommandLinePair}), reconciled against
 *   the store on the backup leg's own rule: the same secret is the same
 *   exchange. Where no secret matches, a stored record with its agreed terms
 *   and side is offered to take the pair instead.
 *
 * What follows is the backup leg (see docs/MANAGED_EXCHANGE.md, "Eviction
 * recovery is the import flow", and docs/notes/managed-exchange-design.md,
 * "Export/import is migration, not sync"). Restoring after eviction, moving to
 * a new device, and bringing back an exchange run elsewhere are the same
 * operation: an import installs or replaces the copy that runs here.
 *
 * The file is untrusted structured input, so the whole parse-and-reconstruct is the
 * artifact module's trust boundary ({@link importManagedExchangeArtifact}: bounded
 * sensitive parse, strict reader-rejects-unknown schema, the embedded document
 * re-validated as an exchange file, the reconstructed record re-validated through
 * the record schema). Only a fully-validated record reaches the store, so a
 * malformed or tampered file is rejected before any write and the store is left
 * untouched.
 *
 * Import reconciles per exchange before installing fresh, whatever else the store
 * holds (docs/spec/MANAGED_EXCHANGE_CUSTODY.md, "Reconciling a backup import"). A
 * backup holds one exchange, so the guard is a lookup: a stored record holding the
 * artifact's secret refuses ({@link ManagedImportAlreadyHeldError}), and stored
 * records with the artifact's agreed terms and side are named
 * ({@link ManagedImportLiveCopyError}): the import replaces the one the operator
 * chooses, keeping its `id` and working-folder grant, or installs beside them
 * all, only on the operator's word. A fresh install holds a new `id` and NO
 * working-folder grant: the operator grants the folder again.
 *
 * The backup's accounting of disclosures is installed with a fresh record, and
 * merged into the stored one on a replace, one entry per run. One that cannot be
 * read never refuses the import: the result says that the history was not
 * restored ({@link ManagedAccountingNotRestored}).
 *
 * Every import reports whether this browser lacks the source's device-local
 * working folder. The artifact has no field for a File System Access handle, only
 * a marker saying the source had one, so a fresh install holds no folder and a
 * scheduled run would otherwise be the first to say so -- a whole window later.
 *
 * The installed record is marked imported and backed-up as of the import instant:
 * the file just imported from is itself a current backup of the installed secret
 * (so the exchange reads green rather than immediately prompting a re-export), and
 * the import marker is the desync tiering's evidence that a restore happened -- a
 * restored copy can hold a secret the partnership has rotated past, so a later
 * handshake failure shows as the benign import/restore tier, not the attack path
 * (see {@link ./managedFailureTiers.ts}).
 */

import {
  parseSensitiveJson,
  parseSensitiveYaml,
} from "@alcove/document-schema/sensitiveFile";

import { getSigningIdentity } from "../signingIdentityStore";

import {
  MAX_ARTIFACT_IMPORT_BYTES,
  importManagedExchangeArtifact,
} from "./managedExchangeArtifact";

import {
  ManagedPairSigningRefusedError,
  readManagedCommandLineConfigurationImport,
  readManagedCommandLinePairImport,
} from "./managedCommandLineImport";
import {
  createManagedExchange,
  createManagedExchangeFromBackup,
  reconcileManagedBackupImport,
  reconcileManagedCommandLinePair,
  replaceManagedExchangeFromImport,
} from "./managedExchangeStore";
import {
  markManagedExchangeImported,
  markManagedExchangeKeyImported,
} from "./managedLocalState";
import { MAX_CONFIGURATION_IMPORT_BYTES } from "./managedCommandLineDocument";
import { managedKeptFromStored } from "./managedRecordImport";
import { orderManagedStoredCopies } from "./managedCopyOrder";
import { raisedStandingCondition } from "./managedRecordLastRun";
import { withSignInChanges } from "./managedSftpCredential";

import type {
  ImportedDisclosureAccounting,
  ManagedPlatformGrant,
} from "./managedExchangeArtifact";
import type {
  ManagedBackupImportOptions,
  ManagedBackupReconcileOutcome,
  ManagedPairReconcileOutcome,
  ManagedReplaceOutcome,
} from "./managedExchangeStore";
import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type {
  ManagedImportSource,
  ManagedKeptFromStored,
} from "./managedRecordImport";
import type {
  ManagedPairImportOptions,
  ManagedReplaceTarget,
  ManagedStoredCopy,
} from "./managedPairRecognition";
import type { NewManagedExchange } from "./managedRecordBuild";

import type {
  ManagedPairSftpAnswer,
  ManagedPairSigner,
  ManagedSettingLeftOut,
} from "./managedCommandLineImport";
import type { BrowserSigningIdentity } from "../signingIdentityStore";
import type { StoredDisclosureAccounting } from "../disclosureAccounting";

/**
 * Raised when an import is refused because a record this browser holds already
 * has the file's secret: the same exchange, already here, so nothing is
 * installed beside it. Holds that record's operator label (which may be empty)
 * so the surface can name it.
 */
export class ManagedImportAlreadyHeldError extends Error {
  /** The stored record's operator label; empty when the operator named nothing. */
  readonly label: string;
  /** Whether the stored record's sibling entry does not parse, so its page
   * cannot load. */
  readonly stateUnreadable: boolean;

  constructor(label: string, stateUnreadable = false) {
    super(
      "this file's managed exchange already runs in this browser, so importing it is refused",
    );
    this.name = "ManagedImportAlreadyHeldError";
    this.label = label;
    this.stateUnreadable = stateUnreadable;
  }
}

/**
 * Raised when a backup import stops to ask: no record holds the artifact's
 * secret, but one or more stored ones have its agreed terms and side, so one may
 * be the same exchange, run here past the backup or run elsewhere since it was
 * saved here. Nothing is written. Holds every such record as the question names
 * it: the operator's answer passes one back as `into` to replace it, or every
 * `id` in `besideIds` to install beside them.
 */
export class ManagedImportLiveCopyError extends Error {
  /** The stored records the backup may be a copy of. */
  readonly copies: ReadonlyArray<ManagedStoredCopy>;

  constructor(copies: ReadonlyArray<ManagedStoredCopy>) {
    super(
      "a managed exchange with this backup's terms and side already runs in this browser, so the import waits for confirmation",
    );
    this.name = "ManagedImportLiveCopyError";
    this.copies = copies;
  }
}

/** Why the stored record the operator chose could not take an import: a run
 * of it holds its run lock, or it was deleted or changed after the import asked
 * about it. */
export type ManagedChosenCopyRefusal = "run-in-flight" | "changed";

/**
 * Raised when the stored record the operator chose to take an import into can
 * no longer take it ({@link ManagedChosenCopyRefusal}). Nothing is written.
 */
export class ManagedImportChosenCopyError extends Error {
  /** Why the chosen record could not take the import. */
  readonly reason: ManagedChosenCopyRefusal;

  constructor(reason: ManagedChosenCopyRefusal) {
    super(
      reason === "run-in-flight"
        ? "the chosen managed exchange is running, so the import was not taken into it"
        : "the chosen managed exchange changed after the import asked about it, so the import was not taken into it",
    );
    this.name = "ManagedImportChosenCopyError";
    this.reason = reason;
  }
}

/** Replace the stored record the operator chose with an imported one, marking
 * it in the same write ({@link replaceManagedExchangeFromImport}). */
type ManagedReplace = (
  target: ManagedReplaceTarget,
  at: string,
  imported: ManagedExchangeRecord,
  source: ManagedImportSource,
  accounting?: StoredDisclosureAccounting,
) => Promise<ManagedReplaceOutcome>;

/** Install an imported record as a new managed exchange. `source` is the file it
 * was read from: only a backup's record keeps a relay url that is not valid, and
 * only a backup brings an `accounting`. */
type ManagedInstall = (
  record: ManagedExchangeRecord,
  source: ManagedImportSource,
  accounting?: StoredDisclosureAccounting,
) => Promise<ManagedExchangeRecord>;

/**
 * The replace that landed, or the refusal a replace that wrote nothing is.
 * Where the replace would do to a saved sign-in what the question did not say,
 * the refusal is `questionAgain`: the question put over what is stored by then,
 * or undefined where no stored record is left to ask about.
 */
async function replacedOrRefuse(
  replace: ManagedReplace,
  questionAgain: () => Promise<Error | undefined>,
  target: ManagedReplaceTarget,
  at: string,
  imported: ManagedExchangeRecord,
  source: ManagedImportSource,
  accounting?: StoredDisclosureAccounting,
): Promise<Extract<ManagedReplaceOutcome, { kind: "replaced" }>> {
  const replaced = await replace(target, at, imported, source, accounting);
  if (replaced.kind === "replaced") return replaced;
  if (replaced.kind === "sign-in-changed")
    throw (
      (await questionAgain()) ?? new ManagedImportChosenCopyError("changed")
    );
  throw new ManagedImportChosenCopyError(replaced.kind);
}

/** The platform boundaries the import drives, injected so the flow is testable. */
export interface ManagedImportDeps {
  /** Reconcile the reconstructed artifact against the store
   * ({@link reconcileManagedBackupImport}): report the outcome that refuses,
   * asks, replaces, or installs fresh. */
  reconcile: (
    reconstructed: ManagedExchangeRecord,
    options?: ManagedBackupImportOptions,
  ) => Promise<ManagedBackupReconcileOutcome>;
  /** Replace the stored record the operator chose. */
  replace: ManagedReplace;
  /** Install a reconstructed record as a new managed exchange. */
  install: ManagedInstall;
  /** Stamp the installed record's import and backup markers as of `at` -- the
   * restore evidence the desync tiering reads, plus the current-backup marker. */
  markImported: (id: string, at: string) => Promise<void>;
  /** The moment of the import; injected so the marker date is the caller's clock. */
  now: () => Date;
  /** Add to each stored copy the import asks about what the question states of
   * it ({@link describeStoredCopies}); absent, the question states neither. */
  describeCopies?: ManagedDescribeCopies;
}

/** {@link describeStoredCopies} as an import calls it. */
type ManagedDescribeCopies = (
  copies: ReadonlyArray<ManagedStoredCopy>,
  imported: ManagedExchangeRecord,
) => Promise<ReadonlyArray<ManagedStoredCopy>>;

/** `copies` with which copy is newer, and what a replace does to the SFTP
 * sign-in saved for each. */
async function describeStoredCopies(
  copies: ReadonlyArray<ManagedStoredCopy>,
  imported: ManagedExchangeRecord,
): Promise<ReadonlyArray<ManagedStoredCopy>> {
  return withSignInChanges(
    await orderManagedStoredCopies(copies, imported),
    imported,
  );
}

/** `copies` as `describeCopies` returns them, or as they are without it. */
async function describedCopies(
  copies: ReadonlyArray<ManagedStoredCopy>,
  imported: ManagedExchangeRecord,
  describeCopies: ManagedDescribeCopies | undefined,
): Promise<ReadonlyArray<ManagedStoredCopy>> {
  return describeCopies === undefined
    ? copies
    : describeCopies(copies, imported);
}

/**
 * The fields a fresh install creates its record from: everything `record`
 * holds but its `id`, which the install assigns anew, and the platform
 * grants, which a file cannot bring. The run bookkeeping, a raised standing
 * condition, and the relay registration -- the registrar and any pending
 * registration with its reason -- are kept, so an install on a new profile
 * clears none of them.
 */
export function managedInstallFields(
  record: ManagedExchangeRecord,
): NewManagedExchange {
  const standingCondition = raisedStandingCondition(record);
  return {
    label: record.label,
    exchangeFile: record.exchangeFile,
    side: record.side,
    sharedSecret: record.sharedSecret,
    signingIdentity: record.signingIdentity,
    ...(record.expires !== undefined ? { expires: record.expires } : {}),
    ...(record.tokenMaxAgeDays !== undefined
      ? { tokenMaxAgeDays: record.tokenMaxAgeDays }
      : {}),
    ...(record.schedule !== undefined ? { schedule: record.schedule } : {}),
    ...(record.lastRun !== undefined ? { lastRun: record.lastRun } : {}),
    ...(standingCondition !== undefined ? { standingCondition } : {}),
    ...(record.relayRegistrar !== undefined
      ? { relayRegistrar: record.relayRegistrar }
      : {}),
    ...(record.relayRegistrationPendingSince !== undefined
      ? { relayRegistrationPendingSince: record.relayRegistrationPendingSince }
      : {}),
    ...(record.relayRegistrationPendingReason !== undefined
      ? {
          relayRegistrationPendingReason: record.relayRegistrationPendingReason,
        }
      : {}),
    ...(record.rotationHistory !== undefined
      ? { rotationHistory: record.rotationHistory }
      : {}),
    ...(record.ownRelay !== undefined ? { ownRelay: record.ownRelay } : {}),
    ...(record.defaultRelayOn === true ? { defaultRelayOn: true } : {}),
    ...(record.sftpRelayUrl !== undefined
      ? { sftpRelayUrl: record.sftpRelayUrl }
      : {}),
  };
}

/** The {@link ManagedInstall} over the store. A record that runs over SFTP is
 * stored with nothing to sign in with, which its page asks for. */
async function installImported(
  record: ManagedExchangeRecord,
  source: ManagedImportSource,
  accounting?: StoredDisclosureAccounting,
): Promise<ManagedExchangeRecord> {
  const fields = managedInstallFields(record);
  return source === "backup"
    ? createManagedExchangeFromBackup(fields, accounting)
    : createManagedExchange(fields);
}

/** The default boundaries: reconcile and install through the store, mark through
 * the sibling store, and read the wall clock. */
const defaultDeps: ManagedImportDeps = {
  reconcile: reconcileManagedBackupImport,
  replace: replaceManagedExchangeFromImport,
  install: installImported,
  markImported: markManagedExchangeImported,
  now: () => new Date(),
  describeCopies: describeStoredCopies,
};

/**
 * Why a landed backup import did not restore the accounting of disclosures the
 * exchange had: `"unreadable"`, the file's does not validate; `"left-out"`, the
 * file was written without it, since it was too large; `"stored-unreadable"`, the
 * accounting of the saved copy it replaced cannot be read, so nothing was merged
 * into it.
 */
export type ManagedAccountingNotRestored =
  "unreadable" | "left-out" | "stored-unreadable";

/** The accounting to store, or why there is none where the file says there was
 * one. */
function accountingToStore(accounting: ImportedDisclosureAccounting): {
  accounting?: StoredDisclosureAccounting;
  notRestored?: ManagedAccountingNotRestored;
} {
  switch (accounting.kind) {
    case "none":
      return {};
    case "accounting":
      return { accounting: accounting.accounting };
    case "left-out":
    case "unreadable":
      return { notRestored: accounting.kind };
  }
}

/** What an import leaves the operator with: the record, and the grants they have to
 * take again on this browser before an unattended run can use them. */
export interface ManagedImportResult {
  /** The installed, completed, or replaced record. */
  record: ManagedExchangeRecord;
  /** The grants the source record held that {@link record} does not, in the order
   * they are presented. Empty when there is nothing to take again. */
  missingGrants: Array<ManagedPlatformGrant>;
  /** On a backup import, why the accounting of disclosures did not come with
   * it; absent where it did, or where the file holds none. */
  accountingNotRestored?: ManagedAccountingNotRestored;
  /** On a pair import, the names of the fields its key file holds that the
   * import did not read ({@link readManagedCommandLinePairImport}). */
  unreadKeyFileFields?: Array<string>;
  /** Set where a command-line pair's configuration names a provider's TURN
   * key that the import dropped, since the command line would not use it. */
  unusedTurnProvider?: true;
  /** The settings of a command-line configuration the import left out because
   * this app cannot use them; absent where it left out none. */
  settingsLeftOut?: Array<ManagedSettingLeftOut>;
  /** On a pair import into a stored record, what that record kept because the
   * files state none this app can use; absent where it kept nothing. */
  kept?: ManagedKeptFromStored;
}

/** The grants the artifact's source held that the imported record does not, which is
 * what the operator has to take again here. */
function grantsMissingHere(
  heldGrants: Array<ManagedPlatformGrant>,
  record: ManagedExchangeRecord,
): Array<ManagedPlatformGrant> {
  const held: Record<ManagedPlatformGrant, boolean> = {
    "working-folder": record.workingDirectoryHandle !== undefined,
  };
  return heldGrants.filter((grant) => !held[grant]);
}

/**
 * Import an artifact's bytes as a managed exchange. Parses and reconstructs through
 * the artifact module's trust boundary (throwing on a malformed or tampered file
 * before any write), then reconciles it per exchange: refuses a stored record
 * holding its secret; stops to ask where stored records have the artifact's
 * agreed terms and side, unless `options.into` chooses one to replace or
 * `options.besideIds` names them all; otherwise installs a fresh record and
 * marks it imported and backed up as of the import instant. A replace marks the
 * record in its own write ({@link replaceManagedExchangeFromImport}). Returns
 * the installed or replaced record, with the grants it does not hold that its
 * source did, and why the accounting of disclosures was not restored where it was
 * not.
 *
 * The import mark on a fresh install is best-effort after the install succeeds: a
 * valid record is already durable, so a failed marker write must not report the
 * import failed (a retry would then duplicate the record). The exchange simply reads
 * "backup needed" and holds no restore evidence until the next export -- the same
 * bookkeeping-after-durable-write discipline the run path follows.
 *
 * @throws {UsageError} if the bytes are not parseable JSON or the embedded document
 *   is not parseable YAML.
 * @throws {ManagedImportAlreadyHeldError} if a stored record holds the artifact's
 *   secret; nothing is written.
 * @throws {ManagedImportLiveCopyError} if a stored record not in `besideIds` has
 *   the artifact's agreed terms and side, and `into` chose none, or chose one
 *   whose saved sign-in changed after the question; nothing is written.
 * @throws {ManagedImportChosenCopyError} if the record `into` names can no
 *   longer take the backup; nothing is written.
 * @throws {ZodError} if the artifact or the reconstructed record is invalid, or the
 *   install or replace itself fails.
 */
export async function importManagedExchange(
  source: string,
  deps: ManagedImportDeps = defaultDeps,
  options: ManagedBackupImportOptions = {},
): Promise<ManagedImportResult> {
  const {
    record: reconstructed,
    heldGrants,
    accounting: imported,
  } = importManagedExchangeArtifact(source);
  const { accounting, notRestored } = accountingToStore(imported);
  const at = deps.now().toISOString();
  const askAbout = async (copies: ReadonlyArray<ManagedStoredCopy>) =>
    new ManagedImportLiveCopyError(
      await describedCopies(copies, reconstructed, deps.describeCopies),
    );
  const reconciled = await deps.reconcile(reconstructed, options);
  if (reconciled.kind === "held")
    throw new ManagedImportAlreadyHeldError(
      reconciled.label,
      reconciled.stateUnreadable === true,
    );
  if (reconciled.kind === "live-copy") throw await askAbout(reconciled.copies);
  if (reconciled.kind === "chosen-copy-changed")
    throw new ManagedImportChosenCopyError("changed");
  if (reconciled.kind === "replace") {
    const replaced = await replacedOrRefuse(
      deps.replace,
      async () => {
        const again = await deps.reconcile(reconstructed);
        return again.kind === "live-copy"
          ? await askAbout(again.copies)
          : undefined;
      },
      reconciled,
      at,
      reconstructed,
      "backup",
      accounting,
    );
    const cause = replaced.accountingNotMerged
      ? "stored-unreadable"
      : notRestored;
    return {
      record: replaced.record,
      missingGrants: grantsMissingHere(heldGrants, replaced.record),
      ...(cause !== undefined ? { accountingNotRestored: cause } : {}),
    };
  }
  const installed = await deps.install(reconstructed, "backup", accounting);
  try {
    await deps.markImported(installed.id, at);
  } catch {
    // Best-effort: the record is durable; a failed marker only shows "backup
    // needed" and holds no restore evidence, and reporting failure here would
    // duplicate on retry.
  }
  return {
    record: installed,
    missingGrants: grantsMissingHere(heldGrants, installed),
    ...(notRestored !== undefined
      ? { accountingNotRestored: notRestored }
      : {}),
  };
}

/** Upper bound, in bytes, on a file chosen alone: the picker in
 * `SavedExchanges.tsx` refuses a file above this cap before reading it. It is the
 * larger of the two legs' bounds, and {@link managedImportFileKind} holds a file
 * that is not a backup to the configuration's own. */
export const MAX_IMPORT_FILE_BYTES = Math.max(
  MAX_ARTIFACT_IMPORT_BYTES,
  MAX_CONFIGURATION_IMPORT_BYTES,
);

/**
 * Which of the two files an import was given, decided on what the bytes hold.
 * The backup artifact is a JSON document tagged with an `artifactVersion`; a
 * command-line configuration is the YAML the CLI loads, which has no such
 * field. The probe reads the bytes as JSON, which every backup is and which
 * parses a large one at a cost the YAML parser does not, and otherwise as YAML,
 * up to the configuration's own bound. Each leg then parses the file again
 * through its own trust boundary, so no leg validates what another decoded.
 *
 * Bytes that parse as neither are the backup leg's: its refusal is the one that
 * tells an operator to check the file they chose, and a file this app never
 * wrote has no version story to tell them.
 */
export function managedImportFileKind(
  source: string,
): "backup" | "command-line-configuration" {
  const probed = probeImportFile(source);
  return probed === "unparseable" ? "backup" : probed;
}

/** What the bytes hold, keeping apart the bytes that parse as neither file:
 * the import control hands those to the backup leg, and the pair import to the
 * configuration's own refusal. */
function probeImportFile(
  source: string,
): "backup" | "command-line-configuration" | "unparseable" {
  if (taggedAsBackup(source, parseSensitiveJson)) return "backup";
  if (source.length > MAX_CONFIGURATION_IMPORT_BYTES) return "unparseable";
  const tagged = taggedAsBackup(source, parseSensitiveYaml);
  if (tagged === undefined) return "unparseable";
  return tagged ? "backup" : "command-line-configuration";
}

/** Whether `parse` reads `source` as a document tagged as a backup, or
 * `undefined` where it does not parse. */
function taggedAsBackup(
  source: string,
  parse: typeof parseSensitiveJson,
): boolean | undefined {
  let probed: unknown;
  try {
    probed = parse(source, "managed exchange import");
  } catch {
    return undefined;
  }
  return (
    typeof probed === "object" && probed !== null && "artifactVersion" in probed
  );
}

/**
 * Raised when the pair import is given the app's own backup file as its
 * configuration. A backup is imported on its own, so a file tagged as one is
 * refused on that tag and nothing is written.
 */
export class ManagedImportBackupNotConfigurationError extends Error {
  constructor() {
    super(
      "this file is a managed-exchange backup, which the pair import does not take as its configuration",
    );
    this.name = "ManagedImportBackupNotConfigurationError";
  }
}

/**
 * Import a file the operator chose, whichever of the two it is: the app's own
 * backup artifact ({@link importManagedExchange}), or a command-line
 * `alcove.yaml` installed as a configuration-only record
 * ({@link readManagedCommandLineConfigurationImport}). Nothing is written on a
 * refusal by either leg.
 *
 * A configuration import always installs a fresh record. It holds no secret to
 * reconcile against a stored one, and it installs nothing runnable, so it never
 * stands beside a stored record as a second live copy.
 *
 * @throws {UsageError} if the bytes parse as neither file.
 * @throws {ManagedConfigurationRefusedError} if a configuration fails the
 *   exchange-file schema, or is one this app cannot hold.
 * @throws Every refusal {@link importManagedExchange} raises, on the backup leg;
 *   `options` reaches that leg alone.
 * @throws {ZodError} if the backup file fails its schema, or the install does.
 */
export async function importManagedExchangeFile(
  source: string,
  deps: ManagedImportDeps = defaultDeps,
  options: ManagedBackupImportOptions = {},
): Promise<ManagedImportResult> {
  if (managedImportFileKind(source) === "backup")
    return importManagedExchange(source, deps, options);
  return installConfiguration(source, deps);
}

/** Read a configuration and install it as a fresh configuration-only record. */
async function installConfiguration(
  source: string,
  deps: Pick<ManagedImportDeps, "install">,
): Promise<ManagedImportResult> {
  const { record: read, settingsLeftOut } =
    readManagedCommandLineConfigurationImport(source);
  const record = await deps.install(read, "command-line");
  return {
    record,
    missingGrants: [],
    ...(settingsLeftOut.length > 0 ? { settingsLeftOut } : {}),
  };
}

/**
 * Raised when a pair import stops to ask: no stored record holds the key
 * file's secret, but one or more -- holding a configuration only, or running
 * here with another secret -- have its agreed terms and side, so one may be its
 * exchange. Nothing is written. The operator's answer comes back as `into`
 * (take the pair into one of `copies`) or `besideIds` (install it as a new
 * record beside them).
 */
export class ManagedImportStoredCopyError extends Error {
  /** The stored records the pair may belong to, each with its label (empty
   * when the operator named nothing) and what it holds. */
  readonly copies: ReadonlyArray<ManagedStoredCopy>;

  constructor(copies: ReadonlyArray<ManagedStoredCopy>) {
    super(
      "a stored managed exchange with these files' terms and side may be theirs, so the import waits for confirmation",
    );
    this.name = "ManagedImportStoredCopyError";
    this.copies = copies;
  }
}

/** The platform boundaries a command-line pair import drives, injected so the
 * flow is testable. */
export interface ManagedPairImportDeps {
  /** Reconcile the pair's record against the store
   * ({@link reconcileManagedCommandLinePair}). */
  reconcile: (
    imported: RunnableManagedExchangeRecord,
    at: string,
    options?: ManagedPairImportOptions,
  ) => Promise<ManagedPairReconcileOutcome>;
  /** Replace the runnable record the operator chose. */
  replace: ManagedReplace;
  /** Install the pair's record as a new managed exchange. */
  install: ManagedInstall;
  /** Stamp the installed record's import marker as of `at`, and no backup
   * marker. */
  markImported: (id: string, at: string) => Promise<void>;
  /** The moment of the import. */
  now: () => Date;
  /** As {@link ManagedImportDeps.describeCopies}. */
  describeCopies?: ManagedDescribeCopies;
  /** Read this browser's signing identity stored under a fingerprint,
   * checked against its certificate; `getSigningIdentity` where absent. */
  readSigningIdentity?: (
    fingerprint: string,
  ) => Promise<BrowserSigningIdentity | undefined>;
}

/** The default boundaries: reconcile and install through the store, mark
 * through the sibling store, and read the wall clock. */
const defaultPairDeps: ManagedPairImportDeps = {
  reconcile: reconcileManagedCommandLinePair,
  replace: replaceManagedExchangeFromImport,
  install: defaultDeps.install,
  markImported: markManagedExchangeKeyImported,
  now: () => new Date(),
  describeCopies: describeStoredCopies,
  readSigningIdentity: getSigningIdentity,
};

/** The operator's answers a command-line pair import runs with. */
export interface ManagedPairImportAnswers extends ManagedPairImportOptions {
  /** The certificate fingerprint of the browser signing identity the
   * operator chose for a configuration that signs with a certificate. */
  signingIdentity?: string;
  /** The SFTP relay and side the operator gave for a configuration that runs
   * over SFTP. */
  sftp?: ManagedPairSftpAnswer;
}

/** The refusal of a chosen identity this browser cannot sign with. */
const CHOSEN_IDENTITY_UNUSABLE =
  "The signing key you chose is no longer in this browser, or its " +
  "saved key cannot be used. Import the files again and load its signing key " +
  "file.";

/**
 * The identity stored under `fingerprint`, read through `read`, which checks
 * the stored key against its certificate.
 *
 * @throws {ManagedPairSigningRefusedError} where none is stored there, or
 *   the stored one fails its check.
 */
async function chosenSigner(
  fingerprint: string,
  read: NonNullable<ManagedPairImportDeps["readSigningIdentity"]>,
): Promise<ManagedPairSigner> {
  let identity: BrowserSigningIdentity | undefined;
  try {
    identity = await read(fingerprint);
  } catch {
    throw new ManagedPairSigningRefusedError(CHOSEN_IDENTITY_UNUSABLE);
  }
  if (identity?.fingerprint !== fingerprint)
    throw new ManagedPairSigningRefusedError(CHOSEN_IDENTITY_UNUSABLE);
  return { fingerprint, name: identity.name };
}

/**
 * Import a command-line `alcove.yaml` and the `.alcove.key` beside it as a
 * runnable managed exchange. Both files are read in full before the store is
 * reached ({@link readManagedCommandLinePairImport}), so a refusal of either
 * writes nothing. The record is then reconciled on the backup import's rule
 * -- a stored record holding the same secret is the same exchange -- and:
 *
 * - a stored record holding the same secret refuses
 *   ({@link ManagedImportAlreadyHeldError});
 * - with no match, stored records that have its agreed terms and side, other
 *   than those `options.besideIds` names, stop the import to ask
 *   ({@link ManagedImportStoredCopyError}). `options.into` completes the
 *   configuration-only record the operator chose in place, or replaces the
 *   runnable one under its run lock ({@link replaceManagedExchangeFromImport});
 * - otherwise the record installs fresh and its import marker is stamped,
 *   best-effort after the durable install as on the backup leg. No backup
 *   marker is stamped: the pair is not the app's backup file.
 *
 * The secret lands in the record's `sharedSecret` alone, the field every
 * runnable record keeps it in; no refusal here states any byte of the key
 * file. A landed import returns the settings it left out, the names of the
 * key-file fields it did not read, and what a stored record kept, for the
 * notice to name.
 *
 * A configuration that signs with a certificate imports only with
 * `options.signingIdentity`, the browser identity the operator chose, read
 * through `deps.readSigningIdentity` before anything is written.
 *
 * @throws {ManagedImportBackupNotConfigurationError} if the configuration file
 *   is the app's backup; nothing is written.
 * @throws {UsageError} if the configuration is not parseable YAML.
 * @throws {ManagedConfigurationRefusedError} if the configuration is refused.
 * @throws {ManagedKeyFileRefusedError} if the key file is refused.
 * @throws {ManagedImportSigningIdentityNeededError} if the configuration signs
 *   with a certificate and no identity was chosen.
 * @throws {ManagedImportSftpRelayNeededError} if the configuration runs over
 *   SFTP and `options.sftp` gives no relay and side.
 * @throws {ManagedPairSigningRefusedError} if the chosen identity signs as
 *   another party or cannot be read.
 * @throws {ManagedImportAlreadyHeldError} if a stored record holds the key
 *   file's secret.
 * @throws {ManagedImportStoredCopyError} if the import stops to ask, or asks
 *   again since the chosen record's saved sign-in changed after the question.
 * @throws {ManagedImportChosenCopyError} if the record `options.into` names
 *   can no longer take the pair.
 * @throws {ZodError} if the record, the completion, the replace, or the
 *   install is invalid.
 */
export async function importManagedCommandLinePair(
  configurationSource: string,
  keySource: string,
  deps: ManagedPairImportDeps = defaultPairDeps,
  options: ManagedPairImportAnswers = {},
): Promise<ManagedImportResult> {
  if (probeImportFile(configurationSource) === "backup")
    throw new ManagedImportBackupNotConfigurationError();
  const signer =
    options.signingIdentity === undefined
      ? undefined
      : await chosenSigner(
          options.signingIdentity,
          deps.readSigningIdentity ?? getSigningIdentity,
        );
  const {
    record: imported,
    unreadKeyFileFields,
    unusedTurnProvider,
    settingsLeftOut,
  } = readManagedCommandLinePairImport(
    configurationSource,
    keySource,
    signer,
    options.sftp,
  );
  const landed = (record: ManagedExchangeRecord): ManagedImportResult => {
    const kept = managedKeptFromStored(imported, record);
    return {
      record,
      missingGrants: [],
      ...(unreadKeyFileFields.length > 0 ? { unreadKeyFileFields } : {}),
      ...(unusedTurnProvider ? { unusedTurnProvider } : {}),
      ...(settingsLeftOut.length > 0 ? { settingsLeftOut } : {}),
      ...(kept !== undefined ? { kept } : {}),
    };
  };
  const at = deps.now().toISOString();
  const askAbout = async (copies: ReadonlyArray<ManagedStoredCopy>) =>
    new ManagedImportStoredCopyError(
      await describedCopies(copies, imported, deps.describeCopies),
    );
  const reconciled = await deps.reconcile(imported, at, options);
  if (reconciled.kind === "completed") return landed(reconciled.record);
  if (reconciled.kind === "replace") {
    const replaced = await replacedOrRefuse(
      deps.replace,
      async () => {
        const again = await deps.reconcile(imported, at);
        return again.kind === "stored-copy"
          ? await askAbout(again.copies)
          : undefined;
      },
      reconciled,
      at,
      imported,
      "command-line",
    );
    return landed(replaced.record);
  }
  if (reconciled.kind === "stored-copy")
    throw await askAbout(reconciled.copies);
  if (reconciled.kind === "chosen-copy-changed")
    throw new ManagedImportChosenCopyError("changed");
  if (reconciled.kind === "held")
    throw new ManagedImportAlreadyHeldError(
      reconciled.label,
      reconciled.stateUnreadable === true,
    );
  const installed = await deps.install(imported, "command-line");
  try {
    await deps.markImported(installed.id, at);
  } catch {
    // Best-effort, as on the backup leg: the record is durable, and reporting
    // failure here would install a duplicate on retry.
  }
  return landed(installed);
}

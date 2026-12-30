/**
 * What a landed import tells the operator it did not bring: the exchange's
 * accounting of disclosures, where the backup's could not be restored, and the
 * device-local grant no file holds: the working folder the exchange reads its input from and writes a
 * scheduled run's results into (see docs/MANAGED_EXCHANGE.md, "Eviction recovery
 * is the import flow").
 *
 * The grant is not in the artifact -- a File System Access handle belongs to the
 * browser profile that took it -- so a restored exchange holds none until the
 * operator takes it again. Left unsaid, what reports it is a scheduled run, which
 * cannot read its input a whole window after the import that lost the folder. It
 * is stated at the import instead, where the operator is standing and a click away
 * from the picker.
 *
 * Only a grant the source record actually held is named. A record that never had a
 * folder grant has nothing for the operator to take again, and an exchange that ran
 * on a browser with no File System Access API had no handle to lose.
 */

import type { ManagedAccountingNotRestored } from "@psi/managed/managedExchangeImport";
import type { ManagedPlatformGrant } from "@psi/managed/managedExchangeArtifact";

/** What the import notice says: a heading, what this browser does not have, and one
 * line per grant saying what a run with nobody present does without it. */
export interface ManagedImportGrantNotice {
  /** The heading the notice is shown under. */
  title: string;
  /** What this browser does not have, and what to do about it. */
  lead: string;
  /** One line per missing grant, in the order the grants were given; on a
   * pair import, the line naming the settings kept without a control. */
  consequences: Array<string>;
}

/** How each grant is named to the operator. */
const GRANT_NAME: Record<ManagedPlatformGrant, string> = {
  "working-folder": "folder",
};

/** What a run with nobody present does without each grant. */
const GRANT_CONSEQUENCE: Record<ManagedPlatformGrant, string> = {
  "working-folder":
    "Without its folder, a run that happens with nobody present cannot read its input and stops.",
};

/**
 * The notice for the grants an import did not bring, or `undefined` when it brought
 * everything its source had -- a revive in place, which keeps the record's own
 * handles, and an import of an exchange that held none.
 */
export function managedImportGrantNotice(
  missingGrants: ReadonlyArray<ManagedPlatformGrant>,
): ManagedImportGrantNotice | undefined {
  if (missingGrants.length === 0) return undefined;
  const names = missingGrants.map((grant) => GRANT_NAME[grant]);
  const named = names.join(" and the ");
  const them = missingGrants.length === 1 ? "it" : "them";
  return {
    title: `Choose this exchange's ${named} again`,
    lead: `This browser does not have the ${named} this exchange used. Open the exchange to choose ${them} now.`,
    consequences: missingGrants.map((grant) => GRANT_CONSEQUENCE[grant]),
  };
}

/** What became of the history, by why it was not restored. */
const ACCOUNTING_NOT_RESTORED: Record<ManagedAccountingNotRestored, string> = {
  unreadable:
    "The backup's accounting of disclosures could not be read, because it is damaged or from a newer version of this app, so it was not restored. Keep the backup file: nothing else may hold those records.",
  "left-out":
    "The backup was made without its accounting of disclosures, which was too large for the file. If the exchange is still in the browser that made the backup, export the accounting there as CSV.",
  "stored-unreadable":
    "The saved copy's accounting of disclosures cannot be read, so the backup's records were not added to it. Keep the backup file: nothing else may hold those records. The exchange's page says what to do about the accounting that cannot be read.",
};

/**
 * The notice a landed backup import stops with, or `undefined` where it brought
 * everything its source had: the accounting of disclosures it did not restore,
 * the grants to take again, or both.
 */
export function managedBackupImportedNotice(
  missingGrants: ReadonlyArray<ManagedPlatformGrant>,
  accountingNotRestored: ManagedAccountingNotRestored | undefined,
): ManagedImportGrantNotice | undefined {
  const grants = managedImportGrantNotice(missingGrants);
  if (accountingNotRestored === undefined) return grants;
  const history = ACCOUNTING_NOT_RESTORED[accountingNotRestored];
  if (grants !== undefined)
    return { ...grants, consequences: [...grants.consequences, history] };
  return {
    title: "The accounting of disclosures was not restored",
    lead: `The exchange was imported. ${history}`,
    consequences: [],
  };
}

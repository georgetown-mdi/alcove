import { CopyableCode } from "@components/CopyableCode";
import styles from "@styles/app.module.css";

import { WorkingFolderCommandLines } from "./WorkingFolderCommandLines";

import type { IdentityCommand } from "@psi/receiptsModel";

/**
 * A command on the signing identity: one PowerShell line where it is for an
 * installed Alcove on Windows, else the image's command for each shell
 * ({@link WorkingFolderCommandLines}).
 */
export function IdentityCommandLines({
  command,
  ariaLabel,
}: {
  command: IdentityCommand;
  ariaLabel: string;
}) {
  if (!("installedCommand" in command))
    return (
      <WorkingFolderCommandLines command={command} ariaLabel={ariaLabel} />
    );
  return (
    <div>
      <p className={styles.small}>In PowerShell, from your working folder:</p>
      <CopyableCode code={command.installedCommand} ariaLabel={ariaLabel} />
    </div>
  );
}

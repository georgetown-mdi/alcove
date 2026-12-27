import {
  IDENTITY_NAME_ARGUMENT,
  WINDOWS_SECRETS_FOLDER_PLACEHOLDER,
} from "@alcove/printed-run-commands/dockerRunCommand";

import { CopyableCode } from "@components/CopyableCode";
import { pastedTextEscapingNoteFor } from "@recurring/scheduledRunCommand";
import styles from "@styles/app.module.css";

import { WorkingFolderCommandLines } from "./WorkingFolderCommandLines";

import type { OneOffCommand } from "@psi/oneOffCommand";

/**
 * A command to run once: one line where it is for an installed Alcove, with
 * how to fill in the secrets folder and the name where it holds either, else
 * the image's command for each shell ({@link WorkingFolderCommandLines}).
 */
export function OneOffCommandLines({
  command,
  ariaLabel,
}: {
  command: OneOffCommand;
  ariaLabel: string;
}) {
  if (!("installedCommand" in command))
    return (
      <WorkingFolderCommandLines command={command} ariaLabel={ariaLabel} />
    );
  const namesSecretsFolder = command.installedCommand.includes(
    WINDOWS_SECRETS_FOLDER_PLACEHOLDER,
  );
  const holdsPlaceholder =
    namesSecretsFolder ||
    command.installedCommand.includes(IDENTITY_NAME_ARGUMENT);
  return (
    <div>
      <p className={styles.small}>
        {command.powerShell ? "In PowerShell, from" : "From"} your working
        folder:
      </p>
      <CopyableCode code={command.installedCommand} ariaLabel={ariaLabel} />
      {holdsPlaceholder && (
        <p className={styles.small}>
          {namesSecretsFolder && (
            <>
              Put your secrets folder&apos;s path in place of{" "}
              <span className={styles.mono}>
                {WINDOWS_SECRETS_FOLDER_PLACEHOLDER}
              </span>
              .{" "}
            </>
          )}
          {pastedTextEscapingNoteFor(command.powerShell)}
        </p>
      )}
    </div>
  );
}

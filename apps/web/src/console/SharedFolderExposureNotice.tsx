import { Alert, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";

import { CopyableCode } from "@components/CopyableCode";
import styles from "@styles/app.module.css";

import {
  OPENED_SHARED_FOLDER_EXPOSURE_NOTICE,
  SHARED_FOLDER_EXPOSURE_NOTICE,
  SHARED_FOLDER_MOUNT_FLAGS,
  SHARED_FOLDER_MOUNT_HINT,
  sharedFolderExposure,
  windowsSharedFolderExposureNotice,
} from "./filedropRendezvousChoice";

import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { ReactNode } from "react";

/** The warning frame both shared-folder notices share. */
function ExposureAlert({ children }: { children: ReactNode }) {
  return (
    <Alert
      role="note"
      color="warn"
      icon={<IconAlertTriangle aria-hidden />}
      title="The shared folder holds your own files"
      classNames={{ body: styles.wrapLongText }}
      mt="md"
    >
      <Stack gap="xs">{children}</Stack>
    </Alert>
  );
}

/**
 * The warning shown beside the shared-directory transport on a console whose
 * shared folder is also its working folder ({@link sharedFolderExposure}): what
 * the partner's sync copies out, and the docker flags for a separate mount or,
 * on Windows, the setting that names a separate folder.
 * Where this seat mints an invitation it also states the folder name that
 * invitation gives the partner. Nothing renders on any other layout.
 */
export function SharedFolderExposureNotice({
  rendezvous,
  mintsInvitation,
}: {
  rendezvous: JobRendezvousConfig | undefined;
  mintsInvitation: boolean;
}) {
  const exposure = sharedFolderExposure(rendezvous);
  if (exposure === undefined) return null;
  return (
    <ExposureAlert>
      {rendezvous?.onWindows === true ? (
        <Text size="sm">
          {windowsSharedFolderExposureNotice(rendezvous.split === true)}
        </Text>
      ) : (
        <>
          <Text size="sm">{SHARED_FOLDER_EXPOSURE_NOTICE}</Text>
          <CopyableCode
            code={SHARED_FOLDER_MOUNT_FLAGS}
            ariaLabel="the shared-folder mount flags"
          />
          <Text size="sm">{SHARED_FOLDER_MOUNT_HINT}</Text>
        </>
      )}
      {mintsInvitation && exposure.folderName !== undefined && (
        <Text size="sm">
          As this console is started now, it calls the shared folder{" "}
          <span className={styles.mono}>{exposure.folderName}</span>, and that
          is the name an invitation from it gives your partner.
        </Text>
      )}
    </ExposureAlert>
  );
}

/**
 * The same warning for a run of an opened alcove.yaml, which uses the shared
 * folders the file names: shown where the console judged one of them to be
 * or hold the working folder. Nothing renders otherwise.
 */
export function OpenedSharedFolderExposureNotice({
  holdsWorkingFolder,
}: {
  holdsWorkingFolder: boolean;
}) {
  if (!holdsWorkingFolder) return null;
  return (
    <ExposureAlert>
      <Text size="sm">{OPENED_SHARED_FOLDER_EXPOSURE_NOTICE}</Text>
    </ExposureAlert>
  );
}

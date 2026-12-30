import { Alert } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import {
  consoleSharedFolder,
  consoleSharedFolderPair,
} from "@psi/sharedFolderWords";
import styles from "@styles/app.module.css";

import { SharedFolderExposureNotice } from "./SharedFolderExposureNotice";

import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";

/**
 * Asks the operator accepting a file-drop invitation to confirm the shared
 * folder with their partner, and warns where the folders mounted here are not
 * the kind the invitation names or the shared folder is the working folder.
 *
 * It names the folder mounted here, not the invitation's locator: that value is
 * the folder's name only where the inviting console could name the folder, and
 * that console's mount segment where it could not, and this side cannot tell
 * the two apart.
 */
export function SharedFolderConfirmation({
  rendezvous,
  foldersMismatch,
}: {
  rendezvous: JobRendezvousConfig | undefined;
  /** What differs between the folders mounted here and the ones the invitation
   * names (`acceptFoldersMismatch`). */
  foldersMismatch: { title: string; message: string } | undefined;
}) {
  return (
    <>
      <Alert
        role="note"
        color="info"
        icon={<IconAlertCircle aria-hidden />}
        title={
          rendezvous?.split === true
            ? "Confirm the shared folders"
            : "Confirm the shared folder"
        }
        mt="md"
      >
        {/* A split rendezvous has no single folder to agree on: the two
            differ, and this seat's inbound leg is the partner's outbound
            one, so the confirmation names both legs with their direction.
            Both names or neither, for the reason the accept kit gives:
            naming one folder of a two-folder rendezvous is treated as
            though the other did not exist. */}
        {rendezvous?.split === true ? (
          <>
            This exchange runs through{" "}
            {consoleSharedFolderPair(rendezvous.onWindows === true)}: it reads
            your partner&apos;s files out of one and writes yours into the
            other.{" "}
            {rendezvous.folderName !== undefined &&
            rendezvous.outboundFolderName !== undefined ? (
              <>
                You read from{" "}
                <span className={styles.mono}>{rendezvous.folderName}</span> and
                write to{" "}
                <span className={styles.mono}>
                  {rendezvous.outboundFolderName}
                </span>
                .{" "}
              </>
            ) : null}
            Check with your partner that they are using the same two folders,
            the other way round.
          </>
        ) : (
          <>
            {rendezvous?.folderName === undefined ? (
              <>This exchange runs through </>
            ) : (
              <>
                This exchange runs through{" "}
                <span className={styles.mono}>{rendezvous.folderName}</span>
                ,{" "}
              </>
            )}
            {consoleSharedFolder(rendezvous?.onWindows === true)}. Check with
            your partner that you are both using the same shared folder.
          </>
        )}
      </Alert>
      {foldersMismatch !== undefined && (
        <Alert
          role="note"
          color="warn"
          icon={<IconAlertCircle aria-hidden />}
          title={foldersMismatch.title}
          mt="md"
        >
          {foldersMismatch.message}
        </Alert>
      )}
      <SharedFolderExposureNotice
        rendezvous={rendezvous}
        mintsInvitation={false}
      />
    </>
  );
}

import { useId } from "react";

import { Button, Text } from "@mantine/core";

import styles from "@styles/app.module.css";

import {
  INVITATION_FILE_DOWNLOAD_LABEL,
  INVITATION_FILE_SECRET_NOTE,
  downloadInvitationFile,
} from "./invitationFile";

/**
 * The invitation as a file, beside its link and text: a labelled action that
 * saves `invitation`, the link where the screen offers one and the text
 * otherwise ({@link downloadInvitationFile}), with the note that the file
 * holds the invitation's one-time secret.
 */
export function InvitationFileDownload({ invitation }: { invitation: string }) {
  const noteId = useId();
  return (
    <div className={styles.copyRow}>
      <span className={styles.copyLabel}>Invitation as a file</span>
      <div>
        <Button
          variant="default"
          aria-describedby={noteId}
          onClick={() => downloadInvitationFile(invitation)}
        >
          {INVITATION_FILE_DOWNLOAD_LABEL}
        </Button>
        <Text id={noteId} size="sm" mt={4}>
          {INVITATION_FILE_SECRET_NOTE}
        </Text>
      </div>
    </div>
  );
}

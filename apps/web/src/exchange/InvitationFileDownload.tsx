import { Button } from "@mantine/core";

import styles from "@styles/app.module.css";

import {
  INVITATION_FILE_DOWNLOAD_LABEL,
  downloadInvitationFile,
} from "./invitationFile";

/**
 * The invitation as a file, beside its link and text: a labelled action that
 * saves `invitation`, the link where the screen offers one and the text
 * otherwise ({@link downloadInvitationFile}).
 */
export function InvitationFileDownload({ invitation }: { invitation: string }) {
  return (
    <div className={styles.copyRow}>
      <span className={styles.copyLabel}>Invitation as a file</span>
      <div>
        <Button
          variant="default"
          onClick={() => downloadInvitationFile(invitation)}
        >
          {INVITATION_FILE_DOWNLOAD_LABEL}
        </Button>
      </div>
    </div>
  );
}

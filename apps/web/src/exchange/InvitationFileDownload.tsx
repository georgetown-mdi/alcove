import { useId } from "react";

import { Button, CopyButton, Group, Text, VisuallyHidden } from "@mantine/core";

import styles from "@styles/app.module.css";

import {
  INVITATION_FILE_DOWNLOAD_LABEL,
  INVITATION_FILE_SECRET_NOTE,
  downloadInvitationFile,
} from "./invitationFile";
import { useCopyStatus } from "./useCopyStatus";

/** The button that copies the invitation's link with nothing around it. */
export const COPY_LINK_ALONE_LABEL = "Copy the link alone";

/**
 * The invitation as a file, beside its link and text: a labelled action that
 * saves `invitation`, the link where the screen offers one and the text
 * otherwise ({@link downloadInvitationFile}), with `note`, which says that the
 * file holds the invitation's one-time secret.
 */
export function InvitationFileDownload({
  invitation,
  note = INVITATION_FILE_SECRET_NOTE,
}: {
  invitation: string;
  note?: string;
}) {
  const noteId = useId();
  return (
    <div className={styles.copyRow}>
      <span className={styles.copyLabel}>Invitation as a file</span>
      <div>
        <DownloadButton invitation={invitation} noteId={noteId} />
        <SecretNote id={noteId} note={note} />
      </div>
    </div>
  );
}

/**
 * The other ways to send an invitation under the message that leads them: its
 * link alone, and the link in a file, with the note that the file holds the
 * invitation's one-time secret. The copy button is hidden wherever
 * `navigator.clipboard` is undefined.
 */
export function InvitationLinkAndFile({ link }: { link: string }) {
  const noteId = useId();
  const { copyStatus, announceCopied } = useCopyStatus();
  return (
    <div className={styles.copyRow}>
      <Group gap="xs">
        {
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
          typeof navigator !== "undefined" && navigator.clipboard ? (
            <CopyButton value={link} timeout={1000}>
              {({ copied, copy }) => (
                <Button
                  variant="default"
                  onClick={() => {
                    copy();
                    announceCopied();
                  }}
                >
                  {copied ? "Link copied" : COPY_LINK_ALONE_LABEL}
                </Button>
              )}
            </CopyButton>
          ) : null
        }
        <DownloadButton invitation={link} noteId={noteId} />
      </Group>
      <VisuallyHidden role="status">{copyStatus}</VisuallyHidden>
      <SecretNote id={noteId} note={INVITATION_FILE_SECRET_NOTE} />
    </div>
  );
}

function DownloadButton({
  invitation,
  noteId,
}: {
  invitation: string;
  noteId: string;
}) {
  return (
    <Button
      variant="default"
      aria-describedby={noteId}
      onClick={() => downloadInvitationFile(invitation)}
    >
      {INVITATION_FILE_DOWNLOAD_LABEL}
    </Button>
  );
}

function SecretNote({ id, note }: { id: string; note: string }) {
  return (
    <Text id={id} size="sm" mt={4}>
      {note}
    </Text>
  );
}

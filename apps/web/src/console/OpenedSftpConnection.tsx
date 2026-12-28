import { useState } from "react";

import { Button, Group, Stack, Text } from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import styles from "@styles/app.module.css";

import {
  EDIT_CONNECTION_LABEL,
  openedServerChange,
} from "./sftpConnectionForm";
import {
  OPENED_SFTP_SERVER_EDITED_NOTE,
  OPENED_SFTP_SERVER_NOTE,
} from "./mountedConfiguration";
import { SftpAuthoringForm } from "./SftpAuthoringForm";
import { sftpConnectionLabel } from "./sftpConnectionChoice";
import { usePickerFocus } from "./stageFocus";

import type { DisclosedSftpServer } from "@alcove/console-job-api/disclosedConfiguration";
import type { ReactNode } from "react";
import type { SftpConnectionFormValues } from "./sftpConnectionForm";

/** An opened configuration's SFTP connection as the page edits it. */
export interface OpenedSftpEditing {
  /** The form the file filled in. */
  opened: SftpConnectionFormValues;
  /** The operator's edit of it, not yet saved; undefined where there is none. */
  edited: SftpConnectionFormValues | undefined;
  /** The sign-in method the file states. */
  fileMethod: DisclosedSftpServer["credentialMethod"];
  onEdit: (edited: SftpConnectionFormValues | undefined) => void;
}

/**
 * The SFTP server a run of an opened configuration connects to, with the form
 * that changes it. An edit is held on the page, like the review step's other
 * settings, until a save or a start writes it to `alcove.yaml`. `credentials`
 * is the prompt for a credential the run cannot read.
 */
export function OpenedSftpConnection({
  server,
  onWindows,
  editing,
  credentials,
}: {
  /** The server, the operator's edit included. */
  server: DisclosedSftpServer;
  /** Whether the console runs on Windows. */
  onWindows: boolean;
  /** Absent where the connection takes no edit. */
  editing?: OpenedSftpEditing;
  credentials?: ReactNode;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const { triggerRef } = usePickerFocus(formOpen);
  if (formOpen && editing !== undefined)
    return (
      <SftpAuthoringForm
        initial={editing.edited ?? editing.opened}
        isEdit={false}
        onWindows={onWindows}
        openedFile={{
          kept: { method: editing.fileMethod },
          onUse: (values) => {
            setFormOpen(false);
            editing.onEdit(
              openedServerChange(editing.opened, values) === undefined
                ? undefined
                : values,
            );
          },
        }}
        onCancel={() => setFormOpen(false)}
      />
    );
  const edited = editing?.edited !== undefined;
  return (
    <Stack gap="xs" mt="xs">
      <Text size="sm">
        Connects to{" "}
        <span className={styles.mono}>
          {sanitizeForDisplay(sftpConnectionLabel(server))}
        </span>
        {server.username !== undefined && (
          <>
            {" "}
            as{" "}
            <span className={styles.mono}>
              {sanitizeForDisplay(server.username)}
            </span>
          </>
        )}
        {server.credentialMethod !== undefined &&
          (server.credentialMethod === "password"
            ? ", signing in with a password"
            : ", signing in with a private key")}
        .
      </Text>
      <Text size="sm" c="dimmed">
        {edited ? OPENED_SFTP_SERVER_EDITED_NOTE : OPENED_SFTP_SERVER_NOTE}
      </Text>
      {editing !== undefined && (
        <Group gap="sm">
          <Button
            ref={triggerRef}
            size="xs"
            variant="default"
            onClick={() => setFormOpen(true)}
          >
            {EDIT_CONNECTION_LABEL}
          </Button>
          {edited && (
            <Button
              size="xs"
              variant="subtle"
              onClick={() => editing.onEdit(undefined)}
            >
              Undo connection changes
            </Button>
          )}
        </Group>
      )}
      {credentials}
    </Stack>
  );
}

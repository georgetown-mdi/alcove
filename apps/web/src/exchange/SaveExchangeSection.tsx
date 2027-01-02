import { useEffect, useId, useRef, useState } from "react";

import {
  Alert,
  Button,
  Group,
  Stack,
  TextInput,
  VisuallyHidden,
} from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import { dateTimeLabel } from "@psi/formatting";

import {
  SftpFolderField,
  SftpOwnFolderField,
  SftpPortField,
  SftpServerAddressField,
  SftpServerFingerprintField,
  SftpUsernameField,
} from "@components/SftpServerFields";
import { BusyButton } from "@components/BusyButton";
import { CopyableCode } from "@components/CopyableCode";
import { ErrorAfterLeavingField } from "@components/ErrorAfterLeavingField";
import { SpokenAlert } from "@components/SpokenAlert";
import styles from "@styles/app.module.css";

import {
  INVITATION_FILE_NAME,
  INVITATION_FILE_READ_BY_RUN_NOTE,
} from "./invitationFile";
import {
  credentialAlertCopy,
  saveCapabilityCopy,
  saveClosingCopy,
  saveExchangeError,
  saveFieldsPasted,
  saveLeadCopy,
  saveRetainsFiles,
  savedRunCommands,
} from "./saveExchangeModel";
import { CopyRow } from "./RunSurface";
import { InvitationFileDownload } from "./InvitationFileDownload";
import { SharedFolderPartnerNote } from "./SharedFolderPartnerNote";
import { StepNotice } from "./StepNotice";

import type { CliTransport, SaveExchangeFields } from "./saveExchangeModel";
import type { AlertContent } from "@components/csvIntake";
import type { GeneratedInvitation } from "@psi/invitation";

/** The saved artifacts a CLI transport produces together: the minted invitation
 * (whose code the copy row shows and whose creation dates the file) and the
 * download filename, with the fields they were made from. Held as one object so
 * a re-save replaces them atomically -- an old code can never linger beside a
 * new file, nor a command name a folder the file does not. */
export interface SavedExchange {
  invitation: GeneratedInvitation;
  fileName: string;
  fields: SaveExchangeFields;
}

/**
 * The save-exchange-file surface a command-line transport routes Create to. The
 * operator authors the locator, presses Save, and the handler mints the
 * invitation code and the CLI config YAML together and triggers the download.
 * Before a save the surface shows the fields and the Save button. After one they
 * close to a line with Change, above {@link SavedExchangeSteps}; Change opens
 * them again with their values, and the next save closes them. The linkage terms
 * are sealed exactly as the browser path seals them, so this surface authors
 * WHERE the exchange runs and nothing about WHAT is disclosed.
 */
export function SaveExchangeSection({
  transport,
  notice,
  fields,
  saved,
  saving,
  alert,
  onFields,
  onSave,
  onBack,
}: {
  transport: CliTransport;
  /** What the step says first. */
  notice?: string | undefined;
  fields: SaveExchangeFields;
  saved: SavedExchange | undefined;
  saving: boolean;
  alert: AlertContent | undefined;
  onFields: (fields: SaveExchangeFields) => void;
  onSave: () => void;
  onBack: () => void;
}) {
  const error = saveExchangeError(transport, fields);
  const heldReasonId = useId();
  const separateFolders = fields.outboundDirectory !== undefined;
  const formRef = useRef<HTMLDivElement>(null);
  // The save whose fields Change opened: the next save is another object, which
  // closes them.
  const [changed, setChanged] = useState<SavedExchange>();
  const changing = saved !== undefined && changed === saved;
  const formOpen = saved === undefined || changing;
  useEffect(() => {
    if (changing) formRef.current?.querySelector("input")?.focus();
  }, [changing]);
  const update = (change: Partial<SaveExchangeFields>): void =>
    onFields({ ...fields, ...change });
  return (
    <>
      <button type="button" className={styles.backlink} onClick={onBack}>
        {"←"} Back to Review &amp; create
      </button>
      <h1 tabIndex={-1}>Save your exchange file</h1>
      <StepNotice notice={notice} />
      <p>{saveLeadCopy(transport)}</p>

      {formOpen ? (
        <div ref={formRef}>
          {transport === "sftp" ? (
            <Stack gap="md" mt="md">
              <SftpServerAddressField
                required
                value={fields.host}
                error={error?.field === "host" ? error.message : undefined}
                liveError
                onChange={(host) => update({ host })}
                onPastedAddress={(pasted) =>
                  onFields(saveFieldsPasted(fields, pasted))
                }
              />
              <SftpPortField
                value={fields.port}
                error={error?.field === "port" ? error.message : undefined}
                liveError
                onChange={(port) => update({ port })}
              />
              <SftpFolderField
                separate={separateFolders}
                required={separateFolders}
                value={fields.remoteDirectory}
                error={
                  error?.field === "remoteDirectory" ? error.message : undefined
                }
                liveError
                onChange={(remoteDirectory) => update({ remoteDirectory })}
              />
              {fields.outboundDirectory !== undefined && (
                <SftpOwnFolderField
                  required
                  value={fields.outboundDirectory}
                  error={
                    error?.field === "outboundDirectory"
                      ? error.message
                      : undefined
                  }
                  liveError
                  onChange={(outboundDirectory) =>
                    update({ outboundDirectory })
                  }
                />
              )}
              <SftpUsernameField
                description="Optional. When blank, add it to the file before you run it."
                value={fields.username}
                onChange={(username) => update({ username })}
              />
              <SftpServerFingerprintField
                description="Optional. It starts with SHA256:. Separate several with commas. When blank, run the exchange yourself in a terminal the first time: it shows the server's fingerprint and asks you to check it."
                value={fields.hostKeyFingerprint}
                error={
                  error?.field === "hostKeyFingerprint"
                    ? error.message
                    : undefined
                }
                liveError
                onChange={(hostKeyFingerprint) =>
                  update({ hostKeyFingerprint })
                }
              />
            </Stack>
          ) : (
            <ErrorAfterLeavingField
              input={TextInput}
              label="Shared folder"
              required
              classNames={{ input: styles.mono }}
              value={fields.sharedDirectory}
              error={
                error?.field === "sharedDirectory" ? error.message : undefined
              }
              errorProps={{ role: "alert" }}
              onChange={(event) =>
                update({ sharedDirectory: event.currentTarget.value })
              }
              mt="md"
            />
          )}
          {saved === undefined && transport === "sftp" && (
            <SftpFileNotes fields={fields} />
          )}
          {saved === undefined && transport === "filedrop" && (
            <SharedFolderPartnerNote />
          )}
          <div className={styles.workFoot}>
            <BusyButton
              onClick={onSave}
              busy={saving}
              disabled={error !== undefined}
              aria-describedby={error === undefined ? undefined : heldReasonId}
            >
              Save exchange file
            </BusyButton>
            {error !== undefined && (
              <p id={heldReasonId} className={styles.statusLine}>
                {error.message}
              </p>
            )}
          </div>
        </div>
      ) : (
        <Group gap="sm" my="md">
          <span className={styles.wrapLongText}>
            {transport === "sftp" ? "SFTP server" : "Shared folder"}:{" "}
            <span className={styles.mono}>
              {transport === "sftp"
                ? saved.fields.host.trim()
                : saved.fields.sharedDirectory.trim()}
            </span>
          </span>
          <Button
            variant="default"
            size="compact-sm"
            aria-label={
              transport === "sftp"
                ? "Change SFTP connection"
                : "Change shared folder"
            }
            onClick={() => setChanged(saved)}
          >
            Change
          </Button>
        </Group>
      )}

      {alert !== undefined && (
        <SpokenAlert
          color="error"
          title={alert.title}
          icon={<IconAlertCircle aria-hidden />}
          mt="md"
        >
          <span style={{ whiteSpace: "pre-line" }}>{alert.message}</span>
        </SpokenAlert>
      )}

      {/* A live region mounted before its text, so the text is announced. */}
      <VisuallyHidden role="status">
        {saved !== undefined &&
          !saving &&
          alert === undefined &&
          `Your browser is saving ${saved.fileName}. The invitation for your partner and the command to run are below.`}
      </VisuallyHidden>
      {saved !== undefined && (
        <SavedExchangeSteps transport={transport} saved={saved} />
      )}
    </>
  );
}

/** What an SFTP file still needs, and where it runs. */
function SftpFileNotes({ fields }: { fields: SaveExchangeFields }) {
  return (
    <>
      <Alert variant="light" color="info" role="note" mt="md">
        {credentialAlertCopy(fields)}
      </Alert>
      <p className={`${styles.small} ${styles.sub}`}>
        {saveCapabilityCopy(saveRetainsFiles("sftp", fields))}
      </p>
    </>
  );
}

/** What to do with a saved exchange, in order: the file, the invitation to
 * send, and the command to run. */
function SavedExchangeSteps({
  transport,
  saved,
}: {
  transport: CliTransport;
  saved: SavedExchange;
}) {
  const { invitation, fileName, fields } = saved;
  const { docker, dockerWindows, notice, installed } = savedRunCommands(
    transport,
    fields,
    fileName,
  );
  return (
    <ol className={styles.handoffSteps}>
      <li>
        <p className={styles.handoffStepLabel}>Your exchange file</p>
        <div className={styles.fileCard}>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            aria-hidden="true"
          >
            <path d="M13 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9z" />
            <path d="M13 3v6h6" />
          </svg>
          <div>
            <div className={`${styles.fileName} ${styles.mono}`}>
              {fileName}
            </div>
            <div className={styles.fileMeta}>
              Your browser is saving this file
            </div>
          </div>
        </div>
        {transport === "sftp" && <SftpFileNotes fields={fields} />}
      </li>
      <li>
        <p className={styles.handoffStepLabel}>
          Send the invitation to your partner
        </p>
        <p className={styles.small}>
          <strong>
            This invitation expires{" "}
            <span className={styles.mono}>
              {dateTimeLabel(new Date(invitation.expires))}
            </span>
            .
          </strong>
        </p>
        <CopyRow
          label="Invitation as text"
          noun="invitation"
          hint="Your partner accepts with this text"
          value={invitation.encoded}
        />
        <InvitationFileDownload
          invitation={invitation.encoded}
          note={INVITATION_FILE_READ_BY_RUN_NOTE}
        />
        {transport === "filedrop" && <SharedFolderPartnerNote />}
      </li>
      <li>
        <p className={styles.handoffStepLabel}>Run the exchange</p>
        <p className={styles.small}>{saveClosingCopy(fields, transport)}</p>
        <p className={styles.small}>
          Download the invitation, or save its text in a file named{" "}
          <span className={styles.mono}>{INVITATION_FILE_NAME}</span>, and put
          it in{" "}
          {transport === "filedrop"
            ? "a folder of your own, not the shared folder,"
            : "one folder"}{" "}
          with the exchange file and your data file. The command reads it from
          there, which keeps it out of your shell history. Replace{" "}
          <span className={styles.mono}>your-data.csv</span> with the name of
          your data file.
        </p>
        {docker !== undefined && (
          <>
            <p className={styles.small}>
              Linux/macOS, running Alcove from its Docker image.{" "}
              {docker.replace}
            </p>
            <CopyableCode
              code={docker.command}
              ariaLabel="exchange command for Docker"
            />
          </>
        )}
        {dockerWindows !== undefined && (
          <>
            <p className={styles.small}>
              Windows (in PowerShell), running Alcove from its Docker image.{" "}
              {dockerWindows.replace}
            </p>
            <CopyableCode
              code={dockerWindows.command}
              ariaLabel="exchange command for Docker for Windows"
            />
          </>
        )}
        {notice !== undefined && <p className={styles.small}>{notice}</p>}
        {installed !== undefined && (
          <>
            <p className={styles.small}>
              With Alcove installed,{" "}
              {dockerWindows !== undefined &&
                `where that machine has the shared folder at ${fields.sharedDirectory.trim()}, `}
              run from the folder that holds those files:
            </p>
            <CopyableCode
              code={installed}
              ariaLabel="exchange command for an installed Alcove"
            />
          </>
        )}
      </li>
    </ol>
  );
}

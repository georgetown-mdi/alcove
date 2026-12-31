import { useId } from "react";

import { Alert, Stack, TextInput, VisuallyHidden } from "@mantine/core";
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
import { ErrorAfterLeavingField } from "@components/ErrorAfterLeavingField";
import { SpokenAlert } from "@components/SpokenAlert";
import styles from "@styles/app.module.css";

import {
  credentialAlertCopy,
  runCommand,
  saveCapabilityCopy,
  saveClosingCopy,
  saveExchangeError,
  saveFieldsPasted,
  saveLeadCopy,
  saveRetainsFiles,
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
 * download filename. Held as one object so a re-save replaces both atomically --
 * an old code can never linger beside a new file. */
export interface SavedExchange {
  invitation: GeneratedInvitation;
  fileName: string;
}

/**
 * The save-exchange-file surface a command-line transport routes Create to. The
 * operator authors the locator, presses Save, and the handler mints the
 * invitation code and the CLI config YAML together and triggers the download.
 * Before a save the surface shows the fields and the Save button; after one it
 * adds the file card, the invitation copy row, the expiry, and the operator
 * instructions. The linkage terms are sealed exactly as the browser path seals
 * them, so this surface authors WHERE the exchange runs and nothing about WHAT
 * is disclosed.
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
                error?.field === "outboundDirectory" ? error.message : undefined
              }
              liveError
              onChange={(outboundDirectory) => update({ outboundDirectory })}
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
              error?.field === "hostKeyFingerprint" ? error.message : undefined
            }
            liveError
            onChange={(hostKeyFingerprint) => update({ hostKeyFingerprint })}
          />
        </Stack>
      ) : (
        <ErrorAfterLeavingField
          input={TextInput}
          label="Shared folder"
          required
          classNames={{ input: styles.mono }}
          value={fields.sharedDirectory}
          error={error?.field === "sharedDirectory" ? error.message : undefined}
          errorProps={{ role: "alert" }}
          onChange={(event) =>
            update({ sharedDirectory: event.currentTarget.value })
          }
          mt="md"
        />
      )}

      <Alert variant="light" color="info" role="note" mt="md">
        {credentialAlertCopy(transport, fields)}
      </Alert>

      <p className={`${styles.small} ${styles.sub}`}>
        {saveCapabilityCopy(transport, saveRetainsFiles(transport, fields))}
      </p>
      {transport === "filedrop" && <SharedFolderPartnerNote />}

      {/* A live region mounted before its text, so the text is announced. The
          invitation it names comes before the button just pressed. */}
      <VisuallyHidden role="status">
        {saved !== undefined &&
          !saving &&
          `Your exchange file was downloaded as ${saved.fileName}. The invitation for your partner is above the Save exchange file button.`}
      </VisuallyHidden>
      {saved !== undefined && (
        <CopyRow
          label="Invitation as text"
          noun="invitation"
          hint="Your partner accepts with this text"
          value={saved.invitation.encoded}
        />
      )}
      {saved !== undefined && (
        <InvitationFileDownload invitation={saved.invitation.encoded} />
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

      {saved !== undefined && (
        <>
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
                {saved.fileName}
              </div>
              <div className={styles.fileMeta}>Saved to your downloads</div>
            </div>
          </div>

          <p className={styles.small}>
            <strong>
              This invitation expires{" "}
              <span className={styles.mono}>
                {dateTimeLabel(new Date(saved.invitation.expires))}
              </span>
              .
            </strong>
          </p>

          <p className={styles.small}>{saveClosingCopy(fields, transport)}</p>
          <p className={styles.small}>
            Run it with this one command. Download the invitation, or save it
            into a file named{" "}
            <span className={styles.mono}>invitation.txt</span>, beside the
            exchange file - this keeps it out of your shell history, and the
            command below reads it back with{" "}
            <span className={styles.mono}>"@invitation.txt"</span>.
          </p>
          <div className={`${styles.codeBlock} ${styles.mono}`}>
            {runCommand(saved.fileName)}
          </div>
        </>
      )}
    </>
  );
}

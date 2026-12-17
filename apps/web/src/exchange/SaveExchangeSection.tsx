import { Alert, Button, TextInput } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import { dateTimeLabel } from "@psi/formatting";

import styles from "@styles/app.module.css";

import {
  WORKING_FOLDER_CREDENTIAL_COPY,
  WORKING_FOLDER_KEPT_RUN_COPY,
  WORKING_FOLDER_RUN_COPY,
  WORKING_FOLDER_SIGNING_IDENTITY_COPY,
  credentialAlertCopy,
  runCommand,
  saveCapabilityCopy,
  saveClosingCopy,
  saveExchangeError,
  saveLeadCopy,
  workingFolderRunCommand,
} from "./saveExchangeModel";
import { CopyRow } from "./RunSurface";
import { InvitationFileDownload } from "./InvitationFileDownload";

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
  /** For the console, whose `alcove invite` wrote the files into the
   * working folder rather than a download: the input file the run command
   * names. */
  workingFolderInput?: string;
  /** The line saying `alcove invite` created the invitation from an
   * `alcove.yaml` already in the working folder, where it did. */
  keptFilesNotice?: string;
  /** Whether the mint ran over an `alcove.yaml` already in the working
   * folder, whose terms and connection the invitation then states rather
   * than the page's. */
  mintedOverKeptConfiguration: boolean;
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
 *
 * On the console (`workingFolder`), Save has the console's `alcove invite`
 * write `alcove.yaml` and `.alcove.key` into the working folder, and the
 * surface names them there and the command to run, with no download.
 */
export function SaveExchangeSection({
  transport,
  fields,
  saved,
  saving,
  alert,
  workingFolder = false,
  signs = false,
  onFields,
  onSave,
  onBack,
}: {
  transport: CliTransport;
  fields: SaveExchangeFields;
  saved: SavedExchange | undefined;
  saving: boolean;
  alert: AlertContent | undefined;
  workingFolder?: boolean;
  /** Whether the run signs a receipt, whose `alcove.yaml` then names the
   * console's own path for the signing identity. */
  signs?: boolean;
  onFields: (fields: SaveExchangeFields) => void;
  onSave: () => void;
  onBack: () => void;
}) {
  const error = saveExchangeError(transport, fields);
  return (
    <>
      <button type="button" className={styles.backlink} onClick={onBack}>
        {"←"} Back to Review &amp; create
      </button>
      <h1 tabIndex={-1}>
        {workingFolder
          ? "Create your exchange files"
          : "Save your exchange file"}
      </h1>
      <p>{saveLeadCopy(transport)}</p>

      {transport === "sftp" ? (
        <>
          <TextInput
            label="SFTP server host"
            required
            classNames={{ input: styles.mono }}
            value={fields.host}
            error={error?.field === "host" ? error.message : undefined}
            errorProps={{ role: "alert" }}
            onChange={(event) =>
              onFields({ ...fields, host: event.currentTarget.value })
            }
            mt="md"
          />
          <TextInput
            label="Remote directory"
            classNames={{ input: styles.mono }}
            value={fields.remoteDirectory}
            onChange={(event) =>
              onFields({
                ...fields,
                remoteDirectory: event.currentTarget.value,
              })
            }
            mt="md"
          />
        </>
      ) : (
        <TextInput
          label="Shared folder"
          required
          classNames={{ input: styles.mono }}
          value={fields.sharedDirectory}
          error={error?.field === "sharedDirectory" ? error.message : undefined}
          errorProps={{ role: "alert" }}
          onChange={(event) =>
            onFields({ ...fields, sharedDirectory: event.currentTarget.value })
          }
          mt="md"
        />
      )}

      {saved?.mintedOverKeptConfiguration !== true && (
        <Alert variant="light" color="info" role="note" mt="md">
          {workingFolder
            ? WORKING_FOLDER_CREDENTIAL_COPY
            : credentialAlertCopy(transport)}
        </Alert>
      )}

      {!workingFolder && (
        <p className={`${styles.small} ${styles.sub}`}>
          {saveCapabilityCopy(transport)}
        </p>
      )}

      {saved !== undefined && (
        <CopyRow
          label="Invitation as text"
          noun="invitation"
          hint="Your partner accepts with this same text, whichever transport they run"
          value={saved.invitation.encoded}
        />
      )}
      {saved !== undefined && saved.workingFolderInput === undefined && (
        <InvitationFileDownload invitation={saved.invitation.encoded} />
      )}

      <div className={styles.workFoot}>
        <Button
          onClick={onSave}
          loading={saving}
          disabled={error !== undefined}
        >
          {workingFolder ? "Create exchange files" : "Save exchange file"}
        </Button>
      </div>

      {alert !== undefined && (
        <Alert
          role="alert"
          color="error"
          title={alert.title}
          icon={<IconAlertCircle aria-hidden />}
          mt="md"
        >
          <span style={{ whiteSpace: "pre-line" }}>{alert.message}</span>
        </Alert>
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
              <div className={styles.fileMeta}>
                {saved.workingFolderInput !== undefined
                  ? "In your working folder"
                  : "Saved to your downloads"}
              </div>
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

          {saved.workingFolderInput !== undefined ? (
            <>
              {saved.keptFilesNotice !== undefined && (
                <p className={styles.small}>{saved.keptFilesNotice}</p>
              )}
              <p className={styles.small}>
                {saved.mintedOverKeptConfiguration
                  ? WORKING_FOLDER_KEPT_RUN_COPY
                  : WORKING_FOLDER_RUN_COPY}
              </p>
              <div className={`${styles.codeBlock} ${styles.mono}`}>
                {workingFolderRunCommand(saved.workingFolderInput)}
              </div>
              {signs && !saved.mintedOverKeptConfiguration && (
                <p className={styles.small}>
                  {WORKING_FOLDER_SIGNING_IDENTITY_COPY}
                </p>
              )}
            </>
          ) : (
            <>
              <p className={styles.small}>
                {saveClosingCopy(fields, transport)}
              </p>
              <p className={styles.small}>
                Run it with this one command. Download the invitation, or save
                it into a file named{" "}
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
      )}
    </>
  );
}

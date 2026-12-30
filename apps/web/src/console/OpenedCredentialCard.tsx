import { useId, useState } from "react";

import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { alertRoleFor } from "@theme";

import { supplyOpenedCredential } from "@psi/jobClient/mountedConfigClient";

import { BusyButton } from "@components/BusyButton";
import styles from "@styles/app.module.css";

import {
  CREDENTIAL_SUPPLIED_FOR_RUN,
  USE_CREDENTIAL_FOR_RUN_LABEL,
  unreadableCredentialPrompt,
} from "./mountedConfiguration";
import { credentialSourceError, fieldCredential } from "./sftpConnectionForm";
import { CredentialSourceField } from "./CredentialSourceField";
import { SftpCredentialWarnings } from "./SftpCredentialWarnings";

import type { RefusedSftpServer } from "@alcove/console-job-api/jobCreateRefusal";
import type { SftpCredentialSource } from "./sftpConnectionForm";
import type { StatusColour } from "@theme";

/** What the card says where the console did not answer a credential it was
 * given. */
const CREDENTIAL_SUPPLY_UNAVAILABLE =
  "The console did not answer. Choose the credential again.";

/**
 * Under the SFTP server an opened configuration names, one prompt for each
 * credential field whose file the run cannot read: the operator chooses the
 * credential for this run as the authoring form takes one, and the console
 * holds it for the run without writing it to alcove.yaml. A field the run can
 * read is never listed. `supplied` names the fields the console holds one for.
 * `server` is the one the file names, sent with a credential so the console
 * holds it for no other. `onSupply` is called as a credential is sent, and what
 * it returns with the fields the console then holds one for. `heldReason` is
 * why none can be sent yet.
 */
export function OpenedCredentialCard({
  server,
  settings,
  supplied,
  onWindows,
  onSupply,
  heldReason,
}: {
  server: RefusedSftpServer | undefined;
  settings: ReadonlyArray<string>;
  supplied: ReadonlyArray<string>;
  /** Whether the console runs on Windows. */
  onWindows: boolean;
  onSupply: () => (supplied: Array<string>) => void;
  heldReason: string | undefined;
}) {
  return (
    <Stack gap="sm" mt="xs">
      {settings.map((setting) => (
        <OpenedCredentialPrompt
          key={setting}
          server={server}
          setting={setting}
          held={supplied.includes(setting)}
          onWindows={onWindows}
          onSupply={onSupply}
          heldReason={heldReason}
        />
      ))}
    </Stack>
  );
}

function OpenedCredentialPrompt({
  server,
  setting,
  held,
  onWindows,
  onSupply,
  heldReason,
}: {
  server: RefusedSftpServer | undefined;
  setting: string;
  held: boolean;
  onWindows: boolean;
  onSupply: () => (supplied: Array<string>) => void;
  heldReason: string | undefined;
}) {
  const [source, setSource] = useState<SftpCredentialSource | undefined>();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [refusal, setRefusal] = useState<string | undefined>();
  const [sending, setSending] = useState(false);
  const [warnings, setWarnings] = useState<Array<string>>([]);
  const [changing, setChanging] = useState(false);
  const choosing = !held || changing;
  const heldReasonId = useId();

  async function use(): Promise<void> {
    const sourceError = credentialSourceError(source);
    setError(sourceError);
    setRefusal(undefined);
    if (sourceError !== undefined || source === undefined) return;
    const onSupplied = onSupply();
    setSending(true);
    const answer = await supplyOpenedCredential(
      setting,
      server,
      fieldCredential(source),
    );
    setSending(false);
    if (answer.kind === "supplied") {
      setSource(undefined);
      setWarnings(answer.warnings);
      setChanging(false);
      onSupplied(answer.supplied);
      return;
    }
    setRefusal(
      answer.kind === "refused"
        ? sanitizeForDisplay(answer.error)
        : CREDENTIAL_SUPPLY_UNAVAILABLE,
    );
  }

  const color: StatusColour = held ? "info" : "warn";
  return (
    <Stack gap="xs">
      <Alert
        color={color}
        role={alertRoleFor(color)}
        classNames={{ body: styles.wrapLongText }}
        icon={held ? undefined : <IconAlertTriangle aria-hidden />}
        title={<span className={styles.mono}>{setting}</span>}
      >
        <Stack gap="xs">
          {!held && (
            <Text size="sm">{unreadableCredentialPrompt(setting)}</Text>
          )}
          {held && <Text size="sm">{CREDENTIAL_SUPPLIED_FOR_RUN}</Text>}
        </Stack>
      </Alert>
      {held && !choosing && (
        <Button
          size="compact-xs"
          variant="subtle"
          onClick={() => setChanging(true)}
          style={{ alignSelf: "flex-start" }}
        >
          Choose another
        </Button>
      )}
      {choosing && (
        <>
          <CredentialSourceField
            source={source}
            error={error}
            onWindows={onWindows}
            pickerOpen={pickerOpen}
            onPickerOpen={() => setPickerOpen(true)}
            onPickerClose={() => setPickerOpen(false)}
            onChange={(next) => {
              setSource(next);
              setError(undefined);
            }}
          />
          {refusal !== undefined && (
            <Text size="sm" c="error" role="alert">
              {refusal}
            </Text>
          )}
          <Group gap="xs">
            <BusyButton
              size="xs"
              busy={sending}
              disabled={heldReason !== undefined}
              aria-describedby={
                heldReason === undefined ? undefined : heldReasonId
              }
              onClick={() => void use()}
            >
              {USE_CREDENTIAL_FOR_RUN_LABEL}
            </BusyButton>
            {held && (
              <Button
                size="xs"
                variant="default"
                onClick={() => {
                  setChanging(false);
                  setSource(undefined);
                  setError(undefined);
                  setRefusal(undefined);
                }}
              >
                Keep the one chosen
              </Button>
            )}
          </Group>
          {heldReason !== undefined && (
            <Text size="sm" id={heldReasonId}>
              {heldReason}
            </Text>
          )}
        </>
      )}
      <SftpCredentialWarnings warnings={held ? warnings : []} />
    </Stack>
  );
}

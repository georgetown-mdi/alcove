import { useState } from "react";

import { Alert, Button, Group, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { alertRoleFor } from "@theme";

import { supplyOpenedCredential } from "@psi/jobClient/mountedConfigClient";

import styles from "@styles/app.module.css";

import {
  CREDENTIAL_SUPPLIED_FOR_RUN,
  USE_CREDENTIAL_FOR_RUN_LABEL,
  unreadableCredentialPrompt,
} from "./mountedConfiguration";
import { CredentialSourceField } from "./CredentialSourceField";
import { SftpCredentialWarnings } from "./SftpCredentialWarnings";
import { credentialSourceError } from "./sftpConnectionForm";

import type { SftpCredentialSource } from "./sftpConnectionForm";
import type { StatusColour } from "@theme";
import type { SuppliedCredentialRequest } from "@psi/jobClient/mountedConfigClient";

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
 */
export function OpenedCredentialCard({
  settings,
  supplied,
  onSupplied,
}: {
  settings: ReadonlyArray<string>;
  supplied: ReadonlyArray<string>;
  onSupplied: (supplied: Array<string>) => void;
}) {
  return (
    <Stack gap="sm" mt="xs">
      {settings.map((setting) => (
        <OpenedCredentialPrompt
          key={setting}
          setting={setting}
          held={supplied.includes(setting)}
          onSupplied={onSupplied}
        />
      ))}
    </Stack>
  );
}

function requestOf(source: SftpCredentialSource): SuppliedCredentialRequest {
  if (source.kind === "mount")
    return { kind: "mountRef", mount: source.mount, subPath: source.subPath };
  if (source.kind === "path") return { kind: "ref", ref: source.ref.trim() };
  return { kind: "raw", value: source.value };
}

function OpenedCredentialPrompt({
  setting,
  held,
  onSupplied,
}: {
  setting: string;
  held: boolean;
  onSupplied: (supplied: Array<string>) => void;
}) {
  const [source, setSource] = useState<SftpCredentialSource | undefined>();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [refusal, setRefusal] = useState<string | undefined>();
  const [sending, setSending] = useState(false);
  const [warnings, setWarnings] = useState<Array<string>>([]);
  const [changing, setChanging] = useState(false);
  const choosing = !held || changing;

  async function use(): Promise<void> {
    const sourceError = credentialSourceError(source);
    setError(sourceError);
    setRefusal(undefined);
    if (sourceError !== undefined || source === undefined) return;
    setSending(true);
    const answer = await supplyOpenedCredential(setting, requestOf(source));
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
            <Button size="xs" loading={sending} onClick={() => void use()}>
              {USE_CREDENTIAL_FOR_RUN_LABEL}
            </Button>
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
        </>
      )}
      <SftpCredentialWarnings warnings={held ? warnings : []} />
    </Stack>
  );
}

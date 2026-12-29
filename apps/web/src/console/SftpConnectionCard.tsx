import { useState } from "react";

import { Alert, Badge, Button, Group, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { BusyButton } from "@components/BusyButton";
import styles from "@styles/app.module.css";

import {
  SavedConnectionAnnouncement,
  SftpCredentialWarnings,
} from "./SftpCredentialWarnings";
import { EMPTY_SFTP_FORM } from "./sftpConnectionForm";
import { SftpAuthoringForm } from "./SftpAuthoringForm";
import { quickExchangeSftpRefusal } from "./quickExchangeSftpRefusal";
import { sftpConnectionLabel } from "./sftpConnectionChoice";
import { usePickerFocus } from "./stageFocus";

import type { ProbeCeremony } from "./SftpAuthoringForm";
import type { SftpConnectionFormValues } from "./sftpConnectionForm";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";
import type { StatusColour } from "@theme";

/** Where a saved connection stands for the run this card serves: a quick
 * exchange refuses it, or it is ready. */
type ConnectionStatus = "refused" | "ready";

const STATUS_BADGES: Record<
  ConnectionStatus,
  { color: StatusColour; label: string }
> = {
  refused: { color: "error", label: "Needs a change" },
  ready: { color: "success", label: "Ready to try" },
};

/**
 * The console's SFTP connection surface under the SFTP transport card: shows
 * whichever connection is effective and, when the operator may author one,
 * drives `PUT /api/jobs/sftp` from a credential source.
 *
 * With a connection: edit/clear affordances and the accurate "Ready to try"
 * label (authored, not yet verified), plus any non-blocking credential
 * warnings; on the direct path a connection a quick exchange refuses shows that
 * refusal instead. Without one: the empty state invites authoring.
 *
 * The credential is a FILE by default -- picked from the secrets mount or a
 * typed `@path`; a picker selection shows only `secrets / <relative
 * subPath>`, never the absolute container path. A de-emphasized fallback
 * pastes the value, held in component state only (never persisted), and the
 * server materializes it to a file on the console.
 */
export function SftpConnectionCard({
  connection,
  onWindows,
  loadedForm,
  probeCeremony = "exchange",
  directExchange = false,
  onAuthored,
  onCleared,
}: {
  connection: SftpConnectionProjection | null;
  /** Whether the console runs on Windows. */
  onWindows: boolean;
  /** The connection form a configuration opened from the mounted folder seeds,
   * used only while no connection is authored: an authored one is the effective
   * connection, and its own projection seeds the edit. The credential is not in
   * it -- no credential value leaves the console's server. */
  loadedForm?: SftpConnectionFormValues;
  /** The host-key confirmation ceremony the authoring form's probe presents,
   * forwarded to {@link SftpAuthoringForm} (default `exchange`; `direct` on the
   * direct-exchange path). */
  probeCeremony?: ProbeCeremony;
  /** Hold the connection to what a direct exchange can run: forwarded to
   * {@link SftpAuthoringForm}, and a saved connection one refuses shows that
   * refusal (true on the direct-exchange path). */
  directExchange?: boolean;
  onAuthored: (connection: SftpConnectionProjection) => void;
  onCleared: () => void;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [saved, setSaved] = useState<SftpConnectionProjection>();
  // Once the form has been open, a refusal comes back as a new alert, which
  // speaks for itself.
  const [formWasOpened, setFormWasOpened] = useState(false);
  const { triggerRef } = usePickerFocus(formOpen);
  const openForm = () => {
    setSaved(undefined);
    setFormWasOpened(true);
    setFormOpen(true);
  };

  // A connection saved for an exchange can hold what a quick exchange refuses,
  // so the direct path states job create's refusal here instead of calling it
  // ready.
  const directRefusal = directExchange
    ? quickExchangeSftpRefusal(connection)
    : undefined;
  const status: ConnectionStatus =
    directRefusal !== undefined ? "refused" : "ready";
  const ready = status === "ready";

  const announcement = (
    <SavedConnectionAnnouncement
      saved={saved}
      refusal={formWasOpened ? undefined : directRefusal}
    />
  );

  if (connection !== null && !formOpen)
    return (
      <Stack gap="xs" mt="xs">
        {announcement}
        <Group gap="xs" align="center">
          <Badge color={STATUS_BADGES[status].color} variant="light">
            {STATUS_BADGES[status].label}
          </Badge>
          <Text size="sm">
            {ready ? "Runs through " : "Set up on this machine, through "}
            <span className={styles.mono}>
              {sanitizeForDisplay(sftpConnectionLabel(connection))}
            </span>
            {ready ? ", set up on this machine." : "."}
          </Text>
        </Group>
        {directRefusal !== undefined && (
          <Alert
            role="alert"
            color="error"
            icon={<IconAlertTriangle aria-hidden />}
            title={directRefusal.title}
          >
            {directRefusal.message}
          </Alert>
        )}
        <Text size="sm" c="dimmed">
          The connection is not verified until the exchange runs. Alcove checks
          the server's host key and signs in then. Credentials stay on this
          machine; the invitation contains only the server and folder.
        </Text>
        <SftpCredentialWarnings
          warnings={connection.credentialWarnings ?? []}
          spoken={false}
        />
        <Group gap="sm">
          <Button
            ref={triggerRef}
            size="xs"
            variant="default"
            onClick={openForm}
          >
            Edit connection
          </Button>
          <BusyButton
            size="xs"
            variant="subtle"
            color="error"
            onClick={() => {
              setSaved(undefined);
              onCleared();
            }}
          >
            Clear connection
          </BusyButton>
        </Group>
      </Stack>
    );

  if (!formOpen)
    return (
      <Stack gap="xs" mt="xs">
        {announcement}
        <Text size="sm">No SFTP connection set up for this exchange yet.</Text>
        <Group gap="sm">
          <Button ref={triggerRef} size="xs" onClick={openForm}>
            Add connection
          </Button>
        </Group>
      </Stack>
    );

  return (
    <Stack gap={0}>
      {announcement}
      <SftpAuthoringForm
        initial={initialFormFor(connection, loadedForm)}
        isEdit={connection !== null}
        onWindows={onWindows}
        probeCeremony={probeCeremony}
        directExchange={directExchange}
        onAuthored={(authored) => {
          setFormOpen(false);
          setSaved(authored);
          onAuthored(authored);
        }}
        onCancel={() => setFormOpen(false)}
      />
    </Stack>
  );
}

/** Seed the form from an existing connection's locator (host, port, and whichever
 * remote-directory form it holds -- the shared `path`, or the split pair, whose
 * inbound half seeds the remote-directory field); the username and credential are
 * not recoverable from the credential-free projection, so an edit re-enters them. */
function initialFormFor(
  connection: SftpConnectionProjection | null,
  loadedForm: SftpConnectionFormValues | undefined,
): SftpConnectionFormValues {
  if (connection === null) return loadedForm ?? EMPTY_SFTP_FORM;
  return {
    ...EMPTY_SFTP_FORM,
    host: connection.host,
    port: connection.port !== undefined ? String(connection.port) : "",
    remoteDirectory: connection.inboundPath ?? connection.path ?? "",
    outboundDirectory: connection.outboundPath,
  };
}

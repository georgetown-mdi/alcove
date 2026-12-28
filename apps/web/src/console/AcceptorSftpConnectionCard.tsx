import { useState } from "react";

import { Badge, Button, Group, Stack, Text } from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { BusyButton } from "@components/BusyButton";
import styles from "@styles/app.module.css";

import {
  DirectoriesMismatchWarning,
  SftpAuthoringForm,
} from "./SftpAuthoringForm";
import {
  EMPTY_SFTP_FORM,
  sftpDirectoriesMismatch,
  sftpFormFromLocator,
  withLocatorDirectories,
} from "./sftpConnectionForm";
import {
  SavedConnectionAnnouncement,
  SftpCredentialWarnings,
} from "./SftpCredentialWarnings";
import { sftpConnectionLabel } from "./sftpConnectionChoice";
import { usePickerFocus } from "./stageFocus";

import type {
  SftpConnectionFormValues,
  SftpEndpointLocator,
} from "./sftpConnectionForm";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";

/** The form's locator fields as an authored connection holds them; its
 * credential is not readable, so an edit re-enters it. */
function formFromConnection(
  connection: SftpConnectionProjection,
): SftpConnectionFormValues {
  return {
    ...EMPTY_SFTP_FORM,
    host: connection.host,
    port: connection.port !== undefined ? String(connection.port) : "",
    remoteDirectory: connection.inboundPath ?? connection.path ?? "",
    outboundDirectory: connection.outboundPath,
  };
}

/**
 * The accept-side SFTP connection surface: the operator sets up their own
 * connection, starting from the server and directories the PARTNER named in the
 * invitation, before the console can run the accept. The host, port, and
 * directories pre-fill an editable form, and what it saves is the connection the
 * console passes to `alcove accept`; the operator supplies the username, the
 * required host-key fingerprint, and the credential -- none of which an
 * invitation can supply or override (an {@link SFTPEndpoint} is credential- and
 * fingerprint-free by construction, and {@link sftpFormFromLocator} reads only the
 * locator).
 *
 * Required control: the fingerprint is pinned BEFORE any credentialed connect,
 * so a server the operator did not expect is refused before the credential is
 * sent. It is operator-supplied and required (the form and `PUT /api/jobs/sftp`
 * both reject a missing or malformed one), never sourced from the invitation.
 *
 * States mirror the invite card: an authored
 * connection with edit and clear controls, and the authoring prompt when none is
 * set up yet. Where the authored directories cannot meet the invitation's, the
 * authored state warns too, and its one click opens the form with the
 * invitation's directories in place.
 */
export function AcceptorSftpConnectionCard({
  locator,
  invitationKeepsFiles,
  connection,
  onWindows,
  onAuthored,
  onCleared,
}: {
  /** The partner-supplied SFTP locator from the accepted invitation's endpoint,
   * its pair seen from this party's side: where to connect, and nothing more. */
  locator: SftpEndpointLocator;
  /** Whether the invitation keeps its exchange files, without which
   * `alcove accept` refuses a pair of directories against its one. */
  invitationKeepsFiles: boolean;
  /** The effective connection: the operator-authored credential-free locator, or
   * null until the operator authors one. */
  connection: SftpConnectionProjection | null;
  /** Whether the console runs on Windows. */
  onWindows: boolean;
  /** An in-app authored connection landed (its credential-free projection). */
  onAuthored: (connection: SftpConnectionProjection) => void;
  /** The operator cleared the authored connection. */
  onCleared: () => void;
}) {
  const [form, setForm] = useState<SftpConnectionFormValues>();
  const [saved, setSaved] = useState<SftpConnectionProjection>();
  const { triggerRef } = usePickerFocus(form !== undefined);
  const openForm = (values: SftpConnectionFormValues) => {
    setSaved(undefined);
    setForm(values);
  };
  const announcement = <SavedConnectionAnnouncement saved={saved} />;

  if (connection !== null && form === undefined) {
    const mismatch = sftpDirectoriesMismatch(
      { outboundDirectory: connection.outboundPath },
      { locator, keepsFiles: invitationKeepsFiles },
    );
    return (
      <Stack gap="xs" mt="xs">
        {announcement}
        <Group gap="xs" align="center">
          <Badge color="success" variant="light">
            Ready to try
          </Badge>
          <Text size="sm">
            Signs in to{" "}
            <span className={styles.mono}>
              {sanitizeForDisplay(sftpConnectionLabel(connection))}
            </span>
            , set up on this machine.
          </Text>
        </Group>
        <Text size="sm" c="dimmed">
          The connection is not verified until the exchange runs - Alcove checks
          the server against the fingerprint you gave and signs in then.
          Credentials stay on this machine.
        </Text>
        {mismatch !== undefined && (
          <DirectoriesMismatchWarning
            mismatch={mismatch}
            onUseInvitation={() =>
              openForm(
                withLocatorDirectories(formFromConnection(connection), locator),
              )
            }
          />
        )}
        <SftpCredentialWarnings
          warnings={connection.credentialWarnings ?? []}
          spoken={false}
        />
        <Group gap="sm">
          <Button
            ref={triggerRef}
            size="xs"
            variant="default"
            onClick={() => openForm(formFromConnection(connection))}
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
  }

  if (form === undefined)
    return (
      <Stack gap="xs" mt="xs">
        {announcement}
        <Text size="sm">
          Your partner named this server:{" "}
          <span className={styles.mono}>
            {sanitizeForDisplay(sftpConnectionLabel(locator))}
          </span>
          . Set up your connection before you start - you sign in with your own
          account and confirm the server fingerprint.
        </Text>
        <Button
          ref={triggerRef}
          size="xs"
          style={{ alignSelf: "flex-start" }}
          onClick={() => openForm(sftpFormFromLocator(locator))}
        >
          Set up connection
        </Button>
      </Stack>
    );

  return (
    <Stack gap={0}>
      {announcement}
      <SftpAuthoringForm
        initial={form}
        isEdit={connection !== null}
        onWindows={onWindows}
        invitation={{ locator, keepsFiles: invitationKeepsFiles }}
        probeCeremony="exchange"
        onAuthored={(authored) => {
          setForm(undefined);
          setSaved(authored);
          onAuthored(authored);
        }}
        onCancel={() => setForm(undefined)}
      />
    </Stack>
  );
}

import { Alert, Stack, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { ReviewLine } from "@exchange/KeptConfigurationReview";
import { invitationReach } from "@exchange/invitationReach";
import styles from "@styles/app.module.css";

import { acceptRelayLine } from "./acceptRelayModel";

import type { ReviewedKeptConfiguration } from "@alcove/cli-contract";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

import type { AcceptedSignalingServer } from "./signalingServerModel";

/** The coordination server a kept `alcove.yaml` names where it is not the
 * invitation's: the run over that file connects through it. */
function keptCoordinationServer(
  kept: ReviewedKeptConfiguration | undefined,
): string | undefined {
  return kept?.keptSettings.find(
    ({ setting }) => setting === "coordinationServer",
  )?.kept;
}

/**
 * How a console WebRTC accept connects, shown read-only at the review step:
 * the coordination server the run uses, the scheme the console dials the
 * invitation's over, the relay the run uses, what the run writes into the
 * working folder, and the console setting it replaces. The addresses are
 * escaped for display and rendered as text only.
 */
export function AcceptorSignalingServerNotice({
  accepted,
  keptConfiguration,
  keptFileSettings,
}: {
  accepted: AcceptedSignalingServer;
  /** The `alcove.yaml` kept in the working folder that accepting takes the
   * invitation into, as the CLI reviewed it. */
  keptConfiguration: ReviewedKeptConfiguration | undefined;
  /** That file's settings, as the CLI listed them. */
  keptFileSettings: WorkingFolderSettingsAnswer | undefined;
}) {
  const intoKeptFile = keptConfiguration !== undefined;
  const keptServer = keptCoordinationServer(keptConfiguration);
  const invitationAddress = (
    <span className={styles.mono}>{sanitizeForDisplay(accepted.address)}</span>
  );
  const unencrypted = accepted.address.startsWith("ws:");
  const onThisComputer =
    invitationReach(`https://${accepted.signalingServer.host}/`) ===
    "thisComputer";
  return (
    <fieldset className={styles.fieldset}>
      <legend>How this console connects</legend>
      <Stack gap="xs">
        {keptServer === undefined ? (
          <Text size="sm">
            This console connects through the coordination server the invitation
            names, {invitationAddress}. Both computers contact it to find each
            other; it sees your network addresses, not your data.
          </Text>
        ) : (
          <Alert
            color="warn"
            icon={<IconAlertTriangle aria-hidden />}
            title="Your alcove.yaml names another coordination server"
            classNames={{ body: styles.wrapLongText }}
          >
            This console connects through{" "}
            <span className={styles.mono}>
              {sanitizeForDisplay(keptServer)}
            </span>
            , not through the one the invitation names, {invitationAddress}.
            Both computers must contact the same one to find each other. If your
            partner moved to the invitation&apos;s server, change the
            coordination server in your alcove.yaml, then open this invitation
            again. The server sees your network addresses, not your data.
          </Alert>
        )}
        {keptServer === undefined && unencrypted && (
          <Text size="sm" c="dimmed">
            This console reaches it over ws://, which is not encrypted, because
            you set this server at a ws:// address earlier. Use ws:// only for a
            server on this machine.
          </Text>
        )}
        {keptServer === undefined && !unencrypted && onThisComputer && (
          <Text size="sm" c="dimmed">
            To reach a test server on this machine over ws://, first choose
            WebRTC when creating an invitation and set the server&apos;s ws://
            address there, then open this invitation again.
          </Text>
        )}
        <Text size="sm" c="dimmed">
          <ReviewLine
            line={acceptRelayLine(
              accepted.signalingServer.relay,
              keptConfiguration,
              keptFileSettings,
            )}
          />
        </Text>
        <Text size="sm" c="dimmed">
          {intoKeptFile
            ? "When the exchange starts, the console takes this invitation into the alcove.yaml in your working folder, as alcove accept does, and runs alcove exchange on it. The invitation's shared secret is saved in .alcove.key, or in the key store your alcove.yaml names, and replaces any secret already there."
            : "When the exchange starts, the console writes alcove.yaml and .alcove.key into your working folder, as alcove accept does, and runs alcove exchange on them. It does not start if either file is already there."}
        </Text>
        <Text size="sm" c="dimmed">
          Starting the exchange also sets this console&apos;s coordination
          server to{" "}
          {keptServer === undefined
            ? "this one"
            : "the one the invitation names"}
          , replacing any server or web app address you set for your own
          invitations. To use yours again, choose WebRTC when you next create an
          invitation and set it there.
        </Text>
      </Stack>
    </fieldset>
  );
}

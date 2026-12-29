import { Alert, Stack, Text, VisuallyHidden } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";

import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";

import styles from "@styles/app.module.css";

import type { AlertContent } from "@components/csvIntake";
import type { SftpConnectionProjection } from "@alcove/console-job-api/sftpConnection";

/** The warning alert's title, and the whole of what its polite region announces
 * -- the warnings themselves stay in reading order below it. */
const CREDENTIAL_WARNING_TITLE = "Credential file location";

/**
 * What a connection card says as its form closes on a saved connection. The
 * card keeps this mounted while the form is open, so the save is a change in a
 * region the page already has. `saved` is the connection just saved, undefined
 * before and once the form opens again. `refusal` is why the card's run cannot
 * use a connection saved before the card was shown: the alert that comes with a
 * save speaks for itself, and one the page arrives with does not.
 */
export function SavedConnectionAnnouncement({
  saved,
  refusal,
}: {
  saved: SftpConnectionProjection | undefined;
  refusal?: AlertContent | undefined;
}) {
  const announcement = useDeferredAnnouncement(
    [
      ...(saved !== undefined ? ["The connection was saved."] : []),
      ...(refusal !== undefined
        ? [`${refusal.title}. ${refusal.message}`]
        : []),
      ...((saved?.credentialWarnings ?? []).length > 0
        ? [`Read the warning "${CREDENTIAL_WARNING_TITLE}" below.`]
        : []),
    ].join(" "),
  );
  return <VisuallyHidden role="status">{announcement}</VisuallyHidden>;
}

/**
 * The non-blocking credential warnings for an authored SFTP connection, rendered
 * below the connection summary as a warn Alert. The console writes
 * each warning, and it names a credential field and a directory only -- never a
 * path or a secret. The exchange still runs; the warnings point the operator at
 * a separate read-only secrets mount.
 *
 * Unless `spoken` is false, as in a card that has its own
 * {@link SavedConnectionAnnouncement}, a polite region mounted in every phase
 * announces the title alone; the visible Alert holds the warnings and takes
 * `role="presentation"` to displace the Alert's live-region default, which would
 * announce the same warnings a second time. Nothing visible renders while there
 * are no warnings.
 */
export function SftpCredentialWarnings({
  warnings,
  spoken = true,
}: {
  warnings: ReadonlyArray<string>;
  spoken?: boolean;
}) {
  const announcement = useDeferredAnnouncement(
    warnings.length === 0 || !spoken ? "" : CREDENTIAL_WARNING_TITLE,
  );
  return (
    <>
      <VisuallyHidden
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="credential-warnings-announcement"
      >
        {announcement}
      </VisuallyHidden>
      {warnings.length > 0 && (
        <Alert
          color="warn"
          role="presentation"
          classNames={{ body: styles.wrapLongText }}
          icon={<IconAlertTriangle aria-hidden />}
          title={CREDENTIAL_WARNING_TITLE}
        >
          <Stack gap={4}>
            {warnings.map((warning, index) => (
              <Text key={index} size="sm">
                {warning}
              </Text>
            ))}
          </Stack>
        </Alert>
      )}
    </>
  );
}

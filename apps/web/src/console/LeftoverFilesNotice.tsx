import { Alert, Stack, Text } from "@mantine/core";
import { IconAlertTriangle, IconInfoCircle } from "@tabler/icons-react";

import { alertRoleFor } from "@theme";

import { leftoverFilesNotice } from "./consoleInvitationModel";

import type { WorkingFolderExchangeFileName } from "@alcove/console-job-api/consoleInvitation";

/** The first step's notice over the exchange files already in the working
 * folder ({@link leftoverFilesNotice}); nothing where there are none. */
export function LeftoverFilesNotice({
  files,
}: {
  files: ReadonlyArray<WorkingFolderExchangeFileName>;
}) {
  const notice = leftoverFilesNotice(files);
  if (notice === undefined) return null;
  const color = notice.refusesInvitation ? "warn" : "info";
  return (
    <Alert
      color={color}
      role={alertRoleFor(color)}
      icon={
        notice.refusesInvitation ? (
          <IconAlertTriangle aria-hidden />
        ) : (
          <IconInfoCircle aria-hidden />
        )
      }
      title={notice.title}
      mt="md"
    >
      <Stack gap={4}>
        {notice.lines.map((line) => (
          <Text key={line} size="sm">
            {line}
          </Text>
        ))}
      </Stack>
    </Alert>
  );
}

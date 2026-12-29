import { Alert, Stack, Text } from "@mantine/core";
import { IconAlertTriangle, IconInfoCircle } from "@tabler/icons-react";

import { alertRoleFor } from "@theme";

import { leftoverFilesNotice } from "./consoleInvitationModel";
import { useNoRunGoing } from "./useNoRunGoing";

import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

/**
 * The first step's notice over the exchange files the read of the working
 * folder (`folder`) names ({@link leftoverFilesNotice}); nothing where there
 * are none, or while a run may still be using them.
 */
export function LeftoverFilesNotice({
  folder,
}: {
  folder: WorkingFolderSettingsAnswer | undefined;
}) {
  const noRunGoing = useNoRunGoing(folder?.filesKept);
  const notice = leftoverFilesNotice(
    folder?.filesKept ?? [],
    folder?.kind === "refused",
  );
  if (notice === undefined || !noRunGoing) return null;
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

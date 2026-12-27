import { Alert, List, Text } from "@mantine/core";

import { IconAlertCircle } from "@tabler/icons-react";

import { ReviewLine } from "@exchange/KeptConfigurationReview";

import {
  REFUSED_RUNS_SETTINGS_INTRO,
  REFUSED_RUNS_TITLE,
  refusedRunsWarning,
} from "./refusedRunsModel";

import type { ReviewedRefusedRuns } from "@alcove/cli-contract";

/** The accept page's warning, before consent, that every exchange would be
 * refused once this invitation is accepted ({@link refusedRunsWarning}). */
export function RefusedRunsWarning({
  refused,
}: {
  refused: ReviewedRefusedRuns;
}) {
  const { invitation, settings } = refusedRunsWarning(refused);
  return (
    <Alert
      role="note"
      color="warn"
      icon={<IconAlertCircle aria-hidden />}
      title={REFUSED_RUNS_TITLE}
      mt="md"
    >
      {invitation !== undefined && <Text size="sm">{invitation}</Text>}
      {settings.length > 0 && (
        <>
          <Text size="sm">{REFUSED_RUNS_SETTINGS_INTRO}</Text>
          <List size="sm" withPadding listStyleType="disc" my={4}>
            {settings.map((line, index) => (
              <List.Item key={index}>
                <ReviewLine line={line} />
              </List.Item>
            ))}
          </List>
        </>
      )}
    </Alert>
  );
}

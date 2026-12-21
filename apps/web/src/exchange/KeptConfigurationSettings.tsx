import { Alert, List, Text } from "@mantine/core";

import { IconInfoCircle } from "@tabler/icons-react";

import styles from "@styles/app.module.css";

import {
  KEPT_CONFIGURATION_SETTINGS_LINE,
  keptConfigurationRefusal,
  keptSettingGroups,
} from "./keptConfigurationSettingsModel";

import type {
  KeptConfigurationView,
  KeptSettingRow,
} from "./keptConfigurationSettingsModel";

function SettingList({
  heading,
  rows,
}: {
  heading: string;
  rows: ReadonlyArray<KeptSettingRow>;
}) {
  if (rows.length === 0) return null;
  return (
    <>
      <Text size="sm" fw={600} mt="sm">
        {heading}
      </Text>
      <List size="sm" withPadding listStyleType="disc" my={4}>
        {rows.map((row) => (
          <List.Item key={row.key}>
            <span className={styles.mono}>{row.key}</span>:{" "}
            <span className={styles.mono}>{row.value}</span>
            {row.problems.map((problem) => (
              <Text key={problem} size="sm">
                Problem: {problem}
              </Text>
            ))}
          </List.Item>
        ))}
      </List>
    </>
  );
}

/**
 * The settings of the `alcove.yaml` kept in the console's working folder,
 * read-only, under the one line saying the invitation uses them
 * ({@link KEPT_CONFIGURATION_SETTINGS_LINE}), shown in place of the
 * controls the file overrides.
 */
export function KeptConfigurationSettings({
  view,
}: {
  view: KeptConfigurationView;
}) {
  const groups =
    view.kind === "shown" ? keptSettingGroups(view.settings) : undefined;
  return (
    <Alert
      role="note"
      color="info"
      icon={<IconInfoCircle aria-hidden />}
      mt="md"
    >
      <Text size="sm">{KEPT_CONFIGURATION_SETTINGS_LINE}</Text>
      {groups !== undefined && (
        <>
          <SettingList heading="Connection" rows={groups.connection} />
          <SettingList heading="Settings" rows={groups.settings} />
        </>
      )}
      {view.kind === "refused" && (
        <Text size="sm" mt="sm">
          {keptConfigurationRefusal(view)}
        </Text>
      )}
    </Alert>
  );
}

import { Alert, Button, List, Text } from "@mantine/core";

import { IconInfoCircle } from "@tabler/icons-react";

import styles from "@styles/app.module.css";

import {
  KEPT_CONFIGURATION_SETTINGS_LINE,
  keptConfigurationRefusal,
  keptSettingGroups,
} from "@exchange/keptConfigurationSettingsModel";

import type {
  KeptConfigurationView,
  KeptSettingRow,
} from "@exchange/keptConfigurationSettingsModel";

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
        {rows.map((row, index) => (
          <List.Item key={`${index} ${row.key}`}>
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
 * controls the file overrides. `termsOnly` lists the terms alone, for the
 * step whose controls would edit them.
 */
export function KeptConfigurationSettings({
  view,
  termsOnly = false,
}: {
  view: KeptConfigurationView;
  termsOnly?: boolean;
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
          {!termsOnly && (
            <SettingList heading="Connection" rows={groups.connection} />
          )}
          <SettingList heading="Terms" rows={groups.terms} />
          {!termsOnly && (
            <SettingList heading="Settings" rows={groups.settings} />
          )}
        </>
      )}
      {view.kind === "refused" && (
        <Text size="sm" mt="sm" style={{ whiteSpace: "pre-line" }}>
          {keptConfigurationRefusal(view)}
        </Text>
      )}
    </Alert>
  );
}

/**
 * Step 2 over a kept `alcove.yaml`: the file's terms, read-only, in place of
 * the controls that would edit terms the invitation does not use.
 */
export function KeptConfigurationTermsStep({
  view,
  onContinue,
}: {
  view: KeptConfigurationView;
  onContinue: () => void;
}) {
  return (
    <>
      <p className={styles.eyebrow}>Step 2 of 3</p>
      <h1 tabIndex={-1}>Matching &amp; sharing</h1>
      <KeptConfigurationSettings view={view} termsOnly />
      <div className={styles.workFoot}>
        <Button onClick={onContinue}>Continue to review &amp; create</Button>
      </div>
    </>
  );
}

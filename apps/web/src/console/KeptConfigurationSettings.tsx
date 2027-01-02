import { useState } from "react";

import { Alert, Button, List, Stack, Text } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";

import { DisclosureSection } from "@components/DisclosureSection";
import styles from "@styles/app.module.css";

import {
  KEPT_CONFIGURATION_SETTINGS_LINE,
  keptConfigurationRefusal,
  keptSettingGroups,
} from "@exchange/keptConfigurationSettingsModel";

import { keptSettingSections } from "./keptSettingSections";

import type { KeptConfigurationView } from "@exchange/keptConfigurationSettingsModel";
import type { KeptSettingSection } from "./keptSettingSections";

/** One subject's settings under its heading, a long list closed at first. */
function SettingSection({
  section: { heading, rows, long },
}: {
  section: KeptSettingSection;
}) {
  const [open, setOpen] = useState(!long);
  return (
    <DisclosureSection
      label={heading}
      summary={`${rows.length} ${rows.length === 1 ? "setting" : "settings"}`}
      open={open}
      onToggle={setOpen}
      headingOrder={2}
    >
      <List
        size="sm"
        withPadding
        listStyleType="disc"
        my={4}
        className={styles.wrapLongText}
      >
        {rows.map((row, index) => (
          <List.Item key={`${index} ${row.key}`}>
            {row.name} (<span className={styles.mono}>{row.key}</span>):{" "}
            <span className={styles.mono}>{row.value}</span>
            {row.help !== undefined && (
              <Text size="xs" c="dimmed">
                {row.help}
              </Text>
            )}
            {row.problems.map((problem) => (
              <Text key={problem} size="sm">
                Problem: {problem}
              </Text>
            ))}
          </List.Item>
        ))}
      </List>
    </DisclosureSection>
  );
}

/**
 * The settings of the `alcove.yaml` kept in the console's working folder,
 * read-only, by subject ({@link keptSettingSections}), under the one line saying
 * the invitation uses them ({@link KEPT_CONFIGURATION_SETTINGS_LINE}), shown in
 * place of the controls the file overrides. `termsOnly` lists the terms alone,
 * for the step whose controls would edit them.
 */
export function KeptConfigurationSettings({
  view,
  termsOnly = false,
}: {
  view: KeptConfigurationView;
  termsOnly?: boolean;
}) {
  return (
    <Stack gap="xs" mt="md">
      <Alert
        role="note"
        color="info"
        icon={<IconInfoCircle aria-hidden />}
        classNames={{ body: styles.wrapLongText }}
      >
        <Text size="sm">{KEPT_CONFIGURATION_SETTINGS_LINE}</Text>
        {view.kind === "refused" && (
          <Text size="sm" mt="sm" style={{ whiteSpace: "pre-line" }}>
            {keptConfigurationRefusal(view)}
          </Text>
        )}
      </Alert>
      {view.kind === "shown" &&
        keptSettingSections(keptSettingGroups(view.settings), termsOnly).map(
          (section) => (
            <SettingSection key={section.heading} section={section} />
          ),
        )}
    </Stack>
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
      <p className={`${styles.eyebrow} ${styles.stepEyebrow}`}>Step 2 of 3</p>
      <h1 tabIndex={-1}>Matching &amp; sharing</h1>
      <KeptConfigurationSettings view={view} termsOnly />
      <div className={styles.workFoot}>
        <Button onClick={onContinue}>Continue to review &amp; create</Button>
      </div>
    </>
  );
}

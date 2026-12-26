import {
  Button,
  List,
  NativeSelect,
  Stack,
  Text,
  TextInput,
  Textarea,
} from "@mantine/core";
import { useId, useState } from "react";

import { CONFIG_SETTING_PROBLEM_TEXT } from "@alcove/cli-contract";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { keptConfigurationRefusal } from "@exchange/keptConfigurationSettingsModel";
import styles from "@styles/app.module.css";

import { DisclosureSection } from "@components/DisclosureSection";

import {
  OTHER_SETTINGS_HEADING,
  isStated,
  otherSettingControl,
  otherSettingStanding,
  otherSettingText,
  otherSettingsSummary,
  statedText,
} from "./otherSettingsModel";

import type { OtherSettingGroup, OtherSettingRow } from "./otherSettingsModel";
import type { ConfigShowSetting } from "@alcove/cli-contract";
import type { OtherSettings } from "./useOtherSettings";
import type { ReactNode } from "react";

const READING = "Reading the settings of alcove.yaml.";

const UNREADABLE =
  "The console could not read the settings of alcove.yaml. Go to another " +
  "step and come back to try again.";

/** A setting inside a block or a list of entries, as the file states it. */
function statedLine({ key, value, secret }: ConfigShowSetting): string {
  if (secret !== undefined)
    return `${key}: ${secret === "present" ? "set, value not shown" : "not set"}`;
  return `${key}: ${value === undefined ? "not set" : otherSettingText(value)}`;
}

/** The field of one setting: its name, what it is for, where it stands, the
 * control for its value, and the way back to the default. */
function OtherSettingField({
  row,
  otherSettings,
}: {
  row: OtherSettingRow;
  otherSettings: Pick<
    OtherSettings,
    "edits" | "savedEdits" | "problems" | "onText" | "onEdit"
  >;
}) {
  const id = useId();
  const { setting, own, within } = row;
  const { name } = setting;
  const { edits, savedEdits, problems, onText, onEdit } = otherSettings;
  const edited = Object.hasOwn(edits, name);
  const justSaved = !edited && Object.hasOwn(savedEdits, name);
  const edit = edited ? edits[name] : justSaved ? savedEdits[name] : undefined;
  const text =
    edit === undefined
      ? statedText(row)
      : edit === "default"
        ? ""
        : setting.credential === true && justSaved
          ? ""
          : edit.typed;
  const control = otherSettingControl(setting);
  const stated = isStated(row);
  const removable =
    setting.required !== true &&
    (setting.readOnly === undefined || setting.removeOnly === true);
  const fileProblems = [
    ...new Set([own, ...within].flatMap((entry) => entry?.problems ?? [])),
  ];
  const label = <span className={styles.mono}>{name}</span>;
  const description: ReactNode = (
    <>
      {setting.help}
      {control.kind === "list" &&
        " Enter one to a line, or [] for a list that holds none."}{" "}
      <strong>
        {justSaved
          ? "Saved to alcove.yaml."
          : sanitizeForDisplay(otherSettingStanding(row, edit))}
      </strong>
    </>
  );
  const field = {
    id,
    label,
    description,
    error: problems[name],
    value: text,
  };
  return (
    <Stack gap={4}>
      {control.kind === "none" && (
        <div>
          <Text size="sm" fw={500}>
            {label}
          </Text>
          <Text size="xs" c="dimmed">
            {description}
          </Text>
          {(own?.value !== undefined || within.length > 0) && stated && (
            <List size="sm" withPadding listStyleType="disc" my={4}>
              {(own?.value !== undefined ? [own] : within).map(
                (entry, index) => (
                  <List.Item
                    key={`${index} ${entry.key}`}
                    className={styles.mono}
                  >
                    {sanitizeForDisplay(statedLine(entry))}
                  </List.Item>
                ),
              )}
            </List>
          )}
          <Text size="sm">{setting.readOnly}</Text>
        </div>
      )}
      {control.kind === "text" && (
        <TextInput
          {...field}
          placeholder={control.placeholder}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onText(row, event.currentTarget.value)}
        />
      )}
      {control.kind === "list" && (
        <Textarea
          {...field}
          autosize
          minRows={2}
          spellCheck={false}
          onChange={(event) => onText(row, event.currentTarget.value)}
        />
      )}
      {control.kind === "choice" && (
        <NativeSelect
          {...field}
          data={[
            {
              value: "",
              label: setting.required === true ? "Not set" : "Default",
            },
            ...control.choices,
            ...(text !== "" &&
            !control.choices.some(({ value }) => value === text)
              ? [{ value: text, label: text }]
              : []),
          ]}
          onChange={(event) => onText(row, event.currentTarget.value)}
        />
      )}
      {!edited &&
        fileProblems.map((problem) => (
          <Text key={problem} size="sm">
            Problem: {CONFIG_SETTING_PROBLEM_TEXT[problem]}
          </Text>
        ))}
      {(edited || (stated && removable && !justSaved)) && (
        <div>
          <Button
            variant="default"
            size="xs"
            onClick={() => {
              onEdit(name, edited ? undefined : "default");
              // The button goes once there is nothing to undo or remove.
              if (edited && !stated) document.getElementById(id)?.focus();
            }}
          >
            {edited ? "Undo the change" : "Use the default"}
            <span className={styles.visuallyHidden}> for {name}</span>
          </Button>
        </div>
      )}
    </Stack>
  );
}

function OtherSettingGroupSection({
  group,
  otherSettings,
}: {
  group: OtherSettingGroup;
  otherSettings: OtherSettings;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DisclosureSection
      label={group.label}
      summary={otherSettingsSummary(
        group.rows,
        otherSettings.edits,
        otherSettings.problems,
      )}
      open={open}
      onToggle={setOpen}
      headingOrder={3}
    >
      <Stack gap="md" my="sm">
        {group.rows.map((row) => (
          <OtherSettingField
            key={row.setting.name}
            row={row}
            otherSettings={otherSettings}
          />
        ))}
      </Stack>
    </DisclosureSection>
  );
}

/**
 * The settings of the open `alcove.yaml` that no card edits, grouped by
 * subject, each group closed at first. The fields come from the console's list
 * ({@link useOtherSettings}); an edit is saved with the rest of the step's.
 */
export function OtherSettingsCard({
  otherSettings,
}: {
  otherSettings: OtherSettings;
}) {
  const [open, setOpen] = useState(false);
  const { view, edits, problems } = otherSettings;
  const rows =
    view.status === "read" ? view.groups.flatMap((group) => group.rows) : [];
  return (
    <DisclosureSection
      label={OTHER_SETTINGS_HEADING}
      summary={
        view.status === "read"
          ? otherSettingsSummary(rows, edits, problems)
          : undefined
      }
      open={open}
      onToggle={setOpen}
      headingOrder={2}
    >
      <Stack gap="sm" mt="sm">
        <Text size="sm" c="dimmed">
          Most exchanges need none of these. They are under the names
          alcove.yaml gives them. Leave a field blank to use its default, where
          it has one. Your changes are saved with the others on this step.
        </Text>
        {view.status === "reading" && <Text size="sm">{READING}</Text>}
        {view.status === "unavailable" && <Text size="sm">{UNREADABLE}</Text>}
        {view.status === "refused" && (
          <Text size="sm" style={{ whiteSpace: "pre-line" }}>
            {keptConfigurationRefusal({
              kind: "refused",
              error: view.error,
              cliMessage: view.cliMessage,
            })}
          </Text>
        )}
        {view.status === "read" &&
          view.groups.map((group) => (
            <OtherSettingGroupSection
              key={group.label}
              group={group}
              otherSettings={otherSettings}
            />
          ))}
      </Stack>
    </DisclosureSection>
  );
}

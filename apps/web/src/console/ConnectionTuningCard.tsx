import { useState } from "react";

import {
  Alert,
  Checkbox,
  Group,
  NativeSelect,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";

import { DEFAULT_MAX_RECONNECT_ATTEMPTS } from "@alcove/connection-settings/connection";

import { DisclosureSection } from "../components/DisclosureSection";
import { ErrorAfterLeavingField } from "../components/ErrorAfterLeavingField";

import {
  CONNECTION_TUNING_HEADING,
  DURATION_FIELD_UNITS,
  IGNORE_FILES_OLDER_THAN_LABEL,
  TIMEOUT_FIELD_ROWS,
  connectionTuningAdvisories,
  connectionTuningFieldProblems,
  connectionTuningSummary,
  defaultPlaceholder,
  durationUnitChoices,
  holdsExchangeFolder,
  ignoreFilesOlderThanDefaultMs,
  pollIntervalDefaultMs,
  timeoutFieldPlaceholder,
} from "./connectionTuningModel";

import type {
  ConnectionTuningCapabilities,
  ConnectionTuningDraft,
  DurationField,
  DurationUnit,
} from "./connectionTuningModel";

const UNIT_LABELS: Record<DurationUnit, string> = {
  ms: "milliseconds",
  s: "seconds",
  m: "minutes",
  h: "hours",
};

/** One duration control: the magnitude beside the unit it is authored in. The
 * unit select has no visible label -- the pairing is visual -- so its accessible
 * name names the field it belongs to. A unit the field does not offer stays
 * listed for as long as the row is mounted, so a loaded 2500 ms can be restored
 * after switching to seconds. A value arriving in another unit the field lacks
 * takes its place. */
function DurationRow({
  label,
  description,
  units,
  defaultMs,
  placeholder = (unit) => defaultPlaceholder(defaultMs, unit),
  value,
  error,
  onChange,
}: {
  label: string;
  description: string;
  units: ReadonlyArray<DurationUnit>;
  defaultMs: number;
  placeholder?: (unit: DurationUnit) => string;
  value: DurationField;
  error: string | undefined;
  onChange: (next: DurationField) => void;
}) {
  const [loadedUnit, setLoadedUnit] = useState(value.unit);
  if (value.unit !== loadedUnit && !units.includes(value.unit))
    setLoadedUnit(value.unit);
  return (
    <Group align="flex-end" gap="xs" wrap="nowrap">
      <ErrorAfterLeavingField
        input={TextInput}
        style={{ flex: 1 }}
        label={label}
        description={description}
        inputMode="numeric"
        placeholder={placeholder(value.unit)}
        value={value.magnitude}
        error={error}
        errorProps={{ role: "alert" }}
        onChange={(event) =>
          onChange({ ...value, magnitude: event.currentTarget.value })
        }
      />
      <NativeSelect
        aria-label={`${label}: unit`}
        value={value.unit}
        data={durationUnitChoices(units, loadedUnit).map((unit) => ({
          value: unit,
          label: UNIT_LABELS[unit],
        }))}
        onChange={(event) =>
          onChange({
            ...value,
            unit: event.currentTarget.value as DurationUnit,
          })
        }
      />
    </Group>
  );
}

/**
 * The console's "Connection tuning" card: how often the exchange checks for the
 * partner's files, how long it waits for the partner to start, how long a
 * started partner may go quiet, how long it waits for each connection
 * attempt, how many times it retries, how old an unanswered partner hello must
 * be before a run that keeps its files ignores it, and -- on SFTP -- whether it
 * opens a fresh session for each check. Offered as a closed disclosure beside the file-handling
 * card, since the defaults are right for a first run and these are the settings an
 * operator reaches for in a specific situation: a slow peer, a firewalled link, or
 * a server that caps how long a session may last.
 *
 * Two behaviors belong to {@link connectionTuningModel}, not to this component:
 * the unit conversion into the milliseconds the job intent
 * speaks, and the two advisories the CLI raises at run time, raised here while the
 * operator can still act on them. The advisories never block -- both values are
 * legitimate against a server the operator controls, and the command line refuses
 * neither -- while a malformed magnitude is a form problem, before the run.
 */
export function ConnectionTuningCard({
  draft,
  capabilities,
  onChange,
}: {
  draft: ConnectionTuningDraft;
  /** Which controls this flow supports; a shared-directory flow omits the SFTP
   * session mode rather than accepting a value its client cannot honour. */
  capabilities: ConnectionTuningCapabilities;
  onChange: (draft: ConnectionTuningDraft) => void;
}) {
  const [open, setOpen] = useState(false);
  const problems = connectionTuningFieldProblems(draft, capabilities);
  const advisories = connectionTuningAdvisories(draft, capabilities);
  const set = <TField extends keyof ConnectionTuningDraft>(
    key: TField,
    value: ConnectionTuningDraft[TField],
  ): void => onChange({ ...draft, [key]: value });

  return (
    <DisclosureSection
      label={CONNECTION_TUNING_HEADING}
      summary={connectionTuningSummary(draft, capabilities)}
      open={open}
      onToggle={setOpen}
      headingOrder={2}
    >
      <Stack gap="md" mt="sm">
        <Text size="sm" c="dimmed">
          The defaults suit a first run. Change these for a partner who runs
          their half hours later, a link that drops often, or a server that
          limits how long a connection may stay open. Leave a field blank to use
          the default shown in it.
        </Text>

        {capabilities.pollInterval && (
          <DurationRow
            label="How often to check for your partner's files"
            description="Each check looks for new files from your partner. Checking less often is gentler on the server; checking more often finds your partner's files sooner."
            units={DURATION_FIELD_UNITS.pollInterval}
            defaultMs={pollIntervalDefaultMs(capabilities)}
            value={draft.pollInterval}
            error={problems.pollInterval}
            onChange={(next) => set("pollInterval", next)}
          />
        )}

        {TIMEOUT_FIELD_ROWS.map((row) => (
          <DurationRow
            key={row.field}
            label={row.label}
            description={row.description(capabilities)}
            units={row.units}
            defaultMs={row.defaultMs(capabilities)}
            placeholder={(unit) =>
              timeoutFieldPlaceholder(row, capabilities, unit)
            }
            value={draft[row.field]}
            error={problems[row.field]}
            onChange={(next) => set(row.field, next)}
          />
        ))}

        <ErrorAfterLeavingField
          input={TextInput}
          label="How many times to retry a failed connection"
          description={
            "Raise it for a link that drops often. The command-line " +
            "reference for --max-reconnect-attempts explains how this number " +
            "interacts with opening a new connection for each check."
          }
          inputMode="numeric"
          placeholder={String(DEFAULT_MAX_RECONNECT_ATTEMPTS)}
          value={draft.maxReconnectAttempts}
          error={problems.maxReconnectAttempts}
          errorProps={{ role: "alert" }}
          onChange={(event) =>
            set("maxReconnectAttempts", event.currentTarget.value)
          }
        />

        {holdsExchangeFolder(capabilities) && (
          <Stack gap="xs">
            {!draft.ignoreFilesOlderThanInfinite && (
              <DurationRow
                label={IGNORE_FILES_OLDER_THAN_LABEL}
                description={
                  "Applies only when exchange files are kept. " +
                  "An unanswered file an earlier attempt left, yours or your " +
                  "partner's, is ignored once it is older than this, so a run " +
                  "can start. Blank uses how long this side waits for your " +
                  "partner."
                }
                units={DURATION_FIELD_UNITS.ignoreFilesOlderThan}
                defaultMs={ignoreFilesOlderThanDefaultMs(draft, capabilities)}
                value={draft.ignoreFilesOlderThan}
                error={problems.ignoreFilesOlderThan}
                onChange={(next) => set("ignoreFilesOlderThan", next)}
              />
            )}
            <Checkbox
              checked={draft.ignoreFilesOlderThanInfinite}
              onChange={(event) =>
                set("ignoreFilesOlderThanInfinite", event.currentTarget.checked)
              }
              label="Never ignore"
              description="A run then never ignores an unanswered file from your partner."
            />
          </Stack>
        )}

        {capabilities.connectionPerPoll && (
          <Checkbox
            checked={draft.connectionPerPoll}
            onChange={(event) =>
              set("connectionPerPoll", event.currentTarget.checked)
            }
            label="Open a new connection for each check"
            description={
              "Connect to the SFTP server afresh for each check and disconnect " +
              "in between, instead of holding one connection for the whole " +
              "exchange. Use it when the server limits how long a connection " +
              "may stay open and your exchange spans long waits. This is your " +
              "side's choice alone. Your partner neither sees it nor has to " +
              "match it."
            }
          />
        )}

        {advisories.length > 0 && (
          <Alert
            color="info"
            icon={<IconInfoCircle aria-hidden />}
            title="How these settings affect the SFTP server"
          >
            <ul>
              {advisories.map((advisory) => (
                <li key={advisory}>{advisory}</li>
              ))}
            </ul>
          </Alert>
        )}
      </Stack>
    </DisclosureSection>
  );
}

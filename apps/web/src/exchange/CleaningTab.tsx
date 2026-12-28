import { useMemo, useRef } from "react";

import {
  Alert,
  NativeSelect,
  Paper,
  Stack,
  Text,
  VisuallyHidden,
} from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import {
  FieldCoverage,
  coverageUnavailableMessage,
  silentEmptyAnnouncement,
} from "@components/FieldCoverage";
import { commonIdNames, commonIdsToBind } from "@psi/authoring/advancedInvite";
import { CleaningErrorBoundary } from "@components/CleaningErrorBoundary";
import { StandardizationCards } from "@components/StandardizationCards";

import { blankNotAllowed } from "@psi/blankColumns";
import { declaredFieldsFor } from "@psi/inviterEditor";
import { fieldLabels } from "@psi/authoring/linkageFieldLabel";
import { isolatedColumnName } from "@components/ColumnName";
import styles from "@styles/app.module.css";
import { transformationsChecked } from "@psi/inviterModel";

import type { CleaningSettings } from "@psi/standardizationAuthoring";
import type { ColumnSamples } from "@psi/columnSamples";
import type { FieldValueCoverage } from "@alcove/standardization/fieldCoverage";
import type { InviterEditor } from "@psi/inviterEditor";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";
import type { OverlongColumnName } from "@psi/columnNames";
import type { StandardizationStep } from "@alcove/linkage-terms/standardizationSchema";

/**
 * The Cleaning tab: per-field pipelines with previews and whole-file coverage,
 * mounted from the shared standardization workbench over the console's draft.
 * Add/remove same-typed fields is the expert control, gated with the keys tab's
 * expert switch.
 */
export function CleaningTab({
  editor,
  columnSamples,
  expertMode,
  rates,
  pending,
  coverageUnavailable,
  coverageRefusedColumns,
  onFieldSteps,
  onFieldCleaningSettings,
  onFieldInput,
  onFieldAdded,
  onFieldRemoved,
  onResetCleaning,
  cleaningError,
  coveragePendingLabel,
  onBack,
}: {
  editor: InviterEditor;
  /** The per-column preview samples the before/after preview reads: computed from
   * the rows on the hosted build, read from the server-side profile on the console
   * (which never holds the rows). Supplied by the host so this tab never touches
   * `csv.rawRows`, which the console acquired shape does not have. */
  columnSamples: ColumnSamples;
  expertMode: boolean;
  /** The full-CSV per-field coverage, swept once at the console and shared with the
   * Customize fact and the coverage Problems entry (`null` before the first sweep
   * finishes). Lifted so the fact and the create gate render regardless of the
   * active section. */
  rates: ReadonlyMap<string, FieldValueCoverage> | null;
  /** Whether a coverage recompute is in flight (drives the per-card "Checking..."
   * placeholder before the first result). */
  pending: boolean;
  /** Whether the last sweep failed for good (a deterministic coverage failure), so the
   * tab shows an explicit "coverage unavailable" notice rather than a blank readout. */
  coverageUnavailable: boolean;
  /** The columns whose header the console's coverage sweep refuses, so the
   * unavailable notice names what tripped the bound instead of stating only that
   * the check did not run. Required rather than defaulted: an omitted list is
   * indistinguishable from "no column explains it", and a host that forgot to
   * derive it would state that silently. Empty on the hosted build, whose sweep
   * runs in the browser under no such bound. */
  coverageRefusedColumns: ReadonlyArray<OverlongColumnName>;
  onFieldSteps: (output: string, steps: Array<StandardizationStep>) => void;
  onFieldCleaningSettings: (output: string, settings: CleaningSettings) => void;
  onFieldInput: (output: string, input: string) => void;
  onFieldAdded: (type: LinkageField["type"]) => void;
  onFieldRemoved: (output: string) => void;
  onResetCleaning: () => void;
  /** The validation message for the cleaning, rendered inline (the work
   * column's Problems block shows it too). */
  cleaningError: string | undefined;
  /** Provider-aware coverage pending copy (the console sweep is a whole-file pass
   * on the console); the hosted build leaves it undefined to keep the default. */
  coveragePendingLabel?: string;
  onBack: () => void;
}) {
  const declaredFields = useMemo(
    () => declaredFieldsFor(editor.draft),
    [editor.draft],
  );
  const names = useMemo(() => commonIdNames(editor.draft), [editor.draft]);
  const toBind = useMemo(() => commonIdsToBind(editor.draft), [editor.draft]);
  const toBindLabels = fieldLabels(editor.draft.importedLinkageFields ?? []);
  // Choosing a column removes its select, so focus moves to the heading.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const resetKey = editor.draft.standardization
    .map((transformation) => `${transformation.output}=${transformation.input}`)
    .join(",");

  const { allowedBlankColumns } = editor.draft;
  const checked = useMemo(
    () => transformationsChecked(editor.draft),
    [editor.draft],
  );
  const silentEmpty = useMemo(
    () =>
      silentEmptyAnnouncement({
        rates,
        standardization: checked,
        declaredFields,
        commonIdNames: names,
        allowedBlankColumns,
      }),
    [rates, checked, declaredFields, names, allowedBlankColumns],
  );
  const unavailableMessage = coverageUnavailableMessage(coverageRefusedColumns);
  const coverageAnnouncement = coverageUnavailable
    ? unavailableMessage
    : silentEmpty;
  return (
    <>
      <button type="button" className={styles.backlink} onClick={onBack}>
        {"\u2190"} Back to Review &amp; create
      </button>
      <p className={styles.eyebrow}>Customize</p>
      <h1 tabIndex={-1} ref={headingRef}>
        Cleaning
      </h1>
      <p>
        Each field below is cleaned before matching so small differences -
        spacing, case, accents, date styles - do not hide a match. These steps
        came from your file; change them only if you know your data needs it.
      </p>
      {cleaningError !== undefined && (
        <p
          role="alert"
          className={`${styles.small} ${styles.statusLine} ${styles.statusLineDanger}`}
        >
          {cleaningError}
        </p>
      )}
      <VisuallyHidden>
        <p role="status" aria-live="polite" aria-atomic="true">
          {coverageAnnouncement}
        </p>
      </VisuallyHidden>
      {coverageUnavailable && (
        <Alert
          role="note"
          color="secondary"
          icon={<IconAlertCircle aria-hidden />}
          title="Could not check coverage"
          mb="md"
        >
          {unavailableMessage}
        </Alert>
      )}
      {toBind.fields.length > 0 && (
        <Paper withBorder p="md" mb="md">
          <Text size="sm" fw={600} mb="xs">
            Choose a column for each Common ID
          </Text>
          <Stack gap="sm">
            {toBind.fields.map(({ name }) => (
              <NativeSelect
                key={name}
                label={toBindLabels.get(name)}
                description="Choose the column in your file that holds this ID"
                value=""
                data={[
                  { value: "", label: "Choose a column", disabled: true },
                  ...toBind.columns.map((column) => ({
                    value: column,
                    label: isolatedColumnName(column),
                  })),
                ]}
                onChange={(event) => {
                  onFieldInput(name, event.currentTarget.value);
                  headingRef.current?.focus();
                }}
              />
            ))}
          </Stack>
        </Paper>
      )}
      <CleaningErrorBoundary onReset={onResetCleaning} resetKey={resetKey}>
        <StandardizationCards
          standardization={editor.draft.standardization}
          declaredFields={declaredFields}
          commonIdNames={names}
          metadata={editor.draft.metadata}
          columnSamples={columnSamples}
          onStepsChange={(output, _input, steps) => onFieldSteps(output, steps)}
          onInputColumnChange={onFieldInput}
          onAddField={expertMode ? onFieldAdded : undefined}
          onRemoveField={expertMode ? onFieldRemoved : undefined}
          renderCoverage={(output, type) => (
            <FieldCoverage
              rate={rates?.get(output)}
              type={type}
              allowedBlankColumns={allowedBlankColumns}
              pending={rates !== null && pending}
              pendingLabel={coveragePendingLabel}
            />
          )}
          isFieldSilentEmpty={(output) => {
            const rate = rates?.get(output);
            return (
              rate !== undefined &&
              blankNotAllowed(rate, allowedBlankColumns) &&
              checked.some((transformation) => transformation.output === output)
            );
          }}
          onMissingField="skip"
          onCleaningSettingsChange={onFieldCleaningSettings}
        />
      </CleaningErrorBoundary>
    </>
  );
}

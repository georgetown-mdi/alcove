import { useEffect, useMemo, useRef } from "react";

import { Alert, VisuallyHidden } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import {
  FieldCoverage,
  coverageUnavailableMessage,
  silentEmptyAnnouncement,
} from "@components/FieldCoverage";
import { CleaningErrorBoundary } from "@components/CleaningErrorBoundary";
import { StandardizationCards } from "@components/StandardizationCards";

import { blankNotAllowed } from "@psi/blankColumns";
import styles from "@styles/app.module.css";

import type {
  Standardization,
  StandardizationStep,
} from "@alcove/linkage-terms/standardizationSchema";
import type { CleaningSettings } from "@psi/standardizationAuthoring";
import type { ColumnSamples } from "@psi/columnSamples";
import type { FieldValueCoverage } from "@alcove/standardization/fieldCoverage";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { OverlongColumnName } from "@psi/columnNames";

/**
 * The acceptor's Cleaning tab: per-field pipelines with previews and whole-file
 * coverage over its OWN standardization. It follows the inviter's
 * {@link CleaningTab}, but the acceptor edits only its own cleaning -- the keys and
 * fields came from the invitation and are not editable here, so there is no
 * add/remove-field control. A dead key (a self-defeating adopted rule) is stated
 * on the columns step, not here.
 *
 * Presentational over the shared column-step state the host owns; the full-CSV
 * coverage (`rates`) and the per-column preview samples are computed by the host
 * (from the browser rows on the hosted build, read from the server-side profile on
 * the console) and passed in, so one sweep drives both this tab and the Customize
 * menu's Cleaning-attention value and the console never reads rows it does not hold.
 */
export function AcceptorCleaningStep({
  declaredFields,
  metadata,
  standardization,
  columnSamples,
  rates,
  ratesPending,
  coverageUnavailable,
  coverageRefusedColumns,
  cleaningResetKey,
  allowedBlankColumns,
  coveragePendingLabel,
  withholdFanOut,
  onFieldSteps,
  onFieldInput,
  onFieldCleaningSettings,
  onReset,
  onBack,
}: {
  /** The adopted linkage fields (from the invitation), for the per-card labels and
   * the input-column options. */
  declaredFields: Array<LinkageField>;
  metadata: Metadata;
  standardization: Standardization;
  /** The per-column preview samples, keyed by input-column name: the browser rows'
   * samples on the hosted build, the profiled samples on the console. */
  columnSamples: ColumnSamples;
  /** Full-CSV per-field coverage, or null before the first sweep finishes. */
  rates: ReadonlyMap<string, FieldValueCoverage> | null;
  ratesPending: boolean;
  /** Whether the last sweep failed for good (a deterministic coverage failure), so the
   * step shows an explicit "coverage unavailable" notice rather than a blank readout. */
  coverageUnavailable: boolean;
  /** The columns whose header the console's coverage sweep refuses, so the
   * unavailable notice names what tripped the bound instead of stating only that
   * the check did not run. Required rather than defaulted: an omitted list is
   * indistinguishable from "no column explains it", and a host that forgot to
   * derive it would state that silently. Empty on the hosted build, whose sweep
   * runs in the browser under no such bound. */
  coverageRefusedColumns: ReadonlyArray<OverlongColumnName>;
  /** A signature of each field's input binding, so a remap or reset auto-recovers
   * the cleaning error boundary. */
  cleaningResetKey: string;
  /** The columns this party allows to hold no value in any row. */
  allowedBlankColumns: ReadonlyArray<string> | undefined;
  /** The coverage pending-placeholder copy: the console passes the whole-file
   * console-sweep phrasing, so the readout does not look like an instant local
   * check. Undefined keeps the default local copy. */
  coveragePendingLabel?: string;
  /** Whether the invitation's terms refuse a cleaning step that splits a
   * value, so the add menu offers none. */
  withholdFanOut: boolean;
  onFieldSteps: (output: string, steps: Array<StandardizationStep>) => void;
  onFieldInput: (output: string, column: string) => void;
  onFieldCleaningSettings: (output: string, settings: CleaningSettings) => void;
  onReset: () => void;
  onBack: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const silentEmpty = useMemo(
    () =>
      silentEmptyAnnouncement({
        rates,
        standardization,
        declaredFields,
        allowedBlankColumns,
      }),
    [rates, standardization, declaredFields, allowedBlankColumns],
  );
  const unavailableMessage = coverageUnavailableMessage(coverageRefusedColumns);
  const coverageAnnouncement = coverageUnavailable
    ? unavailableMessage
    : silentEmpty;

  return (
    <>
      <button type="button" className={styles.backlink} onClick={onBack}>
        {"←"} Back to Confirm your columns
      </button>
      <p className={styles.eyebrow}>Customize</p>
      <h1 tabIndex={-1} ref={headingRef}>
        Cleaning
      </h1>
      <p className={`${styles.small} ${styles.sub}`}>
        Each field below is cleaned before matching so small differences -
        spacing, case, accents, date styles - do not hide a match. Cleaning runs
        on your device and changes only your own match rate; it is never sent to
        your partner.
      </p>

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

      <CleaningErrorBoundary onReset={onReset} resetKey={cleaningResetKey}>
        <StandardizationCards
          standardization={standardization}
          declaredFields={declaredFields}
          metadata={metadata}
          columnSamples={columnSamples}
          onStepsChange={(output, _input, steps) => onFieldSteps(output, steps)}
          onInputColumnChange={onFieldInput}
          renderCoverage={(output, type) => (
            <FieldCoverage
              rate={rates?.get(output)}
              type={type}
              allowedBlankColumns={allowedBlankColumns}
              pending={rates !== null && ratesPending}
              {...(coveragePendingLabel !== undefined
                ? { pendingLabel: coveragePendingLabel }
                : {})}
            />
          )}
          isFieldSilentEmpty={(output) => {
            const rate = rates?.get(output);
            return (
              rate !== undefined && blankNotAllowed(rate, allowedBlankColumns)
            );
          }}
          onMissingField="throw"
          withholdFanOut={withholdFanOut}
          onCleaningSettingsChange={onFieldCleaningSettings}
        />
      </CleaningErrorBoundary>
      {/* One polite, atomic region announces a silent-empty collapse for the whole
          tab (the visible per-card alarms are role="presentation"). */}
      <VisuallyHidden role="status" aria-live="polite" aria-atomic="true">
        {coverageAnnouncement}
      </VisuallyHidden>
    </>
  );
}

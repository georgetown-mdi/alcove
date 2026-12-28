import { Alert, Text } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import {
  allowedBlankColumnsNote,
  blankColumnsSentence,
  blankNotAllowed,
} from "@psi/blankColumns";
import { fieldLabels } from "@psi/authoring/linkageFieldLabel";
import { producesNoValue } from "@alcove/standardization/fieldCoverage";
import { refusedColumnsSentence } from "@psi/columnNames";

import type { CommonIdNames } from "@psi/authoring/advancedInvite";
import type { FieldValueCoverage } from "@alcove/standardization/fieldCoverage";
import type { LinkageField } from "@alcove/linkage-terms/linkageTermsSchema";
import type { OverlongColumnName } from "@psi/columnNames";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

/** The default coverage pending copy: the hosted sweep runs in the browser, so it
 * displays as the near-instant local check it is. */
const COVERAGE_PENDING_LABEL =
  "Checking how many of your rows produce a value...";

/** The console coverage pending copy: the sweep is a streaming pass over the whole
 * mounted file on the console -- actually seconds, and tens of seconds at CLI
 * scale -- so the copy says so rather than displaying as instant-local (the register
 * of the picker's profile-loading copy). */
export const CONSOLE_COVERAGE_PENDING_LABEL =
  "Checking how many of your rows produce a value. The console reads the " +
  "whole file, so this can take a while on a large file.";

/** The explicit "coverage unavailable" copy: a deterministic coverage failure (or a
 * worker error) settled the sweep without a result, so the host says the check could
 * not run rather than hanging on the pending placeholder or going blank. */
export const COVERAGE_UNAVAILABLE_MESSAGE =
  "We could not check how many of your rows produce a value. Your cleaning " +
  "steps still apply; this check just did not run.";

/**
 * The coverage-unavailable copy for a sweep the console refuses over an oversized
 * input column name: the same statement of what did not run, with the column that
 * tripped the bound named between its halves so the operator has something to act
 * on. Falls back to {@link COVERAGE_UNAVAILABLE_MESSAGE} when no column explains
 * the failure, since the sweep settles without a result for other reasons too.
 *
 * The parameter admits only `too-long` entries, which is what the closing
 * sentence states a remedy for; the other refusal kinds would read as a
 * contradiction of their own clause.
 */
export function coverageUnavailableMessage(
  refused: ReadonlyArray<OverlongColumnName>,
): string {
  if (refused.length === 0) return COVERAGE_UNAVAILABLE_MESSAGE;
  const plural = refused.length > 1;
  return (
    "We could not check how many of your rows produce a value. " +
    `${refusedColumnsSentence(refused)} The console reads a cleaning step's ` +
    "input column by name, and refuses one this long, so the check could not " +
    `run. Your cleaning steps still apply. Shorten the header${plural ? "s" : ""} ` +
    "in your file and choose the file again."
  );
}

/**
 * The one editor-wide announcement a cleaning surface makes for the fields
 * whose cleaning produces no value for any row of a column not allowed to be
 * blank, which the presentational {@link FieldCoverage} cards leave to it;
 * empty when there are none or no coverage yet. It names each field by its semantic-type label, never by its
 * name, which can come from the partner; labels are de-duplicated in
 * standardization order so the read is stable.
 */
export function silentEmptyAnnouncement({
  rates,
  standardization,
  declaredFields,
  commonIdNames,
  allowedBlankColumns,
}: {
  rates: ReadonlyMap<string, FieldValueCoverage> | null;
  standardization: Standardization;
  declaredFields: ReadonlyArray<LinkageField>;
  allowedBlankColumns: ReadonlyArray<string> | undefined;
  /** The names an inviter typed for its common ID fields. */
  commonIdNames?: CommonIdNames;
}): string {
  if (rates === null) return "";
  const labelByName = fieldLabels(declaredFields, commonIdNames);
  const labels = new Set<string>();
  for (const transformation of standardization) {
    const rate = rates.get(transformation.output);
    const label = labelByName.get(transformation.output);
    if (
      rate !== undefined &&
      label !== undefined &&
      blankNotAllowed(rate, allowedBlankColumns)
    )
      labels.add(label);
  }
  if (labels.size === 0) return "";
  return `Coverage warning: ${[...labels].join(", ")} ${
    labels.size === 1 ? "produces" : "produce"
  } no value for any row and cannot match. Check the cleaning steps.`;
}

/** Format the share of rows that produce a key. The ends are guarded so the percent
 * never overstates the extremes: a non-zero rate that rounds to 0% shows "<1%"
 * (never a "0%" that reads like the silent-empty alarm), and a sub-100% rate that
 * rounds to 100% shows ">99%" (never a "100%" while a row is in fact dropped). */
function formatRate(coverage: FieldValueCoverage): string {
  const percent = coverage.rate * 100;
  const shown =
    percent > 0 && percent < 1
      ? "<1%"
      : percent > 99 && percent < 100
        ? ">99%"
        : `${Math.round(percent)}%`;
  return (
    `${coverage.produced.toLocaleString()} of ${coverage.total.toLocaleString()} ` +
    `rows produce a value (${shown})`
  );
}

/**
 * The per-field full-CSV coverage readout: the visible half of the silent-empty
 * defense, computed over the WHOLE file (not the preview's row sample), so it
 * sees a collapse the sample cannot. When no row has a value for the field
 * ({@link producesNoValue}, the rule a run stops on) it shows a prominent alarm
 * -- shape satisfiable, nothing to match, byte-equivalent to a real empty
 * intersection -- or, where the column is allowed to be blank, a neutral line.
 * Otherwise it states the share of rows that yield a value, which rises when a
 * `coalesce` fills blanks; an empty cleaned value counts in that share.
 *
 * The alarm is `role="presentation"`: the host editor's coverage live region
 * ({@link CleaningTab}, {@link AcceptorCleaningStep}) makes the assistive-tech
 * announcement once for the whole editor, so field cards do not each fire their
 * own region. An `unavailable` rate renders nothing -- the offending step already
 * has its own inline error.
 */
export function FieldCoverage({
  rate,
  type,
  allowedBlankColumns,
  pending,
  pendingLabel = COVERAGE_PENDING_LABEL,
}: {
  /** This field's coverage, or `undefined` before the first sweep settles. */
  rate: FieldValueCoverage | undefined;
  /** The type of the field. */
  type: LinkageField["type"];
  /** The columns this party allows to hold no value in any row. */
  allowedBlankColumns: ReadonlyArray<string> | undefined;
  /** Whether a recompute is in flight. Consulted only before the first result: it
   * drives the "Checking..." placeholder while `rate` is still `undefined`. Once a
   * rate exists it is shown across later recomputes with no staleness treatment --
   * the background sweep is debounced so the readout does not flicker on every
   * keystroke. */
  pending: boolean;
  /** The pending-placeholder copy, provider-aware: the console passes
   * {@link CONSOLE_COVERAGE_PENDING_LABEL} because its sweep is a whole-file pass,
   * not the near-instant local compute the default copy implies. */
  pendingLabel?: string;
}) {
  if (rate === undefined)
    return pending ? (
      <Text size="xs" c="dimmed" data-testid="coverage-pending">
        {pendingLabel}
      </Text>
    ) : null;

  if (rate.unavailable) return null;

  // An empty file has nothing to measure: "0 of 0 rows produce a value (0%)" would
  // read like the silent-empty alarm (which {@link formatRate} is careful never to
  // emit), so render nothing. Emptiness is conveyed upstream, not by this readout.
  if (rate.total === 0) return null;

  if (producesNoValue(rate)) {
    const column = [{ name: rate.input, type }];
    if (!blankNotAllowed(rate, allowedBlankColumns))
      return (
        <Text size="xs" data-testid="coverage-allowed-blank">
          {allowedBlankColumnsNote(column)}
        </Text>
      );
    return (
      <Alert
        role="presentation"
        color="error"
        variant="light"
        icon={<IconAlertCircle size={16} aria-hidden />}
        data-testid="coverage-silent-empty"
        p="xs"
      >
        <Text size="xs">
          {blankColumnsSentence(column)} Check the column in your file and the
          cleaning steps above.
        </Text>
      </Alert>
    );
  }

  return (
    <Text size="xs" c="dimmed" data-testid="coverage-rate">
      Across your whole file: {formatRate(rate)}.
    </Text>
  );
}

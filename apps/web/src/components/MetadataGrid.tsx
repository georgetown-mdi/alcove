import { Fragment, useEffect, useId, useRef, useState } from "react";

import { NativeSelect, Text, VisuallyHidden } from "@mantine/core";

import { SEMANTIC_TYPES } from "@alcove/linkage-terms/semanticType";
import { unusedCommonIdNote } from "@alcove/standardization/standardization";

import {
  SEMANTIC_TYPE_LABELS,
  disclosureOf,
  disclosureOptions,
  hasMultipleIdentifiers,
} from "@psi/metadataEditing";

import { ColumnName, isolatedColumnName } from "@components/ColumnName";
import { BlankColumnRow } from "@components/BlankColumnRow";
import { CommonIdNameInput } from "@components/CommonIdNameInput";
import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";

import styles from "@styles/app.module.css";

import type { NativeSelectProps } from "@mantine/core";

import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { ReactNode } from "react";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";

import type { BlankColumnsControl } from "@psi/blankColumns";
import type { CommonIdField } from "@psi/authoring/advancedInvite";
import type { DisclosureChoice } from "@psi/metadataEditing";

/** Type-select options, every semantic type with its human label (never raw
 * snake_case). Stable across renders -- the option set does not depend on state. */
const TYPE_OPTIONS = SEMANTIC_TYPES.map((type) => ({
  value: type,
  label: SEMANTIC_TYPE_LABELS[type],
}));

/** The header words of the two menus' columns, each menu's visible label where
 * the header row is out of sight. */
const TYPE_HEADER = "Type";
const USE_HEADER = "How it is used";

/** Where the web app and the console add a matching key. */
const ADD_KEY_PLACE = "expert authoring under Customize > Matching keys";

/** Debounce (ms) before the disclosure summary is announced to assistive tech, so
 * a burst of edits announces once rather than on every keystroke. */
const ANNOUNCE_DEBOUNCE_MS = 600;

/** The single-identifier conflict text, shared by the visible error and its
 * announcement so the two cannot drift. */
const SINGLE_IDENTIFIER_MESSAGE =
  "Only one column can be the record identifier. Choose a single column that you can use to import the data back into your system.";

/**
 * The error-association props for a Type control offending a single-identifier
 * conflict: `aria-invalid` plus `aria-describedby` anchored to the visible
 * error (`errorId`). `withAria: false` because Mantine's input otherwise
 * drives both attributes itself off its `error`/context props, overriding
 * these; `error` is not the alternative since it also paints a red border,
 * an appearance change this control must not make. `withAria` is a real
 * Input prop NativeSelect forwards but omits from its public type, hence the
 * assertion.
 */
function conflictTypeControlAria(
  errorId: string,
): NativeSelectProps & { withAria: boolean } {
  return {
    "aria-invalid": true,
    "aria-describedby": errorId,
    withAria: false,
  };
}

/** The spoken account of the columns a run sends the partner. */
export function columnsSentSummary(sent: ReadonlyArray<string>): string {
  return sent.length === 0
    ? "No columns will be sent to your partner."
    : `Columns sent to your partner: ${sent.map(isolatedColumnName).join(", ")}.`;
}

/** A menu's header word, shown above it where the header row is out of sight.
 * Hidden from assistive tech, which has the word in the menu's own name. */
function MenuLabel({ header }: { header: string }) {
  return (
    <span aria-hidden className={styles.columnGridLabel}>
      {header}
    </span>
  );
}

/** What the grid shows of an inviting party's common IDs. */
export interface CommonIdRows {
  /** The common ID fields the columns declare, each named in a row under the
   * column it reads. */
  fields: ReadonlyArray<CommonIdField>;
  /** The columns set to Common ID to say no matching key uses
   * (`unusedCommonIds`, `@psi/inviterEditor`). */
  unused: ReadonlyArray<string>;
  onName: (name: string, typed: string) => void;
}

/**
 * The column table of both parties' steps: each input column with the menus
 * that set its semantic type and its one consequence-labeled disclosure choice.
 * Presentational -- renders `metadata` and passes each choice up, so the host
 * owns the model and what an edit does to the other columns.
 *
 * The host shows what is sent beside the grid; the grid speaks it, as
 * `sendSummary`, since a menu gives no spoken feedback of its own there.
 *
 * Every column name the grid shows goes through {@link ColumnName} /
 * {@link isolatedColumnName}, matching the host's own column-name surfaces.
 */
export function MetadataGrid({
  metadata,
  onColumnType,
  onColumnDisclosure,
  sendSummary,
  editNotice,
  rowLabelColumn,
  commonIds,
  blankColumns,
}: {
  metadata: Metadata;
  onColumnType: (columnName: string, type: SemanticType) => void;
  onColumnDisclosure: (columnName: string, choice: DisclosureChoice) => void;
  /** What the run sends the partner, in words ({@link columnsSentSummary});
   * the host resolves it, since these marks alone do not decide it. */
  sendSummary: string;
  /** What the last edit changed beside its own column, announced politely;
   * empty when it changed nothing else. */
  editNotice?: ReactNode;
  /** The column the run labels the result's rows by, so a common ID column no
   * key reads is not shown as matched on ({@link disclosureOptions}). */
  rowLabelColumn?: string | undefined;
  /** The rows under each Common ID column: its name in the terms, and that no
   * key uses it. Only for a party that writes the terms; one that accepts them
   * can neither name a field nor add a key. */
  commonIds?: CommonIdRows;
  /** The "May be blank" checkbox under each blank column
   * ({@link BlankColumnRow}); absent where the host offers none. */
  blankColumns?: BlankColumnsControl | undefined;
}) {
  // The timer is cleared on every change and on unmount, so a rapid edit burst
  // announces once and a teardown mid-debounce leaks no timer.
  const [announcement, setAnnouncement] = useState("");
  const summaryRef = useRef(sendSummary);
  summaryRef.current = sendSummary;
  useEffect(() => {
    const handle = setTimeout(
      () => setAnnouncement(summaryRef.current),
      ANNOUNCE_DEBOUNCE_MS,
    );
    return () => clearTimeout(handle);
  }, [sendSummary]);

  const multipleIdentifiers = hasMultipleIdentifiers(metadata);
  // The visible error's id, so each conflicting Type control can point its
  // aria-describedby at it -- useId keeps it unique if two grids mount.
  const conflictErrorId = useId();

  // Deferred one commit (see useDeferredAnnouncement), so a seed that mounts
  // ALREADY in the two-identifier state is announced as an empty -> non-empty
  // transition rather than skipped as present-on-mount content. The visible
  // error below is NOT deferred, so sighted users see it on the first paint.
  const conflictAnnouncement = useDeferredAnnouncement(
    multipleIdentifiers ? SINGLE_IDENTIFIER_MESSAGE : "",
  );

  return (
    <div>
      <div className={styles.tableScroll}>
        <table className={`${styles.dataTable} ${styles.columnGrid}`}>
          <caption className={styles.visuallyHidden}>
            Your columns: type and use
          </caption>
          <thead>
            <tr>
              <th scope="col">Column</th>
              <th scope="col">{TYPE_HEADER}</th>
              <th scope="col">{USE_HEADER}</th>
            </tr>
          </thead>
          <tbody>
            {metadata.map((column) => (
              <Fragment key={column.name}>
                <tr>
                  <th
                    scope="row"
                    className={`${styles.mono} ${styles.rowHeader}`}
                  >
                    <ColumnName name={column.name} />
                  </th>
                  <td>
                    <MenuLabel header={TYPE_HEADER} />
                    <NativeSelect
                      data={TYPE_OPTIONS}
                      value={column.type}
                      aria-label={`${TYPE_HEADER} for ${isolatedColumnName(column.name)}`}
                      // Only the identifier-roled columns are the offenders in
                      // a single-identifier conflict.
                      {...(multipleIdentifiers && column.role === "identifier"
                        ? conflictTypeControlAria(conflictErrorId)
                        : {})}
                      onChange={(event) =>
                        onColumnType(
                          column.name,
                          event.currentTarget.value as SemanticType,
                        )
                      }
                    />
                  </td>
                  <td>
                    <MenuLabel header={USE_HEADER} />
                    <NativeSelect
                      data={disclosureOptions(
                        column,
                        column.name === rowLabelColumn,
                      )}
                      value={disclosureOf(column)}
                      aria-label={`${USE_HEADER}: ${isolatedColumnName(column.name)}`}
                      onChange={(event) =>
                        onColumnDisclosure(
                          column.name,
                          event.currentTarget.value as DisclosureChoice,
                        )
                      }
                    />
                  </td>
                </tr>
                {commonIds?.fields
                  .filter((field) => field.column === column.name)
                  .map((field, at) => (
                    <tr key={at}>
                      <td colSpan={3}>
                        <CommonIdNameInput
                          field={field}
                          onChange={(typed) =>
                            commonIds.onName(field.name, typed)
                          }
                        />
                      </td>
                    </tr>
                  ))}
                {commonIds?.unused.includes(column.name) === true && (
                  <tr>
                    <td colSpan={3} className={`${styles.small} ${styles.sub}`}>
                      {unusedCommonIdNote(
                        "matching key",
                        isolatedColumnName(column.name),
                        ADD_KEY_PLACE,
                      )}
                    </td>
                  </tr>
                )}
                {blankColumns !== undefined && (
                  <BlankColumnRow
                    column={column.name}
                    control={blankColumns}
                    row={(content) => (
                      <tr>
                        <td colSpan={3}>{content}</td>
                      </tr>
                    )}
                  />
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {/* The conflict is conveyed on two surfaces: this VISIBLE error, with no
          ARIA role of its own, and the deferred polite region below. Tests
          query the error by its data-testid since the region holds the same
          text. Its id also anchors the offending Type controls'
          aria-describedby (see conflictTypeControlAria). */}
      {multipleIdentifiers && (
        <Text
          size="sm"
          c="error"
          mt="xs"
          id={conflictErrorId}
          data-testid="identifier-conflict"
        >
          {SINGLE_IDENTIFIER_MESSAGE}
        </Text>
      )}
      {/* Always mounted so assistive tech observes content changes; kept apart
          from the debounced summary, so a change to another column is heard as
          it happens. */}
      <p
        className={`${styles.small} ${styles.sub}`}
        aria-live="polite"
        aria-atomic="true"
      >
        {editNotice}
      </p>
      <VisuallyHidden
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="disclosure-summary-announcement"
      >
        {announcement}
      </VisuallyHidden>
      <VisuallyHidden
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="identifier-conflict-announcement"
      >
        {conflictAnnouncement}
      </VisuallyHidden>
    </div>
  );
}

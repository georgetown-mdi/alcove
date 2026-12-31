import { NativeSelect, Stack } from "@mantine/core";

import { isolatedColumnName } from "@components/ColumnName";

import styles from "@styles/app.module.css";

import {
  CHECK_COLUMNS_HEADING,
  CHOOSE_COLUMN_LABEL,
  DATE_FORMAT_CHOICE_TEXT,
  NOT_IN_FILE_LABEL,
  TERMS_COLUMNS_BY_NAME_TEXT,
  TERMS_COLUMNS_TEXT,
  UNCHANGED_COLUMNS_HEADING,
  dateFormatChoosable,
  dateFormatText,
  fieldLineLabels,
  fieldLineNotes,
  fieldLineRow,
} from "./managedTermsFieldListModel";
import { ConfigRowList } from "./ConfigRowList";

import type {
  ManagedFieldChoice,
  ManagedFieldLine,
} from "@psi/managed/managedTermsFieldChoices";

type Pick = (choice: ManagedFieldChoice) => void;

/** A line, and what names it. */
interface NamedLine {
  line: ManagedFieldLine;
  label: string;
}

/**
 * One line for each field the new keys read: the column it comes from and the
 * format of its dates, each with a choice where the exchange can store one.
 * The lines the change adds, or that had no column, come first, and keep their
 * place once one is chosen. `choosable` is whether the exchange stores a choice
 * at all.
 */
export function ManagedTermsFieldList({
  lines,
  choosable,
  onPick,
}: {
  lines: ReadonlyArray<ManagedFieldLine>;
  choosable: boolean;
  onPick: Pick;
}) {
  const labels = fieldLineLabels(lines);
  const named = lines.map((line, index) => ({ line, label: labels[index] }));
  return (
    <>
      <p className={styles.small}>
        {choosable ? TERMS_COLUMNS_TEXT : TERMS_COLUMNS_BY_NAME_TEXT}
      </p>
      {[
        {
          heading: CHECK_COLUMNS_HEADING,
          held: named.filter(({ line }) => line.toCheck),
        },
        {
          heading: UNCHANGED_COLUMNS_HEADING,
          held: named.filter(({ line }) => !line.toCheck),
        },
      ]
        .filter(({ held }) => held.length > 0)
        .map(({ heading, held }) => (
          <fieldset key={heading} className={styles.fieldset}>
            <legend>{heading}</legend>
            {choosable ? (
              <Stack gap="sm" mt="xs">
                {held.map(({ line, label }) => (
                  <FieldLine
                    key={line.field.name}
                    line={line}
                    label={label}
                    onPick={onPick}
                  />
                ))}
              </Stack>
            ) : (
              <ConfigRowList
                rows={held.map(({ line, label }) => fieldLineRow(line, label))}
              />
            )}
          </fieldset>
        ))}
    </>
  );
}

// An option's value is this mark and the header as the file spells it, so no
// column's name can stand for one of the other options.
const COLUMN_MARK = "column:";
const NONE = "none";

/** The choice of column of one line, a native select as the acceptor's columns
 * step uses, and beside it the format of its dates. */
function FieldLine({ line, label, onPick }: NamedLine & { onPick: Pick }) {
  const { field, column, inFile, columnChoices, dates, notInFile } = line;
  const noneOffered = notInFile !== undefined && "offered" in notInFile;
  const notes = fieldLineNotes(line);
  const value = inFile
    ? COLUMN_MARK + column
    : column === undefined && noneOffered
      ? NONE
      : "";
  const formatText = dateFormatText(line);
  return (
    <div className={styles.fieldLine}>
      <NativeSelect
        label={label}
        description={notes.length > 0 ? notes.join(" ") : undefined}
        inputWrapperOrder={["label", "input", "description", "error"]}
        value={value}
        data={[
          ...(value === ""
            ? [{ value: "", label: CHOOSE_COLUMN_LABEL, disabled: true }]
            : []),
          ...(noneOffered ? [{ value: NONE, label: NOT_IN_FILE_LABEL }] : []),
          ...[
            // The column in use is listed even where it is the one stored and
            // could not be chosen again.
            ...(inFile &&
            column !== undefined &&
            !columnChoices.includes(column)
              ? [column]
              : []),
            ...columnChoices,
          ].map((name) => ({
            value: COLUMN_MARK + name,
            label: isolatedColumnName(name),
          })),
        ]}
        onChange={(event) => {
          const chosen = event.currentTarget.value;
          onPick({
            field: field.name,
            column: chosen === NONE ? null : chosen.slice(COLUMN_MARK.length),
          });
        }}
      />
      {dates !== undefined && dateFormatChoosable(line) ? (
        <NativeSelect
          label={`${label}: date format`}
          description={DATE_FORMAT_CHOICE_TEXT}
          inputWrapperOrder={["label", "input", "description", "error"]}
          value={dates.format}
          data={[...dates.formats]}
          onChange={(event) =>
            onPick({
              field: field.name,
              dateInputFormat: event.currentTarget.value,
            })
          }
        />
      ) : (
        formatText !== undefined && <p className={styles.small}>{formatText}</p>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from "react";

import { NativeSelect, Stack, VisuallyHidden } from "@mantine/core";

import { ARRIVAL_DELAY_MS } from "@components/useDeferredAnnouncement";
import { BusyButton } from "@components/BusyButton";
import { ConfigRowList } from "@components/ConfigRowList";
import { SpokenSpace } from "@components/SpokenSpace";
import { isolatedColumnName } from "@components/ColumnName";

import styles from "@styles/app.module.css";

import {
  CHECK_COLUMNS_HEADING,
  CHOOSE_COLUMN_LABEL,
  CHOOSE_DATE_FORMAT_LABEL,
  NOT_IN_FILE_LABEL,
  PARTNER_FIELD_LIST_WORDS,
  STOP_MATCHING_LABEL,
  TERMS_COLUMNS_BY_NAME_TEXT,
  dateFormatChoosable,
  dateFormatText,
  fieldCountText,
  fieldLineLabels,
  fieldLineNotes,
  fieldLineRow,
} from "./managedTermsFieldListModel";

import type {
  ManagedFieldChoice,
  ManagedFieldLine,
} from "@psi/managed/managedTermsFieldChoices";
import type { FieldListWords } from "./managedTermsFieldListModel";
import type { ManagedFieldCount } from "@psi/managed/managedFieldCounts";

type Pick = (choice: ManagedFieldChoice) => void;

type Stop = (field: string) => void;

type Counts = ReadonlyMap<string, ManagedFieldCount>;

/** A line, what names it, and the count of its usable values. */
interface NamedLine {
  line: ManagedFieldLine;
  label: string;
  count: ManagedFieldCount | undefined;
}

/**
 * One line for each field the new keys read: the column it comes from and the
 * format of its dates, each with a choice where the exchange can store one.
 * The lines the change adds, or that had no column, come first, and keep their
 * place once one is chosen. `choosable` is whether the exchange stores a choice
 * at all. `counts` has the count of each field's usable values, by its name.
 * `words` are a partner's change's unless given. With `onStop`, each line a key
 * matches on has the button that stops it.
 */
export function ManagedTermsFieldList({
  lines,
  counts,
  choosable,
  onPick,
  words = PARTNER_FIELD_LIST_WORDS,
  onStop,
}: {
  lines: ReadonlyArray<ManagedFieldLine>;
  counts: Counts;
  choosable: boolean;
  onPick: Pick;
  words?: FieldListWords;
  onStop?: Stop;
}) {
  const labels = fieldLineLabels(lines.map(({ field }) => field));
  const named = lines.map((line, index): NamedLine => ({
    line,
    label: labels[index],
    count: counts.get(line.field.name),
  }));
  const spoken = useChangedCounts(named);
  return (
    <div className={styles.termsColumns}>
      <p className={styles.small}>
        {choosable ? words.lead : TERMS_COLUMNS_BY_NAME_TEXT}
      </p>
      {[
        {
          heading: CHECK_COLUMNS_HEADING,
          held: named.filter(({ line }) => line.toCheck),
        },
        {
          heading: words.others,
          held: named.filter(({ line }) => !line.toCheck),
        },
      ]
        .filter(({ held }) => held.length > 0)
        .map(({ heading, held }) => (
          <fieldset key={heading} className={styles.fieldset}>
            <legend>{heading}</legend>
            {choosable ? (
              <Stack gap="sm" mt="xs">
                {held.map(({ line, label, count }) => (
                  <FieldLine
                    key={line.field.name}
                    line={line}
                    label={label}
                    count={count}
                    onPick={onPick}
                    words={words}
                    onStop={onStop}
                  />
                ))}
              </Stack>
            ) : (
              <ConfigRowList
                rows={held.map(({ line, label, count }) =>
                  fieldLineRow(line, label, count, words),
                )}
                actionAt={(index) => stopButton(held[index], onStop)}
              />
            )}
          </fieldset>
        ))}
      <VisuallyHidden role="status">{spoken}</VisuallyHidden>
    </div>
  );
}

/** The button that stops matching on a line, where a key matches on it. Its
 * name says which. */
function stopButton(
  { line, label }: Omit<NamedLine, "count">,
  onStop: Stop | undefined,
) {
  return onStop === undefined || line.conditionOnly ? undefined : (
    <BusyButton
      variant="subtle"
      size="compact-sm"
      onClick={() => onStop(line.field.name)}
    >
      {STOP_MATCHING_LABEL}
      <SpokenSpace />
      <VisuallyHidden>{`(${label})`}</VisuallyHidden>
    </BusyButton>
  );
}

/** The counts that changed since the list was shown, each with its line's name,
 * for the list's one live region: every count is on the page already, and those
 * there at first are read with their controls. */
function useChangedCounts(lines: ReadonlyArray<NamedLine>): string {
  const [spoken, setSpoken] = useState("");
  const said = useRef<ReadonlyMap<string, string>>(undefined);
  const now = lines.flatMap(({ line, label, count }) => {
    const text = fieldCountText(line, count);
    return text === undefined ? [] : [[label, text] as const];
  });
  useEffect(() => {
    const before = said.current;
    const record = () => {
      said.current = new Map([...(before ?? []), ...now]);
    };
    setSpoken("");
    const changed = now.filter(
      ([label, text]) => before !== undefined && before.get(label) !== text,
    );
    if (changed.length === 0) {
      record();
      return;
    }
    // Behind what the review itself says of the same choice.
    const timer = setTimeout(() => {
      record();
      setSpoken(changed.map(([label, text]) => `${label}: ${text}`).join(" "));
    }, ARRIVAL_DELAY_MS);
    return () => clearTimeout(timer);
  }, [JSON.stringify(now)]);
  return spoken;
}

function joined(notes: ReadonlyArray<string | undefined>): string | undefined {
  const said = notes.filter((note) => note !== undefined);
  return said.length > 0 ? said.join(" ") : undefined;
}

// An option's value is this mark and the header as the file spells it, so no
// column's name can stand for one of the other options.
const COLUMN_MARK = "column:";
const NONE = "none";

/** The choice of column of one line, a native select as the acceptor's columns
 * step uses, and beside it the format of its dates. The count of usable values
 * describes the last of the two, which decides it. */
function FieldLine({
  line,
  label,
  count,
  onPick,
  words,
  onStop,
}: NamedLine & {
  onPick: Pick;
  words: FieldListWords;
  onStop: Stop | undefined;
}) {
  const { field, chosen, column, inFile, columnChoices, dates, notInFile } =
    line;
  const noneOffered = notInFile !== undefined && "offered" in notInFile;
  const formatOffered = dates !== undefined && dateFormatChoosable(line);
  const counted = fieldCountText(line, count);
  const notes = joined([
    ...fieldLineNotes(line, words),
    formatOffered ? undefined : counted,
  ]);
  const value = inFile
    ? COLUMN_MARK + column
    : chosen?.column === null
      ? NONE
      : "";
  return (
    <div className={styles.fieldLine}>
      <NativeSelect
        label={label}
        description={notes}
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
          const picked = event.currentTarget.value;
          onPick({
            field: field.name,
            column: picked === NONE ? null : picked.slice(COLUMN_MARK.length),
          });
        }}
      />
      {formatOffered && (
        <NativeSelect
          label={`${label}: date format`}
          description={joined([dateFormatText(line), counted])}
          inputWrapperOrder={["label", "input", "description", "error"]}
          value={dates.formats.includes(dates.format) ? dates.format : ""}
          data={[
            ...(dates.formats.includes(dates.format)
              ? []
              : [
                  {
                    value: "",
                    label: CHOOSE_DATE_FORMAT_LABEL,
                    disabled: true,
                  },
                ]),
            ...dates.formats,
          ]}
          onChange={(event) =>
            onPick({
              field: field.name,
              dateInputFormat: event.currentTarget.value,
            })
          }
        />
      )}
      {stopButton({ line, label }, onStop)}
    </div>
  );
}

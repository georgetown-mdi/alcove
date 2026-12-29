import { useId, useState } from "react";

import { Checkbox, Stack, Text, VisuallyHidden } from "@mantine/core";

import {
  BLANK_COLUMN_LABEL,
  blankColumnHelp,
  blankColumnsSentence,
  notAllowedBlank,
} from "@psi/blankColumns";

import { ColumnName } from "@components/ColumnName";

import type { BlankColumnsControl } from "@psi/blankColumns";
import type { ReactNode } from "react";

/** The "May be blank" checkbox for one column, whose name its accessible name
 * ends with. */
export function BlankColumnCheckbox({
  column,
  named,
  allowed,
  lastFourOnly = false,
  describedBy,
  onAllowed,
}: {
  column: string;
  named: boolean;
  allowed: boolean;
  /** Whether the column holds only the last four digits, rather than nothing. */
  lastFourOnly?: boolean;
  /** The id of the text that says the column is blank, where it is shown. */
  describedBy?: string | undefined;
  onAllowed: (allowed: boolean) => void;
}) {
  return (
    <Checkbox
      label={
        <>
          {BLANK_COLUMN_LABEL}
          {named ? (
            <>
              : <ColumnName name={column} />
            </>
          ) : (
            <VisuallyHidden component="span">
              : <ColumnName name={column} />
            </VisuallyHidden>
          )}
        </>
      }
      description={blankColumnHelp(lastFourOnly)}
      checked={allowed}
      aria-describedby={describedBy}
      onChange={(event) => onAllowed(event.currentTarget.checked)}
    />
  );
}

/**
 * What is shown for a column that is blank or allowed to be: that it is blank,
 * while it is not allowed to be, and the "May be blank" checkbox. Nothing for
 * any other column. A column list wraps it in a row of its table with `row`,
 * under the row that names the column; elsewhere `named` shows the name in the
 * checkbox's label.
 */
export function BlankColumnRow({
  column,
  control,
  named = false,
  row = (content) => content,
}: {
  column: string;
  control: BlankColumnsControl;
  named?: boolean;
  row?: (content: ReactNode) => ReactNode;
}) {
  const problemId = useId();
  // Unticking the box of a column that has values leaves nothing to show, and
  // would take the box from under the person's focus.
  const [unticked, setUnticked] = useState(false);
  const allowed = control.allowed.includes(column);
  const blank = control.blank.filter(({ name }) => name === column);
  const problem = notAllowedBlank(blank, control.allowed);
  if (!allowed && !unticked && problem.length === 0) return null;
  return row(
    <Stack gap={4}>
      {problem.length > 0 && (
        <Text size="sm" c="error" id={problemId}>
          {blankColumnsSentence(problem)}
        </Text>
      )}
      <BlankColumnCheckbox
        column={column}
        named={named}
        allowed={allowed}
        lastFourOnly={blank.some(({ lastFourOnly }) => lastFourOnly === true)}
        describedBy={problem.length > 0 ? problemId : undefined}
        onAllowed={(allow) => {
          setUnticked(!allow);
          control.onAllowed(column, allow);
        }}
      />
    </Stack>,
  );
}

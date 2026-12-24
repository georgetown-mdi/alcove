import { useLayoutEffect, useRef, useState } from "react";

import { Stack, Table, Text } from "@mantine/core";

import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import styles from "@styles/app.module.css";

import { DisclosureSection } from "./DisclosureSection";

import type { CSVFirstRows } from "@alcove/csv/file";

/** The most characters of one header or cell the table shows. */
const CELL_MAX_DISPLAY_LENGTH = 60;

type FirstRowsRead = CSVFirstRows | "reading" | "failed";

/**
 * "Show the first rows": the chosen file's first rows as a small table under its
 * column headers. Closed until the operator opens it, so their records are not on
 * a shared screen unasked, and closed again when `file` or `csvDelimiter` changes.
 *
 * The rows are read on opening and held only while open. Headers and cells are
 * file content, shown through the display escape.
 */
export function FirstRows({
  file,
  csvDelimiter,
  readRows,
}: {
  /** The chosen file as its owner holds it, compared by identity. */
  file: object;
  /** The field delimiter `readRows` reads the file by. Omitted where choosing
   * another gives a new `file`. */
  csvDelimiter?: string;
  readRows: () => Promise<CSVFirstRows>;
}) {
  const [read, setRead] = useState<FirstRowsRead>();
  const readId = useRef(0);
  const [shown, setShown] = useState({ file, csvDelimiter });
  if (shown.file !== file || shown.csvDelimiter !== csvDelimiter) {
    setShown({ file, csvDelimiter });
    setRead(undefined);
  }
  // A read still in flight for a replaced file, or after unmount, is dropped.
  // The cleanup runs in the commit that replaces the file, before the read can settle.
  useLayoutEffect(
    () => () => {
      readId.current += 1;
    },
    [file, csvDelimiter],
  );

  async function toggle(open: boolean) {
    const id = ++readId.current;
    if (!open) {
      setRead(undefined);
      return;
    }
    setRead("reading");
    const outcome = await readRows().catch(() => "failed" as const);
    if (id === readId.current) setRead(outcome);
  }

  return (
    <DisclosureSection
      label="Show the first rows"
      open={read !== undefined}
      onToggle={(open) => void toggle(open)}
    >
      <FirstRowsBody read={read} />
    </DisclosureSection>
  );
}

function FirstRowsBody({ read }: { read: FirstRowsRead | undefined }) {
  if (read === undefined) return null;
  if (read === "reading")
    return (
      <Text size="sm" c="dimmed" role="status" mt="xs">
        Reading the first rows...
      </Text>
    );
  if (read === "failed")
    return (
      <Text size="sm" c="error" role="alert" mt="xs">
        The first rows could not be read. Check that the file is still there and
        is a CSV, then choose it again.
      </Text>
    );
  if (read.columns.length === 0)
    return (
      <Text size="sm" mt="xs">
        This file is empty.
      </Text>
    );
  return (
    <Stack gap="xs" mt="xs">
      {/* A tab stop, so a keyboard user can scroll a wide table (WCAG 2.1.1). */}
      <div
        className={styles.tableScroll}
        role="region"
        aria-label="First rows"
        tabIndex={0}
      >
        <Table
          className={styles.firstRows}
          aria-label="First rows of the file"
          withTableBorder
        >
          <Table.Thead>
            <Table.Tr>
              {read.columns.map((column, index) => (
                <Table.Th key={index} scope="col">
                  {cellText(column)}
                </Table.Th>
              ))}
            </Table.Tr>
          </Table.Thead>
          <Table.Tbody>
            {read.rows.map((row, rowIndex) => (
              <Table.Tr key={rowIndex}>
                {row.map((cell, index) => (
                  <Table.Td key={index}>{cellText(cell)}</Table.Td>
                ))}
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </div>
      {read.rows.length === 0 && (
        <Text size="sm">This file has no rows under its column headers.</Text>
      )}
    </Stack>
  );
}

function cellText(value: string) {
  return sanitizeForDisplay(value, { maxLength: CELL_MAX_DISPLAY_LENGTH });
}

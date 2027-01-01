import styles from "@styles/app.module.css";

import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import type { ReactNode } from "react";

/**
 * One read-only row in the configuration view: a term and its display value. A
 * `values` list renders as a list; a `muted` value renders in the empty-state
 * voice ("None").
 *
 * The value fields are {@link Displayable}, not `string`: a row built from a
 * partner-authored value (a linkage-key name, a legal-agreement reference, a
 * rendezvous locator) must pass the display boundary first, since JSX escaping
 * alone does not stop a bidi override, zero-width joiner, or homoglyph. `label`,
 * `muted`, and `note` stay plain `string` -- this app's own fixed copy.
 */
export interface ConfigRow {
  label: string;
  value?: Displayable;
  values?: ReadonlyArray<Displayable>;
  muted?: string;
  /** A caveat qualifying what the row's value asserts, rendered below it. */
  note?: string;
}

/**
 * Renders one read-only configuration row: a term and its value, its value
 * list, or its muted empty state.
 *
 * A value list renders one entry per item, never joined, since a partner- or
 * operator-authored name could contain the separator. Keyed by index because a
 * name is not unique across entries.
 *
 * A caveat (`row.note`) renders below the value, on its own line: it is this
 * app's own fixed copy, not a value the partner or operator chose (those reach
 * the row through `row.value` / `row.values` / `row.muted` instead). `action`
 * is a control over the row, last.
 *
 * It renders in a {@link ConfigRowList}.
 */
function ConfigRowItem({ row, action }: { row: ConfigRow; action: ReactNode }) {
  return (
    <div className={styles.dlRow}>
      <dt className={styles.dlLabel}>{row.label}</dt>
      {row.values !== undefined ? (
        <dd className={styles.dlValues}>
          <ul className={styles.dlValueList}>
            {row.values.map((entry, index) => (
              <li key={index}>{entry}</li>
            ))}
          </ul>
        </dd>
      ) : row.muted !== undefined ? (
        <dd className={styles.sub}>{row.muted}</dd>
      ) : (
        <dd>{row.value}</dd>
      )}
      {row.note !== undefined && (
        <dd className={`${styles.dlNote} ${styles.small} ${styles.sub}`}>
          {row.note}
        </dd>
      )}
      {action !== undefined && <dd className={styles.dlNote}>{action}</dd>}
    </div>
  );
}

/** The description list of {@link ConfigRowItem} rows, each with what
 * `actionAt` gives for its place. */
export function ConfigRowList({
  rows,
  actionAt,
}: {
  rows: ReadonlyArray<ConfigRow>;
  actionAt?: (index: number) => ReactNode;
}) {
  return (
    <dl className={styles.dlList}>
      {rows.map((row, index) => (
        <ConfigRowItem key={row.label} row={row} action={actionAt?.(index)} />
      ))}
    </dl>
  );
}

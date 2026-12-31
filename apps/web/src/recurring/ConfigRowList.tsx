import styles from "@styles/app.module.css";

import type { ConfigRow } from "./managedDetailModel";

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
 * the row through `row.value` / `row.values` / `row.muted` instead).
 *
 * It renders in a {@link ConfigRowList}.
 */
function ConfigRowItem({ row }: { row: ConfigRow }) {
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
    </div>
  );
}

/** The description list of {@link ConfigRowItem} rows. */
export function ConfigRowList({ rows }: { rows: ReadonlyArray<ConfigRow> }) {
  return (
    <dl className={styles.dlList}>
      {rows.map((row) => (
        <ConfigRowItem key={row.label} row={row} />
      ))}
    </dl>
  );
}

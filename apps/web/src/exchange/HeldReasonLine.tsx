import styles from "@styles/app.module.css";

import type { HeldReason } from "@psi/heldReason";

/** The line beside a button a step holds: gray while something is not filled in
 * yet, red where a value or a file was refused. */
export function HeldReasonLine({
  reason,
  id,
  testId,
}: {
  reason: HeldReason;
  /** For a button that names the line as its description. */
  id?: string;
  testId?: string;
}) {
  return (
    <p
      id={id}
      data-testid={testId}
      className={
        reason.kind === "refused"
          ? `${styles.statusLine} ${styles.statusLineDanger}`
          : styles.statusLine
      }
    >
      {reason.line}
    </p>
  );
}

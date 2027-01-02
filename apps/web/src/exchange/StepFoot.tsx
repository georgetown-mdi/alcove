import styles from "@styles/app.module.css";

import { HeldReasonLine } from "./HeldReasonLine";
import { ResetToDefaultsButton } from "./ResetToDefaultsButton";

import type { ComponentProps, ReactNode } from "react";

/** The row that ends a step: its main action, then "Reset to defaults" and the
 * reason the action is held, each where the step has one. */
export function StepFoot({
  children,
  reset,
  held,
}: {
  /** The main action. */
  children: ReactNode;
  reset?: ComponentProps<typeof ResetToDefaultsButton>;
  held?: ComponentProps<typeof HeldReasonLine> | undefined;
}) {
  return (
    <div className={styles.workFoot}>
      {children}
      {reset !== undefined && <ResetToDefaultsButton {...reset} />}
      {held !== undefined && <HeldReasonLine {...held} />}
    </div>
  );
}

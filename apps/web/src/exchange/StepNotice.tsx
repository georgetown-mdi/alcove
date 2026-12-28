import styles from "@styles/app.module.css";

/** What a step says first, in a region that is there before its text, so that
 * a notice arriving while the step is shown is spoken. */
export function StepNotice({ notice }: { notice: string | undefined }) {
  return (
    <div
      role="status"
      className={notice === undefined ? undefined : styles.callout}
    >
      {notice !== undefined && <p>{notice}</p>}
    </div>
  );
}

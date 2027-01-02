import { ConfigRowList } from "@components/ConfigRowList";
import styles from "@styles/app.module.css";
import { termsChangeRows } from "@alcove/consent/termsChangeRows";

import type { TermsSummaryOutput } from "@alcove/cli-contract";

/** What a partner's changed terms change, in the command line's own sentences
 * and the rows the web app shows a saved exchange's in, those that change
 * first. */
export function CliTermsSummary({ summary }: { summary: TermsSummaryOutput }) {
  return (
    <div className={styles.termsSummary}>
      <ConfigRowList rows={termsChangeRows(summary, "last")} />
    </div>
  );
}

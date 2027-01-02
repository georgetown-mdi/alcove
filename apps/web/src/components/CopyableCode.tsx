import { Button, CopyButton } from "@mantine/core";

import styles from "@styles/app.module.css";

/**
 * A preformatted, copyable block: the configuration or command shown whole (with
 * horizontal scroll for long lines, or wrapping them where `wrap` asks for it)
 * beside a copy button. Every handoff surface
 * that gives an operator something to paste at a command line uses this one.
 *
 * The clipboard check covers a non-secure origin, where the block is still
 * selectable by hand.
 */
export function CopyableCode({
  code,
  ariaLabel,
  wrap = false,
}: {
  code: string;
  /** What the block holds, named for the copy button's accessible label. */
  ariaLabel: string;
  /** For prose, whose line breaks mean nothing to what reads it. */
  wrap?: boolean;
}) {
  return (
    <div className={styles.handoffCodeRow}>
      {/* A tab stop, so a keyboard user can scroll a line wider than the
          block (WCAG 2.1.1). */}
      <pre
        className={`${styles.handoffCode} ${styles.mono} ${wrap ? styles.handoffCodeWrapped : ""}`}
        tabIndex={wrap ? undefined : 0}
      >
        {code}
      </pre>
      {
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        typeof navigator !== "undefined" && navigator.clipboard ? (
          <CopyButton value={code} timeout={1500}>
            {({ copied, copy }) => (
              <Button
                variant="default"
                size="compact-sm"
                onClick={copy}
                aria-label={
                  copied ? `${ariaLabel} copied` : `Copy ${ariaLabel}`
                }
              >
                {copied ? "Copied" : "Copy"}
              </Button>
            )}
          </CopyButton>
        ) : null
      }
    </div>
  );
}

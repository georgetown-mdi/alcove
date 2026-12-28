import { useId } from "react";

import { Group, Text } from "@mantine/core";

import { BusyButton } from "@components/BusyButton";
import styles from "@styles/app.module.css";

/** How a page that holds an opened alcove.yaml makes the writes to it that a
 * stopped run's step offers. */
export interface ConfigurationRewrites {
  /** Makes `write`, or nothing while {@link heldReason} holds it. Nothing
   * starts from the opened configuration until it is answered, also once the
   * step is left. */
  run: (write: () => Promise<void>) => Promise<void>;
  /** Why no write may be made: during a start, while another write is not
   * confirmed, or while the steps hold a change the file does not, which the
   * read after the write would drop. */
  heldReason: string | undefined;
}

/** A stopped run's control that rewrites alcove.yaml. A page that holds no
 * opened configuration passes no `rewrites`, and nothing there holds it. */
export function ConfigurationRewriteButton({
  label,
  loading,
  rewrites,
  write,
}: {
  label: string;
  loading: boolean;
  rewrites: ConfigurationRewrites | undefined;
  write: () => Promise<void>;
}) {
  const heldReasonId = useId();
  const heldReason = rewrites?.heldReason;
  return (
    <>
      <Group mt="sm">
        <BusyButton
          className={styles.wrapLabel}
          busy={loading}
          disabled={heldReason !== undefined}
          aria-describedby={heldReason === undefined ? undefined : heldReasonId}
          onClick={() =>
            void (rewrites === undefined ? write() : rewrites.run(write))
          }
        >
          {label}
        </BusyButton>
      </Group>
      {heldReason !== undefined && (
        <Text size="sm" mt="xs" id={heldReasonId}>
          {heldReason}
        </Text>
      )}
    </>
  );
}

import { Alert, Text } from "@mantine/core";
import { IconAlertTriangle } from "@tabler/icons-react";

import styles from "@styles/app.module.css";

/** A warning the command line printed while it did what was asked, shown
 * beside the result. `notice` is already escaped, its line breaks kept. */
export function CliWarningAlert({ notice }: { notice: string }) {
  return (
    <Alert
      color="warn"
      role="presentation"
      classNames={{ body: styles.wrapLongText }}
      icon={<IconAlertTriangle aria-hidden />}
    >
      <Text size="sm" style={{ whiteSpace: "pre-line" }}>
        {notice}
      </Text>
    </Alert>
  );
}

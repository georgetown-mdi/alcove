import { Alert } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";

import type { AlertContent } from "@components/csvIntake";
import type { ReactNode } from "react";

/**
 * Why the last press of Create made nothing, under the review step. An app
 * passes in what it offers beside the message.
 */
export function CreateAlertNotice({
  alert,
  children,
}: {
  alert: AlertContent;
  children?: ReactNode;
}) {
  return (
    <Alert
      role="alert"
      color="error"
      title={alert.title}
      icon={<IconAlertCircle />}
      mt="md"
    >
      <span style={{ whiteSpace: "pre-line" }}>{alert.message}</span>
      {children}
    </Alert>
  );
}

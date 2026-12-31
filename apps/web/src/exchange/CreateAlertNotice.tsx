import { IconAlertCircle } from "@tabler/icons-react";

import { SpokenAlert } from "@components/SpokenAlert";

import type { AlertContent } from "@components/csvIntake";
import type { ReactNode } from "react";

/**
 * Why the last press of Create made nothing, under the review step. An app
 * passes in what it says after the message, and the buttons it offers.
 */
export function CreateAlertNotice({
  alert,
  children,
  controls,
  retrying,
}: {
  alert: AlertContent;
  children?: ReactNode;
  controls?: ReactNode;
  retrying?: boolean;
}) {
  return (
    <SpokenAlert
      color="error"
      title={alert.title}
      icon={<IconAlertCircle />}
      controls={controls}
      retrying={retrying}
      mt="md"
    >
      <span style={{ whiteSpace: "pre-line" }}>{alert.message}</span>
      {children}
    </SpokenAlert>
  );
}

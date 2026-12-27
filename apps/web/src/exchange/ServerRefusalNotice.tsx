import { useCallback, useRef, useState } from "react";

import { Alert, Button, VisuallyHidden } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";

import { SERVER_REFUSAL_RETRIES } from "@psi/transport/serverRefusalRetry";

import type {
  OnServerRefusalWait,
  ServerRefusal,
  ServerRefusalWait,
} from "@psi/transport/serverRefusalRetry";
import type { ReactElement } from "react";

/** The control that ends the wait, and the run with it. */
export const STOP_TRYING_LABEL = "Stop trying";

/** What the page says of each kind of refusal while it waits. */
export const SERVER_REFUSAL_TEXT: Readonly<Record<ServerRefusal, string>> = {
  stated:
    "The SFTP server is refusing connections from the SFTP relay for a short " +
    "time. This can follow someone else's failed sign-ins.",
  unstated:
    "The SFTP server dropped the SFTP relay's connection before answering. " +
    "It may be refusing connections for a short time, which can follow " +
    "someone else's failed sign-ins.",
};

const RETRY_TIME = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

function waitText({ refusal, retryAt, retry }: ServerRefusalWait): string {
  return (
    `${SERVER_REFUSAL_TEXT[refusal]} This page tries again at ` +
    `${RETRY_TIME.format(retryAt)} (try ${retry} of ${SERVER_REFUSAL_RETRIES}).`
  );
}

/**
 * The wait of an SFTP run whose server refuses the relay's connection, for a
 * run a person started: `onServerRefusalWait` takes each wait, and the caller
 * renders `notice` for as long as the run's page shows, since its polite
 * region has to stand before its text arrives. Focus left on the stop control
 * as the wait ends goes to the notice's place on the page.
 */
export function useServerRefusalNotice(): {
  onServerRefusalWait: OnServerRefusalWait;
  notice: ReactElement;
} {
  const [wait, setWait] = useState<ServerRefusalWait>();
  const place = useRef<HTMLDivElement>(null);

  const onServerRefusalWait = useCallback<OnServerRefusalWait>((next) => {
    if (
      next === undefined &&
      place.current?.contains(document.activeElement) === true
    )
      place.current.focus();
    setWait(next);
  }, []);

  const text = wait === undefined ? "" : waitText(wait);
  const notice = (
    <div ref={place} tabIndex={-1}>
      <VisuallyHidden role="status" aria-live="polite" aria-atomic="true">
        {text}
      </VisuallyHidden>
      {wait !== undefined && (
        <Alert
          color="info"
          icon={<IconInfoCircle aria-hidden />}
          role="presentation"
          mb="md"
          data-testid="server-refusal-wait"
        >
          <p style={{ margin: 0 }}>{text}</p>
          <Button mt="sm" variant="default" onClick={wait.stop}>
            {STOP_TRYING_LABEL}
          </Button>
        </Alert>
      )}
    </div>
  );
  return { onServerRefusalWait, notice };
}

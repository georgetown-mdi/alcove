import { useLayoutEffect, useRef, useState } from "react";

import { Alert, Button, VisuallyHidden } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";

import {
  SERVER_REFUSAL_RETRIES,
  SERVER_REFUSAL_TEXT,
} from "@psi/transport/serverRefusalRetry";

import type {
  OnServerRefusalWait,
  ServerRefusalWait,
} from "@psi/transport/serverRefusalRetry";
import type { ReactElement, RefObject } from "react";

/** The control that ends the wait, and the run with it. */
export const STOP_TRYING_LABEL = "Stop trying";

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
 * run a person started. Render it for as long as the run's page shows, since
 * its polite region has to stand before its text arrives. Focus left on the
 * stop control as the wait ends goes to the notice's place on the page.
 */
export function ServerRefusalNotice({
  wait,
}: {
  wait: ServerRefusalWait | undefined;
}) {
  const place = useRef<HTMLDivElement>(null);
  return (
    <div ref={place} tabIndex={-1}>
      <VisuallyHidden role="status" aria-live="polite" aria-atomic="true">
        {wait === undefined ? "" : waitText(wait)}
      </VisuallyHidden>
      {wait !== undefined && <WaitAlert wait={wait} place={place} />}
    </div>
  );
}

function WaitAlert({
  wait,
  place,
}: {
  wait: ServerRefusalWait;
  place: RefObject<HTMLDivElement | null>;
}) {
  // A layout effect's cleanup runs while the control is still in the page.
  useLayoutEffect(
    () => () => {
      if (place.current?.contains(document.activeElement) === true)
        place.current.focus();
    },
    [place],
  );
  return (
    <Alert
      color="info"
      icon={<IconInfoCircle aria-hidden />}
      role="presentation"
      mb="md"
      data-testid="server-refusal-wait"
    >
      <p style={{ margin: 0 }}>{waitText(wait)}</p>
      <Button mt="sm" variant="default" onClick={wait.stop}>
        {STOP_TRYING_LABEL}
      </Button>
    </Alert>
  );
}

/** {@link ServerRefusalNotice} for a run its own page holds:
 * `onServerRefusalWait` takes each wait, and the caller renders `notice`. */
export function useServerRefusalNotice(): {
  onServerRefusalWait: OnServerRefusalWait;
  notice: ReactElement;
} {
  const [wait, setWait] = useState<ServerRefusalWait>();
  return {
    onServerRefusalWait: setWait,
    notice: <ServerRefusalNotice wait={wait} />,
  };
}

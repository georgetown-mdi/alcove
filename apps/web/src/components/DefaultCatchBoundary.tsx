import { useEffect, useRef, useState } from "react";

import { Button, Group, Stack, Text } from "@mantine/core";

import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { Link, useRouter } from "@tanstack/react-router";

import { AppPage } from "@components/AppPage";
import { isConsoleBuild } from "@utils/clientConfig";
import styles from "@styles/app.module.css";
import { whenDiagnostic } from "@utils/diagnostics";

import { DisclosureSection } from "./DisclosureSection";
import { useOnlineStatus } from "./useOnlineStatus";

import type { ErrorComponentProps } from "@tanstack/react-router";

const HEADING = "This page could not be shown";

/** The page shown in place of one that failed with an unexpected error. */
export function DefaultCatchBoundary({
  error,
}: Pick<ErrorComponentProps, "error">) {
  const router = useRouter();
  const online = useOnlineStatus();
  const [messageShown, setMessageShown] = useState(import.meta.env.DEV);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const message = sanitizeErrorForDisplay(error);

  // The failed page took the focused control with it.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  // Dev-gated: the raw Error's message, cause chain, and `.stack` can hold
  // partner- or server-controlled bytes, so a production browser console logs
  // none of it, while a developer (or a deployed client with the diagnostics
  // toggle on) gets the whole object for debugging. The on-screen render below
  // is sanitized separately.
  whenDiagnostic(() => console.error("DefaultCatchBoundary Error:", error));

  // Rendered outside any route layout, so it supplies its own <main> landmark
  // and padding, and the document title.
  return (
    <AppPage>
      <title>{`${HEADING} - Alcove`}</title>
      <Stack component="main" gap="sm" p="xl">
        <h1 tabIndex={-1} ref={headingRef}>
          {HEADING}
        </h1>
        {/* The error alone ("Failed to fetch") does not say the browser is
            offline, the likeliest cause here, so name that state and its
            recovery. The console's page comes from this machine and is not
            stored, so neither holds there. */}
        {online || isConsoleBuild() ? (
          <p>
            Alcove ran into an unexpected error. Try again. If that does not
            help, go back or start over.
          </p>
        ) : (
          <p>
            This device is offline. A part of Alcove this browser has not stored
            yet cannot be opened without a connection. Reconnect and open it
            once, and it will open offline after that.
          </p>
        )}
        <Group gap="sm">
          <Button
            onClick={() => {
              void router.invalidate();
            }}
          >
            Try again
          </Button>
          <Button variant="default" onClick={() => window.history.back()}>
            Go back
          </Button>
          <Button component={Link} to="/" variant="default">
            Start over
          </Button>
        </Group>
        <DisclosureSection
          label="Error message"
          open={messageShown}
          onToggle={setMessageShown}
        >
          <Text
            size="sm"
            ff="monospace"
            className={styles.wrapLongText}
            style={{ whiteSpace: "pre-line" }}
            data-testid="error-message"
          >
            {message}
          </Text>
        </DisclosureSection>
      </Stack>
    </AppPage>
  );
}

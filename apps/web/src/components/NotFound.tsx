import { useEffect, useState } from "react";

import { Link } from "@tanstack/react-router";

import { Button, Group, Stack, Text } from "@mantine/core";

import { AppPage } from "@components/AppPage";

import type { ReactNode } from "react";

const HEADING = "Page not found";
const TITLE = `${HEADING} - Alcove`;

export function NotFound({ children }: { children?: ReactNode }) {
  // No route's head names this page. The title it replaces goes back when the
  // page is left, since the next route's may be the same one, which React then
  // does not write again.
  useEffect(() => {
    const replaced = document.title;
    document.title = TITLE;
    return () => {
      if (document.title === TITLE) document.title = replaced;
    };
  }, []);

  // A page opened in a tab of its own has none to go back to.
  const [canGoBack, setCanGoBack] = useState(false);
  useEffect(() => setCanGoBack(window.history.length > 1), []);

  // Rendered outside any route layout, so it supplies its own <main> landmark
  // and padding.
  return (
    <AppPage>
      <Stack component="main" gap="sm" p="xl">
        <h1>{HEADING}</h1>
        {children ?? (
          <Text c="dimmed">The page you are looking for does not exist.</Text>
        )}
        <Group gap="sm">
          {canGoBack && (
            <Button variant="default" onClick={() => window.history.back()}>
              Go back
            </Button>
          )}
          <Button component={Link} to="/">
            Start over
          </Button>
        </Group>
      </Stack>
    </AppPage>
  );
}

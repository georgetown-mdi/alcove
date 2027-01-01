/// <reference types="vite/client" />
import {
  HeadContent,
  Outlet,
  Scripts,
  createRootRoute,
} from "@tanstack/react-router";
import { TanStackRouterDevtools } from "@tanstack/react-router-devtools";

import "@mantine/core/styles.css";
import "@mantine/dropzone/styles.css";
import { MantineProvider, mantineHtmlProps } from "@mantine/core";

import { APP_COLOR_SCHEME, cssVariablesResolver, mantineTheme } from "@theme";
import { AppShellStatus } from "@components/AppShellStatus";
import { DefaultCatchBoundary } from "@components/DefaultCatchBoundary";
import { NotFound } from "@components/NotFound";
import { PendingInvitationPrune } from "@exchange/PendingInvitationPrune";
import { QuestionsOverPages } from "@components/QuestionsOverPages";
import { RemovedExchangePrune } from "@components/RemovedExchangePrune";
import { ScheduledExchangeRunner } from "@components/ScheduledExchangeRunner";
import { rootDocumentHead } from "@utils/documentHead";

import type { ReactNode } from "react";

export const Route = createRootRoute({
  head: () => ({
    meta: [...rootDocumentHead.meta],
    links: [...rootDocumentHead.links],
  }),
  // The root's error component replaces RootComponent, document included, so
  // it renders a document of its own.
  errorComponent: (props) => (
    <DocumentShell head={<ErrorDocumentHead />}>
      <DefaultCatchBoundary {...props} />
    </DocumentShell>
  ),
  notFoundComponent: () => <NotFound />,
  component: RootComponent,
});

function RootComponent() {
  // Every route renders on the console, which supplies its own page surface and
  // landmarks (see AppPage/WorkShell), so the root gives the whole viewport to
  // the route Outlet with no shared wrapper.
  return (
    <RootDocument>
      <Outlet />
    </RootDocument>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <DocumentShell head={<HeadContent />}>
      <AppShellStatus />
      <ScheduledExchangeRunner />
      <PendingInvitationPrune />
      <RemovedExchangePrune />
      {children}
      <TanStackRouterDevtools position="bottom-right" />
      <Scripts />
    </DocumentShell>
  );
}

/** The document every page renders in, the error page included: its language,
 * head, and theme, and the questions a run asks over it. */
function DocumentShell({
  head,
  children,
}: Readonly<{ head: ReactNode; children: ReactNode }>) {
  return (
    <html lang="en" {...mantineHtmlProps}>
      <head>{head}</head>
      <body>
        <MantineProvider
          theme={mantineTheme}
          cssVariablesResolver={cssVariablesResolver}
          defaultColorScheme={APP_COLOR_SCHEME}
        >
          {children}
          <QuestionsOverPages />
        </MantineProvider>
      </body>
    </html>
  );
}

/** The app's own head without its title, which DefaultCatchBoundary supplies:
 * HeadContent would give the title of the page that failed. */
function ErrorDocumentHead() {
  return (
    <>
      {rootDocumentHead.meta
        .filter((entry) => !("title" in entry))
        .map((entry) => (
          <meta key={JSON.stringify(entry)} {...entry} />
        ))}
      {rootDocumentHead.links.map((entry) => (
        <link key={JSON.stringify(entry)} {...entry} />
      ))}
    </>
  );
}

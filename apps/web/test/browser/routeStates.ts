/// <reference types="vite/client" />

import { Fragment, createElement } from "react";
import { expect, onTestFinished } from "vitest";

import { page } from "vitest/browser";

import {
  AppShellStatus,
  resetAutomaticApplyNotice,
} from "@components/AppShellStatus";
import { SavedExchanges, SavedExchangesHome } from "@recurring/SavedExchanges";
import {
  announceAppShellReload,
  noteAutomaticAppShellUpdate,
  resetAppShellUpdate,
} from "@utils/appShellUpdate";
import {
  clearManagedExchanges,
  createManagedExchange,
  recordManagedExchangeLastRun,
} from "@psi/managed/managedExchangeStore";
import {
  createSigningIdentity,
  deleteSigningIdentity,
} from "@psi/signingIdentityStore";
import {
  holdAppShellUpdateHere,
  resetAppShellUpdateHold,
} from "@utils/appShellUpdateHold";
import { APP_UPDATE_HOLDERS } from "@utils/appUpdateHolder";
import { AUTOMATIC_UPDATE_APPLIED_TEXT } from "@components/appShellUpdateCopy";
import { encodeInvitation } from "@alcove/core/config/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { DefaultCatchBoundary } from "@components/DefaultCatchBoundary";
import { WebInviterScreen as InviterScreen } from "@exchange/WebInviterScreen";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { NotFound } from "@components/NotFound";
import { VerifyReceiptScreen } from "@exchange/VerifyReceiptScreen";
import { WebAcceptorScreen } from "@exchange/WebAcceptorScreen";
import { WebDirectExchangeScreen } from "@exchange/WebDirectExchangeScreen";
import { WebLobby } from "@exchange/WebLobby";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { createManagedSftpExchange } from "@psi/managed/managedSftpClientKey";

import { restoreConnectivity, setConnectivity } from "./connectivity";
import { flushPendingUpdates } from "./renderApp";
import { pageWithUpdateWaiting } from "./waitingAppUpdate";

import type { AppMount } from "./renderApp";
import type { InvitationToken } from "@alcove/core/config/invitation";
import type { ReactNode } from "react";

// The state each route the app declares lands in, the error states a route can
// land in instead, and what the root shows above or in place of any route, on
// the hosted profile: what the accessibility rule scan, the contrast sweep and
// the layout suites mount. A suite using these mocks the router, the rendezvous
// and the run lifecycle (moduleMocks.ts), and calls leaveRouteState after each
// state.

/** A ready invitation whose terms review is the acceptor route's landing state. */
export async function acceptToken(): Promise<string> {
  const token: InvitationToken = {
    version: "1",
    linkageTerms: {
      ...getDefaultLinkageTerms("County Health Department"),
      linkageFields: [{ name: "firstName", type: "first_name" }],
      linkageKeys: [{ name: "first", elements: [{ field: "firstName" }] }],
    },
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3600 * 1000).toISOString(),
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  };
  return encodeInvitation(token);
}

async function savedExchangeId(): Promise<string> {
  const created = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
  return created.id;
}

/** A saved exchange with three recorded runs whose own relay names a TURN
 * url: the state that shows the run history list and the relay registration
 * section. */
async function exchangeWithRunsId(): Promise<string> {
  const created = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    ownRelay: {
      turn: ["turns:relay.example.org:443?transport=tcp"],
      stun: [],
    },
  });
  for (const [at, failureKind] of [
    ["2026-07-01T10:00:00.000Z", "input"],
    ["2026-07-08T10:00:00.000Z", "transport"],
  ] as const)
    await recordManagedExchangeLastRun(
      created.id,
      { at, outcome: "failed", failureKind },
      Date.parse(at),
    );
  await recordManagedExchangeLastRun(
    created.id,
    { at: "2026-07-15T10:00:00.000Z", outcome: "missed" },
    Date.parse("2026-07-15T10:00:00.000Z"),
  );
  return created.id;
}

/** A saved exchange on an agreed schedule: the state that shows the schedule
 * form's date, time and number fields. */
async function scheduledExchangeId(): Promise<string> {
  const anchor = new Date(Date.now() + 3_600_000).toISOString();
  const created = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    schedule: {
      anchor,
      intervalDays: 7,
      windowSeconds: 10_800,
      nextWindow: anchor,
      consecutiveMisses: 0,
    },
  });
  return created.id;
}

/** A saved exchange that runs over SFTP and signs its receipts: the state that
 * shows the sign-in key and the receipt setting naming its key. */
async function signingSftpExchangeId(): Promise<string> {
  const name = "County Health Dept";
  const { identity, file } = await createSigningIdentity(name);
  file.discard();
  onTestFinished(() => deleteSigningIdentity(identity.fingerprint));
  const { record } = await createManagedSftpExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: {
        channel: "sftp",
        server: {
          host: "sftp.example.org",
          path: "/exchange",
          username: "riverbend",
          hostKeyFingerprint: `SHA256:${"k".repeat(43)}`,
        },
      },
      linkageTerms: getDefaultLinkageTerms(name),
      signing: { mode: "certificate" },
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    sftpRelayUrl: "wss://relay.example.org/sftp",
    signingIdentity: { kind: "browser", fingerprint: identity.fingerprint },
  });
  return record.id;
}

/** One state a route lands in. */
export interface RouteState {
  /** The route path as the route file declares it. */
  route: string;
  /** What the state is, for the test name. */
  state: string;
  /** The heading the state shows once it has settled. */
  heading: string | RegExp;
  node: () => Promise<ReactNode>;
  /** Text that shows the state has settled, where its heading does not. */
  settled?: string;
}

/** Mounts `state` and waits until it has settled. */
export async function showRouteState(
  app: AppMount,
  { heading, node, settled }: Pick<RouteState, "heading" | "node" | "settled">,
): Promise<void> {
  app.render(await node());
  await expect
    .element(page.getByRole("heading", { level: 1, name: heading }))
    .toBeInTheDocument();
  if (settled !== undefined)
    await expect.element(page.getByText(settled).first()).toBeInTheDocument();
  await flushPendingUpdates();
}

/** Unmounts the state `app` shows and undoes what its `node` set up. */
export async function leaveRouteState(app: AppMount): Promise<void> {
  await flushPendingUpdates();
  app.unmount();
  window.location.hash = "";
  window.localStorage.clear();
  restoreConnectivity();
  resetAppShellUpdate();
  resetAppShellUpdateHold();
  resetAutomaticApplyNotice();
  await clearManagedExchanges();
}

/** The status strip as the root renders it, above a page. */
function stripAbovePage(): ReactNode {
  return createElement(
    Fragment,
    null,
    createElement(AppShellStatus),
    createElement(NotFound),
  );
}

/** The strip over a browser with no connection. */
export const OFFLINE_STRIP_STATE: RouteState = {
  route: "(status strip)",
  state: "offline",
  heading: "Page not found",
  settled: "Running an exchange needs a connection.",
  node: () => {
    setConnectivity(false);
    return Promise.resolve(stripAbovePage());
  },
};

/** The error page, its message longer than a line and without a space to break
 * at. The message is open, as a development build opens it. */
export const ERROR_PAGE_STATE: RouteState = {
  route: "(unexpected error)",
  state: "online, a long message",
  heading: "This page could not be shown",
  settled: "Failed to fetch dynamically imported module",
  node: () =>
    Promise.resolve(
      createElement(DefaultCatchBoundary, {
        error: new Error(
          `Failed to fetch dynamically imported module: https://alcove.example.org/assets/${"verify-".repeat(60)}.js`,
        ),
      }),
    ),
};

/** Every declared route's landing state on the hosted profile, and the error
 * states a route can land in instead. */
export const ROUTE_STATES: ReadonlyArray<RouteState> = [
  {
    route: "/",
    state: "no saved exchanges",
    heading: /Alcove|encrypted/i,
    node: () => Promise.resolve(createElement(SavedExchangesHome)),
  },
  {
    route: "/",
    state: "a saved exchange",
    heading: "Recurring exchanges",
    node: async () => {
      await savedExchangeId();
      return createElement(SavedExchangesHome);
    },
  },
  {
    route: "/quick",
    state: "landing",
    heading: /./,
    node: () => Promise.resolve(createElement(WebLobby)),
  },
  {
    route: "/exchange",
    state: "first step",
    heading: "Your file",
    node: () => Promise.resolve(createElement(InviterScreen)),
  },
  {
    route: "/accept",
    state: "terms review",
    heading: /County Health Department/,
    node: async () => {
      window.location.hash = await acceptToken();
      return createElement(WebAcceptorScreen);
    },
  },
  {
    route: "/accept",
    state: "an invitation that cannot be read",
    heading: "Accept an invitation",
    node: () => {
      window.location.hash = "not-an-invitation";
      return Promise.resolve(createElement(WebAcceptorScreen));
    },
  },
  {
    route: "/verify",
    state: "nothing loaded",
    heading: "Verify an exchange record",
    node: () => Promise.resolve(createElement(VerifyReceiptScreen)),
  },
  {
    route: "/direct",
    state: "not offered by this deployment",
    heading: "Quick exchange",
    node: () => Promise.resolve(createElement(WebDirectExchangeScreen)),
  },
  {
    route: "/saved/",
    state: "a saved exchange",
    heading: "Recurring exchanges",
    node: async () => {
      await savedExchangeId();
      return createElement(SavedExchanges);
    },
  },
  {
    route: "/saved/$id",
    state: "ready to run",
    heading: "Riverbend quarterly",
    node: async () =>
      createElement(ManagedRunSurface, { id: await savedExchangeId() }),
  },
  {
    route: "/saved/$id",
    state: "an exchange with recorded runs and a relay set",
    heading: "Riverbend quarterly",
    node: async () =>
      createElement(ManagedRunSurface, { id: await exchangeWithRunsId() }),
  },
  {
    route: "/saved/$id",
    state: "an exchange on an agreed schedule",
    heading: "Riverbend quarterly",
    node: async () =>
      createElement(ManagedRunSurface, { id: await scheduledExchangeId() }),
  },
  {
    route: "/saved/$id",
    state: "an exchange over SFTP that signs receipts",
    heading: "Riverbend quarterly",
    node: async () =>
      createElement(ManagedRunSurface, { id: await signingSftpExchangeId() }),
  },
  {
    route: "/saved/$id",
    state: "an exchange that is not stored",
    heading: "Exchange not found",
    node: () =>
      Promise.resolve(createElement(ManagedRunSurface, { id: "no-such-id" })),
  },
  {
    route: "(not found)",
    state: "an address no route matches",
    heading: "Page not found",
    node: () => Promise.resolve(createElement(NotFound)),
  },
  OFFLINE_STRIP_STATE,
  {
    route: "(status strip)",
    state: "a new version ready",
    heading: "Page not found",
    settled: "Reload to use it.",
    node: async () => {
      await pageWithUpdateWaiting();
      return stripAbovePage();
    },
  },
  {
    route: "(status strip)",
    state: "a new version held back",
    heading: "Page not found",
    settled: "Then reload to use it.",
    node: async () => {
      await pageWithUpdateWaiting();
      for (const holder of APP_UPDATE_HOLDERS) holdAppShellUpdateHere(holder);
      return stripAbovePage();
    },
  },
  {
    route: "(status strip)",
    state: "a new version being applied",
    heading: "Page not found",
    settled: "The page reloads in a moment.",
    node: async () => {
      await pageWithUpdateWaiting();
      announceAppShellReload();
      return stripAbovePage();
    },
  },
  {
    route: "(status strip)",
    state: "a new version applied before a scheduled run",
    heading: "Page not found",
    settled: AUTOMATIC_UPDATE_APPLIED_TEXT,
    node: () => {
      noteAutomaticAppShellUpdate();
      return Promise.resolve(stripAbovePage());
    },
  },
  ERROR_PAGE_STATE,
  {
    ...ERROR_PAGE_STATE,
    state: "offline, a long message",
    node: () => {
      setConnectivity(false);
      return ERROR_PAGE_STATE.node();
    },
  },
];

/** The route paths the route files declare, read from their own
 * `createFileRoute` argument; the `/bench` routes and `/relay` are redirects
 * to the primary routes and render nothing of their own. */
export function declaredRoutes(): Array<string> {
  const sources = import.meta.glob<string>("../../src/routes/**/*.tsx", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  return Object.entries(sources)
    .filter(([path]) => !path.endsWith("__root.tsx"))
    .map(([path, source]) => {
      const declared = /createFileRoute\("([^"]+)"\)/.exec(source);
      if (declared === null)
        throw new Error(`${path} declares no createFileRoute path`);
      return declared[1];
    })
    .filter((route) => !route.startsWith("/bench") && route !== "/relay");
}

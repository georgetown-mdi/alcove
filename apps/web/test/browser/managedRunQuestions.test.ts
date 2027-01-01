/// <reference types="@vitest/browser-playwright/context" />

import { Fragment, createElement } from "react";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import "@mantine/core/styles.css";

import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  ACCEPT_TERMS_CHANGE_LABEL,
  TERMS_CHANGE_QUESTION_TITLE,
} from "@recurring/managedTermsChangeModel";
import {
  attendedRunsUnderWay,
  dropRunsOfRemovedExchange,
  resetAttendedRuns,
  stopAttendedRun,
} from "@recurring/attendedRuns";
import {
  clearManagedExchanges,
  createManagedExchange,
  deleteManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { HOST_KEY_CONFIRM_TITLE } from "@exchange/HostKeyConfirmDialog";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { QuestionsOverPages } from "@components/QuestionsOverPages";
import { SavedExchanges } from "@recurring/SavedExchanges";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { focusHeadingOnNavigation } from "@utils/focusHeadingOnNavigation";
import { launchAttendedRun } from "@recurring/attendedRunLauncher";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { acceptorTerms } from "./acceptFixtures";
import { expectConsole } from "./expectedConsole";
import { expectNoAccessibilityViolations } from "./accessibilityRules";
import { expectNoAxeViolations } from "./axeScan";

import type * as ManagedRunDriver from "@psi/managed/managedRunDriver";

/**
 * What a run asks while the person uses another page of the app, under the real
 * router: the question shows there, names its exchange, and only a button, the
 * Close button, Escape or the run's own end answers it.
 */

interface DriverRun {
  config: ManagedRunDriver.ManagedRunDriverConfig;
  fail: (error: unknown) => void;
}

const driver = vi.hoisted(() => ({
  runs: [] as Array<DriverRun>,
}));

// A run that waits on the test: nothing but a stop or `fail` ends it.
vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => ({
  ...(await importOriginal<typeof ManagedRunDriver>()),
  runManagedExchangeInBrowser: (
    config: ManagedRunDriver.ManagedRunDriverConfig,
  ) =>
    new Promise((_resolve, reject) => {
      driver.runs.push({ config, fail: reject });
      config.signal.addEventListener("abort", () =>
        reject(config.signal.reason),
      );
    }),
}));

const app = createAppMount();

beforeEach(async () => {
  driver.runs = [];
  await clearManagedExchanges();
});

afterEach(async () => {
  resetAttendedRuns();
  await flushPendingUpdates();
  app.unmount();
  await clearManagedExchanges();
});

/** Start a run of a new exchange, and return it once it is under way. */
async function startRun(
  label: string,
): Promise<DriverRun & { id: string; again: () => void }> {
  const record = runnableManagedExchangeOrRefuse(
    await createManagedExchange({
      label,
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms: getDefaultLinkageTerms("County Health Dept"),
      }),
      side: "inviter",
      sharedSecret: generateSharedSecret(),
    }),
  );
  const again = () =>
    launchAttendedRun({
      record,
      source: { kind: "file", file: new File([""], "input.csv") },
    });
  const before = driver.runs.length;
  again();
  await expect.poll(() => driver.runs.length).toBe(before + 1);
  return { ...driver.runs[before], id: record.id, again };
}

/** A question asked by `run`, and its answer once there is one. */
type Asked = { answer: boolean | undefined };
type Ask = (run: DriverRun) => Asked;

function answerOf(asked: Promise<boolean> | undefined): Asked {
  const settled: Asked = { answer: undefined };
  void asked?.then((answer) => {
    settled.answer = answer;
  });
  return settled;
}

const askAboutTerms: Ask = ({ config }) =>
  answerOf(
    config.decideTermsChange?.(
      {
        delta: {
          received: { added: ["county"], removed: [] },
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: [],
        },
        partnerTerms: acceptorTerms,
        adoptedTerms: acceptorTerms,
        continuable: true,
      },
      undefined,
      false,
    ),
  );

const askAboutKey: Ask = ({ config }) =>
  answerOf(
    config.confirmPresentedKey?.(
      { fingerprint: "SHA256:abc", keyType: "ssh-ed25519" },
      { host: "sftp.example.org", port: undefined },
    ),
  );

const TRUST_LABEL = "Trust this fingerprint";

/** Show the page at `at`, and return what opens another. */
async function showApp(at: string): Promise<(path: string) => Promise<void>> {
  const root = createRootRoute({
    component: () =>
      createElement(
        Fragment,
        null,
        createElement(Outlet),
        createElement(QuestionsOverPages),
      ),
  });
  const plainPage = (path: string, name: string) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: () =>
        createElement(
          "main",
          null,
          createElement("h1", null, name),
          createElement("button", { type: "button" }, `${name} button`),
        ),
    });
  const exchange = createRoute({
    getParentRoute: () => root,
    path: "/saved/$id",
    component: () =>
      createElement(ManagedRunSurface, { id: exchange.useParams().id }),
  });
  const router = createRouter({
    routeTree: root.addChildren([
      plainPage("/", "First page"),
      plainPage("/second", "Second page"),
      createRoute({
        getParentRoute: () => root,
        path: "/saved",
        component: () => createElement(SavedExchanges),
      }),
      exchange,
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  focusHeadingOnNavigation(router);
  app.render(createElement(RouterProvider, { router: router as never }));
  await expect
    .element(page.getByRole("heading", { level: 1 }))
    .toBeInTheDocument();
  return (path) => router.navigate({ to: path as never });
}

const dialog = () => page.getByRole("dialog");
/** A page's heading, which an open dialog hides from assistive technology. */
const heading = (name: string) =>
  page.getByRole("heading", { level: 1, name, includeHidden: true });
const focusInDialog = () => dialog().element().contains(document.activeElement);
const names = (label: string) =>
  page.getByText(`This is about your exchange "${label}".`, { exact: true });

/** Click on the page beside the open dialog. */
async function clickOutside(): Promise<void> {
  await userEvent.click(
    page.elementLocator(
      document.querySelector(".mantine-Modal-overlay") as HTMLElement,
    ),
    { position: { x: 2, y: 2 } },
  );
}

describe.each<[string, Ask, string, string]>([
  [
    "a partner's changed terms",
    askAboutTerms,
    TERMS_CHANGE_QUESTION_TITLE,
    ACCEPT_TERMS_CHANGE_LABEL,
  ],
  ["a server's key", askAboutKey, HOST_KEY_CONFIRM_TITLE, TRUST_LABEL],
])("a question about %s", (_name, ask, title, yes) => {
  test("shows over another page and names its exchange, and a page change or a click outside answers nothing", async () => {
    const run = await startRun("Riverbend quarterly");
    const open = await showApp("/");
    const asked = ask(run);

    await expect.element(dialog()).toHaveAccessibleName(title);
    await expect.element(names("Riverbend quarterly")).toBeInTheDocument();
    await expect.poll(focusInDialog).toBe(true);
    expect(document.activeElement?.textContent).toContain(
      'This is about your exchange "Riverbend quarterly".',
    );
    expectNoAccessibilityViolations(dialog().element());
    await expectNoAxeViolations(dialog().element());

    await open("/second");
    await expect.element(heading("Second page")).toBeInTheDocument();
    await flushPendingUpdates();
    expect(focusInDialog()).toBe(true);
    await open(`/saved/${run.id}`);
    await expect.element(heading("Riverbend quarterly")).toBeInTheDocument();
    await flushPendingUpdates();
    expect(focusInDialog()).toBe(true);
    await open("/second");
    await clickOutside();
    await flushPendingUpdates();
    await expect.element(dialog()).toHaveAccessibleName(title);
    expect(asked.answer).toBeUndefined();

    await page.getByRole("button", { name: yes }).click();
    await expect.poll(() => asked.answer).toBe(true);
    await expect.element(dialog()).not.toBeInTheDocument();
    await expect.element(heading("Second page")).toHaveFocus();
  });

  test("gives the focus back to the control that had it", async () => {
    const run = await startRun("Riverbend quarterly");
    await showApp("/");
    const button = page.getByRole("button", { name: "First page button" });
    await button.click();
    (button.element() as HTMLElement).focus();
    const asked = ask(run);
    await expect.poll(() => dialog().query() !== null).toBe(true);
    await expect.poll(focusInDialog).toBe(true);

    await userEvent.keyboard("{Escape}");

    await expect.poll(() => asked.answer).toBe(false);
    await expect.element(button).toHaveFocus();
  });
});

test("a question of an exchange with no name says so", async () => {
  const run = await startRun("");
  await showApp("/");
  askAboutTerms(run);
  await expect
    .element(page.getByText("This is about an exchange you have not named."))
    .toBeInTheDocument();
});

test("the questions of two runs are asked one after the other, each answered for its own", async () => {
  const first = await startRun("Riverbend quarterly");
  const second = await startRun("Lakeside monthly");
  await showApp("/");
  const firstAsked = askAboutTerms(first);
  const secondAsked = askAboutKey(second);

  await expect.element(names("Riverbend quarterly")).toBeInTheDocument();
  expect(names("Lakeside monthly").query()).toBeNull();
  await page.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL }).click();

  await expect.element(names("Lakeside monthly")).toBeInTheDocument();
  expect(dialog().elements()).toHaveLength(1);
  await expect.poll(focusInDialog).toBe(true);
  expect(firstAsked.answer).toBe(true);
  expect(secondAsked.answer).toBeUndefined();
  await page.getByRole("button", { name: "Do not trust it" }).click();
  await expect.poll(() => secondAsked.answer).toBe(false);
  await expect.element(heading("First page")).toHaveFocus();
});

describe("a question is withdrawn and answered no, and the next one asked,", () => {
  test.each<[string, (run: DriverRun & { id: string }) => unknown]>([
    ["when its run ends", ({ config }) => config.onExchangeEnded?.()],
    ["when its run is stopped", ({ id }) => stopAttendedRun(id)],
    [
      "when its exchange is removed",
      async ({ id }) => {
        await deleteManagedExchange(id);
        dropRunsOfRemovedExchange(id);
      },
    ],
  ])("%s", async (_name, end) => {
    const first = await startRun("Riverbend quarterly");
    const second = await startRun("Lakeside monthly");
    await showApp("/");
    const firstAsked = askAboutTerms(first);
    const secondAsked = askAboutTerms(second);
    await expect.element(names("Riverbend quarterly")).toBeInTheDocument();

    await end(first);

    await expect.poll(() => firstAsked.answer).toBe(false);
    await expect.element(names("Lakeside monthly")).toBeInTheDocument();
    expect(secondAsked.answer).toBeUndefined();
    const askedAfter = askAboutTerms(first);
    await expect.poll(() => askedAfter.answer).toBe(false);
  });
});

test("a second run of the same exchange does not start while one is under way", async () => {
  const run = await startRun("Riverbend quarterly");
  run.again();
  await flushPendingUpdates();
  expect(driver.runs).toHaveLength(1);
  expect(attendedRunsUnderWay()).toEqual([run.id]);
});

test("a failure met on another page ends the list's status, and shows on the return", async () => {
  expectConsole("error", "Error: the connection dropped");
  const run = await startRun("Riverbend quarterly");
  const open = await showApp("/saved");
  const running = page.getByText("Running now.", { exact: true });
  await expect.element(running).toBeInTheDocument();

  run.fail(new Error("the connection dropped"));

  await expect.element(running).not.toBeInTheDocument();
  await open(`/saved/${run.id}`);
  await expect.element(heading("Riverbend quarterly")).toBeInTheDocument();
  await expect
    .element(page.getByText("The run could not be completed", { exact: true }))
    .toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Stop this run" }))
    .not.toBeInTheDocument();
});

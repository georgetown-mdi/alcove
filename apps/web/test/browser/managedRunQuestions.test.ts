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
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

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
import { appendDisclosureRecordToStore } from "@psi/disclosureAccountingStore";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { focusHeadingOnNavigation } from "@utils/focusHeadingOnNavigation";
import { launchAttendedRun } from "@recurring/attendedRunLauncher";
import { runnableManagedExchangeOrRefuse } from "@psi/managed/managedExchangeRecord";

import { disclosureRecord } from "../utils/disclosureFixtures";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { acceptorTerms } from "./acceptFixtures";
import { expectConsole } from "./expectedConsole";
import { expectNoAccessibilityViolations } from "./accessibilityRules";
import { expectNoAxeViolations } from "./axeScan";
import { untilAnswerable } from "./answerableQuestion";

import type * as ManagedRunDriver from "@psi/managed/managedRunDriver";

/**
 * What a run asks while the person uses another page of the app, under the real
 * router: the question shows there, names its exchange, and only a button, the
 * Close button, Escape or the run's own end answers it, the person's own answer
 * only once the question has shown for a moment.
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

/** Start a run of a new exchange, and return it once it is under way.
 * `partnerIdentity` is what an earlier run here recorded the partner as. */
async function startRun(
  label: string,
  partnerIdentity?: string,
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
  if (partnerIdentity !== undefined)
    await appendDisclosureRecordToStore(
      record.id,
      await disclosureRecord({ partnerIdentity }),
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
      undefined,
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

    await untilAnswerable();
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
    await untilAnswerable();

    await userEvent.keyboard("{Escape}");

    await expect.poll(() => asked.answer).toBe(false);
    await expect.element(button).toHaveFocus();
  });

  test("takes no answer from the person as it comes up, and takes one after", async () => {
    const run = await startRun("Riverbend quarterly");
    await showApp("/");
    const asked = ask(run);
    await expect.element(dialog()).toBeInTheDocument();

    // Clicked and pressed in the page, not through the browser driver, so that
    // all three land well within the delay.
    for (const name of [yes, "Close"])
      (
        page.getByRole("button", { name }).element() as HTMLButtonElement
      ).click();
    await expect.poll(focusInDialog).toBe(true);
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await flushPendingUpdates();
    await expect.element(dialog()).toHaveAccessibleName(title);
    expect(asked.answer).toBeUndefined();

    await untilAnswerable();
    await page.getByRole("button", { name: yes }).click();
    await expect.poll(() => asked.answer).toBe(true);
  });

  test("is answered no at once where it is withdrawn as it comes up", async () => {
    const run = await startRun("Riverbend quarterly");
    await showApp("/");
    const asked = ask(run);
    await expect.element(dialog()).toBeInTheDocument();

    stopAttendedRun(run.id);

    await expect.poll(() => asked.answer, { timeout: 200 }).toBe(false);
  });

  test("a double click answers the first question and not the one behind it", async () => {
    const first = await startRun("Riverbend quarterly");
    const second = await startRun("Lakeside monthly");
    await showApp("/");
    const firstAsked = ask(first);
    const secondAsked = ask(second);
    await expect.element(names("Riverbend quarterly")).toBeInTheDocument();
    await untilAnswerable();

    await page.getByRole("button", { name: yes }).dblClick();

    await expect.element(names("Lakeside monthly")).toBeInTheDocument();
    await flushPendingUpdates();
    expect(firstAsked.answer).toBe(true);
    expect(secondAsked.answer).toBeUndefined();
    await expect.element(dialog()).toHaveAccessibleName(title);
    await expect
      .poll(() => document.activeElement?.textContent)
      .toContain('This is about your exchange "Lakeside monthly".');
    await untilAnswerable();
    await userEvent.keyboard("{Enter}");
    await flushPendingUpdates();
    expect(secondAsked.answer).toBeUndefined();
  });

  test("does not count the time a question is up in a hidden document", async () => {
    const run = await startRun("Riverbend quarterly");
    await showApp("/");
    let visibility: DocumentVisibilityState = "hidden";
    const stub = vi
      .spyOn(document, "visibilityState", "get")
      .mockImplementation(() => visibility);
    const show = (state: DocumentVisibilityState) => {
      visibility = state;
      document.dispatchEvent(new Event("visibilitychange"));
    };
    try {
      show("hidden");
      const asked = ask(run);
      await expect.element(dialog()).toBeInTheDocument();
      await untilAnswerable();
      const button = page
        .getByRole("button", { name: yes })
        .element() as HTMLButtonElement;
      button.click();
      await flushPendingUpdates();
      expect(asked.answer).toBeUndefined();

      // Clicked in the page, so that it lands well within the delay.
      show("visible");
      button.click();
      await flushPendingUpdates();
      expect(asked.answer).toBeUndefined();

      await untilAnswerable();
      button.click();
      await expect.poll(() => asked.answer).toBe(true);
    } finally {
      stub.mockRestore();
    }
  });

  test("names an exchange by its label where the partner's name is known too", async () => {
    const run = await startRun("Riverbend quarterly", "Lakeside Clinic");
    await showApp("/");
    ask(run);

    await expect.element(names("Riverbend quarterly")).toBeInTheDocument();
    expect(dialog().element().textContent).not.toContain("Lakeside Clinic");
  });

  test("names an exchange with no label by its partner's name, not verified, escaped and cut", async () => {
    const name = `River\u202ebend ${"x".repeat(900)}`;
    const shown = sanitizeForDisplay(name);
    expect(shown).toContain("River\\u202ebend");
    expect(shown.length).toBeLessThan(name.length);
    const run = await startRun("", name);
    await showApp("/");
    ask(run);

    await expect
      .element(
        page.getByText(
          `This is about your exchange with ${shown}, a name not verified.`,
          { exact: true },
        ),
      )
      .toBeInTheDocument();
  });

  test("says an exchange with no label and no partner's name is not named", async () => {
    const run = await startRun("");
    await showApp("/");
    ask(run);

    await expect
      .element(
        page.getByText("This is about an exchange you have not named.", {
          exact: true,
        }),
      )
      .toBeInTheDocument();
  });
});

test("a change of terms the run continues under is shown in sentences, as the exchange's page shows one", async () => {
  const run = await startRun("Riverbend quarterly");
  await showApp("/");
  const { record } = run.config;
  const { linkageTerms } = record.exchangeFile;
  const partnerTerms = {
    ...linkageTerms,
    linkageKeys: linkageTerms.linkageKeys.slice(1),
  };
  answerOf(
    run.config.decideTermsChange?.(
      {
        delta: {
          received: undefined,
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: ["linkageKeys"],
        },
        partnerTerms,
        adoptedTerms: partnerTerms,
        continuable: true,
      },
      undefined,
      false,
      { record, header: { columns: [], linkageColumns: [] } as never },
    ),
  );
  await expect
    .element(dialog())
    .toHaveAccessibleName(TERMS_CHANGE_QUESTION_TITLE);
  for (const label of ["Removed", "What you send", "Who gets the results"])
    await expect
      .element(dialog().getByText(label, { exact: true }))
      .toBeInTheDocument();
  expect(dialog().element().textContent).not.toContain("linkageKeys");
  expectNoAccessibilityViolations(dialog().element());
  await expectNoAxeViolations(dialog().element());
});

test("the questions of two runs are asked one after the other, each answered for its own", async () => {
  const first = await startRun("Riverbend quarterly");
  const second = await startRun("Lakeside monthly");
  await showApp("/");
  const firstAsked = askAboutTerms(first);
  const secondAsked = askAboutKey(second);

  await expect.element(names("Riverbend quarterly")).toBeInTheDocument();
  expect(names("Lakeside monthly").query()).toBeNull();
  await untilAnswerable();
  await page.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL }).click();

  await expect.element(names("Lakeside monthly")).toBeInTheDocument();
  expect(dialog().elements()).toHaveLength(1);
  await expect.poll(focusInDialog).toBe(true);
  expect(firstAsked.answer).toBe(true);
  expect(secondAsked.answer).toBeUndefined();
  await untilAnswerable();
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
        dropRunsOfRemovedExchange(id, false);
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

/// <reference types="@vitest/browser-playwright/context" />

import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { MatchingColumnBlankError } from "@alcove/errors/errors";
import { encodeInvitation } from "@alcove/core/config/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { markFailureCause } from "@alcove/failure-causes/failureCause";

import {
  clearManagedExchanges,
  createManagedExchange,
  getManagedExchange,
  recordManagedExchangeLastRun,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { OFFLINE_EXCHANGE_REASON } from "@psi/offlineExchangeGate";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import { WebInviterScreen } from "@web/WebInviterScreen";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { isolatedColumnName } from "@components/ColumnName";

import {
  KEYBOARD_JOURNEY_TIMEOUT_MS,
  activate,
  control,
  expectHeadingFocused,
  tabTo,
  toggle,
  typeInto,
} from "./keyboardOnly";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { lifecycleCall, lifecycleCalls } from "./moduleMocks";
import { restoreConnectivity, setConnectivity } from "./connectivity";
import { expectConsole } from "./expectedConsole";
import { expectStepAccessible } from "./stepChecks";
import { listenForStatus } from "./spokenStatus";

import type * as FileCoverageModule from "@exchange/useFileCoverage";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// A file whose ssn column is blank in every row, driven from the keyboard
// alone (keyboardOnly.ts): each setup page stops at it, "May be blank" beside
// the column lets it go on, and a saved exchange's settings offer the same
// checkbox after its run stopped. Each step is held to the rule scan
// (accessibilityRules.ts).

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// The run is recorded rather than run.
vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

// The page's sweep of the file is the real one unless a test holds it.
const sweep = vi.hoisted(() => ({
  held: undefined as "pending" | "failed" | undefined,
}));
vi.mock("@exchange/useFileCoverage", async (importOriginal) => {
  const actual = await importOriginal<typeof FileCoverageModule>();
  return {
    ...actual,
    useFileCoverage: (
      input: Parameters<typeof FileCoverageModule.useFileCoverage>[0],
    ) => {
      const coverage = actual.useFileCoverage(input);
      return sweep.held === undefined
        ? coverage
        : {
            ...coverage,
            rates: null,
            ratesPending: sweep.held === "pending",
            ratesUnavailable: sweep.held === "failed",
          };
    },
  };
});

vi.setConfig({ testTimeout: KEYBOARD_JOURNEY_TIMEOUT_MS });

const app = createAppMount();

const COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const CSV =
  "first_name,last_name,dob,ssn\n" +
  "Ann,Lee,01/02/1990,\n" +
  "Bo,Ray,03/04/1985,\n";
const BLANK_DOB_CSV =
  "first_name,last_name,dob,ssn\n" +
  "Ann,Lee,,123456780\n" +
  "Bo,Ray,,234567801\n";
const PROBLEM =
  'Column "\u2068ssn\u2069" produces no Social Security number in any row, ' +
  "so it cannot be used for matching.";

/** The checkbox beside the ssn column, by the name a screen reader gives. */
const mayBeBlank = control("checkbox", /^May be blank: \u2068?ssn\u2069?$/);

const checkbox = () => page.getByRole("checkbox", { name: /May be blank/ });

/** Chooses the file with the blank column in the page's own file field. */
async function chooseFile(csv = CSV): Promise<void> {
  await tabTo(
    (focused) => focused.getAttribute("aria-label") === "Your data file",
  );
  const fileInput = document.activeElement;
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File([csv], "clients.csv", { type: "text/csv" }),
  );
  await expect
    .element(page.getByText("clients.csv", { exact: true }))
    .toBeInTheDocument();
}

async function inviteToColumns(): Promise<void> {
  app.render(createElement(WebInviterScreen));
  await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
  await typeInto(control("textbox", "Your name or agency"), "Dana Okafor");
  await chooseFile();
  await activate(control("button", "Continue to matching & sharing"));
  await expectHeadingFocused("Matching & sharing");
}

const defaultTerms = () =>
  getDefaultLinkageTerms(
    "County Health Department",
    inferMetadata(COLUMNS, []),
  );

const readsSsn = (key: LinkageTerms["linkageKeys"][number]) =>
  key.elements.some(({ field }) => field.startsWith("ssn"));

/** Terms that declare the SSN fields and match on them with no key. */
function termsNotMatchingOnSsn(): LinkageTerms {
  const terms = defaultTerms();
  const linkageKeys = terms.linkageKeys.filter((key) => !readsSsn(key));
  expect(linkageKeys.length).toBeGreaterThan(0);
  return { ...terms, linkageKeys };
}

/** Terms that match on the date of birth with no key, one of whose keys runs
 * where it is missing. */
function termsOnlyConditionReadingDob(): LinkageTerms {
  const terms = defaultTerms();
  const linkageKeys = [
    { name: "SSN alone", elements: [{ field: "ssn" }] },
    {
      name: "Names where no date of birth",
      elements: [{ field: "first_name" }, { field: "last_name" }],
      condition: { missingField: "date_of_birth" },
    },
  ];
  return { ...terms, linkageKeys };
}

async function acceptToColumns(
  linkageTerms: LinkageTerms = defaultTerms(),
  csv = CSV,
): Promise<void> {
  window.location.hash = await encodeInvitation({
    version: "1",
    linkageTerms,
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3600 * 1000).toISOString(),
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  });
  app.render(createElement(WebAcceptorScreen));
  await expect
    .element(page.getByText("Invitation from County Health Department"))
    .toBeInTheDocument();
  await activate(control("button", "Continue: consent & your file"));
  await expectHeadingFocused("Consent & your file");
  await chooseFile(csv);
  await toggle(control("checkbox", /./));
  await typeInto(control("textbox", "Your name or agency"), "Sam Alvarez");
  await activate(control("button", "Accept and continue"));
  await expectHeadingFocused("Confirm your columns");
}

/** The error a run stopped over the ssn column ends in. */
const ssnBlank = () =>
  markFailureCause(new MatchingColumnBlankError("blank"), {
    kind: "matching-column-blank",
    columns: [{ name: "ssn", type: "ssn" }],
  });

/** What the page says beside the checkbox, by the checkbox's own reference. */
function described(): string {
  const ids = checkbox().element().getAttribute("aria-describedby") ?? "";
  return ids
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "MISSING")
    .join(" ");
}

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  sweep.held = undefined;
  lifecycleCalls.length = 0;
  window.location.hash = "";
  await clearManagedExchanges();
});

test("invite: the blank column stops the page until it may be blank", async () => {
  const spoken = listenForStatus();
  await inviteToColumns();
  await expect.element(checkbox()).not.toBeChecked();
  expect(described()).toContain(PROBLEM);
  expect(described()).toContain(
    "Your partner's software may be able to tell that a column had no values.",
  );
  await expect
    .poll(() => spoken.heard(), { timeout: 5000 })
    .toContainEqual(expect.stringContaining(`Problem: ${PROBLEM}`));
  // Said last, after every line that arrives with the step.
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(spoken.heard().at(-1)).toContain(`Problem: ${PROBLEM}`);
  expect(spoken.heard().filter((text) => text.includes(PROBLEM))).toHaveLength(
    1,
  );
  expect(spoken.heard()).toContainEqual(
    expect.stringContaining("No columns will be sent"),
  );
  spoken.stop();
  await expectStepAccessible(app.container);

  await toggle(mayBeBlank);
  await expect.element(checkbox()).toBeChecked();
  expect(document.activeElement).toBe(checkbox().element());
  expect(described()).not.toContain(PROBLEM);
  await expectStepAccessible(app.container);

  await activate(control("button", "Continue to review & create"));
  await expectHeadingFocused(/Review/);
  await activate(control("button", "Create invitation"));
  await expectHeadingFocused("Your invitation is ready");
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
});

test("invite: Create is held while the column is not allowed to be blank", async () => {
  await inviteToColumns();
  await expect.element(checkbox()).toBeInTheDocument();
  await activate(control("button", "Continue to review & create"));
  await expectHeadingFocused(/Review/);
  await expect
    .element(page.getByRole("button", { name: "Create invitation" }))
    .toBeDisabled();
  await expect.element(page.getByText(PROBLEM).first()).toBeInTheDocument();
  await expectStepAccessible(app.container);
});

/** The SSN field's card on the Cleaning tab, opened. */
async function openSsnCard(): Promise<void> {
  await expectHeadingFocused("Cleaning");
  await page
    .getByRole("button", { name: /^Social Security number/ })
    .first()
    .click();
}

const alarm = () => page.getByTestId("coverage-silent-empty");
const headerWarning = () => page.getByTestId("field-card-coverage-warning");

/** What the Cleaning tab says of the blank column, by why no run stops over it;
 * `stops` is the column a run does stop over. */
type Shown = "stops" | "marked" | "unused" | "condition-only";

const NOTES = {
  marked: 'It is marked "May be blank".',
  unused: "No matching key that is turned on uses it.",
  "condition-only": "No matching key uses it to match.",
};

const neutralLine = (type: string, note: string) =>
  page.getByText(`produces no ${type} in any row. ${note}`);
const cleaningRow = () => page.getByRole("button", { name: /^Cleaning/ });

/** The Cleaning tab's card, announcement and count, once the file is swept. */
async function expectCleaningTab(shown: Shown): Promise<void> {
  if (shown === "stops") {
    // More than one field can read the blank column, each with its own alarm.
    await expect.element(alarm().first()).toMatchTextContent(PROBLEM);
    await expect.element(headerWarning().first()).toBeInTheDocument();
    await expect
      .element(page.getByText(/Coverage warning: Social Security number/))
      .toBeInTheDocument();
    await expect.element(cleaningRow()).toMatchTextContent("2 fields failing");
    return;
  }
  await expect
    .element(neutralLine("Social Security number", NOTES[shown]))
    .toBeInTheDocument();
  expect(alarm().query()).toBeNull();
  expect(headerWarning().query()).toBeNull();
  expect(page.getByText(/Coverage warning/).query()).toBeNull();
  expect(cleaningRow().element().textContent).not.toContain("failing");
}

/** Turns every key that reads an SSN field on or off, on the keys tab, and
 * returns to Review & create. */
async function toggleSsnKeys(): Promise<void> {
  await activate(control("button", /^Matching keys/));
  await expectHeadingFocused("Matching keys");
  const numbers = defaultTerms().linkageKeys.flatMap((key, index) =>
    readsSsn(key) ? [index + 1] : [],
  );
  expect(numbers.length).toBeGreaterThan(0);
  for (const number of numbers)
    await toggle(control("checkbox", new RegExp(`^Key ${number} - .*SSN`)));
  await activate(control("button", /Back to Review/));
  await expectHeadingFocused(/Review/);
}

test.each([
  ["matched on and not marked", false, false, "stops"],
  ["matched on and marked", true, false, "marked"],
  ["read by no key turned on", false, true, "unused"],
  ["read by no key turned on, and marked", true, true, "unused"],
] as const)(
  "invite: the Cleaning tab of a blank column %s",
  async (_, mark, keysOff, shown) => {
    await inviteToColumns();
    await expect.element(checkbox()).toBeInTheDocument();
    if (mark) await toggle(mayBeBlank);
    await activate(control("button", "Continue to review & create"));
    await expectHeadingFocused(/Review/);
    if (keysOff) await toggleSsnKeys();
    await activate(control("button", /^Cleaning/));
    await openSsnCard();
    await expectCleaningTab(shown);
  },
);

test.each([
  ["matched on and not marked", defaultTerms, false, "stops"],
  ["matched on and marked", defaultTerms, true, "marked"],
  ["read by no key", termsNotMatchingOnSsn, false, "unused"],
] as const)(
  "accept: the Cleaning tab of a blank column %s",
  async (_, terms, mark, shown) => {
    await acceptToColumns(terms());
    if (shown === "unused") expect(checkbox().query()).toBeNull();
    if (mark) await toggle(mayBeBlank);
    await activate(control("button", /^Cleaning/));
    await openSsnCard();
    await expectCleaningTab(shown);
  },
);

test("accept: the Cleaning tab of a blank column only a key's condition reads", async () => {
  await acceptToColumns(termsOnlyConditionReadingDob(), BLANK_DOB_CSV);
  expect(checkbox().query()).toBeNull();
  await activate(control("button", /^Cleaning/));
  await expectHeadingFocused("Cleaning");
  await page.getByRole("button", { name: /^Date of birth/ }).click();
  await expect
    .element(neutralLine("date of birth", NOTES["condition-only"]))
    .toBeInTheDocument();
  expect(alarm().query()).toBeNull();
  expect(headerWarning().query()).toBeNull();
  expect(page.getByText(/Coverage warning/).query()).toBeNull();
  expect(cleaningRow().element().textContent).not.toContain("failing");
});

test("accept: the blank column holds the start until it may be blank", async () => {
  await acceptToColumns();
  await expect.element(checkbox()).not.toBeChecked();
  expect(described()).toContain(PROBLEM);
  const start = page.getByRole("button", { name: "Start exchange" });
  await expect.element(start).toBeDisabled();
  await expectStepAccessible(app.container);

  await toggle(mayBeBlank);
  await expect.element(start).toBeEnabled();
  expect(document.activeElement).toBe(checkbox().element());
  await expectStepAccessible(app.container);
  await activate(control("button", "Start exchange"));
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
});

test("accept: the verdict states the blank column, spoken once and last", async () => {
  const spoken = listenForStatus();
  await acceptToColumns();
  const verdict = page.getByTestId("verdict");
  await expect
    .element(verdict)
    .toMatchTextContent("A column used for matching is blank");
  await expect.element(verdict).toMatchTextContent(PROBLEM);
  expect(verdict.element().textContent).not.toContain("keys can match");
  await vi.waitFor(
    () =>
      expect(
        spoken
          .heard()
          .filter((text) => /columns (will be )?sent|for matching/.test(text)),
      ).toEqual([
        expect.stringMatching(/columns (will be )?sent/),
        expect.stringMatching(/^Problem: Column "\u2068ssn\u2069" produces no/),
      ]),
    { timeout: 3000 },
  );

  await toggle(mayBeBlank);
  await expect.element(verdict).toMatchTextContent(/All \d+ keys can match/);
  await expect
    .poll(() => spoken.heard().at(-1), { timeout: 5000 })
    .toMatch(/^All \d+ linkage keys can be satisfied by your columns\.$/);
  spoken.stop();
});

test("accept: a check that does not end speaks what the page says, not the old problem", async () => {
  await acceptToColumns();
  const region = () =>
    page.getByTestId("verdict-announcement").element().textContent;
  await expect.poll(region, { timeout: 5000 }).toContain(`Problem: ${PROBLEM}`);

  sweep.held = "pending";
  onTestFinished(restoreConnectivity);
  setConnectivity(false);
  await userEvent.click(
    page.getByRole("combobox", {
      name: `How column ${isolatedColumnName("first_name")} is used`,
      exact: true,
    }),
  );
  await userEvent.click(
    page.getByRole("option", { name: "Used to match - sent to your partner" }),
  );
  await expect
    .poll(region, { timeout: 5000 })
    .toMatch(/^All \d+ linkage keys can be satisfied by your columns\. /);
  expect(region().endsWith(` ${OFFLINE_EXCHANGE_REASON}`)).toBe(true);
});

test.each(["pending", "failed"] as const)(
  "a sweep of the file that is %s holds neither seat",
  async (held) => {
    sweep.held = held;
    await inviteToColumns();
    expect(checkbox().query()).toBeNull();
    await activate(control("button", "Continue to review & create"));
    await activate(control("button", "Create invitation"));
    await expectHeadingFocused("Your invitation is ready");
    app.unmount();
    lifecycleCalls.length = 0;

    await acceptToColumns();
    expect(checkbox().query()).toBeNull();
    await activate(control("button", "Start exchange"));
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  },
);

test("accept: a run stopped over the column offers its checkbox where the sweep failed", async () => {
  sweep.held = "failed";
  await acceptToColumns();
  await activate(control("button", "Start exchange"));
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  lifecycleCall(0).onError({ category: "config", error: ssnBlank() });
  await expect
    .element(page.getByText("A column used for matching is blank"))
    .toBeInTheDocument();
  await expectStepAccessible(app.container);

  await activate(control("button", "Back to your columns"));
  await expectHeadingFocused("Confirm your columns");
  await toggle(mayBeBlank);
  await expect.element(checkbox()).toBeChecked();
});

test("invite: starting over after a stopped run keeps the file and offers the checkbox", async () => {
  expectConsole("error", "MatchingColumnBlankError: blank");
  sweep.held = "failed";
  await inviteToColumns();
  await activate(control("button", "Continue to review & create"));
  await activate(control("button", "Create invitation"));
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  lifecycleCall(0).onError({ category: "config", error: ssnBlank() });
  await expect
    .element(page.getByText("A column used for matching is blank"))
    .toBeInTheDocument();
  await activate(control("button", /^Start over/));

  await expectHeadingFocused(/Review/);
  await activate(control("button", "Matching & sharing, completed"));
  await expectHeadingFocused("Matching & sharing");
  await toggle(mayBeBlank);
  await expect.element(checkbox()).toBeChecked();
});

test("invite: a stopped run's column is listed only while a key turned on reads it", async () => {
  expectConsole("error", "MatchingColumnBlankError: blank");
  sweep.held = "failed";
  await inviteToColumns();
  await activate(control("button", "Continue to review & create"));
  await activate(control("button", "Create invitation"));
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  lifecycleCall(0).onError({ category: "config", error: ssnBlank() });
  await expect
    .element(page.getByText("A column used for matching is blank"))
    .toBeInTheDocument();
  await activate(control("button", /^Start over/));
  await expectHeadingFocused(/Review/);

  await toggleSsnKeys();
  await activate(control("button", "Matching & sharing, completed"));
  await expectHeadingFocused("Matching & sharing");
  expect(checkbox().query()).toBeNull();
  expect(page.getByText(PROBLEM).query()).toBeNull();

  await activate(control("button", "Continue to review & create"));
  await expectHeadingFocused(/Review/);
  await toggleSsnKeys();
  await activate(control("button", "Matching & sharing, completed"));
  await expectHeadingFocused("Matching & sharing");
  await expect.element(checkbox()).not.toBeChecked();
  await toggle(mayBeBlank);
  await expect.element(checkbox()).toBeChecked();
});

test("saved exchange: its settings offer the column its last run stopped on", async () => {
  const { id } = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms(
        "County Health Dept",
        inferMetadata(COLUMNS, []),
      ),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
  });
  await recordManagedExchangeLastRun(
    id,
    {
      at: "2026-07-14T09:00:00.000Z",
      outcome: "failed",
      failureKind: "matching-column-blank",
      blankColumns: [{ name: "ssn", type: "ssn" }],
    },
    0,
  );
  app.render(createElement(ManagedRunSurface, { id }));
  await expect
    .element(page.getByRole("heading", { level: 1 }))
    .toMatchTextContent("Riverbend quarterly");
  await expect.element(checkbox()).not.toBeChecked();
  await expectStepAccessible(app.container);

  await toggle(mayBeBlank);
  await activate(control("button", /^Save/));
  await vi.waitFor(async () =>
    expect(
      (await getManagedExchange(id))?.exchangeFile.allowedBlankColumns,
    ).toEqual(["ssn"]),
  );
  await expect
    .element(page.getByText(/You have since allowed it to be blank/))
    .toBeInTheDocument();
  await expectStepAccessible(app.container);
});

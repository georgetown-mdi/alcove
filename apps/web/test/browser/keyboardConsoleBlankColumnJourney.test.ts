/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  OPEN_CONFIGURATION_LABEL,
  SAVE_CONFIGURATION_LABEL,
  START_OPENED_EXCHANGE_LABEL,
} from "@console/mountedConfiguration";
import { AFTER_OTHER_LINES_MS } from "@components/useDeferredAnnouncement";
import { ConsoleAcceptorScreen } from "@console/ConsoleAcceptorScreen";
import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";
import { DirectExchangeScreen } from "@console/DirectExchangeScreen";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { inferMetadata } from "@alcove/linkage-terms/metadata";

import {
  AUTHORED_SFTP,
  CLIENTS_PROFILE,
  COHORT_FILE,
  COHORT_PROFILE,
  CREATED_JOB_ID,
  OPENED_SFTP_CONFIGURATION,
  sftpAcceptToken,
  stubConsoleJobApi,
} from "./consoleStates";
import {
  CONSOLE_JOURNEY_TIMEOUT_MS,
  activate,
  control,
  expectHeadingFocused,
  tabTo,
  toggle,
  typeInto,
} from "./keyboardOnly";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectConsole } from "./expectedConsole";
import { expectStepAccessible } from "./stepChecks";

import type { ConsoleJobApi } from "./consoleStates";

// A file in the working folder whose column the keys match on is blank in every
// row, driven from the keyboard alone (keyboardOnly.ts) through the console's
// screens: the "May be blank" checkbox of each, the stop of a run without it,
// and the request that carries it to the console's server. Each step is held to
// the step checks (stepChecks.ts).

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

vi.setConfig({ testTimeout: CONSOLE_JOURNEY_TIMEOUT_MS });

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  window.location.hash = "";
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const COLUMNS = ["first_name", "last_name", "dob", "ssn"];
const PROFILE = {
  ...CLIENTS_PROFILE,
  columns: COLUMNS,
  columnSamples: [],
};
const PROBLEM = "produces no Social Security number in any row";
const STOPPED = "A column used for matching is blank";

const metadata = inferMetadata(COLUMNS, []);
const OPENED = {
  ...OPENED_SFTP_CONFIGURATION,
  document: {
    ...OPENED_SFTP_CONFIGURATION.document,
    linkageTerms: getDefaultLinkageTerms("County Health", metadata),
    metadata,
  },
};

const checkbox = (column = "ssn") =>
  page.getByRole("checkbox", {
    name: new RegExp(`^May be blank.*${column}`, "s"),
  });

const mayBeBlank = (column = "ssn") =>
  control("checkbox", new RegExp(`^May be blank: \u2068?${column}\u2069?$`));

/** The JSON body of the last `method` request to `url`. */
function lastBody(
  api: ConsoleJobApi,
  method: string,
  url: string,
): Record<string, unknown> {
  const sent = api.captured.filter(
    (request) => request.method === method && request.url === url,
  );
  expect(sent).not.toHaveLength(0);
  return JSON.parse(sent[sent.length - 1].body ?? "{}") as Record<
    string,
    unknown
  >;
}

const jobsCreated = (api: ConsoleJobApi) =>
  api.captured.filter(
    ({ method, url }) => method === "POST" && url === "/api/jobs",
  ).length;

/** Ends the console's run on the command line's stop over a blank ssn. */
function stopOverSsn(api: ConsoleJobApi): void {
  expectConsole("error", /RelayedTerminalError/);
  api.setJobStatus("failed");
  api.emitEvent({
    v: 1,
    type: "error",
    category: "exchange",
    message: 'column "ssn" is blank',
    cause: {
      kind: "matching-column-blank",
      columns: [{ name: "ssn", type: "ssn" }],
    },
    exitCode: 64,
  });
  api.closeEvents();
}

/** Walks the invite screen to its columns, opening the folder's alcove.yaml
 * first with `open`. */
async function inviteToColumns(open = false): Promise<void> {
  app.render(createElement(ConsoleInviterScreen));
  await expect
    .element(page.getByText("Choose a file from your folder"))
    .toBeInTheDocument();
  if (open) {
    await activate(control("button", OPEN_CONFIGURATION_LABEL));
    await expect
      .element(page.getByText("Configuration opened").first())
      .toBeInTheDocument();
  }
  await typeInto(control("textbox", "Your name or agency"), "Dana Okafor");
  await activate(control("button", "Select clients.csv"));
  await activate(control("button", "Use this file"));
  await expect
    .element(page.getByText("Selected", { exact: true }))
    .toBeInTheDocument();
  await activate(control("button", "Continue to matching & sharing"));
  await expectHeadingFocused("Matching & sharing");
}

test("console invite: the blank column holds Create until it may be blank, and the mark goes to alcove.yaml", async () => {
  const api = stubConsoleJobApi({
    sftp: AUTHORED_SFTP,
    profile: PROFILE,
    blankColumns: ["ssn"],
  });
  await inviteToColumns();
  await expect.element(checkbox()).not.toBeChecked();
  await expect.element(page.getByText(PROBLEM).first()).toBeInTheDocument();
  await expectStepAccessible(app.container);
  await activate(control("button", "Continue to review & create"));
  await expectHeadingFocused(/Review/);
  await expect
    .element(page.getByRole("button", { name: "Create invitation" }))
    .toBeDisabled();

  await activate(control("button", "Matching & sharing, completed"));
  await expectHeadingFocused("Matching & sharing");
  await toggle(mayBeBlank());
  await expect.element(checkbox()).toBeChecked();
  await expectStepAccessible(app.container);
  await activate(control("button", "Continue to review & create"));
  await expectHeadingFocused(/Review/);
  await activate(control("button", "Create invitation"));
  await expectHeadingFocused("Your invitation is ready");
  await vi.waitFor(() => expect(api.createdJobStreaming()).toBe(true));
  expect(lastBody(api, "POST", "/api/jobs/invitation")).toMatchObject({
    allowedBlankColumns: ["ssn"],
  });
  expect(lastBody(api, "POST", "/api/jobs")).toMatchObject({
    allowedBlankColumns: ["ssn"],
  });
});

const LAST_FOUR_SENTENCE =
  'Problem: Column "\u2068ssn\u2069" holds only the last four digits of a ' +
  "Social Security number, so the keys that need the full number would find " +
  "nothing. Choose a corrected file, ";
const SET_LAST_FOUR_TYPE =
  'set the column\'s type to "Last 4 of Social Security number", ';
const TICK_STEP = 'or tick "May be blank" beside the column.';

test.each([
  {
    terms: "being set",
    open: false,
    typeStep: SET_LAST_FOUR_TYPE,
  },
  { terms: "agreed in an opened configuration", open: true, typeStep: "" },
])(
  "console invite: with the terms $terms, a column of last fours says what can be done",
  async ({ open, typeStep }) => {
    stubConsoleJobApi({
      ...(open ? { config: OPENED } : { sftp: AUTHORED_SFTP }),
      profile: PROFILE,
      blankColumns: [],
      lastFourOnlyFields: ["ssn"],
    });
    await inviteToColumns(open);
    const sentence = `${LAST_FOUR_SENTENCE}${typeStep}${TICK_STEP}`;
    await expect
      .poll(
        () =>
          page.getByTestId("blank-columns-announcement").element().textContent,
        { timeout: 5 * AFTER_OTHER_LINES_MS },
      )
      .toBe(sentence);
    // An opened configuration left as written lists no problem of its own.
    const listed = Array.from(
      document.querySelectorAll('section[aria-label="Problems"] button'),
      (problem) => problem.textContent,
    );
    expect(listed).toEqual(open ? [] : [sentence.slice("Problem: ".length)]);
  },
);

test("console opened configuration: a stopped run leads back to the checkbox, and Start saves the mark", async () => {
  const api = stubConsoleJobApi({
    config: OPENED,
    profile: PROFILE,
    routes: {
      "POST /api/jobs": {
        status: 201,
        body: {
          id: CREATED_JOB_ID,
          openedConfiguration: { keyStoreNamed: false },
        },
      },
    },
  });
  await inviteToColumns(true);
  await activate(control("button", "Continue to review & create"));
  await expectHeadingFocused(/Review/);
  await activate(control("button", START_OPENED_EXCHANGE_LABEL));
  await vi.waitFor(() => expect(api.createdJobStreaming()).toBe(true));
  stopOverSsn(api);
  await expect.element(page.getByText(STOPPED)).toBeInTheDocument();
  await expect
    .element(page.getByText(/start over, then tick "May be blank" beside it/))
    .toBeInTheDocument();
  await expectStepAccessible(app.container);

  await activate(control("button", /^Start over/));
  await expectHeadingFocused(/Review/);
  await activate(control("button", "Matching & sharing, completed"));
  await expectHeadingFocused("Matching & sharing");
  await toggle(mayBeBlank());
  await activate(control("button", "Continue to review & create"));
  await expectHeadingFocused(/Review/);
  await activate(control("button", SAVE_CONFIGURATION_LABEL));
  await vi.waitFor(() =>
    expect(lastBody(api, "POST", "/api/jobs/config")).toEqual({
      allowedBlankColumns: ["ssn"],
    }),
  );
});

test("console opened configuration: its mark shows ticked, and unticking it takes it out of the file", async () => {
  const api = stubConsoleJobApi({
    config: {
      ...OPENED,
      document: { ...OPENED.document, allowedBlankColumns: ["ssn"] },
    },
    profile: PROFILE,
  });
  await inviteToColumns(true);
  await expect.element(checkbox()).toBeChecked();
  await expectStepAccessible(app.container);
  await toggle(mayBeBlank());
  await expect.element(checkbox()).not.toBeChecked();
  await activate(control("button", "Continue to review & create"));
  await expectHeadingFocused(/Review/);
  await activate(control("button", SAVE_CONFIGURATION_LABEL));
  await vi.waitFor(() =>
    expect(lastBody(api, "POST", "/api/jobs/config")).toEqual({
      allowedBlankColumns: null,
    }),
  );
});

test("console accept: the blank column holds Start until it may be blank", async () => {
  const api = stubConsoleJobApi({
    inputs: { configured: true, files: [COHORT_FILE] },
    profile: COHORT_PROFILE,
    blankColumns: ["last_name"],
  });
  window.location.hash = await sftpAcceptToken();
  app.render(createElement(ConsoleAcceptorScreen));
  await expect
    .element(page.getByText("Invitation from County Health Department"))
    .toBeInTheDocument();
  await activate(control("button", "Continue: consent & your file"));
  await expectHeadingFocused("Consent & your file");
  await toggle(control("checkbox", /./));
  await typeInto(control("textbox", "Your name or agency"), "Sam Alvarez");
  await activate(control("button", "Select cohort.csv"));
  await activate(control("button", "Use this file"));
  await activate(control("button", "Accept and continue"));
  await expectHeadingFocused("Confirm your columns");
  await activate(control("button", "Set up connection"));
  await typeInto(control("textbox", "Username"), "linkage");
  await typeInto(
    control("textbox", "Server fingerprint"),
    `SHA256:${"A".repeat(43)}`,
  );
  await typeInto(control("textbox", "File reference"), "@/run/secrets/key");
  await activate(control("button", "Save connection"));
  await expect.element(page.getByText("Ready to try")).toBeInTheDocument();

  await expect.element(checkbox("last_name")).not.toBeChecked();
  const start = page.getByRole("button", { name: "Start exchange" });
  await expect.element(start).toBeDisabled();
  await expectStepAccessible(app.container);
  await tabTo(mayBeBlank("last_name"), { backward: true });
  await userEvent.keyboard(" ");
  await expect.element(start).toBeEnabled();
  await activate(control("button", "Start exchange"));
  await vi.waitFor(() => expect(api.createdJobStreaming()).toBe(true));
  expect(lastBody(api, "POST", "/api/jobs")).toMatchObject({
    allowedBlankColumns: ["last_name"],
  });
});

test("console quick exchange: a run stopped over a blank column offers its checkbox above Try again", async () => {
  const api = stubConsoleJobApi({
    sftp: AUTHORED_SFTP,
    profile: PROFILE,
    routes: {
      "POST /api/jobs": {
        status: 201,
        body: { id: CREATED_JOB_ID, quickExchange: true },
      },
    },
  });
  app.render(createElement(DirectExchangeScreen));
  await expect
    .element(page.getByText("Choose a file from your folder"))
    .toBeInTheDocument();
  await activate(control("button", "Select clients.csv"));
  await activate(control("button", "Use this file"));
  await expectHeadingFocused("The agreed server");
  await activate(control("button", "Continue to confirm and start"));
  await expectHeadingFocused("Confirm and start");
  await toggle(
    control("checkbox", /^I trust the server my partner and I agreed on/),
  );
  await activate(control("button", "Start exchange"));
  await vi.waitFor(() => expect(api.createdJobStreaming()).toBe(true));
  expect(lastBody(api, "POST", "/api/jobs")).not.toHaveProperty(
    "allowedBlankColumns",
  );

  stopOverSsn(api);
  await expect.element(page.getByText(STOPPED)).toBeInTheDocument();
  await expect
    .element(
      page.getByText(
        /Correct the input file, or tick "May be blank" below, then try again\./,
      ),
    )
    .toBeInTheDocument();
  await expect.element(checkbox()).not.toBeChecked();
  await expectStepAccessible(app.container);

  // A box unticked again stays, with the focus on it.
  await toggle(mayBeBlank());
  await toggle(mayBeBlank());
  await expect.element(checkbox()).not.toBeChecked();
  expect(document.activeElement).toBe(checkbox().element());
  await toggle(mayBeBlank());
  await expect.element(checkbox()).toBeChecked();
  await expectStepAccessible(app.container);

  await activate(control("button", "Try again"));
  await vi.waitFor(() => expect(jobsCreated(api)).toBe(2));
  expect(lastBody(api, "POST", "/api/jobs")).toMatchObject({
    allowedBlankColumns: ["ssn"],
  });
});

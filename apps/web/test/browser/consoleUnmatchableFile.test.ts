/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { CSV_DELIMITER_SINGLE_COLUMN_REMEDY } from "@components/csvDelimiterChoice";
import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";
import { OPEN_CONFIGURATION_LABEL } from "@console/mountedConfiguration";

import {
  CLIENTS_FILE,
  CLIENTS_PROFILE,
  OPENED_SFTP_CONFIGURATION,
  stubConsoleJobApi,
} from "./consoleStates";
import { ONE_COLUMN_LINE, expectOneRefusal, heldLineColor } from "./heldStep";
import { createAppMount, flushPendingUpdates } from "./renderApp";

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

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const TWO_FILES = {
  configured: true,
  files: [CLIENTS_FILE, { ...CLIENTS_FILE, name: "roster.csv" }],
};

const button = (name: string | RegExp) => page.getByRole("button", { name });
const next = () => button("Continue to matching & sharing");

/** A profile of `name` with `columns`, each holding one value a row. */
function profileOf(
  name: string,
  columns: Array<string>,
  { rowCount = 1, sanitized = [] as Array<number> } = {},
) {
  return {
    ...CLIENTS_PROFILE,
    name,
    rowCount,
    columns,
    sanitizedColumnPositions: sanitized,
    columnSamples: columns.map((column) => ({
      column,
      values: rowCount === 0 ? [] : ["value"],
    })),
  };
}

describe("a file the console's file step cannot match", () => {
  test.each([
    [
      "separated by tabs",
      profileOf("clients.csv", ["first_namelast_namedob"], { sanitized: [1] }),
      CSV_DELIMITER_SINGLE_COLUMN_REMEDY,
      ONE_COLUMN_LINE,
    ],
    [
      "with no usable column",
      profileOf("clients.csv", ["site", "notes"]),
      "Matching needs columns like name",
    ],
    [
      "holding a header row alone, with no usable column",
      profileOf("clients.csv", ["site", "notes"], { rowCount: 0 }),
      "Matching needs columns like name",
    ],
  ] as Array<[string, ReturnType<typeof profileOf>, string, string?]>)(
    "one %s shows one box and the line, and so does a second read of it",
    async (_, profile, reason, line) => {
      stubConsoleJobApi({ profile });
      app.render(createElement(ConsoleInviterScreen));
      await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
      await button("Select clients.csv").click();
      await expectOneRefusal(app.container, reason, line);
      await expect.element(next()).toBeDisabled();
      await button("Choose another file").click();
      await button("Read again clients.csv").click();
      await expect.element(button("Choose another file")).toBeVisible();
      await expectOneRefusal(app.container, reason, line);
      await expect.element(next()).toBeDisabled();
    },
  );

  test("with the opened configuration's keys removed, the list of problems says so", async () => {
    const columns = ["col_a", "col_b", "col_c"];
    const types = ["first_name", "last_name", "date_of_birth"];
    stubConsoleJobApi({
      profile: profileOf("clients.csv", columns),
      config: {
        ...OPENED_SFTP_CONFIGURATION,
        document: {
          ...OPENED_SFTP_CONFIGURATION.document,
          metadata: columns.map((name, index) => ({
            name,
            type: types[index],
            role: "linkage",
            isPayload: false,
          })),
        },
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await button("Select clients.csv").click();
    await expectOneRefusal(app.container, "Matching needs columns like name");
    await button(OPEN_CONFIGURATION_LABEL).click();
    await expect.element(next()).toBeEnabled();
    await button(/^Matching keys/)
      .first()
      .click();
    await page.getByRole("switch", { name: "Expert authoring" }).click();
    const removes = page.getByRole("button", { name: /^Remove key / });
    await expect.element(removes.first()).toBeVisible();
    while (removes.elements().length > 0) await removes.first().click();
    await button("Your file").first().click();

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your file");
    const problems = page.getByRole("region", { name: "Problems" });
    await expect.element(problems).toBeVisible();
    await expect.element(problems).toMatchTextContent(/key/);
    expect(page.getByText("This file cannot be matched").query()).toBeNull();
  });
});

const ROSTER = profileOf("roster.csv", [
  "ssn",
  "first_name",
  "last_name",
  "region",
]);

describe("selecting another file", () => {
  test("replaces the columns, the cleaning, the keys and the run's input", async () => {
    const api = stubConsoleJobApi({
      inputs: {
        configured: true,
        files: [CLIENTS_FILE, { ...CLIENTS_FILE, name: "roster.csv" }],
      },
      sftp: { configured: true, host: "sftp.example.gov", port: 2222 },
      routes: {
        "GET /api/jobs/inputs/profile?name=roster.csv&delimiter=%2C": {
          body: ROSTER,
        },
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await button("Select clients.csv").click();
    await next().click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching & sharing");
    const shown = () => page.getByRole("main").element().textContent;
    expect(shown()).toContain("program_code");
    await button("Cleaning").first().click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Cleaning");
    expect(shown()).toContain("Date of birth");
    await button(/^Matching keys/)
      .first()
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching keys");
    expect(shown()).toMatch(/Key 1 - .*\+ DOB/);

    await button("Your file").first().click();
    await button("Choose another file").click();
    await button("Select roster.csv").click();
    await expect.element(next()).toBeEnabled();
    await expect
      .element(
        page.getByRole("cell", { name: "ssn, first_name, last_name, region" }),
      )
      .toBeVisible();
    await next().click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching & sharing");
    expect(shown()).toContain("region");
    expect(shown()).not.toContain("program_code");
    await button("Cleaning").first().click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Cleaning");
    expect(shown()).toContain("Social Security number");
    expect(shown()).not.toContain("Date of birth");
    await button(/^Matching keys/)
      .first()
      .click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching keys");
    expect(shown()).toContain("Key 1 - SSN + FN + LN");
    expect(shown()).not.toContain("+ DOB");

    await button("Back to Matching & sharing").click();
    await button("Continue to review & create").click();
    await button("Create invitation").click();
    const posted = () =>
      api.captured.find(
        (request) =>
          request.url === "/api/jobs/invitation" && request.method === "POST",
      );
    await vi.waitFor(() => expect(posted()).toBeDefined());
    const body = posted()!.body!;
    expect(body).toContain("roster.csv");
    for (const gone of ["clients.csv", "program_code", "dob", "date_of_birth"])
      expect(body).not.toContain(gone);
  });

  test("holds the step while the file is read, with the gray line", async () => {
    stubConsoleJobApi({
      inputs: {
        configured: true,
        files: [CLIENTS_FILE, { ...CLIENTS_FILE, name: "roster.csv" }],
      },
    });
    const answered = window.fetch.bind(window);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("name=roster.csv")
        ? held.then(() => answered(input, init))
        : answered(input, init),
    );
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await button("Select clients.csv").click();
    await expect.element(next()).toBeEnabled();
    await button("Choose another file").click();
    await button("Select roster.csv").click();
    await expect.element(next()).toBeDisabled();
    expect(await heldLineColor("Wait until the file has been read.")).toBe(
      "gray",
    );

    await button("Cancel").click();
    await expect.element(next()).toBeEnabled();
    await expect.element(page.getByText("Selected").first()).toBeVisible();
    release();
  });
});

describe("a read that fails keeps the terms", () => {
  const PROFILE = "GET /api/jobs/inputs/profile?name=";
  const ROSTER_ROUTE = `${PROFILE}roster.csv&delimiter=%2C`;
  const CLIENTS_ROUTE = `${PROFILE}clients.csv&delimiter=%2C`;
  const UNUSABLE = "Choose a file that can be used to proceed.";
  const RESET =
    "You chose another file, so your customizations were reset to the defaults.";

  /** The first matching key, which {@link editTerms} turns off. */
  const firstKey = () => page.getByRole("checkbox", { name: /^Key 1 - / });

  async function showKeys(): Promise<void> {
    await button(/^Matching keys/)
      .first()
      .click();
    await expect.element(firstKey()).toBeVisible();
  }

  async function backToFile(): Promise<void> {
    await button("Your file").first().click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Your file");
  }

  /** Read clients.csv, turn its first key off, and show the list of files. */
  async function editTerms(): Promise<void> {
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await button("Select clients.csv").click();
    await expect.element(next()).toBeEnabled();
    await showKeys();
    await firstKey().click();
    await expect.element(firstKey()).not.toBeChecked();
    await backToFile();
    await button("Choose another file").click();
  }

  const reset = () =>
    page.getByText("customizations were reset", { exact: false });

  test.each([
    ["a server error", { status: 500 }],
    ["a file that is gone", { status: 404, body: { reason: "not_found" } }],
  ])("%s on another file, then the first again", async (_, answer) => {
    stubConsoleJobApi({
      inputs: TWO_FILES,
      routes: { [ROSTER_ROUTE]: answer },
    });
    app.render(createElement(ConsoleInviterScreen));
    await editTerms();
    await button("Select roster.csv").click();
    expect(await heldLineColor(UNUSABLE)).toBe("red");
    await expect.element(next()).toBeDisabled();
    await expect.element(button("Try again")).toBeVisible();

    await button("Back to file list").click();
    expect(await heldLineColor(UNUSABLE)).toBe("red");
    await expect.element(next()).toBeDisabled();
    await button("Select clients.csv").click();
    await expect.element(next()).toBeEnabled();
    await showKeys();
    await expect.element(firstKey()).not.toBeChecked();
  });

  test("a second read of the same file fails, and Try again goes on with them", async () => {
    const routes: Record<string, { status?: number; body?: unknown }> = {};
    stubConsoleJobApi({ inputs: TWO_FILES, routes });
    app.render(createElement(ConsoleInviterScreen));
    await editTerms();
    routes[CLIENTS_ROUTE] = { status: 500 };
    await button("Read again clients.csv").click();
    expect(await heldLineColor(UNUSABLE)).toBe("red");
    await expect.element(next()).toBeDisabled();

    delete routes[CLIENTS_ROUTE];
    await button("Try again").click();
    await expect.element(next()).toBeEnabled();
    await showKeys();
    await expect.element(firstKey()).not.toBeChecked();
  });

  test("another file read after the failure says the terms were reset, and the run holds nothing of the first", async () => {
    const routes: Record<string, { status?: number; body?: unknown }> = {
      [ROSTER_ROUTE]: { status: 500 },
    };
    const api = stubConsoleJobApi({
      inputs: TWO_FILES,
      sftp: { configured: true, host: "sftp.example.gov", port: 2222 },
      routes,
    });
    app.render(createElement(ConsoleInviterScreen));
    await editTerms();
    await button("Select roster.csv").click();
    expect(await heldLineColor(UNUSABLE)).toBe("red");
    routes[ROSTER_ROUTE] = { body: ROSTER };
    await button("Try again").click();
    await expect.element(next()).toBeEnabled();
    await expect.element(reset()).toMatchTextContent(RESET);
    await showKeys();
    await expect.element(firstKey()).toBeChecked();

    await backToFile();
    await next().click();
    await button("Continue to review & create").click();
    await button("Create invitation").click();
    const posted = () =>
      api.captured.find(
        (request) =>
          request.url === "/api/jobs/invitation" && request.method === "POST",
      );
    await vi.waitFor(() => expect(posted()).toBeDefined());
    const body = posted()!.body!;
    expect(body).toContain("roster.csv");
    for (const gone of ["clients.csv", "program_code", "dob", "date_of_birth"])
      expect(body).not.toContain(gone);
  });

  test("a file read over terms nobody edited says nothing of a reset", async () => {
    stubConsoleJobApi({
      inputs: TWO_FILES,
      routes: { [ROSTER_ROUTE]: { body: ROSTER } },
    });
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await button("Select clients.csv").click();
    await expect.element(next()).toBeEnabled();
    await button("Choose another file").click();
    await button("Select roster.csv").click();
    await expect.element(next()).toBeEnabled();
    await showKeys();
    await expect.element(firstKey()).toBeChecked();
    expect(reset().query()).toBeNull();
  });

  const separator = () => page.getByLabelText("How your file separates fields");

  test("a separator change that reads the same columns goes on with them", async () => {
    stubConsoleJobApi({ inputs: TWO_FILES });
    app.render(createElement(ConsoleInviterScreen));
    await editTerms();
    await userEvent.selectOptions(separator(), "Tab");
    await expect.element(button("Choose another file")).toBeVisible();
    await expect.element(next()).toBeEnabled();
    await showKeys();
    await expect.element(firstKey()).not.toBeChecked();
  });

  test("another file read after a separator change takes nothing of them", async () => {
    stubConsoleJobApi({
      inputs: TWO_FILES,
      routes: {
        [`${PROFILE}clients.csv&delimiter=%09`]: { status: 500 },
        [`${PROFILE}roster.csv&delimiter=%09`]: { body: ROSTER },
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await editTerms();
    await userEvent.selectOptions(separator(), "Tab");
    expect(await heldLineColor(UNUSABLE)).toBe("red");
    await button("Back to file list").click();
    await button("Select roster.csv").click();
    await expect.element(next()).toBeEnabled();
    await expect.element(reset()).toMatchTextContent(RESET);
    await showKeys();
    await expect.element(firstKey()).toBeChecked();
    expect(page.getByRole("checkbox", { name: /DOB/ }).query()).toBeNull();
  });
});

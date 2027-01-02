/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { CSV_DELIMITER_SINGLE_COLUMN_REMEDY } from "@components/csvDelimiterChoice";
import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";

import {
  CLIENTS_FILE,
  CLIENTS_PROFILE,
  stubConsoleJobApi,
} from "./consoleStates";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectOneRefusal, heldLineColor } from "./heldStep";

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

const button = (name: string) => page.getByRole("button", { name });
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
  ])("one %s shows one box and the line", async (_, profile, reason) => {
    stubConsoleJobApi({ profile });
    app.render(createElement(ConsoleInviterScreen));
    await userEvent.fill(page.getByLabelText("Your name"), "Dana Okafor");
    await button("Select clients.csv").click();
    await expectOneRefusal(app.container, reason);
    await expect.element(next()).toBeDisabled();
    await expect.element(button("Choose another file")).toBeVisible();
  });
});

describe("selecting another file", () => {
  const ROSTER = profileOf("roster.csv", [
    "ssn",
    "first_name",
    "last_name",
    "region",
  ]);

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
    await button("Matching keys").first().click();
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
    await button("Matching keys").first().click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Matching keys");
    expect(shown()).toContain("Key 1 - SSN + FN + LN");
    expect(shown()).not.toContain("+ DOB");

    await button("Review & create").first().click();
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

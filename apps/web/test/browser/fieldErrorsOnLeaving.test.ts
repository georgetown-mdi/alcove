/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import { CSV_DELIMITER_OTHER } from "@components/csvDelimiterChoice";
import { CsvDelimiterField } from "@components/CsvDelimiterField";
import { EMPTY_SAVE_FIELDS } from "@exchange/saveExchangeModel";
import { NO_TURN_KEY_TEXT } from "@recurring/managedConnectionSettingsModel";
import { OneOffTurnProviderFields } from "@web/TurnProviderFields";
import { SaveExchangeSection } from "@exchange/SaveExchangeSection";
import { useSettledAfterTyping } from "@components/useSettledAfterTyping";

import { createAppMount } from "./renderApp";

import type { CliTransport } from "@exchange/saveExchangeModel";
import type { Locator } from "vitest/browser";

// When a field checked while the person types says its value is wrong: not
// before they typed in it or left it, a new error only on leaving, and an error
// already shown kept up to date. What a wrong value holds is said beside the
// button all along.

const app = createAppMount();

afterEach(() => {
  app.unmount();
});

const invalid = (field: Locator) =>
  field.element().getAttribute("aria-invalid") === "true";

function SavePage({ transport }: { transport: CliTransport }) {
  const [fields, setFields] = useState(EMPTY_SAVE_FIELDS);
  return createElement(SaveExchangeSection, {
    transport,
    fields,
    saved: undefined,
    saving: false,
    alert: undefined,
    onFields: setFields,
    onSave: () => undefined,
    onBack: () => undefined,
  });
}

const EMPTY_FOLDER = "Enter the shared folder both parties can reach.";
const RELATIVE_FOLDER = "Enter an absolute path, e.g. /exchanges/alcove.";

describe("the shared folder to save an exchange file for", () => {
  const folder = () => page.getByRole("textbox", { name: "Shared folder" });
  const save = () => page.getByRole("button", { name: "Save exchange file" });

  test("is not wrong on arrival, and the held button says what it waits for", async () => {
    app.render(createElement(SavePage, { transport: "filedrop" }));
    await expect.element(folder()).toBeVisible();
    expect(invalid(folder())).toBe(false);
    expect(page.getByRole("alert").query()).toBeNull();
    await expect.element(save()).toBeDisabled();
    await expect.element(save()).toHaveAccessibleDescription(EMPTY_FOLDER);
  });

  test("is wrong once left empty", async () => {
    app.render(createElement(SavePage, { transport: "filedrop" }));
    await folder().click();
    expect(invalid(folder())).toBe(false);
    await userEvent.tab();
    await expect.element(folder()).toHaveAccessibleDescription(EMPTY_FOLDER);
    await expect.element(page.getByRole("alert")).toBeVisible();
  });

  test("takes the click that leaves it, though the error moves what is below", async () => {
    let clicks = 0;
    app.render(
      createElement(
        "div",
        null,
        createElement(SavePage, { transport: "filedrop" }),
        createElement(
          "button",
          { type: "button", onClick: () => (clicks += 1) },
          "Below",
        ),
      ),
    );
    const below = page.getByRole("button", { name: "Below" });
    await folder().click();
    const before = below.element().getBoundingClientRect();
    await below.click();
    await expect.element(folder()).toHaveAccessibleDescription(EMPTY_FOLDER);
    // The error moved the button by more than its height, so a click ending
    // after the move would miss it.
    expect(
      below.element().getBoundingClientRect().top - before.top,
    ).toBeGreaterThan(before.height);
    expect(clicks).toBe(1);
  });

  test("shows a new error on leaving, then follows the typing", async () => {
    app.render(createElement(SavePage, { transport: "filedrop" }));
    await folder().click();
    await userEvent.keyboard("exch");
    await expect.element(save()).toHaveAccessibleDescription(RELATIVE_FOLDER);
    expect(invalid(folder())).toBe(false);

    await userEvent.tab();
    await expect.element(folder()).toHaveAccessibleDescription(RELATIVE_FOLDER);

    await userEvent.clear(folder());
    await expect.element(folder()).toHaveAccessibleDescription(EMPTY_FOLDER);
    await userEvent.keyboard("/");
    await expect.element(save()).toBeEnabled();
    expect(invalid(folder())).toBe(false);
    expect(save().element().hasAttribute("aria-describedby")).toBe(false);
  });
});

test("the SFTP server to save an exchange file for is not wrong on arrival", async () => {
  app.render(createElement(SavePage, { transport: "sftp" }));
  const host = page.getByRole("textbox", { name: "SFTP server address" });
  await expect.element(host).toBeVisible();
  expect(invalid(host)).toBe(false);
  await expect
    .element(page.getByRole("button", { name: "Save exchange file" }))
    .toHaveAccessibleDescription("Enter the SFTP server address.");
});

test("choosing another separator does not mark its field wrong before one is typed", async () => {
  const Separator = () => {
    const [choice, setChoice] = useState({ option: ",", other: "" });
    return createElement(CsvDelimiterField, { choice, onChange: setChoice });
  };
  app.render(createElement(Separator));
  await page
    .getByRole("combobox", { name: "How your file separates fields" })
    .selectOptions(CSV_DELIMITER_OTHER);
  const field = page.getByRole("textbox", {
    name: "Field separator character",
  });
  await expect.element(field).toBeVisible();
  expect(invalid(field)).toBe(false);

  await field.click();
  await userEvent.keyboard(";;");
  expect(invalid(field)).toBe(false);
  await userEvent.tab();
  await expect.element(field).toHaveAttribute("aria-invalid", "true");
});

test("a TURN key's id alone marks the token wrong once both are left, not on the way to it", async () => {
  const problem = "Enter the API token of this TURN key.";
  const TurnKey = () => {
    const [text, setText] = useState(NO_TURN_KEY_TEXT);
    return createElement(OneOffTurnProviderFields, {
      text,
      errors: text.keyId !== "" && text.token === "" ? { token: problem } : {},
      onChange: (change) => setText((held) => ({ ...held, ...change })),
      fixed: false,
    });
  };
  app.render(createElement(TurnKey));
  await page.getByRole("button", { name: "Set a Cloudflare TURN key" }).click();
  await userEvent.keyboard("abc");
  await userEvent.tab();
  const token = page.getByLabelText("Cloudflare TURN key API token");
  await expect.element(token).toHaveFocus();
  expect(page.getByText(problem).query()).toBeNull();

  await page.getByText(/To relay through your own/).click();
  await expect.element(page.getByText(problem)).toBeVisible();
  await expect
    .element(token)
    .toHaveAccessibleDescription(expect.stringContaining(problem));
});

test("what a live region says of typed text waits until the field is left", async () => {
  const Create = () => {
    const [relay, setRelay] = useState("");
    const said = useSettledAfterTyping(
      relay === "" || relay.startsWith("turn:") ? "Ready." : "Not ready.",
    );
    return createElement(
      "div",
      null,
      createElement("input", {
        "aria-label": "Relay",
        value: relay,
        onChange: (event: { currentTarget: HTMLInputElement }) =>
          setRelay(event.currentTarget.value),
      }),
      createElement("p", { role: "status" }, said),
      createElement("button", { type: "button" }, "Next"),
    );
  };
  app.render(createElement(Create));
  const status = page.getByRole("status");
  await page.getByRole("textbox", { name: "Relay" }).click();
  const said: Array<string | null> = [];
  const observer = new MutationObserver(() =>
    said.push(status.element().textContent),
  );
  observer.observe(status.element(), { characterData: true, subtree: true });
  await userEvent.keyboard("turn:relay");
  await userEvent.tab();
  await userEvent.tab({ shift: true });
  await userEvent.keyboard("{End}{Backspace}");
  expect(said).toEqual([]);

  await userEvent.clear(page.getByRole("textbox", { name: "Relay" }));
  await userEvent.keyboard("tu");
  await expect
    .element(page.getByRole("textbox", { name: "Relay" }))
    .toHaveValue("tu");
  expect(said).toEqual([]);
  await userEvent.tab();
  await expect.element(status).toHaveTextContent("Not ready.");
  observer.disconnect();
});

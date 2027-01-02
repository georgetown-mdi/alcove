import { afterEach, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";
import "@styles/tokens.css";

import { Ledger } from "@exchange/Ledger";

import { matchedOnRow } from "@psi/ledger";

import { activate, control } from "./keyboardOnly";
import { createAppMount } from "./renderApp";

const app = createAppMount();

afterEach(async () => {
  app.unmount();
  await page.viewport(1280, 800);
});

const KEYS = ["SSN + DOB", "LN + FN + DOB", "SSN4 + LN"];
const ENTRIES = ["1. SSN + DOB", "2. LN + FN + DOB", "3. SSN4 + LN"];

const entriesRead = () =>
  page
    .getByRole("listitem")
    .elements()
    .map((entry) => entry.textContent);

test("the matched-on row says how many keys there are, and opens to them from the keyboard", async () => {
  app.render(createElement(Ledger, { rows: [matchedOnRow(KEYS)] }));
  const count = page.getByRole("button", {
    name: "3 matching keys",
    exact: true,
  });
  await expect.element(count).toHaveAttribute("aria-expanded", "false");
  expect(entriesRead()).toEqual([]);

  await activate(control("button", "3 matching keys"));
  await expect.element(count).toHaveAttribute("aria-expanded", "true");
  await expect.poll(entriesRead).toEqual(ENTRIES);
  await expect.element(page.getByText(ENTRIES[2])).toBeVisible();
  expect(document.activeElement).toBe(count.element());

  await userEvent.keyboard("{Enter}");
  await expect.element(count).toHaveAttribute("aria-expanded", "false");
  await expect.poll(entriesRead).toEqual([]);
});

test("at a phone's width the list opens inside What you will share", async () => {
  await page.viewport(390, 844);
  app.render(createElement(Ledger, { rows: [matchedOnRow(KEYS.slice(0, 1))] }));
  await page.getByRole("button", { name: "What you will share" }).click();
  await page
    .getByRole("button", { name: "1 matching key", exact: true })
    .click();
  await expect.element(page.getByText(ENTRIES[0])).toBeVisible();
  await expect.poll(entriesRead).toEqual(ENTRIES.slice(0, 1));
});

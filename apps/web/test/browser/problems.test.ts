/// <reference types="@vitest/browser-playwright/context" />

import { afterAll, afterEach, expect, test } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { COMMON_ID_NEEDS_KEY_MESSAGE } from "@psi/authoring/advancedInviteValidation";
import { Problems } from "@exchange/Problems";

import { createAppMount } from "./renderApp";

const app = createAppMount();

afterEach(app.unmount);

afterAll(async () => {
  await page.viewport(1280, 800);
});

test("an entry that wraps starts each line at the left, level with its marker", async () => {
  await page.viewport(375, 800);
  app.render(
    createElement(Problems, {
      problems: [
        { label: COMMON_ID_NEEDS_KEY_MESSAGE, onSelect: () => undefined },
      ],
    }),
  );
  const entry = page.getByRole("button", { name: COMMON_ID_NEEDS_KEY_MESSAGE });
  await expect.element(entry).toBeInTheDocument();
  const text = document.createRange();
  text.selectNodeContents(entry.element());
  const lines = [...text.getClientRects()];
  expect(lines.length).toBeGreaterThan(1);
  const starts = lines.map(({ left }) => Math.round(left));
  expect(new Set(starts).size).toBe(1);

  // An outside marker is level with the item's first line, where text of no
  // width put ahead of the button is.
  const item = entry.element().closest("li")!;
  const beside = document.createElement("span");
  beside.textContent = "\u200b";
  item.prepend(beside);
  const marker = beside.getBoundingClientRect();
  const first = text.getClientRects()[0];
  expect(Math.abs(marker.top - first.top)).toBeLessThan(first.height / 2);
});

/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";

import { NativeSelect, Select } from "@mantine/core";
import { createElement } from "react";

import { createAppMount } from "./renderApp";

const app = createAppMount();

afterEach(() => app.unmount());

test.each([
  ["Select", createElement(Select, { label: "Channel", data: ["SFTP"] })],
  [
    "NativeSelect",
    createElement(NativeSelect, { label: "Channel", data: ["SFTP"] }),
  ],
])("the arrow of a %s is hidden from screen readers", async (_name, menu) => {
  app.render(menu);
  await expect
    .element(page.getByLabelText("Channel").first())
    .toBeInTheDocument();
  const arrows = [...app.container.querySelectorAll("svg")];
  expect(arrows.length).toBeGreaterThan(0);
  for (const arrow of arrows)
    expect(arrow.closest('[aria-hidden="true"]')).not.toBeNull();
});

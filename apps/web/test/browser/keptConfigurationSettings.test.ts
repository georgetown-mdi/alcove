/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { CopyableCode } from "@components/CopyableCode";
import { KeptConfigurationSettings } from "@console/KeptConfigurationSettings";

import { REFLOW_HEIGHT, REFLOW_WIDTH, lostContent } from "./reflowChecks";
import { createAppMount } from "./renderApp";

const app = createAppMount();

afterEach(async () => {
  app.unmount();
  await page.viewport(1280, 800);
});

const LONG_VALUE = `/srv/${"exchange-with-county-health-".repeat(6)}`;

function renderSettings(): void {
  app.render(
    createElement(KeptConfigurationSettings, {
      view: {
        kind: "shown",
        settings: [
          { key: "connection.channel", source: "file", value: "filedrop" },
          { key: "connection.path", source: "file", value: LONG_VALUE },
          { key: "linkage_terms.identity", source: "file", value: "County" },
          ...Array.from({ length: 12 }, (_, index) => ({
            key: `linkage_terms.linkage_keys[${index}].name`,
            source: "file" as const,
            value: `key ${index}`,
          })),
          ...Array.from({ length: 12 }, (_, index) => ({
            key: `connection.options.option_${index}`,
            source: "file" as const,
            value: index,
          })),
        ],
      },
    }),
  );
}

describe("the settings of a kept alcove.yaml", () => {
  test("stand under a heading for each subject, the long list closed", async () => {
    renderSettings();
    await expect
      .element(page.getByRole("heading", { level: 2, name: /^Matching keys/ }))
      .toBeInTheDocument();
    const toggle = (name: RegExp) => page.getByRole("button", { name });
    await expect
      .element(toggle(/^Timeouts and retries/))
      .toHaveAttribute("aria-expanded", "false");
    await expect
      .element(page.getByText(/^Matching keys, in order/))
      .toMatchTextContent('"key 0", "key 1"');
    await expect
      .element(toggle(/^Matching and sharing/))
      .toHaveAttribute("aria-expanded", "true");
    expect(
      app.container.querySelector('[role="note"] li'),
      "the settings are not all read as one note",
    ).toBeNull();
  });

  test("keep a long value on a phone-size screen", async () => {
    await page.viewport(REFLOW_WIDTH, REFLOW_HEIGHT);
    renderSettings();
    await expect.element(page.getByText(LONG_VALUE)).toBeInTheDocument();
    expect(lostContent(app.container)).toEqual([]);
  });
});

test("a long command scrolls in its own block on a phone-size screen, from the keyboard too", async () => {
  await page.viewport(REFLOW_WIDTH, REFLOW_HEIGHT);
  const code = `docker run -v ${LONG_VALUE}:/work alcove exchange`;
  app.render(createElement(CopyableCode, { code, ariaLabel: "command" }));
  await expect.element(page.getByText(code)).toBeInTheDocument();
  const block = app.container.querySelector("pre") as HTMLElement;
  expect(block.scrollWidth).toBeGreaterThan(block.clientWidth);
  block.scrollLeft = block.scrollWidth;
  expect(block.scrollLeft).toBeGreaterThan(0);
  expect(block.tabIndex).toBe(0);
  expect(lostContent(app.container)).toEqual([]);
});

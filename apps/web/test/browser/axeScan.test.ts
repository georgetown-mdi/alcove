/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test } from "vitest";
import { createElement } from "react";

import { userEvent } from "vitest/browser";

// Paints the page's background, which the contrast readings are against.
import "@mantine/core/styles.css";

import { axeViolations, expectNoAxeViolations } from "./axeScan";
import { createAppMount } from "./renderApp";

const app = createAppMount();

afterEach(app.unmount);

const STYLES = `
  .axe-scan-probe { color: #000000; background: #ffffff; border: 0; }
  .axe-scan-probe:hover { color: #b0b0b0; }
`;

async function mount(): Promise<{
  above: HTMLElement;
  root: HTMLElement;
  button: HTMLElement;
}> {
  app.render(
    createElement(
      "div",
      { "data-above": true },
      createElement("style", null, STYLES),
      createElement(
        "section",
        null,
        createElement(
          "button",
          { type: "button", className: "axe-scan-probe" },
          "Try again",
        ),
      ),
    ),
  );
  await expect.poll(() => app.container.querySelector("button")).not.toBeNull();
  return {
    above: app.container.querySelector<HTMLElement>("[data-above]")!,
    root: app.container.querySelector("section")!,
    button: app.container.querySelector("button")!,
  };
}

async function rules(root: Element): Promise<Array<string>> {
  return (await axeViolations(root)).map(({ rule }) => rule);
}

test("a scan reads a control the pointer rests on in its resting colours", async () => {
  const { root, button } = await mount();
  await userEvent.hover(button);
  await expect.poll(() => button.matches(":hover")).toBe(true);
  expect(await rules(root)).toEqual(["color-contrast"]);

  await expectNoAxeViolations(root);
});

test.each(["on", "above"] as const)(
  "a scan reads a fade held partway %s the scanned element as finished",
  async (where) => {
    const { above, root } = await mount();
    const faded = where === "on" ? root : above;
    faded.style.opacity = "0";
    expect(getComputedStyle(faded).opacity).toBe("0");
    faded.style.transition = "opacity 1s linear";
    faded.style.opacity = "1";
    const [fade] = faded.getAnimations();
    fade.pause();
    fade.currentTime = 300;
    expect(await rules(root)).toEqual(["color-contrast"]);

    await expectNoAxeViolations(root);
  },
);

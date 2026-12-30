/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import { Collapse } from "@mantine/core";

// The step checks read the page's background, which this stylesheet paints.
import "@mantine/core/styles.css";

import { WorkShell } from "@exchange/WorkShell";

import { axeViolations } from "./axeScan";
import { createAppMount } from "./renderApp";
import { expectStepAccessible } from "./stepChecks";

const app = createAppMount();

afterEach(app.unmount);

// The theme's controls keep their contrast under the pointer, so the hover
// state that fails here comes from this test's own rule.
const HOVER_ONLY_FAILURE = `
  .step-checks-probe { color: #000000; background: #ffffff; border: 0; }
  .step-checks-probe:hover { color: #b0b0b0; }
`;

// A control under a resting pointer paints its hover colours, which axe
// measures below 4.5:1; the step checks read it in its resting state.
test("the step checks scan a control the pointer rests on in its resting state", async () => {
  app.render(
    createElement(
      "main",
      null,
      createElement("style", null, HOVER_ONLY_FAILURE),
      createElement("h1", null, "Confirm your columns"),
      createElement(
        "button",
        { type: "button", className: "step-checks-probe" },
        "Start exchange",
      ),
    ),
  );
  await expect
    .poll(() => app.container.querySelector(".step-checks-probe"))
    .not.toBeNull();
  const button = app.container.querySelector(
    ".step-checks-probe",
  ) as HTMLElement;
  await userEvent.hover(button);
  await expect.poll(() => button.matches(":hover")).toBe(true);
  expect((await axeViolations(app.container)).map(({ rule }) => rule)).toEqual([
    "color-contrast",
  ]);

  await expectStepAccessible(app.container);
});

// The work shell reorders its ledger and work column at 320 px; the journey
// goes on from the control it reached.
test("the step checks leave focus on the control the journey reached", async () => {
  app.render(
    createElement(WorkShell, {
      ledger: createElement("aside", { "aria-label": "Exchange" }, "Terms"),
      children: [
        createElement("h1", { key: "heading" }, "Confirm your columns"),
        createElement(
          "button",
          { key: "start", type: "button" },
          "Start exchange",
        ),
      ],
    }),
  );
  const button = page.getByRole("button", { name: "Start exchange" });
  await expect.element(button).toBeInTheDocument();
  button.element().focus();
  await expect.element(button).toHaveFocus();

  await expectStepAccessible(app.container);

  await expect.element(button).toHaveFocus();
});

// A closing panel is hidden from assistive technology before it leaves the
// layout: until its transition's end handler runs, its button is focusable
// inside hidden content.
test("the step checks wait for a closing panel to leave the page", async () => {
  const panel = (expanded: boolean) =>
    createElement(
      "main",
      null,
      createElement("h1", null, "Confirm your columns"),
      createElement(
        Collapse,
        // Long enough that the panel is still closing when the checks start.
        { expanded, transitionDuration: 60_000 },
        createElement("button", { type: "button" }, "Start exchange"),
      ),
    );
  app.render(panel(true));
  await expect
    .element(page.getByRole("button", { name: "Start exchange" }))
    .toBeVisible();
  app.render(panel(false));
  await expect
    .poll(() =>
      app.container
        .getAnimations({ subtree: true })
        .some((animation) => animation instanceof CSSTransition),
    )
    .toBe(true);

  await expectStepAccessible(app.container);
});

const DARK_ONLY_FAILURES = [
  {
    what: "text under 4.5:1",
    css: `.step-checks-probe { color: #333333; background: #222222; }`,
    failure: /text contrast in the dark scheme/,
  },
  {
    what: "a field boundary under 3:1",
    css: `.step-checks-probe { border: 1px solid #333333; background: #222222; }`,
    failure: /control boundaries in the dark scheme/,
  },
];

for (const { what, css, failure } of DARK_ONLY_FAILURES)
  test(`the step checks report ${what} in the dark scheme of a page rendered light`, async () => {
    app.render(
      createElement(
        "main",
        null,
        createElement(
          "style",
          null,
          `:root[data-mantine-color-scheme="dark"] ${css}`,
        ),
        createElement("h1", null, "Confirm your columns"),
        what.startsWith("text")
          ? createElement("p", { className: "step-checks-probe" }, "Probe")
          : createElement("input", {
              "aria-label": "Probe",
              className: "step-checks-probe",
            }),
      ),
      { forceColorScheme: "light" },
    );
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toBeInTheDocument();

    await expect(expectStepAccessible(app.container)).rejects.toThrow(failure);
    expect(document.documentElement.dataset.mantineColorScheme).toBe("light");
  });

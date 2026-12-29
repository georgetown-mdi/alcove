/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import { clickAsSafari } from "./safariClicks";
import { createAppMount } from "./renderApp";

// Chromium gives a clicked button the focus. Safari's clicks are stood in for
// by taking the focus away again as the mouse button comes up.

const app = createAppMount();
let undo: () => void;

beforeEach(() => {
  undo = clickAsSafari();
});

afterEach(() => {
  undo();
  app.unmount();
});

const button = (name: string) => page.getByRole("button", { name });

describe("a click that leaves the pressed button without the focus", () => {
  test("gives the button the focus before the page answers the click", async () => {
    let focusedAtClick: Element | null = null;
    app.render(
      createElement(
        "button",
        {
          type: "button",
          onClick: () => {
            focusedAtClick = document.activeElement;
          },
        },
        createElement("span", null, "Save"),
      ),
    );
    await userEvent.click(button("Save"));
    expect(focusedAtClick).toBe(button("Save").element());
    await expect.element(button("Save")).toHaveFocus();
  });

  test("leaves a button that holds the focus elsewhere as it is", async () => {
    app.render(
      createElement(
        "button",
        {
          type: "button",
          onMouseDown: (event: MouseEvent) => event.preventDefault(),
        },
        "Bold",
      ),
    );
    await userEvent.click(button("Bold"));
    await expect.element(button("Bold")).not.toHaveFocus();
  });

  test("leaves the focus in the field where Enter sends the form", async () => {
    let sent = 0;
    app.render(
      createElement(
        "form",
        {
          onSubmit: (event: SubmitEvent) => {
            event.preventDefault();
            sent += 1;
          },
        },
        createElement("input", { "aria-label": "Name" }),
        createElement("button", { type: "submit" }, "Send"),
      ),
    );
    await userEvent.click(page.getByLabelText("Name"));
    (page.getByLabelText("Name").element() as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(sent).toBe(1);
    await expect.element(page.getByLabelText("Name")).toHaveFocus();
  });
});

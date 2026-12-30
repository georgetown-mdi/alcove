/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { AsyncConfirmButton } from "@components/AsyncConfirmButton";
import { BusyButton } from "@components/BusyButton";

import { createAppMount } from "./renderApp";

const app = createAppMount();
afterEach(() => {
  app.unmount();
});

const button = () => page.getByRole("button", { name: "Save" });

/** The page with a heading over a form holding the button, or without it. */
function renderPage(
  props: Parameters<typeof BusyButton>[0] | undefined,
  onSubmit = vi.fn<(event: Event) => void>(),
) {
  app.render(
    createElement(
      "main",
      null,
      createElement("h1", null, "Riverbend quarterly"),
      createElement("h2", null, "Settings"),
      createElement(
        "form",
        {
          onSubmit: (event: Event) => {
            event.preventDefault();
            onSubmit(event);
          },
        },
        props && createElement(BusyButton, props, "Save"),
      ),
      createElement("h2", null, "Run history"),
    ),
  );
}

describe("a button whose action takes a moment", () => {
  test("keeps the focus while it works, says so, and refuses a second press", async () => {
    const onClick = vi.fn();
    const onSubmit = vi.fn();
    renderPage({ type: "submit", onClick }, onSubmit);
    await userEvent.click(button());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    renderPage({ type: "submit", onClick, busy: true }, onSubmit);
    await expect.element(button()).toHaveAccessibleName("Save (working)");
    await expect.element(button()).toHaveAttribute("aria-disabled", "true");
    await expect.element(button()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    renderPage({ type: "submit", onClick }, onSubmit);
    await expect.element(button()).toHaveAccessibleName("Save");
    await expect.element(button()).not.toHaveAttribute("aria-disabled");
    await expect.element(button()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  test("keeps the focus when its action leaves nothing to do, until the focus moves on", async () => {
    renderPage({});
    await userEvent.click(button());
    renderPage({ disabled: true });
    await expect.element(button()).toHaveFocus();
    await expect.element(button()).toHaveAttribute("aria-disabled", "true");

    (button().element() as HTMLElement).blur();
    await expect.element(button()).toHaveAttribute("disabled");
  });

  test("without the focus, is a disabled button as any other", async () => {
    renderPage({ busy: true });
    await expect.element(button()).toHaveAttribute("disabled");
    await expect.element(button()).not.toHaveAttribute("aria-disabled");
  });

  test("gives the focus to the heading it stood under when it leaves the page", async () => {
    renderPage({});
    await userEvent.click(button());
    renderPage(undefined);
    await expect
      .element(page.getByRole("heading", { name: "Settings" }))
      .toHaveFocus();
  });

  test("leaving without the focus moves no focus", async () => {
    renderPage({});
    await expect.element(button()).toBeInTheDocument();
    renderPage(undefined);
    await expect.element(button()).not.toBeInTheDocument();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("a confirmed action that removes its own row", () => {
  test("gives the focus to the heading of the list", async () => {
    const renderList = (row: boolean) =>
      app.render(
        createElement(
          "main",
          null,
          createElement("h1", null, "Your recurring exchanges"),
          row &&
            createElement(AsyncConfirmButton, {
              triggerLabel: "Remove",
              title: "Remove from this browser",
              confirmLabel: "Remove it",
              failureTitle: "Not removed",
              failureText: "Try again.",
              onConfirm: () => {
                renderList(false);
                return Promise.resolve();
              },
              children: "It cannot be undone.",
            }),
        ),
      );
    renderList(true);
    await userEvent.click(page.getByRole("button", { name: "Remove" }));
    await userEvent.click(page.getByRole("button", { name: "Remove it" }));
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: "Your recurring exchanges" }))
      .toHaveFocus();
  });
});

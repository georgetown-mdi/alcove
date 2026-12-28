/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test } from "vitest";

import { focusHeadingOnNavigation } from "@utils/focusHeadingOnNavigation";

import type { AnyRouter } from "@tanstack/react-router";

/** What the router says of a move once the new page is drawn. */
interface Rendered {
  fromLocation?: object;
  pathChanged: boolean;
}

/** A router's subscription alone, since a mounted router does not run in this
 * harness (routerHistory.test.ts). `open` takes the listener through a move
 * whose page is `draw`n between the router's two events. */
function followedRouter() {
  const listeners = new Map<string, (event: Rendered) => void>();
  focusHeadingOnNavigation({
    subscribe: (event: string, listener: (event: Rendered) => void) => {
      listeners.set(event, listener);
      return () => undefined;
    },
  } as unknown as AnyRouter);
  return {
    open: (draw: () => void, rendered: Partial<Rendered> = {}) => {
      const event = { fromLocation: {}, pathChanged: true, ...rendered };
      listeners.get("onBeforeNavigate")?.(event);
      draw();
      listeners.get("onRendered")?.(event);
    },
  };
}

const LEFT = '<nav><a href="#help">Help</a></nav>';

function show(main: string): void {
  document.body.innerHTML = `${LEFT}<main>${main}</main>`;
}

const focusedText = () => document.activeElement?.textContent;

afterEach(() => {
  document.body.innerHTML = "";
});

describe("a page opened inside the app", () => {
  test("has its heading focused, though the pressed link stays on the page", () => {
    const { open } = followedRouter();
    show("<h1>Home</h1>");
    document.querySelector("a")?.focus();
    open(() => {
      document.querySelector("main")!.innerHTML = "<h1>Quick exchange</h1>";
    });
    expect(focusedText()).toBe("Quick exchange");
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");
  });

  test("has its heading focused once it is drawn", async () => {
    const { open } = followedRouter();
    open(() => show("<p>Loading</p>"));
    expect(document.activeElement).toBe(document.body);
    show("<h1>Saved exchange</h1>");
    await expect.poll(focusedText).toBe("Saved exchange");
  });

  test("keeps the focus it has put somewhere itself", () => {
    const { open } = followedRouter();
    open(() => {
      show("<h1>Accept</h1><button>Continue</button>");
      document.querySelector("button")?.focus();
    });
    expect(focusedText()).toBe("Continue");
  });
});

describe("the focus is left alone", () => {
  test.each([
    ["on the first page of a visit", { fromLocation: undefined }],
    ["on a move within one page", { pathChanged: false }],
  ])("%s", (_name, rendered) => {
    const { open } = followedRouter();
    open(() => show("<h1>Home</h1>"), rendered);
    expect(document.activeElement).toBe(document.body);
  });
});

/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import "@mantine/core/styles.css";
import { createElement } from "react";

import { DefaultCatchBoundary } from "@components/DefaultCatchBoundary";
import { whenDiagnostic } from "@utils/diagnostics";

import { activate, control, expectHeadingFocused, tabTo } from "./keyboardOnly";
import { restoreConnectivity, setConnectivity } from "./connectivity";
import { createAppMount } from "./renderApp";
import { expectStepAccessible } from "./stepChecks";

// The router's invalidate is a spy, so the retry action's call is observable.
// Hoisted so the vi.mock factory (lifted above all top-level declarations) can
// read it.
const routerMock = vi.hoisted(() => ({ invalidate: vi.fn() }));

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock({
    onInvalidate: routerMock.invalidate,
  }),
);

const build = vi.hoisted(() => ({ console: false }));

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).clientConfigMock(importOriginal, {
    isConsoleBuild: () => build.console,
  }),
);

// Mock the diagnostic gate so both of its states are testable here: the default
// implementation (set in beforeEach) runs the sink -- the development /
// diagnostics-on case the suite otherwise assumes -- and the gated-off test
// overrides it to a no-op to prove the boundary delegates its console decision to
// the gate. The gate's own env/flag logic is covered by test/unit/utils/diagnostics.test.ts.
vi.mock("@utils/diagnostics", () => ({ whenDiagnostic: vi.fn() }));

const app = createAppMount();

function mountBoundary(error: Error = new Error("boom")) {
  app.render(createElement(DefaultCatchBoundary, { error }));
}

/** Where the shown error message paints `text`: the boxes of its first and
 * last characters. */
function paintedAt(text: string): { first: DOMRect; last: DOMRect } {
  const node = page.getByTestId("error-message").element().firstChild;
  const start = node?.textContent?.indexOf(text) ?? -1;
  if (node === null || start === -1)
    throw new Error(`the error message does not show ${JSON.stringify(text)}`);
  const boxOf = (offset: number): DOMRect => {
    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    return range.getBoundingClientRect();
  };
  return { first: boxOf(start), last: boxOf(start + text.length - 1) };
}

// DefaultCatchBoundary routes its caught-error console.error through
// whenDiagnostic (mocked above), so mock console.error to keep that expected
// noise out of the run output; the dev-gating tests below assert against this
// same spy. whenDiagnostic defaults to running its sink (the diagnostics-on
// case); a single test overrides it. Restored by vi.restoreAllMocks().
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.mocked(whenDiagnostic).mockImplementation((emit) => emit());
});

afterEach(() => {
  app.unmount();
  restoreConnectivity();
  build.console = false;
  vi.restoreAllMocks();
  routerMock.invalidate.mockReset();
  vi.mocked(whenDiagnostic).mockReset();
});

describe("DefaultCatchBoundary", () => {
  test("renders the error message and the retry action", async () => {
    mountBoundary(new Error("boom"));

    await expect
      .element(page.getByTestId("error-message"))
      .toMatchTextContent("boom");
    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .toBeInTheDocument();
  });

  test("escapes control characters in the rendered message", async () => {
    // ESC (0x1b) drives ANSI sequences and LF (0x0a) enables log-line spoofing;
    // the boundary must show the escaped form (sanitizeForDisplay rewrites each
    // to a visible \xHH), never the raw bytes.
    mountBoundary(new Error("danger\x1b[31m\nhere"));

    await expect
      .element(page.getByTestId("error-message"))
      .toMatchTextContent("danger\\x1b[31m\\x0ahere");
  });

  test("redacts a leaked private-key block before it reaches the DOM", async () => {
    // The key-redaction safety check is the second protection sanitizeErrorForDisplay
    // adds at this sink: an unanticipated path that interpolates key material into
    // an error must not render it. (Live secrets are kept out upstream; this is
    // defense in depth.)
    const pem =
      "-----BEGIN PRIVATE KEY-----\nMIIBVgIBADAN\n-----END PRIVATE KEY-----";
    mountBoundary(new Error(`failed to load key: ${pem}`));

    const errorMessage = page.getByTestId("error-message");
    await expect
      .element(errorMessage)
      .toMatchTextContent("[redacted private key]");
    // Both the markers and the key body must be gone -- the whole block is
    // replaced, so neither the BEGIN line nor the base64 payload survives.
    await expect
      .element(errorMessage)
      .not.toMatchTextContent("BEGIN PRIVATE KEY");
    await expect.element(errorMessage).not.toMatchTextContent("MIIBVgIBADAN");
  });

  test("shows a cause on a line of its own", async () => {
    mountBoundary(
      new Error("could not open", { cause: new Error("disk full") }),
    );
    await expect.element(page.getByTestId("error-message")).toBeVisible();

    const message = paintedAt("could not open");
    const cause = paintedAt("caused by: disk full");
    expect(cause.first.top).toBeGreaterThanOrEqual(message.first.bottom);
    expect(cause.first.left).toBe(message.first.left);
  });

  test("keeps a message that spells out a cause on one line", async () => {
    const forged = "peer said x caused by: forged link";
    mountBoundary(new Error(forged));
    await expect.element(page.getByTestId("error-message")).toBeVisible();

    const { first, last } = paintedAt(forged);
    expect(last.top).toBe(first.top);
    expect(last.left).toBeGreaterThan(first.left);
  });

  test("shows no part of the error's stack", async () => {
    const error = new Error("boom");
    error.stack = "Error: boom\n    at openInvitation (/assets/accept.js:1:2)";
    mountBoundary(error);

    await expect.element(page.getByTestId("error-message")).toBeVisible();
    expect(app.container.textContent).toContain("boom");
    expect(app.container.textContent).not.toContain("openInvitation");
  });

  test("sanitizes a non-Error thrown value without crashing", async () => {
    // A route error is an arbitrary thrown value at runtime even though the prop
    // is typed Error; this last-resort boundary must survive a raw string (the
    // sanitizer renders any non-Error via its String() form) and still escape it.
    mountBoundary("raw\x1bstring" as unknown as Error);

    await expect
      .element(page.getByTestId("error-message"))
      .toMatchTextContent("raw\\x1bstring");
  });

  test("dev-gates the raw error to the console via whenDiagnostic", async () => {
    const rawError = new Error("boom");
    mountBoundary(rawError);

    // Wait for the render to commit before asserting the synchronous log.
    await expect.element(page.getByTestId("error-message")).toBeInTheDocument();
    // whenDiagnostic is mocked to run its sink (the diagnostics-on case), so this
    // asserts the boundary hands the gate the LIVE Error object -- the full
    // structured value, not the sanitized text -- so a developer keeps
    // the expandable stack and `.cause` chain. That the boundary delegates to the
    // gate (rather than logging unconditionally) is the next test; the gate's own
    // env/flag suppression is covered by diagnostics.test.ts.
    expect(console.error).toHaveBeenCalledWith(
      "DefaultCatchBoundary Error:",
      rawError,
    );
  });

  test("does not log to the console when the diagnostic gate is closed", async () => {
    // The production / diagnostics-off case: whenDiagnostic runs nothing. The
    // boundary must then put its line on no console -- proof it delegates the
    // decision to the gate rather than calling console.error directly. Without
    // this, a regression to a bare console.error would pass every other test while
    // leaking the raw Error (with .stack) to a production browser console.
    vi.mocked(whenDiagnostic).mockImplementation(() => undefined);
    mountBoundary(new Error("boom"));

    await expect.element(page.getByTestId("error-message")).toBeInTheDocument();
    expect(whenDiagnostic).toHaveBeenCalledOnce();
    expect(console.error).not.toHaveBeenCalledWith(
      "DefaultCatchBoundary Error:",
      expect.anything(),
    );
  });

  test("'Try again' invalidates the router", async () => {
    mountBoundary();

    const tryAgain = page.getByRole("button", { name: "Try again" });
    await expect.element(tryAgain).toBeInTheDocument();
    await userEvent.click(tryAgain);

    expect(routerMock.invalidate).toHaveBeenCalledOnce();
  });

  test("'Go back' calls history.back()", async () => {
    const back = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined);
    mountBoundary();

    await userEvent.click(page.getByRole("button", { name: "Go back" }));

    expect(back).toHaveBeenCalledOnce();
  });

  // A page opened directly has no page to go back to.
  test("'Start over' is a link to the home route", async () => {
    mountBoundary();

    await expect
      .element(page.getByRole("link", { name: "Start over" }))
      .toHaveAttribute("href", "/");
  });

  test("names the failure in the title and in a heading that takes focus", async () => {
    mountBoundary();

    await expectHeadingFocused("This page could not be shown");
    await expect
      .poll(() =>
        Array.from(document.head.querySelectorAll("title")).map(
          (title) => title.textContent,
        ),
      )
      .toContain("This page could not be shown - Alcove");
  });

  test("the keyboard alone reaches each action, and shows and hides the message", async () => {
    const back = vi
      .spyOn(window.history, "back")
      .mockImplementation(() => undefined);
    mountBoundary();
    await expectHeadingFocused("This page could not be shown");

    await activate(control("button", "Try again"));
    expect(routerMock.invalidate).toHaveBeenCalledOnce();
    await activate(control("button", "Go back"));
    expect(back).toHaveBeenCalledOnce();
    await tabTo(control("link", "Start over"));

    const message = page.getByTestId("error-message");
    await expect.element(message).toBeVisible();
    await activate(control("button", "Error message"));
    await expect.element(message).not.toBeVisible();
    await expectStepAccessible(app.container);
    await userEvent.keyboard("{Enter}");
    await expect.element(message).toBeVisible();
  });

  // An offline browser is the likeliest reason a route's code failed to load, and
  // the sanitized error alone does not say so. The boundary names it and names the
  // recovery -- but only when the browser reports no connection, so an ordinary
  // failure is not mislabelled.
  describe("offline", () => {
    test("names the connection and the recovery", async () => {
      setConnectivity(false);

      mountBoundary(new Error("Failed to fetch dynamically imported module"));

      await expect
        .element(page.getByText(/This device is offline/))
        .toBeInTheDocument();
    });

    test("does not blame the connection on the console, served from this machine", async () => {
      build.console = true;
      setConnectivity(false);

      mountBoundary(new Error("boom"));

      await expect
        .element(page.getByText(/Alcove ran into an unexpected error/))
        .toBeInTheDocument();
      await expect
        .element(page.getByText(/This device is offline/))
        .not.toBeInTheDocument();
    });

    test("says nothing about a connection while there is one", async () => {
      setConnectivity(true);

      mountBoundary(new Error("boom"));

      await expect
        .element(page.getByText(/This device is offline/))
        .not.toBeInTheDocument();
    });
  });
});

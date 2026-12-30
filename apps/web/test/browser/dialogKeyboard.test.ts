/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test, vi } from "vitest";
import { createElement } from "react";

import { page, userEvent } from "vitest/browser";

import "@mantine/core/styles.css";

import {
  ACCEPT_TERMS_CHANGE_LABEL,
  STOP_RUN_LABEL,
  termsChangeQuestionText,
} from "@recurring/managedTermsChangeModel";
import {
  AnotherExchangeFoot,
  FailureRecoveryButton,
} from "@exchange/RunSurface";
import { ConfirmedActionButton } from "@components/ConfirmedActionButton";
import { DISCARD_KEEPS_EXCHANGE_FILES } from "@exchange/discardFolder";
import { TermsChangeQuestion } from "@recurring/ManagedTermsChange";

import { activate, control } from "./keyboardOnly";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { acceptorTerms } from "./acceptFixtures";
import { expectLayoutHolds } from "./reflowChecks";
import { expectNoAccessibilityViolations } from "./accessibilityRules";
import { expectNoAxeViolations } from "./axeScan";

// A confirm dialog opened from the keyboard holds focus while open, passes
// both scans, and lets the keyboard out with Escape back to its trigger
// (WCAG 2.1.2, 2.4.3). No dialog in the app turns Escape off
// (test/unit/wcagSourceChecks.test.ts).

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
});

test("Escape closes a confirm the keyboard opened and returns focus to its trigger", async () => {
  app.render(
    createElement(ConfirmedActionButton, {
      label: "Remove this exchange",
      variant: "danger",
      statement: "This removes the saved exchange from this browser.",
      onConfirm: () => undefined,
    }),
  );
  await expect
    .element(page.getByRole("button", { name: "Remove this exchange" }))
    .toBeInTheDocument();
  await activate(control("button", "Remove this exchange"));

  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  await expect
    .poll(() => document.activeElement?.textContent)
    .toBe("This removes the saved exchange from this browser.");
  expect(dialog.element().contains(document.activeElement)).toBe(true);
  await expect.element(dialog).toHaveAccessibleName("Remove this exchange?");
  expect(dialog.element().hasAttribute("aria-describedby")).toBe(false);
  expectNoAccessibilityViolations(dialog.element());
  await expectNoAxeViolations(dialog.element());
  await expectLayoutHolds(dialog.element());

  await userEvent.tab();
  expect(document.activeElement?.textContent).toBe("Cancel");
  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  await expect
    .poll(() => document.activeElement?.textContent)
    .toBe("Remove this exchange");
});

test("the question about a partner's changed terms opens on the change, before Accept", async () => {
  app.render(
    createElement(TermsChangeQuestion, {
      change: {
        delta: {
          received: { added: ["county"], removed: [] },
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: [],
        },
        partnerTerms: acceptorTerms,
        adoptedTerms: acceptorTerms,
        continuable: true,
      },
      shortfall: undefined,
      matchingKeyTurnedOff: undefined,
      onAnswer: () => undefined,
    }),
  );
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  await expect
    .poll(() => dialog.element().contains(document.activeElement))
    .toBe(true);
  const read = document.activeElement?.textContent;
  expect(read?.startsWith(termsChangeQuestionText(true))).toBe(true);
  expect(read?.endsWith("county")).toBe(true);
  expectNoAccessibilityViolations(dialog.element());
  await expectNoAxeViolations(dialog.element());
});

test("a partner's change the input file does not cover offers only to stop the run", async () => {
  const onAnswer = vi.fn();
  app.render(
    createElement(TermsChangeQuestion, {
      change: {
        delta: {
          received: undefined,
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: ["linkageFields"],
        },
        partnerTerms: acceptorTerms,
        adoptedTerms: acceptorTerms,
        continuable: false,
      },
      shortfall: {
        kind: "columns",
        missing: [{ name: "phone", type: "phone_number" }],
      },
      matchingKeyTurnedOff: undefined,
      onAnswer,
    }),
  );
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  await expect.element(dialog.getByText(/no column for: /)).toBeVisible();
  await expect
    .element(dialog.getByRole("button", { name: ACCEPT_TERMS_CHANGE_LABEL }))
    .not.toBeInTheDocument();
  await dialog.getByRole("button", { name: STOP_RUN_LABEL }).click();
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith(false);
});

const FOLDER = {
  name: "job-1",
  contents: {
    results: true,
    record: false,
    sharedSecret: false,
    receipt: false,
    log: false,
    input: false,
  },
};

test.each([
  {
    says: "a recovery that discards the run",
    trigger: "Try again",
    title: "Leave the record?",
    shown: (onYes: () => void) =>
      createElement(FailureRecoveryButton, {
        label: "Try again",
        onAct: onYes,
        recordConfirm: { title: "Leave the record?", body: "It is deleted." },
        folder: FOLDER,
      }),
    ends: DISCARD_KEEPS_EXCHANGE_FILES,
  },
  {
    says: "another exchange over results not downloaded",
    trigger: "Set up another exchange",
    title: "Leave without your downloads?",
    shown: (onYes: () => void) =>
      createElement(AnotherExchangeFoot, {
        onNavigate: onYes,
        leaveConfirm: {
          title: "Leave without your downloads?",
          body: "It is deleted.",
        },
        folder: FOLDER,
      }),
    ends: "Copy out anything you need from that folder first.",
  },
])(
  "the question before $says opens on all it warns of",
  async ({ trigger, title, shown, ends }) => {
    const onYes = vi.fn();
    app.render(shown(onYes));
    await expect
      .element(page.getByRole("button", { name: trigger }))
      .toBeInTheDocument();
    await activate(control("button", trigger));
    const dialog = page.getByRole("dialog", { name: title });
    await expect.element(dialog).toBeVisible();
    await expect
      .poll(() => dialog.element().contains(document.activeElement))
      .toBe(true);
    const read = document.activeElement?.textContent;
    expect(read?.startsWith("It is deleted.")).toBe(true);
    expect(read).toContain("alcove-results-<time>.csv");
    expect(read?.endsWith(ends)).toBe(true);
    expect(dialog.element().hasAttribute("aria-describedby")).toBe(false);
    expectNoAccessibilityViolations(dialog.element());
    await expectNoAxeViolations(dialog.element());

    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe("Cancel");
    await userEvent.tab();
    expect(document.activeElement?.textContent).toBe(trigger);
    expect(onYes).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.poll(() => document.activeElement?.textContent).toBe(trigger);
  },
);

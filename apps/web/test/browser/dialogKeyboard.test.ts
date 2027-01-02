/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test, vi } from "vitest";
import { createElement } from "react";

import { page, userEvent } from "vitest/browser";

import "@mantine/core/styles.css";

import {
  ACCEPT_TERMS_CHANGE_LABEL,
  DECLINE_TERMS_CHANGE_LABEL,
  STOP_RUN_LABEL,
  termsLead,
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

import type { ComponentProps } from "react";
import type { ManagedTermsDecision } from "@psi/managed/managedTermsDecision";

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

/** Shows the question about a change of the partner's terms. */
function askAboutTerms(
  asked: Partial<ComponentProps<typeof TermsChangeQuestion>> = {},
  continuable = true,
): void {
  app.render(
    createElement(TermsChangeQuestion, {
      about: undefined,
      change: {
        delta: {
          received: { added: ["county"], removed: [] },
          sent: undefined,
          partnerDeduplicate: undefined,
          otherTerms: [],
        },
        partnerTerms: acceptorTerms,
        adoptedTerms: acceptorTerms,
        continuable,
      },
      weighed: undefined,
      continuesAs: undefined,
      kept: false,
      matchingKeyTurnedOff: undefined,
      onAnswer: () => undefined,
      ...asked,
    }),
  );
}

test("the question about a partner's changed terms opens on the change, before Accept", async () => {
  askAboutTerms();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  await expect
    .poll(() => dialog.element().contains(document.activeElement))
    .toBe(true);
  const read = document.activeElement?.textContent;
  expect(read?.startsWith(termsLead("run", true))).toBe(true);
  expect(read?.endsWith("county")).toBe(true);
  expectNoAccessibilityViolations(dialog.element());
  await expectNoAxeViolations(dialog.element());
});

const COVERED = {
  acceptable: true,
  withoutColumn: [],
  write: {},
  before: {
    linkageTerms: {
      ...acceptorTerms,
      output: { expectsOutput: true, shareWithPartner: false },
    },
    metadata: [
      { name: "notes", type: "other", role: "payload", isPayload: true },
    ],
  },
  get exchangeFile() {
    return {
      ...this.before,
      linkageTerms: {
        ...acceptorTerms,
        output: { expectsOutput: true, shareWithPartner: true },
      },
    };
  },
};
const NOT_COVERED = {
  acceptable: false,
  inputNeeded: false,
  missing: [{ field: { name: "phone", type: "phone_number" } }],
  missingSent: [],
  withoutColumn: [],
  write: {},
  before: { linkageTerms: acceptorTerms, metadata: [] },
  exchangeFile: {
    linkageTerms: {
      ...acceptorTerms,
      linkageFields: [
        ...acceptorTerms.linkageFields,
        { name: "phone", type: "phone_number" },
      ],
      linkageKeys: [
        ...acceptorTerms.linkageKeys,
        { name: "phone alone", elements: [{ field: "phone" }] },
      ],
    },
    metadata: [],
  },
};
const weighedAs = (decision: object) => ({
  decision: decision as ManagedTermsDecision,
});

test.each([
  ["the run goes on under", undefined, true],
  ["the run stops for and the file covers", weighedAs(COVERED), false],
])(
  "a change %s offers Accept and Decline, and says what each does",
  async (_, weighed, continuable) => {
    askAboutTerms({ weighed }, continuable);
    const dialog = page.getByRole("dialog");
    await expect
      .element(
        dialog.getByText(termsLead(continuable ? "run" : "run-stops", true), {
          exact: true,
        }),
      )
      .toBeVisible();
    const sending = dialog.getByText(
      'your partner also receives these columns from you: "notes".',
    );
    if (weighed === undefined)
      await expect.element(sending).not.toBeInTheDocument();
    else await expect.element(sending).toBeVisible();
    for (const name of [ACCEPT_TERMS_CHANGE_LABEL, DECLINE_TERMS_CHANGE_LABEL])
      await expect.element(dialog.getByRole("button", { name })).toBeVisible();
    await expect
      .element(dialog.getByRole("button", { name: STOP_RUN_LABEL }))
      .not.toBeInTheDocument();
  },
);

test.each([
  [
    "the file does not cover, kept",
    weighedAs(NOT_COVERED),
    true,
    /in use for Phone number\. Stop this run, then choose the column on/,
  ],
  [
    "the file does not cover, not kept",
    weighedAs(NOT_COVERED),
    false,
    /in use for Phone number\. Ask your partner for a terms update, and/,
  ],
  [
    "no run accepts",
    { error: new Error("the rule they break") },
    true,
    /the rule they break\W* Their terms wait on this exchange's page\./,
  ],
])(
  "a change %s offers only to stop the run, and names neither Accept nor Decline",
  async (_, weighed, kept, said) => {
    const onAnswer = vi.fn();
    askAboutTerms({ weighed, kept, onAnswer }, false);
    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByText(termsLead("run-stops", false), { exact: true }))
      .toBeVisible();
    await expect.element(dialog.getByText(said)).toBeVisible();
    expect(dialog.element().textContent).not.toMatch(/Accept|Decline/);
    await dialog.getByRole("button", { name: STOP_RUN_LABEL }).click();
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith(false);
  },
);

const FOLDER = {
  name: "job-1",
  contents: {
    results: true,
    record: false,
    terms: false,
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

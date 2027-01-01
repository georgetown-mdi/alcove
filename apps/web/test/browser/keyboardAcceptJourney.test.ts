/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { CONFIRMING_PROTOCOL_STAGE_ID } from "@alcove/exchange/exchange";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";

import {
  clearManagedExchanges,
  listManagedExchanges,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { WAITING_STAGE_ID } from "@psi/waitingStage";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";
import { stagesFor } from "@exchange/exchangeRun";

import {
  KEYBOARD_JOURNEY_TIMEOUT_MS,
  activate,
  control,
  expectHeadingFocused,
  tabTo,
  toggle,
  typeInto,
} from "./keyboardOnly";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectColumnTableInNoSizeContainer } from "./reflowChecks";
import { expectStepAccessible } from "./stepChecks";

import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// The accept flow and the recurring setup that follows it, driven from the
// keyboard alone (keyboardOnly.ts): each step's controls are reached by Tab and
// operated by Enter or Space, focus lands on the incoming step's heading, and
// the rule scan (accessibilityRules.ts) runs on each step and on the result.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// The run settles itself with a matched result, the call order the real
// lifecycle fires, so the journey reaches Done with no hand-fired callback.
const journeyResultsUrl = URL.createObjectURL(new Blob(["a,b\nx,y\n"]));
vi.mock("@psi/exchangeLifecycle", async (importOriginal) => {
  const mocks = await import("./moduleMocks");
  return mocks.exchangeLifecycleMock(importOriginal, (options) =>
    Promise.resolve().then(() => {
      if (options.signal.aborted) return;
      options.onStages(
        stagesFor(
          minimalPreparedExchange({ linkageTerms: acceptorTerms }),
          "acceptor",
        ),
      );
      options.onStage(WAITING_STAGE_ID);
      options.onStage(CONFIRMING_PROTOCOL_STAGE_ID);
      options.onResult(
        {
          kind: "matched" as const,
          resultsUrl: journeyResultsUrl,
          matchedRecordCount: 12,
        },
        mocks.TEST_RUN_COMPLETION,
      );
    }),
  );
});

// The backup downloads a file the runner cannot save; the export is stubbed to
// the result it hands the surface.
vi.mock("@psi/managed/managedExchangeExport", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  exportManagedBackup: () =>
    Promise.resolve({
      backedUpAt: new Date("2026-07-10T09:00:00.000Z"),
      fileName: "alcove-backup-Riverbend-quarterly-2026-07-10T090000Z.json",
    }),
}));

// Kept apart from the shared acceptor terms: built on the default terms, so it
// carries today's date and no version, which the shared fixed-date terms do not.
const acceptorTerms: LinkageTerms = {
  ...getDefaultLinkageTerms("County Health Department"),
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  linkageFields: [
    { name: "firstName", type: "first_name" },
    { name: "lastName", type: "last_name" },
  ],
  linkageKeys: [
    { name: "first", elements: [{ field: "firstName" }] },
    { name: "last", elements: [{ field: "lastName" }] },
  ],
};

async function invitationHash(): Promise<string> {
  const token: InvitationToken = {
    version: "1",
    linkageTerms: acceptorTerms,
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3600 * 1000).toISOString(),
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  };
  return encodeInvitation(token);
}

vi.setConfig({ testTimeout: KEYBOARD_JOURNEY_TIMEOUT_MS });

const app = createAppMount();

beforeEach(async () => {
  await clearManagedExchanges();
});

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  window.location.hash = "";
  await clearManagedExchanges();
});

/** Accepts the invitation through to Done from the keyboard. */
async function acceptByKeyboard(): Promise<void> {
  window.location.hash = await invitationHash();
  app.render(createElement(WebAcceptorScreen));

  await expect
    .element(page.getByText("Invitation from County Health Department"))
    .toBeInTheDocument();
  await expectStepAccessible(app.container);
  await activate(control("button", "Continue: consent & your file"));

  await expectHeadingFocused("Consent & your file");
  await expectStepAccessible(app.container);
  await tabTo(
    (focused) => focused.getAttribute("aria-label") === "Your data file",
  );
  const fileInput = document.activeElement;
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File(["first_name,last_name\nAlice,Smith\n"], "cohort_intake.csv", {
      type: "text/csv",
    }),
  );
  await expect
    .element(page.getByText("cohort_intake.csv", { exact: true }))
    .toBeInTheDocument();
  await toggle(control("checkbox", /./));
  await typeInto(control("textbox", "Your name or agency"), "Sam Alvarez");
  await expect
    .element(page.getByLabelText("Your name"))
    .toHaveValue("Sam Alvarez");
  await activate(control("button", "Accept and continue"));

  await expectHeadingFocused("Confirm your columns");
  expectColumnTableInNoSizeContainer();
  await expect
    .element(page.getByText("All 2 keys can match"))
    .toBeInTheDocument();
  await expectStepAccessible(app.container);
  await activate(control("button", "Start exchange"));

  await expect
    .element(page.getByRole("heading", { level: 1 }))
    .toMatchTextContent("Exchange complete");
}

test("accept: review, consent, columns and the result, from the keyboard", async () => {
  await acceptByKeyboard();
  await expectHeadingFocused("Exchange complete - 12 matched records");
  await expect
    .element(page.getByText(/^Exchange complete.*12.*matched records/))
    .toBeInTheDocument();
  await expectStepAccessible(app.container);
  await tabTo(control("link", "Download result: results.csv"));
});

test("recurring setup: save the accepted exchange, then step through its surface, from the keyboard", async () => {
  await acceptByKeyboard();

  await typeInto(control("textbox", "Label"), "Riverbend quarterly");
  await activate(control("button", "Save as a recurring exchange"));
  await expect
    .poll(() => document.activeElement?.textContent ?? "")
    .toContain("Saved as a recurring exchange.");
  await expectStepAccessible(app.container);

  const [saved] = await listManagedExchanges();
  expect(saved.label).toBe("Riverbend quarterly");
  app.unmount();
  app.render(createElement(ManagedRunSurface, { id: saved.id }));

  await expect
    .element(page.getByRole("heading", { level: 1 }))
    .toMatchTextContent("Riverbend quarterly");
  await expectStepAccessible(app.container);

  await activate(control("button", "Download a backup"));
  // No screen of its own: the line in the panel's live region is the feedback,
  // and focus stays on the control.
  await expect
    .element(page.getByRole("status").filter({ hasText: "Backed up as of" }))
    .toBeInTheDocument();
  expect(document.activeElement?.textContent).toBe("Download a backup");
  await expectStepAccessible(app.container);
});

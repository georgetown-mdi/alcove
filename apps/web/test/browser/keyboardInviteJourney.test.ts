/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";

import { WebInviterScreen as InviterScreen } from "@web/WebInviterScreen";
import { stagesFor } from "@exchange/exchangeRun";

import {
  KEYBOARD_JOURNEY_TIMEOUT_MS,
  activate,
  control,
  expectHeadingFocused,
  tabTo,
  typeInto,
} from "./keyboardOnly";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectColumnTableInNoSizeContainer } from "./reflowChecks";
import { expectConsole } from "./expectedConsole";
import { expectStepAccessible } from "./stepChecks";

import {
  TEST_RUN_COMPLETION,
  lifecycleCall,
  lifecycleCalls,
} from "./moduleMocks";

import type { CapturedLifecycle } from "./moduleMocks";

// The invite flow driven from the keyboard alone (keyboardOnly.ts): the file
// and the terms through to a created invitation, then the result and the
// failure a run can end in. Each step is held to the rule scan
// (accessibilityRules.ts).

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

// The run is recorded rather than run, so a test fires the callbacks the real
// lifecycle fires to reach the result or the failure.
vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

vi.setConfig({ testTimeout: KEYBOARD_JOURNEY_TIMEOUT_MS });

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  lifecycleCalls.length = 0;
});

/** Creates the invitation from the keyboard and returns the run it started. */
async function inviteByKeyboard(): Promise<CapturedLifecycle> {
  app.render(createElement(InviterScreen));
  await expect.element(page.getByLabelText("Your name")).toBeInTheDocument();
  await expectStepAccessible(app.container);

  await typeInto(control("textbox", "Your name or agency"), "Dana Okafor");
  await tabTo(
    (focused) => focused.getAttribute("aria-label") === "Your data file",
  );
  const fileInput = document.activeElement;
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File(
      [
        "client_id,first_name,last_name,dob,program_code\n" +
          "1,Ann,Lee,01/02/1990,A\n2,Bo,Ray,03/04/1985,B\n",
      ],
      "clients.csv",
      { type: "text/csv" },
    ),
  );
  await expect
    .element(page.getByText("clients.csv", { exact: true }))
    .toBeInTheDocument();
  await expectStepAccessible(app.container);
  await activate(control("button", "Continue to matching & sharing"));

  await expectHeadingFocused("Matching & sharing");
  expectColumnTableInNoSizeContainer();
  await expectStepAccessible(app.container);
  await activate(control("button", "Continue to review & create"));

  await expectHeadingFocused(/Review/);
  await expectStepAccessible(app.container);
  await activate(control("button", "Create invitation"));

  await expectHeadingFocused("Your invitation is ready");
  await expectStepAccessible(app.container);
  await tabTo(control("button", "Copy invitation as a link"));
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  return lifecycleCall(0);
}

test("invite: file, matching, review and the created invitation, then the result, from the keyboard", async () => {
  const run = await inviteByKeyboard();
  run.onStages(
    stagesFor(
      minimalPreparedExchange({
        linkageTerms: getDefaultLinkageTerms("Keyboard journey"),
      }),
    ),
  );
  run.onStage("waiting for peer");
  run.onStage("confirming protocol");
  run.onResult(
    {
      kind: "matched",
      resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
      matchedRecordCount: 12,
    },
    TEST_RUN_COMPLETION,
  );

  await expectHeadingFocused("Exchange complete - 12 matched records");
  await expectStepAccessible(app.container);
  await tabTo(control("link", "Download result: results.csv"));
});

test("invite: a failed run takes focus and its retry is reachable from the keyboard", async () => {
  expectConsole("error", "Error: transport");
  const run = await inviteByKeyboard();
  run.onStage("waiting for peer");
  run.onError({ category: "exchange", error: new Error("transport") });

  await expect
    .poll(() => document.activeElement?.textContent ?? "")
    .toContain("The exchange stopped before it finished");
  await expectStepAccessible(app.container);
  await activate(control("button", "Try again"));
  await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
  await expectHeadingFocused("Your invitation is ready");
});

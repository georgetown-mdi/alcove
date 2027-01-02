/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  AppShellStatus,
  resetAutomaticApplyNotice,
} from "@components/AppShellStatus";
import {
  appShellUpdateHeldHere,
  appShellUpdateHoldLockName,
} from "@utils/appShellUpdateHold";
import {
  buildManagedExchangeRecord,
  composeManagedExchangeFile,
} from "@psi/managed/managedRecordBuild";
import {
  noteAutomaticAppShellUpdate,
  resetAppShellUpdate,
} from "@utils/appShellUpdate";
import { ManagedConnectionSettings } from "@recurring/ManagedConnectionSettings";
import { useBeforeUnloadPrompt } from "@exchange/useUnloadGuard";

import { activate, control } from "./keyboardOnly";
import { createAppMount } from "./renderApp";
import { openSections } from "./savedExchangeSections";
import { pageWithUpdateWaiting } from "./waitingAppUpdate";

// What holds back the scheduled runner's apply of a waiting app update, in
// Chromium, whose Web Locks are what another window reads: an armed leave-page
// prompt holds it in every window, and an unsaved edit holds it in this one.
// The apply's own decision over both is test/unit/psi/unattendedRuntimeBoundaries.test.ts.
// The banner's Reload is held back by neither; the prompt decides its order.

const app = createAppMount();

afterEach(app.unmount);

/** Whether any context of this origin holds the cross-window hold now. */
async function heldAcrossWindows(): Promise<boolean> {
  const { held } = await navigator.locks.query();
  return (
    held?.some((lock) => lock.name === appShellUpdateHoldLockName("run")) ===
    true
  );
}

function Prompt({ armed }: { armed: boolean }) {
  useBeforeUnloadPrompt(armed);
  return null;
}

describe("an armed leave-page prompt", () => {
  test("holds the update back across windows for as long as it is armed", async () => {
    app.render(createElement(Prompt, { armed: false }));
    expect(await heldAcrossWindows()).toBe(false);

    app.render(createElement(Prompt, { armed: true }));
    await vi.waitFor(async () => {
      expect(await heldAcrossWindows()).toBe(true);
    });

    app.render(createElement(Prompt, { armed: false }));
    await vi.waitFor(async () => {
      expect(await heldAcrossWindows()).toBe(false);
    });
  });
});

describe("the update banner's Reload", () => {
  afterEach(resetAppShellUpdate);

  const reload = () => page.getByRole("button", { name: "Reload" });

  test("has the new version take over before the reload", async () => {
    const steps = await pageWithUpdateWaiting();
    app.render(createElement(AppShellStatus));

    await reload().click();

    await vi.waitFor(() => {
      expect(steps).toEqual(["take over", "landed", "reload"]);
    });
    // The page is still there until it unloads, with no second Reload offered.
    await expect.element(reload()).not.toBeInTheDocument();
  });

  test("is reached and pressed from the keyboard", async () => {
    const steps = await pageWithUpdateWaiting();
    app.render(createElement(AppShellStatus));
    await expect.element(reload()).toBeVisible();

    await activate(control("button", "Reload"));

    await vi.waitFor(() => {
      expect(steps).toEqual(["take over", "landed", "reload"]);
    });
  });

  test("reloads first while the leave-page prompt is armed", async () => {
    const steps = await pageWithUpdateWaiting();
    app.render([
      createElement(AppShellStatus, { key: "status" }),
      createElement(Prompt, { key: "prompt", armed: true }),
    ]);

    await reload().click();

    expect(steps).toEqual(["reload"]);
    await expect.element(reload()).toBeVisible();
  });
});

describe("the line after an update the scheduled runner applied", () => {
  beforeEach(resetAutomaticApplyNotice);
  afterEach(resetAutomaticApplyNotice);

  test("is dismissed from the keyboard", async () => {
    noteAutomaticAppShellUpdate();
    app.render(createElement(AppShellStatus));
    const dismiss = page.getByRole("button", { name: "Dismiss" });
    await expect.element(dismiss).toBeVisible();

    await activate(control("button", "Dismiss"));

    await expect.element(dismiss).not.toBeInTheDocument();
  });
});

describe("a saved exchange's connection settings", () => {
  test("hold the update back here from an edit until it is saved", async () => {
    const record = buildManagedExchangeRecord({
      label: "Riverbend quarterly",
      exchangeFile: composeManagedExchangeFile({
        connection: { channel: "webrtc", host: "signaling.example.org" },
        linkageTerms: getDefaultLinkageTerms("County Health Dept"),
      }),
      side: "acceptor",
      sharedSecret: generateSharedSecret(),
    });
    app.render(
      createElement(ManagedConnectionSettings, {
        record,
        onSave: () => Promise.resolve(record),
        build: () => ({ kind: "none" as const }),
      }),
    );
    await openSections("Connection settings");
    const server = page.getByRole("textbox", { name: "Coordination server" });
    await expect.element(server).toBeInTheDocument();
    expect(appShellUpdateHeldHere()).toBe(false);

    // The scheme the page's own protocol admits.
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    await userEvent.fill(server, `${scheme}://other.example.org/api/`);
    await vi.waitFor(() => {
      expect(appShellUpdateHeldHere()).toBe(true);
    });

    await page
      .getByRole("button", { name: "Save connection settings" })
      .click();
    await expect
      .element(page.getByText("Connection settings saved."))
      .toBeInTheDocument();
    expect(appShellUpdateHeldHere()).toBe(false);
  });
});

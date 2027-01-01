/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import {
  clearManagedExchanges,
  createManagedExchange,
} from "@psi/managed/managedExchangeStore";
import { ManagedRunSurface } from "@recurring/ManagedRunSurface";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { resetAttendedRuns } from "@recurring/attendedRuns";

import { createAppMount, flushPendingUpdates } from "./renderApp";

import type { ManagedTermsChangeAsk } from "@psi/managed/managedTermsProposal";
import type { TermsChange } from "@alcove/exchange/protocolSetup";

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const { answers, started } = vi.hoisted(() => ({
  answers: [] as Array<boolean>,
  started: vi.fn(),
}));

/** The stubbed run asks about a terms change only once it was stopped, as a run
 * does whose stop lands while it stores the change. */
vi.mock("@psi/managed/managedRunDriver", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    runManagedExchangeInBrowser: async ({
      signal,
      decideTermsChange,
    }: {
      signal: AbortSignal;
      decideTermsChange: ManagedTermsChangeAsk;
    }) => {
      started();
      await new Promise((stopped) => signal.addEventListener("abort", stopped));
      answers.push(
        await decideTermsChange(
          { continuable: false } as TermsChange,
          { error: new Error("not covered") },
          true,
          undefined,
        ),
      );
      throw new Error("the run was stopped");
    },
  };
});

async function workingFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return await root.getDirectoryHandle("managed-folder", { create: true });
}

const app = createAppMount();

beforeEach(clearManagedExchanges);

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  resetAttendedRuns();
  await clearManagedExchanges();
});

test("a question asked after the run was stopped is answered no", async () => {
  const created = await createManagedExchange({
    label: "Riverbend quarterly",
    exchangeFile: composeManagedExchangeFile({
      connection: { channel: "webrtc", host: "signaling.example.org" },
      linkageTerms: getDefaultLinkageTerms("County Health Dept"),
    }),
    side: "inviter",
    sharedSecret: generateSharedSecret(),
    workingDirectoryHandle: await workingFolder(),
  });
  app.render(createElement(ManagedRunSurface, { id: created.id }));
  const runButton = page.getByRole("button", { name: "Run exchange" });
  await expect.element(runButton).toBeEnabled();
  await runButton.click();

  await expect.poll(() => started.mock.calls.length).toBe(1);
  await page.getByRole("button", { name: "Stop this run" }).click();
  await expect.poll(() => answers).toEqual([false]);
});

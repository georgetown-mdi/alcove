import { resolve } from "node:path";

import { expect, vi } from "vitest";

import { webRoot } from "./prodServer.js";

import type { FileChooser, Page } from "playwright";
import type { StandaloneBroker } from "../utils/standaloneBroker.ts";

// The two parties of a one-off exchange, driven through the built app's own
// screens, for the suites that run a whole exchange between two browser pages.

/** The bundle fetch, a CSV parse, and the invitation mint. */
export const LOAD_TIMEOUT_MS = 30_000;
/** Re-renders off state the app already holds. */
export const STEP_TIMEOUT_MS = 15_000;
/** Budget for the app to hydrate before the dropzone answers a click. */
export const HYDRATION_TIMEOUT_MS = 20_000;
export const ACTION_TIMEOUT_MS = 5_000;
/** The rendezvous, the key exchange, and a PSI round per linkage key of the
 * default terms, on two parties sharing one machine. */
export const EXCHANGE_TIMEOUT_MS = 120_000;
const CHOOSER_PROBE_TIMEOUT_MS = 2_000;

const inviterFile = resolve(webRoot, "../../test_data/fake_data_1.csv");
const acceptorFile = resolve(webRoot, "../../test_data/fake_data_2.csv");

/** Choose `path` through the dropzone's own file chooser, retrying only the
 * click that opens it: the chooser opens once hydration has attached the
 * handler, so a file set earlier is never lost. */
export async function chooseFile(page: Page, label: string, path: string) {
  const dropzone = page
    .locator(".mantine-Dropzone-root")
    .filter({ has: page.getByLabel(label) });
  let chooser: FileChooser | undefined;
  await vi.waitFor(
    async () => {
      const opened = await Promise.all([
        page.waitForEvent("filechooser", { timeout: CHOOSER_PROBE_TIMEOUT_MS }),
        dropzone.click({ timeout: ACTION_TIMEOUT_MS }),
      ]);
      chooser = opened[0];
    },
    { timeout: HYDRATION_TIMEOUT_MS, interval: 200 },
  );
  if (chooser === undefined) throw new Error("no file chooser was captured");
  await chooser.setFiles(path);
}

/** Open the inviter's screen at `base`, create an invitation that names
 * `broker`, and return its link. The inviter then waits for its partner. The
 * page's context needs the clipboard permissions. */
export async function createInvitation(
  inviter: Page,
  base: string,
  broker: StandaloneBroker,
): Promise<string> {
  await inviter.goto(`${base}/exchange`, {
    waitUntil: "load",
    timeout: LOAD_TIMEOUT_MS,
  });
  await chooseFile(inviter, "Your data file", inviterFile);
  await inviter
    .getByText("fake_data_1.csv", { exact: true })
    .first()
    .waitFor({ timeout: LOAD_TIMEOUT_MS });
  await inviter
    .getByLabel("Your name")
    .fill("Inviter Org", { timeout: ACTION_TIMEOUT_MS });
  await inviter
    .getByRole("button", { name: "Continue to matching & sharing" })
    .click({ timeout: STEP_TIMEOUT_MS });
  await inviter
    .getByRole("button", { name: "Continue to review & create" })
    .click({ timeout: STEP_TIMEOUT_MS });
  await inviter
    .getByRole("button", { name: /^Connection settings/ })
    .click({ timeout: STEP_TIMEOUT_MS });
  await inviter
    .getByLabel("Coordination server")
    .fill(`ws://127.0.0.1:${broker.port}${broker.path}/`, {
      timeout: STEP_TIMEOUT_MS,
    });
  await inviter
    .getByRole("button", { name: "Create invitation" })
    .click({ timeout: STEP_TIMEOUT_MS });
  await inviter
    .getByRole("button", { name: "Copy invitation as a link" })
    .click({ timeout: LOAD_TIMEOUT_MS });
  const deepLink = await inviter.evaluate(() => navigator.clipboard.readText());
  expect(deepLink).toContain("/accept#");
  return deepLink;
}

/** Open the invitation at `deepLink`, consent to it, and choose the acceptor's
 * file, stopping at the button {@link startExchange} presses. */
export async function acceptInvitation(
  acceptor: Page,
  deepLink: string,
): Promise<void> {
  await acceptor.goto(deepLink, {
    waitUntil: "load",
    timeout: LOAD_TIMEOUT_MS,
  });
  await acceptor
    .getByRole("button", { name: "Continue: consent & your file" })
    .click({ timeout: LOAD_TIMEOUT_MS });
  await acceptor
    .getByRole("checkbox", { name: "I have reviewed the terms" })
    .check({ timeout: STEP_TIMEOUT_MS });
  await acceptor
    .getByRole("textbox", { name: "Your name or agency" })
    .fill("Acceptor Org", { timeout: ACTION_TIMEOUT_MS });
  await acceptor.locator("input[type=file]").setInputFiles(acceptorFile);
  await acceptor
    .getByText("fake_data_2.csv", { exact: true })
    .first()
    .waitFor({ timeout: LOAD_TIMEOUT_MS });
  await acceptor
    .getByRole("button", { name: "Accept and continue" })
    .click({ timeout: STEP_TIMEOUT_MS });
  await acceptor
    .getByRole("button", { name: "Start exchange" })
    .waitFor({ timeout: LOAD_TIMEOUT_MS });
}

/** Press the acceptor's Start exchange. */
export function startExchange(acceptor: Page): Promise<void> {
  return acceptor
    .getByRole("button", { name: "Start exchange" })
    .click({ timeout: STEP_TIMEOUT_MS });
}

/** Resolves once `party`'s page says the exchange is complete. */
export function untilExchangeComplete(party: Page): Promise<void> {
  return party
    .getByRole("heading", { name: "Exchange complete", level: 1 })
    .waitFor({ timeout: EXCHANGE_TIMEOUT_MS });
}

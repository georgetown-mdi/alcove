import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { chromium } from "playwright";

import { browserDisableFeaturesSwitch } from "../../vite.config.ts";
import { startStandaloneBroker } from "../utils/standaloneBroker.ts";

import {
  EXCHANGE_TIMEOUT_MS,
  STEP_TIMEOUT_MS,
  acceptInvitation,
  createInvitation,
  startExchange,
} from "./exchangeParties.js";
import { hasHostedBuild } from "./prodServer.js";
import { startHostedSite } from "./deployments.js";

import type { Browser, Page } from "playwright";
import type { StandaloneBroker } from "../utils/standaloneBroker.ts";
import type { StaticHost } from "../staticHost/server.js";

// One party of a one-off exchange closes its tab while the records are being
// matched, and the other party's page says what happened and how both sides
// connect again. Each party is a browser context of its own, so the closed
// tab's connection ends with it.

const SETUP_TIMEOUT_MS = 60_000;

const CLOSED =
  "The connection to your partner closed before the exchange finished.";

/** Close `page` as a person does, leaving at the browser's question. */
async function closeTab(page: Page): Promise<void> {
  page.on("dialog", (dialog) => void dialog.accept());
  const closed = page.waitForEvent("close");
  await page.close({ runBeforeUnload: true });
  await closed;
}

describe.skipIf(!hasHostedBuild)("a partner's page closed mid-run", () => {
  let host: StaticHost | undefined;
  let broker: StandaloneBroker | undefined;
  let browser: Browser | undefined;

  beforeAll(async () => {
    host = await startHostedSite();
    broker = await startStandaloneBroker("signaling broker setup failure:");
    browser = await chromium.launch({ args: [browserDisableFeaturesSwitch] });
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await browser?.close();
    await broker?.stop();
    await host?.close();
  }, SETUP_TIMEOUT_MS);

  test.each([
    [
      "inviter",
      `${CLOSED} Ask them to choose Try again on their page, or to open ` +
        "your invitation again, then choose Try again here.",
    ],
    [
      "acceptor",
      `${CLOSED} Ask them to choose Try again on their page or to send you ` +
        "a new invitation, then choose Try again here.",
    ],
  ] as const)(
    "tells the %s that the connection closed and what both sides do",
    async (staying, message) => {
      if (host === undefined || broker === undefined || browser === undefined)
        throw new Error("setup did not finish");
      const inviterContext = await browser.newContext({
        permissions: ["clipboard-read", "clipboard-write"],
      });
      const acceptorContext = await browser.newContext();
      try {
        const inviter = await inviterContext.newPage();
        const acceptor = await acceptorContext.newPage();
        await acceptInvitation(
          acceptor,
          await createInvitation(inviter, host.origin, broker),
        );
        const [stays, leaves] =
          staying === "inviter" ? [inviter, acceptor] : [acceptor, inviter];
        const matching = stays
          .getByText(/^Matching records \(key \d+ of \d+\)$/)
          .first()
          .waitFor({ timeout: EXCHANGE_TIMEOUT_MS });
        await startExchange(acceptor);
        await matching;
        await closeTab(leaves);

        await stays
          .getByRole("heading", { name: "Exchange stopped", level: 1 })
          .waitFor({ timeout: EXCHANGE_TIMEOUT_MS });
        await stays.getByText(message, { exact: true }).waitFor({
          timeout: STEP_TIMEOUT_MS,
        });
        const text = await stays.locator("main").innerText();
        expect(text).not.toMatch(/reported by the exchange/i);
        expect(text).not.toMatch(/none of your data was sent/i);
        expect(
          await stays.getByRole("button", { name: "Try again" }).isEnabled(),
        ).toBe(true);
      } finally {
        await inviterContext.close();
        await acceptorContext.close();
      }
    },
    EXCHANGE_TIMEOUT_MS + SETUP_TIMEOUT_MS,
  );
});

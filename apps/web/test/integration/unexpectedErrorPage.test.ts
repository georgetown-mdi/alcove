import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { chromium } from "playwright";

import { LOAD_TIMEOUT_MS } from "./exchangeParties.js";
import { hasHostedBuild } from "./prodServer.js";
import { startHostedSite } from "./deployments.js";

import type { Browser, Page } from "playwright";
import type { StaticHost } from "../staticHost/server.js";

// The page shown after an unexpected error replaces the root route, which
// renders the whole document, so only a built page in a real browser shows
// that it still has a language, a title and a viewport setting (WCAG 3.1.1,
// 2.4.2, 1.4.10). What the page itself shows is
// test/browser/defaultCatchBoundary.test.ts.

const SETUP_TIMEOUT_MS = 120_000;

const HEADING = "This page could not be shown";

/** The verify page's code, failing as its page renders. */
const BROKEN_PAGE = `export function component() { throw new Error("the page broke"); }`;

describe.skipIf(!hasHostedBuild)("the page shown after an error", () => {
  let host: StaticHost;
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    host = await startHostedSite();
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ serviceWorkers: "block" });
    page = await context.newPage();
    await page.route(/\/assets\/verify-[^/]*\.js$/, (route) =>
      route.fulfill({
        contentType: "application/javascript",
        body: BROKEN_PAGE,
      }),
    );
  }, SETUP_TIMEOUT_MS);

  afterAll(async () => {
    await browser.close();
    await host.close();
  }, SETUP_TIMEOUT_MS);

  test(
    "is a whole document, and Start over leaves it",
    async () => {
      await page.goto(`${host.origin}/quick`);
      await page
        .getByRole("link", { name: "Verify an exchange record" })
        .click();
      await page
        .getByRole("heading", { level: 1, name: HEADING })
        .waitFor({ timeout: LOAD_TIMEOUT_MS });

      await expect.poll(() => page.title()).toBe(`${HEADING} - Alcove`);
      expect(
        await page.evaluate(() => ({
          language: document.documentElement.lang,
          viewport: document
            .querySelector('meta[name="viewport"]')
            ?.getAttribute("content"),
          focused: document.activeElement?.textContent,
        })),
      ).toEqual({
        language: "en",
        viewport: "width=device-width, initial-scale=1",
        focused: HEADING,
      });
      const message = page.getByText("the page broke");
      expect(await message.isVisible()).toBe(false);
      await page.getByRole("button", { name: "Error message" }).click();
      await message.waitFor({ timeout: LOAD_TIMEOUT_MS });

      await page.getByRole("link", { name: "Start over" }).press("Enter");
      await page
        .getByRole("heading", { level: 1, name: HEADING })
        .waitFor({ state: "detached", timeout: LOAD_TIMEOUT_MS });
      expect(new URL(page.url()).pathname).toBe("/");
      await expect
        .poll(() => page.title())
        .toBe("Alcove - encrypted matching and sharing");
    },
    LOAD_TIMEOUT_MS * 4,
  );
});

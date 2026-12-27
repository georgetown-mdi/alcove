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
// test/browser/defaultCatchBoundary.test.ts, and what each kind of error logs is
// test/browser/reactRootOptions.test.ts.

const SETUP_TIMEOUT_MS = 120_000;

const HEADING = "This page could not be shown";

/** The verify page's code, failing as its page renders. */
const BROKEN_PAGE = `export function component() { throw new Error("the page broke"); }`;

/** The verify page's code, failing in a way the page shown after an error
 * fails on too, so that no boundary catches it. */
const UNSHOWABLE_PAGE = `export function component() {
  document.createElement = () => { throw new Error("the page broke"); };
  throw new Error("the page broke");
}`;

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

  /** What the browser console shows, the errors the browser itself reports
   * included, from opening the verify page as `code` until `settled`. */
  async function consoleAfter(
    code: string,
    diagnostics: boolean,
    settled: (page: Page, lines: ReadonlyArray<string>) => Promise<void>,
  ): Promise<Array<string>> {
    const context = await browser.newContext({ serviceWorkers: "block" });
    try {
      if (diagnostics)
        await context.addInitScript(() =>
          localStorage.setItem("alcove:diagnostics", "1"),
        );
      const failing = await context.newPage();
      await failing.route(/\/assets\/verify-[^/]*\.js$/, (route) =>
        route.fulfill({ contentType: "application/javascript", body: code }),
      );
      await failing.goto(`${host.origin}/quick`);
      const link = failing.getByRole("link", {
        name: "Verify an exchange record",
      });
      await link.waitFor({ timeout: LOAD_TIMEOUT_MS });
      const lines: Array<string> = [];
      failing.on("console", (line) => lines.push(line.text()));
      failing.on("pageerror", (error) => lines.push(String(error)));
      await link.click();
      await settled(failing, lines);
      return lines;
    } finally {
      await context.close();
    }
  }

  const errorPageShown = (failing: Page): Promise<void> =>
    failing
      .getByRole("heading", { level: 1, name: HEADING })
      .waitFor({ timeout: LOAD_TIMEOUT_MS });

  test(
    "leaves the error out of the console unless diagnostics are on",
    async () => {
      const off = await consoleAfter(BROKEN_PAGE, false, errorPageShown);
      expect(off.filter((line) => line.includes("the page broke"))).toEqual([]);

      const on = await consoleAfter(BROKEN_PAGE, true, errorPageShown);
      expect(on.filter((line) => line.includes("the page broke"))).toEqual([
        expect.stringMatching(/^Unexpected page error: Error: the page broke/),
      ]);
    },
    LOAD_TIMEOUT_MS * 4,
  );

  test(
    "an error that leaves the page blank is logged without its text",
    async () => {
      const lines = await consoleAfter(
        UNSHOWABLE_PAGE,
        false,
        async (_page, seen) => {
          await expect
            .poll(() => seen.join("\n"), { timeout: LOAD_TIMEOUT_MS })
            .toContain("Alcove could not show this page");
        },
      );
      expect(lines.filter((line) => line.includes("the page broke"))).toEqual(
        [],
      );
    },
    LOAD_TIMEOUT_MS * 2,
  );
});

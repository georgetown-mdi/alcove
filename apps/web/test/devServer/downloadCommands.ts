import type { BrowserCommandContext } from "vitest/node";

/**
 * The names Chromium saves a page's downloads under, registered as vitest
 * browser commands on the `browser` project (apps/web/vite.config.ts). A page
 * sees only the name it asked for; the browser may save the file under
 * another. Loaded by Node's type stripping, not Vite.
 */

type Page = BrowserCommandContext["page"];

const namesByPage = new WeakMap<Page, Array<string>>();

export const downloadCommands = {
  /** Record the page's downloads from here on, forgetting earlier ones. */
  watchDownloads: ({ page }: BrowserCommandContext): void => {
    const watched = namesByPage.get(page);
    if (watched !== undefined) {
      watched.length = 0;
      return;
    }
    const names: Array<string> = [];
    namesByPage.set(page, names);
    page.on("download", (download) => names.push(download.suggestedFilename()));
  },
  /** The browser's name for each download recorded so far, in order. */
  downloadedFileNames: ({ page }: BrowserCommandContext): Array<string> => [
    ...(namesByPage.get(page) ?? []),
  ],
};

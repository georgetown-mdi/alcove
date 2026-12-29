/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page } from "vitest/browser";

import { createElement } from "react";

import "@mantine/core/styles.css";

import { ARRIVAL_DELAY_MS } from "@components/useDeferredAnnouncement";
import { WorkingFolderCard } from "@console/WorkingFolderCard";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { stubConsoleJobApi } from "./consoleStates";

import type { ConsoleJobApi, ConsoleJobApiOptions } from "./consoleStates";

// The start page's working folder: the notice of a missing one, and the change
// of it by the dialog and by a pasted path.

const FOLDER = "C:\\Users\\analyst\\Alcove";
const OTHER = "E:\\Exchanges\\County";
const GET = "GET /api/jobs/working-folder";
const PUT = "PUT /api/jobs/working-folder";
const DIALOG = "POST /api/jobs/working-folder/dialog";

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  vi.unstubAllGlobals();
});

function mount(routes: ConsoleJobApiOptions["routes"]): {
  api: ConsoleJobApi;
  onChanged: ReturnType<typeof vi.fn<() => void>>;
} {
  const api = stubConsoleJobApi({
    routes: { [GET]: { body: { folder: FOLDER } }, ...routes },
  });
  const onChanged = vi.fn<() => void>();
  app.render(createElement(WorkingFolderCard, { onChanged }));
  return { api, onChanged };
}

const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const pathBox = () => page.getByRole("textbox", { name: "New folder" });

/** The folders the page asked the console to change to. */
const asked = ({ captured }: ConsoleJobApi): Array<unknown> =>
  captured
    .filter(({ method }) => method === "PUT")
    .map(({ body }) => JSON.parse(body ?? "null") as unknown);

describe("the console's working folder", () => {
  test("a console whose folder the page does not change shows nothing", async () => {
    const { api } = mount({ [GET]: { body: {} } });
    await vi.waitFor(() => expect(api.captured).toHaveLength(1));
    await flushPendingUpdates();
    expect(button("Change folder").query()).toBeNull();
    expect(page.getByText("Working folder").query()).toBeNull();
  });

  test("a missing folder is named, with the one used instead, and offered again", async () => {
    mount({ [GET]: { body: { folder: FOLDER, missingFolder: OTHER } } });
    await expect
      .element(page.getByLabelText("The folder you used last is not there"))
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          `This console could not find ${OTHER} when it started, so it uses ` +
            `${FOLDER} instead.`,
        ),
      )
      .toBeVisible();
    await button("Change folder").click();
    await expect.element(pathBox()).toHaveValue(OTHER);
  });

  test("a missing folder reported late is spoken from a region that was empty first", async () => {
    stubConsoleJobApi({
      routes: { [GET]: { body: { folder: FOLDER, missingFolder: OTHER } } },
    });
    const answer = window.fetch;
    vi.stubGlobal("fetch", async (...request: Parameters<typeof fetch>) => {
      await new Promise((resolve) => setTimeout(resolve, 2 * ARRIVAL_DELAY_MS));
      return answer(...request);
    });
    const regionTexts: Array<{ text: string | null; at: number }> = [];
    const observer = new MutationObserver(() => {
      const region = document.querySelector('[role="status"]');
      if (region !== null && regionTexts.at(-1)?.text !== region.textContent)
        regionTexts.push({ text: region.textContent, at: performance.now() });
    });
    observer.observe(document.body, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    try {
      app.render(createElement(WorkingFolderCard, { onChanged: () => {} }));
      await expect
        .poll(() => regionTexts.map(({ text }) => text), { timeout: 3_000 })
        .toEqual(["", "The folder you used last is not there"]);
    } finally {
      observer.disconnect();
    }
    const [empty, spoken] = regionTexts;
    // Half the delay, so that a timer's rounding does not matter.
    expect(spoken.at - empty.at).toBeGreaterThan(ARRIVAL_DELAY_MS / 2);
  });

  test("a pasted path is sent as it is, and the change reported once made", async () => {
    const { api, onChanged } = mount({
      [PUT]: { body: { status: "changed" } },
    });
    await button("Change folder").click();
    await expect
      .element(page.getByText("changing the folder stops it"))
      .toBeVisible();
    await pathBox().fill(`"${OTHER}"`);
    await button("Use this folder").click();
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledOnce());
    expect(asked(api)).toEqual([{ folder: `"${OTHER}"` }]);
  });

  test("the dialog fills the box and changes nothing by itself", async () => {
    const { api } = mount({
      [DIALOG]: { body: { status: "chosen", folder: OTHER } },
    });
    await button("Change folder").click();
    await button("Browse").click();
    await expect.element(pathBox()).toHaveValue(OTHER);
    expect(asked(api)).toEqual([]);
  });

  test.each([
    [
      "a dialog that fails",
      { body: { status: "failed" } },
      "The folder window did not work. Paste the folder's path in the box " +
        "instead.",
    ],
    [
      "a console that does not answer",
      { status: 500 },
      "The console did not answer. Check that its window is still open, then " +
        "try again.",
    ],
  ])("%s leaves the box to paste in", async (_name, answer, text) => {
    mount({ [DIALOG]: answer });
    await button("Change folder").click();
    await button("Browse").click();
    await expect.element(page.getByRole("alert")).toHaveTextContent(text);
    await expect.element(pathBox()).toBeEnabled();
  });

  test("a refusal says what to do and keeps the path", async () => {
    const { onChanged } = mount({
      [PUT]: { body: { status: "refused", reason: "not-a-folder" } },
    });
    await button("Change folder").click();
    await pathBox().fill(OTHER);
    await button("Use this folder").click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(
        "There is no folder at that path, or your account cannot open it. " +
          "Check the path. If the folder is on a drive or a network share, " +
          "connect it first.",
      );
    await expect.element(pathBox()).toHaveValue(OTHER);
    expect(onChanged).not.toHaveBeenCalled();
  });

  test("a folder another console works in links to that console", async () => {
    const address = "http://127.0.0.1:3001";
    mount({ [PUT]: { body: { status: "console-running", address } } });
    await button("Change folder").click();
    await pathBox().fill(OTHER);
    await button("Use this folder").click();
    await expect
      .element(page.getByRole("link", { name: "Go to that console" }))
      .toHaveAttribute("href", address);
  });
});

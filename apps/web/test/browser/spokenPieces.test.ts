/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

import { HelpLink, TopBar } from "@exchange/TopBar";
import { CopyRow } from "@exchange/RunSurface";
import { DisclosureSection } from "@components/DisclosureSection";
import { FileDropzone } from "@components/FileDropzone";
import { Ledger } from "@exchange/Ledger";
import { NewTabLink } from "@components/NewTabLink";
import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";

import { createAppMount } from "./renderApp";

// What a screen reader is given by the pieces the exchange screens share: the
// names of file buttons, the steps of the top bar, words set apart by layout
// alone, and a message already there when its screen arrives.

const app = createAppMount();

afterEach(() => {
  app.unmount();
});

describe("a drop zone's file button", () => {
  const taken: Array<string> = [];
  const zone = (props: {
    chosenName?: string;
    loading?: boolean;
    disabled?: boolean;
  }) =>
    createElement(FileDropzone, {
      label: "Your data file",
      chosenName: undefined,
      prompt: "Drop your CSV here, or browse",
      maxMb: 5,
      onFile: (file: File) => taken.push(file.name),
      ...props,
    });
  const input = () =>
    app.container.querySelector<HTMLInputElement>('input[type="file"]')!;

  beforeEach(() => {
    taken.length = 0;
  });

  test("is the one stop there, and says which file it takes, then the one it holds", async () => {
    app.render(zone({}));
    await expect
      .element(page.getByLabelText("Your data file"))
      .toBeInTheDocument();
    await userEvent.tab();
    expect(document.activeElement).toBe(input());
    expect(input().getAttribute("aria-label")).toBe("Your data file");
    await userEvent.tab();
    expect(app.container.contains(document.activeElement)).toBe(false);

    app.render(zone({ chosenName: "clients.csv" }));
    await expect
      .element(page.getByLabelText("Your data file, chosen: clients.csv"))
      .toBeInTheDocument();
    expect(input().getAttribute("aria-label")).toBe(
      "Your data file, chosen: clients.csv",
    );
  });

  test("keeps the focus while its file is read, and is said to be unavailable", async () => {
    app.render(zone({}));
    await expect.poll(() => input()).not.toBeNull();
    input().focus();
    app.render(zone({ loading: true }));
    await expect.poll(() => input().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(input());
  });

  test("takes a chosen file", async () => {
    app.render(zone({}));
    await userEvent.upload(
      page.getByLabelText("Your data file"),
      new File(["a\n"], "clients.csv", { type: "text/csv" }),
    );
    await expect.poll(() => taken).toEqual(["clients.csv"]);
  });

  // The browser sends no change event for the file an input already holds, and
  // `userEvent.upload` sends one regardless, so the empty input is what shows
  // that the same file can be chosen again.
  test("lets go of its file when opened by the keyboard, so the same one is taken again", async () => {
    const file = new File(["a\n"], "clients.csv", { type: "text/csv" });
    app.render(zone({}));
    await userEvent.upload(page.getByLabelText("Your data file"), file);
    await expect.poll(() => taken).toEqual(["clients.csv"]);
    expect(input().files).toHaveLength(1);

    let opened = 0;
    input().addEventListener("click", () => (opened += 1));
    input().focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => opened).toBe(1);
    expect(input().files).toHaveLength(0);

    await userEvent.upload(page.getByLabelText("Your data file"), file);
    await expect.poll(() => taken).toEqual(["clients.csv", "clients.csv"]);
  });

  test("is opened once by a click on the zone", async () => {
    app.render(zone({}));
    const prompt = page.getByText("Drop your CSV here, or browse");
    await expect.element(prompt).toBeInTheDocument();
    let opened = 0;
    input().addEventListener("click", () => (opened += 1));
    await userEvent.click(prompt);
    await expect.poll(() => opened).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(opened).toBe(1);
  });
});

describe("the top bar's steps", () => {
  beforeEach(async () => {
    await page.viewport(1280, 800);
  });

  test("are buttons only where they can be chosen, and a finished one says so", async () => {
    app.render(
      createElement(TopBar, {
        navLabel: "Exchange setup",
        steps: [
          { label: "Your file", state: "done", onSelect: () => undefined },
          { label: "Matching", state: "done" },
          { label: "Review", state: "current" },
          { label: "Share", state: "pending" },
        ],
      }),
    );
    const steps = page.getByRole("navigation", { name: "Exchange setup" });
    await expect.element(steps).toBeVisible();
    expect(
      steps
        .getByRole("button")
        .elements()
        .map((button) => button.textContent),
    ).toEqual(["Your file, completed"]);
    expect(steps.element().textContent).toContain("Matching, completed");
    expect(steps.element().textContent).not.toContain("Review, completed");
    expect(steps.element().textContent).not.toContain("Share, completed");
    expect(
      steps.element().querySelector('[aria-current="step"]')?.textContent,
    ).toContain("Review");
  });
});

describe("words set apart by layout alone have a space between them", () => {
  /** The text the page lays out. A space the layout drops, as at the start of
   * a line, is not in it, and a screen reader does not get it either. */
  function text(): string {
    const nodes = document.createTreeWalker(
      app.container,
      NodeFilter.SHOW_TEXT,
    );
    let laidOut = "";
    while (nodes.nextNode()) {
      const node = nodes.currentNode as Text;
      if (node.parentElement?.closest("style") !== null) continue;
      for (let index = 0; index < node.length; index++) {
        const character = document.createRange();
        character.setStart(node, index);
        character.setEnd(node, index + 1);
        if (character.getBoundingClientRect().width > 0)
          laidOut += node.data[index];
      }
    }
    return laidOut;
  }

  test("a link that opens a new tab", async () => {
    app.render(
      createElement(NewTabLink, {
        href: "https://example.org/",
        children: "Learn more about relays",
      }),
    );
    await expect
      .poll(text)
      .toContain("Learn more about relays (opens in a new tab)");
  });

  test("the Help link", async () => {
    app.render(createElement(HelpLink));
    await expect.poll(text).toContain("Help (opens in a new tab)");
  });

  test("a disclosure and its summary", async () => {
    app.render(
      createElement(DisclosureSection, {
        label: "Check the signatures",
        summary: "Optional",
        open: false,
        onToggle: () => undefined,
        children: createElement("p"),
      }),
    );
    await expect.poll(text).toContain("Check the signatures Optional");
  });

  test("a copy row and its hint", async () => {
    app.render(
      createElement(CopyRow, {
        label: "Invitation as text",
        noun: "invitation",
        hint: "Your partner accepts with this text",
        value: "abc",
      }),
    );
    await expect
      .poll(text)
      .toContain("Invitation as text Your partner accepts with this text");
  });

  test("a Customize row and its fact", async () => {
    await page.viewport(1280, 800);
    app.render(
      createElement(Ledger, {
        title: "This exchange",
        rows: [],
        customize: [
          {
            label: "Matching keys",
            fact: "10 keys",
            onSelect: () => undefined,
          },
        ],
      }),
    );
    await expect.poll(text).toContain("Matching keys 10 keys");
  });
});

test("a message there when its screen arrives fills a region that was empty first", async () => {
  const Verdict = ({ message }: { message: string }) =>
    createElement("p", { role: "status" }, useDeferredAnnouncement(message));
  const mountedAt = performance.now();
  app.render(
    createElement(Verdict, { message: "This file cannot match yet." }),
  );
  const status = page.getByRole("status");
  await expect.element(status).toHaveTextContent("This file cannot match yet.");
  expect(performance.now() - mountedAt).toBeGreaterThan(200);

  app.render(createElement(Verdict, { message: "All keys can match." }));
  await expect.element(status).toHaveTextContent("All keys can match.");
});

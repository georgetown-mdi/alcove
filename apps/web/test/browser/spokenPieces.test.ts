/// <reference types="@vitest/browser-playwright/context" />

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

import "@mantine/core/styles.css";

import {
  ARRIVAL_DELAY_MS,
  useDeferredAnnouncement,
} from "@components/useDeferredAnnouncement";
import { HelpLink, TopBar } from "@exchange/TopBar";
import { BusyButton } from "@components/BusyButton";
import { CopyRow } from "@exchange/RunSurface";
import { DisclosureSection } from "@components/DisclosureSection";
import { FileDropzone } from "@components/FileDropzone";
import { Ledger } from "@exchange/Ledger";
import { NewTabLink } from "@components/NewTabLink";
import { StatusRegion } from "@components/StatusRegion";

import { createAppMount } from "./renderApp";
import { listenForStatus } from "./spokenStatus";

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
    maxSize?: number;
    onFile?: (file: File) => void;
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

  /** A page that names the file it was given, until told of another. */
  let nameChosen: (name: string | undefined) => void;
  function Holder() {
    const [chosenName, setChosenName] = useState<string>();
    nameChosen = setChosenName;
    return zone({
      chosenName,
      maxSize: 10,
      onFile: (file) => {
        taken.push(file.name);
        setChosenName(file.name);
      },
    });
  }
  const label = () => input().getAttribute("aria-label");
  const heldFile = () => input().files?.item(0)?.name;
  async function pick(name: string, content = "a\n"): Promise<void> {
    await expect.poll(input).not.toBeNull();
    await userEvent.upload(
      page.elementLocator(input()),
      new File([content], name, { type: "text/csv" }),
    );
  }

  test("a file picked with it is named by the input alone", async () => {
    app.render(createElement(Holder));
    await pick("clients.csv");
    await expect.poll(heldFile).toBe("clients.csv");
    await expect.poll(label).toBe("Your data file");
  });

  test("the file chosen is spoken after its name is shown, each time one is chosen", async () => {
    app.render(createElement(Holder));
    await expect.poll(input).not.toBeNull();
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());
    await pick("clients.csv");
    await expect
      .poll(() => listening.heard(), { timeout: 5000 })
      .toEqual(["You chose clients.csv."]);
    await pick("clients.csv");
    await expect
      .poll(() => listening.heard(), { timeout: 5000 })
      .toEqual(["You chose clients.csv.", "You chose clients.csv."]);
    nameChosen("sample.csv");
    await expect
      .poll(() => listening.heard().at(-1), { timeout: 5000 })
      .toBe("You chose sample.csv.");
  });

  test("a file being read is spoken once it is read, and one already there is not spoken", async () => {
    app.render(zone({ chosenName: "clients.csv" }));
    await expect.poll(input).not.toBeNull();
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());
    app.render(zone({ chosenName: "clients.csv", loading: true }));
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(listening.heard()).toEqual([]);
    app.render(zone({ chosenName: "next.csv" }));
    await expect
      .poll(() => listening.heard(), { timeout: 5000 })
      .toEqual(["You chose next.csv."]);
  });

  test("the button whose file the page drops is replaced, unless it has the focus", async () => {
    app.render(createElement(Holder));
    await pick("clients.csv");
    await expect.poll(heldFile).toBe("clients.csv");
    input().blur();
    const before = input();
    nameChosen(undefined);
    await expect.poll(() => before.isConnected).toBe(false);

    await pick("clients.csv");
    await expect.poll(heldFile).toBe("clients.csv");
    const focused = input();
    focused.focus();
    nameChosen(undefined);
    await expect.poll(heldFile).toBeUndefined();
    expect(document.activeElement).toBe(focused);
  });

  test("a file the page has from elsewhere empties the input, and the label names it", async () => {
    app.render(createElement(Holder));
    await pick("clients.csv");
    await expect.poll(label).toBe("Your data file");

    nameChosen("sample.csv");
    await expect.poll(label).toBe("Your data file, chosen: sample.csv");
    expect(heldFile()).toBeUndefined();
  });

  test("a file the page drops leaves the input too, and can be picked again", async () => {
    app.render(createElement(Holder));
    await pick("clients.csv");
    await expect.poll(heldFile).toBe("clients.csv");

    nameChosen(undefined);
    await expect.poll(heldFile).toBeUndefined();
    expect(label()).toBe("Your data file");

    await pick("clients.csv");
    await expect.poll(heldFile).toBe("clients.csv");
    expect(label()).toBe("Your data file");
  });

  test("a file picked under the name the page already has is named by the input alone", async () => {
    app.render(createElement(Holder));
    await expect.poll(input).not.toBeNull();
    nameChosen("clients.csv");
    await expect.poll(label).toBe("Your data file, chosen: clients.csv");

    await pick("clients.csv");
    await expect.poll(label).toBe("Your data file");
    expect(heldFile()).toBe("clients.csv");
  });

  test("a file it turns away leaves the input, and the label names the one the page has", async () => {
    app.render(createElement(Holder));
    await pick("clients.csv");
    await expect.poll(heldFile).toBe("clients.csv");

    await pick("large.csv", "x".repeat(11));
    await expect.poll(label).toBe("Your data file, chosen: clients.csv");
    expect(heldFile()).toBeUndefined();
  });

  test("a chooser opened by the keyboard leaves the page's file named, and the same file is read again", async () => {
    app.render(createElement(Holder));
    await pick("clients.csv");
    await expect.poll(label).toBe("Your data file");
    expect(taken).toEqual(["clients.csv"]);

    input().focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(label).toBe("Your data file, chosen: clients.csv");
    expect(heldFile()).toBeUndefined();

    await pick("clients.csv");
    await expect.poll(() => taken).toEqual(["clients.csv", "clients.csv"]);
    await expect.poll(label).toBe("Your data file");
    expect(heldFile()).toBe("clients.csv");
  });

  test("a chooser opened from the zone and closed again leaves the page's file named", async () => {
    app.render(createElement(Holder));
    await pick("clients.csv");
    await expect.poll(heldFile).toBe("clients.csv");

    const opened = vi
      .spyOn(HTMLInputElement.prototype, "click")
      .mockImplementation(() => undefined);
    try {
      await userEvent.click(page.getByText("Drop your CSV here, or browse"));
      expect(opened).toHaveBeenCalled();
      window.dispatchEvent(new Event("focus"));
      await expect.poll(label).toBe("Your data file, chosen: clients.csv");
    } finally {
      opened.mockRestore();
    }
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

  test("a button at work", async () => {
    app.render(createElement(BusyButton, { busy: true }, "Run exchange"));
    await expect.poll(text).toContain("Run exchange (working)");
  });

  test("a step of the top bar and its number", async () => {
    await page.viewport(1280, 800);
    app.render(
      createElement(TopBar, {
        navLabel: "Exchange setup",
        steps: [
          { label: "Your file", state: "current" },
          { label: "Review & create", state: "pending" },
        ],
      }),
    );
    await expect.poll(text).toContain("1 Your file");
    expect(text()).toContain("2 Review & create");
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

describe("a status region", () => {
  const line = (text: string) => createElement("p", null, text);
  const render = (text: string | undefined) =>
    app.render(
      createElement(
        "main",
        null,
        createElement(
          StatusRegion,
          null,
          text === undefined ? undefined : line(text),
        ),
        createElement("p", null, "What follows"),
      ),
    );
  const region = () => page.getByRole("status");
  const top = (text: string) =>
    page.getByText(text).element().getBoundingClientRect().top;

  test("shows a text it arrives with at once, and takes it in later without moving the page", async () => {
    let endWait: (() => void) | undefined;
    const setTimer = window.setTimeout.bind(window);
    const timers = vi.spyOn(window, "setTimeout").mockImplementation(((
      run: () => void,
      delay?: number,
    ) => {
      if (delay !== ARRIVAL_DELAY_MS) return setTimer(run, delay);
      endWait = run;
      return 0;
    }) as typeof window.setTimeout);
    const status = listenForStatus();
    try {
      render("Applied.");
      await expect.element(page.getByText("Applied.")).toBeVisible();
      await expect.poll(() => endWait).toBeDefined();
      expect(region().element().textContent).toBe("");
      const before = [top("Applied."), top("What follows")];

      endWait?.();
      await expect.poll(status.heard).toEqual(["Applied."]);
      expect(region().element().textContent).toBe("Applied.");
      expect([top("Applied."), top("What follows")]).toEqual(before);
      expect(page.getByText("Applied.").elements()).toHaveLength(1);
    } finally {
      status.stop();
      timers.mockRestore();
    }
  });

  test("on the page before its text, takes the text at once and stays the same region", async () => {
    render(undefined);
    await expect.element(region()).toBeInTheDocument();
    const element = region().element();
    await new Promise((resolve) => setTimeout(resolve, ARRIVAL_DELAY_MS + 50));

    render("Saved.");
    await expect
      .poll(() => element.textContent, { interval: 5 })
      .toBe("Saved.");
    expect(region().element()).toBe(element);
  });
});

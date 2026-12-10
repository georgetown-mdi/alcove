import type { BrowserContext, Page } from "playwright";

// Finds every element a page renders in the `warn` status (docs/STATUS_COLOURS.md)
// while a party walks a flow. The detector is installed before the app's own
// scripts and rescans on every DOM mutation, so a notice that shows and then
// clears is still recorded, against the screen state it showed on.

/** One warning element as the page reported it. */
interface ReportedWarning {
  /** `structural`: the element names the `warn` colour; `computed`: its text
   * is painted the resolved `--app-warn` token by any other route. */
  via: "structural" | "computed";
  kind: string;
  text: string;
  /** The page's level-one heading when the element showed. */
  heading: string;
}

/** A warning element, with the party and the screen state it showed on. */
export interface RecordedWarning extends ReportedWarning {
  party: string;
  state: string;
}

const REPORT_BINDING = "__alcoveWarningReport";
const SCAN_BINDING = "__alcoveWarningScan";

/**
 * Runs in the page. An Alert, Badge or text given `color` or `c` of `warn`,
 * literal, chosen at run time, or passed by a wrapper, renders an inline style
 * naming a `--mantine-color-warn` variable; `savedRowMiss` paints
 * `--app-warn` from a stylesheet. Any other element whose own text is painted
 * the resolved `--app-warn` colour is caught by the computed rule.
 */
function detector({
  reportName,
  scanName,
}: {
  reportName: string;
  scanName: string;
}): void {
  const page = window as unknown as Record<string, unknown>;
  const report = (records: Array<unknown>): void =>
    void (page[reportName] as (records: Array<unknown>) => Promise<void>)(
      records,
    );
  const STRUCTURAL =
    '[style*="--mantine-color-warn"], [class*="_savedRowMiss_"]';
  const showing = new Set<string>();
  const painted = new Set<Element>();
  let warnColour: string | undefined;
  // An init script runs before the document has a body.
  const body = (): HTMLElement | null => document.body;

  const resolveWarnColour = (): string | undefined => {
    const parent = body();
    if (parent === null) return undefined;
    const sample = document.createElement("span");
    sample.style.color = "var(--app-warn)";
    parent.appendChild(sample);
    const colour = getComputedStyle(sample).color;
    sample.remove();
    return colour === "" ? undefined : colour;
  };

  const kindOf = (element: Element): string => {
    const classes =
      typeof element.className === "string" ? element.className : "";
    const named = /mantine-(Alert|Badge|Text)-root/.exec(classes);
    if (named !== null) return named[1];
    if (classes.includes("_savedRowMiss_")) return "savedRowMiss";
    return element.tagName.toLowerCase();
  };

  const textOf = (element: Element): string =>
    (element instanceof HTMLElement ? element.innerText : element.textContent)
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300);

  const visible = (element: Element): boolean =>
    element.isConnected && element.getClientRects().length > 0;

  const outermost = (elements: Array<Element>): Array<Element> =>
    elements.filter(
      (element) =>
        !elements.some((other) => other !== element && other.contains(element)),
    );

  const hasOwnText = (element: Element): boolean =>
    Array.from(element.childNodes).some(
      (node) =>
        node.nodeType === Node.TEXT_NODE &&
        (node.textContent ?? "").trim() !== "",
    );

  const collectPainted = (root: Element): void => {
    warnColour ??= resolveWarnColour();
    if (warnColour === undefined) return;
    for (const element of [root, ...Array.from(root.querySelectorAll("*"))])
      if (hasOwnText(element) && getComputedStyle(element).color === warnColour)
        painted.add(element);
  };

  const scan = (): void => {
    const structural = outermost(
      Array.from(document.querySelectorAll(STRUCTURAL)).filter(visible),
    );
    const computed = Array.from(painted).filter((element) => {
      if (!element.isConnected) {
        painted.delete(element);
        return false;
      }
      return (
        visible(element) &&
        getComputedStyle(element).color === warnColour &&
        !structural.some((outer) => outer.contains(element))
      );
    });
    const headingElement = document.querySelector("h1");
    const heading = headingElement === null ? "" : textOf(headingElement);
    const found = new Map<string, unknown>();
    for (const [via, elements] of [
      ["structural", structural],
      ["computed", outermost(computed)],
    ] as const)
      for (const element of elements) {
        const kind = kindOf(element);
        const text = textOf(element);
        found.set(`${via}|${kind}|${text}`, { via, kind, text, heading });
      }
    const shown = Array.from(found)
      .filter(([key]) => !showing.has(key))
      .map(([, value]) => value);
    showing.clear();
    for (const key of found.keys()) showing.add(key);
    if (shown.length > 0) report(shown);
  };

  page[scanName] = (): void => {
    const parent = body();
    if (parent !== null) collectPainted(parent);
    scan();
  };

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      const target =
        mutation.target.nodeType === Node.ELEMENT_NODE
          ? (mutation.target as Element)
          : mutation.target.parentElement;
      if (mutation.type === "childList")
        for (const node of Array.from(mutation.addedNodes)) {
          if (node.nodeType === Node.ELEMENT_NODE)
            collectPainted(node as Element);
          else if (node.parentElement !== null)
            collectPainted(node.parentElement);
        }
      else if (target !== null) collectPainted(target);
    }
    scan();
  });
  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["style", "class", "hidden", "data-mantine-color-scheme"],
  });
}

/**
 * Records the warning elements the pages it watches render, each against the
 * screen state the driver last named with {@link WarningRecorder.at}.
 */
export class WarningRecorder {
  readonly warnings: Array<RecordedWarning> = [];
  private readonly states = new Map<string, string>();

  /** Open a page in `context` for `party`, the detector installed in it. */
  async watch(context: BrowserContext, party: string): Promise<Page> {
    const page = await context.newPage();
    this.states.set(party, "page opened");
    await page.exposeFunction(
      REPORT_BINDING,
      (records: Array<ReportedWarning>) => {
        const state = this.states.get(party) ?? "";
        for (const record of records)
          this.warnings.push({ ...record, party, state });
      },
    );
    await page.addInitScript(detector, {
      reportName: REPORT_BINDING,
      scanName: SCAN_BINDING,
    });
    return page;
  }

  /** Scan `page` once more for what the current state left showing, then name
   * the state `party` enters. */
  async at(party: string, page: Page, state: string): Promise<void> {
    await page.evaluate(
      (name) =>
        (window as unknown as Record<string, (() => void) | undefined>)[
          name
        ]?.(),
      SCAN_BINDING,
    );
    this.states.set(party, state);
  }

  /** Whether the detector is live in `page`: an element given the warn colour
   * there is reported. The element and its record are removed again, so a
   * flow's record lists only what the app rendered. */
  async detectorReports(party: string, page: Page): Promise<boolean> {
    const marker = `detector check ${party}`;
    await page.evaluate((text) => {
      const element = document.createElement("span");
      element.textContent = text;
      element.style.color = "var(--mantine-color-warn-text)";
      element.dataset.detectorCheck = "";
      document.body.append(element);
    }, marker);
    let reported: Array<RecordedWarning> = [];
    for (let attempt = 0; attempt < 20 && reported.length === 0; attempt += 1) {
      await this.at(party, page, this.states.get(party) ?? "");
      reported = this.warnings.filter((warning) => warning.text === marker);
      if (reported.length === 0) await page.waitForTimeout(100);
    }
    await page.evaluate(() =>
      document.querySelector("[data-detector-check]")?.remove(),
    );
    for (const record of reported)
      this.warnings.splice(this.warnings.indexOf(record), 1);
    return reported.length > 0;
  }

  /** Every warning `party` was shown, one line each, naming the screen state
   * and the element's text. */
  shownTo(party: string): Array<string> {
    return this.warnings
      .filter((warning) => warning.party === party)
      .map(
        (warning) =>
          `${warning.state} (heading "${warning.heading}"): ${warning.kind} "${warning.text}"`,
      );
  }
}

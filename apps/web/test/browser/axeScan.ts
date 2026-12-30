import axe from "axe-core";
import { expect } from "vitest";

import { userEvent } from "vitest/browser";

import { finishTransitions } from "./contrastSweep";

/**
 * axe-core's WCAG 2.1 Level A and AA rules over a rendered surface, run in the
 * real browser beside the in-house rule scan (accessibilityRules.ts). A clean
 * run is evidence for the criteria docs/ACCESSIBILITY.md maps to it, not a
 * conformance claim: axe decides only what a DOM walk can, and reports the rest
 * as incomplete, which this helper does not fail on.
 *
 * The scan's context is the mounted container, not the document: the test
 * runner owns the document, so the document-level rules (html-has-lang,
 * document-title) have no element to judge here, and the shipped documents'
 * language and titles are checked from source instead.
 */

/** The axe tags of the WCAG 2.0 and 2.1 Level A and AA success criteria. */
export const WCAG_21_AA_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

/** One axe rule a scanned surface breaks, with the elements that break it. */
export interface AxeViolation {
  rule: string;
  targets: Array<string>;
}

/** Runs the WCAG 2.1 A and AA rules over `root` and returns every violation. */
export async function axeViolations(
  root: Element,
): Promise<Array<AxeViolation>> {
  const results = await axe.run(root, {
    runOnly: { type: "tag", values: WCAG_21_AA_TAGS },
    rules: { "label-content-name-mismatch": { enabled: true } },
    resultTypes: ["violations"],
  });
  return results.violations.map((violation) => ({
    rule: violation.id,
    targets: violation.nodes.map((node) => node.target.join(" ")),
  }));
}

let parks = 0;

/**
 * Parks the pointer on an element outside `root`, waits until nothing under
 * `root` is hovered or pressed, then finishes every CSS transition on the page,
 * those above `root` included since they change what it paints. The test page
 * keeps the pointer wherever an earlier test left it, so a control rendered
 * beneath it would otherwise be read in its hover colours. Returns the park's
 * removal.
 */
export async function settlePage(root: Element): Promise<() => void> {
  const park = document.createElement("div");
  park.setAttribute("aria-hidden", "true");
  // Without a name of its own the driver finds the element by its position
  // among the page's divs, which can resolve to another one.
  parks += 1;
  park.dataset.testid = `pointer-park-${parks}`;
  Object.assign(park.style, {
    position: "fixed",
    top: "0",
    left: "0",
    width: "1px",
    height: "1px",
    zIndex: "2147483647",
  });
  document.body.appendChild(park);
  try {
    await userEvent.hover(park);
    await expect.poll(() => root.querySelector(":hover, :active")).toBeNull();
    finishTransitions(document.documentElement);
  } catch (error) {
    park.remove();
    throw error;
  }
  return () => park.remove();
}

/** Fails the test with every WCAG 2.1 A or AA violation axe finds under `root`
 * once the page is settled ({@link settlePage}). */
export async function expectNoAxeViolations(root: Element): Promise<void> {
  const releasePointer = await settlePage(root);
  try {
    expect(await axeViolations(root)).toEqual([]);
  } finally {
    releasePointer();
  }
}

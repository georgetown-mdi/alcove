import { expect } from "vitest";

import { expectNoAxeViolations, settlePage } from "./axeScan";
import {
  finishTransitions,
  pageCanvas,
  relativeLuminance,
  sweepContrast,
  sweepControlBoundaries,
} from "./contrastSweep";
import { expectLayoutHolds } from "./reflowChecks";
import { expectNoAccessibilityViolations } from "./accessibilityRules";

/**
 * Every check a keyboard-only journey runs on a page state it reaches: the
 * rule scan, axe, the control boundary sweep, and the layout checks under the
 * WCAG text spacing and at 320 CSS pixels. The route-state suites run the
 * same checks on each route's landing state; this reaches the states only a
 * run or a loaded file shows. Text contrast and the control boundaries are
 * measured in both color schemes.
 *
 * The checks read a settled page (see {@link settlePage}).
 */
export async function expectStepAccessible(root: HTMLElement): Promise<void> {
  const releasePointer = await settlePage(root);
  try {
    expectNoAccessibilityViolations(root, { page: true });
    await expectNoAxeViolations(root);
    expectBoundariesHold(root);
    expectOtherSchemeContrast(root);
    await expectLayoutHolds(root);
  } finally {
    releasePointer();
  }
}

function expectBoundariesHold(root: Element): void {
  expect(sweepControlBoundaries(root)).toEqual({
    failures: [],
    unresolved: [],
  });
}

const SCHEME_ATTRIBUTE = "data-mantine-color-scheme";

/** Measures text contrast and the control boundaries again with the page in
 * the color scheme it was not rendered in, then puts its scheme back. Only the
 * stylesheet's colors follow the switch: a color a component picked in script
 * stays as rendered. */
function expectOtherSchemeContrast(root: HTMLElement): void {
  const html = document.documentElement;
  const rendered = html.getAttribute(SCHEME_ATTRIBUTE);
  const other = rendered === "dark" ? "light" : "dark";
  html.setAttribute(SCHEME_ATTRIBUTE, other);
  try {
    expect(canvasScheme(), `page background in the ${other} scheme`).toBe(
      other,
    );
    const { failures, unresolved, boundaries } = sweepContrast(root);
    expect(failures, `text contrast in the ${other} scheme`).toEqual([]);
    expect(unresolved, `backgrounds in the ${other} scheme`).toEqual([]);
    expect(boundaries, `control boundaries in the ${other} scheme`).toEqual([]);
  } finally {
    if (rendered === null) html.removeAttribute(SCHEME_ATTRIBUTE);
    else html.setAttribute(SCHEME_ATTRIBUTE, rendered);
    finishTransitions(html);
  }
}

/** The scheme the page's computed background is in, so a reading whose colors
 * did not change fails. */
function canvasScheme(): "light" | "dark" | "unpainted" {
  const canvas = pageCanvas();
  if (canvas === undefined) return "unpainted";
  return relativeLuminance(canvas) < 0.5 ? "dark" : "light";
}

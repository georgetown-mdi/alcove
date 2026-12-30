import { expect } from "vitest";
import { page } from "vitest/browser";

import type { Locator } from "vitest/browser";

/** The box saying why the run failed, which takes the focus. */
export function failureBox(): Locator {
  return page.getByTestId("run-failure");
}

/** {@link failureBox} and the offers below it, which stand outside the box so
 * that they are not read as part of its description. */
function failureElement(): HTMLElement {
  return failureBox().element().parentElement!;
}

/** {@link failureElement} as a locator, once a failure is on screen. */
export async function failureArea(): Promise<Locator> {
  await expect.element(failureBox()).toBeInTheDocument();
  return page.elementLocator(failureElement());
}

/** Waits for `step`, the answer to a press that took its own button away, to
 * hold the focus that button had. */
export async function expectAnswerFocused(step: string): Promise<void> {
  await expect.poll(() => document.activeElement?.textContent).toBe(step);
}

/** The buttons and links a failure on screen offers, in page order. */
export function failureControls(): Array<HTMLElement> {
  return [...failureElement().querySelectorAll<HTMLElement>("button, a")];
}

export function failureControlNames(): Array<string> {
  return failureControls().map((control) => control.textContent.trim());
}

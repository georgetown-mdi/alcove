import { expect } from "vitest";
import { page } from "vitest/browser";

import type { Locator } from "vitest/browser";

/** The run's failure alert and the offers below it, which stand outside the
 * alert so that a change among them does not speak it again. */
function failureElement(): HTMLElement {
  return page.getByRole("alert").first().element().parentElement!;
}

/** {@link failureElement} as a locator, once a failure is on screen. */
export async function failureArea(): Promise<Locator> {
  await expect.element(page.getByRole("alert").first()).toBeInTheDocument();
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

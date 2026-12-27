import { flushSync } from "react-dom";

import type { Locator } from "vitest/browser";

/**
 * Run the click handler `button` was rendered with, whether or not it is
 * disabled: what a click would do had it reached the handler between the change
 * that holds the button and the render that disables it. What the handler
 * changed is on the page when this returns.
 */
export function runClickHandler(button: Locator): void {
  const element = button.element();
  const props = Object.entries(element).find(([key]) =>
    key.startsWith("__reactProps$"),
  )?.[1] as { onClick?: (event: unknown) => void } | undefined;
  const onClick = props?.onClick;
  if (onClick === undefined)
    throw new Error("the button was rendered with no click handler");
  flushSync(() => onClick({}));
}

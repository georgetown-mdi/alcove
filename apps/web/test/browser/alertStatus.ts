/**
 * The status an Alert renders with, read from the element `inside` it: the
 * status name in the tint Mantine sets on the Alert's root
 * (`--alert-bg: var(--mantine-color-<status>-light)`). Undefined where
 * `inside` is in no Alert, or its Alert sets no tint.
 */
export function alertStatus(inside: Element): string | undefined {
  const root = inside.closest(".mantine-Alert-root");
  if (!(root instanceof HTMLElement)) return undefined;
  const tint = root.style.getPropertyValue("--alert-bg");
  return /--mantine-color-([a-z]+)-light\b/.exec(tint)?.[1];
}

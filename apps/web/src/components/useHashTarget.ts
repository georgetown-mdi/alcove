import { useEffect, useRef } from "react";

/**
 * A ref for the element with id `id`, scrolled into view and focused on mount
 * when the URL fragment names it, so keyboard and screen-reader users land on
 * it too. An element that is not a control needs `tabIndex={-1}` to take
 * focus. A section that renders after an async load is not in the page when
 * the browser or the router acts on the fragment, so the section scrolls
 * itself. `block` is where in the window it lands: at the top, or in the
 * middle, for a field whose label is above it.
 */
export function useHashTarget<T extends HTMLElement>(
  id: string,
  block: "start" | "center" = "start",
) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (window.location.hash !== `#${id}`) return;
    ref.current?.scrollIntoView({ block });
    ref.current?.focus({ preventScroll: true });
  }, [id, block]);
  return ref;
}

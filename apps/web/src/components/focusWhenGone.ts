/** The page's headings before `node`, nearest first, then its first heading. */
function headingsAbove(node: HTMLElement): Array<HTMLElement> {
  const main = document.querySelector("main");
  if (main === null) return [];
  const headings = [
    ...main.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"),
  ];
  return main.contains(node)
    ? headings
        .filter(
          (heading) =>
            heading.compareDocumentPosition(node) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        )
        .reverse()
    : headings.slice(0, 1);
}

/**
 * Whether the focus is still on `pressed`, or on nothing. A move made when a
 * press is answered goes ahead only then: a person who has moved on to another
 * control keeps their place.
 */
export function focusNotMovedFrom(pressed: Element | null): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || active === pressed;
}

/**
 * Focus the heading `node` stood under, once the commit that is removing it
 * is done and where that left the focus on nothing. Call it while `node` is
 * still in the page.
 */
export function focusHeadingAbove(node: HTMLElement): void {
  const headings = headingsAbove(node);
  queueMicrotask(() => {
    if (document.activeElement !== document.body) return;
    const heading =
      headings.find((candidate) => candidate.isConnected) ??
      document.querySelector<HTMLElement>("main h1");
    if (heading === null) return;
    if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
    heading.focus();
  });
}

/**
 * A ref for a button its own action takes off the page: where it leaves while
 * it has the focus, the heading it stood under takes the focus.
 */
export function focusHeadingWhenGone(
  node: HTMLElement | null,
): (() => void) | undefined {
  if (node === null) return undefined;
  return () => {
    // A closing dialog gives the focus back itself.
    if (
      document.activeElement === node &&
      node.closest("[role=dialog]") === null
    )
      focusHeadingAbove(node);
  };
}

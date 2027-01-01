import { questionOverPagesHasFocus } from "./questionOverPages";

import type { AnyRouter } from "@tanstack/react-router";

/**
 * Moves the focus to a page's heading when the page is opened inside the app,
 * by a link, Back or Forward, so that a screen reader starts reading there. A
 * page that has put the focus somewhere itself keeps it, and the first page of
 * a visit and a move within one page are left alone, as is a question a run asks
 * over the pages. A page whose heading is not drawn yet gets the focus once it
 * is.
 */
export function focusHeadingOnNavigation(router: AnyRouter): void {
  let leaving: Element | null = null;
  let awaitingHeading: MutationObserver | undefined;

  const focusHeading = (): boolean => {
    if (questionOverPagesHasFocus()) return true;
    const focused = document.activeElement;
    // The control that was pressed can outlive the page it opened.
    if (focused !== document.body && focused !== leaving) return true;
    const heading = document.querySelector<HTMLElement>("main h1");
    if (heading === null) return false;
    if (!heading.hasAttribute("tabindex")) heading.tabIndex = -1;
    // The router puts the scroll position back.
    heading.focus({ preventScroll: true });
    return true;
  };

  router.subscribe("onBeforeNavigate", () => {
    leaving = document.activeElement;
    awaitingHeading?.disconnect();
  });
  router.subscribe("onRendered", ({ fromLocation, pathChanged }) => {
    if (fromLocation === undefined || !pathChanged || focusHeading()) return;
    awaitingHeading = new MutationObserver(() => {
      if (focusHeading()) awaitingHeading?.disconnect();
    });
    awaitingHeading.observe(document.body, { childList: true, subtree: true });
  });
}

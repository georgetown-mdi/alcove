import { createElement } from "react";

import { ShownFailures } from "@recurring/SettingsSection";

import { disclosureToggle, openDisclosure } from "./collapsePanels";

import type { ReactElement } from "react";

// The sections of a saved exchange's page that are closed on arrival.

/** Opens those titled `titles`, leaving one an alert has opened as it is. */
export async function openSections(
  ...titles: ReadonlyArray<string>
): Promise<void> {
  for (const title of titles) {
    const name = new RegExp(`^${title}`);
    const toggle = await disclosureToggle(name).findElement();
    if (toggle.getAttribute("aria-expanded") !== "true")
      await openDisclosure(name);
  }
}

/** `section`, whose title is `title`, open as it is mounted: a failure shown on
 * the page names it. */
export function inOpenSection(
  title: string,
  section: ReactElement,
): ReactElement {
  return createElement(ShownFailures.Provider, { value: [title] }, section);
}

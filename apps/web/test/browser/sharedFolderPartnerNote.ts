import { expect } from "vitest";

import { page } from "vitest/browser";

const GUIDES = [
  ["Start the console", "https://alcoveproject.org/console-start"],
  ["Accept in the console", "https://alcoveproject.org/console-accept"],
  ["Install Alcove", "https://alcoveproject.org/cli-install"],
  ["Accept an invitation", "https://alcoveproject.org/cli-accept"],
] as const;

/** Assert the screen says where a shared-folder partner accepts, and links the
 * guides to send them. */
export async function expectSharedFolderPartnerNote(): Promise<void> {
  await expect
    .element(
      page.getByText(
        "Your partner accepts in the console or on the command line, not in the web app.",
        { exact: false },
      ),
    )
    .toBeVisible();
  for (const [name, href] of GUIDES)
    await expect
      .element(page.getByRole("link", { name }))
      .toHaveAttribute("href", href);
}

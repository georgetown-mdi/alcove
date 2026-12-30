import { expect } from "vitest";

import { page, userEvent } from "vitest/browser";

/** Choose **Private key file** on the page's one set of SFTP sign-in fields and
 * open `text`, with its passphrase where one is given. */
export async function signInWithKeyFile(
  text: string,
  passphrase?: string,
): Promise<void> {
  await page.getByRole("radio", { name: "Private key file" }).click();
  const fileInput = document.querySelector(
    'input[type="file"][aria-label="Choose private key file"]',
  );
  await userEvent.upload(
    page.elementLocator(fileInput as HTMLElement),
    new File([text], "id_example"),
  );
  if (passphrase !== undefined) {
    await userEvent.fill(
      page.getByLabelText("Passphrase", { exact: true }),
      passphrase,
    );
    await page.getByRole("button", { name: "Open key file" }).click();
  }
  await expect
    .element(page.getByText("id_example is open."), { timeout: 30_000 })
    .toBeInTheDocument();
}

import { describe, expect, test, vi } from "vitest";

import { isValidElement } from "react";

import { ConsoleVerifyScreen } from "@console/ConsoleVerifyScreen";
import { VerifyPage } from "@exchange/VerifyPage";
import { VerifyReceiptScreen } from "@exchange/VerifyReceiptScreen";

// The console verifies through its server's `alcove verify-receipt` child, so
// its /verify page is the working-folder picker, never the in-tab verifier;
// the public web app keeps the in-tab verifier.
const clientConfig = vi.hoisted(() => ({ consoleBuild: false }));
vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../../utils/clientConfigMock")).clientConfigMock(
    importOriginal,
    { isConsoleBuild: () => clientConfig.consoleBuild },
  ),
);

function renderedScreen(): unknown {
  const element = VerifyPage();
  if (!isValidElement(element)) throw new Error("the page rendered nothing");
  return element.type;
}

describe("the /verify page by build profile", () => {
  test("is the console's CLI-backed page on a console build", () => {
    clientConfig.consoleBuild = true;
    expect(renderedScreen()).toBe(ConsoleVerifyScreen);
  });

  test("is the in-tab verifier on the public web app", () => {
    clientConfig.consoleBuild = false;
    expect(renderedScreen()).toBe(VerifyReceiptScreen);
  });
});

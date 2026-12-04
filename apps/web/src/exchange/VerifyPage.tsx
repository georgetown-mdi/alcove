import { ConsoleVerifyScreen } from "@console/ConsoleVerifyScreen";
import { isConsoleBuild } from "@utils/clientConfig";

import { VerifyReceiptScreen } from "./VerifyReceiptScreen";

/** The `/verify` page: the console verifies through its server's
 * `alcove verify-receipt`, and the public web app verifies in the tab. */
export function VerifyPage() {
  return isConsoleBuild() ? <ConsoleVerifyScreen /> : <VerifyReceiptScreen />;
}

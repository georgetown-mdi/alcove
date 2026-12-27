import { createFileRoute } from "@tanstack/react-router";

import { ConsoleVerifyScreen } from "@console/ConsoleVerifyScreen";
import { VerifyReceiptScreen } from "@exchange/VerifyReceiptScreen";
import { seo } from "@utils/seo";

/** The verify route: the console verifies through its server's `alcove record
 * verify`, and the web app verifies in the tab. The choice is made as on the
 * create route (routes/exchange.tsx). */
function Verify() {
  return import.meta.env.VITE_DEPLOYMENT_PROFILE === "console" ? (
    <ConsoleVerifyScreen />
  ) : (
    <VerifyReceiptScreen />
  );
}

export const Route = createFileRoute("/verify")({
  component: Verify,
  head: () => ({
    meta: seo({
      title: "Verify an exchange record - Alcove",
      description:
        "Check an exchange record you kept against the exchange it describes.",
    }),
  }),
});

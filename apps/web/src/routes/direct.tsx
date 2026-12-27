import { createFileRoute } from "@tanstack/react-router";

import { DirectExchangeScreen } from "@console/DirectExchangeScreen";
import { WebDirectExchangeScreen } from "@exchange/WebDirectExchangeScreen";
import { seo } from "@utils/seo";

/** The quick exchange route: the console runs one, and the web app says where to.
 * The choice is made as on the create route (routes/exchange.tsx). */
function Direct() {
  return import.meta.env.VITE_DEPLOYMENT_PROFILE === "console" ? (
    <DirectExchangeScreen />
  ) : (
    <WebDirectExchangeScreen />
  );
}

export const Route = createFileRoute("/direct")({
  component: Direct,
  head: () => ({
    meta: seo({
      title: "Quick exchange - Alcove",
      description:
        "Run an exchange you have already arranged, against a server you and your partner agreed on.",
    }),
  }),
});

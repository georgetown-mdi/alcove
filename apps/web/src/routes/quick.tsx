import { createFileRoute } from "@tanstack/react-router";

import { ConsoleLobby } from "@console/ConsoleLobby";
import { WebLobby } from "@exchange/WebLobby";
import { seo } from "@utils/seo";

/** The start page at its own address: the console's or the web app's, chosen as
 * the create route chooses (routes/exchange.tsx). */
function Quick() {
  return import.meta.env.VITE_DEPLOYMENT_PROFILE === "console" ? (
    <ConsoleLobby />
  ) : (
    <WebLobby />
  );
}

export const Route = createFileRoute("/quick")({
  component: Quick,
  head: () => ({
    meta: seo({
      title: "Alcove - encrypted matching and sharing",
      description:
        "Find records you have in common while keeping PII private, then exchange data about those records.",
    }),
  }),
});

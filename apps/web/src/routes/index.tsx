import { createFileRoute } from "@tanstack/react-router";

import { ConsoleLobby } from "@console/ConsoleLobby";
import { RecoveredExchangePanel } from "@console/RecoveredExchangePanel";
import { SavedExchangesHome } from "@recurring/SavedExchanges";
import { seo } from "@utils/seo";

/** The home route. A hosted build renders the managed-exchange home, which
 * shows the recurring list once the store holds one. A console build has no
 * managed store: it renders the strand-recovery panel above the plain lobby, so
 * a returning operator can pick up an exchange still running from an earlier
 * visit (the panel renders nothing when there is none). The choice is made as on
 * the create route (routes/exchange.tsx). */
function IndexHome() {
  return import.meta.env.VITE_DEPLOYMENT_PROFILE === "console" ? (
    <>
      <RecoveredExchangePanel />
      <ConsoleLobby />
    </>
  ) : (
    <SavedExchangesHome />
  );
}

export const Route = createFileRoute("/")({
  component: IndexHome,
  head: () => ({
    meta: seo({
      title: "Alcove - encrypted matching and sharing",
      description:
        "Find records you have in common while keeping PII private, then exchange data about those records.",
    }),
  }),
});

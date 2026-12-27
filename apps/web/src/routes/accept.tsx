import { createFileRoute } from "@tanstack/react-router";

import { ConsoleAcceptorScreen } from "@console/ConsoleAcceptorScreen";
import { WebAcceptorScreen } from "@exchange/WebAcceptorScreen";
import { seo } from "@utils/seo";

/** The accept route: the console's screen on a console build, the web app's on
 * a hosted one. It reads the variable `isConsoleBuild` is made from, which the
 * build replaces with its value, so the bundler can leave the other's screen
 * out. */
function Accept() {
  return import.meta.env.VITE_DEPLOYMENT_PROFILE === "console" ? (
    <ConsoleAcceptorScreen />
  ) : (
    <WebAcceptorScreen />
  );
}

export const Route = createFileRoute("/accept")({
  // The inviter's deep link points here (ACCEPT_ROUTE_PATH in psi/invitation.ts).
  component: Accept,
  head: () => ({
    meta: seo({
      title: "Accept an invitation - Alcove",
      description:
        "Review the terms your partner proposed, then run the exchange.",
    }),
  }),
});

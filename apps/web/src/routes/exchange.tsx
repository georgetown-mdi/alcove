import { createFileRoute } from "@tanstack/react-router";

import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";
import { WebInviterScreen } from "@exchange/WebInviterScreen";
import { seo } from "@utils/seo";

/** The create route: the console's screen on a console build, the web app's on
 * a hosted one. It reads the variable `isConsoleBuild` is made from, which the
 * build replaces with its value, so the bundler can leave the other's screen
 * out. */
function Create() {
  return import.meta.env.VITE_DEPLOYMENT_PROFILE === "console" ? (
    <ConsoleInviterScreen />
  ) : (
    <WebInviterScreen />
  );
}

export const Route = createFileRoute("/exchange")({
  component: Create,
  head: () => ({
    meta: seo({
      title: "Create an exchange - Alcove",
      description: "Run a private record linkage with your partner.",
    }),
  }),
});

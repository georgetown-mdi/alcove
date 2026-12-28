import { createRouter } from "@tanstack/react-router";

import { focusClickedButtons } from "@utils/focusClickedButton";
import { focusHeadingOnNavigation } from "@utils/focusHeadingOnNavigation";

import { routeTree } from "./routeTree.gen";

export function getRouter() {
  const router = createRouter({
    routeTree,
    scrollRestoration: true,
  });
  focusHeadingOnNavigation(router);
  if (typeof window !== "undefined") focusClickedButtons();

  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}

import { createRouter } from "@tanstack/react-router";

import { focusHeadingOnNavigation } from "@utils/focusHeadingOnNavigation";

import { routeTree } from "./routeTree.gen";

export function getRouter() {
  const router = createRouter({
    routeTree,
    scrollRestoration: true,
  });
  focusHeadingOnNavigation(router);

  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}

import path from "node:path";

import { createServer } from "vite";

import type * as RouteTableModule from "./routeTable.ts";
import type * as StartModule from "./start.ts";

/**
 * The console for development (`npm run dev:console -w apps/console`): the same
 * server `main.ts` starts, with the client served by Vite in middleware mode
 * on the same origin in place of the built bundle, and the server's own
 * modules loaded through the same Vite server so their `@jobs/` imports resolve
 * as they do in the build. The client's source and its Vite config are the web
 * app's. Run under Node directly: this file imports nothing Node cannot load by
 * itself.
 */

const pageRoot = path.resolve(import.meta.dirname, "../../../web");

const vite = await createServer({
  root: pageRoot,
  configFile: path.join(pageRoot, "vite.console.config.ts"),
  resolve: { tsconfigPaths: true },
  appType: "spa",
  server: { middlewareMode: true, ws: false },
});

const { jobRoutes } = (await vite.ssrLoadModule(
  path.join(import.meta.dirname, "routeTable.ts"),
)) as typeof RouteTableModule;
const { exitOnBootFailure, startConsoleServer } = (await vite.ssrLoadModule(
  path.join(import.meta.dirname, "start.ts"),
)) as typeof StartModule;

const { hooks } = await startConsoleServer({
  routes: jobRoutes,
  clientMiddleware: vite.middlewares,
}).catch(exitOnBootFailure);
hooks.hook("close", () => vite.close());

import path from "node:path";

import { exitOnBootFailure } from "./start";
import { jobRoutes } from "./routeTable";
import { startConsole } from "./nativeStart";

/** The console server's process entry point, run as the bundle `npm run
 * build:console-server` writes beside the client `npm run build:console`
 * writes. */
await startConsole({
  routes: jobRoutes,
  staticRoot: path.resolve(import.meta.dirname, "../console"),
}).catch(exitOnBootFailure);

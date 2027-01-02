import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { webRoot } from "./prodServer";

/** Writes the hosted site to `directory` as an incident deploys it: with
 * `emergency`, the emergency worker in place of the normal one, and with
 * `returned`, the normal one again under file names of its own. It runs the
 * build command with that build's config here, in a process of its own since
 * Vite builds React for development under the test runner's `NODE_ENV`. */
export async function buildIncidentSite(
  site: "emergency" | "returned",
  directory: string,
): Promise<void> {
  await promisify(execFile)(
    "npx",
    [
      "vite",
      "build",
      "--config",
      `test/integration/${site}Build.config.ts`,
      "--outDir",
      directory,
    ],
    {
      cwd: webRoot,
      env: {
        ...process.env,
        NODE_ENV: "production",
        VITE_DEPLOYMENT_PROFILE: "hosted",
        VITE_SIGNALING_SERVER_URL: "ws://127.0.0.1/api/",
      },
    },
  );
}

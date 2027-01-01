import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { webRoot } from "./prodServer";

/** Writes the hosted site as an incident deploys it, the emergency worker in
 * place of the normal one, to `directory`. It runs the build command with
 * `emergencyBuild.config.ts`, in a process of its own since Vite builds React
 * for development under the test runner's `NODE_ENV`. */
export async function buildEmergencySite(directory: string): Promise<void> {
  await promisify(execFile)(
    "npx",
    [
      "vite",
      "build",
      "--config",
      "test/integration/emergencyBuild.config.ts",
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

import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import { JobManager } from "@jobs/jobManager";
import { otherSettings } from "@jobs/otherSettings";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as ConfigSettingsRoute } from "../../../src/server/routes/config/settings";
import { STUB_CLI_PATH } from "../../utils/jobFixtures";

const { scratchDir, cleanup } = trackScratchDirs();

function forgetManager(): void {
  const held = globalThis as { jobManagerInstance?: JobManager };
  held.jobManagerInstance?.shutdown();
  held.jobManagerInstance = undefined;
}

afterEach(() => {
  vi.unstubAllEnvs();
  forgetManager();
  cleanup();
});

async function listSettings(): Promise<Response> {
  const handlers = ConfigSettingsRoute.handlers as Record<
    string,
    (ctx: { request: Request; params: Record<string, string> }) => unknown
  >;
  return (await handlers.GET({
    request: new Request("http://localhost/api/jobs/config/settings", {
      headers: { host: "localhost" },
    }),
    params: {},
  })) as Response;
}

describe("GET /api/jobs/config/settings", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await listSettings()).status).toBe(404);
  });

  test("lists the settings no card edits, and nothing the file holds", async () => {
    const dataRoot = scratchDir("config-settings-data");
    vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
    vi.stubEnv("JOB_DATA_ROOT", dataRoot);
    (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
      new JobManager({ dataRoot, binaryPath: STUB_CLI_PATH, childEnv: {} });
    fs.writeFileSync(
      path.join(dataRoot, "alcove.yaml"),
      "connection:\n  server:\n    key: a-secret-in-the-file\n",
    );
    const response = await listSettings();
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ settings: otherSettings() });
    expect(text).not.toContain("a-secret-in-the-file");
  });
});

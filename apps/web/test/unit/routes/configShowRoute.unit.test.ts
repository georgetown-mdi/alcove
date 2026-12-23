import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import { CONFIG_SHOW_OUTPUT_VERSION } from "@alcove/cli-contract";

import { JobManager } from "@jobs/jobManager";
import { configShowArgv } from "@jobs/configShowChild";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { route as ConfigShowRoute } from "../../../server/console/routes/config/show";

import type { ConfigShowOutput } from "@alcove/cli-contract";

// The working folder's configuration as `alcove config show --json` lists it:
// the route runs the command in the working folder and passes its line
// through, and answers absent without running it where the folder holds no
// alcove.yaml.

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

/** A stand-in for the CLI: records its argv and working directory, then
 * writes STUB_STDOUT and STUB_STDERR and exits STUB_EXIT_CODE. */
const STUB_SOURCE = `
const fs = require("node:fs");
fs.writeFileSync(
  process.env.STUB_RECORD_FILE,
  JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }),
);
if (process.env.STUB_STDOUT) process.stdout.write(process.env.STUB_STDOUT);
if (process.env.STUB_STDERR) process.stderr.write(process.env.STUB_STDERR);
process.exitCode = Number(process.env.STUB_EXIT_CODE ?? "0");
`;

function forgetManager(): void {
  (
    globalThis as { jobManagerInstance?: { shutdown: () => void } }
  ).jobManagerInstance?.shutdown();
  (globalThis as { jobManagerInstance?: unknown }).jobManagerInstance =
    undefined;
}

afterEach(() => {
  vi.unstubAllEnvs();
  forgetManager();
  removeScratchDirs();
});

const OUTPUT: ConfigShowOutput = {
  version: CONFIG_SHOW_OUTPUT_VERSION,
  settings: [
    { key: "connection.channel", source: "file", value: "sftp" },
    { key: "connection.server.host", source: "file", value: "kept.example" },
    { key: "connection.server.password", source: "file", secret: "present" },
    { key: "signing.mode", source: "default", value: "none" },
  ],
};

/** Enable the job API, its manager running a stub CLI. */
function enable(stub: {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
}): { dataRoot: string; recordFile: string } {
  const dataRoot = scratchDir("config-show-data");
  const stubDir = scratchDir("config-show-stub");
  const binaryPath = path.join(stubDir, "stub.cjs");
  fs.writeFileSync(binaryPath, STUB_SOURCE);
  const recordFile = path.join(stubDir, "record.json");
  vi.stubEnv("VITE_DEPLOYMENT_PROFILE", "console");
  vi.stubEnv("JOB_DATA_ROOT", dataRoot);
  (globalThis as { jobManagerInstance?: JobManager }).jobManagerInstance =
    new JobManager({
      dataRoot,
      binaryPath,
      childEnv: {
        STUB_RECORD_FILE: recordFile,
        STUB_STDOUT: stub.stdout ?? "",
        STUB_STDERR: stub.stderr ?? "",
        STUB_EXIT_CODE: String(stub.exitCode ?? 0),
      },
    });
  return { dataRoot, recordFile };
}

async function show(): Promise<Response> {
  const handlers = ConfigShowRoute.handlers as Record<
    string,
    (ctx: { request: Request; params: Record<string, string> }) => unknown
  >;
  return (await handlers.GET({
    request: new Request("http://localhost/api/jobs/config/show", {
      headers: { host: "localhost" },
    }),
    params: {},
  })) as Response;
}

function keepConfiguration(dataRoot: string): void {
  fs.writeFileSync(path.join(dataRoot, "alcove.yaml"), "connection: {}\n");
}

describe("the alcove config show argv", () => {
  test("names the configuration as one token and asks for the JSON line", () => {
    expect(
      configShowArgv({
        binaryPath: "/app/cli.js",
        configPath: "/data/alcove.yaml",
      }),
    ).toEqual([
      "/app/cli.js",
      "config",
      "show",
      "--config-file=/data/alcove.yaml",
      "--json",
    ]);
  });
});

describe("GET /api/jobs/config/show", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await show()).status).toBe(404);
  });

  test("answers present: false and runs nothing where the folder holds no alcove.yaml", async () => {
    const { recordFile } = enable({ stdout: JSON.stringify(OUTPUT) });
    const response = await show();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ present: false });
    expect(fs.existsSync(recordFile)).toBe(false);
  });

  test("runs alcove config show in the working folder and passes its line through", async () => {
    const { dataRoot, recordFile } = enable({
      stdout: `${JSON.stringify(OUTPUT)}\n`,
    });
    keepConfiguration(dataRoot);
    const response = await show();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ present: true, ...OUTPUT });
    const record = JSON.parse(fs.readFileSync(recordFile, "utf8")) as {
      argv: Array<string>;
      cwd: string;
    };
    expect(record.argv).toEqual([
      "config",
      "show",
      `--config-file=${path.join(dataRoot, "alcove.yaml")}`,
      "--json",
    ]);
    expect(fs.realpathSync(record.cwd)).toBe(fs.realpathSync(dataRoot));
  });

  test("answers a refusal by the command with its own reason", async () => {
    const { dataRoot } = enable({
      stderr: "Error: alcove.yaml line 3: unexpected key\n",
      exitCode: 64,
    });
    keepConfiguration(dataRoot);
    const response = await show();
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error: string;
      cliMessage: string | null;
    };
    expect(body.error).toBe(
      "alcove config show could not read the alcove.yaml in your working folder.",
    );
    expect(body.cliMessage).toContain("unexpected key");
  });

  test.each([
    ["no line", ""],
    ["a line that is not JSON", "settings\n"],
    [
      "a line of another version",
      `${JSON.stringify({ ...OUTPUT, version: CONFIG_SHOW_OUTPUT_VERSION + 1 })}\n`,
    ],
    ["two lines", `${JSON.stringify(OUTPUT)}\n${JSON.stringify(OUTPUT)}\n`],
  ])("is a 500 where the command printed %s", async (_case, stdout) => {
    const { dataRoot } = enable({ stdout });
    keepConfiguration(dataRoot);
    expect((await show()).status).toBe(500);
  });
});

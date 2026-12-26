import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import {
  CHECK_OUTPUT_VERSION,
  CHECK_PROBLEMS_EXIT_CODE,
} from "@alcove/cli-contract";

import { JobManager } from "@jobs/jobManager";
import { checkArgv } from "@jobs/checkChild";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";
import { waitFor } from "@alcove/testkit/waitFor";

import { route as ConfigCheckRoute } from "../../../src/server/routes/config/check";

import type { CheckOutput } from "@alcove/cli-contract";

// What `alcove check --json` finds in the working folder's configuration: the
// route runs the command in the working folder and passes its line through, and
// answers absent without running it where the folder holds no alcove.yaml.

const { scratchDir, cleanup: removeScratchDirs } = trackScratchDirs();

/** A stand-in for the CLI: records its argv and working directory, then
 * writes STUB_STDOUT and STUB_STDERR and exits STUB_EXIT_CODE, or with
 * STUB_HANG runs until it is told to stop. */
const STUB_SOURCE = `
const fs = require("node:fs");
if (process.env.STUB_HANG) {
  process.on("SIGTERM", () => {
    fs.writeFileSync(process.env.STUB_RECORD_FILE + ".stopped", "");
    process.exit(143);
  });
  setInterval(() => undefined, 1000);
}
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

const CLEAN: CheckOutput = { version: CHECK_OUTPUT_VERSION, problems: [] };

const OUTPUT: CheckOutput = {
  version: CHECK_OUTPUT_VERSION,
  problems: [
    {
      setting: "key_store",
      cause: { kind: "keyExpired", path: "/data/.alcove.key" },
      remedy: { kind: "newInvitation" },
    },
  ],
  signing: { mode: "certificate", identityFile: "./identity.json" },
  warnings: [{ setting: "connection.provider_options", message: "Not used." }],
};

/** Enable the job API, its manager running a stub CLI. */
function enable(stub: {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  hang?: true;
}): { dataRoot: string; recordFile: string } {
  const dataRoot = scratchDir("config-check-data");
  const stubDir = scratchDir("config-check-stub");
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
        ...(stub.hang === true ? { STUB_HANG: "1" } : {}),
      },
    });
  return { dataRoot, recordFile };
}

async function check(signal?: AbortSignal): Promise<Response> {
  const handlers = ConfigCheckRoute.handlers as Record<
    string,
    (ctx: { request: Request; params: Record<string, string> }) => unknown
  >;
  return (await handlers.GET({
    request: new Request("http://localhost/api/jobs/config/check", {
      headers: { host: "localhost" },
      ...(signal !== undefined ? { signal } : {}),
    }),
    params: {},
  })) as Response;
}

function keepConfiguration(dataRoot: string): void {
  fs.writeFileSync(path.join(dataRoot, "alcove.yaml"), "connection: {}\n");
}

describe("the alcove check argv", () => {
  test("names each file as one token, asks for the JSON line, and asks no relay", () => {
    expect(
      checkArgv({
        binaryPath: "/app/cli.js",
        configPath: "/data/alcove.yaml",
        keyPath: "/data/.alcove.key",
      }),
    ).toEqual([
      "/app/cli.js",
      "check",
      "--config-file=/data/alcove.yaml",
      "--key-file=/data/.alcove.key",
      "--json",
    ]);
  });
});

describe("GET /api/jobs/config/check", () => {
  test("is 404 when the API is disabled", async () => {
    vi.stubEnv("JOB_DATA_ROOT", "");
    expect((await check()).status).toBe(404);
  });

  test("answers present: false and runs nothing where the folder holds no alcove.yaml", async () => {
    const { recordFile } = enable({ stdout: JSON.stringify(OUTPUT) });
    const response = await check();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ present: false });
    expect(fs.existsSync(recordFile)).toBe(false);
  });

  test.each([
    ["no problems", CLEAN, 0],
    ["problems", OUTPUT, CHECK_PROBLEMS_EXIT_CODE],
  ])(
    "runs alcove check in the working folder and passes a line of %s through",
    async (_case, output, exitCode) => {
      const { dataRoot, recordFile } = enable({
        stdout: `${JSON.stringify(output)}\n`,
        exitCode,
      });
      keepConfiguration(dataRoot);
      const response = await check();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ present: true, ...output });
      const record = JSON.parse(fs.readFileSync(recordFile, "utf8")) as {
        argv: Array<string>;
        cwd: string;
      };
      expect(record.argv).toEqual([
        "check",
        `--config-file=${path.join(dataRoot, "alcove.yaml")}`,
        `--key-file=${path.join(dataRoot, ".alcove.key")}`,
        "--json",
      ]);
      expect(fs.realpathSync(record.cwd)).toBe(fs.realpathSync(dataRoot));
    },
  );

  test("answers a refusal by the command with its own reason", async () => {
    const { dataRoot } = enable({
      stderr: "Error: alcove.yaml line 3: unexpected key\n",
      exitCode: 64,
    });
    keepConfiguration(dataRoot);
    const response = await check();
    expect(response.status).toBe(400);
    const body = (await response.json()) as {
      error: string;
      cliMessage: string | null;
    };
    expect(body.error).toBe(
      "alcove check could not check the alcove.yaml in your working folder.",
    );
    expect(body.cliMessage).toContain("unexpected key");
  });

  test.each([
    ["no line", ""],
    ["a line that is not JSON", "problems\n"],
    [
      "a line of another version",
      `${JSON.stringify({ ...OUTPUT, version: CHECK_OUTPUT_VERSION + 1 })}\n`,
    ],
    ["two lines", `${JSON.stringify(OUTPUT)}\n${JSON.stringify(OUTPUT)}\n`],
  ])("is a 500 where the command printed %s", async (_case, stdout) => {
    const { dataRoot } = enable({ stdout });
    keepConfiguration(dataRoot);
    expect((await check()).status).toBe(500);
  });

  test("a request the browser gives up stops the command", async () => {
    const { dataRoot, recordFile } = enable({ hang: true });
    keepConfiguration(dataRoot);
    const request = new AbortController();
    const answer = check(request.signal);
    await waitFor(() => fs.existsSync(recordFile));
    request.abort();
    await answer;
    expect(fs.existsSync(`${recordFile}.stopped`)).toBe(true);
  });
});

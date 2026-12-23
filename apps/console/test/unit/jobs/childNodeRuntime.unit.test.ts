import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, test, vi } from "vitest";

import { runCapturedCliChild } from "@jobs/capturedCliChild";
import { spawnExchangeJob } from "@jobs/cliDriver";

import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { STUB_CLI_PATH, awaitJobTerminalState } from "../../utils/jobFixtures";

// The heap ceiling docker-entrypoint.sh exports into NODE_OPTIONS before it
// starts the console server.
const IMAGE_HEAP_CEILING_MIB = 19_075;

interface ChildRuntime {
  heapSizeLimit: number;
  gc: string;
  nodeOptions: string | null;
  extraCaCerts: string | null;
}

const { scratchDir, cleanup } = trackScratchDirs();

afterEach(() => {
  vi.unstubAllEnvs();
  cleanup();
});

function stubServerEnvironment(workdir: string): string {
  const caFile = path.join(workdir, "network-ca.pem");
  fs.writeFileSync(caFile, "");
  vi.stubEnv("NODE_OPTIONS", `--max-old-space-size=${IMAGE_HEAP_CEILING_MIB}`);
  vi.stubEnv("NODE_EXTRA_CA_CERTS", caFile);
  return caFile;
}

function readRuntime(runtimeFile: string): ChildRuntime {
  return JSON.parse(fs.readFileSync(runtimeFile, "utf8")) as ChildRuntime;
}

function expectServerRuntime(runtime: ChildRuntime, caFile: string): void {
  expect(runtime.heapSizeLimit).toBeGreaterThanOrEqual(
    IMAGE_HEAP_CEILING_MIB * 2 ** 20,
  );
  expect(runtime.gc).toBe("function");
  expect(runtime.nodeOptions).toBe(
    `--max-old-space-size=${IMAGE_HEAP_CEILING_MIB}`,
  );
  expect(runtime.extraCaCerts).toBe(caFile);
}

describe("a CLI process the console starts runs under the server's Node settings", () => {
  test("an exchange run gets the heap ceiling, gc, and the certificate authority file", async () => {
    const workdir = scratchDir("child-runtime");
    const caFile = stubServerEnvironment(workdir);
    const runtimeFile = path.join(workdir, "runtime.json");

    await awaitJobTerminalState((onTerminal) =>
      spawnExchangeJob({
        binaryPath: STUB_CLI_PATH,
        configPath: path.join(workdir, "alcove.yaml"),
        keyPath: path.join(workdir, ".alcove.key"),
        inputPath: path.join(workdir, "input.csv"),
        workdir,
        eventStream: false,
        runControls: { sweepExchangeFiles: false, logFilePath: undefined },
        extraEnv: { STUB_RUNTIME_FILE: runtimeFile, STUB_EXIT_CODE: "0" },
        handlers: {
          onEvent: () => undefined,
          onDegraded: () => undefined,
          onTerminal,
        },
      }),
    );

    expectServerRuntime(readRuntime(runtimeFile), caFile);
  });

  test("a short-lived CLI child gets the heap ceiling, gc, and the certificate authority file", async () => {
    const workdir = scratchDir("child-runtime");
    const caFile = stubServerEnvironment(workdir);
    const runtimeFile = path.join(workdir, "runtime.json");

    const outcome = await runCapturedCliChild({
      argv: [STUB_CLI_PATH, "relay", "check"],
      childEnv: { STUB_RUNTIME_FILE: runtimeFile },
      sigtermMs: 30_000,
      sigkillGraceMs: 1_000,
    });

    expect(outcome.kind).toBe("exited");
    expectServerRuntime(readRuntime(runtimeFile), caFile);
  });
});

import { afterEach, expect, test, vi } from "vitest";

import { UsageError } from "@alcove/errors/errors";

import { UNAVAILABLE_EXIT_CODE, USAGE_EXIT_CODE } from "@alcove/cli-contract";

import { buildCli } from "../../../src/cliParser";
import { endRun, isRunEnded, runOrExit } from "../../../src/util/exit";
import { parseOrExit } from "../../../src/util/flags";

// Every failure boundary ends the run by setting process.exitCode and throwing
// the error endRun throws, never by process.exit: on Node 26 process.exit can
// hang for good when a V8 background thread waits on the main thread for a
// garbage collection. The entry point's half is test/unit/entryPoint.test.ts.

afterEach(() => {
  vi.restoreAllMocks();
});

/** `process.exit`, replaced so a call fails the test rather than the worker. */
function forbidProcessExit(): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code}) was called`);
  }) as never);
}

async function errorFrom(body: () => unknown): Promise<unknown> {
  try {
    await body();
  } catch (err) {
    return err;
  }
  throw new Error("the boundary returned without ending the run");
}

const silentLog = { error: (): void => undefined };

const BOUNDARIES: ReadonlyArray<{
  readonly name: string;
  readonly code: number;
  readonly fail: () => unknown;
}> = [
  {
    name: "runOrExit, on a usage error",
    code: USAGE_EXIT_CODE,
    fail: () =>
      runOrExit(silentLog, async () => {
        throw new UsageError("a refused flag");
      }),
  },
  {
    name: "runOrExit, on an unclassified error",
    code: UNAVAILABLE_EXIT_CODE,
    fail: () =>
      runOrExit(silentLog, async () => {
        throw new Error("the server went away");
      }),
  },
  {
    name: "parseOrExit",
    code: USAGE_EXIT_CODE,
    fail: () =>
      parseOrExit(() => {
        throw new UsageError("a repeated flag");
      }),
  },
  {
    name: "the parser's unknown-option refusal",
    code: USAGE_EXIT_CODE,
    fail: () => buildCli(["exchange", "--no-such-option"]).parseAsync(),
  },
  {
    name: "the parser's moved-command refusal",
    code: USAGE_EXIT_CODE,
    fail: () => buildCli(["update"]).parseAsync(),
  },
];

test.each(BOUNDARIES)(
  "$name sets exit code $code and throws the run-ended error without process.exit",
  async ({ code, fail }) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const exit = forbidProcessExit();
    const err = await errorFrom(fail);
    expect(isRunEnded(err)).toBe(true);
    expect(process.exitCode).toBe(code);
    expect(exit).not.toHaveBeenCalled();
  },
);

test("runOrExit passes a run-ended error from its body through, reporting nothing", async () => {
  const exit = forbidProcessExit();
  const log = { error: vi.fn() };
  const err = await errorFrom(() =>
    runOrExit(log, async () => {
      endRun(66);
    }),
  );
  expect(isRunEnded(err)).toBe(true);
  expect(process.exitCode).toBe(66);
  expect(log.error).not.toHaveBeenCalled();
  expect(exit).not.toHaveBeenCalled();
});

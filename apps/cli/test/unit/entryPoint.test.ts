import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  UNAVAILABLE_EXIT_CODE,
  UNCAUGHT_ERROR_EXIT_CODE,
  USAGE_EXIT_CODE,
} from "@alcove/cli-contract";

import { PROXY_VARIABLES } from "@alcove/testkit/connectProxy";

import { armProcessReturnGate } from "../../src/util/exitGate";

// src/index.ts is a module-top-level side effect, so each case imports it
// afresh with the parser replaced. The gate is replaced too: the real one would
// end this worker with process.exit at its budget.
const { parseAsync } = vi.hoisted(() => ({
  parseAsync: vi.fn<() => Promise<unknown>>(),
}));
vi.mock("../../src/cliParser", () => ({
  buildCli: () => ({ parseAsync }),
}));
vi.mock("../../src/util/exitGate", () => ({
  armProcessReturnGate: vi.fn(),
}));

beforeEach(() => {
  for (const name of PROXY_VARIABLES) vi.stubEnv(name, undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  parseAsync.mockReset();
  vi.mocked(armProcessReturnGate).mockReset();
});

type ExitModule = typeof import("../../src/util/exit");

/**
 * Run the entry point to the end of its promise chain, after `arrange` sets
 * the parser up with the exit module the entry point itself loads: a module
 * loaded before the reset throws an error the entry point would not know.
 */
async function runEntryPoint(arrange: (exit: ExitModule) => void): Promise<{
  exit: ReturnType<typeof vi.spyOn>;
  consoleError: ReturnType<typeof vi.spyOn>;
}> {
  const exit = vi.spyOn(process, "exit").mockImplementation(((
    code?: number,
  ) => {
    throw new Error(`process.exit(${code}) was called`);
  }) as never);
  const consoleError = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  vi.resetModules();
  arrange(await import("../../src/util/exit"));
  await import("../../src/index");
  await new Promise((resolve) => setImmediate(resolve));
  return { exit, consoleError };
}

const silentLog = { error: (): void => undefined };

test("a failure a command boundary ended reaches the entry point, which arms the gate and leaves the exit to the process", async () => {
  const { exit, consoleError } = await runEntryPoint(({ runOrExit }) =>
    parseAsync.mockImplementation(() =>
      runOrExit(silentLog, async () => {
        throw new Error("the server went away");
      }),
    ),
  );
  expect(process.exitCode).toBe(UNAVAILABLE_EXIT_CODE);
  expect(consoleError).not.toHaveBeenCalled();
  expect(armProcessReturnGate).toHaveBeenCalledTimes(1);
  expect(exit).not.toHaveBeenCalled();
});

test("a run ended inside a synchronous throw out of parseAsync is handled the same way", async () => {
  // yargs runs its fail handler, and so the parser's usage refusals, inside
  // the parseAsync call itself.
  const { exit, consoleError } = await runEntryPoint(({ endRun }) =>
    parseAsync.mockImplementation(() => endRun(USAGE_EXIT_CODE)),
  );
  expect(process.exitCode).toBe(USAGE_EXIT_CODE);
  expect(consoleError).not.toHaveBeenCalled();
  expect(armProcessReturnGate).toHaveBeenCalledTimes(1);
  expect(exit).not.toHaveBeenCalled();
});

test("an error that escaped every handler is shown, sets exit code 1, and arms the gate", async () => {
  const { exit, consoleError } = await runEntryPoint(() =>
    parseAsync.mockRejectedValue(new Error("escaped every handler")),
  );
  expect(process.exitCode).toBe(UNCAUGHT_ERROR_EXIT_CODE);
  expect(consoleError).toHaveBeenCalledTimes(1);
  expect(String(consoleError.mock.calls[0]?.[0])).toContain(
    "escaped every handler",
  );
  expect(armProcessReturnGate).toHaveBeenCalledTimes(1);
  expect(exit).not.toHaveBeenCalled();
});

test("a run that succeeds arms the gate and sets no exit code", async () => {
  const { exit } = await runEntryPoint(() => parseAsync.mockResolvedValue({}));
  expect(process.exitCode).toBeUndefined();
  expect(armProcessReturnGate).toHaveBeenCalledTimes(1);
  expect(exit).not.toHaveBeenCalled();
});

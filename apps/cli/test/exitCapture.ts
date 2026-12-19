import { vi } from "vitest";
import type { MockInstance } from "vitest";

import { observeRunEnd } from "../src/util/exit";

/**
 * Record each run the CLI ends through `endRun` (src/util/exit.ts) as a call
 * on the `process.exit` mock in place now, so one mock lists every exit
 * whichever way the run took. The mock is called with `returning` set, so its
 * implementation records the code and returns; once the mock is restored,
 * nothing is called. The setup file clears the observer after each test.
 */
function recordRunEnds(returning: { value: boolean }): void {
  const mocked = process.exit;
  observeRunEnd((code) => {
    if (process.exit !== mocked) return;
    returning.value = true;
    try {
      mocked(code);
    } finally {
      returning.value = false;
    }
  });
}

/**
 * Replace `process.exit` with a throw for the duration of a test, so a command
 * handler that exits can be driven to completion and its code asserted.
 *
 * The throw is what makes the capture usable: `process.exit` is typed `never`
 * and the handlers rely on that, so a mock that merely records the code and
 * returns would let the code AFTER the exit run -- an exit boundary would then
 * be tested against a control flow production never takes. The message form is
 * `exit:<code>`, which a test matches with `toThrow("exit:64")` where the code
 * is what it is asserting, and the spy's `toHaveBeenCalledWith` where it is not.
 *
 * A failure boundary ends the run without `process.exit`: `endRun` sets the
 * exit code and throws an error whose message has the same `exit:<code>`
 * form. The returned mock records that code as a call too, so it lists every
 * exit; a test asserting that `process.exit` itself was not called spies on
 * it directly.
 *
 * The caller restores it (`exitSpy.mockRestore()` in a `finally`, or vitest's
 * `restoreMocks`): a leaked mock turns a later test's real exit into a throw in
 * whatever frame happened to call it.
 *
 * @internal test-only
 */
export function captureProcessExit(): MockInstance<typeof process.exit> {
  const returning = { value: false };
  const spy = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    if (returning.value) return undefined;
    throw new Error(`exit:${code ?? 0}`);
  }) as never);
  recordRunEnds(returning);
  return spy;
}

/**
 * Run `body` under a {@link captureProcessExit} spy the caller installed,
 * returning normally whether it exits or not: the `exit:<code>` throw of the
 * capture or of `endRun` is absorbed and any other error is rethrown. For a
 * helper whose callers assert on the recorded calls rather than on one
 * expected exit.
 *
 * @internal test-only
 */
export async function runToExit(body: () => unknown): Promise<void> {
  try {
    await body();
  } catch (error: unknown) {
    if (!(error instanceof Error) || !/^exit:\d+$/.test(error.message))
      throw error;
  }
}

/**
 * Replace `process.exit` with a no-op that records its code, for an exit made
 * from a signal listener, a timer, or a last-resort `.catch`: a throw there has
 * no awaiting caller, so {@link captureProcessExit} would turn it into an
 * uncaught error. A handler the test awaits takes {@link captureProcessExit}.
 * A run ended through `endRun` is recorded as a call too, as
 * {@link captureProcessExit} records it. The caller restores it, as above.
 *
 * @internal test-only
 */
export function recordProcessExit(): MockInstance<typeof process.exit> {
  const spy = vi
    .spyOn(process, "exit")
    .mockImplementation((() => undefined) as never);
  recordRunEnds({ value: true });
  return spy;
}

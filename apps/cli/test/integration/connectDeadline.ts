import { expect } from "vitest";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";

/**
 * That `rejection` is a dial ssh2's own connect deadline, `readyTimeout` of
 * `budgetMs`, ended before authentication. The bound on opening the SFTP
 * subsystem raises a `TimeoutError` with no catalog cause instead.
 */
export function expectConnectDeadline(
  rejection: unknown,
  budgetMs: number,
): void {
  expect(failureCauseOf(rejection)).toMatchObject({
    kind: "sftp-server-unreachable",
    failure: "no-answer",
    timedOutMs: budgetMs,
  });
  expect((rejection as Error).cause).toMatchObject({
    message: expect.stringContaining("Timed out while waiting for handshake"),
  });
}

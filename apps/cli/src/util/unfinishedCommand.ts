import { INTERNAL_FAULT_EXIT_CODE } from "@alcove/cli-contract";

import { INTERNAL_FAULT_NEXT_STEP } from "./exit";
import { writeStderrLine } from "./exitGate";

/** The line written for a command that ended without finishing. */
export const UNFINISHED_COMMAND_NOTICE =
  "This command ended before it finished, so treat it as failed. " +
  INTERNAL_FAULT_NEXT_STEP;

/**
 * Fail a process whose event loop empties while the command is still waiting,
 * which Node ends with status 0. Returns the function to call once the command
 * settles. `beforeExit` is the event for it: unlike `exit`, a deliberate
 * `process.exit` does not raise it. A status a command has already set stands.
 */
export function failUnfinishedCommand(): () => void {
  let settled = false;
  process.once("beforeExit", () => {
    if (settled) return;
    writeStderrLine(UNFINISHED_COMMAND_NOTICE);
    process.exitCode ||= INTERNAL_FAULT_EXIT_CODE;
  });
  return () => {
    settled = true;
  };
}

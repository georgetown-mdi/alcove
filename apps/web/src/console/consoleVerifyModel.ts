import { cliMessageSentence } from "./consoleInvitationModel";

import type { ConsoleVerifyOutcome } from "@psi/jobClient/verifyReceiptClient";
import type { StatusColour } from "@theme";

/** What the console verify page shows for a check's outcome: an alert, and
 * the report `alcove verify-receipt` printed when it gave a verdict. */
export interface ConsoleVerifyView {
  color: StatusColour;
  title: string;
  message: string;
  report?: string;
}

const VERDICT_VIEWS = {
  verified: { color: "success", title: "Verified" },
  failed: { color: "error", title: "Verification failed" },
  incomplete: { color: "warn", title: "Some checks could not run" },
} as const;

/**
 * The view of `outcome`. The report is shown as the CLI printed it, escaped
 * there; the CLI's stderr message is escaped here, its one sink.
 */
export function consoleVerifyView(
  outcome: ConsoleVerifyOutcome,
): ConsoleVerifyView {
  switch (outcome.status) {
    case "verdict":
      return {
        ...VERDICT_VIEWS[outcome.verdict],
        message:
          outcome.cliMessage === null
            ? "The report from alcove verify-receipt follows."
            : `The report from alcove verify-receipt follows. It also noted: ${cliMessageSentence(outcome.cliMessage)}`,
        report: outcome.report,
      };
    case "refused":
      return {
        color: "error",
        title: "The check did not run",
        message: `alcove verify-receipt gave no verdict. ${cliMessageSentence(outcome.cliMessage)} Check the files you chose, then verify again.`,
      };
    case "file-not-in-folder":
      return {
        color: "error",
        title: "A file is no longer in your folder",
        message:
          "A file you chose is not in your working folder. Choose it again, then verify again.",
      };
    case "busy":
      return {
        color: "warn",
        title: "Another check is running",
        message: "Wait for it to finish, then verify again.",
      };
    case "failed":
      return {
        color: "error",
        title: "The check did not finish",
        message:
          "alcove verify-receipt stopped before it gave a verdict. Verify again.",
      };
    case "error":
      return {
        color: "error",
        title: "The check could not run",
        message:
          "The console did not answer the check. Check that it is still running, then verify again.",
      };
  }
}

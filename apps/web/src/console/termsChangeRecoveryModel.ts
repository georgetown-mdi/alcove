import {
  buildImageReference,
  workingFolderCommand,
} from "@alcove/printed-run-commands/dockerRunCommand";
import { TERMS_PROPOSAL_FILE_NAME } from "@alcove/console-job-api/intentSchemas";
import { alcoveVersion } from "@utils/clientConfig";

import { OPEN_CONFIGURATION_LABEL } from "./mountedConfiguration";

import type { TermsProposalApplyFailure } from "@psi/jobClient/termsProposalClient";
import type { WorkingFolderCommandLines } from "@alcove/printed-run-commands/dockerRunCommand";

/** The label of the control that applies the partner's changed terms. */
export const APPLY_TERMS_LABEL = "Apply to alcove.yaml";

/** The label of the control that follows an applied change. */
export const REVIEW_APPLIED_TERMS_LABEL = "Review updated terms";

/** What the run step says once the partner's changed terms were applied. */
export const TERMS_APPLIED_TEXT =
  "Your partner's terms were written to the alcove.yaml in your working " +
  "folder. Review the updated terms, then start the exchange again.";

/** {@link TERMS_APPLIED_TEXT} where the apply warned: the warning can say the
 * next run will be refused. */
export const TERMS_APPLIED_WARNED_TEXT =
  "Your partner's terms were written to the alcove.yaml in your working " +
  "folder. Review the updated terms and read the warning below before you " +
  "start the exchange again.";

/** What a page that cannot reopen the configuration says in place of
 * {@link TERMS_APPLIED_TEXT}. A warning of the apply shows beneath it. */
export const TERMS_APPLIED_ELSEWHERE_TEXT =
  "Your partner's terms were written to the alcove.yaml in your working " +
  "folder. Discard this run, then open the configuration again: choose Create " +
  `an invitation on the start page, then "${OPEN_CONFIGURATION_LABEL}".`;

/** Where a run's proposal is: in the run's own folder, `jobId`, or beside the
 * alcove.yaml in the working folder, for a run that used that file. */
type TermsProposalLocation = { jobId: string } | { inWorkingFolder: true };

/**
 * The command applying the proposal a run left to the alcove.yaml in the
 * operator's working folder. It asks before it writes, so it runs with a
 * terminal.
 */
function termsApplyCommand(
  proposal: TermsProposalLocation,
): WorkingFolderCommandLines {
  return workingFolderCommand(
    [
      "terms",
      "apply",
      "jobId" in proposal
        ? `@${proposal.jobId}/${TERMS_PROPOSAL_FILE_NAME}`
        : TERMS_PROPOSAL_FILE_NAME,
    ],
    { interactive: true, image: buildImageReference(alcoveVersion()) },
  );
}

/** What the run step says after an apply not answered as applied, and the
 * `alcove terms apply` command its message points to, where it names one. */
export interface TermsApplyOutcomeMessage {
  message: string;
  command?: WorkingFolderCommandLines;
}

/**
 * What the run step says after an apply of a run's proposal not answered as
 * applied, by outcome. Each states what happened and what to do.
 */
export function termsApplyOutcomeMessage(
  outcome: TermsProposalApplyFailure,
  proposal: TermsProposalLocation,
): TermsApplyOutcomeMessage {
  switch (outcome) {
    case "busy":
      return {
        message:
          "The console is still finishing the run. Choose " +
          `"${APPLY_TERMS_LABEL}" again in a moment.`,
      };
    case "configuration-changed":
      return {
        message:
          "jobId" in proposal
            ? "The alcove.yaml in your working folder changed after you " +
              "opened it, so nothing was applied. Start over to open it again."
            : "The alcove.yaml in your working folder changed after this " +
              "run started, so nothing was applied. Start over to open it " +
              "again.",
      };
    case "proposal-changed":
      return {
        message:
          "Your partner's proposed terms changed after this run showed " +
          "them, so nothing was applied. Start over and run the exchange " +
          "again to see the change.",
      };
    case "refused":
      return {
        message:
          "The command-line tool refused the change and alcove.yaml was not " +
          "changed. Start over, or ask your partner about the change.",
      };
    case "unavailable":
    case "error":
      return {
        message:
          "The console did not confirm that the change was applied to " +
          "alcove.yaml. Check the terms in that file. If they do not show " +
          "the change, apply it from the command line with the command below " +
          "for your system. Then start over, which opens alcove.yaml again.",
        command: termsApplyCommand(proposal),
      };
  }
}

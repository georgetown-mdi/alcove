import {
  buildImageReference,
  workingFolderCommand,
} from "@alcove/printed-run-commands/dockerRunCommand";
import { commandBelow, installedCommandLine } from "@psi/oneOffCommand";
import { TERMS_PROPOSAL_FILE_NAME } from "@alcove/console-job-api/intentSchemas";
import { alcoveVersion } from "@utils/clientConfig";

import {
  GO_BACK_TO_EDITING,
  OPEN_CONFIGURATION_LABEL,
} from "./mountedConfiguration";

import type { OneOffCommand } from "@psi/oneOffCommand";
import type { TermsProposalApplyFailure } from "@psi/jobClient/termsProposalClient";

/** The label of the control that applies the partner's terms. */
export const APPLY_TERMS_LABEL = "Apply to alcove.yaml";

/** The label of the control that follows an apply. */
export const REVIEW_APPLIED_TERMS_LABEL = "Review updated terms";

/** What the run step says once the partner's terms were applied. */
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
  "folder. Discard this run. If the configuration is not open on this page, " +
  "open it: choose Create an invitation on the start page, then " +
  `"${OPEN_CONFIGURATION_LABEL}".`;

/** The proposal is named as an `@path`: `terms apply` reads a bare name as the
 * update's own text. */
const TERMS_APPLY_ARGS = ["terms", "apply", `@${TERMS_PROPOSAL_FILE_NAME}`];

/**
 * The command applying the proposal a run left beside the alcove.yaml in the
 * operator's working folder to that file, for the installed Alcove on Windows
 * or from the image. It asks before it writes, so the image's runs with a
 * terminal.
 */
function termsApplyCommand(onWindows: boolean): OneOffCommand {
  return onWindows
    ? installedCommandLine(TERMS_APPLY_ARGS, true)
    : workingFolderCommand(TERMS_APPLY_ARGS, {
        interactive: true,
        image: buildImageReference(alcoveVersion()),
      });
}

/** How long a failed apply waits for the console to say whether it runs on
 * Windows before the container's commands show. An arbitrary working value. */
export const ON_WINDOWS_ANSWER_TIMEOUT_MS = 5_000;

/** Whether `outcome` leaves it unknown whether alcove.yaml was written, which
 * the console can still be doing. */
export function termsApplyUnconfirmed(
  outcome: TermsProposalApplyFailure,
): boolean {
  return outcome === "unavailable" || outcome === "error";
}

/** What the run step says after an apply not answered as applied, and the
 * `alcove terms apply` command its message points to, where it names one. */
export interface TermsApplyOutcomeMessage {
  message: string;
  command?: OneOffCommand;
}

/**
 * What the page says after an apply of a run's proposal not answered as
 * applied, by outcome. Each states what happened and what to do, naming the
 * control that `wayBack` says the page offers: Start over on the run step,
 * Discard on the start page. `onWindows` is whether the console runs on
 * Windows.
 */
export function termsApplyOutcomeMessage(
  outcome: TermsProposalApplyFailure,
  onWindows: boolean,
  wayBack: "start over" | "discard" = "start over",
): TermsApplyOutcomeMessage {
  const discards = wayBack === "discard";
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
          "The alcove.yaml in your working folder changed after this run " +
          "started, so nothing was applied. " +
          (discards
            ? "Choose Discard, then open it again."
            : `Start over, and ${GO_BACK_TO_EDITING} if the step offers it.`),
      };
    case "proposal-changed":
      return {
        message:
          "The file holding your partner's terms changed after this run " +
          `showed them, so nothing was applied. ${discards ? "Choose Discard" : "Start over"} ` +
          "and run the exchange again to see their terms.",
      };
    case "refused":
      return {
        message:
          "The command-line tool refused their terms and alcove.yaml was not " +
          `changed. ${discards ? "Choose Discard" : "Start over"}, then agree ` +
          "on the terms with your partner.",
      };
    case "unavailable":
    case "error": {
      const command = termsApplyCommand(onWindows);
      return {
        message:
          "The console did not confirm that their terms were applied to " +
          "alcove.yaml. Check the terms in that file. If they are not " +
          `your partner's, apply them from the command line with the ${commandBelow(command)}. ` +
          (discards
            ? "Then choose Discard and open alcove.yaml again."
            : `Then start over and ${GO_BACK_TO_EDITING}.`),
        command,
      };
    }
  }
}

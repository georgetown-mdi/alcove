/**
 * What the console's accept page warns of where the CLI's review states that
 * every exchange would be refused once the invitation is accepted
 * (docs/spec/CLI_STDOUT_LINES.md, The invitation review line). Accepting still
 * writes the files; the reasons and the settings are the CLI's own.
 */

import { everyExchangeRefusedText } from "@psi/acceptInvitation";

import type { AcceptableInvitation } from "@psi/acceptInvitation";
import type { KeptReviewLine } from "@exchange/keptConfigurationReviewModel";
import type { ReviewedRefusedRuns } from "@alcove/cli-contract";

/** The heading over the warning. */
export const REFUSED_RUNS_TITLE =
  "The exchange cannot run until this is corrected";

/** The sentence over the settings to change in a kept `alcove.yaml`. */
export const REFUSED_RUNS_SETTINGS_INTRO =
  "Your alcove.yaml and this invitation do not agree on who gets the result, " +
  "so every exchange would be refused. After you accept, change these " +
  "settings in your alcove.yaml:";

/** The CLI's account of why every exchange under the accepted `invitation`
 * would be refused, or undefined where one could run. */
export function refusedRunsOf(
  invitation: AcceptableInvitation,
): ReviewedRefusedRuns | undefined {
  return invitation.source === "reviewed" ? invitation.refusedRuns : undefined;
}

/** The warning's text: the invitation's own reasons, where it has any, and one
 * line for each setting to change. */
export function refusedRunsWarning({
  reasons,
  settings,
}: ReviewedRefusedRuns): {
  invitation: string | undefined;
  settings: ReadonlyArray<KeptReviewLine>;
} {
  return {
    invitation:
      reasons.length === 0
        ? undefined
        : `${everyExchangeRefusedText(reasons)} You can still accept it, but ` +
          "ask your partner to correct this and send a terms update or a new " +
          "invitation.",
    settings: settings.map(({ setting, kept, required }) => [
      { code: setting },
      ": from ",
      { code: kept },
      " to ",
      { code: required },
    ]),
  };
}

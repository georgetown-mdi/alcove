import { OPEN_CONFIGURATION_LABEL } from "./mountedConfiguration";
import { moveOutOfWorkingFolderStep } from "./consoleInvitationModel";

import type { RunConfiguration } from "@alcove/console-job-api/runConfiguration";

// A stopped run holds the console's one exchange until it is discarded, so a
// start before that returns to it. The discard leaves alcove.yaml and
// .alcove.key in place.
const DISCARD_THIS_RUN = "discard this run on the start page";

/** The step that runs an edited `alcove.yaml`, or a stopped run's own again. */
export const DISCARD_AND_OPEN_THE_CONFIGURATION =
  `${DISCARD_THIS_RUN}, choose Create an invitation there, and choose ` +
  `"${OPEN_CONFIGURATION_LABEL}"`;

// A quick exchange leaves no alcove.yaml to open.
const DISCARD_AND_SET_UP_THE_QUICK_EXCHANGE =
  `${DISCARD_THIS_RUN}, then choose Start there under "Skip the invitation" ` +
  "and set it up again";

/** The step that leads back to the exchange of a run this screen did not
 * start. */
export function runAgainStep({ quickExchange }: RunConfiguration): string {
  return quickExchange === true
    ? DISCARD_AND_SET_UP_THE_QUICK_EXCHANGE
    : DISCARD_AND_OPEN_THE_CONFIGURATION;
}

/** The step after a run this screen did not start, whose invitation cannot be
 * used again. */
export const REATTACHED_NEW_INVITATION_STEP =
  `${DISCARD_THIS_RUN}, then ask your partner for a new invitation, or ` +
  `${moveOutOfWorkingFolderStep()} and create one for your partner to accept`;

/**
 * `message`, the advice for a run this screen re-attached to, ending in the
 * step that runs that exchange again. The screen's own retry starts another
 * exchange, so the advice cannot end at "try again". Advice that already
 * discards the run is returned as it is.
 */
export function withRunAgainStep(
  message: string,
  configuration: RunConfiguration,
): string {
  if (message.toLowerCase().includes(DISCARD_THIS_RUN)) return message;
  return (
    `${message} To run this exchange again or change its settings, ` +
    `${runAgainStep(configuration)}.`
  );
}

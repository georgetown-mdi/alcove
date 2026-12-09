import { cliMessageSentence } from "./consoleInvitationModel";

import type {
  TermsApplyOutcome,
  TermsUpdateOutcome,
} from "@psi/jobClient/termsUpdateClient";
import type { MountedConfigurationState } from "./mountedConfiguration";

/** Where making a terms update from the opened configuration stands. */
export type ConsoleTermsUpdateState =
  | { status: "idle" }
  | { status: "making" }
  | { status: "done"; outcome: TermsUpdateOutcome };

/** The state before any update is asked for. */
export const CONSOLE_TERMS_UPDATE_IDLE: ConsoleTermsUpdateState = {
  status: "idle",
};

/** What the review step says beside the action. */
export const TERMS_UPDATE_OFFER_TEXT =
  "If you changed the terms in alcove.yaml, make a terms update and send it " +
  "to your partner before you start.";

/** The next step beside a made update. */
export const TERMS_UPDATE_NEXT_STEP =
  "Send all of it to your partner, unchanged. They apply it with alcove " +
  "apply, or on their exchange's page in the web app.";

const TERMS_UPDATE_REFUSED_LEAD =
  "The command line did not make the terms update.";

const TERMS_UPDATE_REFUSED_NEXT_STEP =
  "Fix what it names in alcove.yaml or .alcove.key, open alcove.yaml again, " +
  "then make the update again.";

/** What the review step says when nothing ran, by why. */
export const TERMS_UPDATE_NOT_MADE_TEXT = {
  "configuration-changed":
    "alcove.yaml changed after you opened it, so no update was made. Open it " +
    "again to make the update from the file as it is now.",
  "exchange-running":
    "An exchange is using this folder's files. Make the update after it ends.",
  busy: "The console is still changing alcove.yaml. Try again in a moment.",
  error: "The terms update could not be made. Try again.",
} as const;

/**
 * Whether the review step offers to make a terms update: a configuration is
 * open, its key file is usable, and the steps hold its terms unchanged, so
 * the update states what the file does. A new invitation from its settings
 * makes no update, since the partner takes the invitation's terms.
 */
export function termsUpdateOffered(
  state: MountedConfigurationState,
  { termsEdited }: { termsEdited: boolean },
): boolean {
  return (
    state.status === "opened" &&
    state.newInvitation !== true &&
    state.keyFileFault === undefined &&
    !termsEdited
  );
}

/** The line beside the action where the steps may not hold the file's
 * terms. */
export const TERMS_UPDATE_FILE_TERMS_NOTE =
  "The update uses the terms in alcove.yaml, not those on these steps.";

/** {@link TERMS_UPDATE_FILE_TERMS_NOTE} where the open could not place all of
 * the file's terms on the steps, its notice naming which; undefined
 * otherwise. */
export function termsUpdateFileTermsNote(
  state: MountedConfigurationState,
): string | undefined {
  return state.status === "opened" && (state.notApplied?.length ?? 0) > 0
    ? TERMS_UPDATE_FILE_TERMS_NOTE
    : undefined;
}

const TERMS_UPDATE_WARNED_LEAD =
  "The command line warned while making the update.";

/** The notice beside a made update the CLI warned about, its own warning
 * escaped here; undefined where it gave none. */
export function termsUpdateWarningNotice(
  outcome: TermsUpdateOutcome,
): string | undefined {
  return outcome.kind === "made" && outcome.cliWarning !== undefined
    ? `${TERMS_UPDATE_WARNED_LEAD} ${cliMessageSentence(outcome.cliWarning)}`
    : undefined;
}

/** Where applying a terms update the operator pasted stands. */
export type ConsoleTermsApplyState =
  | { status: "idle" }
  | { status: "applying" }
  | { status: "done"; outcome: TermsApplyOutcome };

/** The state before any update is applied. */
export const CONSOLE_TERMS_APPLY_IDLE: ConsoleTermsApplyState = {
  status: "idle",
};

/** What the review step says beside the paste field. */
export const TERMS_APPLY_OFFER_TEXT =
  "If your partner sent you a terms update, paste it here and apply it to " +
  "alcove.yaml before you start.";

/** The label of the paste field. */
export const TERMS_APPLY_INPUT_LABEL = "Terms update from your partner";

/** What the review step says once the update was applied and the file
 * opened again. */
export const TERMS_APPLY_APPLIED_TEXT =
  "Your partner's terms were written to alcove.yaml and opened here. Review " +
  "them before you start the exchange.";

const TERMS_APPLY_REFUSED_LEAD =
  "The command line did not apply the terms update, and alcove.yaml was not " +
  "changed.";

/** What the review step says when nothing was applied, by why. */
export const TERMS_APPLY_NOT_APPLIED_TEXT = {
  "configuration-changed":
    "alcove.yaml changed after you opened it, so the update was not " +
    "applied. Open it again, then apply the update.",
  "exchange-running":
    "An exchange is using this folder's files. Apply the update after it ends.",
  busy: TERMS_UPDATE_NOT_MADE_TEXT.busy,
  error: "The terms update could not be applied. Try again.",
} as const;

/** The line a finished apply shows, the CLI's own message escaped here. */
export function termsApplyStatusLine(outcome: TermsApplyOutcome): string {
  switch (outcome.kind) {
    case "applied":
      return TERMS_APPLY_APPLIED_TEXT;
    case "refused":
      return [
        TERMS_APPLY_REFUSED_LEAD,
        cliMessageSentence(outcome.cliMessage),
      ].join(" ");
    default:
      return TERMS_APPLY_NOT_APPLIED_TEXT[outcome.kind];
  }
}

/** The line a finished request shows, the CLI's own message escaped here;
 * undefined for a made update, which shows the update instead. */
export function termsUpdateStatusLine(
  outcome: TermsUpdateOutcome,
): string | undefined {
  switch (outcome.kind) {
    case "made":
      return undefined;
    case "refused":
      return [
        TERMS_UPDATE_REFUSED_LEAD,
        cliMessageSentence(outcome.cliMessage),
        TERMS_UPDATE_REFUSED_NEXT_STEP,
      ].join(" ");
    default:
      return TERMS_UPDATE_NOT_MADE_TEXT[outcome.kind];
  }
}

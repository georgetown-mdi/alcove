import { cliMessageSentence } from "./consoleInvitationModel";

import type {
  TermsApplyOutcome,
  TermsPreviewOutcome,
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
  "If your partner sent you a terms update, paste it here to see what it " +
  "changes in alcove.yaml, then apply it before you start.";

/** The label of the paste field. */
export const TERMS_APPLY_INPUT_LABEL = "Terms update from your partner";

/** What the review step says once the update was applied and the file
 * opened again. */
export const TERMS_APPLY_APPLIED_TEXT =
  "Your partner's terms were written to alcove.yaml and opened here. Review " +
  "them before you start the exchange.";

const TERMS_APPLY_REFUSED_LEAD =
  "The command line did not apply the terms update.";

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

/**
 * The preview of a pasted update the page holds: what the console answered
 * for `pasted` against the configuration open in `generation`.
 */
export interface HeldTermsPreview {
  pasted: string;
  generation: number;
  outcome: TermsPreviewOutcome;
}

/**
 * The preview shown beside `pasted` with the configuration of `generation`
 * open: `held`'s outcome where it is for that text and that configuration,
 * `checking` where the text is not empty and no such answer has arrived, and
 * `empty` for an empty field. Any other pair shows no preview, so editing the
 * text, closing the configuration, or opening it again drops the list.
 */
export type ShownTermsPreview =
  | { status: "empty" }
  | { status: "checking" }
  | { status: "done"; outcome: TermsPreviewOutcome };

/** The preview shown for `pasted` and `generation` ({@link ShownTermsPreview}). */
export function shownTermsPreview(
  held: HeldTermsPreview | undefined,
  pasted: string,
  generation: number,
): ShownTermsPreview {
  if (pasted.trim() === "") return { status: "empty" };
  return held !== undefined &&
    held.pasted === pasted &&
    held.generation === generation
    ? { status: "done", outcome: held.outcome }
    : { status: "checking" };
}

/** How long the review step waits after the pasted text last changed before
 * it asks what the text would change, so typing asks once. */
export const TERMS_PREVIEW_DELAY_MS = 250;

/** Whether Apply is offered: the preview shown lists the update's changes. */
export function termsApplyOffered(preview: ShownTermsPreview): boolean {
  return preview.status === "done" && preview.outcome.kind === "preview";
}

/** What the review step says over the list of an update's changes. */
export const TERMS_PREVIEW_LEAD =
  "Applying this update makes these changes to alcove.yaml:";

/** What the review step says while it asks what an update changes. */
export const TERMS_PREVIEW_CHECKING_TEXT =
  "Checking what this update changes in alcove.yaml.";

/** The label of the action that asks again what an update changes. */
export const TERMS_PREVIEW_RETRY_LABEL = "Check the update again";

const TERMS_PREVIEW_REFUSED_LEAD =
  "The command line refused the terms update, so it cannot be applied " +
  "until you fix what it names and check again.";

/** What the review step says when no list of changes came back, by why. */
export const TERMS_PREVIEW_NOT_LISTED_TEXT = {
  "configuration-changed":
    "alcove.yaml changed after you opened it. Open it again to see what the " +
    "update changes.",
  "exchange-running":
    "An exchange is using this folder's files. Check the update again after " +
    "it ends.",
  busy: "The console is changing alcove.yaml. Check the update again in a moment.",
  error: "The console could not check the terms update. Check it again.",
} as const;

/** The line a preview that listed no changes shows, the CLI's own message
 * escaped here; undefined for a listed preview. */
export function termsPreviewStatusLine(
  outcome: TermsPreviewOutcome,
): string | undefined {
  switch (outcome.kind) {
    case "preview":
      return undefined;
    case "refused":
      return [
        TERMS_PREVIEW_REFUSED_LEAD,
        cliMessageSentence(outcome.cliMessage),
      ].join(" ");
    default:
      return TERMS_PREVIEW_NOT_LISTED_TEXT[outcome.kind];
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

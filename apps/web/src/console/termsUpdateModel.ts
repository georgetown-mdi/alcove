import {
  partnerCommandsSentence,
  partnerTermsApplyCommands,
} from "@alcove/failure-causes/partnerCommands";

import {
  REOPEN_CONFIGURATION_LABEL,
  configurationNotSavedLine,
  configurationSaveWarnings,
  configurationSavedLine,
  keyFileFault,
  termsPlacedInPart,
} from "./mountedConfiguration";
import {
  workingFolderFileListingAnnouncement,
  workingFolderFileUseLabel,
} from "./workingFolderFileChooserModel";
import { cliMessageSentence } from "./consoleInvitationModel";

import type {
  ConfigurationSaveState,
  MountedConfigurationState,
} from "./mountedConfiguration";
import type {
  JobTermsApplyRequest,
  TermsUpdateFileAnswer,
  TermsUpdateSource,
} from "@alcove/console-job-api/termsUpdate";
import type {
  TermsApplyOutcome,
  TermsPreviewOutcome,
  TermsUpdateOutcome,
} from "@psi/jobClient/termsUpdateClient";
import type { SecretsEntriesResult } from "@psi/jobClient/sftpAuthoringClient";
import type { TermsProposalApplyOutcome } from "@psi/jobClient/termsProposalClient";
import type { WorkingFolderFileChooserText } from "./workingFolderFileChooserModel";

/** The outcomes the review step shows beside the action. One the console did
 * not confirm has its own alert (`UNCONFIRMED_WRITE_ALERTS`,
 * `mountedConfiguration.ts`). `may-hold-another-file` is the page's own,
 * shown where nothing was asked for because the console may hold another file
 * than the steps show. */
export type ShownTermsUpdateOutcome =
  | Exclude<TermsUpdateOutcome, { kind: "unconfirmed" }>
  | { kind: "may-hold-another-file" };

/** Where making a terms update from the opened configuration stands. */
export type ConsoleTermsUpdateState =
  | { status: "idle" }
  | { status: "making" }
  | { status: "done"; outcome: ShownTermsUpdateOutcome };

/** The state before any update is asked for. */
export const CONSOLE_TERMS_UPDATE_IDLE: ConsoleTermsUpdateState = {
  status: "idle",
};

/** A save the edited-terms warning's action ran that did not lead to an
 * update: it failed, or wrote the file and could not open it again. */
export type TermsSaveNotSaved = Extract<
  ConfigurationSaveState,
  { status: "failed" | "saved" }
>;

/**
 * Where the edited-terms warning's action, which saves the steps' terms and
 * then makes a terms update, stands: `saving` while its save runs, and
 * `not-saved` where the save ended without the file opened again from the
 * saved terms, which is shown with no update made. Once the save is written,
 * the review step's own update action takes over.
 */
export type TermsSaveAndMakeState =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "not-saved"; save: TermsSaveNotSaved };

/** The state before the action is chosen. */
export const TERMS_SAVE_AND_MAKE_IDLE: TermsSaveAndMakeState = {
  status: "idle",
};

/** The state the action's save leaves: `undefined` where it was written and
 * opened again, so the update is made next. */
export function termsSaveAndMakeAfterSave(
  save: ConfigurationSaveState,
): TermsSaveAndMakeState | undefined {
  if (save.status === "saved" && save.reopenRefusal === undefined)
    return undefined;
  if (save.status === "saved" || save.status === "failed")
    return { status: "not-saved", save };
  return TERMS_SAVE_AND_MAKE_IDLE;
}

/** What the warning says of a save that did not lead to an update:
 * `savesOwnSettings` for an sftp or filedrop configuration. */
export function termsSaveNotSavedLine(
  save: TermsSaveNotSaved,
  savesOwnSettings: boolean,
): string {
  return save.status === "saved"
    ? [
        configurationSavedLine(save, savesOwnSettings),
        ...configurationSaveWarnings(save.warnings),
      ].join(" ")
    : configurationNotSavedLine(save);
}

/** Whether opening the configuration again is the way on after `save`. */
export function termsSaveReopens(save: TermsSaveNotSaved): boolean {
  return save.status === "saved" || save.reopens === true;
}

/** What the review step says beside the action. */
export const TERMS_UPDATE_OFFER_TEXT =
  "If you changed the terms in alcove.yaml, make a terms update and send it " +
  "to your partner before you start.";

/** How the review step names the working folder, where the operator keeps
 * `alcove.yaml` and a terms update file: the input folder can be another
 * mount. */
export const TERMS_UPDATE_FOLDER_PHRASE = "the folder that holds alcove.yaml";

/** The next step beside a made update, naming the file it was saved to
 * where it was. */
export function termsUpdateNextStep(file: TermsUpdateFileAnswer): string {
  return file.written
    ? `Send ${file.name}, or all of this text, to your partner unchanged. ` +
        `In the console they choose the file in ${TERMS_UPDATE_FOLDER_PHRASE}. ` +
        "In the web app they paste the text on their exchange's page. Or " +
        "they apply it on the command line. " +
        partnerCommandsSentence(partnerTermsApplyCommands(`@${file.name}`))
    : "Send all of this text to your partner, unchanged. In the console " +
        "they paste it on the review step. In the web app they paste it on " +
        "their exchange's page. Or they save it to a file and apply it on " +
        "the command line. " +
        partnerCommandsSentence(partnerTermsApplyCommands("@<file>"));
}

/** The line beside a made update on the file it was saved to, or that it
 * was not, whose reason the command's warning gives; undefined for any
 * other outcome. */
export function termsUpdateFileLine(
  outcome: ShownTermsUpdateOutcome,
): { message: string; written: boolean } | undefined {
  if (outcome.kind !== "made") return undefined;
  const { file } = outcome;
  return file.written
    ? {
        message: `The update was saved as ${file.name} in ${TERMS_UPDATE_FOLDER_PHRASE}.`,
        written: true,
      }
    : {
        message:
          "The update could not be saved to a file. Copy the text below " +
          "instead; the warning under it says why.",
        written: false,
      };
}

const TERMS_UPDATE_REFUSED_LEAD =
  "The command line did not make the terms update.";

const TERMS_UPDATE_REFUSED_NEXT_STEP =
  "Fix what it names in alcove.yaml or .alcove.key, open alcove.yaml again, " +
  "then make the update again.";

/** What the review step says when nothing ran, by why. */
export const TERMS_UPDATE_NOT_MADE_TEXT = {
  "configuration-changed":
    "alcove.yaml changed after you opened it, so no update was made. " +
    `Choose "${REOPEN_CONFIGURATION_LABEL}" to make the update from the file as it ` +
    "is now.",
  "may-hold-another-file":
    "These steps may not show what alcove.yaml holds, so no update was made. " +
    `Choose "${REOPEN_CONFIGURATION_LABEL}" to read it again.`,
  "exchange-running":
    "An exchange is using this folder's files. Make the update after it ends.",
  busy: "The console is still changing alcove.yaml. Try again in a moment.",
  error: "The terms update could not be made. Try again.",
} as const;

/**
 * Whether the review step offers to make a terms update: a configuration is
 * open, its key file is usable, and the steps hold its terms unchanged, so
 * the update states what the file does.
 */
export function termsUpdateOffered(
  state: MountedConfigurationState,
  { termsEdited }: { termsEdited: boolean },
): boolean {
  return (
    state.status === "opened" &&
    keyFileFault(state) === undefined &&
    !termsEdited
  );
}

/** The line beside the action where the steps may not hold the file's
 * terms. */
export const TERMS_UPDATE_FILE_TERMS_NOTE =
  "The update uses the terms in alcove.yaml, not those on these steps.";

/** {@link TERMS_UPDATE_FILE_TERMS_NOTE} where the steps hold the file's terms
 * only in part (`termsPlacedInPart`); undefined otherwise. */
export function termsUpdateFileTermsNote(
  state: MountedConfigurationState,
): string | undefined {
  return termsPlacedInPart(state) ? TERMS_UPDATE_FILE_TERMS_NOTE : undefined;
}

const TERMS_UPDATE_WARNED_LEAD =
  "The command line warned while making the update.";

/** The notice beside a made update the CLI warned about, its own warning
 * escaped here; undefined where it gave none. */
export function termsUpdateWarningNotice(
  outcome: ShownTermsUpdateOutcome,
): string | undefined {
  return outcome.kind === "made" && outcome.cliWarning !== undefined
    ? `${TERMS_UPDATE_WARNED_LEAD} ${cliMessageSentence(outcome.cliWarning)}`
    : undefined;
}

const TERMS_APPLY_WARNED_LEAD =
  "The command line warned while applying the update.";

/** The notice beside an applied change the CLI warned about, for a pasted
 * update or a run's proposal, its own warning escaped here; undefined where
 * it gave none. */
export function termsApplyWarningNotice(
  outcome: ShownTermsApplyOutcome | TermsProposalApplyOutcome,
): string | undefined {
  return outcome.kind === "applied" && outcome.cliWarning !== undefined
    ? `${TERMS_APPLY_WARNED_LEAD} ${cliMessageSentence(outcome.cliWarning)}`
    : undefined;
}

const TERMS_PREVIEW_WARNED_LEAD =
  "The command line warned while checking the update.";

/** The notice beside a listed preview the CLI warned about, its own warning
 * escaped here; undefined where it gave none. */
export function termsPreviewWarningNotice(
  outcome: TermsPreviewOutcome,
): string | undefined {
  return outcome.kind === "preview" && outcome.cliWarning !== undefined
    ? `${TERMS_PREVIEW_WARNED_LEAD} ${cliMessageSentence(outcome.cliWarning)}`
    : undefined;
}

/** The outcomes of an apply the review step shows beside Apply, as
 * {@link ShownTermsUpdateOutcome} is for a made update. */
export type ShownTermsApplyOutcome =
  | Exclude<TermsApplyOutcome, { kind: "unconfirmed" | "applied" }>
  | (Extract<TermsApplyOutcome, { kind: "applied" }> & {
      /** The read after the apply left the steps behind the file. */
      stepsBehindFile?: boolean;
    });

/** Where applying a terms update the operator pasted stands. */
export type ConsoleTermsApplyState =
  | { status: "idle" }
  | { status: "applying" }
  | { status: "done"; outcome: ShownTermsApplyOutcome };

/** The state before any update is applied. */
export const CONSOLE_TERMS_APPLY_IDLE: ConsoleTermsApplyState = {
  status: "idle",
};

/** What the review step says above the file chooser and the paste field. */
export const TERMS_APPLY_OFFER_TEXT =
  "If your partner sent you a terms update, choose its file or paste it to " +
  "see what it changes in alcove.yaml, then apply it before you start.";

/** The label of the paste field. */
export const TERMS_APPLY_INPUT_LABEL = "Terms update from your partner";

/** The label of the file chooser. */
export const TERMS_UPDATE_FILE_LABEL = "Terms update file from your partner";

/** What the file chooser says under its label. */
export const TERMS_UPDATE_FILE_HINT =
  `The files in ${TERMS_UPDATE_FOLDER_PHRASE}. Save the file your partner ` +
  "sent there, then refresh. Folders and dot-prefixed files are not listed.";

/** The line between the file chooser and the paste field. */
export const TERMS_UPDATE_SOURCE_OR = "or";

/** The label of the action that chooses a listed file, by its shown name. */
export const termsUpdateFileUseLabel = workingFolderFileUseLabel;

/** What the file chooser shows for each listing that offers no file: a
 * title and what to do. */
export const TERMS_UPDATE_FILE_LISTING_TEXT = {
  loading: `Loading the files in ${TERMS_UPDATE_FOLDER_PHRASE}...`,
  disabled: `list ${TERMS_UPDATE_FOLDER_PHRASE}`,
  error: {
    title: `Could not list ${TERMS_UPDATE_FOLDER_PHRASE}`,
    body:
      "The console did not return a list of files. Refresh to try again, or " +
      "paste the update below.",
  },
  unreadable: {
    title: `Could not read ${TERMS_UPDATE_FOLDER_PHRASE}`,
    body:
      "Check that it is there and that the console has permission to read " +
      "it, then refresh. Or paste the update below.",
  },
  empty: {
    title: `No files in ${TERMS_UPDATE_FOLDER_PHRASE}`,
    body:
      `Save the file your partner sent in ${TERMS_UPDATE_FOLDER_PHRASE}, ` +
      "then refresh. Or paste the update below.",
  },
} as const;

/** Everything the terms update file chooser says. */
export const TERMS_UPDATE_FILE_CHOOSER_TEXT: WorkingFolderFileChooserText = {
  label: TERMS_UPDATE_FILE_LABEL,
  hint: TERMS_UPDATE_FILE_HINT,
  folderPhrase: TERMS_UPDATE_FOLDER_PHRASE,
  listing: TERMS_UPDATE_FILE_LISTING_TEXT,
};

/** What the file chooser's status region announces once a listing
 * resolves. */
export function termsUpdateFileListingAnnouncement(
  listing: SecretsEntriesResult | "loading",
): string {
  return workingFolderFileListingAnnouncement(
    listing,
    TERMS_UPDATE_FILE_CHOOSER_TEXT,
  );
}

/**
 * A file chosen for a terms update: its `name`, and `choice`, which numbers
 * each choice and each refresh of the list, so choosing the same name again
 * reads the file again.
 */
export interface ChosenTermsUpdateFile {
  name: string;
  choice: number;
}

/** The update the review step checks: text the operator pasted, or a file
 * they chose ({@link ChosenTermsUpdateFile}). */
export type TermsUpdateIntake =
  | { kind: "pasted"; update: string }
  | ({ kind: "file" } & ChosenTermsUpdateFile);

/**
 * The update the review step would check: the file chosen, else the pasted
 * text where it is not blank, else none.
 */
export function termsUpdateSourceShown(
  chosenFile: ChosenTermsUpdateFile | undefined,
  pasted: string,
): TermsUpdateIntake | undefined {
  if (chosenFile !== undefined) return { kind: "file", ...chosenFile };
  return pasted.trim() === "" ? undefined : { kind: "pasted", update: pasted };
}

/** `intake` as the console's preview takes it: the text, or the file's
 * name. */
export function termsPreviewSourceOf(
  intake: TermsUpdateIntake,
): TermsUpdateSource {
  return intake.kind === "pasted"
    ? intake
    : { kind: "file", name: intake.name };
}

/** Whether `a` and `b` are the same update: the same choice of a file, or
 * the same text. */
export function sameTermsUpdateSource(
  a: TermsUpdateIntake,
  b: TermsUpdateIntake,
): boolean {
  if (a.kind === "file")
    return b.kind === "file" && a.name === b.name && a.choice === b.choice;
  return b.kind === "pasted" && a.update === b.update;
}

/** What the review step says where a chosen file was not checked, by
 * why. */
const TERMS_UPDATE_FILE_NOT_READ_TEXT = {
  "file-unavailable":
    `That file is no longer in ${TERMS_UPDATE_FOLDER_PHRASE}. Refresh the ` +
    "list and choose it again.",
  "file-unreadable":
    "The console cannot read that file. Check its permissions, or paste the " +
    "update instead.",
  "file-too-large":
    "That file is larger than a terms update can be, so it was not read. " +
    "Choose the file your partner sent, or paste the update instead.",
} as const;

/** What the review step says once the update was applied and the file
 * opened again. */
export const TERMS_APPLY_APPLIED_TEXT =
  "Your partner's terms were written to alcove.yaml and opened here. Review " +
  "them before you start the exchange.";

/** What it says where the steps did not take the file read after the
 * apply. */
export const TERMS_APPLY_APPLIED_NOT_SHOWN_TEXT =
  "Your partner's terms were written to alcove.yaml. These steps do not show " +
  `them until you choose "${REOPEN_CONFIGURATION_LABEL}".`;

/** What it says where the file was not opened again, since the console did not
 * confirm another write of it. */
export const TERMS_APPLY_APPLIED_UNOPENED_TEXT =
  "Your partner's terms were written to alcove.yaml. " +
  `Choose "${REOPEN_CONFIGURATION_LABEL}" to review them before you start the ` +
  "exchange.";

const TERMS_APPLY_REFUSED_LEAD =
  "The command line did not apply the terms update.";

/** What the review step says when nothing was applied, by why. */
export const TERMS_APPLY_NOT_APPLIED_TEXT = {
  "configuration-changed":
    "alcove.yaml changed after you opened it, so the update was not " +
    `applied. Choose "${REOPEN_CONFIGURATION_LABEL}", then apply the update.`,
  "preview-changed":
    "alcove.yaml changed after the update's changes were listed, so the " +
    "update was checked again and not applied. Review the changes listed " +
    "above, then apply it.",
  "exchange-running":
    "An exchange is using this folder's files. Apply the update after it ends.",
  busy: TERMS_UPDATE_NOT_MADE_TEXT.busy,
  error: "The terms update could not be applied. Try again.",
} as const;

/** The line a finished apply shows, the CLI's own message escaped here.
 * `writeUnconfirmed` where the console did not confirm another write. */
export function termsApplyStatusLine(
  outcome: ShownTermsApplyOutcome,
  writeUnconfirmed = false,
): string {
  switch (outcome.kind) {
    case "applied":
      if (writeUnconfirmed) return TERMS_APPLY_APPLIED_UNOPENED_TEXT;
      return outcome.stepsBehindFile
        ? TERMS_APPLY_APPLIED_NOT_SHOWN_TEXT
        : TERMS_APPLY_APPLIED_TEXT;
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
 * The preview the page holds: what the console answered for `source`
 * against the configuration open in `generation`. A listed `outcome` states
 * the exact text the console checked, the only text Apply sends.
 */
export interface HeldTermsPreview {
  source: TermsUpdateIntake;
  generation: number;
  outcome: TermsPreviewOutcome;
}

/**
 * The preview shown for an update with the configuration of `generation`
 * open: `held`'s outcome where it is for that update and that configuration,
 * `checking` where an update is given and no such answer has arrived, and
 * `empty` where none is. Any other pair shows no preview, so editing the
 * text, choosing a file, the same one included, closing the configuration,
 * or opening it again drops the list.
 */
export type ShownTermsPreview =
  | { status: "empty" }
  | { status: "checking" }
  | { status: "done"; outcome: TermsPreviewOutcome };

/** The preview shown for `source` and `generation`
 * ({@link ShownTermsPreview}). */
export function shownTermsPreview(
  held: HeldTermsPreview | undefined,
  source: TermsUpdateIntake | undefined,
  generation: number,
): ShownTermsPreview {
  if (source === undefined) return { status: "empty" };
  return held !== undefined &&
    sameTermsUpdateSource(held.source, source) &&
    held.generation === generation
    ? { status: "done", outcome: held.outcome }
    : { status: "checking" };
}

/** How long the review step waits after the pasted text last changed before
 * it asks what the text would change, so typing asks once. */
export const TERMS_PREVIEW_DELAY_MS = 250;

/** What Apply sends: the text the preview shown checked and the digest of
 * the list it shows, where it lists the update's changes; undefined
 * otherwise. */
export function termsApplyUpdate(
  preview: ShownTermsPreview,
): JobTermsApplyRequest | undefined {
  return preview.status === "done" && preview.outcome.kind === "preview"
    ? {
        update: preview.outcome.update,
        previewDigest: preview.outcome.previewDigest,
      }
    : undefined;
}

/** Whether Apply is offered: the preview shown lists the update's changes
 * ({@link termsApplyUpdate}). */
export function termsApplyOffered(preview: ShownTermsPreview): boolean {
  return termsApplyUpdate(preview) !== undefined;
}

/** Why Apply is withheld for `preview`, shown beside it; undefined where it
 * is offered. */
export function termsApplyWithheldReason(
  preview: ShownTermsPreview,
): string | undefined {
  if (termsApplyOffered(preview)) return undefined;
  if (preview.status === "empty")
    return "Choose a file or paste an update first. Apply is available once its changes are listed.";
  if (preview.status === "checking")
    return "Apply is available once the changes are listed.";
  return "Apply is available once a check of the update lists its changes.";
}

/** What the review step says over the list of an update's changes. */
export const TERMS_PREVIEW_LEAD =
  "Applying this update makes these changes to alcove.yaml:";

/** What the review step says while it asks what an update changes. */
export const TERMS_PREVIEW_CHECKING_TEXT =
  "Checking what this update changes in alcove.yaml.";

/** The label of the action that asks again what an update changes. */
export const TERMS_PREVIEW_RETRY_LABEL = "Check update again";

const TERMS_PREVIEW_REFUSED_LEAD =
  "The command line refused the terms update, so it cannot be applied " +
  "until you fix what it names and check again.";

/** What the review step says when no list of changes came back, by why. */
export const TERMS_PREVIEW_NOT_LISTED_TEXT = {
  "configuration-changed":
    "alcove.yaml changed after you opened it. " +
    `Choose "${REOPEN_CONFIGURATION_LABEL}" to see what the update changes.`,
  "exchange-running":
    "An exchange is using this folder's files. Check the update again after " +
    "it ends.",
  busy: "The console is changing alcove.yaml. Check the update again in a moment.",
  error: "The console could not check the terms update. Check it again.",
  ...TERMS_UPDATE_FILE_NOT_READ_TEXT,
} as const;

/** What the review step's status region says for `preview`: that it is
 * checking, or the lead over the list once the list has arrived; empty
 * otherwise. */
export function termsPreviewAnnouncement(preview: ShownTermsPreview): string {
  if (preview.status === "checking") return TERMS_PREVIEW_CHECKING_TEXT;
  return preview.status === "done" && preview.outcome.kind === "preview"
    ? TERMS_PREVIEW_LEAD
    : "";
}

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
  outcome: ShownTermsUpdateOutcome,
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

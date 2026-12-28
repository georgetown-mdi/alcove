import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";
import { reviewValidation } from "@psi/inviterModel";
import { withRequiredRetain } from "@exchange/exchangeFilesModel";

import {
  changedOwnSettings,
  ownChoiceFields,
  ownSettings,
  ownSettingsHeld,
} from "./configurationHandBack";
import { openedChannel, openedSftpServer } from "./mountedConfiguration";
import { editedSftpServer } from "./sftpConnectionForm";
import { usesSeparateFolders } from "./sftpConnectionChoice";

import type {
  ConsoleInviterScreenState,
  OpenedTermsStanding,
} from "./consoleInviterScreenModel";
import type { OwnSettings, OwnSettingsDrafts } from "./configurationHandBack";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

/** The own settings the steps hold for the open configuration, and what they
 * are read with. */
export interface OpenedStepsSettings {
  /** The terms the own-column and matched-key choices are narrowed to: the
   * file's while they stand, otherwise the steps'. Undefined where the steps
   * build none. */
  settingsTerms: LinkageTerms | undefined;
  /** The server an opened sftp file names, and the same with the change made
   * to it on the steps. */
  openedServer: ReturnType<typeof openedSftpServer>;
  shownOpenedServer: ReturnType<typeof openedSftpServer>;
  /** Undefined while no configuration is open. */
  drafts: OwnSettingsDrafts | undefined;
}

/** The {@link OpenedStepsSettings} of the configuration open in `state`, whose
 * terms stand as `standing`. */
export function openedStepsSettings(
  state: ConsoleInviterScreenState,
  standing: OpenedTermsStanding | undefined,
): OpenedStepsSettings {
  const { editor, mountedConfiguration, openedSftpEdit } = state;
  const settingsTerms =
    editor === undefined
      ? undefined
      : (standing?.terms.linkageTerms ?? reviewValidation(editor).terms);
  const choices =
    editor === undefined
      ? undefined
      : ownChoiceFields({
          draft: editor.draft,
          sendsTerms: true,
          stepsTerms: settingsTerms,
          fileTerms: undefined,
        });
  const openedServer = openedSftpServer(mountedConfiguration);
  const shownOpenedServer =
    openedServer !== undefined && openedSftpEdit !== undefined
      ? editedSftpServer(openedServer, openedSftpEdit)
      : openedServer;
  const channel = openedChannel(mountedConfiguration);
  const delimiter = resolveCsvDelimiter(state.delimiterChoice);
  return {
    settingsTerms,
    openedServer,
    shownOpenedServer,
    drafts:
      channel === undefined
        ? undefined
        : {
            channel,
            connectionTuning: state.connectionTuning,
            exchangeFiles: withRequiredRetain(
              state.exchangeFiles,
              usesSeparateFolders(shownOpenedServer),
            ),
            csvDelimiter: delimiter.ok ? delimiter.delimiter : undefined,
            includeOwnColumns: choices?.includeOwnColumns,
            includeMatchingKey: choices?.includeMatchingKey,
            allowedBlankColumns:
              editor === undefined
                ? state.openedOwnSettings?.allowedBlankColumns
                : editor.draft.allowedBlankColumns,
            receipts: state.receipts,
          },
  };
}

/** What of the steps the open configuration's file does not hold. */
export interface UnsavedSteps {
  /** The terms, column roles and cleaning, which a start writes and a save on
   * its own does not. */
  terms: boolean;
  /** Any of the own settings or the SFTP connection, which each writes. */
  settings: boolean;
}

/** The own settings narrowed to the terms, so compared with the file's only
 * while the steps hold the file's terms. */
const NARROWED_TO_TERMS: ReadonlySet<string> = new Set([
  "includeOwnColumns",
  "includeMatchingKey",
] satisfies Array<keyof OwnSettings>);

/**
 * What the steps of `state` hold that the open configuration's file does not
 * ({@link UnsavedSteps}), as reading the file again would drop it. The terms
 * are the file's exactly while `standing` says they stand, which is also what
 * a start goes by to write them. A run made from the steps seals their terms
 * and choices, which it saved, and a read changes none of them.
 */
export function unsavedSteps(
  state: ConsoleInviterScreenState,
  standing: OpenedTermsStanding | undefined,
  { drafts }: Pick<OpenedStepsSettings, "drafts">,
): UnsavedSteps {
  const { acquired, editor, loadedTermsFile, openedOwnSettings } = state;
  const sealed = editor?.sealed === true;
  const termsHeld =
    loadedTermsFile !== undefined && loadedTermsFile === acquired;
  const comparesChoices = !sealed && standing !== undefined;
  return {
    terms: !sealed && termsHeld && standing === undefined,
    settings:
      state.openedSftpEdit !== undefined ||
      (drafts !== undefined &&
        openedOwnSettings !== undefined &&
        (!resolveCsvDelimiter(state.delimiterChoice).ok ||
          ownSettingsHeld(drafts) ||
          Object.keys(
            changedOwnSettings(openedOwnSettings, ownSettings(drafts)),
          ).some((name) => comparesChoices || !NARROWED_TO_TERMS.has(name)))),
  };
}

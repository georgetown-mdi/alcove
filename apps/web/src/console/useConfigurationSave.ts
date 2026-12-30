import { useEffect, useMemo, useState } from "react";

import { buildAdvancedInvite } from "@psi/authoring/advancedInvite";
import { reviewValidation } from "@psi/inviterModel";

import {
  saveOpenedConfiguration,
  saveOpenedConfigurationSettings,
} from "@psi/jobClient/mountedConfigClient";
import { CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE } from "@alcove/console-job-api/intentSchemas";

import {
  configurationHandBack,
  handBackWithoutTerms,
  ownChoiceFields,
  ownSettings,
  ownSettingsHeld,
  ownSettingsSave,
} from "./configurationHandBack";
import {
  configurationRewritten,
  configurationSaveShown,
  configurationSaveState,
  openedChannel,
  opensInPlace,
  runWithheldReason,
  saveDropsCredentials,
  unsuppliedCredentialWithheldReason,
  withSavedConnection,
} from "./mountedConfiguration";
import { openedStepsSettings, unsavedSteps } from "./unsavedSteps";
import { openedServerChange } from "./sftpConnectionForm";
import { openedTermsSaved } from "./consoleInviterScreenModel";

import type {
  ConfigurationSaveState,
  ConfigurationWrite,
} from "./mountedConfiguration";
import type { ConfigurationTerms, OwnSettings } from "./configurationHandBack";
import type {
  ConsoleInviterScreenAction,
  ConsoleInviterScreenState,
} from "./consoleInviterScreenModel";
import type { ConfigurationHandBackAnswer } from "@psi/jobClient/mountedConfigClient";
import type { Dispatch } from "react";
import type { InviterEditor } from "@psi/inviterEditor";
import type { JobOpenedRelayEdit } from "@alcove/console-job-api/signalingServer";
import type { OpenedRelay } from "./useOpenedRelay";
import type { OpenedStepsSettings } from "./unsavedSteps";
import type { OpenedTerms } from "./useOpenedTerms";
import type { OtherSettingValues } from "@alcove/console-job-api/otherSettings";
import type { OtherSettings } from "./useOtherSettings";

/** What each action that writes the opened configuration's file reads and
 * reports. */
export interface ConfigurationWrites {
  /** The generation of the open configuration now, for an answer that arrives
   * after a render. */
  generationNow: () => number;
  /** Whether a write is not confirmed now, which refuses every other. */
  unconfirmedNow: () => boolean;
  /** The answer did not say whether `write` was made. */
  onUnconfirmed: (write: ConfigurationWrite) => void;
  /** The console wrote the file, which the page does not read again. */
  onRewritten: () => void;
  /** A save the console wrote dropped a credential it held for the run. */
  onCredentialsDropped: () => void;
  /** The opening of the configuration now, which a write leaves as it is. */
  openingNow: () => number;
  /** The console wrote the file for an earlier opening, so a file open now is
   * read again. */
  onRewrittenSinceOpened: () => void;
  /** Whether the console may hold another file as the open one than the steps
   * show, so that its own check of a write would not find the change. */
  stepsBehindFile: () => boolean;
}

/** A save of the opened configuration sent: what the review step shows of
 * it, and the steps' terms it took as the file's, where it took any. */
export interface WrittenSave {
  save: ConfigurationSaveState;
  termsTaken: string | undefined;
  /** Why no run may start after the save: it changed the SFTP server, and the
   * credential the console held for this run was for the one before. */
  credentialMissing?: string;
  /** The file it wrote names a shared folder that is or holds the working
   * folder, as the console opened it again. */
  sharedFolderHoldsWorkingFolder?: true;
}

/** One save as the opened channel takes it. */
interface SaveRequest {
  send: (others: {
    otherSettings?: OtherSettingValues;
    relay?: JobOpenedRelayEdit;
  }) => Promise<ConfigurationHandBackAnswer>;
  /** Whether it sends the terms. */
  sendsTerms: boolean;
  /** What the terms it writes leave the steps compared against. */
  savedTerms: ReturnType<typeof openedTermsSaved>;
  /** The own settings it writes. */
  ownSettings: OwnSettings | undefined;
  /** Whether the console drops a credential held for the run once it is
   * written. */
  dropsCredentials: boolean;
}

/** Saving the open configuration's settings back into its file. */
export interface ConfigurationSave {
  /** Where a save on its own stands, as the steps are now. */
  shown: ConfigurationSaveState;
  saving: boolean;
  /** Whether a save on its own is offered. */
  offered: boolean;
  /** Whether a save writes an sftp or filedrop configuration's own
   * settings. */
  savesOwnSettings: boolean;
  /** Whether the own settings hold a value a save cannot write. */
  ownSettingsHeld: boolean;
  /** Whether the steps hold settings that can be sent. */
  sendable: boolean;
  /** Whether the steps hold terms, column roles or cleaning the file does
   * not, which a save on its own leaves out. */
  unsavedTerms: boolean;
  /** Whether they hold any other setting the file does not. */
  unsavedSettings: boolean;
  /** The server an opened sftp file names, and the same with the change made
   * to it here. */
  openedServer: OpenedStepsSettings["openedServer"];
  shownOpenedServer: OpenedStepsSettings["shownOpenedServer"];
  /** Save on its own, without the terms. */
  saveSettings: () => Promise<void>;
  write: (options: { savesTerms: boolean }) => Promise<WrittenSave | undefined>;
  show: (save: ConfigurationSaveState) => void;
  /** Show no save. */
  clear: () => void;
}

/**
 * The settings the steps edit of the configuration open in `state`, and the
 * one writer of them ({@link ConfigurationSave.write}). The console saves a
 * webrtc configuration as the hand-back the steps build, and an sftp or
 * filedrop one as the changes to its own settings.
 */
export function useConfigurationSave({
  state,
  dispatch,
  csvDelimiter,
  terms,
  otherSettings,
  relay,
  writes,
}: {
  state: ConsoleInviterScreenState;
  dispatch: Dispatch<ConsoleInviterScreenAction>;
  csvDelimiter: string | undefined;
  terms: OpenedTerms;
  otherSettings: OtherSettings;
  relay: OpenedRelay;
  writes: ConfigurationWrites;
}): ConfigurationSave {
  const {
    editor,
    loadedConfiguration,
    loadedSftpForm,
    mountedConfiguration,
    openedOwnSettings,
    openedSftpEdit,
    receipts,
  } = state;
  const channel = openedChannel(mountedConfiguration);
  const standingTerms = terms.standing?.terms;

  // Where saving the opened configuration back to the folder stands. Cleared
  // when a configuration is opened or closed, since a save names the file
  // that was open.
  const [save, setSave] = useState<ConfigurationSaveState>({ status: "idle" });
  useEffect(() => {
    setSave({ status: "idle" });
  }, [mountedConfiguration.status]);

  // The hand-back the steps hold now, where the opened configuration is a
  // webrtc one, which the console saves before it runs it in place, or saves
  // back where its run is withheld: what a save sends, and what a written
  // save is compared against to say whether it still holds. An sftp or
  // filedrop one is saved through its own settings instead.
  const saveBackOffered = runWithheldReason(mountedConfiguration) !== undefined;
  const handsBackInPlace =
    opensInPlace(mountedConfiguration) && channel === "webrtc";
  const currentHandBack = useMemo(() => {
    if (!handsBackInPlace || editor === undefined) return undefined;
    if (standingTerms === undefined && !reviewValidation(editor).canGenerate)
      return undefined;
    return configurationHandBack({
      editor,
      ...(standingTerms !== undefined ? { terms: standingTerms } : {}),
      csvDelimiter,
      receipts,
    });
  }, [handsBackInPlace, editor, standingTerms, csvDelimiter, receipts]);

  // An opened sftp or filedrop configuration's own Save writes the steps' own
  // settings into the file. Starting a run of one, which runs the file in
  // place, saves them first, terms included where they changed. A save waits
  // for terms the review step can build, which the two choices narrowed to
  // the terms are read against.
  const openedSettings = openedStepsSettings(state, terms.standing);
  const {
    settingsTerms,
    openedServer,
    shownOpenedServer,
    drafts: openedDrafts,
  } = openedSettings;
  const ownSettingsDrafts =
    editor !== undefined && channel !== "webrtc" ? openedDrafts : undefined;
  const ownSettingsSaveHeld =
    (openedDrafts !== undefined && ownSettingsHeld(openedDrafts)) ||
    (ownSettingsDrafts !== undefined && settingsTerms === undefined);

  // The settings the steps hold, which a written save is compared against to
  // say whether it still holds, with each edit held apart from them that no
  // save has written.
  const stepsSettings =
    ownSettingsDrafts !== undefined
      ? ownSettings(ownSettingsDrafts)
      : currentHandBack;
  const unsavedEdits = {
    ...(openedSftpEdit !== undefined ? { connectionEdited: true } : {}),
    ...(otherSettings.toSave === undefined
      ? {}
      : { otherSettingsEdited: true }),
    ...(relay.edited ? { relayEdited: true } : {}),
  };
  const currentSettings = stepsSettings && {
    ...stepsSettings,
    ...unsavedEdits,
  };

  // The terms a save writes into the opened configuration, where it is made to
  // write them (`savesTerms`): the steps' where the operator changed a term, a
  // column role or a cleaning step, and the file's own under the name typed
  // where only that differs. `saved` is what the first leaves the steps
  // compared against.
  function termsToSave(
    session: InviterEditor,
    savesTerms: boolean,
  ): {
    terms?: ConfigurationTerms;
    saved?: ReturnType<typeof openedTermsSaved>;
  } {
    if (!savesTerms) return {};
    if (terms.standing !== undefined)
      return terms.standing.renamed ? { terms: terms.standing.terms } : {};
    if (!terms.fileHeld) return {};
    const built = buildAdvancedInvite(session.draft);
    return { terms: built, saved: openedTermsSaved(session, built) };
  }

  function handBackRequest(savesTerms: boolean): SaveRequest | undefined {
    if (currentHandBack === undefined || editor === undefined) return undefined;
    const { terms: sentTerms, saved } = termsToSave(editor, savesTerms);
    const handBack =
      sentTerms !== undefined
        ? { ...currentHandBack, ...sentTerms }
        : handBackWithoutTerms(
            currentHandBack,
            ownChoiceFields({
              draft: editor.draft,
              sendsTerms: false,
              stepsTerms: currentHandBack.linkageTerms,
              fileTerms: loadedConfiguration?.linkageTerms,
            }),
          );
    return {
      send: (others) => saveOpenedConfiguration({ ...handBack, ...others }),
      sendsTerms: sentTerms !== undefined,
      savedTerms: saved,
      ownSettings:
        openedDrafts === undefined
          ? undefined
          : ownSettings({
              ...openedDrafts,
              includeOwnColumns: handBack.includeOwnColumns,
              includeMatchingKey: handBack.includeMatchingKey,
            }),
      dropsCredentials: false,
    };
  }

  function ownSettingsRequest(savesTerms: boolean): SaveRequest | undefined {
    if (
      openedOwnSettings === undefined ||
      ownSettingsDrafts === undefined ||
      editor === undefined ||
      settingsTerms === undefined
    )
      return undefined;
    const { terms: sentTerms, saved } = termsToSave(editor, savesTerms);
    const choices = ownChoiceFields({
      draft: editor.draft,
      sendsTerms: sentTerms !== undefined,
      stepsTerms: settingsTerms,
      fileTerms: loadedConfiguration?.linkageTerms,
    });
    if (choices === undefined) return undefined;
    const sent = ownSettings({
      ...ownSettingsDrafts,
      includeOwnColumns: choices.includeOwnColumns,
      includeMatchingKey: choices.includeMatchingKey,
    });
    const changes = ownSettingsSave(
      openedOwnSettings,
      sent,
      sentTerms,
      receipts,
      openedSftpEdit !== undefined && loadedSftpForm !== undefined
        ? openedServerChange(loadedSftpForm, openedSftpEdit)
        : undefined,
    );
    return {
      send: (others) =>
        saveOpenedConfigurationSettings({ ...changes, ...others }),
      sendsTerms: sentTerms !== undefined,
      savedTerms: saved,
      ownSettings: sent,
      dropsCredentials:
        openedSftpEdit !== undefined &&
        saveDropsCredentials(mountedConfiguration, openedSftpEdit),
    };
  }

  // Write the settings the steps hold into the opened configuration's file,
  // with any edit of the other settings and of the relays, and the terms
  // {@link termsToSave} gives. Undefined where nothing was sent. An answer
  // that arrives after the configuration was opened again or closed is no
  // state of the file open now, which is read again where the save wrote it.
  async function write({
    savesTerms,
  }: {
    savesTerms: boolean;
  }): Promise<WrittenSave | undefined> {
    if (writes.unconfirmedNow()) return undefined;
    if (writes.stepsBehindFile())
      return {
        save: {
          status: "failed",
          message: CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE,
          reopens: true,
        },
        termsTaken: undefined,
      };
    const request =
      ownSettingsDrafts !== undefined
        ? ownSettingsRequest(savesTerms)
        : handBackRequest(savesTerms);
    if (request === undefined || stepsSettings === undefined) return undefined;
    const generation = writes.generationNow();
    const opening = writes.openingNow();
    const others = otherSettings.toSave;
    const relaySent = relay.toSave;
    const answer = await request.send({
      ...(others !== undefined ? { otherSettings: others.values } : {}),
      ...(relaySent !== undefined ? { relay: relaySent } : {}),
    });
    if (answer.kind === "unavailable") {
      writes.onUnconfirmed("save");
      return { save: { status: "idle" }, termsTaken: undefined };
    }
    if (opening !== writes.openingNow()) {
      if (configurationRewritten(answer)) {
        writes.onRewritten();
        writes.onRewrittenSinceOpened();
      }
      return { save: { status: "idle" }, termsTaken: undefined };
    }
    if (request.dropsCredentials && configurationRewritten(answer))
      writes.onCredentialsDropped();
    if (answer.kind === "written") {
      if (others !== undefined) otherSettings.onSaved(others);
      if (relaySent !== undefined) relay.onSaved(relaySent);
      // What the page shows of the file as the console opened it again.
      if (answer.reopened !== undefined) {
        relay.reset();
        dispatch({
          type: "opened-configuration-reopened",
          answer: answer.reopened,
        });
      }
    }
    const credentialMissing =
      answer.kind === "written" && request.ownSettings !== undefined
        ? ownSettingsWritten(request.ownSettings, answer.connection)
        : undefined;
    return {
      save: configurationSaveState(answer, stepsSettings, request.sendsTerms),
      termsTaken: afterWrite(answer, request.savedTerms, generation),
      ...(credentialMissing !== undefined ? { credentialMissing } : {}),
      ...(answer.kind === "written" &&
      answer.reopened?.sharedFolderHoldsWorkingFolder === true
        ? { sharedFolderHoldsWorkingFolder: true as const }
        : {}),
    };
  }

  // Hold the own settings a save wrote as the file's. Answers why no run may
  // start over the connection it wrote, where one may not.
  function ownSettingsWritten(
    settings: OwnSettings,
    connection: Extract<
      ConfigurationHandBackAnswer,
      { kind: "written" }
    >["connection"],
  ): string | undefined {
    dispatch({
      type: "opened-settings-saved",
      settings,
      ...(openedSftpEdit !== undefined ? { sftpEdit: openedSftpEdit } : {}),
      ...(connection !== undefined ? { connection } : {}),
    });
    return connection === undefined
      ? undefined
      : unsuppliedCredentialWithheldReason(
          withSavedConnection(mountedConfiguration, connection),
        );
  }

  // A save that wrote the file leaves it to a new check. A written save that
  // sent the terms, of a configuration still the one open when it was sent,
  // moves the terms the steps are compared against to those it wrote, which
  // the console opened again; the terms it took, where it did.
  function afterWrite(
    answer: ConfigurationHandBackAnswer,
    savedTerms: SaveRequest["savedTerms"],
    generation: number,
  ): string | undefined {
    const onTime = generation === writes.generationNow();
    if (configurationRewritten(answer)) writes.onRewritten();
    if (
      !onTime ||
      savedTerms === undefined ||
      answer.kind !== "written" ||
      answer.reopenRefusal !== undefined
    )
      return undefined;
    dispatch(savedTerms);
    return savedTerms.baseline;
  }

  async function saveSettings(): Promise<void> {
    const saving: ConfigurationSaveState = { status: "saving" };
    const opening = writes.openingNow();
    setSave(saving);
    const written = await write({ savesTerms: false });
    const late = opening !== writes.openingNow();
    setSave((held) =>
      late && held !== saving ? held : (written?.save ?? { status: "idle" }),
    );
  }

  const unsaved = unsavedSteps(state, terms.standing, openedSettings);
  const settingsUnsaved =
    unsaved.settings || Object.keys(unsavedEdits).length > 0;
  return {
    unsavedTerms: unsaved.terms,
    unsavedSettings: settingsUnsaved,
    shown: configurationSaveShown(save, currentSettings),
    saving: save.status === "saving",
    // A webrtc configuration's steps are saved at the start; a changed setting
    // can also be saved on its own, as its run, an enrollment before it, or a
    // terms update may need one.
    offered:
      saveBackOffered ||
      ownSettingsDrafts !== undefined ||
      (handsBackInPlace && (settingsUnsaved || save.status !== "idle")),
    savesOwnSettings: ownSettingsDrafts !== undefined,
    ownSettingsHeld: ownSettingsSaveHeld,
    sendable:
      ownSettingsDrafts !== undefined
        ? !ownSettingsSaveHeld
        : currentHandBack !== undefined,
    openedServer,
    shownOpenedServer,
    saveSettings,
    write,
    show: setSave,
    clear: () => setSave({ status: "idle" }),
  };
}

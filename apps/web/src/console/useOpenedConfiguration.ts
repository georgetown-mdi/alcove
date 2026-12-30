import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  editorFromCsv,
  editorWithAllowedBlankColumns,
  editorWithIncludeMatchingKey,
  editorWithIncludeOwnColumns,
} from "@psi/inviterEditor";

import {
  dropSuppliedCredentials,
  fetchMountedConfiguration,
} from "@psi/jobClient/mountedConfigClient";
import { fetchConfigurationCheck } from "@psi/jobClient/configurationCheckClient";
import { fetchSharedSigningKeys } from "@psi/jobClient/signingIdentityClient";

import { START_UNDER_WAY_HOLD } from "@psi/inviterModel";

import {
  CONFIGURATION_BUSY_HOLD,
  OPENED_SAVED_NOT_STARTED_TITLE,
  OPENED_SETTINGS_UNREADY,
  OPENED_SIGNALING_SERVER_UNREADABLE,
  UNCONFIRMED_WRITE_HOLD,
  UNSAVED_CHANGES_HOLD,
  applyOverUnsavedChangesHold,
  configurationNotReopenedReason,
  configurationNotSavedLine,
  fileNotOpenedLine,
  openedChannel,
  openedOwnRelay,
  openedSignalingServer,
  openedWebrtcEndpoint,
  opensInPlace,
  runWithheldReason,
  sharedFolderStop,
  termsNotSavedLine,
  termsPlacedInPart,
} from "./mountedConfiguration";
import { changesSharedFolder } from "./otherSettingsModel";
import { editorWithLoadedTerms } from "./loadedConfig";
import { unconfirmedWriteAlert } from "./consoleInviterScreenModel";
import { useConfigurationSave } from "./useConfigurationSave";
import { useOpenedRelay } from "./useOpenedRelay";
import { useOpenedTerms } from "./useOpenedTerms";
import { useOtherSettings } from "./useOtherSettings";
import { useTermsUpdate } from "./useTermsUpdate";
import { useWorkingFolderSettings } from "./useWorkingFolderSettings";

import type {
  ConfigurationSaveState,
  ConfigurationWrite,
} from "./mountedConfiguration";
import type {
  ConsoleCreateAlert,
  ConsoleInviterScreenAction,
  ConsoleInviterScreenState,
} from "./consoleInviterScreenModel";
import type { AskSharedSigningKeys } from "./SharedSigningKeyWarning";
import type { ConfigurationWrites } from "./useConfigurationSave";
import type { Dispatch } from "react";
import type { MountedConfigurationAnswer } from "@psi/jobClient/mountedConfigClient";
import type { SharedSigningKeysAnswer } from "@psi/jobClient/signingIdentityClient";
import type { TermsSaveAndMakeAction } from "./MountedConfigurationCard";
import type { Transport } from "@psi/transportChooser";

/** The review step's save of the open configuration on its own. */
export interface ConfigurationSaveAction {
  /** Where it stands. */
  state: ConfigurationSaveState;
  /** The save writes an sftp or filedrop configuration's own settings through
   * its settings save, which its saved copy states. */
  savesOwnSettings: boolean;
  /** What a written save adds after its saved line where the steps hold terms,
   * column roles or cleaning it left out of the file. */
  termsNotSaved: string | undefined;
  /** The save cannot be sent yet: the steps hold a setting it cannot write,
   * which its card reports as a problem, or a start, a stopped run's read, an
   * unconfirmed write or the edited-terms warning's own save holds it. */
  held: boolean;
  onSave: () => void;
  /** Open the configuration again, offered beside a save refused over a file
   * that changed since it was opened. */
  onReopen: () => void;
}

/** Takes a stopped run back to the steps: reads `alcove.yaml`, and where it
 * opens leaves the run for the steps, filled with what was read. Where it does
 * not, the run stays, and the answer is why, naming the control `label`. */
export type BackToEditing = (label: string) => Promise<string | undefined>;

/**
 * The `alcove.yaml` open in the create screen whose state is `state`: opening,
 * reading, checking and saving it, and its terms updates. It holds what
 * changes the file and a start of its run apart ({@link runStart}).
 */
export function useOpenedConfiguration({
  state,
  dispatch,
  csvDelimiter,
  editedTermsCheck,
}: {
  state: ConsoleInviterScreenState;
  dispatch: Dispatch<ConsoleInviterScreenAction>;
  csvDelimiter: string | undefined;
  /** The check of the steps' edited terms a save of them waits for, which shows
   * its own refusal; undefined where the steps hold no input to check them
   * against. */
  editedTermsCheck: () => (() => Promise<boolean>) | undefined;
}) {
  const {
    acquired,
    editor,
    loadedConfiguration,
    loadedTermsFile,
    minting,
    mountedConfiguration,
    name,
    openedOwnSettings,
    receipts,
    section,
  } = state;
  const channel = openedChannel(mountedConfiguration);
  const configurationOpened = mountedConfiguration.status === "opened";
  const openedRunsInPlace = opensInPlace(mountedConfiguration);

  // Each open and each close of the mounted configuration starts a generation,
  // and so does each answer that says the console wrote it and opened it
  // again: a written save, a made update and an applied one. What an action
  // on the opened configuration reached is shown only under the generation it
  // started in; the ref is the one an answer arriving later compares against.
  const generation = useRef(0);
  const [shownGeneration, setShownGeneration] = useState(0);
  function nextGeneration(): number {
    generation.current += 1;
    setShownGeneration(generation.current);
    return generation.current;
  }
  // Each read and each close starts an opening too, which a write the console
  // made does not: an answer asked for in an earlier opening says nothing of
  // the file open now.
  const opening = useRef(0);
  // A start runs the configuration it was chosen on, so it and whatever opens,
  // closes, or rewrites the configuration exclude each other: each is refused
  // while the other is under way. The refs decide, for a handler closed over an
  // earlier render; `minting` and `configurationBusy` hold the controls.
  const startUnderWay = useRef(false);
  const configurationActions = useRef(0);
  const [configurationBusy, setConfigurationBusy] = useState(false);
  async function changeConfiguration(
    action: () => Promise<unknown>,
  ): Promise<void> {
    if (startUnderWay.current) return;
    configurationActions.current += 1;
    setConfigurationBusy(true);
    try {
      await action();
    } finally {
      configurationActions.current -= 1;
      setConfigurationBusy(configurationActions.current > 0);
    }
  }
  // The start holds what changes the open configuration from the click until
  // the run begins or the start ends, whatever it awaits in between.
  async function runStart(start: () => Promise<void>): Promise<void> {
    if (
      startUnderWay.current ||
      configurationActions.current > 0 ||
      writeUnconfirmedNow.current
    )
      return;
    startUnderWay.current = true;
    dispatch({ type: "mint-started" });
    setStartSaveWarnings([]);
    try {
      await start();
    } finally {
      startKeyCheck.current = undefined;
      startUnderWay.current = false;
      dispatch({ type: "mint-finished" });
    }
  }
  // Another try of a stopped run runs the file again, so what holds a start
  // over a change to the file holds it too, and so do a start and a change on
  // the steps the file does not hold, which a start saves first.
  function retryRun(retry: () => void): void {
    if (
      !startUnderWay.current &&
      configurationActions.current === 0 &&
      !writeUnconfirmedNow.current &&
      !changesUnsaved
    )
      retry();
  }
  // What a stopped run's step writes into the file waits for a write that is
  // not confirmed, as every step's action does, and for a change on the steps
  // the file does not hold, which the read after it would drop.
  async function rewriteForRun(write: () => Promise<void>): Promise<void> {
    if (!writeUnconfirmedNow.current && !changesUnsaved)
      await changeConfiguration(write);
  }

  // The settings of an alcove.yaml in the working folder, which an invitation
  // made here takes in place of these steps', read each time the operator
  // reaches a step before the run, each time an open configuration's file is
  // opened or written, and when the tab regains focus. A read started on
  // return does not overlap one in flight, and keeps the held answer where it
  // fails.
  const workingFolderSettings = useWorkingFolderSettings(
    section !== "share",
    section,
    shownGeneration,
  );
  // The settings of the open configuration none of the steps' cards edit.
  const otherSettings = useOtherSettings(
    section === "review" && configurationOpened,
    channel,
    workingFolderSettings,
  );
  const otherSettingsBlocked = Object.keys(otherSettings.problems).length > 0;
  // The relays it names of its own, which the transport choice edits, except
  // while the file is saved or read, or a start does either: an edit is of the
  // relays shown, which the answer can change.
  const openedRelay = useOpenedRelay(
    openedOwnRelay(mountedConfiguration),
    minting || configurationBusy,
  );
  const openedRelayBlocked = openedRelay.problems !== undefined;

  // A write of the opened configuration whose answer did not say whether it
  // was made: until the operator opens the file again, no step's action writes
  // it or runs it. The ref is what a handler closed over an earlier render
  // reads: set as the answer arrives, so another answer in the same moment
  // finds it, and matched to the state after each render.
  const unconfirmedWrite = unconfirmedWriteAlert(state)?.unconfirmedWrite;
  const writeUnconfirmed = unconfirmedWrite !== undefined;
  const writeUnconfirmedNow = useRef(writeUnconfirmed);
  useEffect(() => {
    writeUnconfirmedNow.current = writeUnconfirmed;
  });
  // What the review step shows of the actions on the file goes with it, since
  // the file can hold something else.
  function holdUnconfirmedWrite(write: ConfigurationWrite): void {
    writeUnconfirmedNow.current = true;
    dispatch({ type: "configuration-write-unconfirmed", write });
    save.clear();
    setStartSaveWarnings([]);
    termsUpdate.clearOutcomes();
  }
  // Counts the saves that dropped a credential held for the run.
  const credentialDrops = useRef(0);
  const writes: ConfigurationWrites = {
    generationNow: () => generation.current,
    unconfirmedNow: () => writeUnconfirmedNow.current,
    onUnconfirmed: holdUnconfirmedWrite,
    onRewritten: () => {
      nextGeneration();
      dispatch({ type: "opened-configuration-rewritten" });
    },
    onCredentialsDropped: () => {
      credentialDrops.current += 1;
    },
    openingNow: () => opening.current,
    onRewrittenSinceOpened: readAfterRunWrite,
    stepsBehindFile: () => mayHoldOtherFile.current,
  };

  // Read the configuration again after the console wrote it, keeping any
  // credential held for the run that follows. The read answers here and the
  // reducer decides what it may change, the delimiter included.
  async function reread(): Promise<MountedConfigurationAnswer> {
    nextGeneration();
    return readConfiguration();
  }
  function startOpening(): number {
    opening.current += 1;
    otherSettings.reset();
    openedRelay.reset();
    dispatch({ type: "mounted-configuration-reading" });
    return opening.current;
  }
  // Every read's answer is taken here. The console opens the file it answers
  // a read with, so it may hold another than the steps show where they did not
  // take that file, or no answer came.
  const mayHoldOtherFile = useRef(false);
  function noteReadAnswer(
    answer: MountedConfigurationAnswer,
    stepsTakeIt: boolean,
  ): void {
    mayHoldOtherFile.current =
      answer.kind === "unavailable" ||
      (answer.kind === "opened" && !stepsTakeIt);
  }
  // Only the last read asked for fills the steps, and it reads again where
  // the console wrote the file meanwhile.
  async function readConfiguration(): Promise<MountedConfigurationAnswer> {
    const started = startOpening();
    for (;;) {
      const asked = generation.current;
      const answer = await fetchMountedConfiguration();
      if (started !== opening.current) return answer;
      if (asked !== generation.current) continue;
      dispatch({ type: "mounted-configuration-read", answer });
      noteReadAnswer(answer, !stepsSealed.current);
      return answer;
    }
  }
  function openConfiguration(): void {
    if (readingForRunNow.current) return;
    void changeConfiguration(async () => {
      await dropSuppliedCredentials();
      await reread();
    });
  }
  // The file as a run left it: the partner's changed terms were applied to it,
  // or a run was refused over it.
  function rereadConfiguration(): void {
    void changeConfiguration(reread);
  }
  // The reducer drops a read where a minted invitation has sealed the steps.
  const sealed = editor?.sealed === true;
  const stepsSealed = useRef(sealed);
  useEffect(() => {
    stepsSealed.current = sealed;
  });
  // While a stopped run's read is under way the controls of every other action
  // on the file are held, and no second read starts.
  const readingForRunNow = useRef(false);
  const [readingForRun, setReadingForRun] = useState(false);
  // `leave` runs in the same step as the steps are filled, so neither a start
  // nor a write comes between. `dropsCredentials` as `openConfiguration` drops
  // them, once the file opened.
  async function reopenLeavingRun({
    label,
    leave,
    dropsCredentials,
  }: {
    label: string;
    leave: () => void;
    dropsCredentials: boolean;
  }): ReturnType<BackToEditing> {
    if (readingForRunNow.current) return undefined;
    let notOpened: string | undefined;
    await changeConfiguration(async () => {
      readingForRunNow.current = true;
      setReadingForRun(true);
      try {
        for (;;) {
          const asked = generation.current;
          const answer = await fetchMountedConfiguration();
          if (answer.kind === "opened" && dropsCredentials)
            await dropSuppliedCredentials();
          if (asked !== generation.current) continue;
          if (answer.kind !== "opened") {
            noteReadAnswer(answer, false);
            notOpened = fileNotOpenedLine(answer, label);
            break;
          }
          leave();
          nextGeneration();
          startOpening();
          // The status reads as opened before and after this update, so the
          // outcomes a change of it drops are dropped here.
          save.clear();
          termsUpdate.clearOutcomes();
          dispatch({
            type: "mounted-configuration-read",
            answer: dropsCredentials
              ? { ...answer, suppliedCredentials: undefined }
              : answer,
          });
          noteReadAnswer(answer, true);
          break;
        }
      } finally {
        readingForRunNow.current = false;
        setReadingForRun(false);
      }
    });
    return notOpened;
  }
  // A run of the opened configuration in place may have changed its file,
  // recording a partner's pin, so the steps are read from the file again
  // and the next save is over the bytes the run left. After a write the
  // console did not confirm, that read waits for the operator to open it.
  function rereadAfterOwnRun(): void {
    if (openedRunsInPlace && !writeUnconfirmedNow.current)
      rereadConfiguration();
  }
  // A credential is given for the file open as it is sent. A later open,
  // close or save can drop it, and each read says which the console holds, so
  // an answer that arrives after a read, a close or such a save is ignored.
  function supplyCredential(): (supplied: Array<string>) => void {
    const started = opening.current;
    const drops = credentialDrops.current;
    return (supplied) => {
      if (started === opening.current && drops === credentialDrops.current)
        dispatch({ type: "opened-credentials-supplied", supplied });
    };
  }
  const mountedConfigurationStatus = useRef(mountedConfiguration.status);
  useEffect(() => {
    mountedConfigurationStatus.current = mountedConfiguration.status;
  }, [mountedConfiguration.status]);
  const configurationOpenNow = (): boolean =>
    mountedConfigurationStatus.current === "opened" ||
    mountedConfigurationStatus.current === "reading";
  // The console applied terms to alcove.yaml, or pinned another certificate in
  // it, for a run this page has left, or found on the file step, so an open
  // file is read again.
  function readAfterRunWrite(): void {
    if (configurationOpenNow() && !writeUnconfirmedNow.current)
      rereadConfiguration();
  }
  // For a run shown when this render's handlers were made: leaving it reads
  // the file, which moves the generation on.
  function readAfterLeftRunWrite(): void {
    if (shownGeneration !== generation.current) readAfterRunWrite();
  }

  const terms = useOpenedTerms(state);
  const save = useConfigurationSave({
    state,
    dispatch,
    csvDelimiter,
    terms,
    otherSettings,
    relay: openedRelay,
    writes,
  });
  const changesUnsaved =
    openedRunsInPlace && (save.unsavedTerms || save.unsavedSettings);
  // What the save a start of the opened configuration makes first warned of,
  // shown with the run, or on the review step where the start then failed.
  const [startSaveWarnings, setStartSaveWarnings] = useState<Array<string>>([]);

  // The open configuration's terms over the file the file step holds: the
  // import rebuilds each field's binding against the operator's own columns, so
  // it runs once the file is read and again for the next file read while the
  // configuration is open -- a draft seeded from a file's headers alone would
  // disclose a column the configuration states is kept back. The own-column
  // and matched-key choices and the columns that may be blank, as the file last
  // stated them, go on first, because the import reads them off the draft it
  // rebuilds from. The transport the file's channel selects goes on in
  // the reducer, which holds it.
  //
  // A layout effect, so that no start is offered before these terms are shown:
  // the render that takes in a read can also end the hold on the start.
  useLayoutEffect(() => {
    if (
      loadedConfiguration === undefined ||
      editor === undefined ||
      acquired === undefined ||
      loadedTermsFile === acquired
    )
      return;
    const applied = editorWithLoadedTerms(
      editorWithAllowedBlankColumns(
        editorWithIncludeMatchingKey(
          editorWithIncludeOwnColumns(editor, loadedConfiguration.ownColumns),
          loadedConfiguration.matchingKey,
        ),
        openedOwnSettings?.allowedBlankColumns,
      ),
      acquired,
      loadedConfiguration,
    );
    dispatch({
      type: "loaded-terms-applied",
      file: acquired,
      editor: applied.editor,
      notApplied: applied.notApplied,
      notCovered: applied.notCovered,
      keysNotSupplied: applied.keysNotSupplied,
    });
  }, [
    acquired,
    dispatch,
    editor,
    loadedConfiguration,
    loadedTermsFile,
    openedOwnSettings,
  ]);

  const termsUpdate = useTermsUpdate({
    mountedConfiguration,
    terms,
    save,
    changesUnsaved,
    writes,
    writeUnconfirmed,
    shownGeneration,
    nextGeneration,
    configurationOpenNow,
    readConfiguration,
    editedTermsCheck,
    onSaveStarted: () => {
      setStartSaveWarnings([]);
      dispatch({ type: "terms-check-started" });
    },
  });

  // What `alcove check` finds in the opened configuration, asked for once it
  // is open and again in each generation of it. The settings show without
  // waiting for the answer, and one for an earlier generation is dropped, also
  // where it arrives after a write and before the screen renders again.
  const checksConfiguration =
    configurationOpened && !writeUnconfirmed && !minting && section !== "share";
  useEffect(() => {
    if (!checksConfiguration) return;
    const request = new AbortController();
    void fetchConfigurationCheck(request.signal).then((check) => {
      if (!request.signal.aborted && shownGeneration === generation.current)
        dispatch({ type: "opened-configuration-checked", check });
    });
    return () => request.abort();
  }, [checksConfiguration, dispatch, shownGeneration]);

  // Close the open configuration: it stops being an input here, so the draft
  // falls back to what the file's own headers infer and the reducer drops
  // everything else the load filled, a pasted or chosen terms update included.
  async function close(): Promise<void> {
    nextGeneration();
    opening.current += 1;
    const dropped = dropSuppliedCredentials();
    termsUpdate.drop();
    otherSettings.reset();
    openedRelay.reset();
    dispatch({
      type: "loaded-configuration-discarded",
      ...(acquired !== undefined
        ? { editor: editorFromCsv(name, acquired) }
        : {}),
    });
    await dropped;
  }

  // Counts the starts stopped over what was found of a changed shared folder,
  // each of which opens the receipts card.
  const [sharedFolderStops, setSharedFolderStops] = useState(0);
  // The signing key check made during a start, which the start and each showing
  // of the review step's warning share, whichever asks first, so the stop and
  // the warning show one answer. The end of the start drops it: a key can be
  // moved at any time, so a later warning asks afresh.
  const startKeyCheck = useRef<{
    question: string;
    answer: Promise<SharedSigningKeysAnswer>;
  }>(undefined);
  function askSharedSigningKeys(
    ...[sharedFolders, identityLocation]: Parameters<AskSharedSigningKeys>
  ): Promise<SharedSigningKeysAnswer> {
    const question = JSON.stringify([
      generation.current,
      sharedFolders,
      identityLocation ?? null,
    ]);
    if (startKeyCheck.current?.question === question)
      return startKeyCheck.current.answer;
    const answer = fetchSharedSigningKeys(sharedFolders, identityLocation);
    if (startUnderWay.current) startKeyCheck.current = { question, answer };
    return answer;
  }

  function stopStart(alert: ConsoleCreateAlert): false {
    dispatch({ type: "mint-failed", alert });
    return false;
  }
  // A run of the opened configuration runs its file in place, over the
  // server or shared folders the file names, so the settings on these
  // steps are saved into it first, as an operator edits alcove.yaml before
  // running alcove exchange. Answers whether the start may go on; where it may
  // not, the review step shows why.
  async function saveBeforeStart(transport: Transport): Promise<boolean> {
    if (
      transport === "webrtc" &&
      openedWebrtcEndpoint(openedSignalingServer(mountedConfiguration)) ===
        undefined
    )
      return stopStart({
        ...OPENED_SIGNALING_SERVER_UNREADABLE,
        reopensConfiguration: true,
      });
    const written =
      transport === channel
        ? await save.write({ savesTerms: true })
        : undefined;
    if (written === undefined)
      return stopStart({
        ...OPENED_SETTINGS_UNREADY,
        reopensConfiguration: true,
      });
    if (written.save.status === "failed")
      return stopStart({
        title: "Your changes were not saved to alcove.yaml",
        message: configurationNotSavedLine(written.save),
        ...(written.save.reopens === true
          ? { reopensConfiguration: true as const }
          : {}),
      });
    if (written.save.status !== "saved") return false;
    setStartSaveWarnings(written.save.warnings ?? []);
    // A file the console could not open again is shown as a plain save shows
    // it.
    if (
      written.save.unchanged !== true &&
      changesSharedFolder(otherSettings.toSave?.values)
    ) {
      if (written.save.reopenRefusal !== undefined) {
        save.show(written.save);
        return false;
      }
      const answered = await askSharedSigningKeys(
        "configuration",
        receipts.identityLocation,
      );
      const stop = sharedFolderStop(
        written.sharedFolderHoldsWorkingFolder === true,
        answered,
      );
      if (stop !== undefined) {
        setSharedFolderStops((stops) => stops + 1);
        return stopStart({
          title: OPENED_SAVED_NOT_STARTED_TITLE,
          message: stop,
        });
      }
      // The save's own answer already shows the file as it is, so the start
      // goes on with no further read between the check and the run.
    } else if (written.save.unchanged !== true) {
      const answer = await reread();
      if (answer.kind !== "opened")
        return stopStart({
          title: OPENED_SAVED_NOT_STARTED_TITLE,
          message: fileNotOpenedLine(answer),
          reopensConfiguration: true,
        });
    }
    if (written.credentialMissing !== undefined)
      return stopStart({
        title: OPENED_SAVED_NOT_STARTED_TITLE,
        message: written.credentialMissing,
      });
    return true;
  }

  // The review step offers a save on its own where the run is withheld, for an
  // sftp or filedrop configuration, and for a changed setting of a webrtc
  // one. It leaves out terms, column roles and cleaning the steps changed. A
  // save that sent them, and whose file the console could not open again,
  // leaves them counted as unsaved.
  const saved = save.shown.status === "saved" ? save.shown : undefined;
  const configurationSave: ConfigurationSaveAction | undefined = save.offered
    ? {
        state: save.shown,
        savesOwnSettings: save.savesOwnSettings,
        termsNotSaved:
          save.unsavedTerms &&
          !(saved?.sentTerms === true && saved.reopenRefusal !== undefined)
            ? termsNotSavedLine({
                reopenRefused: saved?.reopenRefusal !== undefined,
                runWithheld:
                  runWithheldReason(mountedConfiguration) !== undefined,
                termsEdited: terms.edited,
                placedInPart: termsPlacedInPart(mountedConfiguration),
              })
            : undefined,
        held:
          minting ||
          readingForRun ||
          writeUnconfirmed ||
          save.ownSettingsHeld ||
          otherSettingsBlocked ||
          openedRelayBlocked ||
          termsUpdate.saveAndMake.status === "saving",
        onSave: () => void changeConfiguration(save.saveSettings),
        onReopen: openConfiguration,
      }
    : undefined;
  const termsSaveAndMake: TermsSaveAndMakeAction = {
    state: termsUpdate.saveAndMake,
    disabled:
      minting ||
      readingForRun ||
      writeUnconfirmed ||
      otherSettingsBlocked ||
      openedRelayBlocked ||
      save.saving ||
      termsUpdate.made.status === "making" ||
      !save.sendable,
    savesOwnSettings: save.savesOwnSettings,
    onSaveAndMake: () =>
      void changeConfiguration(termsUpdate.saveAndMakeUpdate),
    onReopen: openConfiguration,
    reopenHeld: minting,
  };

  const writeHeldReason = writeUnconfirmed ? UNCONFIRMED_WRITE_HOLD : undefined;
  const startHeldReason = minting ? START_UNDER_WAY_HOLD : undefined;
  const busyHeldReason = configurationBusy
    ? CONFIGURATION_BUSY_HOLD
    : undefined;
  const unsavedHeldReason = changesUnsaved ? UNSAVED_CHANGES_HOLD : undefined;
  const readHeldReason = readingForRun ? CONFIGURATION_BUSY_HOLD : undefined;
  return {
    askSharedSigningKeys,
    changeConfiguration,
    closeConfiguration: () => void changeConfiguration(close),
    configurationBusy,
    configurationGeneration: shownGeneration,
    configurationSave,
    holdUnconfirmedWrite,
    openConfiguration,
    openedRelay,
    openedRelayBlocked,
    openedRunsInPlace,
    openedServer: save.openedServer,
    openedTermsEdited: terms.edited,
    openedTermsShown: terms.shown,
    openedTermsUnedited: terms.standing?.terms,
    otherSettings,
    otherSettingsBlocked,
    readAfterLeftRunWrite,
    readAfterRunWrite,
    reopening: unconfirmedWrite?.read.status === "reading",
    notReopenedReason:
      unconfirmedWrite === undefined
        ? undefined
        : configurationNotReopenedReason(unconfirmedWrite.read),
    readHeldReason,
    reopenLeavingRun,
    rereadAfterOwnRun,
    retryHeldReason:
      writeHeldReason ?? startHeldReason ?? busyHeldReason ?? unsavedHeldReason,
    retryRun,
    runRewrites: {
      run: rewriteForRun,
      heldReason:
        writeHeldReason ??
        startHeldReason ??
        readHeldReason ??
        unsavedHeldReason,
    },
    runStart,
    saveBeforeStart,
    sharedFolderStops,
    shownOpenedServer: save.shownOpenedServer,
    startHeldReason,
    startSaveWarnings,
    supplyCredential,
    supplyHeldReason: writeHeldReason ?? startHeldReason ?? busyHeldReason,
    termsApplyHeldReason: changesUnsaved
      ? applyOverUnsavedChangesHold({
          terms: save.unsavedTerms,
          placedInPart: termsPlacedInPart(mountedConfiguration),
        })
      : undefined,
    termsSaveAndMake,
    termsUpdate,
    workingFolderSettings,
    writeHeldReason,
    writeUnconfirmed,
  };
}

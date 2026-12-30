import { useEffect, useRef, useState } from "react";

import {
  applyConsoleTermsUpdate,
  makeConsoleTermsUpdate,
  previewConsoleTermsUpdate,
} from "@psi/jobClient/termsUpdateClient";

import {
  CONSOLE_TERMS_APPLY_IDLE,
  CONSOLE_TERMS_UPDATE_IDLE,
  TERMS_PREVIEW_DELAY_MS,
  TERMS_SAVE_AND_MAKE_IDLE,
  shownTermsPreview,
  termsApplyUpdate,
  termsPreviewSourceOf,
  termsSaveAndMakeAfterSave,
  termsUpdateOffered,
  termsUpdateSourceShown,
} from "./termsUpdateModel";

import type {
  ChosenTermsUpdateFile,
  ConsoleTermsApplyState,
  ConsoleTermsUpdateState,
  HeldTermsPreview,
  ShownTermsPreview,
  TermsSaveAndMakeState,
} from "./termsUpdateModel";
import type {
  ConfigurationSave,
  ConfigurationWrites,
} from "./useConfigurationSave";
import type { MountedConfigurationAnswer } from "@psi/jobClient/mountedConfigClient";
import type { MountedConfigurationState } from "./mountedConfiguration";
import type { OpenedTerms } from "./useOpenedTerms";

/** Making, checking and applying a terms update of the open configuration. */
export interface TermsUpdate {
  /** The update made from the file. */
  made: ConsoleTermsUpdateState;
  /** The edited-terms warning's save, before its update. */
  saveAndMake: TermsSaveAndMakeState;
  applied: ConsoleTermsApplyState;
  /** What the update given would change in the opened configuration. */
  preview: ShownTermsPreview;
  pasted: string;
  chosenFile: string | undefined;
  /** A count whose change lists the folder's files again. */
  filesListed: number;
  changePasted: (pasted: string) => void;
  chooseFile: (fileName: string) => void;
  refreshFiles: () => void;
  previewAgain: () => void;
  make: () => Promise<void>;
  saveAndMakeUpdate: () => Promise<void>;
  apply: () => Promise<void>;
  /** Drop the update given. */
  drop: () => void;
  /** Show no outcome of any of the actions. */
  clearOutcomes: () => void;
}

/**
 * The terms updates of the configuration open as `mountedConfiguration`
 * ({@link TermsUpdate}). `editedTermsCheck` gives the check of the steps' terms
 * that a save of them waits for, undefined where the steps hold nothing to
 * check them against; it shows a refusal itself.
 */
export function useTermsUpdate({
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
  onSaveStarted,
}: {
  mountedConfiguration: MountedConfigurationState;
  terms: OpenedTerms;
  save: Pick<ConfigurationSave, "write" | "show">;
  /** Whether the steps hold a change the file does not, which the read after
   * an applied update would drop, so none is applied. */
  changesUnsaved: boolean;
  writes: ConfigurationWrites;
  writeUnconfirmed: boolean;
  shownGeneration: number;
  nextGeneration: () => number;
  /** Whether a configuration is open, or being read, now. */
  configurationOpenNow: () => boolean;
  /** Read the configuration again within the generation now. */
  readConfiguration: () => Promise<MountedConfigurationAnswer>;
  editedTermsCheck: () => (() => Promise<boolean>) | undefined;
  onSaveStarted: () => void;
}): TermsUpdate {
  // A terms update the operator pasted, or the file they chose for one, held
  // here rather than in the intake so that opening the configuration again
  // keeps it. Choosing a file empties the field and typing in the field drops
  // the file, so the intake checks and applies one update. Each choice of a
  // file, and each refresh of the list, is numbered, so the file is read and
  // checked again even where its name is the same.
  const [pasted, setPasted] = useState("");
  const [chosenFile, setChosenFile] = useState<
    ChosenTermsUpdateFile | undefined
  >(undefined);
  const fileChoices = useRef(0);
  const [filesListed, setFilesListed] = useState(0);
  // What the update given would change in the opened configuration, held with
  // the update and the configuration generation it was asked for
  // ({@link HeldTermsPreview}).
  const [heldPreview, setHeldPreview] = useState<HeldTermsPreview | undefined>(
    undefined,
  );
  function changePasted(text: string): void {
    setPasted(text);
    setChosenFile(undefined);
  }
  function chooseFile(fileName: string): void {
    fileChoices.current += 1;
    setChosenFile({ name: fileName, choice: fileChoices.current });
    setPasted("");
  }
  function refreshFiles(): void {
    fileChoices.current += 1;
    const choice = fileChoices.current;
    setChosenFile((held) =>
      held === undefined ? undefined : { name: held.name, choice },
    );
  }

  // The steps' terms as the latest render holds them, for a save that finishes
  // in a handler closed over an earlier render.
  const stepsTermsNow = useRef(terms.steps);
  useEffect(() => {
    stepsTermsNow.current = terms.steps;
  }, [terms.steps]);
  // A terms update made from the opened configuration as the file states it,
  // cleared when the configuration is opened again or closed, or the steps'
  // terms change, so a shown update is always the file's; an answer that
  // arrives after such a change is dropped. A save that takes the steps'
  // terms as the file's changes neither, so the update made after it is kept.
  const [made, setMade] = useState<ConsoleTermsUpdateState>(
    CONSOLE_TERMS_UPDATE_IDLE,
  );
  const madeGeneration = useRef(0);
  useEffect(() => {
    madeGeneration.current += 1;
    setMade(CONSOLE_TERMS_UPDATE_IDLE);
  }, [mountedConfiguration.status, terms.steps, terms.fileHeld]);
  // A made update may rewrite alcove.yaml, which the console then opens
  // again, so it starts a configuration generation, as an applied update
  // does: a list of changes held from before is dropped and asked for again.
  async function make(): Promise<void> {
    if (writes.unconfirmedNow()) return;
    if (writes.stepsBehindFile()) {
      setMade({ status: "done", outcome: { kind: "may-hold-another-file" } });
      return;
    }
    const generation = madeGeneration.current;
    setMade({ status: "making" });
    const outcome = await makeConsoleTermsUpdate();
    if (outcome.kind === "unconfirmed")
      return writes.onUnconfirmed("terms-update");
    if (outcome.kind === "made") writes.onRewritten();
    if (outcome.kind === "made" && outcome.file.written)
      setFilesListed((listed) => listed + 1);
    if (generation !== madeGeneration.current) return;
    setMade({ status: "done", outcome });
  }
  // The edited-terms warning's action: check the steps' terms as a start does,
  // save the steps, terms included, then make the update from the saved file.
  // Refused terms are not saved, and the review step shows why. A save that is
  // written and opened again takes the steps' terms as the file's, which clears
  // the warning and shows the update action, and the update is made at once. A
  // save that ends otherwise shows its own state in the warning and makes no
  // update. One that ends once the configuration was opened again or closed
  // leaves the warning as it is by then, and where that came before the save,
  // nothing is saved.
  const [saveAndMake, setSaveAndMake] = useState<TermsSaveAndMakeState>(
    TERMS_SAVE_AND_MAKE_IDLE,
  );
  useEffect(() => {
    setSaveAndMake(TERMS_SAVE_AND_MAKE_IDLE);
  }, [mountedConfiguration.status]);
  // A save of this opening still unanswered keeps the action held, whatever
  // the steps' terms become meanwhile.
  useEffect(() => {
    setSaveAndMake((held) =>
      held.status === "saving" ? held : TERMS_SAVE_AND_MAKE_IDLE,
    );
  }, [terms.edited]);
  async function saveAndMakeUpdate(): Promise<void> {
    const offered = termsUpdateOffered(mountedConfiguration, {
      termsEdited: false,
    });
    const check = editedTermsCheck();
    if (check === undefined) return;
    const saving: TermsSaveAndMakeState = { status: "saving" };
    const opening = writes.openingNow();
    const late = (): boolean => opening !== writes.openingNow();
    const settle = (next: TermsSaveAndMakeState): void => {
      const dropped = late();
      setSaveAndMake((held) => (dropped && held !== saving ? held : next));
    };
    setSaveAndMake(saving);
    onSaveStarted();
    const written =
      (await check()) && !late()
        ? await save.write({ savesTerms: true })
        : undefined;
    if (written === undefined) {
      settle(TERMS_SAVE_AND_MAKE_IDLE);
      return;
    }
    const notMade = termsSaveAndMakeAfterSave(written.save);
    if (notMade !== undefined) {
      settle(notMade);
      return;
    }
    save.show(written.save);
    setSaveAndMake(TERMS_SAVE_AND_MAKE_IDLE);
    if (
      offered &&
      written.termsTaken !== undefined &&
      written.termsTaken === stepsTermsNow.current
    )
      await make();
  }
  // A pasted or chosen terms update applied to the opened configuration, with
  // the configuration generation its outcome belongs to. Whether an apply is
  // in flight does not follow the generation: it holds from the start until
  // the answer arrives, across reopens and closes, so no second apply starts.
  // An answer arriving under a later generation is dropped, except an applied
  // one while a configuration is open: the file changed, so it is read again
  // and the outcome belongs to that read. While another write is not
  // confirmed, that read is left to the operator. One that does not say
  // whether the update was applied holds the steps whichever generation it
  // arrives in.
  const [applyOutcome, setApplyOutcome] = useState<{
    state: ConsoleTermsApplyState;
    generation: number;
  }>({ state: CONSOLE_TERMS_APPLY_IDLE, generation: 0 });
  const [applying, setApplying] = useState(false);
  const applyInFlight = useRef(false);
  // The list and Apply are shown only for the held preview's own update and
  // configuration generation ({@link shownTermsPreview}), and Apply sends the
  // text that preview checked ({@link termsApplyUpdate}). A change to either
  // asks again, and the request for the earlier pair is abandoned, which
  // stops its child. No preview is asked for while an apply runs, since the
  // apply holds the files the preview reads, or while a write is not
  // confirmed, since the console can still be writing.
  const [previewAsked, setPreviewAsked] = useState(0);
  const configurationOpened = mountedConfiguration.status === "opened";
  useEffect(() => {
    const source = termsUpdateSourceShown(chosenFile, pasted);
    if (
      !configurationOpened ||
      applying ||
      writeUnconfirmed ||
      source === undefined
    )
      return;
    const generation = shownGeneration;
    const request = new AbortController();
    const delay = setTimeout(() => {
      void previewConsoleTermsUpdate(
        termsPreviewSourceOf(source),
        request.signal,
      ).then((outcome) => {
        if (!request.signal.aborted)
          setHeldPreview({ source, generation, outcome });
      });
    }, TERMS_PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(delay);
      request.abort();
    };
  }, [
    configurationOpened,
    applying,
    writeUnconfirmed,
    chosenFile,
    pasted,
    shownGeneration,
    previewAsked,
  ]);
  const source = termsUpdateSourceShown(chosenFile, pasted);
  const previewAnswered = shownTermsPreview(
    heldPreview,
    source,
    shownGeneration,
  );
  const preview: ShownTermsPreview =
    writeUnconfirmed && previewAnswered.status === "checking"
      ? { status: "empty" }
      : previewAnswered;
  // A `preview-changed` answer replaces the held list with the one the
  // console's check just listed, in the same update that ends the apply, so
  // Apply is offered again only beside that list. An update not known to be
  // applied stays given, to be checked against the file once it is opened
  // again.
  async function apply(): Promise<void> {
    if (applyInFlight.current || writes.unconfirmedNow() || changesUnsaved)
      return;
    const request = termsApplyUpdate(preview);
    if (source === undefined || request === undefined) return;
    applyInFlight.current = true;
    setApplying(true);
    const generation = writes.generationNow();
    const outcome = await applyConsoleTermsUpdate(request);
    applyInFlight.current = false;
    const onTime = generation === writes.generationNow();
    if (outcome.kind === "preview-changed" && onTime)
      setHeldPreview({
        source,
        generation,
        outcome: { ...outcome, kind: "preview" },
      });
    setApplying(false);
    if (outcome.kind === "unconfirmed")
      return writes.onUnconfirmed("terms-apply");
    if (outcome.kind !== "applied") {
      if (onTime)
        setApplyOutcome({ state: { status: "done", outcome }, generation });
      return;
    }
    if (source.kind === "pasted")
      setPasted((held) => (held === source.update ? "" : held));
    else
      setChosenFile((held) =>
        held?.choice === source.choice ? undefined : held,
      );
    if (!onTime && !configurationOpenNow()) return;
    if (writes.unconfirmedNow()) {
      writes.onRewritten();
      setApplyOutcome({
        state: { status: "done", outcome },
        generation: writes.generationNow(),
      });
      return;
    }
    const appliedGeneration = nextGeneration();
    const answer = await readConfiguration();
    setApplyOutcome({
      state: {
        status: "done",
        outcome: {
          ...outcome,
          stepsBehindFile: answer.kind !== "opened" || writes.stepsBehindFile(),
        },
      },
      generation: appliedGeneration,
    });
  }

  return {
    made,
    saveAndMake,
    applied: applying
      ? { status: "applying" }
      : applyOutcome.generation === shownGeneration
        ? applyOutcome.state
        : CONSOLE_TERMS_APPLY_IDLE,
    preview,
    pasted,
    chosenFile: chosenFile?.name,
    filesListed,
    changePasted,
    chooseFile,
    refreshFiles,
    previewAgain: () => {
      setHeldPreview(undefined);
      setPreviewAsked((asked) => asked + 1);
    },
    make,
    saveAndMakeUpdate,
    apply,
    drop: () => changePasted(""),
    clearOutcomes: () => {
      setMade(CONSOLE_TERMS_UPDATE_IDLE);
      setSaveAndMake(TERMS_SAVE_AND_MAKE_IDLE);
      setApplyOutcome((held) => ({ ...held, state: CONSOLE_TERMS_APPLY_IDLE }));
    },
  };
}

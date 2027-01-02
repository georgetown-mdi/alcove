import { useEffect, useRef } from "react";

import { VisuallyHidden } from "@mantine/core";

import {
  columnEditKeysAnnouncement,
  demotionNotice,
  editorWithAlgorithm,
  editorWithAuthoredDraft,
  editorWithBlankColumnAllowed,
  editorWithBuiltInKeys,
  editorWithColumnDisclosure,
  editorWithColumnType,
  editorWithCommonIdName,
  editorWithDeduplicate,
  editorWithFieldAdded,
  editorWithFieldCleaningSettings,
  editorWithFieldInput,
  editorWithFieldRemoved,
  editorWithFieldSteps,
  editorWithIncludeMatchingKey,
  editorWithIncludeOwnColumns,
  editorWithKeyEnabled,
  editorWithKeyMoved,
  editorWithLegalAgreement,
  editorWithLifetime,
  editorWithLinkageStrategy,
  editorWithOutputDirection,
  editorWithPrecisionFloorSelection,
  editorWithRecommendedCleaning,
  editorWithTransport,
  guidedKeysAnnouncement,
  keyMovedAnnouncement,
  metadataLabelingRows,
  resetToRecommended,
  unusedCommonIds,
} from "@psi/inviterEditor";
import {
  commonIdFields,
  outputForDirection,
} from "@psi/authoring/advancedInvite";
import {
  draftAllowedBlankColumns,
  draftBlankColumns,
  draftStoppedColumns,
  inviterCleaningAttention,
  inviterRailFacts,
  methodChangeNotice,
  problemsWithoutBlankColumns,
  raisedProblemsAnnouncement,
  raisedProblemsPointer,
  reviewValidation,
} from "@psi/inviterModel";
import { inviterLedgerRows, ledgerOutcomeOf } from "@psi/ledger";
import { TRANSPORT_RAIL_NOTES } from "@psi/transportChooser";
import { matchingKeyWithheldReason } from "@psi/matchingKeyModel";
import { mintedInvitation } from "@psi/invitation";
import { ownColumnsActionable } from "@psi/ownColumnsModel";

import {
  INVITER_SPINE_ORDER,
  draftCanBeMatched,
  isInviterSpineStep,
} from "./inviterScreenModel";
import { PRE_RUN_TRUST_FOOTER, partnerResultOf } from "./trustFooter";
import { AgreementTab } from "./AgreementTab";
import { CleaningTab } from "./CleaningTab";
import { KeysTab } from "./KeysTab";
import { Ledger } from "./Ledger";
import { MatchingSharingSection } from "./MatchingSharingSection";
import { Problems } from "./Problems";
import { TopBar } from "./TopBar";
import { WorkShell } from "./WorkShell";
import { liveRunLedgerFooter } from "./saveExchangeModel";
import { timelineSteps } from "./exchangeRun";

import type { ComponentProps, Dispatch, ReactNode } from "react";
import type {
  InviterCreateAction,
  SpineProblem,
  StatedTerms,
} from "@psi/inviterModel";
import type {
  InviterScreenAction,
  InviterScreenState,
  InviterSpineStep,
} from "./inviterScreenModel";
import type { BlankMatchingColumn } from "@alcove/failure-causes/failureCause";
import type { DisclosureChoice } from "@psi/metadataEditing";
import type { ExchangeRun } from "./exchangeRun";
import type { InviterEditor } from "@psi/inviterEditor";
import type { RailStep } from "@psi/rail";
import type { ReviewCreateStep } from "./ReviewCreateSection";
import type { RunOutputs } from "@psi/runOutputs";
import type { SavedExchange } from "./SaveExchangeSection";
import type { Section } from "./stepRestore";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { ShareStepStatements } from "./keptConfigurationShareStep";
import type { TransportRunMode } from "@psi/transportChooser";
import type { useFileCoverage } from "./useFileCoverage";

const SPINE_LABELS: Record<InviterSpineStep, string> = {
  file: "Your file",
  columns: "Matching & sharing",
  review: "Review & create",
};

/**
 * The create screen's working surface, which both apps share: a top bar that
 * walks the three-step required spine while the work column swaps sections in
 * place, and the ledger beside it. The draft seeds from the file the moment it
 * is read (step 1) and every step-2 edit flows through the shared draft model,
 * so the Customize facts and the disclosure ledger track live.
 *
 * The step that shares the terms and the Customize tabs are its own. Each app
 * passes in the steps that differ: its file step, its review-and-create step,
 * and what follows a create.
 */
export function InviterSteps({
  state,
  dispatch,
  goTo,
  runMode,
  run,
  outputs,
  coverage,
  coverageProblems,
  openProblems,
  shareStatements,
  openedTermsShown,
  openedTermsUnedited = false,
  createAction = "create",
  sendsInvitation = true,
  keysFromOpenedConfiguration = false,
  coveragePendingLabel,
  offersBlankColumns = false,
  termsAgreed = false,
  runBlankColumns = [],
  showsEveryBlankMark = false,
  keptTermsStep,
  demoNotice,
  fileStep,
  reviewStep,
  shareStep,
  saveStep,
  savedExchange,
  dialog,
}: {
  state: InviterScreenState;
  dispatch: Dispatch<InviterScreenAction>;
  /** Show a section, as a step the browser's Back returns from. */
  goTo: (section: Section) => void;
  /** How the transport runs. */
  runMode: TransportRunMode;
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  coverage: ReturnType<typeof useFileCoverage>;
  /** The problems the sweep of the file found ({@link useInviterSteps}), the
   * same entries `openProblems` lists. */
  coverageProblems: ReadonlyArray<SpineProblem>;
  /** What the steps hold the create over, listed above the step heading. */
  openProblems: ReadonlyArray<SpineProblem>;
  /** What the ledger and the top bar state of the exchange. */
  shareStatements: Pick<ShareStepStatements, "transport"> &
    Partial<Pick<ShareStepStatements, "ledgerTerms" | "partnerResult">>;
  /** An opened configuration's terms, which the steps show in place of the
   * draft's. */
  openedTermsShown?: StatedTerms | undefined;
  /** Whether the run takes the terms as that configuration's file states
   * them, so the tabs show no error of the draft's. */
  openedTermsUnedited?: boolean;
  /** What the review step's action does. */
  createAction?: InviterCreateAction;
  /** Whether the exchange starts from an invitation made here. */
  sendsInvitation?: boolean;
  /** Whether the draft's keys are an opened configuration's, which the partner
   * agreed to. */
  keysFromOpenedConfiguration?: boolean;
  /** What the cleaning step says while the file's coverage is counted, where
   * the app words it. */
  coveragePendingLabel?: string;
  /** Whether the columns step offers "May be blank" beside a blank column. */
  offersBlankColumns?: boolean;
  /** {@link useInviterSteps}' own. */
  termsAgreed?: boolean;
  /** The columns the last run over this file stopped on, listed where the
   * page's own sweep failed, and where an opened configuration's own terms
   * run. */
  runBlankColumns?: ReadonlyArray<BlankMatchingColumn>;
  /** Whether the columns step shows every "May be blank" the draft holds, not
   * only those of columns a key matches on. */
  showsEveryBlankMark?: boolean;
  /** The step that shows the terms of a kept `alcove.yaml`, which an
   * invitation made here takes, in place of the steps that edit them. */
  keptTermsStep?: ReactNode;
  demoNotice?: ComponentProps<typeof Ledger>["demoNotice"];
  /** Step 1. */
  fileStep: ReactNode;
  /** Step 3, once a file is read. */
  reviewStep: (step: Omit<ReviewCreateStep, "onCreate">) => ReactNode;
  /** The run that a create started. */
  shareStep: ReactNode;
  /** The saving of an exchange file, where the app saves one for the
   * transport. */
  saveStep?: ReactNode;
  /** The file that step saved. */
  savedExchange?: SavedExchange | undefined;
  /** What the app asks over whichever step is shown. */
  dialog?: ReactNode;
}) {
  const {
    acquired,
    announcement,
    editor,
    editorAnnouncement,
    expertMode,
    invitation,
    lastSpineStep,
    minting,
    problemsBeforeEdit,
    section,
  } = state;
  const {
    columnSamples,
    rates,
    ratesPending,
    ratesUnavailable,
    coverageRefusedColumns,
  } = coverage;
  const sealed = editor?.sealed === true;

  // The keys an opened configuration's file states may not all stand in the
  // draft, so a run of its own terms can stop over a column the draft's sweep
  // does not list.
  function blankColumnsListed(session: InviterEditor) {
    if (ratesUnavailable && !openedTermsUnedited)
      return draftStoppedColumns(session.draft, runBlankColumns);
    const swept = draftBlankColumns(session, rates);
    if (!openedTermsUnedited) return swept;
    const listed = new Set(swept.map(({ name }) => name));
    return [
      ...swept,
      ...runBlankColumns.filter(({ name }) => !listed.has(name)),
    ];
  }
  const saves = section === "save" && saveStep !== undefined;

  function applyEditor(next: InviterEditor) {
    dispatch({ type: "editor-applied", editor: next });
  }

  const editRegionProblems = offersBlankColumns
    ? problemsWithoutBlankColumns(openProblems, coverageProblems)
    : openProblems;

  // For step 2, whose region says what the edit added to the problems listed
  // above the heading, `notice` before it.
  function applyStepEdit(
    next: InviterEditor,
    notice = "",
    keysAnnouncement = "",
  ) {
    dispatch({
      type: "column-edited",
      editor: next,
      announcement: notice,
      editorAnnouncement: keysAnnouncement,
      problemsListed: editRegionProblems.map(({ message }) => message),
    });
  }

  // For a typed Common ID name, whose field states its own error once left: the
  // region for edits says nothing of the list.
  function applyQuietStepEdit(next: InviterEditor) {
    dispatch({
      type: "column-edited",
      editor: next,
      announcement: "",
      editorAnnouncement: "",
      problemsListed: undefined,
    });
  }

  function applyColumnEdit(
    before: InviterEditor,
    result: {
      editor: InviterEditor;
      demotedIdentifiers: Array<string>;
    },
  ) {
    applyStepEdit(
      result.editor,
      demotionNotice(result.demotedIdentifiers),
      columnEditKeysAnnouncement(before, result.editor),
    );
  }

  function applyAlgorithm(
    before: InviterEditor,
    algorithm: InviterEditor["draft"]["algorithm"],
  ) {
    const next = editorWithAlgorithm(before, algorithm);
    applyStepEdit(next, methodChangeNotice(before, next));
  }

  const raisedProblemsAnnounced = raisedProblemsAnnouncement(
    problemsBeforeEdit,
    editRegionProblems,
    createAction,
  );

  // Moving between sections replaces the whole work column, so focus is sent
  // to the incoming h1 (they have tabIndex -1) or a screen-reader user is
  // left on a control that no longer exists. Skipped on mount: initial focus
  // stays at the top of the document.
  const headingRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (mounted.current) headingRef.current?.querySelector("h1")?.focus();
    mounted.current = true;
  }, [section]);

  // Inside a Customize tab no spine step is current; the step the operator
  // came from stays navigable like any completed step. The share and save
  // sections have their own rails, so neither is a Customize tab.
  const inTab =
    !isInviterSpineStep(section) && section !== "share" && section !== "save";
  const currentPosition = INVITER_SPINE_ORDER.indexOf(
    isInviterSpineStep(section) ? section : lastSpineStep,
  );
  const railSteps: Array<RailStep> =
    section === "share"
      ? timelineSteps(run, runMode === "server-job")
      : INVITER_SPINE_ORDER.map((step, position) => {
          const stepState =
            !inTab && step === section
              ? "current"
              : position < currentPosition || (inTab && step === lastSpineStep)
                ? "done"
                : "pending";
          return {
            label: SPINE_LABELS[step],
            state: stepState,
            onSelect: stepState === "done" ? () => goTo(step) : undefined,
          };
        });

  // The save surface's static timeline: Save file is current before the save
  // and done after it; the browser never observes the later steps, so Partner
  // accepts, CLI runs, and Results stay pending throughout.
  const saveSteps: Array<RailStep> = [
    {
      label: "Save file",
      state: savedExchange === undefined ? "current" : "done",
    },
    { label: "Partner accepts", state: "pending" },
    { label: "CLI runs", state: "pending" },
    { label: "Results", state: "pending" },
  ];

  const facts = inviterRailFacts(
    editor,
    openedTermsShown === undefined
      ? inviterCleaningAttention(editor, rates, ratesUnavailable)
      : undefined,
    openedTermsShown,
  ).map((fact) => ({
    ...fact,
    onSelect: editor !== undefined ? () => goTo(fact.target) : undefined,
    current: section === fact.target,
  }));

  // The file step's own refusal of a file that cannot be matched says all that
  // the problems its empty key list raises would.
  const fileStepSaysWhy =
    section === "file" &&
    state.intakeAlert !== undefined &&
    editor !== undefined &&
    !draftCanBeMatched(editor.draft);
  const problems = (fileStepSaysWhy ? [] : openProblems).map((problem) => ({
    label: problem.message,
    key: problem.key,
    notFilledIn: problem.notFilledIn,
    onSelect: () => goTo(problem.target),
  }));

  return (
    <WorkShell
      topBar={
        section === "share" ? (
          <TopBar
            navLabel="Exchange progress"
            steps={railSteps}
            transportNote={TRANSPORT_RAIL_NOTES[shareStatements.transport]}
          />
        ) : saves ? (
          <TopBar
            navLabel="Exchange progress"
            steps={saveSteps}
            transportNote={TRANSPORT_RAIL_NOTES[shareStatements.transport]}
          />
        ) : (
          <TopBar navLabel="Exchange setup" steps={railSteps} />
        )
      }
      ledger={
        <Ledger
          tag={sealed ? "Terms finalized" : undefined}
          demoNotice={demoNotice}
          customize={sealed || keptTermsStep !== undefined ? undefined : facts}
          rows={inviterLedgerRows(
            keptTermsStep !== undefined && !sealed ? undefined : editor,
            shareStatements.transport,
            runMode,
            savedExchange?.invitation.expires ??
              mintedInvitation(invitation)?.expires,
            outputs === undefined ? undefined : ledgerOutcomeOf(outputs),
            openedTermsShown?.linkageTerms ?? shareStatements.ledgerTerms,
            sendsInvitation,
          )}
          footer={
            saves
              ? PRE_RUN_TRUST_FOOTER
              : liveRunLedgerFooter(
                  runMode === "server-job",
                  outputs !== undefined,
                  shareStatements.partnerResult ??
                    partnerResultOf({
                      partnerReceives:
                        editor?.draft.outputDirection !== "inviter",
                      countOnly: editor?.draft.algorithm === "psi-c",
                    }),
                )
          }
        />
      }
    >
      <div ref={headingRef}>
        <Problems problems={problems} />
        {section === "file" && fileStep}
        {section === "columns" &&
          editor !== undefined &&
          acquired !== undefined &&
          keptTermsStep}
        {section === "columns" &&
          editor !== undefined &&
          acquired !== undefined &&
          keptTermsStep === undefined && (
            <MatchingSharingSection
              algorithm={editor.draft.algorithm}
              onAlgorithm={(algorithm) => applyAlgorithm(editor, algorithm)}
              direction={editor.draft.outputDirection}
              onDirection={(direction) =>
                applyStepEdit(editorWithOutputDirection(editor, direction))
              }
              metadata={editor.draft.metadata}
              {...(openedTermsShown !== undefined
                ? { openedTerms: openedTermsShown }
                : {})}
              onColumnType={(columnName: string, type: SemanticType) =>
                applyColumnEdit(
                  editor,
                  editorWithColumnType(editor, acquired, columnName, type),
                )
              }
              onColumnDisclosure={(
                columnName: string,
                choice: DisclosureChoice,
              ) =>
                applyColumnEdit(
                  editor,
                  editorWithColumnDisclosure(
                    editor,
                    acquired,
                    columnName,
                    choice,
                  ),
                )
              }
              commonIds={commonIdFields(editor.draft)}
              unusedCommonIds={unusedCommonIds(editor.draft)}
              onCommonIdName={(fieldName, typed) =>
                applyQuietStepEdit(
                  editorWithCommonIdName(editor, fieldName, typed),
                )
              }
              ownColumns={
                ownColumnsActionable({
                  algorithm: editor.draft.algorithm,
                  output: outputForDirection(editor.draft.outputDirection),
                })
                  ? (editor.draft.includeOwnColumns ?? "none")
                  : undefined
              }
              ownColumnsMetadata={metadataLabelingRows(editor.draft)}
              onOwnColumns={(choice) =>
                applyStepEdit(editorWithIncludeOwnColumns(editor, choice))
              }
              matchingKey={{
                chosen: editor.draft.includeMatchingKey === true,
                withheld: matchingKeyWithheldReason({
                  algorithm: editor.draft.algorithm,
                  linkageStrategy: editor.draft.linkageStrategy,
                  output: outputForDirection(editor.draft.outputDirection),
                }),
              }}
              onMatchingKey={(chosen) =>
                applyStepEdit(editorWithIncludeMatchingKey(editor, chosen))
              }
              {...(offersBlankColumns && {
                blankColumns: {
                  blank: blankColumnsListed(editor),
                  allowed:
                    (showsEveryBlankMark
                      ? editor.draft.allowedBlankColumns
                      : draftAllowedBlankColumns(editor.draft)) ?? [],
                  offersLastFourType: !termsAgreed,
                  onAllowed: (column, allowed) =>
                    applyStepEdit(
                      editorWithBlankColumnAllowed(editor, column, allowed),
                    ),
                },
              })}
              announcement={announcement}
              raisedProblems={
                raisedProblemsAnnounced === ""
                  ? undefined
                  : {
                      announced: raisedProblemsAnnounced,
                      shown: raisedProblemsPointer(
                        problemsBeforeEdit,
                        editRegionProblems,
                      ),
                    }
              }
              onContinue={() => goTo("review")}
            />
          )}
        {section === "review" &&
          editor !== undefined &&
          acquired !== undefined &&
          reviewStep({
            editor,
            csv: acquired,
            problems: openProblems,
            minting,
            onLifetime: (seconds) =>
              applyEditor(editorWithLifetime(editor, seconds)),
            onTransport: (next) =>
              dispatch({
                type: "transport-chosen",
                editor: editorWithTransport(editor, next),
              }),
            onReset: () =>
              dispatch({
                type: "editor-replaced",
                editor: resetToRecommended(editor, acquired),
                announcement: "Reset to the default settings.",
              }),
            onNavigate: goTo,
          })}
        {section === "cleaning" &&
          editor !== undefined &&
          acquired !== undefined &&
          keptTermsStep === undefined && (
            <CleaningTab
              editor={editor}
              columnSamples={columnSamples}
              expertMode={expertMode}
              rates={rates}
              pending={ratesPending}
              coverageUnavailable={ratesUnavailable}
              coverageRefusedColumns={coverageRefusedColumns}
              onFieldSteps={(output, fieldSteps) =>
                applyEditor(editorWithFieldSteps(editor, output, fieldSteps))
              }
              onFieldCleaningSettings={(output, settings) =>
                applyEditor(
                  editorWithFieldCleaningSettings(editor, output, settings),
                )
              }
              onFieldInput={(output, input) =>
                applyEditor(editorWithFieldInput(editor, output, input))
              }
              onFieldAdded={(type) =>
                applyEditor(editorWithFieldAdded(editor, type))
              }
              onFieldRemoved={(output) =>
                applyEditor(editorWithFieldRemoved(editor, output))
              }
              onResetCleaning={() =>
                dispatch({
                  type: "editor-replaced",
                  editor: editorWithRecommendedCleaning(editor, acquired),
                  announcement: "Cleaning reset to the default steps.",
                })
              }
              cleaningError={
                openedTermsUnedited
                  ? undefined
                  : reviewValidation(editor).errors.standardization
              }
              coveragePendingLabel={coveragePendingLabel}
              onBack={() => goTo("review")}
            />
          )}
        {section === "keys" &&
          editor !== undefined &&
          acquired !== undefined &&
          keptTermsStep === undefined && (
            <KeysTab
              editor={editor}
              keysFromOpenedConfiguration={keysFromOpenedConfiguration}
              csv={acquired}
              expertMode={expertMode}
              onExpertMode={(on) =>
                dispatch({ type: "expert-mode-chosen", expertMode: on })
              }
              onPrecisionFloorSelection={(selection) => {
                const reseeded = editorWithPrecisionFloorSelection(
                  editor,
                  selection,
                );
                if (reseeded === editor) return;
                dispatch({
                  type: "editor-replaced",
                  editor: reseeded,
                  announcement: guidedKeysAnnouncement(reseeded),
                });
              }}
              onUseBuiltInRules={() => {
                const guided = editorWithBuiltInKeys(editor, acquired);
                if (guided === editor) return;
                dispatch({
                  type: "editor-replaced",
                  editor: guided,
                  announcement: guidedKeysAnnouncement(guided),
                });
              }}
              onKeyEnabled={(index, enabled) =>
                applyEditor(editorWithKeyEnabled(editor, index, enabled))
              }
              onKeyMoved={(index, offset) => {
                const moved = editorWithKeyMoved(editor, index, offset);
                if (moved === editor) return;
                dispatch({
                  type: "editor-replaced",
                  editor: moved,
                  announcement: keyMovedAnnouncement(
                    moved.draft.keys,
                    index + offset,
                  ),
                });
              }}
              onAuthoredDraft={(draft) =>
                applyEditor(editorWithAuthoredDraft(editor, draft))
              }
              onStrategy={(strategy) =>
                applyEditor(editorWithLinkageStrategy(editor, strategy))
              }
              onDeduplicate={(deduplicate) =>
                applyEditor(editorWithDeduplicate(editor, deduplicate))
              }
              onImport={(loaded) =>
                // The import box's own status region announces the outcome.
                dispatch({
                  type: "editor-replaced",
                  editor: loaded,
                  announcement: "",
                })
              }
              keysError={
                openedTermsUnedited
                  ? undefined
                  : reviewValidation(editor).errors.keys
              }
              announce={(message) =>
                dispatch({ type: "editor-announced", announcement: message })
              }
              onBack={() => goTo("review")}
            />
          )}
        {section === "agreement" &&
          editor !== undefined &&
          keptTermsStep === undefined && (
            <AgreementTab
              editor={editor}
              validation={
                openedTermsUnedited
                  ? { ...reviewValidation(editor), errors: {} }
                  : reviewValidation(editor)
              }
              onAgreement={(agreement) =>
                applyEditor(editorWithLegalAgreement(editor, agreement))
              }
              onBack={() => goTo("review")}
            />
          )}
        {section === "share" && shareStep}
        {section === "save" && saveStep}
        <VisuallyHidden>
          <p aria-live="polite" aria-atomic="true">
            {editorAnnouncement}
          </p>
        </VisuallyHidden>
        {dialog}
      </div>
    </WorkShell>
  );
}

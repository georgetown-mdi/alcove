import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";

import {
  Alert,
  Button,
  List,
  NativeSelect,
  Paper,
  Stack,
  Text,
  VisuallyHidden,
} from "@mantine/core";

import {
  IconAlertCircle,
  IconAlertTriangle,
  IconCircleCheck,
  IconInfoCircle,
} from "@tabler/icons-react";

import {
  MAX_DECLARED_NAMES_SHOWN,
  unshownDeclaredNamesLine,
} from "@alcove/consent/declaredNameBound";
import { OUTBOUND_SEND_NO_PAYLOAD_SENTENCE } from "@alcove/consent/consentFacts";

import {
  AFTER_OTHER_LINES_MS,
  useSpokenAfterOthers,
} from "@components/useDeferredAnnouncement";
import { ColumnName, isolatedColumnName } from "@components/ColumnName";
import { MetadataGrid, columnsSentSummary } from "@components/MetadataGrid";
import { CopyableCode } from "@components/CopyableCode";
import { DisclosureSection } from "@components/DisclosureSection";
import { useOnlineStatus } from "@components/useOnlineStatus";
import { useSettledAfterTyping } from "@components/useSettledAfterTyping";

import { setColumnDisclosure, setColumnType } from "@psi/metadataEditing";
import { demotionNotice } from "@psi/inviterEditor";
import { overlongColumnsAlert } from "@psi/columnNames";

import styles from "@styles/app.module.css";

import {
  KEPT_COLUMNS_INTRO,
  keptColumnsReviewLine,
} from "./keptConfigurationReviewModel";
import {
  acceptorBlankColumnsVerdict,
  acceptorDisclosedColumns,
  acceptorKeptLaunchBlockedReason,
  acceptorLaunchBlockedReason,
  acceptorMapperEntries,
  acceptorMetadataLabelingRows,
  acceptorOverlongDisclosedColumns,
  acceptorPartnerNote,
  acceptorPayloadDeclarationConflict,
  acceptorSanitizedNotice,
  acceptorStandardizationValid,
  acceptorWideningOfferSentence,
  deadKeyNotice,
} from "./acceptorColumnsModel";

import { ACCEPTOR_RESET_STATEMENT } from "./ResetToDefaultsButton";
import { ReviewLine } from "./KeptConfigurationReview";
import { StepFoot } from "./StepFoot";

import type {
  AcceptorColumnsState,
  AcceptorEditorState,
  AcceptorUnsatisfiedField,
  AcceptorVerdictViewModel,
} from "./acceptorColumnsModel";
import type { ComponentProps, ReactNode } from "react";
import type { BlankColumnsControl } from "@psi/blankColumns";
import type { BlankMatchingColumn } from "@alcove/failure-causes/failureCause";
import type { HeldReason } from "@psi/heldReason";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { ReviewedKeptConfiguration } from "@alcove/cli-contract";

/** What each app's columns step takes from the screen and passes on: all but
 * the cards, the holds on Start, and the kept file each app states itself. */
export type AcceptorColumnsStepProps = Omit<
  ComponentProps<typeof AcceptorColumnsStep>,
  | "connectionSection"
  | "connectionBlocked"
  | "connectionHeld"
  | "exchangeFilesSection"
  | "exchangeFilesProblems"
  | "connectionTuningProblems"
  | "runDiagnosticsProblems"
  | "receiptsProblems"
  | "signingIdentityDivergence"
  | "startWarning"
  | "keptConfiguration"
>;

/**
 * The operator's OWN CSV headers as the declaration notice lists them: through the
 * same ColumnName every column-name surface on this screen uses, so a name here
 * reads exactly as it does in the grid row the operator has to change, and one per
 * line so a name containing a list separator cannot read as two.
 */
function MarkedColumnList({ names }: { names: Array<string> }) {
  return (
    <List size="sm" withPadding listStyleType="circle" my={4}>
      {names.map((column) => (
        <List.Item key={column}>
          <ColumnName name={column} />
        </List.Item>
      ))}
    </List>
  );
}

/**
 * The acceptor's "Confirm your columns" work surface (step 3 of 3). Presentational
 * over the shared column-step state the console owns -- the verdict, mapper, and
 * gate view-models come in derived from {@link acceptorColumnsModel}, and edits go
 * up through the callbacks; the pure logic and the launch payload live in the
 * console and the model, not here.
 *
 * The verdict and the launch consume the SAME `editorState`, so the visible gate
 * and the exchange that runs cannot disagree. The mapper appears where a
 * required field type is missing, and keeps each field it supplied so the
 * choice can be changed there; a remap re-roles the chosen column for
 * matching (it calls the console's `onRemap`, which forces role linkage), never a
 * bare retype.
 */
export function AcceptorColumnsStep({
  linkageTerms,
  columns,
  sanitizedColumnPositions,
  columnsState,
  editorState,
  verdict,
  deduplicatePairRefused = false,
  deduplicateChangedAfterConsent = false,
  connectionSection,
  connectionBlocked = false,
  connectionHeld,
  exchangeFilesSection,
  exchangeFilesProblems = [],
  connectionTuningProblems = [],
  runDiagnosticsProblems = [],
  receiptsProblems = [],
  signingIdentityDivergence,
  startWarning,
  keptConfiguration,
  blankColumns,
  stoppedByBlank = [],
  onMetadataChange,
  onRemap,
  onReset,
  onLaunch,
  onBack,
}: {
  /** The INVITER's terms, decoded from the invitation -- so `output.expectsOutput`
   * is this acceptor's PARTNER receiving the result, which is what the payload
   * step transmits on (acceptance mirrors the pair, so the acceptor's own
   * `expectsOutput` is the invitation's `shareWithPartner`). */
  linkageTerms: LinkageTerms;
  /** The acceptor's own CSV column names. */
  columns: Array<string>;
  /** The 1-based positions of the columns whose name lost control characters
   * at the parse, from @alcove/csv's `CSVParseMeta.sanitizedColumnPositions`. Empty for a
   * header that held none. */
  sanitizedColumnPositions: Array<number>;
  columnsState: AcceptorColumnsState;
  /** The effective `{ metadata, standardization }` the verdict and launch consume. */
  editorState: AcceptorEditorState;
  verdict: AcceptorVerdictViewModel;
  /** Whether the two parties' `deduplicate` values make a pair the run refuses,
   * as the review step read it. Gates the launch exactly as
   * {@link connectionBlocked} does: the control that clears it is on the review
   * step, which a browser Forward can step past. */
  deduplicatePairRefused?: boolean;
  /** Whether this party's own `deduplicate` control stands somewhere other than
   * the value the consent gate committed. Gates the launch for the same reason
   * {@link deduplicatePairRefused} does, and is cleared on the same two steps:
   * the control on the review step, or the consent gate that commits it. */
  deduplicateChangedAfterConsent?: boolean;
  /** The transport-connection surface an accepted SFTP invitation needs authored
   * before launch (the {@link AcceptorSftpConnectionCard}), rendered below the
   * column surface and above the launch action. Absent for a browser or file-drop
   * accept, which need no per-exchange connection. */
  connectionSection?: ReactNode;
  /** Whether launch is blocked pending the transport connection (an SFTP accept
   * with no connection authored yet). ORs into the column-verdict gate so
   * "Start exchange" cannot mint a run with nowhere to connect. */
  connectionBlocked?: boolean;
  /** The blocked-launch reason for {@link connectionBlocked}, where the
   * connection card names the one field to fill in or correct. */
  connectionHeld?: HeldReason;
  /** The file-handling card for a run the console conducts (retain mode and the
   * toggles that travel with it). Absent on a browser accept, which has no
   * shared directory to tune. */
  exchangeFilesSection?: ReactNode;
  /** What the file-handling choices hold that a run refuses. Holds
   * the launch gate exactly as {@link connectionBlocked} does, so an unusable
   * combination is a form problem here rather than a job that fails later. */
  exchangeFilesProblems?: ReadonlyArray<string>;
  /** What the connection-tuning choices hold that a run refuses.
   * Gates launch as {@link exchangeFilesProblems} does, but separately: the two
   * are separate cards in {@link exchangeFilesSection}, and the blocked reason
   * names the one to open. */
  connectionTuningProblems?: ReadonlyArray<string>;
  /** What the diagnostics-and-recovery card waits for, an unconfirmed sweep. A
   * third card in {@link exchangeFilesSection}, gated separately for the same
   * reason. */
  runDiagnosticsProblems?: ReadonlyArray<string>;
  /** What the receipts-and-record-keeping card holds that a run
   * refuses. A fourth card in {@link exchangeFilesSection}, gated separately for
   * the same reason. */
  receiptsProblems?: ReadonlyArray<string>;
  /** Why the signing identity and the name these terms state diverge, in the
   * console's own words, or undefined when they agree or nothing signs. Gates
   * launch and IS the blocked reason, since both of its remedies are off this
   * screen. */
  signingIdentityDivergence?: string;
  /** A warning shown above the launch action, which holds nothing back. */
  startWarning?: ReactNode;
  /** The CLI's review of the `alcove.yaml` kept in the console's working
   * folder, whose own columns and cleaning govern the run: where given, the
   * step shows the columns that file sends and no column controls. */
  keptConfiguration?: ReviewedKeptConfiguration;
  /** The "May be blank" checkbox under each blank column; absent where the app
   * offers none. */
  blankColumns?: BlankColumnsControl;
  /** The blank columns that hold the start. */
  stoppedByBlank?: ReadonlyArray<BlankMatchingColumn>;
  onMetadataChange: (next: Metadata) => void;
  /** Bind a missing field type, or one missing common ID field, to a chosen
   * column, forcing role linkage. */
  onRemap: (
    missing: Pick<AcceptorUnsatisfiedField, "type" | "field">,
    columnName: string,
  ) => void;
  onReset: () => void;
  onLaunch: () => void;
  /** Return to the consent step to choose a different file. */
  onBack: () => void;
}) {
  // Focus the heading on entry so a keyboard/screen-reader user who pressed
  // "Accept and continue" lands on this step rather than an unmounted button. The
  // console also drives step-heading focus, but this step owns the verdict focus
  // target below, so it manages its own heading too.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  const blankVerdict = acceptorBlankColumnsVerdict(verdict, stoppedByBlank);
  const online = useOnlineStatus();

  const mapperEntries = acceptorMapperEntries(
    columns,
    linkageTerms,
    editorState,
    columnsState.mapperPicks,
  );
  const [partnerNoteOpen, setPartnerNoteOpen] = useState(false);
  const fieldsMissing = mapperEntries.some(({ column }) => column === "");
  const partnerNote =
    verdict.kind === "allClear"
      ? undefined
      : acceptorPartnerNote(columns, linkageTerms, editorState);
  // What the last edit here changed beside its own column; every other column
  // edit on this step clears it.
  const [editNotice, setEditNotice] = useState("");
  const applyColumnEdit = ({
    metadata,
    demotedIdentifiers,
  }: ReturnType<typeof setColumnType>) => {
    setEditNotice(demotionNotice(demotedIdentifiers));
    onMetadataChange(metadata);
  };
  const disclosed = acceptorDisclosedColumns(editorState.metadata);
  // Whether the payload step transmits anything at all from this machine: it
  // sends only to a partner entitled to the result, so an invitation giving the
  // inviting party no result sends no column regardless of what is marked below.
  // The acceptor's partner IS the inviting party, so the fact is the
  // invitation's own `expectsOutput` -- the mirrored acceptor-side field would
  // name this party's own receipt instead. The consent screen's outbound block
  // resolves the same fact for the same viewer, with the same sentence the
  // library provides.
  const partnerReceivesResult = linkageTerms.output.expectsOutput;
  const declarationConflict = acceptorPayloadDeclarationConflict(
    linkageTerms,
    editorState.metadata,
  );
  const labelingMetadata = useMemo(
    () => acceptorMetadataLabelingRows(columns, linkageTerms, editorState),
    [columns, linkageTerms, editorState],
  );
  // The offer, read from the model over the whole declared set rather than the
  // names painted below, so the offer's choices are the ones the operator would
  // meet, a column that labels the rows included.
  const wideningOffer = useMemo(
    () => acceptorWideningOfferSentence(linkageTerms, labelingMetadata),
    [linkageTerms, labelingMetadata],
  );
  // The cap keeps a flooded declaration from putting the metadata grid the operator
  // has to edit, and the launch control below it, past a screenful of partner text.
  // What it leaves out is counted rather than dropped, so the operator is still told
  // how large the list their partner sent is; every remedy below reads the whole set.
  const shownDeclaredGaps =
    declarationConflict?.declaredButNotSent.slice(
      0,
      MAX_DECLARED_NAMES_SHOWN,
    ) ?? [];
  const unshownDeclaredCount =
    (declarationConflict?.declaredButNotSent.length ?? 0) -
    shownDeclaredGaps.length;
  const overlongDisclosed = acceptorOverlongDisclosedColumns(
    linkageTerms,
    editorState.metadata,
  );
  const overlongAlert =
    overlongDisclosed.length > 0
      ? overlongColumnsAlert(overlongDisclosed)
      : undefined;
  const sanitizedNotice = acceptorSanitizedNotice(
    sanitizedColumnPositions,
    columns,
    verdict,
  );
  const deadKeyAlert =
    verdict.deadKeyCount > 0 ? deadKeyNotice(verdict.deadKeyCount) : undefined;
  const standardizationValid = acceptorStandardizationValid(
    editorState.standardization,
  );
  // Ties the disabled launch button to the blocked-reason line so a
  // keyboard/screen-reader user at the button hears why it is disabled and what to
  // do. The reason IS the gate: the button is disabled exactly while there is a
  // sentence to describe it with, so no state can disable it silently.
  const launchBlockedReasonId = useId();
  const heldLine = (reason: HeldReason | undefined) => ({
    reason: reason ?? { line: "", kind: "waiting" as const },
    id: launchBlockedReasonId,
    testId: "launch-blocked-reason",
  });
  const launchBlockedReason = acceptorLaunchBlockedReason(
    verdict,
    editorState,
    linkageTerms,
    {
      // An accept ends in a live two-party session however it runs, so the
      // launch is held while the browser reports no network -- named in the same
      // line every other blocker speaks through.
      offline: !online,
      deduplicatePairRefused,
      deduplicateChangedAfterConsent,
      connectionBlocked,
      ...(connectionHeld !== undefined ? { connectionHeld } : {}),
      exchangeFilesProblems,
      connectionTuningProblems,
      runDiagnosticsProblems,
      receiptsProblems,
      ...(signingIdentityDivergence !== undefined
        ? { signingIdentityDivergence }
        : {}),
      blankColumns: stoppedByBlank,
    },
  );
  const launchDisabled = launchBlockedReason !== undefined;
  const keptLaunchBlockedReason = acceptorKeptLaunchBlockedReason({
    offline: !online,
    deduplicatePairRefused,
    deduplicateChangedAfterConsent,
    connectionBlocked,
    ...(connectionHeld !== undefined ? { connectionHeld } : {}),
    exchangeFilesProblems: [],
    connectionTuningProblems,
    runDiagnosticsProblems,
    receiptsProblems: [],
  });
  // One live region for the verdict and what holds Start, as shown: the two can
  // change at the same moment, when one region could cut the other off. The
  // reason waits while a field is typed in, as a connection's account is.
  const spokenReason = useSettledAfterTyping(
    keptConfiguration !== undefined
      ? (keptLaunchBlockedReason?.line ?? "")
      : launchBlockedReason?.line === blankVerdict?.message
        ? ""
        : (launchBlockedReason?.line ?? ""),
  );
  const announcement = useSpokenAfterOthers(
    [
      ...(keptConfiguration !== undefined
        ? []
        : [blankVerdict?.announcement ?? verdict.announcement]),
      spokenReason,
    ]
      .filter((part) => part !== "")
      .join(" "),
    AFTER_OTHER_LINES_MS,
  );

  // Over a kept alcove.yaml, the file's own columns and cleaning govern the
  // run, so the step shows what the CLI's review stated of them and offers
  // no control the run would ignore.
  if (keptConfiguration !== undefined) {
    return (
      <>
        <button type="button" className={styles.backlink} onClick={onBack}>
          {"←"} Choose a different file
        </button>
        <p className={`${styles.eyebrow} ${styles.stepEyebrow}`}>Step 3 of 3</p>
        <h1 tabIndex={-1} ref={headingRef}>
          Confirm your columns
        </h1>
        <p className={`${styles.small} ${styles.sub}`}>{KEPT_COLUMNS_INTRO}</p>
        <Stack>
          <Paper withBorder p="md">
            <Text size="sm" fw={600} mb={4}>
              What you will send to your partner
            </Text>
            <Text size="xs">
              <ReviewLine line={keptColumnsReviewLine(keptConfiguration)} />
            </Text>
          </Paper>
          {connectionSection !== undefined && (
            <Paper withBorder p="md">
              <Text component="h2" fz="sm" fw={600} mt={0} mb="xs">
                Connect to your partner&apos;s SFTP server
              </Text>
              {connectionSection}
            </Paper>
          )}
          {exchangeFilesSection !== undefined && (
            <Paper withBorder p="md">
              {exchangeFilesSection}
            </Paper>
          )}
        </Stack>
        {startWarning}
        <StepFoot held={heldLine(keptLaunchBlockedReason)}>
          <Button
            onClick={onLaunch}
            disabled={keptLaunchBlockedReason !== undefined}
            aria-describedby={
              keptLaunchBlockedReason !== undefined
                ? launchBlockedReasonId
                : undefined
            }
          >
            Start exchange
          </Button>
          <VisuallyHidden role="status" data-testid="verdict-announcement">
            {announcement}
          </VisuallyHidden>
        </StepFoot>
      </>
    );
  }

  return (
    <>
      <button type="button" className={styles.backlink} onClick={onBack}>
        {"←"} Choose a different file
      </button>
      <p className={`${styles.eyebrow} ${styles.stepEyebrow}`}>Step 3 of 3</p>
      <h1 tabIndex={-1} ref={headingRef}>
        Confirm your columns
      </h1>
      <p className={`${styles.small} ${styles.sub}`}>
        Confirm what each column in your file is and what should be done with
        it.{" "}
        {/* The bound on what leaves, stated where the operator starts marking
            columns. Its exception clause drops when the payload step sends nothing:
            naming the marked columns as the thing that goes would promise a
            disclosure the run does not make, on the screen where those marks are
            being set. The panel below states the same bound with its reason. */}
        {partnerReceivesResult
          ? 'Nothing here is sent to your partner except the columns set to a use ending "sent to your partner".'
          : "Nothing here is sent to your partner."}
      </p>

      <Stack>
        {/* The verdict's VISIBLE alert renders immediately (no flash or layout
            shift). This wrapper is NOT a live region and its inner Alert is
            role="presentation", so nothing here announces directly; the spoken
            verdict is voiced by the deferred polite region below, decoupled so a
            verdict already present on mount is announced as an empty -> non-empty
            transition. */}
        <div data-testid="verdict">
          {verdict.kind === "blocked" ? (
            <Alert
              role="presentation"
              color="error"
              icon={<IconAlertCircle aria-hidden />}
              title={verdict.title}
            >
              None of the agreed linkage keys can be satisfied by your columns,
              so no matches are possible. Set the columns below to the missing
              field types, then this will clear.
              {verdict.delimiterRemedy !== "" && ` ${verdict.delimiterRemedy}`}
            </Alert>
          ) : verdict.kind === "partial" ? (
            <Alert
              role="presentation"
              color="warn"
              icon={<IconAlertTriangle aria-hidden />}
              title={verdict.title}
            >
              This exchange will not run until your columns cover every agreed
              key. Map more columns below, or agree new terms with your partner.
              {verdict.delimiterRemedy !== "" && ` ${verdict.delimiterRemedy}`}
            </Alert>
          ) : blankVerdict !== undefined ? (
            <Alert
              role="presentation"
              color="warn"
              icon={<IconAlertTriangle aria-hidden />}
              title={blankVerdict.title}
            >
              {blankVerdict.message}
            </Alert>
          ) : (
            <Alert
              role="presentation"
              color="success"
              icon={<IconCircleCheck aria-hidden />}
              title={verdict.title}
            />
          )}
        </div>
        {/* The step's announcement channel: a stable polite region whose deferred
            text reaches assistive tech without fighting the heading focus on mount. */}
        <VisuallyHidden
          role="status"
          aria-live="polite"
          aria-atomic="true"
          data-testid="verdict-announcement"
        >
          {announcement}
        </VisuallyHidden>

        {/* A warning, not an error: the remedy is the partner's, not a column
            remap here. Static (the terms' rules do not change as the operator
            edits), so not a live region. */}
        {deadKeyAlert !== undefined && (
          <Alert
            role="note"
            color="warn"
            icon={<IconAlertTriangle aria-hidden />}
            title={deadKeyAlert.title}
          >
            {deadKeyAlert.message}
          </Alert>
        )}

        {/* Directly under the verdict, co-located because it is what the operator
            acts on next: the quick-fix remap, for each field type still missing
            and each one supplied here. */}
        {mapperEntries.length > 0 && (
          <Paper withBorder p="md">
            <Text size="sm" fw={600} mb="xs">
              {fieldsMissing
                ? "Map a column to each missing field"
                : "Columns you mapped to missing fields"}
            </Text>
            <Stack gap="sm">
              {mapperEntries.map((entry) => (
                // A native <select> (like the inviter's Matching & sharing table),
                // not a Mantine portal dropdown: the mockup shows a native select
                // here, and the console's responsive grid drives a ResizeObserver loop
                // that mispositions a portalled dropdown. The first option is a
                // disabled placeholder so no column is preselected for a missing
                // field.
                <NativeSelect
                  key={`${entry.type} ${entry.field ?? ""}`}
                  label={entry.label}
                  description={entry.description}
                  value={entry.column}
                  data={[
                    { value: "", label: "Choose a column", disabled: true },
                    ...columns.map((column) => ({
                      // The option's VALUE stays the raw header -- it is the
                      // identity `onRemap` binds the field to; only the label is a
                      // display string.
                      value: column,
                      label: isolatedColumnName(column),
                    })),
                  ]}
                  onChange={(event) => {
                    const columnName = event.currentTarget.value;
                    if (columnName === "") return;
                    setEditNotice("");
                    onRemap(entry, columnName);
                  }}
                />
              ))}
            </Stack>
          </Paper>
        )}
        {partnerNote !== undefined && (
          <DisclosureSection
            label="A note for your partner"
            open={partnerNoteOpen}
            onToggle={setPartnerNoteOpen}
          >
            <Text size="sm" my="xs">
              If your file cannot cover these keys, send your partner this note.
              It names the keys by field type only, with no data or column
              names.
            </Text>
            <CopyableCode
              code={partnerNote}
              ariaLabel="a note for your partner"
              wrap
            />
          </DisclosureSection>
        )}
        {/* The marks differ from the invitation's expected list. The partner's
            run is offered the difference as a terms change before any data
            moves, so this informs and does not hold the launch. Not a live
            region: the grid below already voices the disclosed set. */}
        {declarationConflict !== undefined && (
          <Alert
            role="note"
            color="info"
            icon={<IconInfoCircle aria-hidden />}
            title={declarationConflict.title}
          >
            {declarationConflict.sentButNotDeclared.length > 0 && (
              <>
                {declarationConflict.declaredButNotSent.length > 0 && (
                  <Text size="sm">Sent, but not in the invitation:</Text>
                )}
                <MarkedColumnList
                  names={declarationConflict.sentButNotDeclared}
                />
              </>
            )}
            {declarationConflict.declaredButNotSent.length > 0 && (
              <>
                {declarationConflict.sentButNotDeclared.length > 0 && (
                  <Text size="sm">In the invitation, but not sent:</Text>
                )}
                {/* The invitation's OWN names, which the model has already
                    escaped for this sink, and bounded by count. Keyed by
                    position: a static list, rebuilt whole. */}
                <List size="sm" withPadding listStyleType="circle" my={4}>
                  {shownDeclaredGaps.map((gap, index) => (
                    <List.Item key={index}>
                      {gap.displayName}
                      {!gap.inFile && " - not a column in this file"}
                    </List.Item>
                  ))}
                </List>
                {unshownDeclaredCount > 0 && (
                  <Text size="sm" mb={4}>
                    {unshownDeclaredNamesLine(unshownDeclaredCount)}
                  </Text>
                )}
              </>
            )}
            Before any data is sent, your partner&apos;s run is asked to accept
            the difference; a partner that cannot answer stops the exchange
            there.
            {declarationConflict.declaredButNotSent.length > 0 && wideningOffer}
          </Alert>
        )}

        {/* A marked column whose name is too long to include: the exchange refuses
            it before any data moves, so it is stated beside the marks that decide
            it and directly above the grid whose rows are the file's columns.
            Located by position rather than named -- an offending name is longer
            than a notice can show. Not a live region: the blocked-reason line
            beside the launch button speaks for the gate. */}
        {overlongAlert !== undefined && (
          <Alert
            role="note"
            color="error"
            icon={<IconAlertCircle aria-hidden />}
            title={overlongAlert.title}
          >
            {overlongAlert.message}
          </Alert>
        )}

        {/* What the parse removed from the operator's own header, stated where
            they confirm the columns: this is the screen the names they are about
            to match and send are read off. Located by position rather than named,
            since echoing the name would put the removed characters back into the
            notice. */}
        {sanitizedNotice !== undefined && (
          <Alert
            role="note"
            color="info"
            icon={<IconInfoCircle aria-hidden />}
            title={sanitizedNotice.title}
          >
            {sanitizedNotice.message}
          </Alert>
        )}

        <MetadataGrid
          metadata={columnsState.metadata}
          onColumnType={(column, type) =>
            applyColumnEdit(setColumnType(columnsState.metadata, column, type))
          }
          onColumnDisclosure={(column, choice) =>
            applyColumnEdit(
              setColumnDisclosure(columnsState.metadata, column, choice),
            )
          }
          sendSummary={
            partnerReceivesResult
              ? columnsSentSummary(disclosed)
              : OUTBOUND_SEND_NO_PAYLOAD_SENTENCE
          }
          editNotice={editNotice}
          rowLabelColumn={
            labelingMetadata.find((column) => column.role === "identifier")
              ?.name
          }
          blankColumns={
            blankColumns && {
              ...blankColumns,
              onAllowed: (column, allowed) => {
                setEditNotice("");
                blankColumns.onAllowed(column, allowed);
              },
            }
          }
        />

        {!fieldsMissing && (
          <Paper withBorder p="md">
            <Text size="sm" fw={600} mb={4}>
              What you will send to your partner
            </Text>
            {!partnerReceivesResult ? (
              // The direction answers this panel ahead of the operator's own marks,
              // so it takes the slot rather than qualifying a list beneath it, and
              // renders at normal weight (not the dimmed empty-state voice): it is a
              // statement about what leaves, not an absence of one.
              <Text size="xs">{OUTBOUND_SEND_NO_PAYLOAD_SENTENCE}</Text>
            ) : disclosed.length === 0 ? (
              <Text size="xs" c="dimmed">
                No additional columns. Your columns are used only to find
                matches; for each matched row you receive the columns your
                partner marks as sent.
              </Text>
            ) : (
              <Text size="xs">
                {/* The operator's OWN CSV headers, shown through the same
                    ColumnName every column-name surface on this screen uses, so
                    the name here reads exactly as it does in the grid row the
                    operator marked. This sentence puts copy in one text block
                    with the names -- separators and full stop -- so the isolate
                    class's residual reaches something here (what the isolation
                    does not contain is stated on ColumnName); the reordering is
                    driven in accept.test.ts's panel measurement. */}
                For each matched row:{" "}
                {disclosed.map((column, index) => (
                  <Fragment key={column}>
                    {index > 0 && ", "}
                    <ColumnName name={column} />
                  </Fragment>
                ))}
                .
              </Text>
            )}
          </Paper>
        )}

        {!standardizationValid && (
          <Text size="xs" c="error" role="alert">
            Finish, fix, or remove the highlighted cleaning steps before
            continuing.
          </Text>
        )}

        {connectionSection !== undefined && (
          <Paper withBorder p="md">
            <Text component="h2" fz="sm" fw={600} mt={0} mb="xs">
              Connect to your partner&apos;s SFTP server
            </Text>
            {connectionSection}
          </Paper>
        )}

        {exchangeFilesSection !== undefined && (
          <Paper withBorder p="md">
            {exchangeFilesSection}
          </Paper>
        )}
      </Stack>

      {startWarning}
      <StepFoot
        reset={{
          resets: ACCEPTOR_RESET_STATEMENT,
          onReset: () => {
            setEditNotice("");
            onReset();
          },
        }}
        held={heldLine(launchBlockedReason)}
      >
        <Button
          onClick={onLaunch}
          disabled={launchDisabled}
          aria-describedby={
            launchBlockedReason !== undefined
              ? launchBlockedReasonId
              : undefined
          }
        >
          Start exchange
        </Button>
      </StepFoot>
    </>
  );
}

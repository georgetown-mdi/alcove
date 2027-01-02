import { Button, VisuallyHidden } from "@mantine/core";

import { blankColumnsProblem, notAllowedBlank } from "@psi/blankColumns";

import {
  AFTER_OTHER_LINES_MS,
  useSpokenAfterOthers,
} from "@components/useDeferredAnnouncement";
import { MetadataGrid, columnsSentSummary } from "@components/MetadataGrid";
import { ColumnName } from "@components/ColumnName";

import {
  disclosedColumnNames,
  payloadSendStatedFromMetadata,
} from "@alcove/linkage-terms/metadata";

import { OWN_RESULT_FILE_LOCAL_NOTICE } from "@psi/ownColumnsModel";
import { outputForDirection } from "@psi/authoring/advancedInviteTypes";

import styles from "@styles/app.module.css";

import { ExchangeProducesField } from "./ExchangeProducesField";
import { MatchingKeyField } from "./MatchingKeyField";
import { OwnColumnsChoiceField } from "./OwnColumnsChoiceField";
import { StepFoot } from "./StepFoot";

import type {
  CommonIdField,
  OutputDirection,
} from "@psi/authoring/advancedInvite";
import type { Algorithm } from "@alcove/linkage-terms/algorithm";
import type { BlankColumnsControl } from "@psi/blankColumns";
import type { DisclosureChoice } from "@psi/metadataEditing";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { OwnColumnsChoice } from "@psi/ownColumnsModel";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { StatedTerms } from "@psi/inviterModel";

/**
 * Step 2 of the inviter spine -- the one mandatory review: what the exchange
 * produces and for whom ({@link ExchangeProducesField}), then what each column
 * is and what it is used for, which together decide exactly what the partner
 * can ever see. Presentational over the host's draft; edits go up through the
 * callbacks, and the single-identifier rule's demotions, what a method change
 * stopped sending, and the problems an edit raised come back down as
 * `announcement`.
 *
 * The grid ({@link MetadataGrid}), the chip list, and the demotion `announcement`
 * its caller composes all pass the operator's own CSV headers through
 * {@link ColumnName} / `isolatedColumnName` -- the same treatment the ledger's
 * send row uses -- so a header cannot read one way where its
 * disclosure is set and another in the chips, the sentence, the notice, or the
 * rail. That module documents what the isolation does and does not cover: a sink
 * here that puts literal copy in one text block with the names -- the notice's
 * separators and its trailing sentence, the summary the live region speaks -- is
 * where the residual lands, and the notice is driven in
 * test/browser/inviterSharing.test.ts.
 *
 * "Your own result file" closes the step: the own-columns choice
 * ({@link OwnColumnsChoiceField}) and the matched-key one
 * ({@link MatchingKeyField}), with one statement that neither changes anything
 * for the partner. This is the one step about columns, and the only one every
 * build and every transport shows, so which columns the operator keeps belongs
 * beside which ones they send. The section follows the send summary rather than
 * the grid's rows, since its choices are about the whole file. A count-only
 * exchange writes no result file, so the section is not rendered for it.
 */
export function MatchingSharingSection({
  algorithm,
  onAlgorithm,
  direction,
  onDirection,
  metadata,
  openedTerms,
  onColumnType,
  onColumnDisclosure,
  commonIds,
  unusedCommonIds = [],
  onCommonIdName,
  ownColumns,
  ownColumnsMetadata = metadata,
  onOwnColumns,
  matchingKey,
  onMatchingKey,
  blankColumns,
  announcement,
  raisedProblems,
  onContinue,
}: {
  algorithm: Algorithm;
  onAlgorithm: (algorithm: Algorithm) => void;
  direction: OutputDirection;
  onDirection: (direction: OutputDirection) => void;
  metadata: Metadata;
  /** The terms and column roles of an opened configuration the steps left
   * unchanged, which its run sends columns by: the columns named as sent are
   * then these, not the grid's. */
  openedTerms?: Pick<StatedTerms, "linkageTerms" | "metadata">;
  onColumnType: (columnName: string, type: SemanticType) => void;
  onColumnDisclosure: (columnName: string, choice: DisclosureChoice) => void;
  /** The common ID fields the columns declare, each named in a row under the
   * column it reads (`CommonIdRows`). */
  commonIds: ReadonlyArray<CommonIdField>;
  /** The columns set to Common ID to say no matching key uses
   * (`unusedCommonIds`, `@psi/inviterEditor`). */
  unusedCommonIds?: ReadonlyArray<string>;
  onCommonIdName: (name: string, typed: string) => void;
  /** Which of this party's own columns its result file holds beside the
   * partner's values, or undefined where these terms give it no result table to
   * write into -- a count-only exchange, or one handing the result to the
   * partner alone. The control is then not rendered: there is nothing for the
   * choice to act on ({@link ownColumnsActionable}). */
  ownColumns: OwnColumnsChoice | undefined;
  /** The metadata the own-columns control and the table's use labels read,
   * where the run's differs from the grid's (`metadataLabelingRows`). */
  ownColumnsMetadata?: Metadata;
  onOwnColumns: (choice: OwnColumnsChoice) => void;
  /** Whether this party's result file names the key each pair matched on, and
   * why these terms cannot write it, if they cannot
   * ({@link MatchingKeyField}). */
  matchingKey: {
    chosen: boolean;
    withheld: MatchingKeyUnavailableReason | undefined;
  };
  onMatchingKey: (chosen: boolean) => void;
  /** The "May be blank" checkbox under each blank column
   * (`BlankColumnRow`); absent where the app offers none. */
  blankColumns?: BlankColumnsControl;
  /** The notice from the last edit on this step, announced politely and
   * rendered under the table; empty when that edit changed nothing else. */
  announcement: string;
  /** The problems the last edit raised, which the work column lists whole above
   * the heading: what is announced of them, and the line shown in its place
   * under the table. Absent where the edit raised none. */
  raisedProblems?: { announced: string; shown: string } | undefined;
  onContinue: () => void;
}) {
  const setToSend = disclosedColumnNames(openedTerms?.metadata ?? metadata);
  const sent = payloadSendStatedFromMetadata(
    openedTerms?.linkageTerms ?? {
      algorithm,
      output: outputForDirection(direction),
    },
  )
    ? setToSend
    : [];
  const setToSendHere = disclosedColumnNames(metadata);
  const rowLabelColumn = ownColumnsMetadata.find(
    (column) => column.role === "identifier",
  )?.name;

  // The row and the Problems entry that name a blank column appear when the
  // sweep of the file ends, which no focus or edit of the person's marks.
  const blank = notAllowedBlank(
    blankColumns?.blank ?? [],
    blankColumns?.allowed,
  );
  const blankAnnouncement = useSpokenAfterOthers(
    blank.length === 0
      ? ""
      : `Problem: ${blankColumnsProblem(blank, blankColumns?.offersLastFourType)}`,
    AFTER_OTHER_LINES_MS,
  );
  return (
    <>
      <p className={`${styles.eyebrow} ${styles.stepEyebrow}`}>Step 2 of 3</p>
      <h1 tabIndex={-1}>Matching &amp; sharing</h1>
      <ExchangeProducesField
        algorithm={algorithm}
        onAlgorithm={onAlgorithm}
        direction={direction}
        onDirection={onDirection}
      />
      <h2>How each column is used</h2>
      <p>Confirm what each column is and what it is used for.</p>
      <MetadataGrid
        metadata={metadata}
        onColumnType={onColumnType}
        onColumnDisclosure={onColumnDisclosure}
        sendSummary={columnsSentSummary(sent)}
        editNotice={
          <>
            {announcement}
            {raisedProblems !== undefined && (
              <>
                {announcement !== "" && " "}
                <VisuallyHidden component="span">
                  {raisedProblems.announced}
                </VisuallyHidden>
                <span aria-hidden>{raisedProblems.shown}</span>
              </>
            )}
          </>
        }
        rowLabelColumn={rowLabelColumn}
        commonIds={{
          fields: commonIds,
          unused: unusedCommonIds,
          onName: onCommonIdName,
        }}
        blankColumns={blankColumns}
      />
      <VisuallyHidden
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="blank-columns-announcement"
      >
        {blankAnnouncement}
      </VisuallyHidden>
      {sent.length > 0 ? (
        <>
          <p>
            For each row in your file that matches, you will send your partner
            these elements:
          </p>
          <ul className={styles.columnChips}>
            {sent.map((column) => (
              <li key={column} className={styles.mono}>
                <ColumnName name={column} />
              </li>
            ))}
          </ul>
          <p className={`${styles.small} ${styles.sub}`}>
            {sent.every((column) => setToSendHere.includes(column)) &&
              'You can change these with the "How it is used" selects above. '}
            Your partner never receives the values in your non-matching rows.
          </p>
        </>
      ) : (
        <div className={styles.stateInset}>
          <p className={styles.stateLabel}>
            No columns are sent to your partner
          </p>
          <p className={styles.small} style={{ margin: 0 }}>
            {algorithm !== "psi-c" &&
            direction === "inviter" &&
            setToSend.length > 0
              ? "Only you receive the matched results, so the columns set to " +
                "be sent are not sent. To send them, change who receives the " +
                "matched results."
              : "Your file's columns are used only to find matches."}
          </p>
        </div>
      )}
      {matchingKey.withheld !== "count-only" && (
        <>
          <h2>Your own result file</h2>
          {ownColumns !== undefined && (
            <>
              <p className={`${styles.small} ${styles.sub}`}>
                {OWN_RESULT_FILE_LOCAL_NOTICE}
              </p>
              <OwnColumnsChoiceField
                metadata={ownColumnsMetadata}
                choice={ownColumns}
                onChange={onOwnColumns}
              />
            </>
          )}
          <MatchingKeyField
            chosen={matchingKey.chosen}
            withheld={matchingKey.withheld}
            onChange={onMatchingKey}
          />
        </>
      )}
      <StepFoot>
        <Button onClick={onContinue}>Continue to review &amp; create</Button>
      </StepFoot>
    </>
  );
}

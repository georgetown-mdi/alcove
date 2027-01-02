import { Fragment, useEffect, useRef, useState } from "react";

import { Button, NativeSelect, VisuallyHidden } from "@mantine/core";

import {
  SEMANTIC_TYPE_LABELS,
  disclosureOf,
  disclosureOptions,
  hasMultipleIdentifiers,
} from "@psi/metadataEditing";

import { blankColumnsProblem, notAllowedBlank } from "@psi/blankColumns";

import {
  AFTER_OTHER_LINES_MS,
  useDeferredAnnouncement,
  useSpokenAfterOthers,
} from "@components/useDeferredAnnouncement";
import { ColumnName, isolatedColumnName } from "@components/ColumnName";
import { BlankColumnRow } from "@components/BlankColumnRow";

import {
  disclosedColumnNames,
  payloadSendStatedFromMetadata,
} from "@alcove/linkage-terms/metadata";
import { unusedCommonIdNote } from "@alcove/standardization/standardization";

import { OWN_RESULT_FILE_LOCAL_NOTICE } from "@psi/ownColumnsModel";
import { outputForDirection } from "@psi/authoring/advancedInviteTypes";

import styles from "@styles/app.module.css";

import { CommonIdNameInput } from "./CommonIdNameInput";
import { ExchangeProducesField } from "./ExchangeProducesField";
import { MatchingKeyField } from "./MatchingKeyField";
import { OwnColumnsChoiceField } from "./OwnColumnsChoiceField";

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

/** Where the web app and the console add a matching key. */
const ADD_KEY_PLACE = "expert authoring under Customize > Matching keys";

const SEMANTIC_TYPES = Object.keys(SEMANTIC_TYPE_LABELS) as Array<SemanticType>;

/**
 * Step 2 of the inviter spine -- the one mandatory review: what the exchange
 * produces and for whom ({@link ExchangeProducesField}), then what each column
 * is and what it is used for, which together decide exactly what the partner
 * can ever see. Presentational over the host's draft; edits go up through the
 * callbacks, and the single-identifier rule's demotions, what a method change
 * stopped sending, and the problems an edit raised come back down as
 * `announcement`.
 *
 * The grid's row headers and its two control labels, the chip list, the summary
 * its live region speaks, and the demotion `announcement` its caller composes all
 * pass the operator's own CSV headers through {@link ColumnName} /
 * {@link isolatedColumnName} -- the same treatment the ledger's send row and the
 * acceptor's confirm-columns grid use -- so a header cannot read one way where its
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
   * column it reads ({@link CommonIdNameInput}). */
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
   * ({@link BlankColumnRow}); absent where the app offers none. */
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

  // The visible send set lives in the ledger and the extra-data block, which
  // cannot speak for the selects; this debounced region voices the new set as
  // it changes, computed from the same predicate the run transmits on. The
  // timer clears on every change and on unmount, so an edit burst announces
  // once.
  const summary =
    sent.length === 0
      ? "No columns will be sent to your partner."
      : `Columns sent to your partner: ${sent.map(isolatedColumnName).join(", ")}.`;
  const [summaryAnnouncement, setSummaryAnnouncement] = useState("");
  const summaryRef = useRef(summary);
  summaryRef.current = summary;
  useEffect(() => {
    const handle = setTimeout(
      () => setSummaryAnnouncement(summaryRef.current),
      600,
    );
    return () => clearTimeout(handle);
  }, [summary]);

  // The two-identifier conflict's visible surfaces are the hint under the table
  // and the work column's Problems entry; this deferred region is its audible
  // half, voiced even when a seed mounts already in conflict.
  const multipleIdentifiers = hasMultipleIdentifiers(metadata);
  const conflictAnnouncement = useDeferredAnnouncement(
    multipleIdentifiers ? "Problem: choose a single record identifier." : "",
  );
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
      <div className={styles.tableScroll}>
        <table className={`${styles.dataTable} ${styles.columnGrid}`}>
          <caption className={styles.visuallyHidden}>
            Your columns: type and use
          </caption>
          <thead>
            <tr>
              <th scope="col">Column</th>
              <th scope="col">Type</th>
              <th scope="col">How it is used</th>
            </tr>
          </thead>
          <tbody>
            {metadata.map((column) => (
              <Fragment key={column.name}>
                <tr>
                  <th
                    scope="row"
                    className={`${styles.mono} ${styles.rowHeader}`}
                  >
                    <ColumnName name={column.name} />
                  </th>
                  <td>
                    <NativeSelect
                      aria-label={`Type for ${isolatedColumnName(column.name)}`}
                      value={column.type}
                      data={SEMANTIC_TYPES.map((type) => ({
                        value: type,
                        label: SEMANTIC_TYPE_LABELS[type],
                      }))}
                      onChange={(event) =>
                        onColumnType(
                          column.name,
                          event.currentTarget.value as SemanticType,
                        )
                      }
                    />
                  </td>
                  <td>
                    <NativeSelect
                      aria-label={`How ${isolatedColumnName(column.name)} is used`}
                      value={disclosureOf(column)}
                      data={disclosureOptions(
                        column,
                        column.name === rowLabelColumn,
                      )}
                      onChange={(event) =>
                        onColumnDisclosure(
                          column.name,
                          event.currentTarget.value as DisclosureChoice,
                        )
                      }
                    />
                  </td>
                </tr>
                {commonIds
                  .filter((field) => field.column === column.name)
                  .map((field, at) => (
                    <tr key={at}>
                      <td colSpan={3}>
                        <CommonIdNameInput
                          field={field}
                          onChange={(typed) =>
                            onCommonIdName(field.name, typed)
                          }
                        />
                      </td>
                    </tr>
                  ))}
                {unusedCommonIds.includes(column.name) && (
                  <tr>
                    <td colSpan={3} className={`${styles.small} ${styles.sub}`}>
                      {unusedCommonIdNote(
                        "matching key",
                        isolatedColumnName(column.name),
                        ADD_KEY_PLACE,
                      )}
                    </td>
                  </tr>
                )}
                {blankColumns !== undefined && (
                  <BlankColumnRow
                    column={column.name}
                    control={blankColumns}
                    row={(content) => (
                      <tr>
                        <td colSpan={3}>{content}</td>
                      </tr>
                    )}
                  />
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
      {multipleIdentifiers && (
        <p className={`${styles.small} ${styles.sub}`}>
          Only one column can be the record identifier. Choose a single column
          that you can use to import the data back into your system.
        </p>
      )}
      {/* Always mounted so assistive tech observes content changes; kept
          separate from the hint above so clearing a notice never re-announces
          the hint. */}
      <p
        className={`${styles.small} ${styles.sub}`}
        aria-live="polite"
        aria-atomic="true"
      >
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
      </p>
      <VisuallyHidden role="status" aria-live="polite" aria-atomic="true">
        {summaryAnnouncement}
      </VisuallyHidden>
      <VisuallyHidden role="status" aria-live="polite" aria-atomic="true">
        {conflictAnnouncement}
      </VisuallyHidden>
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
      <div className={styles.workFoot}>
        <Button onClick={onContinue}>Continue to review &amp; create</Button>
      </div>
    </>
  );
}

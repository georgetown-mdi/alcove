import { useRef, useState } from "react";

import { FileButton } from "@mantine/core";

import { BusyButton } from "@components/BusyButton";
import { DATA_FILE_ACCEPT } from "@components/csvIntake";
import { StatusRegion } from "@components/StatusRegion";
import { TermsChangeDelta } from "@components/TermsChangeDelta";
import { managedColumnsChoosable } from "@psi/managed/managedTermsFieldChoices";

import styles from "@styles/app.module.css";

import {
  CHOOSE_OTHER_TERMS_INPUT_FILE_LABEL,
  CHOOSE_TERMS_INPUT_FILE_LABEL,
  READING_TERMS_INPUT_TEXT,
  TERMS_INPUT_COVERS_TEXT,
  TERMS_INPUT_FILE_TEXT,
  termsNoColumnNotes,
  termsNotAcceptableText,
  wrongInputFile,
} from "./managedTermsReviewModel";
import { ManagedNewTerms, ManagedTermsSummary } from "./ManagedTermsSummary";
import { ManagedTermsFieldList } from "./ManagedTermsFieldList";
import { NO_DECLARED_COLUMNS_TEXT } from "./managedTermsUpdateModel";

import type { ManagedTermsReview } from "./useManagedTermsReview";
import type { TermsDelta } from "@alcove/exchange/linkageTermsNegotiation";

/**
 * A partner's changed terms under review: what they change, the new terms, the
 * input file they are checked against, the column each field is read from, and
 * why they cannot be accepted. Terms the exchange cannot take have no new
 * document to compare, so the run's own list of differences stands in for the
 * summary. The panel that shows it offers Accept only where `review.offered`.
 * The partner's names arrive raw and are escaped where they are shown.
 */
export function ManagedTermsReviewBody({
  delta,
  review,
}: {
  delta: TermsDelta;
  review: ManagedTermsReview;
}) {
  const { decision, header, offered, reading } = review;
  const wrongFile =
    decision?.acceptable === false &&
    header !== undefined &&
    wrongInputFile(decision.before, header.columns);
  const blocked = wrongFile
    ? NO_DECLARED_COLUMNS_TEXT
    : termsNotAcceptableText(review);
  const notes =
    decision === undefined || wrongFile
      ? []
      : termsNoColumnNotes(decision, managedColumnsChoosable(decision.before));
  return (
    <>
      {decision === undefined ? (
        <TermsChangeDelta delta={delta} escaped={false} />
      ) : (
        <>
          <ManagedTermsSummary decision={decision} />
          <ManagedNewTerms decision={decision} />
        </>
      )}
      {review.choose !== undefined && <TermsInputFile review={review} />}
      {decision !== undefined && !wrongFile && review.lines.length > 0 && (
        <ManagedTermsFieldList
          lines={review.lines}
          counts={review.counts}
          choosable={managedColumnsChoosable(decision.before)}
          onPick={review.pick}
        />
      )}
      <StatusRegion>
        {reading && <p className={styles.small}>{READING_TERMS_INPUT_TEXT}</p>}
        {offered !== undefined && header !== undefined && (
          <p className={styles.small}>{TERMS_INPUT_COVERS_TEXT}</p>
        )}
        {blocked !== undefined && <p className={styles.small}>{blocked}</p>}
        {notes.map((note) => (
          <p key={note} className={styles.small}>
            {note}
          </p>
        ))}
      </StatusRegion>
    </>
  );
}

/** The control that takes the input file where the folder's cannot be used.
 * `text` is what it is asked for. */
export function TermsInputFile({
  review,
  text = TERMS_INPUT_FILE_TEXT,
}: {
  review: Pick<ManagedTermsReview, "choose" | "header" | "inputFailure">;
  text?: string;
}) {
  const [reading, setReading] = useState(false);
  const resetFileChoice = useRef<() => void>(null);
  const { choose, header, inputFailure } = review;
  return (
    <div className={styles.termsInputFile}>
      {header === undefined && <p className={styles.small}>{text}</p>}
      <FileButton
        accept={DATA_FILE_ACCEPT}
        resetRef={resetFileChoice}
        disabled={reading}
        onChange={(file) => {
          resetFileChoice.current?.();
          if (file === null || choose === undefined) return;
          setReading(true);
          void choose(file).finally(() => setReading(false));
        }}
      >
        {(props) => (
          <BusyButton {...props} mt="xs" variant="default" busy={reading}>
            {header === undefined
              ? CHOOSE_TERMS_INPUT_FILE_LABEL
              : CHOOSE_OTHER_TERMS_INPUT_FILE_LABEL}
          </BusyButton>
        )}
      </FileButton>
      <StatusRegion>
        {!reading && inputFailure !== undefined && (
          <p className={styles.small}>{inputFailure}</p>
        )}
      </StatusRegion>
    </div>
  );
}

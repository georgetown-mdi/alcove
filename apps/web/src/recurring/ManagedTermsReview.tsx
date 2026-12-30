import { useRef, useState } from "react";

import { FileButton } from "@mantine/core";

import { BusyButton } from "@components/BusyButton";
import { StatusRegion } from "@components/StatusRegion";
import { TermsChangeDelta } from "@components/TermsChangeDelta";

import styles from "@styles/app.module.css";

import {
  CHOOSE_TERMS_INPUT_FILE_LABEL,
  READING_TERMS_INPUT_TEXT,
  TERMS_INPUT_FILE_TEXT,
  termsNoColumnNotes,
  termsNotAcceptableText,
} from "./managedTermsReviewModel";
import {
  NO_DECLARED_COLUMNS_TEXT,
  inputFileNewColumns,
} from "./managedTermsUpdateModel";

import type { ManagedTermsReview } from "./useManagedTermsReview";
import type { TermsDelta } from "@alcove/exchange/linkageTermsNegotiation";

/**
 * A partner's changed terms under review: the differences, the input file they
 * are checked against, and why they cannot be accepted. The panel that shows it
 * offers Accept only where `review.decision.acceptable`. The partner's names
 * arrive raw and are escaped where they are shown.
 */
export function ManagedTermsReviewBody({
  delta,
  review,
}: {
  delta: TermsDelta;
  review: ManagedTermsReview;
}) {
  const { decision, header, reading } = review;
  const wrongFile =
    decision?.acceptable === false &&
    header !== undefined &&
    decision.before.metadata !== undefined &&
    inputFileNewColumns(decision.before, header.columns).noneDeclared;
  const blocked = wrongFile
    ? NO_DECLARED_COLUMNS_TEXT
    : termsNotAcceptableText(review);
  const notes =
    decision === undefined || wrongFile ? [] : termsNoColumnNotes(decision);
  return (
    <>
      <TermsChangeDelta delta={delta} escaped={false} />
      {review.choose !== undefined && <TermsInputFile review={review} />}
      <StatusRegion>
        {reading && <p className={styles.small}>{READING_TERMS_INPUT_TEXT}</p>}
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

/** The control that takes the input file where the folder's cannot be used. */
function TermsInputFile({ review }: { review: ManagedTermsReview }) {
  const [reading, setReading] = useState(false);
  const resetFileChoice = useRef<() => void>(null);
  const { choose, inputFailure } = review;
  return (
    <div>
      <p className={styles.small}>{TERMS_INPUT_FILE_TEXT}</p>
      <FileButton
        accept="text/csv,.csv"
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
            {CHOOSE_TERMS_INPUT_FILE_LABEL}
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

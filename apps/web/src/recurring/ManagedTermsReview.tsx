import { useRef, useState } from "react";

import { FileButton, NativeSelect, Stack } from "@mantine/core";

import { termsStatingDeclaredPayloadSend } from "@alcove/linkage-terms/metadata";

import { BusyButton } from "@components/BusyButton";
import { InvitationTerms } from "@components/InvitationTerms";
import { StatusRegion } from "@components/StatusRegion";
import { TermsChangeDelta } from "@components/TermsChangeDelta";
import { isolatedColumnName } from "@components/ColumnName";
import { managedMetadataOver } from "@psi/managed/managedTermsColumns";

import styles from "@styles/app.module.css";

import {
  CHOOSE_COLUMN_LABEL,
  CHOOSE_TERMS_INPUT_FILE_LABEL,
  NEW_TERMS_FRAMING,
  NEW_TERMS_LESS_CERTAIN_REMEDY,
  NO_COLUMN_LABEL,
  READING_TERMS_INPUT_TEXT,
  TERMS_COLUMNS_HEADING,
  TERMS_COLUMNS_TEXT,
  TERMS_INPUT_FILE_TEXT,
  termsColumnLabel,
  termsNoColumnNotes,
  termsNotAcceptableText,
  termsNotRunnableText,
  termsOwnSideNotes,
} from "./managedTermsReviewModel";
import {
  NO_DECLARED_COLUMNS_TEXT,
  inputFileNewColumns,
} from "./managedTermsUpdateModel";
import { ConfigRowList } from "./ConfigRowList";
import { ownSideOfTermsRows } from "./managedDetailModel";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedTermsReview } from "./useManagedTermsReview";
import type { TermsDelta } from "@alcove/exchange/linkageTermsNegotiation";

/**
 * A partner's changed terms under review: the differences, the column choices
 * the new terms need, and the new terms in full as the exchange would hold
 * them. The panel that shows it offers Accept only where
 * `review.decision.acceptable`. The partner's names arrive raw and are escaped
 * where they are shown.
 */
export function ManagedTermsReviewBody({
  record,
  delta,
  review,
}: {
  record: ManagedExchangeRecord;
  delta: TermsDelta;
  review: ManagedTermsReview;
}) {
  const { decision, error, header } = review;
  if (decision === undefined)
    return (
      <>
        <TermsChangeDelta delta={delta} escaped={false} />
        <p className={styles.small}>{termsNotRunnableText(error)}</p>
      </>
    );
  const { exchangeFile, missing } = decision;
  const { linkageTerms } = exchangeFile;
  const blocked = termsNotAcceptableText(decision);
  const notes = [
    ...termsNoColumnNotes(decision),
    ...(decision.acceptable && decision.ownSideEffects !== undefined
      ? termsOwnSideNotes(decision.ownSideEffects)
      : []),
  ];
  const sentKnown = exchangeFile.metadata !== undefined || header !== undefined;
  const wrongFile =
    header !== undefined &&
    record.exchangeFile.metadata !== undefined &&
    inputFileNewColumns(record.exchangeFile, header.columns).noneDeclared;
  return (
    <>
      <TermsChangeDelta delta={delta} escaped={false} />
      {review.choose !== undefined && <TermsInputFile review={review} />}
      <StatusRegion>
        {decision.inputNeeded && review.reading && (
          <p className={styles.small}>{READING_TERMS_INPUT_TEXT}</p>
        )}
        {wrongFile && (
          <p className={styles.small}>{NO_DECLARED_COLUMNS_TEXT}</p>
        )}
      </StatusRegion>
      {missing.length > 0 && (
        <fieldset className={styles.fieldset}>
          <legend>{TERMS_COLUMNS_HEADING}</legend>
          <p className={styles.small}>{TERMS_COLUMNS_TEXT}</p>
          <Stack gap="sm" mt="xs">
            {missing.map(({ field, column, optional }) => (
              <NativeSelect
                key={field.name}
                label={termsColumnLabel(field, linkageTerms, optional)}
                value={column ?? ""}
                data={[
                  optional
                    ? { value: "", label: NO_COLUMN_LABEL }
                    : { value: "", label: CHOOSE_COLUMN_LABEL, disabled: true },
                  ...decision.columnChoices
                    .filter(
                      (name) =>
                        !missing.some(
                          (other) =>
                            other.field !== field && other.column === name,
                        ),
                    )
                    .map((name) => ({
                      value: name,
                      label: isolatedColumnName(name),
                    })),
                ]}
                onChange={(event) =>
                  review.pick(field.name, event.currentTarget.value)
                }
              />
            ))}
          </Stack>
        </fieldset>
      )}
      <StatusRegion>
        {blocked !== undefined && <p className={styles.small}>{blocked}</p>}
        {notes.map((note) => (
          <p key={note} className={styles.small}>
            {note}
          </p>
        ))}
      </StatusRegion>
      {sentKnown && (
        <div>
          <InvitationTerms
            linkageTerms={termsStatingDeclaredPayloadSend(
              linkageTerms,
              header === undefined
                ? (exchangeFile.metadata ?? [])
                : managedMetadataOver(exchangeFile.metadata, header),
            )}
            allowedRelays={undefined}
            partnerDeclaresOwnDeduplicate
            perspective="proposing"
            headingOrder={3}
            framing={NEW_TERMS_FRAMING}
            lessCertainRemedy={NEW_TERMS_LESS_CERTAIN_REMEDY}
          />
          <ConfigRowList
            rows={ownSideOfTermsRows(exchangeFile, decision.matchedColumns)}
          />
        </div>
      )}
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

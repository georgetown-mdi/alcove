import { Alert, Box, Checkbox, NativeSelect, Textarea } from "@mantine/core";

import {
  CSV_DELIMITER_LOCAL_NOTICE,
  CsvDelimiterField,
} from "@components/CsvDelimiterField";
import {
  MATCHING_KEY_DESCRIPTION,
  MATCHING_KEY_LABEL,
  MATCHING_KEY_STORED_WITHHELD_COPY,
} from "@psi/matchingKeyModel";
import { OWN_COLUMNS_LABELS, OWN_COLUMNS_ORDER } from "@psi/ownColumnsModel";
import {
  RETENTION_NOTE_LABEL,
  RETENTION_NOTE_NOTICE_WEB,
  RETENTION_NOTE_PLACEHOLDER,
} from "@psi/receiptsModel";
import { ALLOWED_RELAYS_GUIDE_URL } from "@exchange/userGuide";
import { AllowedRelaysField } from "@components/AllowedRelaysField";
import { BlankColumnRow } from "@components/BlankColumnRow";

import styles from "@styles/app.module.css";

import { OpensSection } from "./SettingsSection";
import { delimiterRecheckNote } from "./localDocumentFieldsModel";

import type { LocalFieldsDraft } from "./useLocalFieldsDraft";
import type { OwnColumnsChoice } from "@psi/ownColumnsModel";

/** What the own-columns and matched-key controls say they do and do not
 * change, stated once: under the own-columns choice where it is offered,
 * otherwise under the matched-key box. */
const RESULT_FILE_STORED_NOTICE =
  "This changes only the result file written for you. Your partner is sent " +
  "nothing extra, and their own result file is untouched.";

/**
 * The controls for the six settings of a stored exchange's document that
 * are this party's alone: which of its own columns its result file holds (only
 * where the terms give it a result file), whether that file names the key each
 * match was made on (shown disabled, with the reason, where the terms leave no
 * key to name), which columns may be blank (only the ones its last run stopped
 * on and the ones allowed), how its input file separates fields, the retention note
 * filed with its exchange record, and the relays its runs may use (only on a
 * webrtc connection, where they can apply). Each starts on the value the
 * stored document holds. Presentational over the draft
 * ({@link useLocalFieldsDraft}); the surface saves the draft's edits with its
 * own.
 *
 * A changed separator re-reads the stored input file, where there is one, and
 * what the read found is stated under the control. A document holding allowed
 * relays, an empty list included, is offered an action that removes them on
 * save, which opening the field again undoes. `allowedRelaysScope`, where
 * given, states under the relays what they decide for the runs that read
 * them.
 */
export function LocalDocumentFields({
  draft,
  allowedRelaysScope,
}: {
  draft: Pick<
    LocalFieldsDraft,
    | "ownColumns"
    | "ownColumnsOffered"
    | "editOwnColumns"
    | "matchingKey"
    | "matchingKeyWithheld"
    | "editMatchingKey"
    | "blankColumnsShown"
    | "blankColumns"
    | "delimiter"
    | "editDelimiter"
    | "delimiterRecheck"
    | "retentionNote"
    | "editRetentionNote"
    | "retentionError"
    | "allowedRelays"
    | "allowedRelaysShown"
    | "allowsNoRelay"
    | "editAllowedRelays"
    | "allowedRelaysRemovable"
    | "removeAllowedRelays"
    | "editRemoveAllowedRelays"
    | "allowedRelaysError"
  >;
  allowedRelaysScope?: string;
}) {
  const recheckNote =
    draft.delimiterRecheck === undefined
      ? undefined
      : delimiterRecheckNote(draft.delimiterRecheck);
  const matchingKeyNote =
    draft.matchingKeyWithheld !== undefined
      ? MATCHING_KEY_STORED_WITHHELD_COPY[draft.matchingKeyWithheld]
      : draft.ownColumnsOffered
        ? undefined
        : RESULT_FILE_STORED_NOTICE;
  return (
    <>
      {draft.ownColumnsOffered && (
        <NativeSelect
          label="Your own columns in your result file"
          description={RESULT_FILE_STORED_NOTICE}
          value={draft.ownColumns}
          data={OWN_COLUMNS_ORDER.map((option) => ({
            value: option,
            label: OWN_COLUMNS_LABELS[option],
          }))}
          onChange={(event) =>
            draft.editOwnColumns(event.currentTarget.value as OwnColumnsChoice)
          }
          mt="sm"
        />
      )}
      <Checkbox
        label={MATCHING_KEY_LABEL}
        description={MATCHING_KEY_DESCRIPTION}
        checked={draft.matchingKeyWithheld === undefined && draft.matchingKey}
        disabled={draft.matchingKeyWithheld !== undefined}
        onChange={(event) => draft.editMatchingKey(event.currentTarget.checked)}
        mt="sm"
      />
      {matchingKeyNote !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>{matchingKeyNote}</p>
      )}
      {draft.blankColumnsShown.map((column) => (
        <Box key={column} mt="sm">
          <BlankColumnRow column={column} control={draft.blankColumns} named />
        </Box>
      ))}
      <CsvDelimiterField
        choice={draft.delimiter}
        onChange={draft.editDelimiter}
        note={CSV_DELIMITER_LOCAL_NOTICE}
      />
      {draft.delimiterRecheck?.kind === "reading" && (
        <p className={`${styles.small} ${styles.sub}`} role="status">
          Reading your input file with this separator...
        </p>
      )}
      {recheckNote !== undefined &&
        (recheckNote.tone === "ok" ? (
          <p className={`${styles.small} ${styles.statusLineOk}`} role="status">
            {recheckNote.message}
          </p>
        ) : (
          <Alert
            color="warn"
            title="Check this separator"
            mt="sm"
            role="status"
          >
            {recheckNote.message}
            <OpensSection />
          </Alert>
        ))}
      <Textarea
        label={RETENTION_NOTE_LABEL}
        description={RETENTION_NOTE_NOTICE_WEB}
        placeholder={RETENTION_NOTE_PLACEHOLDER}
        autosize
        minRows={2}
        maxRows={5}
        value={draft.retentionNote}
        error={draft.retentionError}
        onChange={(event) => draft.editRetentionNote(event.currentTarget.value)}
        mt="sm"
      />
      {draft.allowedRelaysShown && (
        <AllowedRelaysField
          value={draft.allowedRelays}
          error={draft.allowedRelaysError}
          onChange={draft.editAllowedRelays}
          allowsNoRelay={draft.allowsNoRelay && !draft.removeAllowedRelays}
          {...(draft.allowedRelaysRemovable
            ? { onRemove: () => draft.editRemoveAllowedRelays(true) }
            : {})}
          {...(draft.removeAllowedRelays
            ? { onOpen: () => draft.editRemoveAllowedRelays(false) }
            : {})}
          {...(allowedRelaysScope !== undefined
            ? { scope: allowedRelaysScope }
            : {})}
          guideUrl={ALLOWED_RELAYS_GUIDE_URL}
          mt="sm"
        />
      )}
    </>
  );
}

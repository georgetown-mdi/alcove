import { useState } from "react";

import {
  labelWithinCap,
  maxAgeDaysError,
  retentionNoteError,
} from "@exchange/manageOfferModel";
import { OPT_IN_TOKEN_MAX_AGE_DAYS } from "@psi/tokenMaxAge";
import { resolveCsvDelimiter } from "@components/csvDelimiterChoice";
import { withBlankColumnAllowed } from "@psi/blankColumns";

import {
  allowedRelaysError,
  allowedRelaysOffered,
  allowedRelaysRemovable,
  allowedRelaysShown,
  allowsNoRelay,
  blankColumnsShown,
  changedCsvDelimiter,
  localDocumentFieldEdits,
  localDocumentFieldValuesFrom,
  matchingKeyWithheld,
  ownColumnsOffered,
  removeAllowedRelaysValues,
} from "./localDocumentFieldsModel";
import { useDelimiterRecheck } from "./useDelimiterRecheck";
import { useSeededForm } from "./useSeededForm";

import type {
  DelimiterRecheck,
  LocalDocumentFieldValues,
} from "./localDocumentFieldsModel";
import type { BlankColumnsControl } from "@psi/blankColumns";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedExchangeLastRun } from "@psi/managed/managedExchangeRecord";
import type { ManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import type { MatchingKeyUnavailableReason } from "@alcove/linkage-terms/matchingKeyAvailability";
import type { OwnColumnsChoice } from "@psi/ownColumnsModel";

/** The record fields this draft edits: what a surface seeds it from. */
interface LocalFieldsSource {
  label: string;
  tokenMaxAgeDays?: number;
  exchangeFile: ExchangeSpec;
  lastRun?: ManagedExchangeLastRun;
  workingDirectoryHandle?: FileSystemDirectoryHandle;
}

/** The draft's fields, as typed. */
interface LocalFieldValues extends LocalDocumentFieldValues {
  label: string;
  maxAgeEnabled: boolean;
  maxAgeDays: number | string;
}

function localFieldValuesFrom(record: LocalFieldsSource): LocalFieldValues {
  return {
    ...localDocumentFieldValuesFrom(record.exchangeFile),
    label: record.label,
    maxAgeEnabled: record.tokenMaxAgeDays !== undefined,
    maxAgeDays: record.tokenMaxAgeDays ?? OPT_IN_TOKEN_MAX_AGE_DAYS,
  };
}

/** The label, max-age, and document-settings draft a surface edits, and what
 * it needs to show and save it. */
export interface LocalFieldsDraft {
  /** The label as typed. */
  label: string;
  /** The max-age policy the operator has opted into. */
  maxAgeEnabled: boolean;
  /** The day count as the NumberInput reports it. */
  maxAgeDays: number | string;
  editLabel: (label: string) => void;
  editMaxAgeEnabled: (enabled: boolean) => void;
  editMaxAgeDays: (days: number | string) => void;
  /** Which of this party's own columns its result file holds. */
  ownColumns: OwnColumnsChoice;
  /** Whether the document's terms give the own-columns choice a result file
   * to act on; the control is shown only where they do. */
  ownColumnsOffered: boolean;
  editOwnColumns: (choice: OwnColumnsChoice) => void;
  /** Whether this party's result file ends with the `matched_on_key` column. */
  matchingKey: boolean;
  /** Why the document's terms leave no key to name, where they do; the
   * control is then shown disabled with this reason. */
  matchingKeyWithheld: MatchingKeyUnavailableReason | undefined;
  editMatchingKey: (chosen: boolean) => void;
  /** The columns the "May be blank" checkboxes are shown for
   * ({@link blankColumnsShown}). */
  blankColumnsShown: ReadonlyArray<string>;
  /** Those columns' checkboxes, and which of them the last run stopped on. */
  blankColumns: BlankColumnsControl;
  /** How this party's input file separates fields. */
  delimiter: CsvDelimiterChoice;
  editDelimiter: (choice: CsvDelimiterChoice) => void;
  /** What re-reading the stored input file under a changed delimiter found,
   * absent where the delimiter is unchanged or there is no file to re-read. */
  delimiterRecheck: DelimiterRecheck | undefined;
  /** The retention note as typed. */
  retentionNote: string;
  editRetentionNote: (note: string) => void;
  /** The field error the retention note shows, absent where there is none. */
  retentionError: string | undefined;
  /** The allowed relays as typed, one per line. */
  allowedRelays: string;
  /** Whether the document's connection has relays to allow, webrtc; the
   * control is shown only where it does. */
  allowedRelaysOffered: boolean;
  /** Whether the page shows the control: where it is offered and the
   * document holds a list, the list as typed is not empty or was edited, or
   * the runs list a relay ({@link allowedRelaysShown}). */
  allowedRelaysShown: boolean;
  /** Whether the stored document allows no relay at all, an empty list,
   * which the empty field would not show. */
  allowsNoRelay: boolean;
  editAllowedRelays: (text: string) => void;
  /** Whether the stored document holds allowed relays, an empty list
   * included, which the save can remove. */
  allowedRelaysRemovable: boolean;
  /** Whether the save removes the stored allowed relays; the field is
   * emptied and shows no list while it does. */
  removeAllowedRelays: boolean;
  editRemoveAllowedRelays: (remove: boolean) => void;
  /** The field error the allowed relays show, absent where there is none. */
  allowedRelaysError: string | undefined;
  /** What the save writes: only the settings the operator changed. */
  edits: ManagedExchangeLocalEdits;
  /** Note an edit to a field the surface holds itself, so a save already
   * reported stops being reported as this draft's state. */
  markEdited: () => void;
  /** The field error the max-age input shows, absent where there is none or the
   * policy is off. */
  maxAgeError: string | undefined;
  /** The day count to save, absent where the policy is off or the value is not
   * one yet. */
  tokenMaxAgeDays: number | undefined;
  /** Whether the label is within its cap; the label field shows the error. */
  labelValid: boolean;
  /** Whether THESE fields can be saved. A surface holding fields of its own
   * requires this and its own validity. */
  canSave: boolean;
  saving: boolean;
  saved: boolean;
  failed: boolean;
  /** Run a save, holding {@link saving}, {@link saved} and {@link failed} around
   * it. What `write` writes is the surface's own, and it resolves to the
   * record as stored. */
  submit: (write: () => Promise<LocalFieldsSource>) => void;
}

/**
 * The local fields every managed exchange has -- the label this browser shows
 * it under, the max-age policy bounding its secret, and the six settings of
 * its document that are this party's alone ({@link
 * ./localDocumentFieldsModel.ts}) -- as one editing draft
 * ({@link useSeededForm}): the state, the validation both surfaces gate their
 * save on, and the save's own reported state.
 *
 * A changed delimiter re-reads the stored input file under it
 * ({@link useDelimiterRecheck}), and the save waits for that read, so the
 * editor states how the file reads before the new delimiter is stored.
 *
 * Shared because both surfaces that edit local fields ({@link
 * ./ManagedExchangeDetail.tsx} for a browser-run exchange, {@link
 * ./ManagedConfigurationSurface.tsx} for a configuration-only one) edit them
 * on the same terms, while what each SAVES differs: the detail surface also
 * writes a schedule, and each reaches the store its own way. So this holds the
 * draft and the save's state, and `submit` takes the write.
 *
 * An invalid day count is representable here -- the NumberInput reports a string
 * when cleared or mid-edit -- and blocks the save through {@link
 * LocalFieldsDraft.canSave}, rather than being coerced to a sentinel that
 * silently drops the opted-in bound.
 *
 * `runsListRelay` is whether the exchange's runs list a relay for its allowed
 * relays to keep or leave out, which the surface decides: a browser run reads
 * the exchange's own relays, a command-line run its configuration.
 */
export function useLocalFieldsDraft(
  record: LocalFieldsSource,
  runsListRelay: boolean,
): LocalFieldsDraft {
  const form = useSeededForm(record, localFieldValuesFrom);
  const { seed, values, edit: editForm } = form;
  const { label, maxAgeEnabled, maxAgeDays } = values;
  // The settings the fields were typed over, under the terms the record holds,
  // which decide what each control offers.
  const document: ExchangeSpec = {
    ...seed.exchangeFile,
    linkageTerms: record.exchangeFile.linkageTerms,
  };
  const [allowedRelaysEdited, setAllowedRelaysEdited] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);

  const maxAgeError = maxAgeEnabled ? maxAgeDaysError(maxAgeDays) : undefined;
  const tokenMaxAgeDays =
    maxAgeEnabled && maxAgeError === undefined && typeof maxAgeDays === "number"
      ? maxAgeDays
      : undefined;
  const labelValid = labelWithinCap(label);
  const delimiterRecheck = useDelimiterRecheck(
    record.exchangeFile,
    record.workingDirectoryHandle,
    changedCsvDelimiter(document, values.delimiter),
  );
  const retentionError = retentionNoteError(values.retentionNote);
  const relaysOffered = allowedRelaysOffered(document);
  const relaysError = relaysOffered
    ? allowedRelaysError(values.allowedRelays)
    : undefined;
  const documentFieldsValid =
    resolveCsvDelimiter(values.delimiter).ok &&
    retentionError === undefined &&
    relaysError === undefined &&
    delimiterRecheck?.kind !== "reading";

  const markEdited = () => setSaved(false);
  function edit(fields: Partial<LocalFieldValues>): void {
    editForm(fields);
    markEdited();
  }

  return {
    label,
    maxAgeEnabled,
    maxAgeDays,
    editLabel: (typed) => edit({ label: typed }),
    editMaxAgeEnabled: (enabled) => edit({ maxAgeEnabled: enabled }),
    editMaxAgeDays: (days) => edit({ maxAgeDays: days }),
    ownColumns: values.ownColumns,
    ownColumnsOffered: ownColumnsOffered(document),
    editOwnColumns: (ownColumns) => edit({ ownColumns }),
    matchingKey: values.matchingKey,
    matchingKeyWithheld: matchingKeyWithheld(document),
    editMatchingKey: (matchingKey) => edit({ matchingKey }),
    blankColumnsShown: blankColumnsShown(document, record.lastRun),
    blankColumns: {
      blank: record.lastRun?.blankColumns ?? [],
      allowed: values.allowedBlankColumns,
      onAllowed: (column, allowed) =>
        edit({
          allowedBlankColumns:
            withBlankColumnAllowed(
              values.allowedBlankColumns,
              column,
              allowed,
            ) ?? [],
        }),
    },
    delimiter: values.delimiter,
    editDelimiter: (delimiter) => edit({ delimiter }),
    delimiterRecheck,
    retentionNote: values.retentionNote,
    editRetentionNote: (retentionNote) => edit({ retentionNote }),
    retentionError,
    allowedRelays: values.allowedRelays,
    allowedRelaysOffered: relaysOffered,
    allowedRelaysShown: allowedRelaysShown(
      document,
      { text: values.allowedRelays, edited: allowedRelaysEdited },
      runsListRelay,
    ),
    allowsNoRelay: allowsNoRelay(document),
    editAllowedRelays: (allowedRelays) => {
      setAllowedRelaysEdited(true);
      edit({ allowedRelays });
    },
    allowedRelaysRemovable: allowedRelaysRemovable(document),
    removeAllowedRelays: values.removeAllowedRelays,
    editRemoveAllowedRelays: (remove) => {
      setAllowedRelaysEdited(true);
      edit(removeAllowedRelaysValues(document, remove));
    },
    allowedRelaysError: relaysError,
    edits: {
      ...(label !== seed.label && { label }),
      ...(tokenMaxAgeDays !== seed.tokenMaxAgeDays && {
        tokenMaxAgeDays: tokenMaxAgeDays ?? null,
      }),
      ...localDocumentFieldEdits(document, values),
    },
    markEdited,
    maxAgeError,
    tokenMaxAgeDays,
    labelValid,
    canSave:
      labelValid && !saving && maxAgeError === undefined && documentFieldsValid,
    saving,
    saved,
    failed,
    submit: (write) => {
      setSaving(true);
      setSaved(false);
      setFailed(false);
      void form
        .save(write)
        .then(() => setSaved(true))
        .catch(() => setFailed(true))
        .finally(() => setSaving(false));
    },
  };
}

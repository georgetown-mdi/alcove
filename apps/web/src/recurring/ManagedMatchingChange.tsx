import { useMemo, useState } from "react";

import { Box, Group, NativeSelect, VisuallyHidden } from "@mantine/core";

import {
  guidedKeysAnnouncement,
  keyMovedAnnouncement,
} from "@psi/inviterEditor";
import {
  managedFieldsOffered,
  managedKeyGrades,
  managedKeysShown,
  managedMatchingEditOver,
  managedMatchingEdited,
  managedMatchingOf,
  managedTypesToAdd,
  openManagedMatchingEdit,
  withManagedBuiltInKeys,
  withManagedColumnsFound,
  withManagedKeyEnabled,
  withManagedKeyMoved,
  withManagedKeysAuthored,
  withManagedTypeAdded,
} from "@psi/managed/managedMatchingEdit";
import { BusyButton } from "@components/BusyButton";
import { DisclosureSection } from "@components/DisclosureSection";
import { PRECISION_FLOORS } from "@alcove/standardization/builtInLinkageTerms";
import { SEMANTIC_TYPE_LABELS } from "@psi/metadataEditing";
import { StatusRegion } from "@components/StatusRegion";
import { applyManagedTermsDecision } from "@psi/managed/managedTermsDecision";
import { managedColumnsChoosable } from "@psi/managed/managedTermsFieldChoices";
import { sameManagedTermsDocument } from "@psi/managed/managedRecordTerms";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";
import { whenDiagnostic } from "@utils/diagnostics";

import { MatchingKeysEditor, MatchingSettings } from "@exchange/KeysTab";
import { useBeforeUnloadPrompt } from "@exchange/useUnloadGuard";

import styles from "@styles/app.module.css";

import {
  ADD_MATCH_ACTION_LABEL,
  ADD_MATCH_LABEL,
  CHANGE_MATCHING_INPUT_TEXT,
  CHANGE_MATCHING_LABEL,
  CHANGE_MATCHING_TEXT,
  CHANGE_MATCHING_TITLE,
  CHOOSE_MATCH_LABEL,
  CLOSE_MATCHING_LABEL,
  DISCARD_MATCHING_LABEL,
  MATCHING_KEYS_LABEL,
  MATCHING_SAVED_TEXT,
  MATCHING_UNDOES_LABEL,
  SAVE_MATCHING_LABEL,
  USE_BUILT_IN_KEYS_STATEMENT,
  WHAT_YOU_CHANGED_LABEL,
  addMatchText,
  keysOnText,
  matchAddedAnnouncement,
  matchingChange,
  matchingKeysSession,
  matchingNewerText,
  matchingNotAcceptableText,
  matchingNotSavedText,
  matchingNotes,
  severalCanMatchOne,
} from "./managedMatchingModel";
import {
  READING_TERMS_INPUT_TEXT,
  wrongInputFile,
} from "./managedTermsReviewModel";
import {
  ownChangeRows,
  ownChangeSummary,
  ownChangeUndoes,
} from "./managedTermsSummaryModel";
import { ConfigRowList } from "./ConfigRowList";
import { ManagedTermsFieldList } from "./ManagedTermsFieldList";
import { NO_DECLARED_COLUMNS_TEXT } from "./managedTermsUpdateModel";
import { OWN_FIELD_LIST_WORDS } from "./managedTermsFieldListModel";
import { TermsInputFile } from "./ManagedTermsReview";
import { useManagedTermsReview } from "./useManagedTermsReview";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedMatchingEdit } from "@psi/managed/managedMatchingEdit";
import type { ManagedOwnTermsWrite } from "@psi/managed/managedRecordTerms";
import type { ManagedTermsReview } from "./useManagedTermsReview";
import type { RunnableManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/**
 * Changing what a saved exchange matches on: closed until asked for, and closed
 * again once a change is saved. `onChanged` is told once the stored exchange
 * changed, or was found to have.
 */
export function ManagedMatchingChange({
  record,
  onChanged,
}: {
  record: RunnableManagedExchangeRecord;
  onChanged: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<string>();
  return (
    <Box mb="md">
      <h3 tabIndex={-1}>{CHANGE_MATCHING_TITLE}</h3>
      {open ? (
        <OpenChange
          record={record}
          onChanged={onChanged}
          onSaved={(text) => {
            setSaved(text);
            setOpen(false);
            onChanged();
          }}
          onClose={() => setOpen(false)}
        />
      ) : (
        <>
          <p className={styles.small}>{CHANGE_MATCHING_TEXT}</p>
          <BusyButton
            variant="default"
            onClick={() => {
              setSaved(undefined);
              setOpen(true);
            }}
          >
            {CHANGE_MATCHING_LABEL}
          </BusyButton>
        </>
      )}
      <StatusRegion>
        {saved !== undefined && <p className={styles.small}>{saved}</p>}
      </StatusRegion>
    </Box>
  );
}

/**
 * The change in progress. The edit is held as it was made and taken over the
 * stored exchange as that is now, so a part the person did not touch follows a
 * newer change. The keys and settings are shown once the input file was read,
 * and stay while a later read of it fails.
 */
function OpenChange({
  record,
  onChanged,
  onSaved,
  onClose,
}: {
  record: RunnableManagedExchangeRecord;
  onChanged: () => void;
  onSaved: (text: string) => void;
  onClose: () => void;
}) {
  const { exchangeFile } = record;
  const { linkageTerms } = exchangeFile;
  const [opened] = useState(exchangeFile);
  const [held, setHeld] = useState(() => openManagedMatchingEdit(linkageTerms));
  const edit = useMemo(
    () => managedMatchingEditOver(held, linkageTerms),
    [held, linkageTerms],
  );
  const write = useMemo(
    (): ManagedOwnTermsWrite => ({
      scope: "own",
      before: exchangeFile,
      matching: managedMatchingOf(edit, linkageTerms),
      choices: edit.choices,
    }),
    [edit, exchangeFile, linkageTerms],
  );
  const review = useManagedTermsReview(record, write, (choices) =>
    change({ ...edit, choices }),
  );
  const { decision, header } = review;
  const [announcement, setAnnouncement] = useState("");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string>();

  const wrongFile =
    header !== undefined && wrongInputFile(exchangeFile, header.columns);
  const fileUsable = header !== undefined && !wrongFile;
  const [shown, setShown] = useState(false);
  if (fileUsable && !shown) setShown(true);

  const parts = managedMatchingEdited(edit);
  const edited =
    decision !== undefined && header !== undefined
      ? !sameManagedTermsDocument(decision.exchangeFile, exchangeFile)
      : parts.keys ||
        parts.linkageStrategy ||
        parts.deduplicate ||
        edit.choices.length > 0;
  useBeforeUnloadPrompt(edited, "file");
  useAppShellUpdateHold(edited, "edits");

  function change(next: ManagedMatchingEdit, said = ""): void {
    setHeld(next);
    setAnnouncement(said);
    setRefused(undefined);
  }
  /** Take on `next`, whose keys may read a field with no column yet. */
  function changeKeys(next: ManagedMatchingEdit, said = ""): void {
    change(withColumnsFound(next, exchangeFile, header), said);
  }

  const choosable = managedColumnsChoosable(exchangeFile);
  const blocked =
    wrongFile || !edited ? undefined : matchingNotAcceptableText(review, edit);
  const savable =
    edited && fileUsable && !review.reading ? review.offered : undefined;

  async function save(): Promise<void> {
    if (savable === undefined) return;
    setBusy(true);
    setRefused(undefined);
    try {
      await applyManagedTermsDecision(
        record.id,
        savable,
        review.source,
        record.sharedSecret,
      );
    } catch (failure) {
      whenDiagnostic(() => console.error(failure));
      setRefused(matchingNotSavedText(failure));
      onChanged();
      await review.reread();
      setBusy(false);
      return;
    }
    onSaved(MATCHING_SAVED_TEXT[matchingChange(savable)]);
  }

  return (
    <>
      {review.choose !== undefined && (
        <TermsInputFile review={review} text={CHANGE_MATCHING_INPUT_TEXT} />
      )}
      <StatusRegion>
        {review.reading && (
          <p className={styles.small}>{READING_TERMS_INPUT_TEXT}</p>
        )}
        {wrongFile && (
          <p className={styles.small}>{NO_DECLARED_COLUMNS_TEXT}</p>
        )}
      </StatusRegion>
      {shown && (
        <>
          {!wrongFile && review.lines.length > 0 && (
            <ManagedTermsFieldList
              lines={review.lines}
              counts={review.counts}
              choosable={choosable}
              onPick={review.pick}
              words={OWN_FIELD_LIST_WORDS}
            />
          )}
          <MatchOnMore
            edit={edit}
            exchangeFile={exchangeFile}
            onChange={changeKeys}
          />
          <Keys
            edit={edit}
            exchangeFile={exchangeFile}
            header={header}
            onChange={changeKeys}
            announce={setAnnouncement}
          />
          <MatchingSettings
            draft={{
              algorithm: linkageTerms.algorithm,
              linkageStrategy: edit.linkageStrategy,
              deduplicate: edit.deduplicate,
            }}
            onStrategy={(linkageStrategy) =>
              change({ ...edit, linkageStrategy })
            }
            onDeduplicate={(deduplicate) => change({ ...edit, deduplicate })}
            offersDeduplicate={
              edit.deduplicate || severalCanMatchOne(linkageTerms)
            }
            heading="h4"
          />
          <VisuallyHidden role="status">{announcement}</VisuallyHidden>
          <Changed review={review} edited={edited} opened={opened} />
        </>
      )}
      <StatusRegion>
        {blocked !== undefined && <p className={styles.small}>{blocked}</p>}
        {savable !== undefined &&
          matchingNotes(savable, choosable).map((note) => (
            <p key={note} className={styles.small}>
              {note}
            </p>
          ))}
        {refused !== undefined && <p className={styles.small}>{refused}</p>}
      </StatusRegion>
      <Group mt="sm">
        {shown && (
          <BusyButton
            busy={busy}
            disabled={savable === undefined}
            onClick={() => void save()}
          >
            {SAVE_MATCHING_LABEL}
          </BusyButton>
        )}
        <BusyButton variant="default" disabled={busy} onClick={onClose}>
          {edited ? DISCARD_MATCHING_LABEL : CLOSE_MATCHING_LABEL}
        </BusyButton>
      </Group>
    </>
  );
}

/** {@link withManagedColumnsFound}, or `edit` as it is where the file is not
 * read or a key holds a value that cannot be compared with another. */
function withColumnsFound(
  edit: ManagedMatchingEdit,
  before: ExchangeSpec,
  header: ManagedTermsReview["header"],
): ManagedMatchingEdit {
  if (header === undefined) return edit;
  try {
    return withManagedColumnsFound(edit, before, header);
  } catch (error) {
    whenDiagnostic(() => console.error(error));
    return edit;
  }
}

/** The choice of a built-in thing not matched on yet; nothing where every one
 * is. */
function MatchOnMore({
  edit,
  exchangeFile: { linkageTerms },
  onChange,
}: {
  edit: ManagedMatchingEdit;
  exchangeFile: ExchangeSpec;
  onChange: (edit: ManagedMatchingEdit, said: string) => void;
}) {
  const [picked, setPicked] = useState("");
  const { offered, withheld } = useMemo(() => {
    const types = managedTypesToAdd(edit, linkageTerms);
    const broadest = managedTypesToAdd(
      edit,
      linkageTerms,
      PRECISION_FLOORS.at(-1),
    );
    return { offered: types, withheld: broadest.length > types.length };
  }, [edit, linkageTerms]);
  const type = offered.find((candidate) => candidate === picked);
  if (offered.length === 0 && !withheld) return null;

  function add(): void {
    if (type === undefined) return;
    const next = withManagedTypeAdded(edit, linkageTerms, type);
    const keysOn = (of: ManagedMatchingEdit) =>
      managedKeysShown(of).filter(({ enabled }) => enabled).length;
    setPicked("");
    onChange(next, matchAddedAnnouncement(type, keysOn(next) - keysOn(edit)));
  }

  return (
    <Group mt="md" align="flex-end" gap="sm" className={styles.termsAddMatch}>
      <NativeSelect
        label={ADD_MATCH_LABEL}
        description={addMatchText(withheld)}
        value={type ?? ""}
        data={[
          { value: "", label: CHOOSE_MATCH_LABEL, disabled: true },
          ...offered.map((candidate) => ({
            value: candidate,
            label: SEMANTIC_TYPE_LABELS[candidate],
          })),
        ]}
        onChange={(event) => setPicked(event.currentTarget.value)}
      />
      <BusyButton variant="default" disabled={type === undefined} onClick={add}>
        {ADD_MATCH_ACTION_LABEL}
      </BusyButton>
    </Group>
  );
}

/** The matching keys, folded under how many are on. */
function Keys({
  edit,
  exchangeFile,
  header,
  onChange,
  announce,
}: {
  edit: ManagedMatchingEdit;
  exchangeFile: ExchangeSpec;
  header: ManagedTermsReview["header"];
  onChange: (edit: ManagedMatchingEdit, said?: string) => void;
  announce: (message: string) => void;
}) {
  const { linkageTerms } = exchangeFile;
  const [open, setOpen] = useState(false);
  const [expertMode, setExpertMode] = useState(false);
  const session = useMemo(
    () => matchingKeysSession(edit, exchangeFile),
    [edit, exchangeFile],
  );
  const saved = useMemo(() => {
    const grades =
      header === undefined || !expertMode
        ? undefined
        : managedKeyGrades(edit, exchangeFile, header);
    return {
      fields: managedFieldsOffered(linkageTerms, edit),
      keyVerdict: (index: number) => grades?.[index],
      useBuiltInRulesStatement: USE_BUILT_IN_KEYS_STATEMENT,
    };
  }, [edit, exchangeFile, linkageTerms, header, expertMode]);
  const announced = (next: ManagedMatchingEdit) =>
    guidedKeysAnnouncement(matchingKeysSession(next, exchangeFile));
  return (
    <Box mt="md" mb="md">
      <DisclosureSection
        label={MATCHING_KEYS_LABEL}
        open={open}
        onToggle={setOpen}
        summary={keysOnText(edit)}
        headingOrder={4}
      >
        {open && (
          <Box mt="sm">
            <MatchingKeysEditor
              editor={session}
              expertMode={expertMode}
              onExpertMode={setExpertMode}
              onPrecisionFloorSelection={({ floor }) => {
                const next = { ...edit, floor };
                onChange(next, announced(next));
              }}
              onUseBuiltInRules={() => {
                const next = withManagedBuiltInKeys(edit, linkageTerms);
                onChange(next, announced(next));
              }}
              onKeyEnabled={(index, enabled) =>
                onChange(withManagedKeyEnabled(edit, index, enabled))
              }
              onKeyMoved={(index, offset) => {
                const next = withManagedKeyMoved(edit, index, offset);
                if (next === edit) return;
                onChange(
                  next,
                  keyMovedAnnouncement(managedKeysShown(next), index + offset),
                );
              }}
              onAuthoredDraft={({ keys }) =>
                onChange(withManagedKeysAuthored(edit, keys))
              }
              keysError={undefined}
              announce={announce}
              saved={saved}
            />
          </Box>
        )}
      </DisclosureSection>
    </Box>
  );
}

/** What the person changed, and what of a newer change saving would undo. */
function Changed({
  review: { decision },
  edited,
  opened,
}: {
  review: ManagedTermsReview;
  edited: boolean;
  /** The stored exchange when the section was opened. */
  opened: ExchangeSpec;
}) {
  const newer =
    decision !== undefined &&
    !sameManagedTermsDocument(decision.before, opened);
  const { rows, undoes } = useMemo(
    () =>
      decision === undefined || !edited
        ? { rows: [], undoes: [] }
        : {
            rows: ownChangeRows(ownChangeSummary(decision)),
            undoes: newer ? ownChangeUndoes(decision, opened) : [],
          },
    [decision, edited, newer, opened],
  );
  return (
    <>
      {rows.length > 0 && (
        <div className={styles.termsSummary}>
          <h4>{WHAT_YOU_CHANGED_LABEL}</h4>
          <ConfigRowList rows={rows} />
        </div>
      )}
      <StatusRegion>
        {newer && (
          <>
            <p className={styles.small}>
              {matchingNewerText(edited)}
              {undoes.length > 0 && ` ${MATCHING_UNDOES_LABEL}`}
            </p>
            {undoes.length > 0 && (
              <ul className={styles.small}>
                {undoes.map((undone) => (
                  <li key={undone}>{undone}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </StatusRegion>
    </>
  );
}

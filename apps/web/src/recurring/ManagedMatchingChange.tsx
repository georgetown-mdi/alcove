import { useMemo, useState } from "react";

import { Box, Group, NativeSelect, VisuallyHidden } from "@mantine/core";

import {
  managedFieldsOffered,
  managedKeyGrades,
  managedKeysShown,
  managedMatchingEdited,
  managedMatchingOf,
  managedTypesToAdd,
  openManagedMatchingEdit,
  withManagedBuiltInKeys,
  withManagedColumnsFound,
  withManagedFieldStopped,
  withManagedKeyEnabled,
  withManagedKeyMoved,
  withManagedKeysAuthored,
  withManagedTypeAdded,
} from "@psi/managed/managedMatchingEdit";
import {
  sameManagedTermsDocument,
  sameTermsBesideColumns,
} from "@psi/managed/managedRecordTerms";
import { BusyButton } from "@components/BusyButton";
import { CHANGE_MATCHING_LABEL } from "@psi/termsUpdateLabels";
import { ConfigRowList } from "@components/ConfigRowList";
import { DisclosureSection } from "@components/DisclosureSection";
import { PRECISION_FLOORS } from "@alcove/standardization/builtInLinkageTerms";
import { SEMANTIC_TYPE_LABELS } from "@psi/metadataEditing";
import { StatusRegion } from "@components/StatusRegion";
import { applyManagedTermsDecision } from "@psi/managed/managedTermsDecision";
import { keyMovedAnnouncement } from "@psi/inviterEditor";
import { managedOwnSideUnder } from "@psi/managed/managedTermsFieldChoices";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";
import { whenDiagnostic } from "@utils/diagnostics";

import { MatchingKeysEditor, MatchingSettings } from "@exchange/KeysTab";
import { useBeforeUnloadPrompt } from "@exchange/useUnloadGuard";

import styles from "@styles/app.module.css";

import {
  ADD_MATCH_ACTION_LABEL,
  ADD_MATCH_LABEL,
  CHANGE_MATCHING_INPUT_TEXT,
  CHANGE_MATCHING_TEXT,
  CHANGE_MATCHING_TITLE,
  CHOOSE_MATCH_LABEL,
  CLOSE_MATCHING_LABEL,
  DISCARD_MATCHING_LABEL,
  MATCHING_KEYS_LABEL,
  MATCHING_SAVED_TEXT,
  SAVE_MATCHING_LABEL,
  USE_BUILT_IN_KEYS_STATEMENT,
  WHAT_YOU_CHANGED_LABEL,
  addMatchText,
  builtInKeysAnnouncement,
  highestPrecisionUnavailableText,
  keysOnText,
  matchAddedAnnouncement,
  matchingChange,
  matchingKeysSession,
  matchingNewerText,
  matchingNotAcceptableText,
  matchingNotSavedText,
  matchingNotes,
  noLongerMatchedText,
  severalCanMatchOne,
} from "./managedMatchingModel";
import {
  NO_DECLARED_COLUMNS_IN_FOLDER_TEXT,
  NO_DECLARED_COLUMNS_TEXT,
} from "./managedTermsUpdateModel";
import { OpensSection, SectionStatus } from "./SettingsSection";
import {
  READING_TERMS_INPUT_TEXT,
  wrongInputFile,
} from "./managedTermsReviewModel";
import { ownChangeRows, ownChangeSummary } from "./managedTermsSummaryRows";
import { ManagedTermsFieldList } from "./ManagedTermsFieldList";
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
      <SectionStatus>
        {saved !== undefined && <p className={styles.small}>{saved}</p>}
      </SectionStatus>
    </Box>
  );
}

/** What a change comes to that shows elsewhere on the page than where it was
 * made, and the control it is said beside. */
interface Said {
  beside: "list" | "add" | "keys";
  words: string;
}

/** What the person is told of a change besides what the page shows. */
interface Told {
  said?: Said;
  /** For a screen reader alone. */
  announcement?: string;
}

/** Why the last save was refused, in the opening it was made in. */
interface Refused {
  opening: number;
  words: string;
}

/**
 * The change in progress. It opens again on the stored terms where these
 * change, and is kept where only something else of the exchange does. The keys
 * and settings are shown once the input file was read, and stay while a later
 * read of it fails. A save under way takes no change, and leaves the focus on
 * its button.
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
  const [opened, setOpened] = useState({ terms: linkageTerms, opening: 0 });
  const [edit, setEdit] = useState(() => openManagedMatchingEdit(linkageTerms));
  const [wasEdited, setWasEdited] = useState(false);
  const [newer, setNewer] = useState<{ cleared: boolean }>();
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
  const [told, setTold] = useState<Told>({});
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<Refused>();

  const wrongFile =
    header !== undefined && wrongInputFile(exchangeFile, header.columns);
  const fileUsable = header !== undefined && !wrongFile;
  const [shown, setShown] = useState(false);
  if (fileUsable && !shown) setShown(true);

  const edited =
    decision !== undefined && header !== undefined
      ? !sameManagedTermsDocument(
          decision.exchangeFile,
          withColumnsInFile(exchangeFile, header),
        )
      : managedMatchingEdited(edit, linkageTerms) || edit.choices.length > 0;
  useBeforeUnloadPrompt(edited, "file");
  useAppShellUpdateHold(edited, "edits");
  if (opened.terms !== linkageTerms) {
    const same = sameTermsBesideColumns(opened.terms, linkageTerms);
    setOpened({
      terms: linkageTerms,
      opening: opened.opening + (same ? 0 : 1),
    });
    if (!same) {
      setNewer({ cleared: wasEdited });
      setEdit(openManagedMatchingEdit(linkageTerms));
      setTold({});
    }
  } else if (wasEdited !== edited) setWasEdited(edited);

  function change(next: ManagedMatchingEdit, tell: Told = {}): void {
    setEdit(next);
    setTold(tell);
    setNewer(undefined);
    setRefused(undefined);
  }
  /** Take on `next`, whose keys may read a field with no column yet. */
  function changeKeys(next: ManagedMatchingEdit, tell?: Told): void {
    change(withColumnsFound(next, exchangeFile, header), tell);
  }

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
      onChanged();
      await review.reread();
      setRefused({
        opening: opened.opening,
        words: matchingNotSavedText(failure),
      });
      setBusy(false);
      return;
    }
    onSaved(MATCHING_SAVED_TEXT[matchingChange(savable)]);
  }

  const saidBeside = (beside: Said["beside"]) => (
    <StatusRegion>
      {told.said?.beside === beside && (
        <p className={styles.small}>{told.said.words}</p>
      )}
    </StatusRegion>
  );
  return (
    <>
      {saidBeside("list")}
      <div inert={busy}>
        {review.choose !== undefined && (
          <TermsInputFile review={review} text={CHANGE_MATCHING_INPUT_TEXT} />
        )}
        <StatusRegion>
          {review.reading && (
            <p className={styles.small}>{READING_TERMS_INPUT_TEXT}</p>
          )}
          {wrongFile && (
            <p className={styles.small}>
              {review.choose === undefined
                ? NO_DECLARED_COLUMNS_IN_FOLDER_TEXT
                : NO_DECLARED_COLUMNS_TEXT}
              <OpensSection />
            </p>
          )}
        </StatusRegion>
        {shown && (
          <>
            {!wrongFile && review.lines.length > 0 && (
              <ManagedTermsFieldList
                lines={review.lines}
                counts={review.counts}
                onPick={review.pick}
                words={OWN_FIELD_LIST_WORDS}
                onStop={(field) => {
                  const next = withManagedFieldStopped(edit, field);
                  changeKeys(
                    next,
                    noLongerSaid("list", edit, next, linkageTerms),
                  );
                }}
              />
            )}
            <MatchOnMore
              edit={edit}
              exchangeFile={exchangeFile}
              onChange={changeKeys}
            />
            {saidBeside("add")}
            <Keys
              edit={edit}
              exchangeFile={exchangeFile}
              header={header}
              onChange={changeKeys}
              announce={(announcement) => setTold({ announcement })}
            />
            {saidBeside("keys")}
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
            <VisuallyHidden role="status">
              {told.announcement ?? ""}
            </VisuallyHidden>
            <Changed review={review} edited={edited} />
          </>
        )}
      </div>
      <SectionStatus>
        {blocked !== undefined && <p className={styles.small}>{blocked}</p>}
        {savable !== undefined &&
          matchingNotes(savable).map((note) => (
            <p key={note} className={styles.small}>
              {note}
            </p>
          ))}
        {newer !== undefined && (
          <p className={styles.small}>{matchingNewerText(newer.cleared)}</p>
        )}
        {refused?.opening === opened.opening && (
          <p className={styles.small}>{refused.words}</p>
        )}
      </SectionStatus>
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

/** `exchangeFile` with the columns found by their names in the file `header` was
 * read from, which a change is made over and is not itself one. */
const withColumnsInFile = (
  exchangeFile: ExchangeSpec,
  header: NonNullable<ManagedTermsReview["header"]>,
): ExchangeSpec => ({
  ...exchangeFile,
  ...managedOwnSideUnder(exchangeFile, exchangeFile.linkageTerms, header),
});

/** What is told of `next` where it stops matching on something. */
function noLongerSaid(
  beside: Said["beside"],
  ...change: Parameters<typeof noLongerMatchedText>
): Told {
  const words = noLongerMatchedText(...change);
  return words === undefined ? {} : { said: { beside, words } };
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
  onChange: (edit: ManagedMatchingEdit, tell: Told) => void;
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
    onChange(next, {
      said: {
        beside: "add",
        words: matchAddedAnnouncement(type, keysOn(next) - keysOn(edit)),
      },
    });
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
  onChange: (edit: ManagedMatchingEdit, tell?: Told) => void;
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
      fields: managedFieldsOffered(linkageTerms),
      keyVerdict: (index: number) => grades?.[index],
      useBuiltInRulesStatement: USE_BUILT_IN_KEYS_STATEMENT,
      highestPrecisionUnavailableReason: highestPrecisionUnavailableText(
        edit,
        linkageTerms,
      ),
    };
  }, [edit, exchangeFile, linkageTerms, header, expertMode]);
  const announced = (next: ManagedMatchingEdit): Told => ({
    announcement: builtInKeysAnnouncement(next),
  });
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
              onKeyEnabled={(index, enabled) => {
                const next = withManagedKeyEnabled(edit, index, enabled);
                onChange(next, noLongerSaid("keys", edit, next, linkageTerms));
              }}
              onKeyMoved={(index, offset) => {
                const next = withManagedKeyMoved(edit, index, offset);
                if (next === edit) return;
                onChange(next, {
                  announcement: keyMovedAnnouncement(
                    managedKeysShown(next),
                    index + offset,
                  ),
                });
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

/** What the person changed. */
function Changed({
  review: { decision },
  edited,
}: {
  review: ManagedTermsReview;
  edited: boolean;
}) {
  const rows = useMemo(
    () =>
      decision === undefined || !edited
        ? []
        : ownChangeRows(ownChangeSummary(decision)),
    [decision, edited],
  );
  return rows.length === 0 ? null : (
    <div className={styles.termsSummary}>
      <h4>{WHAT_YOU_CHANGED_LABEL}</h4>
      <ConfigRowList rows={rows} />
    </div>
  );
}

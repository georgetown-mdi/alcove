import { useId, useMemo } from "react";

import {
  ActionIcon,
  Alert,
  Checkbox,
  Group,
  Input,
  Radio,
  Switch,
  Text,
} from "@mantine/core";
import { IconArrowDown, IconArrowUp } from "@tabler/icons-react";

import {
  CONTACT_AND_LOCATION_FIELD_TYPES,
  DEFAULT_PRECISION_FLOOR_SELECTION,
  PRECISION_FLOORS,
  precisionFloorLabel,
} from "@alcove/standardization/builtInLinkageTerms";
import {
  COUNT_ONLY_DECLARED_STRATEGY_STATEMENT,
  LESS_CERTAIN_KEY_COPY,
  ONE_FIELD_KEY_COPY,
} from "@alcove/consent/consentFacts";
import { LINKAGE_STRATEGY_OPTION_COPY } from "@alcove/consent/termsSettingLabels";
import { LinkageStrategySchema } from "@alcove/linkage-terms/linkageTermsSchema";
import { linkageKeyIsLessCertain } from "@alcove/consent/lessCertainKey";
import { linkageKeyOneFieldMark } from "@alcove/consent/oneFieldKey";
import { runsSinglePassLink } from "@alcove/linkage-terms/linkageTermsPolicy";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  LINKAGE_STRATEGY_LABEL,
  SINGLE_PASS_DISCLOSURE_TITLE,
  SINGLE_PASS_TERMS_STATEMENT,
} from "@psi/linkageStrategyChoice";
import {
  USE_BUILT_IN_RULES_LABEL,
  buildAdvancedTerms,
  commonIdFields,
} from "@psi/authoring/advancedInvite";

import { ConfirmedActionButton } from "@components/ConfirmedActionButton";
import { ExpertKeyEditor } from "@components/ExpertKeyEditor";
import { InfoButton } from "@components/InfoButton";
import { LessCertainInfo } from "@components/LessCertainInfo";
import { NewTabLink } from "@components/NewTabLink";
import { TermsImportExport } from "@components/TermsImportExport";

import {
  BUILT_IN_RULES_INFO,
  DEFAULT_BUILT_IN_RULES_NOTE,
  HIGHEST_PRECISION_UNAVAILABLE_REASON,
  KEY_NAME_SHORTHAND_INFO,
  MATCHING_KEYS_LESS_CERTAIN_REMEDY,
  USE_BUILT_IN_RULES_STATEMENT,
  declaredFieldsFor,
  editorOffersUseBuiltInRules,
  editorWithPastedConfiguration,
  highestPrecisionHeldWithoutRules,
  highestPrecisionUnavailable,
  keyOrderHelp,
  keySatisfiabilityFor,
  keysAreBuiltIn,
} from "@psi/inviterEditor";

import styles from "@styles/app.module.css";

import { BUILT_IN_RULES_GUIDE_URL } from "./userGuide";

import type {
  AcquiredCsv,
  InviterEditor,
  KeyVerdict,
} from "@psi/inviterEditor";
import type {
  LinkageField,
  LinkageStrategy,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { AdvancedInviteDraft } from "@psi/authoring/advancedInvite";
import type { PrecisionFloorSelection } from "@alcove/standardization/builtInLinkageTerms";

/** The types the guided list states the shared-value caveat beside. */
const SHARED_VALUE_CAVEAT_TYPES: ReadonlySet<string> = new Set([
  ...CONTACT_AND_LOCATION_FIELD_TYPES,
  "street_number",
  "state",
  "county",
]);

/** The caveat beside guided keys over a phone, email, street number, ZIP,
 * state or county field. */
const SHARED_VALUE_CAVEAT =
  "A phone number or email address many people share, such as a shelter's " +
  "phone or a site's email, matches people who are not the same person. A " +
  "street number, ZIP code, state, or county column must hold each person's " +
  "own, never that of a site that serves them.";

interface MatchingKeysProps {
  editor: InviterEditor;
  expertMode: boolean;
  onExpertMode: (on: boolean) => void;
  /** Reseed the guided keys at a built-in rule choice. */
  onPrecisionFloorSelection: (selection: PrecisionFloorSelection) => void;
  /** Replace keys no floor selected by the built-in ones, once the operator
   * confirms. */
  onUseBuiltInRules: () => void;
  /** Whether the keys are an opened configuration's, which the partner
   * agreed to (`keysFromOpenedConfiguration`, `@console/consoleInviterScreenModel`):
   * the floor is withheld over them. */
  keysFromOpenedConfiguration?: boolean;
  onKeyEnabled: (index: number, enabled: boolean) => void;
  onKeyMoved: (index: number, offset: -1 | 1) => void;
  onAuthoredDraft: (draft: AdvancedInviteDraft) => void;
  /** The validation message for the key set, rendered inline beside the list
   * it names (the work column's Problems block shows it too). */
  keysError: string | undefined;
  announce: (message: string) => void;
}

/** What the keys of a saved exchange are edited over, in the place of a draft's
 * columns, and what differs in the editor's words there. */
export interface SavedExchangeKeys {
  /** Every field a key can read. */
  fields: Array<LinkageField>;
  /** What the exchange's input file makes of the key at an index. */
  keyVerdict: (index: number) => KeyVerdict | undefined;
  /** What the confirm before the built-in rules replace the keys states. */
  useBuiltInRulesStatement: string;
  /** The description of the Highest precision choice while it is disabled. */
  highestPrecisionUnavailableReason: string;
}

const BUILT_IN_RULES_CHOICE_TEXT =
  "Changing this lists the rules it selects that your file supplies, in the " +
  "built-in order. Keys you turned off stay off, and keys it adds are turned " +
  "on.";

const SAVED_BUILT_IN_RULES_CHOICE_TEXT =
  "Changing this lists the rules it selects. Keys you turned off stay off, " +
  "and keys it adds are turned on.";

/**
 * The keys an exchange matches on, for an invitation's Matching keys tab and,
 * with `saved`, for a saved exchange's page: the built-in rule choice the guided
 * keys are drawn from the built-in catalog with, the guided ordered key list
 * (enable + reorder), and the expert switch that opens element-by-element
 * authoring.
 *
 * The list holds the built-in keys the chosen floor selects for these
 * columns, each with a checkbox and the reorder pair, and a key the library
 * marks less certain (`linkageKeyIsLessCertain`) states the mark in its label
 * with the button that explains it, and the button beside the list's help line
 * explains the short forms the built-in key names use, shown only while the
 * listed keys are built-in. Highest precision is
 * disabled, naming the columns it needs, while the columns supply none of its
 * rules; still chosen then, it keeps the list empty and that reason replaces
 * the key error
 * (`highestPrecisionHeldWithoutRules`). The floor is withheld for keys written
 * in Expert authoring, loaded from a document, or stated by an opened
 * configuration on the console (`keysFromOpenedConfiguration`,
 * `@console/consoleInviterScreenModel`): no floor selected them. In its place, where
 * the file supplies a built-in rule, an action replaces those keys, fields and
 * cleaning with a new invitation's (`editorOffersUseBuiltInRules`).
 */
export function MatchingKeysEditor({
  editor,
  expertMode,
  onExpertMode,
  onPrecisionFloorSelection,
  onUseBuiltInRules,
  keysFromOpenedConfiguration = false,
  onKeyEnabled,
  onKeyMoved,
  onAuthoredDraft,
  keysError,
  announce,
  saved,
}: MatchingKeysProps & { saved?: SavedExchangeKeys }) {
  const keyVerdict = useMemo(
    () => saved?.keyVerdict ?? keySatisfiabilityFor(editor),
    [saved, editor],
  );
  const declaredFields = useMemo(
    () => saved?.fields ?? declaredFieldsFor(editor.draft),
    [saved, editor.draft],
  );
  // Types a field as the built terms do, so for terms that can be generated
  // this list and the partner's acceptance screen agree. A field the terms
  // omit (a turned-off key's, or a turned-on key's the columns cannot supply,
  // which blocks generation) takes the columns' type, then the loaded
  // document's, the order the terms' own reconciliation uses. A later entry
  // wins.
  const keyFields = useMemo(() => {
    if (saved !== undefined) return saved.fields;
    // The draft's keys read a common ID by its own name, not the typed one.
    const { commonIdNames: _typed, ...draft } = editor.draft;
    return [
      ...(draft.importedLinkageFields ?? []),
      ...declaredFields,
      ...buildAdvancedTerms(draft).linkageFields,
    ];
  }, [saved, declaredFields, editor.draft]);
  const keysAuthored = editor.keysAuthored === true;
  const offersUseBuiltInRules = useMemo(
    () => editorOffersUseBuiltInRules(editor, keysFromOpenedConfiguration),
    [editor, keysFromOpenedConfiguration],
  );
  const selection =
    editor.draft.precisionFloorSelection ?? DEFAULT_PRECISION_FLOOR_SELECTION;
  const highestUnavailable = useMemo(
    () => highestPrecisionUnavailable(editor),
    [editor],
  );
  const highestHeldWithoutRules = useMemo(
    () => highestPrecisionHeldWithoutRules(editor),
    [editor],
  );
  const builtInRulesLabelId = useId();
  const builtInRulesDescriptionId = useId();
  const builtInRulesName = useId();
  const oneFieldIdPrefix = useId();
  const keyCount = editor.draft.keys.length;
  const showsSharedValueKey = useMemo(() => {
    const typeOf = new Map(
      declaredFields.map((field) => [field.name, field.type]),
    );
    return editor.draft.keys.some(
      (entry) =>
        entry.enabled &&
        entry.key.elements.some((element) => {
          const type = typeOf.get(element.field);
          return type !== undefined && SHARED_VALUE_CAVEAT_TYPES.has(type);
        }),
    );
  }, [editor.draft.keys, declaredFields]);
  return (
    <>
      {offersUseBuiltInRules && (
        <Group my="sm">
          <ConfirmedActionButton
            label={USE_BUILT_IN_RULES_LABEL}
            variant="default"
            statement={
              saved?.useBuiltInRulesStatement ?? USE_BUILT_IN_RULES_STATEMENT
            }
            onConfirm={onUseBuiltInRules}
          />
        </Group>
      )}
      {!keysAuthored && !keysFromOpenedConfiguration && (
        <InfoButton
          label={BUILT_IN_RULES_INFO.label}
          explanation={
            <>
              {BUILT_IN_RULES_INFO.explanation}{" "}
              <NewTabLink inherit href={BUILT_IN_RULES_GUIDE_URL}>
                {BUILT_IN_RULES_INFO.linkText}
              </NewTabLink>
            </>
          }
          controls={(explanationId) => (
            <>
              <Input.Description id={builtInRulesDescriptionId}>
                {saved === undefined
                  ? BUILT_IN_RULES_CHOICE_TEXT
                  : SAVED_BUILT_IN_RULES_CHOICE_TEXT}
              </Input.Description>
              {/* Not Radio.Group: the button beside the label would sit inside
                  that label, and the group's name would take in the button's.
                  Each radio takes the explanation. */}
              <div
                role="radiogroup"
                aria-labelledby={builtInRulesLabelId}
                aria-describedby={builtInRulesDescriptionId}
              >
                {PRECISION_FLOORS.map((floor) => {
                  const unavailable =
                    floor === PRECISION_FLOORS[0] && highestUnavailable;
                  return (
                    <Radio
                      key={floor}
                      name={builtInRulesName}
                      value={String(floor)}
                      checked={selection.floor === floor}
                      onChange={() =>
                        onPrecisionFloorSelection({ ...selection, floor })
                      }
                      label={precisionFloorLabel(floor)}
                      disabled={unavailable}
                      description={
                        unavailable
                          ? (saved?.highestPrecisionUnavailableReason ??
                            HIGHEST_PRECISION_UNAVAILABLE_REASON)
                          : floor === DEFAULT_PRECISION_FLOOR_SELECTION.floor
                            ? DEFAULT_BUILT_IN_RULES_NOTE
                            : undefined
                      }
                      aria-describedby={explanationId}
                      mt="xs"
                    />
                  );
                })}
              </div>
            </>
          )}
        >
          <Input.Label id={builtInRulesLabelId} labelElement="div">
            Built-in rules
          </Input.Label>
        </InfoButton>
      )}
      {keysAreBuiltIn(editor, keysFromOpenedConfiguration) ? (
        <InfoButton
          label={KEY_NAME_SHORTHAND_INFO.label}
          explanation={KEY_NAME_SHORTHAND_INFO.explanation}
          mt="sm"
        >
          <p id="key-order-help" className={styles.infoLine}>
            {keyOrderHelp(editor, keysFromOpenedConfiguration)}
          </p>
        </InfoButton>
      ) : (
        <p id="key-order-help">
          {keyOrderHelp(editor, keysFromOpenedConfiguration)}
        </p>
      )}
      <ol className={styles.guidedKeys} aria-describedby="key-order-help">
        {editor.draft.keys.map((entry, index) => {
          const displayName = sanitizeForDisplay(entry.key.name);
          const lessCertain = linkageKeyIsLessCertain(entry.key, keyFields);
          const oneField = linkageKeyOneFieldMark(entry.key, keyFields);
          const oneFieldId = `${oneFieldIdPrefix}-${index}`;
          const checkbox = (explanationId?: string) => (
            <Checkbox
              aria-describedby={
                [explanationId, oneField !== undefined ? oneFieldId : undefined]
                  .filter((id) => id !== undefined)
                  .join(" ") || undefined
              }
              checked={entry.enabled}
              onChange={(event) =>
                onKeyEnabled(index, event.currentTarget.checked)
              }
              label={
                <>
                  Key {index + 1} -{" "}
                  <span className={styles.mono}>{displayName}</span>
                  {lessCertain && ` (${LESS_CERTAIN_KEY_COPY.mark})`}
                </>
              }
            />
          );
          return (
            <li key={entry.key.name}>
              <div>
                {lessCertain ? (
                  <LessCertainInfo
                    keyName={displayName}
                    remedy={
                      keysFromOpenedConfiguration
                        ? MATCHING_KEYS_LESS_CERTAIN_REMEDY.openedConfiguration
                        : MATCHING_KEYS_LESS_CERTAIN_REMEDY.checkbox
                    }
                  >
                    {checkbox}
                  </LessCertainInfo>
                ) : (
                  checkbox()
                )}
                {oneField !== undefined && (
                  <Text id={oneFieldId} size="xs" c="dimmed">
                    {ONE_FIELD_KEY_COPY.keyLine[oneField]}
                  </Text>
                )}
              </div>
              <span className={styles.movers}>
                <ActionIcon
                  variant="default"
                  aria-label={`Move ${displayName} earlier`}
                  disabled={index === 0}
                  onClick={() => onKeyMoved(index, -1)}
                >
                  <IconArrowUp size={15} />
                </ActionIcon>
                <ActionIcon
                  variant="default"
                  aria-label={`Move ${displayName} later`}
                  disabled={index === keyCount - 1}
                  onClick={() => onKeyMoved(index, 1)}
                >
                  <IconArrowDown size={15} />
                </ActionIcon>
              </span>
            </li>
          );
        })}
      </ol>
      {showsSharedValueKey && (
        <Alert variant="light" color="secondary" role="note" my="sm">
          {SHARED_VALUE_CAVEAT}
        </Alert>
      )}
      {keysError !== undefined && !highestHeldWithoutRules && (
        <p
          role="alert"
          className={`${styles.small} ${styles.statusLine} ${styles.statusLineDanger}`}
        >
          {keysError}
        </p>
      )}
      <Switch
        label="Expert authoring"
        description={
          saved === undefined
            ? "Build linkage keys element by element, edit transforms and swaps, and import or export the terms as JSON or YAML. Editing keys here replaces the choice of built-in rules above."
            : "Build linkage keys element by element, and edit transforms and swaps. Editing keys here replaces the choice of built-in rules above."
        }
        checked={expertMode}
        onChange={(event) => onExpertMode(event.currentTarget.checked)}
        my="md"
      />
      {expertMode ? (
        <ExpertKeyEditor
          draft={editor.draft}
          declaredFields={declaredFields}
          keyFields={keyFields}
          keyVerdict={keyVerdict}
          onChange={onAuthoredDraft}
          announce={announce}
        />
      ) : (
        saved === undefined && (
          <Alert variant="light" color="secondary" role="note">
            Turn on expert authoring to edit keys element by element and to
            import or export the terms.
          </Alert>
        )
      )}
    </>
  );
}

/**
 * The matching settings -- the linkage strategy and deduplication controls,
 * each live while the exchange applies what it writes. On a count-only draft
 * the strategy choice is disabled, its value kept, and each option is described
 * by the statement that it changes nothing.
 */
export function MatchingSettings({
  draft,
  onStrategy,
  onDeduplicate,
  offersDeduplicate = true,
  heading: Heading = "h2",
}: {
  draft: Pick<
    AdvancedInviteDraft,
    "algorithm" | "linkageStrategy" | "deduplicate"
  >;
  onStrategy: (strategy: LinkageStrategy) => void;
  onDeduplicate: (deduplicate: boolean) => void;
  offersDeduplicate?: boolean;
  /** The heading's level, one below the page's own. */
  heading?: "h2" | "h4";
}) {
  const countOnly = draft.algorithm === "psi-c";
  const countOnlyStatementId = useId();
  return (
    <>
      <Heading>Matching settings</Heading>
      <Radio.Group
        label={LINKAGE_STRATEGY_LABEL}
        value={draft.linkageStrategy}
        disabled={countOnly}
        // Parsed rather than trusted so a Radio value literal drifting from
        // the enum throws loudly instead of typechecking clean.
        onChange={(value) => onStrategy(LinkageStrategySchema.parse(value))}
      >
        <Radio
          value="cascade"
          label={LINKAGE_STRATEGY_OPTION_COPY.cascade.label}
          description={
            countOnly
              ? undefined
              : LINKAGE_STRATEGY_OPTION_COPY.cascade.description
          }
          aria-describedby={countOnly ? countOnlyStatementId : undefined}
          mt="xs"
        />
        <Radio
          value="single-pass"
          label={LINKAGE_STRATEGY_OPTION_COPY["single-pass"].label}
          description={
            countOnly
              ? undefined
              : LINKAGE_STRATEGY_OPTION_COPY["single-pass"].description
          }
          aria-describedby={countOnly ? countOnlyStatementId : undefined}
          mt="xs"
        />
      </Radio.Group>
      {runsSinglePassLink(draft) && (
        <Alert color="info" title={SINGLE_PASS_DISCLOSURE_TITLE} mt="sm">
          {SINGLE_PASS_TERMS_STATEMENT}
        </Alert>
      )}
      {countOnly && (
        <Alert
          id={countOnlyStatementId}
          variant="light"
          color="secondary"
          role="note"
          mt="sm"
        >
          {COUNT_ONLY_DECLARED_STRATEGY_STATEMENT}
        </Alert>
      )}
      {/* The accepting party's own side of the cardinality is not this control's
      to set: acceptance derives it as false, so what this authors is one-sided
      by construction. */}
      {offersDeduplicate && (
        <Checkbox
          label="Allow several of your records to match one partner record"
          checked={draft.deduplicate}
          onChange={(event) => onDeduplicate(event.currentTarget.checked)}
          mt="md"
        />
      )}
    </>
  );
}

/** The Matching keys tab of an invitation: its keys, its matching settings, and
 * in Expert authoring a terms import and export. */
export function KeysTab({
  csv,
  onStrategy,
  onDeduplicate,
  onImport,
  backLabel,
  onBack,
  ...keys
}: MatchingKeysProps & {
  csv: AcquiredCsv;
  onStrategy: (strategy: LinkageStrategy) => void;
  onDeduplicate: (deduplicate: boolean) => void;
  /** Put in place the editor imported terms and a pasted configuration's
   * cleaning steps loaded to. */
  onImport: (editor: InviterEditor) => void;
  /** The label of the step the tab was opened from, which
   * {@link onBack} returns to. */
  backLabel: string;
  onBack: () => void;
}) {
  const { editor, expertMode } = keys;
  const currentTerms = useMemo(
    () => buildAdvancedTerms(editor.draft),
    [editor.draft],
  );
  return (
    <>
      <button type="button" className={styles.backlink} onClick={onBack}>
        {"\u2190"} Back to {backLabel}
      </button>
      <p className={styles.eyebrow}>Customize</p>
      <h1 tabIndex={-1}>Matching keys</h1>
      <MatchingKeysEditor {...keys} />
      <MatchingSettings
        draft={editor.draft}
        onStrategy={onStrategy}
        onDeduplicate={onDeduplicate}
      />
      {expertMode && (
        <>
          <h2>Import or export</h2>
          <p className={`${styles.small} ${styles.sub}`}>
            Reuse these terms between exchanges, or keep them under version
            control.
          </p>
          <TermsImportExport
            currentTerms={currentTerms}
            downloadWithheld={commonIdFields(editor.draft).some(
              ({ problem }) => problem !== undefined,
            )}
            pasted={(terms, standardization) =>
              editorWithPastedConfiguration(editor, csv, terms, standardization)
            }
            onImport={onImport}
          />
        </>
      )}
    </>
  );
}

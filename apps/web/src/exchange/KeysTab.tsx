import { useId, useMemo } from "react";

import {
  ActionIcon,
  Alert,
  Anchor,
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
} from "@alcove/core/consent/consentFacts";
import { LinkageStrategySchema } from "@alcove/linkage-terms/linkageTermsSchema";
import { linkageKeyIsLessCertain } from "@alcove/core/consent/lessCertainKey";
import { linkageKeyOneFieldMark } from "@alcove/core/consent/oneFieldKey";
import { runsSinglePassLink } from "@alcove/linkage-terms/linkageTermsPolicy";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  LINKAGE_STRATEGY_LABEL,
  LINKAGE_STRATEGY_OPTION_COPY,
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

import type { AcquiredCsv, InviterEditor } from "@psi/inviterEditor";
import type { AdvancedInviteDraft } from "@psi/authoring/advancedInvite";
import type { LinkageStrategy } from "@alcove/linkage-terms/linkageTermsSchema";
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

/**
 * The Matching keys tab: the built-in rule choice the guided keys are drawn from
 * the built-in catalog with, the guided ordered key list (enable + reorder),
 * the expert switch that opens element-by-element authoring and terms
 * import/export, and the matching settings -- the linkage strategy and
 * deduplication controls, each live while the exchange applies what it writes.
 * On a count-only draft the strategy choice is disabled, its value kept, and
 * each option is described by the statement that it changes nothing.
 *
 * The list holds the built-in keys the chosen floor selects for these
 * columns, each with a checkbox and the reorder pair, and a key core marks
 * less certain (`linkageKeyIsLessCertain`) states the mark in its label with
 * the button that explains it, and the button beside the list's help line
 * explains the short forms the built-in key names use, shown only while the
 * listed keys are built-in. Highest precision is
 * disabled, naming the columns it needs, while the columns supply none of its
 * rules; still chosen then, it keeps the list empty and that reason replaces
 * the key error
 * (`highestPrecisionHeldWithoutRules`). The floor is withheld for keys written
 * in Expert authoring, loaded from a document, or stated by an opened
 * configuration on the console (`keysFromOpenedConfiguration`,
 * `@exchange/inviterScreenModel`): no floor selected them. In its place, where
 * the file supplies a built-in rule, an action replaces those keys, fields and
 * cleaning with a new invitation's (`editorOffersUseBuiltInRules`).
 */
export function KeysTab({
  editor,
  csv,
  expertMode,
  onExpertMode,
  onPrecisionFloorSelection,
  onUseBuiltInRules,
  keysFromOpenedConfiguration = false,
  onKeyEnabled,
  onKeyMoved,
  onAuthoredDraft,
  onStrategy,
  onDeduplicate,
  onImport,
  keysError,
  announce,
  onBack,
}: {
  editor: InviterEditor;
  csv: AcquiredCsv;
  expertMode: boolean;
  onExpertMode: (on: boolean) => void;
  /** Reseed the guided keys at a built-in rule choice. */
  onPrecisionFloorSelection: (selection: PrecisionFloorSelection) => void;
  /** Replace keys no floor selected, with their fields and cleaning, by a new
   * invitation's, once the operator confirms. */
  onUseBuiltInRules: () => void;
  /** Whether the keys are an opened configuration's, which the partner
   * agreed to (`keysFromOpenedConfiguration`, `@exchange/inviterScreenModel`):
   * the floor is withheld over them. */
  keysFromOpenedConfiguration?: boolean;
  onKeyEnabled: (index: number, enabled: boolean) => void;
  onKeyMoved: (index: number, offset: -1 | 1) => void;
  onAuthoredDraft: (draft: AdvancedInviteDraft) => void;
  onStrategy: (strategy: LinkageStrategy) => void;
  onDeduplicate: (deduplicate: boolean) => void;
  /** Put in place the editor imported terms and a pasted configuration's
   * cleaning steps loaded to. */
  onImport: (editor: InviterEditor) => void;
  /** The validation message for the key set, rendered inline beside the list
   * it names (the work column's Problems block shows it too). */
  keysError: string | undefined;
  announce: (message: string) => void;
  onBack: () => void;
}) {
  const keyVerdict = useMemo(() => keySatisfiabilityFor(editor), [editor]);
  const declaredFields = useMemo(
    () => declaredFieldsFor(editor.draft),
    [editor.draft],
  );
  const currentTerms = useMemo(
    () => buildAdvancedTerms(editor.draft),
    [editor.draft],
  );
  // Types a field as the built terms do, so for terms that can be generated
  // this list and the partner's acceptance screen agree. A field the terms
  // omit (a turned-off key's, or a turned-on key's the columns cannot supply,
  // which blocks generation) takes the columns' type, then the loaded
  // document's, the order the terms' own reconciliation uses. A later entry
  // wins.
  const keyFields = useMemo(() => {
    // The draft's keys read a common ID by its own name, not the typed one.
    const { commonIdNames: _typed, ...draft } = editor.draft;
    return [
      ...(draft.importedLinkageFields ?? []),
      ...declaredFields,
      ...buildAdvancedTerms(draft).linkageFields,
    ];
  }, [declaredFields, editor.draft]);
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
  const countOnly = editor.draft.algorithm === "psi-c";
  const countOnlyStatementId = useId();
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
      <button type="button" className={styles.backlink} onClick={onBack}>
        {"\u2190"} Back to Review &amp; create
      </button>
      <p className={styles.eyebrow}>Customize</p>
      <h1 tabIndex={-1}>Matching keys</h1>
      {offersUseBuiltInRules && (
        <Group my="sm">
          <ConfirmedActionButton
            label={USE_BUILT_IN_RULES_LABEL}
            variant="default"
            statement={USE_BUILT_IN_RULES_STATEMENT}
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
              <Anchor
                inherit
                href={BUILT_IN_RULES_GUIDE_URL}
                target="_blank"
                rel="noreferrer"
              >
                {BUILT_IN_RULES_INFO.linkText}
              </Anchor>
            </>
          }
          controls={(explanationId) => (
            <>
              <Input.Description id={builtInRulesDescriptionId}>
                Changing this lists the rules it selects that your file
                supplies, in the built-in order. Keys you turned off stay off,
                and keys it adds are turned on.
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
                          ? HIGHEST_PRECISION_UNAVAILABLE_REASON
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
        description="Build linkage keys element by element, edit transforms and swaps, and import or export the terms as JSON or YAML. Editing keys here replaces the choice of built-in rules above."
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
        <Alert variant="light" color="secondary" role="note">
          Turn on expert authoring to edit keys element by element and to import
          or export the terms.
        </Alert>
      )}
      <h2>Matching settings</h2>
      <Radio.Group
        label={LINKAGE_STRATEGY_LABEL}
        value={editor.draft.linkageStrategy}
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
      {runsSinglePassLink(editor.draft) && (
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
      <Checkbox
        label="Allow several of your records to match one partner record"
        checked={editor.draft.deduplicate}
        onChange={(event) => onDeduplicate(event.currentTarget.checked)}
        mt="md"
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

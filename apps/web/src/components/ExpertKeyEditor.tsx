import { useMemo, useRef, useState } from "react";

import {
  ActionIcon,
  Badge,
  Button,
  Collapse,
  Divider,
  Group,
  MultiSelect,
  Paper,
  Select,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronRight,
  IconPlus,
  IconTrash,
} from "@tabler/icons-react";
import { useReducedMotion } from "@mantine/hooks";

import { ONE_FIELD_KEY_COPY } from "@alcove/core/consent/consentFacts";
import { linkageKeyOneFieldMark } from "@alcove/core/consent/oneFieldKey";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  KEY_CONDITION_CONTROL,
  keyConditionOptions,
  withKeyCondition,
} from "@psi/authoring/keyCondition";
import {
  addElement,
  addKey,
  commonIdNames,
  draftKeysAreBuiltIn,
  moveElement,
  removeAllKeys,
  removeElement,
  removeKey,
  updateElementAt,
  updateKeyAt,
} from "@psi/authoring/advancedInvite";
import { REMOVE_ALL_KEYS_STATEMENT } from "@psi/inviterEditor";
import { linkageFieldLabel } from "@psi/authoring/linkageFieldLabel";

import { ConfirmedActionButton } from "@components/ConfirmedActionButton";
import { StepListEditor } from "@components/StepListEditor";

import type {
  LinkageField,
  LinkageKey,
  LinkageKeyElement,
} from "@alcove/linkage-terms/linkageTermsSchema";

import type {
  AdvancedInviteDraft,
  FuzzyComparison,
} from "@psi/authoring/advancedInvite";
import type { KeyVerdict } from "@psi/inviterEditor";
import type { StatusColour } from "@theme";

/** The expert-editor badge copy and Mantine color for a per-key verdict
 * ({@link KeyVerdict}). A dead key is amber rather than red because its columns
 * do resolve and the remedy is the transform, not the file -- it closes Generate
 * all the same. The missing field is escaped for display: an imported key's
 * field reference is the document author's text. */
function keyVerdictBadge(verdict: KeyVerdict): {
  label: string;
  color: StatusColour;
  ariaLabel: string;
} {
  switch (verdict.fitness) {
    case "satisfiable":
      return {
        label: "your file supplies it",
        color: "success",
        ariaLabel: "Your file supplies every field this key uses",
      };
    case "unsatisfiable": {
      const field = sanitizeForDisplay(verdict.missingField);
      return {
        label: `no column for ${field}`,
        color: "error",
        ariaLabel: `Your file has no column for ${field}`,
      };
    }
    case "dead":
      return {
        label: "cleaning drops every value",
        color: "warn",
        ariaLabel:
          "This key's cleaning drops every value; review the transform",
      };
  }
}

/** Plain-language label for every fuzzy-comparison expansion an element can
 * declare. Keyed by @alcove/linkage-terms's union rather than listed as an array, so an
 * expansion added to `GenerateFuzzyComparisons` without a label here fails to
 * compile -- the totality `expandsOnReceiverOnly` and `fuzzyCandidateCeiling`
 * hold in core, at the one surface that offers the choice. An unoffered
 * expansion would be authorable by import and unreachable in the editor. */
const FUZZY_LABELS: Record<FuzzyComparison, string> = {
  transpositions: "Two-digit transpositions",
  edit_distances: "Single-character edits",
  adjacent_years: "Adjacent years (+/- 1)",
  adjacent_days: "Adjacent days (+/- 1)",
  day_month_swaps: "Day and month exchanged",
};

/** What each choice matches, stated under the control once one is chosen. */
const FUZZY_DESCRIPTIONS: Record<FuzzyComparison, string> = {
  transpositions: "Also match values with two characters swapped",
  edit_distances: "Also match values one typo away",
  adjacent_years: "Also match dates one year away",
  adjacent_days: "Also match dates one day away",
  day_month_swaps: "Also match dates with the day and month swapped",
};

/** The control's options, in the order the labels above declare. */
const FUZZY_OPTIONS: Array<{ value: FuzzyComparison; label: string }> = (
  Object.keys(FUZZY_LABELS) as Array<FuzzyComparison>
).map((value) => ({ value, label: FUZZY_LABELS[value] }));

/** The effective identifier of an element within its key -- its alias if set,
 * otherwise the field name. This is what a swap target names and what must be
 * unique within a key (the schema enforces both). */
function elementIdentifier(element: LinkageKeyElement): string {
  return element.name ?? element.field;
}

/**
 * The expert key-authoring surface: an ordered list of linkage keys, each
 * fully editable element-by-element. A key has a name, an ordered list of
 * elements (each a field reference chosen from the declared list, an optional
 * alias, a transform pipeline, and an optional fuzzy expansion), an optional
 * two-of-N swap over its own element identifiers, and an optional field it
 * matches only where one side is missing ({@link keyConditionOptions}). Keys
 * and elements add, remove, and reorder with keyboard-operable controls, and
 * one control removes every key, asking first where the list holds a key that
 * is not a built-in key ({@link draftKeysAreBuiltIn}).
 *
 * Presentational over the draft: it computes the next draft with the pure helpers
 * in {@link advancedInvite} and emits it through {@link onChange}; the host owns
 * the state and the live-region announcements. Field references are chosen from
 * {@link declaredFields} (never free-typed) and swap targets from the key's own
 * element identifiers (never free text), so a dangling reference cannot be
 * authored here -- the core schema stays the single validation source.
 */
export function ExpertKeyEditor({
  draft,
  declaredFields,
  keyFields,
  keyVerdict,
  onChange,
  announce,
}: {
  draft: AdvancedInviteDraft;
  /** The fields a key element may reference, in offer order (metadata-derived). */
  declaredFields: Array<LinkageField>;
  /** The fields the keys' marks read, as KeysTab merges them. */
  keyFields: ReadonlyArray<Pick<LinkageField, "name" | "type">>;
  /** The per-key badge verdict at this index ({@link KeyVerdict}): satisfiable,
   * unsatisfiable (a missing field), or dead (a self-defeating transform).
   * Undefined shows no badge. */
  keyVerdict: (keyIndex: number) => KeyVerdict | undefined;
  onChange: (next: AdvancedInviteDraft) => void;
  /** Emit a message to the host's polite live region. */
  announce: (message: string) => void;
}) {
  // Stable React keys for keys and elements, tracked by object identity so a
  // reorder follows the logical row and a text edit keeps the same input mounted
  // (no focus loss mid-typing). The pure edit helpers replace the edited key /
  // element object, so editKey / editElement keep its id across the replacement
  // -- the same idiom StepListEditor uses for a step. Reorder and the sibling
  // map() preserve object references, so those ids persist automatically.
  const keyIds = useRef(new WeakMap<LinkageKey, string>());
  const elementIds = useRef(new WeakMap<LinkageKeyElement, string>());
  const nextId = useRef(0);
  const idFor = <T extends object>(map: WeakMap<T, string>, obj: T): string => {
    let id = map.get(obj);
    if (id === undefined) {
      id = String(nextId.current++);
      map.set(obj, id);
    }
    return id;
  };
  const carry = <T extends object>(
    map: WeakMap<T, string>,
    from: T,
    to: T,
  ): void => {
    const id = map.get(from);
    if (id !== undefined) map.set(to, id);
  };

  // Removing a key or element unmounts the row that held focus, which would
  // otherwise fall to document.body. Move focus to a stable, always-present
  // control in the same scope instead: the "Add a key" button after a key
  // removal, and the owning key's "Add an element" button after an element
  // removal. Both buttons survive the removal (they are not in the removed row),
  // so focusing them synchronously after the change keeps focus where the next
  // action lives. Per-key add-element buttons are tracked by the key's stable id.
  const addKeyRef = useRef<HTMLButtonElement>(null);
  const addElementRefs = useRef(new Map<string, HTMLButtonElement>());

  // Which key cards are expanded, by the key's stable id (the same id its React
  // key and focus tracking use). Keys start collapsed -- showing only their name,
  // satisfiability badge, and reorder/remove controls -- so a long key list reads
  // as an overview; the element editor, alias, transform, and swap live one expand
  // down. A newly added key is expanded on creation (see the Add a key handler), so
  // the operator is dropped straight into editing it.
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const toggleKeyExpanded = (id: string): void =>
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const reduceMotion = useReducedMotion();
  const listsOnlyBuiltInKeys = useMemo(
    () => draftKeysAreBuiltIn(draft),
    [draft],
  );

  // The draft reads a common ID by its own name; what is shown is the name the
  // terms give it.
  const names = useMemo(() => commonIdNames(draft), [draft]);
  const elementLabelFor = ({ name, field }: LinkageKeyElement): string =>
    sanitizeForDisplay(name ?? names.get(field) ?? field);
  // Two fields can share a name while creating is blocked, and Mantine's Select
  // throws on a repeated value.
  const offeredFields = declaredFields.filter(
    ({ name }, at) =>
      declaredFields.findIndex((field) => field.name === name) === at,
  );
  const fieldOptions = offeredFields.map((field) => ({
    value: field.name,
    label: linkageFieldLabel(field, names),
  }));
  // `.at(0)` (not `[0]`) so the type is genuinely `string | undefined` -- the
  // declared field list can be empty (a file with no linkage columns), which the
  // guard below handles.
  const firstField = declaredFields.at(0)?.name;

  // A key edit replaces the key object; carry its id so its card stays mounted.
  const editKey = (
    keyIndex: number,
    fn: (key: LinkageKey) => LinkageKey,
  ): void => {
    const before = draft.keys[keyIndex].key;
    const next = updateKeyAt(draft, keyIndex, fn);
    carry(keyIds.current, before, next.keys[keyIndex].key);
    onChange(next);
  };

  // An element edit replaces both the element and its containing key object;
  // carry both ids so the element row and its card stay mounted.
  const editElement = (
    keyIndex: number,
    elementIndex: number,
    fn: (element: LinkageKeyElement) => LinkageKeyElement,
  ): void => {
    const beforeKey = draft.keys[keyIndex].key;
    const beforeEl = beforeKey.elements[elementIndex];
    const next = updateElementAt(draft, keyIndex, elementIndex, fn);
    const afterKey = next.keys[keyIndex].key;
    carry(keyIds.current, beforeKey, afterKey);
    carry(elementIds.current, beforeEl, afterKey.elements[elementIndex]);
    onChange(next);
  };

  // A structural element edit (add/remove/move) produced by the pure helpers
  // replaces the containing key object; carry the key's id so its card stays
  // mounted across the edit (otherwise the whole card -- and every element row,
  // and the "Add an element" button focus lands on -- remounts). Surviving element
  // objects keep their identity through the helpers, so their ids persist on their
  // own; only the replaced key object needs the carry.
  const applyKeyStructureEdit = (
    keyIndex: number,
    next: AdvancedInviteDraft,
  ): void => {
    carry(keyIds.current, draft.keys[keyIndex].key, next.keys[keyIndex].key);
    onChange(next);
  };

  const moveKey = (keyIndex: number, direction: -1 | 1): void => {
    const target = keyIndex + direction;
    if (target < 0 || target >= draft.keys.length) return;
    const keys = [...draft.keys];
    [keys[keyIndex], keys[target]] = [keys[target], keys[keyIndex]];
    onChange({ ...draft, keys });
    announce(
      `Moved ${sanitizeForDisplay(keys[target].key.name)} to position ${target + 1} of ${keys.length}. ` +
        "Keys earlier in the list match first.",
    );
  };

  if (firstField === undefined)
    return (
      <Text size="sm" c="error" role="alert">
        Your columns declare no linkage fields to build a key from. Set a
        column&apos;s type under Your columns above.
      </Text>
    );

  return (
    <Stack gap="sm">
      <Stack
        gap="sm"
        component="ol"
        aria-label="Linkage keys"
        style={{ listStyle: "none", padding: 0, margin: 0 }}
      >
        {draft.keys.map((entry, keyIndex) => {
          const key = entry.key;
          // Sanitized for use in aria-labels and live-region announcements: an
          // imported key name is partner-controlled free text, so control / bidi /
          // homoglyph bytes must not reach an attribute or announcement raw. The
          // editable Key name input below shows the raw value (it is what the
          // inviter edits and owns).
          const keyLabel = sanitizeForDisplay(key.name);
          // The collapsed header's visible name: the sanitized key name, or a
          // placeholder when it is blank so the toggle is never an empty target.
          const keyDisplayName =
            keyLabel.trim() === "" ? "Unnamed key" : keyLabel;
          const verdict = keyVerdict(keyIndex);
          const badge = verdict && keyVerdictBadge(verdict);
          const keyId = idFor(keyIds.current, key);
          const keyOpen = expandedKeys.has(keyId);
          const keyBodyId = `key-body-${keyId}`;
          const keyOneField = linkageKeyOneFieldMark(key, keyFields);
          const keyOneFieldId = `key-one-field-${keyId}`;
          // One swap option per element, keyed by its identifier, deduplicated by
          // value: two elements can transiently share an identifier mid-edit (e.g.
          // an alias clears to a name another element already uses). Mantine's
          // MultiSelect throws on a duplicate option value, crashing the editor
          // instead of showing the inline error the state validation would flag;
          // addElement avoids the collision, so this guards only a hand edit.
          const seenSwapIds = new Set<string>();
          const swapData = key.elements.flatMap((el) => {
            const value = elementIdentifier(el);
            if (seenSwapIds.has(value)) return [];
            seenSwapIds.add(value);
            return [{ value, label: elementLabelFor(el) }];
          });
          return (
            <Paper key={keyId} withBorder p="sm" component="li">
              <Stack gap="xs">
                <Group justify="space-between" wrap="nowrap" align="center">
                  {/* Collapse toggle: the chevron plus the key name, which is the
                      button's accessible label. Keys start collapsed, so the list
                      displays as an overview; the editor body is one expand down. */}
                  <UnstyledButton
                    onClick={() => toggleKeyExpanded(keyId)}
                    aria-expanded={keyOpen}
                    aria-controls={keyBodyId}
                    aria-describedby={
                      keyOneField !== undefined ? keyOneFieldId : undefined
                    }
                    style={{ flex: 1, minWidth: 0 }}
                  >
                    <Group gap={4} wrap="nowrap">
                      <IconChevronRight
                        size={16}
                        aria-hidden
                        style={{
                          flexShrink: 0,
                          transform: keyOpen ? "rotate(90deg)" : "rotate(0deg)",
                          transition: reduceMotion
                            ? undefined
                            : "transform 150ms ease",
                        }}
                      />
                      <Text size="sm" fw={500} truncate>
                        {keyDisplayName}
                      </Text>
                    </Group>
                  </UnstyledButton>
                  <Group gap={2} wrap="nowrap">
                    {badge && (
                      <Badge
                        size="xs"
                        variant="light"
                        color={badge.color}
                        role="img"
                        aria-label={badge.ariaLabel}
                      >
                        {badge.label}
                      </Badge>
                    )}
                    <ActionIcon
                      variant="subtle"
                      disabled={keyIndex === 0}
                      onClick={() => moveKey(keyIndex, -1)}
                      aria-label={`Move ${keyLabel} earlier`}
                    >
                      <IconArrowUp size={16} />
                    </ActionIcon>
                    <ActionIcon
                      variant="subtle"
                      disabled={keyIndex === draft.keys.length - 1}
                      onClick={() => moveKey(keyIndex, 1)}
                      aria-label={`Move ${keyLabel} later`}
                    >
                      <IconArrowDown size={16} />
                    </ActionIcon>
                    <ActionIcon
                      variant="subtle"
                      color="error"
                      onClick={() => {
                        onChange(removeKey(draft, keyIndex));
                        announce(`Removed key ${keyLabel}.`);
                        // Keep focus in the editor (the removed card held it).
                        addKeyRef.current?.focus();
                      }}
                      aria-label={`Remove key ${keyLabel}`}
                    >
                      <IconTrash size={16} />
                    </ActionIcon>
                  </Group>
                </Group>
                {/* Under the header rather than in its no-wrap group, and
                    outside the collapsed body, so it shows on a collapsed key. */}
                {keyOneField !== undefined && (
                  <Text id={keyOneFieldId} size="xs" c="dimmed">
                    {ONE_FIELD_KEY_COPY.keyLine[keyOneField]}
                  </Text>
                )}

                <div id={keyBodyId}>
                  <Collapse expanded={keyOpen}>
                    <Stack gap="xs" pt="xs">
                      <TextInput
                        label="Key name"
                        value={key.name}
                        onChange={(e) =>
                          editKey(keyIndex, (k) => ({
                            ...k,
                            name: e.target.value,
                          }))
                        }
                      />
                      <Stack
                        gap="xs"
                        component="ol"
                        aria-label={`Elements of ${keyLabel}`}
                        style={{
                          listStyle: "none",
                          padding: 0,
                          margin: 0,
                        }}
                      >
                        {key.elements.map((element, elementIndex) => {
                          // The element's own identifier (alias or field), named in its
                          // controls and announcements -- matching the key/step controls,
                          // which name their item rather than its bare ordinal.
                          const elementLabel = elementLabelFor(element);
                          return (
                            <Paper
                              key={idFor(elementIds.current, element)}
                              withBorder
                              p="xs"
                              component="li"
                              bg="var(--mantine-color-default-hover)"
                            >
                              <Stack gap="xs">
                                <Group
                                  justify="space-between"
                                  wrap="nowrap"
                                  align="flex-end"
                                >
                                  <Select
                                    label="Field"
                                    data={fieldOptions}
                                    value={element.field}
                                    allowDeselect={false}
                                    onChange={(value) =>
                                      value !== null &&
                                      editElement(
                                        keyIndex,
                                        elementIndex,
                                        (el) => ({
                                          ...el,
                                          field: value,
                                        }),
                                      )
                                    }
                                    style={{ flex: 1 }}
                                  />
                                  <Group gap={2} wrap="nowrap">
                                    <ActionIcon
                                      variant="subtle"
                                      disabled={elementIndex === 0}
                                      onClick={() => {
                                        applyKeyStructureEdit(
                                          keyIndex,
                                          moveElement(
                                            draft,
                                            keyIndex,
                                            elementIndex,
                                            -1,
                                          ),
                                        );
                                        // Name + new position so each announcement differs
                                        // (a repeated identical string is not re-announced).
                                        announce(
                                          `Moved ${elementLabel} to position ${elementIndex} of ${key.elements.length}.`,
                                        );
                                      }}
                                      aria-label={`Move element ${elementIndex + 1} (${elementLabel}) earlier`}
                                    >
                                      <IconArrowUp size={16} />
                                    </ActionIcon>
                                    <ActionIcon
                                      variant="subtle"
                                      disabled={
                                        elementIndex === key.elements.length - 1
                                      }
                                      onClick={() => {
                                        applyKeyStructureEdit(
                                          keyIndex,
                                          moveElement(
                                            draft,
                                            keyIndex,
                                            elementIndex,
                                            1,
                                          ),
                                        );
                                        announce(
                                          `Moved ${elementLabel} to position ${elementIndex + 2} of ${key.elements.length}.`,
                                        );
                                      }}
                                      aria-label={`Move element ${elementIndex + 1} (${elementLabel}) later`}
                                    >
                                      <IconArrowDown size={16} />
                                    </ActionIcon>
                                    <ActionIcon
                                      variant="subtle"
                                      color="error"
                                      disabled={key.elements.length === 1}
                                      onClick={() => {
                                        applyKeyStructureEdit(
                                          keyIndex,
                                          removeElement(
                                            draft,
                                            keyIndex,
                                            elementIndex,
                                          ),
                                        );
                                        announce(`Removed ${elementLabel}.`);
                                        // Keep focus in the key (the removed row held it).
                                        addElementRefs.current
                                          .get(idFor(keyIds.current, key))
                                          ?.focus();
                                      }}
                                      aria-label={`Remove element ${elementIndex + 1} (${elementLabel})`}
                                    >
                                      <IconTrash size={16} />
                                    </ActionIcon>
                                  </Group>
                                </Group>

                                <TextInput
                                  label="Alias (optional)"
                                  description="A name for this element, needed only to tell two elements of the same field apart or to target a swap"
                                  value={element.name ?? ""}
                                  onChange={(e) =>
                                    editElement(
                                      keyIndex,
                                      elementIndex,
                                      (el) => {
                                        const name = e.target.value;
                                        const next = { ...el };
                                        if (name === "") delete next.name;
                                        else next.name = name;
                                        return next;
                                      },
                                    )
                                  }
                                />

                                <div>
                                  <Text size="xs" fw={600} mb={4}>
                                    Transform before matching
                                  </Text>
                                  <StepListEditor
                                    steps={element.transform ?? []}
                                    addStepLabel="Add a transform"
                                    emptyHint="No transforms: the field value is matched as-is."
                                    offerFanOut
                                    onStepsChange={(steps) =>
                                      editElement(
                                        keyIndex,
                                        elementIndex,
                                        (el) => {
                                          const next = { ...el };
                                          if (steps.length === 0)
                                            delete next.transform;
                                          else next.transform = steps;
                                          return next;
                                        },
                                      )
                                    }
                                  />
                                </div>

                                <Select
                                  label="Fuzzy comparison"
                                  data={FUZZY_OPTIONS}
                                  value={
                                    element.generateFuzzyComparisons ?? null
                                  }
                                  clearable
                                  description={
                                    element.generateFuzzyComparisons ===
                                    undefined
                                      ? "Also match values close to this one, such as one typo away"
                                      : FUZZY_DESCRIPTIONS[
                                          element.generateFuzzyComparisons
                                        ]
                                  }
                                  onChange={(value) =>
                                    editElement(
                                      keyIndex,
                                      elementIndex,
                                      (el) => {
                                        const next = { ...el };
                                        // Mantine infers the value type from the typed
                                        // FUZZY_OPTIONS data, so it is a FuzzyComparison
                                        // (or null) without an assertion.
                                        if (value === null)
                                          delete next.generateFuzzyComparisons;
                                        else
                                          next.generateFuzzyComparisons = value;
                                        return next;
                                      },
                                    )
                                  }
                                />
                              </Stack>
                            </Paper>
                          );
                        })}
                      </Stack>

                      <Group
                        justify="space-between"
                        wrap="nowrap"
                        align="flex-end"
                      >
                        <Button
                          variant="light"
                          size="xs"
                          leftSection={<IconPlus size={14} aria-hidden />}
                          ref={(el) => {
                            const id = idFor(keyIds.current, key);
                            if (el) addElementRefs.current.set(id, el);
                            else addElementRefs.current.delete(id);
                          }}
                          onClick={() => {
                            applyKeyStructureEdit(
                              keyIndex,
                              addElement(draft, keyIndex, firstField),
                            );
                            announce("Added an element.");
                          }}
                        >
                          Add an element
                        </Button>
                        <MultiSelect
                          label="Swap (match in either order)"
                          description="Choose exactly two elements that may be matched in either order"
                          data={swapData}
                          value={key.swap ?? []}
                          maxValues={2}
                          clearable
                          size="xs"
                          style={{ flex: 1, maxWidth: 360 }}
                          onChange={(value) =>
                            editKey(keyIndex, (k) => {
                              const next = { ...k };
                              if (value.length === 2)
                                next.swap = [value[0], value[1]];
                              else delete next.swap;
                              return next;
                            })
                          }
                        />
                      </Group>
                      <Select
                        label={KEY_CONDITION_CONTROL.label}
                        description={
                          draft.algorithm === "psi-c"
                            ? KEY_CONDITION_CONTROL.countOnlyDescription
                            : KEY_CONDITION_CONTROL.description
                        }
                        placeholder={KEY_CONDITION_CONTROL.placeholder}
                        data={keyConditionOptions(declaredFields, key, names)}
                        value={key.condition?.missingField ?? null}
                        clearable
                        size="xs"
                        style={{ maxWidth: 480 }}
                        onChange={(value) =>
                          editKey(keyIndex, (k) => withKeyCondition(k, value))
                        }
                      />
                    </Stack>
                  </Collapse>
                </div>
              </Stack>
            </Paper>
          );
        })}
      </Stack>

      <Divider />
      <Group gap="sm">
        <Button
          ref={addKeyRef}
          variant="light"
          leftSection={<IconPlus size={16} aria-hidden />}
          onClick={() => {
            const next = addKey(draft, firstField);
            // Expand the freshly added key (appended last) so the operator lands in
            // its editor rather than a collapsed header. idFor mints its stable id
            // here; the same key object holds that id into the next render, so it
            // displays as expanded.
            const newKey = next.keys[next.keys.length - 1].key;
            setExpandedKeys((prev) =>
              new Set(prev).add(idFor(keyIds.current, newKey)),
            );
            onChange(next);
            announce("Added a key.");
          }}
        >
          Add a key
        </Button>
        <ConfirmedActionButton
          label="Remove all keys"
          variant="danger"
          leftSection={<IconTrash size={16} aria-hidden />}
          disabled={draft.keys.length === 0}
          asksFirst={!listsOnlyBuiltInKeys}
          statement={REMOVE_ALL_KEYS_STATEMENT}
          onConfirm={() => {
            onChange(removeAllKeys(draft));
            announce("Removed all keys.");
            // This button disables on the empty list, which would drop focus.
            addKeyRef.current?.focus();
          }}
        />
      </Group>
    </Stack>
  );
}

import { useRef, useState } from "react";

import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Group,
  Menu,
  Paper,
  Select,
  Stack,
  Switch,
  TagsInput,
  Text,
  TextInput,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconArrowDown,
  IconArrowUp,
  IconInfoCircle,
  IconPlus,
  IconTrash,
} from "@tabler/icons-react";
import { useIsomorphicEffect } from "@mantine/hooks";

import {
  NULL_IF_BOTH_VALUES_REFUSAL,
  declaresBothNullIfValues,
  describeParamFields,
  descriptorFor,
  isStepValid,
  validateParamValue,
} from "@alcove/standardization/standardizationStepParams";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  EXPERT_FUNCTION_GROUPS_FAN_OUT_ONLY,
  EXPERT_FUNCTION_GROUPS_WITHOUT_FAN_OUT,
  INERT_COALESCE_ADVICE,
  STANDARDIZATION_EXPERT_FUNCTION_GROUPS,
  STANDARDIZATION_FUNCTION_GROUPS,
  emptiedParamValue,
  functionDisplay,
  inertCoalesceCause,
  isFanOutFunction,
  stepLabel,
  stepSettingsText,
} from "@psi/standardizationAuthoring";

import { DisclosureSection } from "@components/DisclosureSection";
import { NamedStepNumberInput } from "@components/NamedStepNumberInput";
import { SpokenSpace } from "@components/SpokenSpace";

import type { ParamField } from "@alcove/standardization/standardizationStepParams";
import type { StandardizationFunctionDescriptor } from "@alcove/standardization/standardization";

import type { InputWrapperProps } from "@mantine/core";
import type { ReactNode } from "react";
import type { StandardizationFunctionGroup } from "@psi/standardizationAuthoring";

/**
 * A function step the editor edits: a function name plus its parameters. Both the
 * per-party `StandardizationStep` (data cleaning) and the cross-party
 * `TransformStep` (a linkage-key element transform embedded in the token) are
 * exactly this shape and use the same function vocabulary, so one editor drives
 * both. Structurally identical to those library types, so a host holding either
 * can pass its array here and read the emitted array back without a cast.
 */
export interface EditableStep {
  function: string;
  params?: Record<string, unknown>;
}

/** Build a step's initial params from its descriptor: every param that declares a
 * default is seeded with it (so a `parse_date` opens on `MM/DD/YYYY`, a `phonetic`
 * on `soundex`); a param with no default is left unset for the operator to fill. A
 * step with no seeded params omits the `params` key entirely, matching the shape
 * the default pipelines use. */
function newStep(functionName: string): EditableStep {
  const descriptor = descriptorFor(functionName);
  const params: Record<string, unknown> = {};
  if (descriptor !== undefined)
    for (const field of describeParamFields(descriptor))
      if (field.defaultValue !== undefined)
        params[field.key] = field.defaultValue;
  return Object.keys(params).length > 0
    ? { function: functionName, params }
    : { function: functionName };
}

const DESCRIPTION_UNDER_INPUT: InputWrapperProps["inputWrapperOrder"] = [
  "label",
  "input",
  "description",
  "error",
];

/** A single typed parameter input, rendered as the widget kind the descriptor
 * declares (a number, a select, a tag list, or text) and validated against the
 * descriptor's own schema so an out-of-type value shows an inline error -- never
 * a raw, untyped text box. */
function ParamInput({
  descriptor,
  paramField,
  value,
  onChange,
}: {
  descriptor: StandardizationFunctionDescriptor;
  paramField: ParamField;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const [openedWith] = useState(value);
  const emptied = () => emptiedParamValue(descriptor, paramField, openedWith);
  const isEmpty =
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0);
  // An unset optional param is fine; anything else is validated against the
  // descriptor's declared type, so the control accepts or rejects exactly what
  // the pipeline would.
  const validation =
    paramField.optional && isEmpty
      ? { ok: true as const }
      : validateParamValue(descriptor, paramField.key, value);
  const error = validation.ok ? undefined : validation.message;
  const common = {
    label: paramField.label,
    description:
      value === undefined &&
      paramField.defaultValue !== undefined &&
      paramField.defaultValue !== ""
        ? `Left empty, this step uses ${String(paramField.defaultValue)}.`
        : undefined,
    inputWrapperOrder: DESCRIPTION_UNDER_INPUT,
    error,
    errorProps: { role: "alert" as const },
    size: "xs" as const,
  };

  switch (paramField.kind) {
    case "number":
      return (
        <NamedStepNumberInput
          {...common}
          fieldName={paramField.label}
          value={value as number | string | undefined}
          // A cleared input reports `""`; store it as an unset param
          // (undefined), not the empty string, so a required numeric param reads
          // as missing -- the inline error fires and launch is gated -- rather than
          // a string that the library coerces to a silent full-field exclusion
          // at runtime.
          onChange={(next) => onChange(next === "" ? undefined : next)}
          allowDecimal={false}
        />
      );
    case "enum":
      return (
        <Select
          {...common}
          data={paramField.enumOptions ?? []}
          value={(value as string | undefined) ?? null}
          allowDeselect={false}
          onChange={(next) => next !== null && onChange(next)}
        />
      );
    case "stringArray":
      return (
        <TagsInput
          {...common}
          value={(value as Array<string> | undefined) ?? []}
          onChange={(next) => onChange(next.length > 0 ? next : emptied())}
          placeholder="Type a value and press Enter"
        />
      );
    case "boolean":
      // A boolean param (e.g. split_on's includeOriginal) always validates, so it
      // has no error; render the switch with its label rather than spreading
      // `common`, whose error/errorProps a Switch does not use.
      return (
        <Switch
          label={paramField.label}
          size="xs"
          checked={value === true}
          onChange={(event) => onChange(event.currentTarget.checked)}
        />
      );
    default:
      return (
        <TextInput
          {...common}
          value={(value as string | undefined) ?? ""}
          onChange={(event) => onChange(event.currentTarget.value || emptied())}
        />
      );
  }
}

/** One step row, a line that opens to the step's typed param inputs: its
 * plain-language function label, what its settings are while it is closed, and
 * reorder/remove controls. A step with nothing to edit here does not open, and
 * shows a raw pattern it holds under its label. Under the line, open or closed,
 * are the faults of the step as a whole and the advisory a step that does
 * nothing where it sits earns. */
function StepRow({
  step,
  precedingSteps,
  index,
  count,
  allowRawPatterns,
  offerFanOut,
  startsOpen,
  onParam,
  onMove,
  onRemove,
}: {
  step: EditableStep;
  /** The steps that run before this one in the same pipeline. Passed because a
   * `coalesce`'s effect is a property of its POSITION, not of the step alone (see
   * {@link inertCoalesceCause}), so the row cannot judge itself in isolation. */
  precedingSteps: ReadonlyArray<EditableStep>;
  index: number;
  count: number;
  /** When set, the raw-pattern (`tier: "regex"`) family is editable here; otherwise
   * those steps render read-only. */
  allowRawPatterns: boolean;
  /** When set, a fan-out step is editable even without `allowRawPatterns`. */
  offerFanOut: boolean;
  /** Whether the row mounts open, as one just added does. */
  startsOpen: boolean;
  onParam: (key: string, value: unknown) => void;
  onMove: (direction: -1 | 1) => void;
  onRemove: () => void;
}) {
  const descriptor = descriptorFor(step.function);
  const label = stepLabel(step);
  // Advice, never a gate: a pipeline holding one of these is valid, mints, and
  // runs -- the pipeline runs the step as a pass-through. Re-derived on every
  // render, so adding an emptying rule ahead of the step or moving the step
  // after one clears it as the edit commits.
  const inertCoalesce = inertCoalesceCause(step, precedingSteps);
  const isRegexTier = descriptor?.tier === "regex";
  // Editable only when the host enables `allowRawPatterns`; otherwise -- and for
  // any unrecognized function -- the step renders read-only. Per-party cleaning
  // editors enable it (a raw pattern changes only this party's own match rate);
  // the cross-party element-transform editor does not (a token-embedded regex
  // runs on the partner's data, a distinct trust surface), apart from the fan-out
  // steps a key element accepts (`offerFanOut`). Existing regex steps stay
  // reorderable/removable regardless; only editing the pattern needs opt-in.
  const editableDescriptor =
    descriptor !== undefined &&
    (descriptor.tier === "standard" ||
      (allowRawPatterns && isRegexTier) ||
      (offerFanOut && isFanOutFunction(step.function)))
      ? descriptor
      : undefined;
  const editableFields =
    editableDescriptor === undefined
      ? []
      : describeParamFields(editableDescriptor);
  const valid = isStepValid(step);
  // A step with an input to correct mounts open, so the mark on it shows.
  const [open, setOpen] = useState(startsOpen || !valid);
  const title = (
    <>
      <Text span size="sm" fw={500}>
        {label}
      </Text>
      {/* The "advanced" badge marks a raw-pattern step as a risk surface even
          when editable. An unrecognized step takes the alert below instead,
          which says what the operator has to do about it. */}
      {isRegexTier && (
        <Badge
          component="span"
          size="xs"
          variant="light"
          color="secondary"
          ml="xs"
          style={{ verticalAlign: "middle" }}
        >
          advanced
        </Badge>
      )}
    </>
  );

  return (
    <Paper withBorder px="xs" py={4} component="li">
      <Group justify="space-between" wrap="nowrap" align="flex-start">
        {/* The padding centers the title's line on the 28px buttons beside it. */}
        <Stack gap={4} py={4} style={{ flex: 1, minWidth: 0 }}>
          {editableDescriptor !== undefined && editableFields.length > 0 ? (
            <DisclosureSection
              label={title}
              open={open}
              onToggle={setOpen}
              summaryWraps
              summary={
                <>
                  {stepSettingsText(step)}
                  {!valid && !declaresBothNullIfValues(step) && (
                    <>
                      <SpokenSpace />
                      <Text span inherit c="error" ml="xs">
                        Open this step and correct what is marked.
                      </Text>
                    </>
                  )}
                </>
              }
            >
              <Stack gap="xs" pt="xs">
                {editableFields.map((paramField) => (
                  <ParamInput
                    key={paramField.key}
                    descriptor={editableDescriptor}
                    paramField={paramField}
                    value={step.params?.[paramField.key]}
                    onChange={(value) => onParam(paramField.key, value)}
                  />
                ))}
              </Stack>
            </DisclosureSection>
          ) : (
            // Indented as far as the titles behind a chevron.
            <Text
              component="div"
              size="sm"
              pl="calc(16px + var(--mantine-spacing-xs))"
            >
              {title}
            </Text>
          )}
          {/* A step whose function has no descriptor names a function this
              build does not have: its params can be neither checked nor
              edited here, and both hosts hold their gate shut on it -- the
              cleaning lists through `isStepValid`, the key-element list
              through its own descriptor read -- so removing it is the only
              way out. Marked as a malformed param is, since the gate that
              blocks points at what is marked. */}
          {descriptor === undefined && (
            <Alert
              role="alert"
              color="error"
              variant="light"
              p="xs"
              icon={<IconAlertTriangle size={16} aria-hidden />}
              data-testid="unrecognized-step-alert"
            >
              <Text size="xs">
                Alcove does not recognize this step&apos;s function, so its
                settings cannot be checked or edited. Remove the step.
              </Text>
            </Alert>
          )}
          {/* Neither input can be wrong on its own, so the pair is stated
              here: each param validates alone, while the library refuses the step
              declaring both where the document is decoded. */}
          {declaresBothNullIfValues(step) && (
            <Alert
              role="alert"
              color="error"
              variant="light"
              p="xs"
              icon={<IconAlertTriangle size={16} aria-hidden />}
              data-testid="null-if-both-values-alert"
            >
              <Text size="xs">{NULL_IF_BOTH_VALUES_REFUSAL}</Text>
            </Alert>
          )}
          {editableDescriptor === undefined &&
            Object.entries(step.params ?? {}).map(([key, raw]) => (
              <Text
                key={key}
                size="xs"
                c="dimmed"
                ff="monospace"
                pl="calc(16px + var(--mantine-spacing-xs))"
              >
                {sanitizeForDisplay(`${key}: ${describeReadonlyParam(raw)}`)}
              </Text>
            ))}
          {inertCoalesce !== undefined && (
            <Alert
              role="note"
              color="info"
              variant="light"
              p="xs"
              icon={<IconInfoCircle size={16} aria-hidden />}
              data-testid="inert-coalesce-advice"
            >
              <Text size="xs">{INERT_COALESCE_ADVICE[inertCoalesce]}</Text>
            </Alert>
          )}
        </Stack>
        <Group gap={2} wrap="nowrap">
          <ActionIcon
            variant="subtle"
            disabled={index === 0}
            onClick={() => onMove(-1)}
            aria-label={`Move ${label} earlier`}
            data-step-action="up"
          >
            <IconArrowUp size={16} />
          </ActionIcon>
          <ActionIcon
            variant="subtle"
            disabled={index === count - 1}
            onClick={() => onMove(1)}
            aria-label={`Move ${label} later`}
            data-step-action="down"
          >
            <IconArrowDown size={16} />
          </ActionIcon>
          <ActionIcon
            variant="subtle"
            color="error"
            onClick={onRemove}
            aria-label={`Remove ${label}`}
            data-step-action="remove"
          >
            <IconTrash size={16} />
          </ActionIcon>
        </Group>
      </Group>
    </Paper>
  );
}

/** Render a read-only param value for the deferred-tier note. Best-effort: a
 * structured value is JSON-encoded; the caller sanitizes the whole line. */
function describeReadonlyParam(value: unknown): string {
  if (typeof value === "string") return value;
  // A null/undefined param has no value to show; render it blank rather than the
  // literal strings "null"/"undefined", which would read as data to the operator.
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

/**
 * The shared lower-level step-list editor: an ordered, editable list of function
 * steps with typed param inputs, keyboard-operable reorder/remove, and a grouped
 * "add a step" menu driven by the standard-tier functions. Presentational -- it
 * holds no step state of its own; it renders `steps` and emits the next array
 * through {@link onStepsChange}, so the host owns the model.
 *
 * Both editors that touch the shared standardization-function vocabulary drive
 * this: the per-party {@link StandardizationStepEditor} (data cleaning) and the
 * expert linkage-terms transform editor (a token-embedded key-element transform).
 * Each wraps this with its own header/framing and copy; the step-editing UX,
 * descriptor-driven param forms, and reorder/identity logic live here once so the
 * two cannot drift.
 */
export function StepListEditor({
  steps,
  onStepsChange,
  addStepLabel = "Add a step",
  emptyHint = "No steps: the value is used as-is. Add a step to clean it.",
  allowRawPatterns = false,
  withholdFanOut = false,
  offerFanOut = false,
}: {
  /** The ordered pipeline steps. */
  steps: Array<EditableStep>;
  /** Emit the next step array on any add, remove, reorder, or param edit. */
  onStepsChange: (steps: Array<EditableStep>) => void;
  /** Label for the add-step button (e.g. "Add a transform"). */
  addStepLabel?: string;
  /** Hint shown when the list is empty. */
  emptyHint?: ReactNode;
  /** When set, the raw-pattern ({@link STANDARDIZATION_EXPERT_FUNCTION_GROUPS})
   * functions appear in the add menu and existing regex steps' patterns become
   * editable. Defaults to OFF so the cross-party element-transform editor (a
   * token-embedded transform that runs on the partner's data) keeps regex steps
   * other than its fan-out steps read-only; the per-party cleaning editors pass
   * `true`, since a raw pattern there changes only this party's own match rate. */
  allowRawPatterns?: boolean;
  /** When set, the add menu offers no step that splits a value into several
   * match candidates, for a host whose terms refuse one. */
  withholdFanOut?: boolean;
  /** When set without `allowRawPatterns`, the add menu offers the steps that
   * split a value into several match candidates
   * ({@link EXPERT_FUNCTION_GROUPS_FAN_OUT_ONLY}) and such a step is editable,
   * while every other raw pattern stays read-only: the key-element editor's
   * setting, since the library accepts a fan-out step on a key element. */
  offerFanOut?: boolean;
}) {
  // A stable React key per step, tracked by object identity so a reorder follows
  // the logical step (rather than its array position) and a param edit keeps the
  // same row mounted -- move/remove/setParam keep each step's identity across
  // edits, so a controlled input never loses focus. A WeakMap so
  // an id is released when its step is dropped; lazily assigning during render
  // is idempotent and safe under StrictMode.
  const stepIds = useRef(new WeakMap<EditableStep, string>());
  const nextStepId = useRef(0);
  const keyFor = (step: EditableStep): string => {
    let id = stepIds.current.get(step);
    if (id === undefined) {
      id = String(nextStepId.current++);
      stepIds.current.set(step, id);
    }
    return id;
  };

  // Where to land focus after a structural edit commits. A removed or moved step's
  // control vanishes (remove) or disables at an edge (move), which otherwise drops
  // focus to <body>; this records the intended target, and the layout effect below
  // applies it against the committed list -- matching the focus guard the rest of
  // the app's editors use on removal.
  // Typed HTMLDivElement to match Mantine's polymorphic Stack ref (it does not
  // narrow to <ol> from `component`); the element is the rendered `<ol>` at runtime
  // and only its base `.children` / `.querySelector` are used.
  const listRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const pendingFocusRef = useRef<{
    action: "remove" | "move";
    index: number;
    direction?: -1 | 1;
  } | null>(null);

  // The steps added here, whose rows mount open.
  const addedSteps = useRef(new WeakSet<EditableStep>());
  const addStep = (functionName: string) => {
    const step = newStep(functionName);
    addedSteps.current.add(step);
    onStepsChange([...steps, step]);
  };

  const removeStep = (index: number) => {
    // Land focus on the step that slides into this slot, or the last one if this was
    // the tail; on the Add button when the list empties.
    pendingFocusRef.current = { action: "remove", index };
    onStepsChange(steps.filter((_, i) => i !== index));
  };

  const moveStep = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    [next[index], next[target]] = [next[target], next[index]];
    // Keep focus on the moved step at its new position; the layout effect picks the
    // same-direction control, or the opposite one when the move reached an edge and
    // disabled it.
    pendingFocusRef.current = { action: "move", index: target, direction };
    onStepsChange(next);
  };

  // Apply the pending focus once the new list is in the DOM. A layout effect (not
  // a passive one) so focus lands synchronously before paint -- otherwise a
  // removed or moved control leaves focus on <body> for a frame, a visible
  // flicker. Also fires on a param edit (a new array too), which is a no-op
  // since only move/remove set pendingFocusRef. Isomorphic so it degrades to a
  // passive effect where there is no DOM rather than warning.
  useIsomorphicEffect(() => {
    const pending = pendingFocusRef.current;
    if (pending === null) return;
    pendingFocusRef.current = null;
    const rows = listRef.current?.children;
    if (pending.action === "remove") {
      if (rows === undefined || rows.length === 0) {
        addButtonRef.current?.focus();
        return;
      }
      const landing = rows[Math.min(pending.index, rows.length - 1)];
      landing
        .querySelector<HTMLButtonElement>('[data-step-action="remove"]')
        ?.focus();
      return;
    }
    const row = rows?.[pending.index];
    const sameDirection = pending.direction === -1 ? "up" : "down";
    const same = row?.querySelector<HTMLButtonElement>(
      `[data-step-action="${sameDirection}"]`,
    );
    // The control is disabled when the moved step reached the first/last slot; fall
    // back to the opposite-direction control, which is always enabled there.
    if (same !== null && same !== undefined && !same.disabled) {
      same.focus();
      return;
    }
    row
      ?.querySelector<HTMLButtonElement>(
        `[data-step-action="${pending.direction === -1 ? "down" : "up"}"]`,
      )
      ?.focus();
  }, [steps]);

  const setParam = (index: number, key: string, value: unknown) =>
    onStepsChange(
      steps.map((step, i) => {
        if (i !== index) return step;
        const params = { ...step.params };
        // A cleared param (its control reports undefined) drops the key rather
        // than writing an explicit `undefined` own-property, so the step's shape
        // matches the default pipelines (absent keys omitted) and survives a
        // JSON round-trip. An emptied params object is dropped entirely, matching
        // a no-param step.
        if (value === undefined) delete params[key];
        else params[key] = value;
        const next: EditableStep =
          Object.keys(params).length > 0
            ? { ...step, params }
            : { function: step.function };
        // Keep the row's identity across the immutable replacement so the edited
        // input stays mounted (keeps focus) rather than remounting on each change.
        const id = stepIds.current.get(step);
        if (id !== undefined) stepIds.current.set(next, id);
        return next;
      }),
    );

  const rawPatternGroups: Array<StandardizationFunctionGroup> = allowRawPatterns
    ? withholdFanOut
      ? EXPERT_FUNCTION_GROUPS_WITHOUT_FAN_OUT
      : STANDARDIZATION_EXPERT_FUNCTION_GROUPS
    : offerFanOut
      ? EXPERT_FUNCTION_GROUPS_FAN_OUT_ONLY
      : [];

  // Shared by the standard and the gated expert groups so both render identically.
  const renderMenuGroup = (group: StandardizationFunctionGroup) => (
    <div key={group.label}>
      <Menu.Label>{group.label}</Menu.Label>
      {group.functionNames.map((functionName) => {
        const display = functionDisplay(functionName);
        return (
          <Menu.Item key={functionName} onClick={() => addStep(functionName)}>
            <Stack gap={0}>
              <Text size="sm">{display.label}</Text>
              {/* The descriptor's plain-language consequence -- e.g. coalesce's
                  "can create matches that would not otherwise occur" -- shown at the
                  moment of choice, not just the bare label. */}
              <Text
                size="xs"
                c="dimmed"
                maw={320}
                style={{ whiteSpace: "normal" }}
              >
                {display.blurb}
              </Text>
            </Stack>
          </Menu.Item>
        );
      })}
    </div>
  );

  return (
    <Stack gap="xs">
      {steps.length === 0 ? (
        <Text size="xs" c="dimmed">
          {emptyHint}
        </Text>
      ) : (
        <Stack
          ref={listRef}
          gap={4}
          component="ol"
          style={{ listStyle: "none", padding: 0, margin: 0 }}
        >
          {steps.map((step, index) => (
            <StepRow
              key={keyFor(step)}
              step={step}
              precedingSteps={steps.slice(0, index)}
              index={index}
              count={steps.length}
              allowRawPatterns={allowRawPatterns}
              offerFanOut={offerFanOut}
              startsOpen={addedSteps.current.has(step)}
              onParam={(key, value) => setParam(index, key, value)}
              onMove={(direction) => moveStep(index, direction)}
              onRemove={() => removeStep(index)}
            />
          ))}
        </Stack>
      )}

      <Menu position="bottom-start" withinPortal>
        <Menu.Target>
          <Button
            ref={addButtonRef}
            variant="light"
            size="xs"
            leftSection={<IconPlus size={14} aria-hidden />}
            style={{ alignSelf: "flex-start" }}
          >
            {addStepLabel}
          </Button>
        </Menu.Target>
        {/* The transform catalog is long enough to exceed the viewport; cap the
            dropdown and let it scroll within itself, so reaching a function near
            the bottom no longer means scrolling the page (which slides the anchor
            out of view and dismisses the menu). */}
        <Menu.Dropdown
          style={{ maxHeight: "min(60vh, 420px)", overflowY: "auto" }}
        >
          {STANDARDIZATION_FUNCTION_GROUPS.map(renderMenuGroup)}
          {/* The raw-pattern (regex) family appears after a divider, only where the
              host enables it, so it is never mixed into the standard menu or offered
              as a recommended step (and, but for its fan-out steps, never offered in
              the cross-party element-transform editor). */}
          {rawPatternGroups.length > 0 && <Menu.Divider />}
          {rawPatternGroups.map(renderMenuGroup)}
        </Menu.Dropdown>
      </Menu>
    </Stack>
  );
}

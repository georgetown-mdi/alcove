/**
 * A standardization step's parameters, read from the function's descriptor: the
 * typed fields an editor renders for them, and whether an authored value or a
 * whole step is one the run accepts.
 */

import type { ZodType } from "zod";
import { STANDARDIZATION_FUNCTION_DESCRIPTORS } from "./standardization.ts";
import type { StandardizationFunctionDescriptor } from "./standardization.ts";
import type { StandardizationStep } from "@alcove/linkage-terms/standardizationSchema";

/**
 * The descriptor for a function name, or `undefined` for a name the pipeline
 * does not recognize. The descriptor table is a total `Record`, so a bare index
 * is typed as always-present; the `Object.hasOwn` guard models the
 * genuinely-absent case (an own-property check, so a name reachable only on the
 * prototype chain is never treated as a descriptor), which the editor and the
 * function-display helper depend on for an unrecognized step.
 */
export function descriptorFor(
  name: string,
): StandardizationFunctionDescriptor | undefined {
  return Object.hasOwn(STANDARDIZATION_FUNCTION_DESCRIPTORS, name)
    ? STANDARDIZATION_FUNCTION_DESCRIPTORS[name]
    : undefined;
}

/**
 * The input widget a parameter renders as, classified from its Zod type so the
 * editor shows a typed control rather than a raw text box.
 *
 * - `number` -- a numeric input.
 * - `enum` -- a select over {@link ParamField.enumOptions}.
 * - `stringArray` -- a multi-value (tag) input.
 * - `boolean` -- a switch (e.g. `split_on`'s `includeOriginal`).
 * - `string` -- a plain text input (the fallback; the regex-family `pattern` /
 *   `delimiter` params render here too and validate against the descriptor's
 *   dialect-and-length schema).
 */
type ParamFieldKind = "number" | "string" | "enum" | "stringArray" | "boolean";

/**
 * One parameter of a standardization function, reduced to what the editor needs to
 * render a typed control and seed it: the param key (camelCase, matching the
 * runtime params a factory reads), a human label, the widget kind, whether it is
 * optional, its default value if the schema declares one, and the option list for
 * an enum. Derived from the descriptor's `params` Zod shape by
 * {@link describeParamFields}.
 */
export interface ParamField {
  /** The camelCase parameter key the function's factory reads. */
  key: string;
  /** Plain-language label for the input. */
  label: string;
  /** The widget kind, classified from the Zod type. */
  kind: ParamFieldKind;
  /** True when the schema marks the param `.optional()` (no value is required). */
  optional: boolean;
  /** The schema-declared default, when the param holds one via `.default(...)`. */
  defaultValue?: unknown;
  /** The allowed values, present only for an `enum` param. */
  enumOptions?: Array<string>;
}

/** Plain-language labels for the known param keys, so a control never shows a raw
 * camelCase key. A key with no entry falls back to its raw form (unreachable for a
 * bundled function's params; this is exhaustive across the standard and expert
 * tiers, pinned by the label-coverage test). */
const PARAM_LABELS: Record<string, string> = {
  start: "Start position",
  length: "Length",
  inputFormat: "Input format",
  outputFormat: "Output format",
  char: "Fill character",
  algorithm: "Algorithm",
  value: "Value to drop",
  values: "Values to drop",
  default: "Default value",
  pattern: "Pattern",
  delimiter: "Delimiter pattern",
  replacement: "Replacement",
  includeOriginal: "Keep the original value too",
};

// The Zod v4 internal `_def` holds the discriminant `type` and the wrapper's
// `innerType`/`defaultValue`/`entries`; reading it is the documented way to drive
// editor form fields off a schema (see the descriptor table's `params` JSDoc).
// `_def` is intentionally outside Zod's public type surface, so this narrows the
// shape via `unknown` -- not `any` -- at the one boundary that touches it.
interface ZodInternalDef {
  type?: string;
  innerType?: unknown;
  defaultValue?: unknown;
  entries?: Record<string, unknown>;
}

function zodDef(schema: unknown): ZodInternalDef | undefined {
  return (schema as { _def?: ZodInternalDef })._def;
}

// Unwrap the Zod wrapper chain (`.optional()`, `.nullable()`, `.default(...)`) to
// the inner concrete type, capturing whether the param is optional and its
// declared default. Iterative with a hard cap so a pathological nesting cannot
// loop; the bundled descriptors nest at most two wrappers deep.
function unwrapParamSchema(schema: unknown): {
  type: string | undefined;
  optional: boolean;
  defaultValue: unknown;
  inner: unknown;
} {
  let current: unknown = schema;
  let optional = false;
  let defaultValue: unknown;
  for (let i = 0; i < 8; i++) {
    const def = zodDef(current);
    if (def?.innerType === undefined) break;
    if (def.type === "optional" || def.type === "nullable") {
      optional = true;
      current = def.innerType;
    } else if (def.type === "default" || def.type === "prefault") {
      const declared = def.defaultValue;
      defaultValue = typeof declared === "function" ? declared() : declared;
      current = def.innerType;
    } else {
      break;
    }
  }
  return {
    type: zodDef(current)?.type,
    optional,
    defaultValue,
    inner: current,
  };
}

/**
 * Reduce a function descriptor's `params` Zod object to the ordered list of typed
 * {@link ParamField}s the editor renders. Iterates `descriptor.params.shape` and
 * classifies each entry by its (unwrapped) Zod type into a widget kind, so the
 * authoring surface exposes typed inputs -- never a raw snake_case key or an
 * untyped text box. A no-param function yields an empty list.
 */
export function describeParamFields(
  descriptor: StandardizationFunctionDescriptor,
): Array<ParamField> {
  const shape = descriptor.params.shape;
  return Object.entries(shape).map(([key, schema]) => {
    const unwrapped = unwrapParamSchema(schema);
    let kind: ParamFieldKind;
    let enumOptions: Array<string> | undefined;
    switch (unwrapped.type) {
      case "number":
        kind = "number";
        break;
      case "enum":
        // Zod v4 stores the enum members as the keys of `_def.entries`.
        enumOptions = Object.keys(zodDef(unwrapped.inner)?.entries ?? {});
        kind = "enum";
        break;
      case "array":
        kind = "stringArray";
        break;
      case "boolean":
        kind = "boolean";
        break;
      default:
        kind = "string";
        break;
    }
    return {
      key,
      label: PARAM_LABELS[key] ?? key,
      kind,
      optional: unwrapped.optional,
      defaultValue: unwrapped.defaultValue,
      enumOptions,
    };
  });
}

/**
 * Validate a single authored param value against its declared type in the
 * descriptor, so the editor accepts or rejects an input exactly as the schema
 * would (a fractional `substring` start, a multi-character `pad_left` fill, a `0`
 * start position all fail; a well-formed value passes). Returns the first issue's
 * message on rejection so the control can show it inline. An unknown key is
 * rejected rather than silently passed.
 */
export function validateParamValue(
  descriptor: StandardizationFunctionDescriptor,
  key: string,
  value: unknown,
): { ok: boolean; message?: string } {
  if (!Object.hasOwn(descriptor.params.shape, key))
    return { ok: false, message: "unknown parameter" };
  const schema = descriptor.params.shape[key] as unknown as ZodType;
  const result = schema.safeParse(value);
  if (result.success) return { ok: true };
  return { ok: false, message: result.error.issues[0]?.message };
}

/**
 * Whether a `null_if` step declares both of its optional params. Decoding
 * refuses a document that holds such a step, because `nullIfFactory` applies
 * the list alone while a consent summary states both, so a step editor that
 * validated each param on its own would call the step valid and meet that
 * refusal at launch. Read as decoding reads it: an own key holding anything but
 * `undefined` is declared, an emptied text box or tag list included.
 */
export function declaresBothNullIfValues(step: StandardizationStep): boolean {
  const params = step.params ?? {};
  const declares = (param: string): boolean =>
    Object.hasOwn(params, param) && params[param] !== undefined;
  return step.function === "null_if" && declares("value") && declares("values");
}

/**
 * What the step editor tells an author about a `null_if` declaring both of its
 * params. The remedy is removal rather than clearing a box, because the param
 * inputs write an emptied text box as `""` and an emptied tag list as `[]`,
 * and each of those counts as declared.
 */
export const NULL_IF_BOTH_VALUES_REFUSAL =
  "This step declares both a single value and a list of values. Alcove " +
  "accepts one or the other, not both. Remove this step and add it again " +
  "with the one you want.";

/**
 * Whether every parameter of `step` is well-formed for its function: each
 * required param present and each value matching the descriptor's declared type
 * (the same check {@link validateParamValue} drives the inline input errors
 * from). This gates launch on a well-formed pipeline -- a step left mid-edit
 * (e.g. a cleared `substring.start`) is not valid, so the host keeps it out of
 * the exchange rather than running a malformed param as a silent full-field
 * exclusion or throwing at compile. A step naming a function the pipeline
 * does not recognize is invalid for the same reason: the descriptor table is
 * its own registry, so a name absent from it is one the pipeline compile throws
 * on, and its params are not editable here -- the remedy is to remove the step.
 *
 * The per-param check cannot reach the one shape that is a property of the PAIR
 * ({@link declaresBothNullIfValues}), so that reading is asked separately: both
 * params are well-formed on their own, and decoding refuses the step that
 * declares them together.
 */
export function isStepValid(step: StandardizationStep): boolean {
  const descriptor = descriptorFor(step.function);
  if (descriptor === undefined) return false;
  if (declaresBothNullIfValues(step)) return false;
  return describeParamFields(descriptor).every((field) => {
    const value = step.params?.[field.key];
    const isEmpty =
      value === undefined ||
      value === "" ||
      (Array.isArray(value) && value.length === 0);
    if (field.optional && isEmpty) return true;
    return validateParamValue(descriptor, field.key, value).ok;
  });
}

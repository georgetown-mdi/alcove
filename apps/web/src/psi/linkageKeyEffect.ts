/**
 * The one rule for when two linkage keys are written differently with the same
 * effect: a partner's change is described by it, and this party's own edit of a
 * key is undone by it.
 */

import {
  describeParamFields,
  descriptorFor,
} from "@alcove/standardization/standardizationStepParams";

import type {
  LinkageKey,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";

/**
 * `key` without the members that change nothing it does: an element name that
 * is its field's, no transforms, a step's empty parameters, and a parameter
 * stated as what leaving it out means.
 */
export function keyAsRun({ elements, ...key }: LinkageKey): LinkageKey {
  return {
    ...key,
    elements: elements.map(({ name, transform, ...element }) => ({
      ...element,
      ...(name !== undefined && name !== element.field && { name }),
      ...(transform !== undefined &&
        transform.length > 0 && { transform: transform.map(stepAsRun) }),
    })),
  };
}

function stepAsRun({ params = {}, ...step }: TransformStep): TransformStep {
  const descriptor = descriptorFor(step.function);
  const defaults = new Map(
    descriptor === undefined
      ? []
      : describeParamFields(descriptor).map(({ key, defaultValue }) => [
          key,
          defaultValue,
        ]),
  );
  const stated = Object.entries(params).filter(
    ([param, value]) =>
      value !== undefined &&
      value !== defaults.get(param) &&
      !(param === "values" && dropsNoValue(step.function, params)),
  );
  return {
    ...step,
    ...(stated.length > 0 && { params: Object.fromEntries(stated) }),
  };
}

/** Whether a `null_if` lists no value to drop. Beside a single `value`, an
 * empty list is not the same as none: a step stating both is refused. */
const dropsNoValue = (
  functionName: string,
  { value, values }: Record<string, unknown>,
): boolean =>
  functionName === "null_if" &&
  value === undefined &&
  Array.isArray(values) &&
  values.length === 0;

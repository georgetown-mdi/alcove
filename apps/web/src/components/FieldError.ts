import { createElement } from "react";

import type { ComponentPropsWithoutRef } from "react";

/**
 * The element of a field's error, for every Mantine input. An error with
 * `role="alert"` is spoken when it appears, and again on entering the field
 * only when the element describing the field has no live role itself: VoiceOver
 * reads no description from an alert. So the id the field is described by goes
 * on an inner element.
 */
export function FieldError({
  id,
  children,
  ...others
}: ComponentPropsWithoutRef<"p">) {
  return others.role === "alert"
    ? createElement("p", others, createElement("span", { id }, children))
    : createElement("p", { id, ...others }, children);
}

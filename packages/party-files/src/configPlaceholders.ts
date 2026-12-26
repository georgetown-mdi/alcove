import { CONFIG_PLACEHOLDER_PREFIX } from "@alcove/cli-contract";
import { snakeizeKeyForDisplay } from "@alcove/document-schema/camelizeKeys";

/**
 * The dotted, snake_case paths of the string values under `value` that still
 * hold a {@link CONFIG_PLACEHOLDER_PREFIX} placeholder, in document order.
 * `path` names `value` itself (`["connection"]`). Matches a placeholder
 * anywhere in the string, so a directory placeholder written as an absolute
 * path (`/REPLACE_WITH_...`) is found too.
 */
export function configPlaceholderFields(
  value: unknown,
  path: ReadonlyArray<string>,
): Array<string> {
  if (typeof value === "string")
    return value.includes(CONFIG_PLACEHOLDER_PREFIX) ? [path.join(".")] : [];
  if (Array.isArray(value))
    return value.flatMap((item, index) =>
      configPlaceholderFields(item, [
        ...path.slice(0, -1),
        `${path.at(-1) ?? ""}[${index}]`,
      ]),
    );
  if (value !== null && typeof value === "object")
    return Object.entries(value).flatMap(([key, item]) =>
      configPlaceholderFields(item, [...path, snakeizeKeyForDisplay(key)]),
    );
  return [];
}

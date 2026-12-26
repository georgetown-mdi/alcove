import { z } from "zod";

import {
  camelizeKey,
  camelizeKeys,
  KeyFoldCollisionError,
  NestingDepthExceededError,
  NodeCountExceededError,
  type WidthBounds,
} from "./camelizeKeys.ts";
import {
  keyFoldCollisionIssue,
  unrecognizedKeysAsWritten,
} from "./unreadKeys.ts";

/**
 * Shared camelize-then-`safeParse` behind every `safeParseX` config helper.
 * `camelizeKeys` runs before Zod's `safeParse` and throws on a
 * pathologically deep or wide input ({@link NestingDepthExceededError},
 * {@link NodeCountExceededError}); this converts either into a synthesized
 * `{ success: false }` result carrying one `custom` {@link z.ZodError} issue
 * with the bound's fixed text at the root path, so every `safeParseX` caller
 * gets a non-throwing result. It also throws {@link KeyFoldCollisionError} on
 * two keys of one object that fold to one name, converted the same way into
 * the issue {@link keyFoldCollisionIssue} states. Any other throw propagates
 * unchanged. A throwing `parseX` sibling that calls `camelizeKeys` directly
 * throws the bound error itself; its partner-wire call sites
 * (`protocolSetup.ts`) catch it there.
 * `afterParse` is a rule a schema cannot state about itself, read on a
 * successful parse and against the camelized input the schema saw, such as
 * the unread-key rule (`unreadKeys.ts`). Any issues it reports turn the result
 * into a failure carrying them, so a caller cannot reach a value the rule
 * refuses.
 *
 * The schema reads the camelized shape, so a key it refuses as unrecognized is
 * named here as the raw document spells it
 * ({@link unrecognizedKeysAsWritten}).
 */
export function safeParseCamelized<T>(
  schema: z.ZodType<T>,
  raw: unknown,
  widthBoundedKeys?: WidthBounds,
  afterParse?: (camelized: unknown, parsed: T) => Array<z.core.$ZodIssue>,
): z.ZodSafeParseResult<T> {
  let camelized: unknown;
  try {
    camelized = camelizeKeys(raw, widthBoundedKeys);
  } catch (err) {
    if (err instanceof KeyFoldCollisionError)
      return {
        success: false,
        error: new z.ZodError([keyFoldCollisionIssue(err)]) as z.ZodError<T>,
      };
    if (
      err instanceof NestingDepthExceededError ||
      err instanceof NodeCountExceededError
    )
      // ZodError's constructor is not generic (yields ZodError<unknown>);
      // cast to ZodError<T> to match the return type. Safe: a synthesized
      // failure carries no `data`, so the cast's phantom output type is
      // never read.
      return {
        success: false,
        error: new z.ZodError([
          { code: "custom", path: [], message: err.message },
        ]) as z.ZodError<T>,
      };
    throw err;
  }
  const result = schema.safeParse(camelized);
  if (!result.success)
    return {
      success: false,
      error: new z.ZodError(
        unrecognizedKeysAsWritten(raw, result.error.issues),
      ) as z.ZodError<T>,
    };
  if (afterParse === undefined) return result;
  const issues = afterParse(camelized, result.data);
  return issues.length === 0
    ? result
    : { success: false, error: new z.ZodError(issues) as z.ZodError<T> };
}

/**
 * Parse one member out of a raw mapping, for a reader that takes that member
 * and leaves the others unread: `key` is its camelCase name, and `schema` an
 * object schema holding it alone. The member is found under either spelling of
 * its key, and one written in both is refused as {@link safeParseCamelized}
 * refuses it in a whole document.
 */
export function safeParseCamelizedMember<T>(
  schema: z.ZodType<T>,
  key: string & keyof T,
  mapping: Record<string, unknown>,
): z.ZodSafeParseResult<T> {
  return safeParseCamelized(
    schema,
    Object.fromEntries(
      Object.entries(mapping).filter(
        ([written]) => camelizeKey(written) === key,
      ),
    ),
  );
}

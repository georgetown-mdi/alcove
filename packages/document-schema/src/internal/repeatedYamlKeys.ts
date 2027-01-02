import { isScalar, type ParsedNode, type YAMLParseError } from "yaml";

/** One parse's check for a key a map holds twice. */
export interface RepeatedKeyCheck {
  /** The `uniqueKeys` option to parse with. */
  readonly uniqueKeys: (firstKey: ParsedNode, key: ParsedNode) => boolean;
  /** The parse's errors, with a repeated-key error only for a real repeat. */
  readonly realErrors: (errors: Array<YAMLParseError>) => Array<YAMLParseError>;
}

/**
 * The `yaml` library's check for a repeated key, by a set of each map's keys,
 * so its cost follows the number of keys.
 *
 * For each new key the library calls `uniqueKeys` with the map's keys in order,
 * the first key first, until a call returns true, and then records a
 * repeated-key error. Returning true every time keeps that to one call a key;
 * `realErrors` drops the errors of the keys that repeat nothing. The errors
 * kept are the library's own, in its order and at its positions.
 * `test/repeatedYamlKeys.test.ts` compares the outcome with the library's
 * default check.
 */
export function repeatedKeyCheck(): RepeatedKeyCheck {
  const valuesByFirstKey = new Map<ParsedNode, Set<unknown>>();
  const repeats: Array<boolean> = [];

  // Two keys are equal when both are scalars of one value, as the library's
  // default has it. NaN equals nothing there, and a set would match it.
  const isRepeat = (values: Set<unknown>, key: ParsedNode): boolean => {
    if (!isScalar(key) || Number.isNaN(key.value)) return false;
    if (values.has(key.value)) return true;
    values.add(key.value);
    return false;
  };

  return {
    uniqueKeys: (firstKey, key) => {
      let values = valuesByFirstKey.get(firstKey);
      if (values === undefined) {
        values = new Set();
        isRepeat(values, firstKey);
        valuesByFirstKey.set(firstKey, values);
      }
      repeats.push(isRepeat(values, key));
      return true;
    },
    realErrors: (errors) => {
      let checked = 0;
      return errors.filter(
        (error) =>
          error.code !== "DUPLICATE_KEY" || repeats[checked++] !== false,
      );
    },
  };
}

import { useCallback, useState } from "react";

import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

/** A form over stored settings: what it shows, and what it was typed over. */
export interface SeededForm<TSeed, TValues extends object> {
  /** The stored settings the values were typed over, or the latest ones while
   * nothing is typed. A save writes the fields that differ from it. */
  seed: TSeed;
  /** What the fields show. */
  values: TValues;
  edit: (fields: Partial<TValues>) => void;
  /** Note that `saved`, a {@link values} of this form, is stored. Anything
   * typed since stays typed. */
  settle: (saved: TValues) => void;
  /** Drop what was typed. */
  discard: () => void;
}

/**
 * The state of a form over settings another window can change: `latest` is what
 * the page last read from the store and `valuesFrom` the fields it shows as.
 * While nothing is typed the form shows `latest`, so it follows each new
 * reading. The first edit holds the reading it was typed over as the
 * {@link SeededForm.seed}, and typing every field back to it leaves nothing
 * typed. The app update waits while something is.
 */
export function useSeededForm<TSeed, TValues extends object>(
  latest: TSeed,
  valuesFrom: (seed: TSeed) => TValues,
): SeededForm<TSeed, TValues> {
  const [typed, setTyped] = useState<
    { seed: TSeed; values: TValues } | undefined
  >();
  useAppShellUpdateHold(typed !== undefined, "edits");
  const discard = useCallback(() => setTyped(undefined), []);
  return {
    seed: typed === undefined ? latest : typed.seed,
    values: typed === undefined ? valuesFrom(latest) : typed.values,
    edit: (fields) =>
      setTyped((current) => {
        const seed = current === undefined ? latest : current.seed;
        const start = valuesFrom(seed);
        const values = { ...(current?.values ?? start), ...fields };
        return JSON.stringify(values) === JSON.stringify(start)
          ? undefined
          : { seed, values };
      }),
    settle: (saved) =>
      setTyped((current) => (current?.values === saved ? undefined : current)),
    discard,
  };
}

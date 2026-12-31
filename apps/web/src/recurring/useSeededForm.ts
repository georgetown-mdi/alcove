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
  /** Save {@link values} with `write`, which resolves to the settings as
   * stored: they become the seed, and only a field typed while the save ran
   * stays typed. A rejected write changes nothing and rejects. */
  save: (write: () => Promise<TSeed>) => Promise<void>;
  /** Drop what was typed. */
  discard: () => void;
}

/** What a form holds: values, and the settings they were typed over. */
interface Typed<TSeed, TValues> {
  seed: TSeed;
  values: TValues;
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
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
  const [held, setHeld] = useState<Typed<TSeed, TValues> | undefined>();
  const shownFor = (
    current: Typed<TSeed, TValues> | undefined,
  ): Typed<TSeed, TValues> =>
    current === undefined || same(current.values, valuesFrom(current.seed))
      ? { seed: latest, values: valuesFrom(latest) }
      : current;
  const shown = shownFor(held);
  useAppShellUpdateHold(shown === held, "edits");
  const discard = useCallback(() => setHeld(undefined), []);
  return {
    seed: shown.seed,
    values: shown.values,
    edit: (fields) =>
      setHeld((current) => {
        const { seed, values } = shownFor(current);
        return { seed, values: { ...values, ...fields } };
      }),
    save: async (write) => {
      // `held` can have nothing typed in it and values older than `latest`,
      // which the merge below would keep as typed: hold what is shown instead.
      setHeld(shown);
      const stored = await write();
      setHeld((current) => {
        if (current === undefined) return undefined;
        const values = valuesFrom(stored);
        const fields = Object.keys({ ...current.values, ...values });
        for (const field of fields as Array<keyof TValues>)
          if (!same(current.values[field], shown.values[field]))
            values[field] = current.values[field];
        return { seed: stored, values };
      });
    },
    discard,
  };
}

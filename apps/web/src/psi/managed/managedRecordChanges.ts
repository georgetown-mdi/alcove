/**
 * How the scheduled runner tells the pages open in its own window that it wrote
 * to the store, so they read it again. Another window of the app reads the
 * store when it regains focus.
 */

const listeners = new Set<() => void>();

/** Call `listener` after each write the scheduled runner makes, until the
 * returned function is called. */
export function onScheduledRecordChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tell every listener that the scheduled runner wrote to the store. */
export function announceScheduledRecordChange(): void {
  for (const listener of [...listeners]) listener();
}

/** The browser's Web Locks, or undefined where it has none or refuses them. */
export function lockManager(): LockManager | undefined {
  try {
    return (globalThis.navigator as Navigator | undefined)?.locks;
  } catch {
    return undefined;
  }
}

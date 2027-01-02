/**
 * Make `process.stdout` report that it is a terminal (`isTTY === true`) or,
 * with `terminal` false, a pipe or a file (`undefined`), and return what puts
 * it back.
 *
 * @internal test-only helper
 */
export function setStdoutTerminal(terminal: boolean): () => void {
  const original = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", {
    value: terminal ? true : undefined,
    configurable: true,
  });
  return () => {
    if (original !== undefined)
      Object.defineProperty(process.stdout, "isTTY", original);
    else delete (process.stdout as { isTTY?: boolean }).isTTY;
  };
}

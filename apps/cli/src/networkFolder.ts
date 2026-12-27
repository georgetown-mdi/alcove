/**
 * Whether `folderPath` is written as a network path: two leading separators
 * of either kind, which Windows opens as a UNC path on the host it names.
 * Decided by the text alone, the same on every platform.
 */
export function isNetworkFolderPath(folderPath: string): boolean {
  return /^[/\\]{2}/.test(folderPath);
}

/**
 * Whether `err`, from opening `folderPath`, is `UNKNOWN` for a network path
 * on Windows. `UNKNOWN` is Node's code for every Windows error it has no name
 * for. An account with no sign-in to the share is one of them, so a caller
 * names that as a possible cause, not as the cause.
 */
export function isUnnamedNetworkFolderError(
  folderPath: string,
  err: unknown,
): boolean {
  return (
    process.platform === "win32" &&
    isNetworkFolderPath(folderPath) &&
    (err as { code?: unknown } | null | undefined)?.code === "UNKNOWN"
  );
}

import { holdAppShellUpdateAcrossWindows } from "./appShellUpdateHold";

import type { AppUpdateHolderAcrossWindows } from "./appShellUpdateHold";

/**
 * Ask the browser to confirm before it unloads this window, and hold back a
 * waiting app update in every window for `holder`, until the returned function
 * is called.
 */
export function armLeavePagePrompt(
  holder: AppUpdateHolderAcrossWindows,
): () => void {
  function handleBeforeUnload(event: BeforeUnloadEvent) {
    // preventDefault + a non-empty returnValue is the cross-browser contract
    // that triggers the native "leave this page?" prompt; the browser shows
    // its own generic copy, never this string.
    event.preventDefault();
    event.returnValue = "";
  }
  window.addEventListener("beforeunload", handleBeforeUnload);
  const releaseUpdateHold = holdAppShellUpdateAcrossWindows(holder);
  return () => {
    window.removeEventListener("beforeunload", handleBeforeUnload);
    releaseUpdateHold();
  };
}

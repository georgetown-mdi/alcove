import {
  DIAGNOSTICS_STORAGE_KEY,
  isDiagnosticMode,
  whenDiagnostic,
} from "./diagnostics";

import type { RootOptions } from "react-dom/client";

const SEE_THE_ERROR = `To log the error here, run localStorage.setItem("${DIAGNOSTICS_STORAGE_KEY}", "1"), reload the page, and repeat what you did.`;

/**
 * How the app's React root reports an error raised while rendering. React's
 * own handlers write the whole error to the browser console, and it can hold
 * partner- or server-controlled text, so a production build writes it only
 * under the diagnostics toggle. A development build keeps React's handlers.
 *
 * React calls none of these for an exception thrown in an event handler, which
 * the browser itself reports.
 */
export function reactRootOptions(): RootOptions {
  if (import.meta.env.DEV) return {};
  return {
    onCaughtError: (error) => whenDiagnostic(() => logPageError(error)),
    onUncaughtError: (error) =>
      logPageErrorOr(
        `Alcove could not show this page because of an unexpected error. ${SEE_THE_ERROR}`,
        error,
      ),
    onRecoverableError: (error) =>
      logPageErrorOr(
        `Alcove recovered from an unexpected error while showing this page. ${SEE_THE_ERROR}`,
        error,
      ),
  };
}

function logPageError(error: unknown): void {
  console.error("Unexpected page error:", error);
}

/** Logs the error in diagnostic mode, and otherwise `withheldLine`. */
function logPageErrorOr(withheldLine: string, error: unknown): void {
  if (isDiagnosticMode()) logPageError(error);
  else console.error(withheldLine);
}

import {
  leftBehindConfirm,
  useDownloadsLeftBehind,
} from "@exchange/RunSurface";
import { RecordDownload } from "@exchange/RecordDownload";
import { useBeforeUnloadPrompt } from "@exchange/useUnloadGuard";

import type { AvailableRecordOffer, RunOutputs } from "@psi/runOutputs";
import type { RunSectionParts } from "@exchange/RunSectionTail";

/**
 * What both of the web app's run sections show of a run in this browser, whose
 * files exist only in the page: the record a failed run holds, and, until each
 * file is downloaded, a confirm and a prompt before leaving.
 *
 * A failed run's record confirms nothing on recovery: the panel itself states
 * what discards this page's copy.
 */
export function useWebRunParts(
  outputs: RunOutputs | undefined,
  /** The exchange record a failed run holds (`useFailedRunRecord`). */
  runRecord: AvailableRecordOffer | undefined,
): Pick<RunSectionParts, "runFiles" | "onDownload" | "leaveConfirm"> {
  const { leftBehind, onDownload } = useDownloadsLeftBehind(outputs);
  useBeforeUnloadPrompt(outputs !== undefined && leftBehind.length > 0);
  return {
    runFiles: <RecordDownload offer={runRecord} heldBy="page" />,
    onDownload,
    leaveConfirm: leftBehindConfirm(leftBehind),
  };
}

import {
  blankColumnProblems,
  cleaningCoverageProblems,
} from "@psi/inviterModel";
import { useAppShellUpdateHold } from "@utils/appShellUpdateHold";

import { formatInviterPosition, parseInviterPosition } from "./stepRestore";
import { sectionToRestore } from "./inviterScreenModel";
import { useFileCoverage } from "./useFileCoverage";
import { useStepHistory } from "./useStepHistory";
import { useUnloadGuard } from "./useUnloadGuard";

import type {
  InviterScreenAction,
  InviterScreenState,
} from "./inviterScreenModel";
import type { Dispatch } from "react";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";
import type { Section } from "./stepRestore";

/**
 * What both apps' create screens do around their steps: the coverage of the
 * read file, the move between sections and the browser's Back and Forward
 * through them, and the holds on leaving or updating a page that has work in
 * it.
 */
export function useInviterSteps({
  state,
  dispatch,
  consoleSource,
  csvDelimiter,
  savesFile,
  fileSaved = false,
  demoActive = false,
  offersBlankColumns = false,
  termsAgreed = false,
  runEnded,
}: {
  state: InviterScreenState;
  dispatch: Dispatch<InviterScreenAction>;
  /** The console's profile of the file, where the console reads it. */
  consoleSource?: ProfiledJobInput | undefined;
  /** The delimiter the file is read by; undefined detects it. */
  csvDelimiter: string | undefined;
  /** Whether the chosen transport has a step that saves an exchange file, which
   * Back and Forward can then return to. */
  savesFile: boolean;
  /** Whether that step saved one. */
  fileSaved?: boolean;
  /** Whether the file is the synthetic sample. */
  demoActive?: boolean;
  /** Whether the columns step offers the "May be blank" checkbox
   * ({@link InviterSteps}), so a blank column is answered there. */
  offersBlankColumns?: boolean;
  /** Whether the draft's terms are ones the partner agreed to, so no other
   * column type is suggested. */
  termsAgreed?: boolean;
  /** Whether the page's run has finished or failed. */
  runEnded: boolean;
}) {
  const { acquired, editor, invitation, lastSpineStep, section } = state;

  // One sweep for the Cleaning tab, the Customize menu's Cleaning-attention
  // value, and the coverage Problems entry, so the fact and the create gate
  // render regardless of the active section.
  const coverage = useFileCoverage({
    acquired,
    consoleSource,
    csvDelimiter,
    standardization: editor?.draft.standardization,
  });
  // A sweep under way or failed holds nothing where the run makes the same
  // check.
  const coverageProblems = offersBlankColumns
    ? blankColumnProblems(
        editor,
        coverage.ratesPending || coverage.ratesUnavailable
          ? null
          : coverage.rates,
        !termsAgreed,
      )
    : cleaningCoverageProblems(editor, coverage.rates);

  // Apply a section arriving from a browser Back/Forward: set the step state
  // without pushing a new history entry (the browser already moved the cursor).
  // The screen stays mounted throughout, so the loaded file, the derived terms,
  // and every in-progress edit survive the transition untouched. A section whose
  // backing state is gone (a `share` entry left behind by a start-over, a
  // `review` entry after a delimiter change dropped the file) clamps to a step
  // that can still render; the settled section is returned so the hook
  // rewrites the dead entry.
  const { pushStep } = useStepHistory("file", (step) => {
    const place = parseInviterPosition(step);
    if (place === undefined) return;
    const settled = sectionToRestore(state, place.section, savesFile);
    dispatch({ ...place, type: "section-shown", section: settled });
    return settled === place.section ? step : settled;
  });

  // The unload guard arms once a file is loaded and disarms once the exchange is
  // finalized -- the invitation minted (a browser run is listening) or the
  // exchange file saved. A console server-job run is NOT armed: leaving the page
  // does not abandon it (the console keeps running it and the recovery panel is
  // the way back), so a prompt would assert a loss that does not happen.
  const finalized = invitation !== undefined || fileSaved;
  useUnloadGuard({ hasFile: acquired !== undefined, finalized, demoActive });
  // From the file on, everything here -- a sample run included, and the
  // results, the record and the offer to keep the exchange after a run -- is
  // held only in this page.
  useAppShellUpdateHold(
    acquired !== undefined || finalized,
    runEnded ? "results" : "file",
  );

  // Show a section, as a step the browser's Back returns from.
  function goTo(next: Section): void {
    if (next === section) return;
    dispatch({ type: "section-shown", section: next });
    pushStep(formatInviterPosition(next, lastSpineStep));
  }

  return { coverage, coverageProblems, goTo };
}

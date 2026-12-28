import { useMemo, useState } from "react";

import {
  INITIAL_CSV_DELIMITER_CHOICE,
  resolveCsvDelimiter,
} from "@components/csvDelimiterChoice";
import {
  allowedRelayLinesError,
  allowedRelaysText,
  parseExchangeAllowedRelayLines,
} from "@psi/transport/relayRestriction";
import { acceptorDeduplicateRefusal } from "@psi/acceptInvitation";
import { seedRows } from "@psi/inviterEditor";

import {
  acceptorColumnsEditorState,
  acceptorVerdict,
} from "./acceptorColumnsModel";
import {
  formatAcceptorPosition,
  parseAcceptorPosition,
  restorablePosition,
} from "./stepRestore";
import { useStepHistory } from "./useStepHistory";

import type {
  AcceptorColumnsSection,
  AcceptorScreenAction,
  AcceptorScreenState,
} from "./acceptorScreenModel";
import type { AcceptorLaunch } from "./useAcceptorExchange";
import type { AcceptorStep } from "./acceptorModel";
import type { CsvDelimiterChoice } from "@components/csvDelimiterChoice";
import type { Dispatch } from "react";

/** What the accept screen works out from its state in both apps
 * ({@link useAcceptorDraft}). */
export type AcceptorDraft = ReturnType<typeof useAcceptorDraft>;

/**
 * What both apps' accept screens work out from the state they share: the
 * delimiter chosen for this party's file, the Allowed relays as typed or as a
 * launch took them, whether the run would refuse this party's duplicate
 * matching, the columns-step editor and its verdict, and the move between
 * steps.
 */
export function useAcceptorDraft(
  state: AcceptorScreenState,
  dispatch: Dispatch<AcceptorScreenAction>,
) {
  const {
    acceptorAllowedRelays,
    acceptorDeduplicate,
    acquired,
    allowedRelaysEdited,
    columnsSection,
    columnsState,
    committedAllowedRelays,
    decode,
    launched,
    step,
  } = state;

  // How this party's own file is read and its own result file written. Local
  // component state rather than reducer state: the consent gate resolves it to
  // a character, and only that character reaches the parse and the run.
  const [delimiterChoice, setDelimiterChoice] = useState<CsvDelimiterChoice>(
    INITIAL_CSV_DELIMITER_CHOICE,
  );
  const delimiterResolution = resolveCsvDelimiter(delimiterChoice);

  // The review step's Allowed relays. Before a launch they follow the typed
  // text: while it parses the terms mark the invitation's TURN urls by it, and
  // while it does not the field shows its error and the terms mark nothing.
  // Once a launch exists the field is fixed on the list that launch took, the
  // list the run and a later save as recurring both keep, and the marks follow
  // it.
  const allowedRelayLines = parseExchangeAllowedRelayLines(
    acceptorAllowedRelays,
  );
  const typedAllowedRelays = allowedRelayLines.ok
    ? allowedRelayLines.entries
    : undefined;
  const allowedRelaysFixed = launched !== undefined;
  const allowedRelaysFieldText = allowedRelaysFixed
    ? allowedRelaysText(launched.allowedRelays)
    : acceptorAllowedRelays;

  // Whether the pair this party's own `deduplicate` makes with the invitation's
  // is one the run refuses -- read at the seat, from the same boundary the run
  // resolves the cardinality at, so the operator meets it before any key or
  // payload moves rather than mid-exchange. Held across renders on the decoded
  // token and this party's value: the answer derives a terms document and
  // resolves a cardinality over partner-supplied terms, which only those two
  // inputs change.
  const deduplicateRefusal = useMemo(
    () =>
      decode.status === "ready"
        ? acceptorDeduplicateRefusal(
            decode.invitation.terms.linkageTerms,
            acceptorDeduplicate,
          )
        : undefined,
    [decode, acceptorDeduplicate],
  );

  // Apply a position arriving from a browser Back/Forward: set the step and its
  // sub-section without pushing a new history entry (the browser already moved
  // the cursor). The console stays mounted, so the loaded file, the confirmed
  // columns, and every in-progress edit survive the transition untouched. A
  // token naming no live step (a stale entry from before a deploy renamed one)
  // is ignored rather than rendered as an empty work column. A position whose
  // backing state is gone (a `launched` entry left behind by a back-to-columns
  // recovery, a later step after an edit to the review's Allowed relays, or the
  // columns step after another file was chosen) clamps to a step that can
  // still render; the settled token is returned so the hook rewrites the dead
  // entry.
  function restorePosition(token: string): string | void {
    const settled = restorablePosition(token, {
      hasLaunch: launched !== undefined,
      reviewCommitted: committedAllowedRelays !== undefined,
      hasAcquired: acquired !== undefined,
    });
    const place = parseAcceptorPosition(settled);
    if (place === undefined) return;
    dispatch({ type: "step-shown", ...place });
    return settled;
  }

  const { pushStep } = useStepHistory("review", restorePosition);

  // Move to a new step and its sub-section, pushing a history entry so Back
  // returns here. Every in-console step transition routes through this.
  function goToStep(
    nextStep: AcceptorStep,
    nextColumnsSection: AcceptorColumnsSection = "columns",
  ) {
    if (nextStep === step && nextColumnsSection === columnsSection) return;
    dispatch({
      type: "step-shown",
      step: nextStep,
      columnsSection: nextColumnsSection,
    });
    pushStep(formatAcceptorPosition(nextStep, nextColumnsSection));
  }

  const linkageTerms =
    decode.status === "ready"
      ? decode.invitation.terms.linkageTerms
      : undefined;
  // The effective { metadata, standardization } the verdict and launch both consume,
  // derived from the columns-step state in one place (see
  // acceptorColumnsEditorState). Undefined until a file is acquired. Memoized on
  // its inputs: the coverage sweep restarts on a new standardization, whose result
  // renders this screen again, and the step editors key their rows by step
  // identity, so a fresh object each render would sweep without end and remount
  // every row.
  const editorState = useMemo(
    () =>
      columnsState !== undefined &&
      acquired !== undefined &&
      linkageTerms !== undefined
        ? acceptorColumnsEditorState(
            columnsState,
            linkageTerms,
            seedRows(acquired),
            acquired.dateInputFormats,
          )
        : undefined,
    [columnsState, acquired, linkageTerms],
  );
  const verdict =
    editorState !== undefined &&
    acquired !== undefined &&
    linkageTerms !== undefined
      ? acceptorVerdict(acquired.columns, linkageTerms, editorState)
      : undefined;

  return {
    delimiterChoice,
    setDelimiterChoice,
    delimiterResolution,
    csvDelimiter: delimiterResolution.ok
      ? delimiterResolution.delimiter
      : undefined,
    allowedRelays: {
      /** Whether every typed line reads. */
      readable: allowedRelayLines.ok,
      /** The typed list; undefined where it is empty or does not read. */
      typed: typedAllowedRelays,
      fixed: allowedRelaysFixed,
      fieldText: allowedRelaysFieldText,
      error: allowedRelaysFixed
        ? undefined
        : allowedRelayLinesError(allowedRelayLines),
      marked: allowedRelaysFixed ? launched.allowedRelays : typedAllowedRelays,
      /** Whether the field stays offered whatever the run lists. */
      kept: allowedRelaysFieldText !== "" || allowedRelaysEdited,
    },
    deduplicateRefusal,
    goToStep,
    editorState,
    verdict,
  };
}

/** What an app adds to the launch both apps assemble. */
export type AcceptorLaunchOwn = Pick<AcceptorLaunch, "defaultRelayOn"> &
  Partial<
    Pick<
      AcceptorLaunch,
      | "inputSource"
      | "ownRelay"
      | "options"
      | "runDiagnostics"
      | "receipts"
      | "signer"
      | "signalingServer"
    >
  >;

/**
 * The run's launch, assembled once when the columns step commits: the decoded
 * invitation, the committed name, the acquired CSV, the edited spec, and what
 * `own` adds for the app's run, undefined where it holds no file. Keyed on
 * `launched` so the run hook restarts only on a fresh launch, not on every
 * render. `launched` is set only when `acquired`, the ready decode, and the
 * committed name all exist (the launch gates on the verdict), so the check just
 * narrows their types.
 */
export function useAcceptorLaunch(
  {
    acquired,
    committedCsvDelimiter,
    committedName,
    decode,
    launched,
  }: AcceptorScreenState,
  own: () => AcceptorLaunchOwn | undefined,
): AcceptorLaunch | undefined {
  return useMemo(() => {
    if (
      launched === undefined ||
      decode.status !== "ready" ||
      acquired === undefined
    )
      return undefined;
    const added = own();
    if (added === undefined) return undefined;
    return {
      invitation: decode.invitation,
      acceptorName: committedName,
      rawRows: seedRows(acquired),
      columns: acquired.columns,
      edits: launched.edits,
      deduplicate: launched.deduplicate,
      allowedRelays: launched.allowedRelays,
      ...(committedCsvDelimiter !== undefined
        ? { csvDelimiter: committedCsvDelimiter }
        : {}),
      ...added,
    };
    // `launched` is the launch key: it is set once, from the same render that
    // fixes the acquired CSV, its input source, the committed name, and the ready
    // decode, so keying the memo on it alone cannot go stale.
  }, [launched]);
}

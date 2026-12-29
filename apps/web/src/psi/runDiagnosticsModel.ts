/**
 * The pure model behind the console's "Diagnostics and recovery" card: the two
 * per-run controls for a run that misbehaves (capture a detailed log, sweep a
 * shared folder's leftover protocol files) and what the card refuses before
 * the run starts (docs/spec/SERVER_JOB_SUBPROCESS.md, "The per-run controls").
 */

/** The operator's per-run diagnostic and recovery choices for one exchange. */
export interface RunDiagnosticsDraft {
  /** Run at debug verbosity and capture the CLI's log on the console. */
  diagnosticRun: boolean;
  /** Sweep the shared folder's leftover protocol files before the run. */
  sweepExchangeFiles: boolean;
  /** The operator's confirmation that no other session is using the directory,
   * required before a sweep may run. */
  sweepConfirmed: boolean;
}

/** The card's starting state: neither control on. */
export const RUN_DIAGNOSTICS_DEFAULT: RunDiagnosticsDraft = {
  diagnosticRun: false,
  sweepExchangeFiles: false,
  sweepConfirmed: false,
};

/** The card's heading, which the console's shared-name remedy quotes. */
export const RUN_DIAGNOSTICS_HEADING = "Diagnostics and recovery";

/** The sweep control's visible label, which the rendezvous preflight's
 * leftover-files warning quotes. */
export const SWEEP_CONTROL_LABEL =
  "Clear leftover exchange files before starting";

/** What the card states before a sweep runs: the sweep deletes only Alcove's
 * own protocol files, but nothing locks the directory while it does. */
export const SWEEP_CONFIRMATION_NOTICE =
  "This deletes the hellos, locks, acknowledgements, and messages earlier " +
  "runs left in this folder, and nothing else. Clearing them while an " +
  "exchange runs here stops that exchange.";

/** The acknowledgement the operator ticks to confirm the notice above. */
export const SWEEP_CONFIRMATION_LABEL = "No other session is using this folder";

/** What the card says about the CLI's retain guard before the run: the console
 * never emits `--force-retain-sweep`, so the override is the command line's. */
export const SWEEP_RETAIN_ESCALATION_NOTICE =
  "If you or your partner kept the exchange files in this folder, clearing " +
  "them is refused, and only the command line can overrule that: run the " +
  "exchange with --sweep-exchange-files --force-retain-sweep, which deletes " +
  "the kept files permanently.";

/** The problem shown while the sweep is on and unconfirmed. */
export const SWEEP_UNCONFIRMED_PROBLEM =
  "Clearing deletes the leftover files. Confirm that no other session is " +
  "using this folder.";

/** What the console says about a debug-level log before the operator asks for
 * one; the CLI creates the file owner-only for the same reason. */
export const DIAGNOSTIC_LOG_NOTICE =
  "A detailed log records what the exchange did step by step, including your " +
  "partner's identity, the linkage keys in play, and the columns involved. " +
  "It stays with this run's files on the console until you discard the " +
  "run; treat a copy you download like the results themselves.";

/**
 * The draft with one control set to a new value, the only way a surface changes
 * it. A draft whose sweep is off has no confirmation, so turning the sweep
 * back on asks again: the draft outlives any one visit to the card.
 */
export function runDiagnosticsWithControl<
  TField extends keyof RunDiagnosticsDraft,
>(
  draft: RunDiagnosticsDraft,
  field: TField,
  value: RunDiagnosticsDraft[TField],
): RunDiagnosticsDraft {
  const changed = { ...draft, [field]: value };
  return changed.sweepExchangeFiles
    ? changed
    : { ...changed, sweepConfirmed: false };
}

/** The draft after the directory a sweep would run against changes (a
 * transport switch, or an SFTP connection authored afresh): the confirmation
 * attests one directory, so it is cleared. */
export function runDiagnosticsAfterRetarget(
  draft: RunDiagnosticsDraft,
): RunDiagnosticsDraft {
  return { ...draft, sweepConfirmed: false };
}

/** The subset of a job intent this card contributes: each control present only
 * when it is on, and only ever `true`. */
export interface RunDiagnosticsIntentFields {
  diagnosticRun?: true;
  sweepExchangeFiles?: true;
}

/** The per-run fields a draft contributes to a job intent. Only an enabled
 * control is emitted, and the sweep only once confirmed, so an unconfirmed
 * draft cannot produce a sweeping intent. */
export function runDiagnosticsIntentFields(
  draft: RunDiagnosticsDraft,
): RunDiagnosticsIntentFields {
  return {
    ...(draft.diagnosticRun ? { diagnosticRun: true } : {}),
    ...(draft.sweepExchangeFiles && draft.sweepConfirmed
      ? { sweepExchangeFiles: true }
      : {}),
  };
}

/** Everything wrong with the draft, as messages to show beside the card -- empty
 * when it is admissible. The run is blocked while this is non-empty. */
export function runDiagnosticsProblems(
  draft: RunDiagnosticsDraft,
): Array<string> {
  return draft.sweepExchangeFiles && !draft.sweepConfirmed
    ? [SWEEP_UNCONFIRMED_PROBLEM]
    : [];
}

import { useEffect, useRef } from "react";

import { runWarningsToShow } from "@psi/runWarnings";

import {
  AnotherExchangeFoot,
  CompletionHeading,
  DonePanel,
  RunDownloads,
  RunWarningsAlert,
} from "./RunSurface";
import { StatusPanel } from "./StatusPanel";
import { awaitingPartner } from "./exchangeRun";
import { endedByFailure } from "./runFailure";

import type { ReactNode, Ref } from "react";
import type { RunDownloadItem, UntakenRecordConfirm } from "./RunSurface";
import type { DiscardFolder } from "./discardFolder";
import type { ExchangeRun } from "./exchangeRun";
import type { RunFailure } from "./runFailure";
import type { RunOutputs } from "@psi/runOutputs";

/** An exchange the app already held when this section's own was started, which
 * the section then follows in its place. */
export interface HeldRun {
  /** Whether the app is still finding out which exchange it holds. */
  reattaching: boolean;
  /** Whether the section follows that exchange. */
  reattachedRun: boolean;
  /** The heading in place of a fresh run's. */
  heading: string | undefined;
  /** The whole column once that exchange has failed. `onStartOwn` starts the
   * one set up here, undefined where it cannot be started. */
  failed: (onStartOwn: (() => void) | undefined) => ReactNode;
}

/** What each app passes the results tail. */
interface RunTailParts {
  heldRun?: HeldRun;
  /** The exchange record and whatever else the app keeps of the run, under the
   * downloads. */
  runFiles: ReactNode;
  /** Told of each download the operator takes. */
  onDownload?: (item: RunDownloadItem) => void;
  /** The confirm shown before leaving for another exchange; undefined where
   * leaving loses nothing. */
  leaveConfirm?: { title: string; body: string };
  /** The run's folder that leaving or retrying deletes. */
  discardFolder?: DiscardFolder;
}

/** What each app passes the inviter's and the acceptor's run section alike. */
export interface RunSectionParts extends RunTailParts {
  /** Shown under the heading through every phase. */
  runNotice?: ReactNode;
  /** The heading of a failed run, "Exchange stopped" where undefined. */
  stoppedHeading?: string;
  /** What the callout under "Keep this tab open." says, by paragraph. */
  keepOpen: ReadonlyArray<ReactNode>;
  /** Whether the run goes on once this page is left, as one the console
   * runs does: the page then does not ask to be kept open. */
  runOutlivesPage?: boolean;
  /** What stands first under the failure alert. */
  failureLead?: ReactNode;
  /** Shown above and below the retry, only while it is offered. */
  beforeRetry?: ReactNode;
  afterRetry?: ReactNode;
  /** "Try again" where undefined. */
  retryLabel?: string;
  /** What stands last under the failure alert. */
  failureEnd?: ReactNode;
  /** The confirm a recovery that discards the run shows first. */
  recordConfirm?: UntakenRecordConfirm;
}

/**
 * The focus a run section's h1 takes. At completion the heading always takes
 * focus, so the results are read. On any other change of phase, failure, or
 * re-attachment it takes focus only when focus was orphaned onto <body> (a
 * share block, an alert, or a button that held it unmounted), so focus the
 * operator placed on a live element is not stolen. While a failure shows,
 * `FailureAlert` focuses itself. On mount nothing moves unless `focusOnMount`
 * asks for the heading, and then not over an alert already showing.
 */
export function useRunHeadingFocus({
  phase,
  failure,
  heldRun,
  focusOnMount = false,
}: {
  phase: "share" | "running" | "done";
  failure: RunFailure | undefined;
  heldRun: HeldRun | undefined;
  /** Whether the heading takes focus on mount: true where no host moves focus
   * to the incoming section. */
  focusOnMount?: boolean;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      if (focusOnMount && failure === undefined) headingRef.current?.focus();
      return;
    }
    if (phase === "done") {
      headingRef.current?.focus();
      return;
    }
    if (failure !== undefined) return;
    const active = document.activeElement;
    if (!active || active === document.body) headingRef.current?.focus();
    // `focusOnMount` is read on mount alone, so it is not a dependency.
  }, [phase, failure, heldRun?.reattaching, heldRun?.reattachedRun]);
  return headingRef;
}

/**
 * The h1 of every run section: once the run is complete what it produced, and
 * otherwise `title`. A run the app already held keeps the heading that says so,
 * and {@link RunSectionTail} then states the outcome.
 */
export function RunHeading({
  title,
  heldRun,
  outputs,
  warnings,
  ref,
}: {
  title: string;
  heldRun: HeldRun | undefined;
  outputs: RunOutputs | undefined;
  warnings: ReadonlyArray<string>;
  ref: Ref<HTMLHeadingElement>;
}) {
  const shown = heldRun?.heading;
  if (outputs !== undefined && shown === undefined)
    return (
      <CompletionHeading
        outputs={outputs}
        warnings={runWarningsToShow(warnings, false).length}
        ref={ref}
      />
    );
  return (
    <h1 tabIndex={-1} ref={ref}>
      {shown ?? title}
    </h1>
  );
}

/**
 * The results tail every run section ends with: the completion panel, the
 * run's warnings, the status panel, the downloads, what the app keeps of the
 * run, and the workfoot out to a new exchange. The status panel keeps one
 * stable mount through every phase so its live region persists.
 */
export function RunSectionTail({
  run,
  outputs,
  failure,
  warnings,
  notices,
  heldRun,
  runFiles,
  onDownload,
  leaveConfirm,
  discardFolder,
  onAbandon,
}: RunTailParts & {
  run: ExchangeRun;
  outputs: RunOutputs | undefined;
  failure: RunFailure | undefined;
  warnings: ReadonlyArray<string>;
  /** The run's information lines, shown beside the warnings. */
  notices: ReadonlyArray<string>;
  onAbandon: () => void;
}) {
  const done = outputs !== undefined;
  const settled = done || endedByFailure(failure);
  const shownWarnings = runWarningsToShow(
    warnings,
    awaitingPartner(run) && !settled,
  );
  return (
    <>
      {done && (
        <DonePanel
          outputs={outputs}
          finishedAt={run.finishedAt}
          headline={heldRun?.heading !== undefined}
        />
      )}
      <RunWarningsAlert
        warnings={shownWarnings}
        notices={notices}
        spoken={!done}
      />
      <StatusPanel
        run={run}
        outputs={outputs}
        halted={failure !== undefined}
        warnings={shownWarnings.length}
      />
      {done && (
        <RunDownloads outputs={outputs} heading="h2" onDownload={onDownload} />
      )}
      {runFiles}
      {(done || failure?.category === "output") && (
        <AnotherExchangeFoot
          onNavigate={onAbandon}
          leaveConfirm={leaveConfirm}
          folder={discardFolder}
        />
      )}
    </>
  );
}

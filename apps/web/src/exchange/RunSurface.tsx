import { useEffect, useId, useRef, useState } from "react";

import {
  Alert,
  Box,
  Button,
  CopyButton,
  Group,
  VisuallyHidden,
} from "@mantine/core";
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconInfoCircle,
} from "@tabler/icons-react";
import { Link } from "@tanstack/react-router";

import { DEFAULT_PEER_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import { DEFAULT_WEBRTC_PEER_TIMEOUT_MS } from "@alcove/connection-settings/connection";
import { NO_MATCH_ADVICE } from "@alcove/exchange/noMatchAdvice";
import { describeEntityClusters } from "@alcove/psi/entityClusterReport";
import { describeKexSuite } from "@alcove/session/kex";
import { formatCount } from "@alcove/failure-causes/formatCount";
import { replaceControlCharactersForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import { BusyButton } from "@components/BusyButton";
import { DisclosureSection } from "@components/DisclosureSection";
import { FocusedAlert } from "@components/FocusedAlert";
import { NewTabNote } from "@components/NewTabLink";
import { QuestionDialog } from "@components/QuestionDialog";
import { RESULT_DOWNLOAD_NAME } from "@psi/exchangeLifecycle";
import { SpokenSpace } from "@components/SpokenSpace";
import { dateTimeLabel } from "@psi/formatting";
import styles from "@styles/app.module.css";
import { useDeferredAnnouncement } from "@components/useDeferredAnnouncement";

import {
  DISCARD_KEEPS_EXCHANGE_FILES,
  DiscardFolderList,
} from "./discardFolder";
import { matchingKeyCount, timeOfDayLabel } from "./exchangeRun";
import { GENERIC_FAILURE_TITLE } from "./runFailure";
import { RECORD_CONTENTS_NOTE } from "./recordContentsNote";
import { useCopyStatus } from "./useCopyStatus";

import type { NoResultFileOutputs, RunOutputs } from "@psi/runOutputs";
import type { ReactNode, Ref } from "react";
import type { DiscardFolder } from "./discardFolder";
import type { ExchangeRun } from "./exchangeRun";
import type { JobExchangeRecordOfferState } from "./useJobExchangeRecordOffer";
import type { RunFailure } from "./runFailure";

const LEAVE_THE_PAGE =
  "You can leave this page: the exchange keeps running. To stop it, go to the ";
const LEAVE_A_STOPPING_RUN =
  "You can leave this page: the exchange is stopping. If it saves an " +
  "exchange record, you can download it ";
const RECORD_HERE_OR_THERE = "here or on the ";
/** For a run this screen only follows, whose failure offers no download. */
const RECORD_THERE = "on the ";
const START_PAGE = "start page";
const ONCE_STOPPED = " once it has stopped.";

/** The text of {@link ServerJobKeepOpen}.
 *
 * @internal */
export const SERVER_JOB_KEEP_OPEN_BODY = `${LEAVE_THE_PAGE}${START_PAGE}.`;

/** What a run on the console says while it runs. The console runs the
 * exchange, so leaving the page leaves it running, and the start page is where
 * it is stopped or discarded. `finishingRecord` is a stopped run that is saving
 * its record, and `reattached` one this screen did not start. */
export function ServerJobKeepOpen({
  finishingRecord,
  reattached = false,
}: {
  finishingRecord?: boolean | undefined;
  reattached?: boolean;
}) {
  const stopping = finishingRecord === true;
  return (
    <>
      {stopping
        ? LEAVE_A_STOPPING_RUN +
          (reattached ? RECORD_THERE : RECORD_HERE_OR_THERE)
        : LEAVE_THE_PAGE}
      <Link to="/">{START_PAGE}</Link>
      {stopping ? ONCE_STOPPED : "."}
    </>
  );
}

const CLOSING_STOPS_BOTH =
  "Closing or reloading this tab stops it for both of you.";

/**
 * The keep-open callout body for a run this browser conducts live, once the
 * partner is connected. Shared by both seats' run columns so the two cannot
 * drift.
 */
export const BROWSER_RUN_KEEP_OPEN_BODY =
  "Your browser is running the exchange with your partner. " +
  CLOSING_STOPS_BOTH;

/** About how long one key takes over SFTP at the default check of 5 seconds,
 * measured on exchanges of 30 keys and up to 200 rows a side. */
const SFTP_KEY_MS = 30_000;

/** {@link BROWSER_RUN_KEEP_OPEN_BODY} for a run over SFTP, where each side
 * checks for the other's files every few seconds: how long the run can take.
 * An exchange that matches on all its keys at once trades a few files only. */
export function browserSftpRunKeepOpenBody(run: ExchangeRun): string {
  if (run.stagesAdopted !== true) return BROWSER_RUN_KEEP_OPEN_BODY;
  const keys = matchingKeyCount(run);
  const length =
    keys === 0
      ? "a few minutes"
      : `about ${peerWindowDurationPhrase(keys * SFTP_KEY_MS)} with ` +
        `${keys} ${keys === 1 ? "key" : "keys"}`;
  return (
    `An exchange over SFTP can take ${length}, and longer with large files. ` +
    CLOSING_STOPS_BOTH
  );
}

/**
 * The keep-open callout body while the inviter's browser waits for the
 * partner: the deadline the wait actually runs to, once it is listening, and
 * what closing or reloading the tab does to the invitation. `resumable` is
 * whether a reload offers the invitation back, and `asksSignIn` whether it
 * then asks for the SFTP password or key file as well as the file.
 */
export function browserListeningBody(
  listeningUntil: Date | undefined,
  resumable: boolean,
  asksSignIn = false,
): string {
  const wait =
    listeningUntil === undefined
      ? "Your browser is getting ready to wait for your partner."
      : `This page waits until ${timeOfDayLabel(listeningUntil)} for your ` +
        "partner to connect.";
  const leave = resumable
    ? "Closing the tab cancels the invitation; if you reload, " +
      (asksSignIn
        ? "enter your SFTP password or choose your private key file, then " +
          "choose your CSV file again to keep waiting."
        : "choose your file again to keep waiting.")
    : "Closing the tab cancels the invitation; reloading cancels it too, and " +
      "you would create a new one.";
  return `${wait} ${leave}`;
}

/**
 * Format a peer-timeout duration as the human phrase the copy embeds ("an hour"
 * at the file-sync default, "10 minutes" at the WebRTC default). Exported for
 * the copy-pin test.
 *
 * @internal
 */
export function peerWindowDurationPhrase(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes >= 60 && minutes % 60 === 0) {
    const hours = minutes / 60;
    return hours === 1 ? "an hour" : `${hours} hours`;
  }
  if (minutes === 1) return "a minute";
  return `${minutes} minutes`;
}

const PARTNER_RUNS_TOO = "Your partner must run their side at the same time.";

/**
 * What a server-job run says while it waits for the partner: the exchange
 * needs both sides running at once, and this side waits only the peer timeout
 * before it stops. The wait is the run's configured peer timeout when the
 * screen has one, else the channel's default: @alcove/connection-settings's
 * `DEFAULT_WEBRTC_PEER_TIMEOUT_MS` for WebRTC, `DEFAULT_PEER_TIMEOUT_MS` for
 * SFTP and a shared folder.
 */
export function serverJobPeerWindowBody(
  channel: "sftp" | "filedrop" | "webrtc",
  configuredPeerTimeoutMs?: number,
): string {
  const waitMs =
    configuredPeerTimeoutMs ??
    (channel === "webrtc"
      ? DEFAULT_WEBRTC_PEER_TIMEOUT_MS
      : DEFAULT_PEER_TIMEOUT_MS);
  return (
    `${PARTNER_RUNS_TOO} This side waits about ` +
    `${peerWindowDurationPhrase(waitMs)}.`
  );
}

/**
 * {@link serverJobPeerWindowBody} for a run of an `alcove.yaml` kept in the
 * working folder, whose peer timeout the page does not know: the body names
 * that file as what sets the wait rather than stating a duration.
 */
export const KEPT_CONFIGURATION_PEER_WINDOW_BODY =
  `${PARTNER_RUNS_TOO} The alcove.yaml in your working folder sets how long ` +
  "this side waits.";

const PREVIEW_EDGE_CHARS = 8;

/**
 * The short preview of a copy-only artifact: the secret's first and last
 * {@link PREVIEW_EDGE_CHARS} characters around an ellipsis, with a deep
 * link's origin-and-route head (through the first `#`) rendered in full.
 * Sliced rather than CSS-truncated, since truncation would still hand the
 * whole secret to screen readers and select-all. A value too short to elide
 * renders whole.
 */
function previewFor(value: string): string {
  const hash = value.indexOf("#");
  const head = hash === -1 ? "" : value.slice(0, hash + 1);
  const secret = hash === -1 ? value : value.slice(hash + 1);
  if (secret.length <= PREVIEW_EDGE_CHARS * 2 + 1) return value;
  return (
    head +
    secret.slice(0, PREVIEW_EDGE_CHARS) +
    "\u2026" +
    secret.slice(-PREVIEW_EDGE_CHARS)
  );
}

/**
 * A labelled, copy-to-clipboard view of one shareable artifact -- the
 * invitation (as a link or as text) on the share screen and the save surface. The DOM
 * holds only a head/tail preview of the value; Copy puts the full value on
 * the clipboard (announced through a polite status region), and a
 * disclosure toggle reveals the full value in a readonly textarea for when
 * the clipboard is unavailable. The reveal never persists across a mount,
 * and the Copy button is hidden wherever `navigator.clipboard` is
 * undefined.
 */
export function CopyRow({
  label,
  hint,
  value,
  previewOf = value,
  noun,
}: {
  label: string;
  hint?: string;
  value: string;
  /** The secret the preview elides, where the value holds more than it (a
   * message around a link); the value itself otherwise. */
  previewOf?: string;
  /** What the reveal toggle names; the label's last word otherwise. */
  noun?: string;
}) {
  const { copyStatus, announceCopied } = useCopyStatus();
  const [revealed, setRevealed] = useState(false);
  // The last word of the label ("link" or "text"), for the reveal toggle's name.
  const revealNoun = noun ?? label.split(" ").at(-1)?.toLowerCase() ?? "value";
  return (
    <div className={styles.copyRow}>
      <span className={styles.copyLabel}>{label}</span>
      {hint !== undefined && (
        <>
          <SpokenSpace />
          <span className={styles.copyHint}>{hint}</span>
        </>
      )}
      <div className={styles.copyBox}>
        <div
          className={`${styles.codeBlock} ${styles.mono} ${styles.copyPreview}`}
        >
          {previewFor(previewOf)}
        </div>
        {
          // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
          typeof navigator !== "undefined" && navigator.clipboard ? (
            <CopyButton value={value} timeout={1000}>
              {({ copied, copy }) => (
                <Button
                  className={styles.copyBtn}
                  variant="default"
                  onClick={() => {
                    copy();
                    announceCopied();
                  }}
                  // Name reflects the copied state so a screen reader announces
                  // the success (the label swap alone is not reliably conveyed
                  // to assistive tech).
                  aria-label={
                    copied ? `${label} copied` : `Copy ${label.toLowerCase()}`
                  }
                >
                  {copied ? "Copied" : "Copy"}
                </Button>
              )}
            </CopyButton>
          ) : null
        }
      </div>
      <div role="status" aria-atomic="true" className={styles.copyStatus}>
        {copyStatus}
      </div>
      <Button
        variant="subtle"
        size="compact-sm"
        aria-expanded={revealed}
        onClick={() => setRevealed((current) => !current)}
      >
        Show full {revealNoun}
      </Button>
      {revealed && (
        <textarea
          className={`${styles.revealArea} ${styles.mono}`}
          readOnly
          value={value}
          aria-label={label}
        />
      )}
    </div>
  );
}

/**
 * The role-neutral run/completion furniture every surface that reports a run
 * shares, the console's run columns and the hosted build's managed run surface
 * alike: the download rows and the block a completed run offers them in, the
 * completion panel, the withheld-result inset, the failure alert block, and
 * the "set up another exchange" workfoot. Nothing here is role-aware -- the
 * run's own outputs decide which downloads exist, and the calling section
 * decides what the failure recoveries are and what the panel says.
 */

/** A labelled download link, or a button of the same look where `href` is
 * absent and `onDownload` saves the file. The accessible name includes the
 * caveat as well as the filename: the caveat is part of what the operator
 * agrees to by downloading, so a screen reader browsing links must hear it, not
 * only the filename. */
export function DownloadRow({
  label,
  caveat,
  href,
  fileName,
  onDownload,
}: {
  label: string;
  caveat?: "keep private";
  href?: string;
  fileName: string;
  /** Fires when the operator follows the link. */
  onDownload?: () => void;
}) {
  const control = {
    className: `${styles.linkLike} ${styles.mono}`,
    onClick: onDownload,
    "aria-label": `${label}${caveat === undefined ? "" : ` (${caveat})`}: ${fileName}`,
  };
  return (
    <div className={styles.dlRow}>
      <span className={styles.dlLabel}>
        {label}
        {caveat !== undefined && (
          <>
            {" "}
            <span className={styles.keepPrivate}>({caveat})</span>
          </>
        )}
        :
      </span>
      {href === undefined ? (
        <button type="button" {...control}>
          {fileName}
        </button>
      ) : (
        <a {...control} href={href} download={fileName}>
          {fileName}
        </a>
      )}
    </div>
  );
}

/** The result file's download: the one filled button of a finished run, with
 * the name the file is saved under beside it. */
function ResultDownload({
  href,
  fileName,
  onDownload,
}: {
  href: string;
  fileName: string;
  onDownload: () => void;
}) {
  return (
    <div className={styles.dlRow}>
      <Button
        component="a"
        href={href}
        download={fileName}
        onClick={onDownload}
        aria-label={`Download result: ${fileName}`}
      >
        Download result
      </Button>
      <span className={`${styles.mono} ${styles.wrapAnywhere}`}>
        {fileName}
      </span>
    </div>
  );
}

/**
 * What the completion headline names after "Exchange complete", or
 * undefined when this run produced nothing to name. A matched run names its
 * row count; a count-only run names the mode only, since the count itself
 * is stated once, in the inset under the headline. Either says so where
 * nothing matched. A withheld run names neither.
 *
 * `count`, when present, renders in the mono voice ahead of `label`.
 *
 * Exported for the copy-pin test.
 *
 * @internal
 */
export function completionOutcome(
  outputs: RunOutputs | undefined,
): { count?: number; label: string } | undefined {
  if (outputs === undefined) return undefined;
  if (nothingMatched(outputs)) return { label: "no records matched" };
  switch (outputs.kind) {
    case "counted":
      return { label: "count only" };
    case "matched":
      // Absent on a server-job run whose `result` event had no valid
      // `matchedRows`, so the headline states completion alone rather than
      // inventing a figure.
      return outputs.matchedRecordCount === undefined
        ? undefined
        : {
            count: outputs.matchedRecordCount,
            label:
              outputs.matchedRecordCount === 1
                ? "matched record"
                : "matched records",
          };
    case "withheld":
      return undefined;
  }
}

/** Whether this party's result says that nothing matched. A party that was given
 * no result to count does not know. */
function nothingMatched(outputs: RunOutputs): boolean {
  return (
    (outputs.kind === "matched" && outputs.matchedRecordCount === 0) ||
    (outputs.kind === "counted" && outputs.intersectionCount === 0)
  );
}

/** The label of what a finished run leaves in place of a result withheld by the
 * terms. */
const RESULTS_WITHHELD = "Results withheld by the terms";

/** The words a count-only run states its `count` in, which follow the figure. */
function recordsInCommon(count: number): string {
  return count === 1 ? "record in common" : "records in common";
}

/** A completed run's headline, and what follows it: the sentence a count-only
 * or withheld run adds, what to check where nothing matched, and the sentence
 * on its `warnings`. */
function completionSentences(
  outputs: RunOutputs,
  warnings: number,
): {
  headline: string;
  detail?: string;
} {
  const { headline, detail } = outcomeSentences(outputs);
  const details = [
    ...(detail === undefined ? [] : [detail]),
    ...(nothingMatched(outputs) ? [NO_MATCH_ADVICE] : []),
    ...(warnings === 0 ? [] : [`${runWarningsAnnouncement(warnings)}.`]),
  ];
  return details.length === 0
    ? { headline }
    : { headline, detail: details.join(" ") };
}

function outcomeSentences(outputs: RunOutputs): {
  headline: string;
  detail?: string;
} {
  const outcome = completionOutcome(outputs);
  const headline = [
    "Exchange complete",
    ...(outcome === undefined
      ? []
      : [
          outcome.count === undefined
            ? outcome.label
            : `${formatCount(outcome.count)} ${outcome.label}`,
        ]),
  ].join(" - ");
  switch (outputs.kind) {
    case "counted":
      return {
        headline,
        detail: `${formatCount(outputs.intersectionCount)} ${recordsInCommon(outputs.intersectionCount)}.`,
      };
    case "withheld":
      return { headline, detail: `${RESULTS_WITHHELD}.` };
    case "matched":
      return { headline };
  }
}

/** What the screen shows of a completed run, as one line to speak: its outcome,
 * and how many warnings it reported. */
export function completionLine(outputs: RunOutputs, warnings: number): string {
  const { headline, detail } = completionSentences(outputs, warnings);
  return detail === undefined ? headline : `${headline}. ${detail}`;
}

/** {@link completionLine} as a page heading. What follows the headline is out of
 * sight, since the boxes under the heading show it. */
export function CompletionHeading({
  outputs,
  warnings,
  ref,
}: {
  outputs: RunOutputs;
  warnings: number;
  ref?: Ref<HTMLHeadingElement>;
}) {
  const { headline, detail } = completionSentences(outputs, warnings);
  return (
    <h1 tabIndex={-1} ref={ref}>
      {headline}
      {detail !== undefined && <VisuallyHidden>. {detail}</VisuallyHidden>}
    </h1>
  );
}

/**
 * How the entity closure grouped this run's result, as the sentence the panel
 * states, or `undefined` where the run reported no grouping to state.
 *
 * A summary reaches the outputs on a `many-to-many` run this party holds the
 * table of and on no other, so the reading is off the outputs rather than off a
 * cardinality label: every other cardinality groups by the table's own shape,
 * and the console's server-job path reads no table here.
 *
 * The sentence is @alcove/psi's own composition ({@link describeEntityClusters}), the
 * same one the CLI seat states, over integers that package formats itself.
 *
 * Exported for the copy-pin test.
 *
 * @internal
 */
export function completionClusterReport(
  outputs: RunOutputs | undefined,
): string | undefined {
  const summary =
    outputs?.kind === "matched" ? outputs.entityClusters : undefined;
  return summary === undefined ? undefined : describeEntityClusters(summary);
}

/**
 * The key-exchange suite this run completed on, as the line the panel states,
 * or `undefined` where the outputs name none. The words are @alcove/session's
 * ({@link describeKexSuite}), the same line the CLI logs.
 *
 * Exported for the copy-pin test.
 *
 * @internal
 */
export function completionKeyExchangeReport(
  outputs: RunOutputs | undefined,
): string | undefined {
  const suite = outputs?.keyExchangeSuite;
  return suite === undefined ? undefined : describeKexSuite(suite);
}

/** The completion panel: the big "Exchange complete" line naming whatever this run
 * produced ({@link completionOutcome}), what to check where nothing matched, the
 * box of a run that left no result file ({@link NoResultFileInset}), and the
 * finished-at timestamp. It takes the whole outputs shape rather than a bare
 * number so the three outcomes cannot collapse into one another here.
 *
 * The two parties' `deduplicate` values are not stated here: they are shown
 * where a party agrees to the exchange, and a deduplicating pair raises its
 * cardinality notice through the run's warnings.
 *
 * The entity-cluster line beneath it is {@link completionClusterReport}. The
 * key-exchange line ({@link completionKeyExchangeReport}) is in a section
 * closed at first: it asks nothing of the reader, and is there for an audit. */
export function DonePanel({
  outputs,
  finishedAt,
  headline = true,
}: {
  outputs: RunOutputs | undefined;
  finishedAt: Date | undefined;
  /** False where the page's heading is {@link CompletionHeading} instead. */
  headline?: boolean;
}) {
  const outcome = completionOutcome(outputs);
  const clusters = completionClusterReport(outputs);
  const keyExchange = completionKeyExchangeReport(outputs);
  const [detailOpen, setDetailOpen] = useState(false);
  return (
    <div className={styles.donePanel}>
      {headline && (
        <p className={styles.bigCount}>
          Exchange complete
          {outcome !== undefined && (
            <>
              {" - "}
              {outcome.count !== undefined && (
                <>
                  <span className={styles.mono}>
                    {formatCount(outcome.count)}
                  </span>{" "}
                </>
              )}
              {outcome.label}
            </>
          )}
        </p>
      )}
      {outputs !== undefined && nothingMatched(outputs) && (
        <p>{NO_MATCH_ADVICE}</p>
      )}
      {outputs !== undefined && outputs.kind !== "matched" && (
        <NoResultFileInset outputs={outputs} />
      )}
      {clusters !== undefined && (
        <p className={`${styles.small} ${styles.sub}`}>{clusters}</p>
      )}
      {finishedAt !== undefined && (
        <p className={`${styles.small} ${styles.sub} ${styles.mono}`}>
          Finished {dateTimeLabel(finishedAt)}
        </p>
      )}
      {keyExchange !== undefined && (
        <DisclosureSection
          label="Technical detail"
          open={detailOpen}
          onToggle={setDetailOpen}
        >
          <p className={`${styles.small} ${styles.sub}`}>{keyExchange}</p>
        </DisclosureSection>
      )}
    </div>
  );
}

/** The withheld-result inset: this party contributed to the match but, by the
 * agreed terms, receives no result table. */
function WithheldResultInset() {
  return (
    <div className={styles.stateInset}>
      <p className={styles.stateLabel}>{RESULTS_WITHHELD}</p>
      <p className={styles.small} style={{ margin: 0 }}>
        Your records contributed to the match. By the agreed terms, you receive
        no result table.
      </p>
    </div>
  );
}

/**
 * The trust-contingent caveat attached to a count this party did not
 * compute, stated where the number is read: only one party runs the
 * count-only round, and the other's copy travels back as that party's word
 * over a leg Alcove does not check against a run of its own. The seat that
 * computed its own count gets no such line, since the count-only mode is
 * enforced for it there.
 *
 * The sentence is pinned as literals in the console browser cases rather
 * than through this export.
 *
 * @internal
 */
const REPORTED_COUNT_CAVEAT =
  "Your partner ran the match and sent you this number. Alcove does not " +
  "check a count it is sent against a run of its own, so the figure is your " +
  "partner's word for it.";

/** The count-only inset, holding the run's whole result: the count itself, in
 * the size the headline gives a matched count, what the run did not produce,
 * and -- for a seat handed a number it did not compute -- the caveat that
 * figure comes with. */
function CountOnlyResultInset({
  count,
  countReportedByPartner,
}: {
  count: number;
  countReportedByPartner: boolean;
}) {
  return (
    <div className={styles.stateInset}>
      <p className={styles.stateLabel}>Count only</p>
      <p className={styles.bigCount}>
        <span className={styles.mono}>{formatCount(count)}</span>{" "}
        {recordsInCommon(count)}
      </p>
      {countReportedByPartner && (
        <p className={styles.small}>{REPORTED_COUNT_CAVEAT}</p>
      )}
      <p className={styles.small} style={{ marginBottom: 0 }}>
        This exchange reported the size of the overlap and nothing else - no
        records were matched to each other and no columns were shared - so there
        is no result table to download.
      </p>
    </div>
  );
}

/**
 * What a completed run says of its result when it produced no result
 * file: what a count-only exchange did and did not produce, or the statement that
 * the agreed terms withheld the result table. The two cases are distinct outcomes
 * -- a count-only party received exactly what its terms promised -- so a surface
 * picks between them here rather than reporting either as the other. A `matched`
 * run has a download to offer and never reaches this inset.
 */
function NoResultFileInset({ outputs }: { outputs: NoResultFileOutputs }) {
  return outputs.kind === "withheld" ? (
    <WithheldResultInset />
  ) : (
    <CountOnlyResultInset
      count={outputs.intersectionCount}
      countReportedByPartner={outputs.countReportedByPartner}
    />
  );
}

/**
 * What the download link names the receipt. The parenthetical states what the
 * file holds rather than how freely it may be passed on: the unsigned envelope
 * holds the partner's linkage terms in full -- their linkage fields and keys,
 * cleaning steps, payload descriptions, and any legal-agreement purpose text
 * (docs/spec/EXCHANGE_RECORD.md, "Receipt privacy properties").
 */
export const RECEIPT_DOWNLOAD_LABEL =
  "Download signed receipt (holds your partner's linkage terms)";

/** What the download links name the record and its verification keys, and the
 * caveat shown beside the keys. */
export const RECORD_DOWNLOAD_LABEL = "Download record";
export const KEYS_DOWNLOAD_LABEL = "Download verification keys";
export const KEYS_DOWNLOAD_CAVEAT = "keep private";

/**
 * Everything a completed run offers for download: the result file, when the run
 * produced one, followed by the disclosure
 * record and its verification keys when the run wrote them, and the signed
 * receipt with both parties' fingerprints when the run signed one. Every surface that reports a completed run renders this, so all
 * of them offer the same set under the same labels and caveats.
 *
 * `heading` names the level this block's own "Downloads" heading takes in the
 * calling surface's heading order; a surface whose downloads sit directly under
 * its completion heading passes none and gets no heading. The caller decides
 * WHEN the block appears -- each surface reads completion off its own state.
 *
 * `resultNote` is shown directly under the result download, or in its place:
 * what else became of the run's files, such as the copies written
 * into a recurring exchange's working folder.
 *
 * `onDownload` is told which file the operator followed a link to, for a
 * surface that keeps its files only in this page ({@link useDownloadsLeftBehind}).
 */
export function RunDownloads({
  outputs,
  heading,
  resultNote,
  onDownload,
}: {
  outputs: RunOutputs;
  heading?: "h2" | "h3";
  resultNote?: ReactNode;
  onDownload?: (item: RunDownloadItem) => void;
}) {
  // Capitalized so JSX reads the tag from this value rather than as an
  // intrinsic element literally named `heading`.
  const Heading = heading;
  return (
    <>
      {Heading !== undefined && <Heading>Downloads</Heading>}
      {outputs.kind === "matched" && (
        <ResultDownload
          href={outputs.resultsUrl}
          fileName={outputs.resultFileName ?? RESULT_DOWNLOAD_NAME}
          onDownload={() => onDownload?.("result")}
        />
      )}
      {resultNote}
      {outputs.record !== undefined && (
        <>
          <DownloadRow
            label={RECORD_DOWNLOAD_LABEL}
            href={outputs.record.recordUrl}
            fileName={outputs.record.recordFileName}
            onDownload={() => onDownload?.("record")}
          />
          <DownloadRow
            label={KEYS_DOWNLOAD_LABEL}
            caveat={KEYS_DOWNLOAD_CAVEAT}
            href={outputs.record.keysUrl}
            fileName={outputs.record.keysFileName}
            onDownload={() => onDownload?.("keys")}
          />
          <RecordPurposeNote />
        </>
      )}
      {outputs.receipt !== undefined && (
        <>
          <DownloadRow
            label={RECEIPT_DOWNLOAD_LABEL}
            href={outputs.receipt.receiptUrl}
            fileName={outputs.receipt.receiptFileName}
            onDownload={() => onDownload?.("receipt")}
          />
          <dl className={styles.small}>
            <dt>Your fingerprint</dt>
            <dd className={`${styles.mono} ${styles.wrapAnywhere}`}>
              {outputs.receipt.ownFingerprint}
            </dd>
            <dt>Your partner&apos;s fingerprint</dt>
            <dd className={`${styles.mono} ${styles.wrapAnywhere}`}>
              {outputs.receipt.partnerFingerprint}
            </dd>
          </dl>
        </>
      )}
    </>
  );
}

/** One file a completed run offers for download. */
export type RunDownloadItem = "result" | "record" | "keys" | "receipt";

/** The files `outputs` offers for download, in the order they are listed. */
function offeredDownloads(outputs: RunOutputs): Array<RunDownloadItem> {
  return [
    ...(outputs.kind === "matched" ? (["result"] as const) : []),
    ...(outputs.record !== undefined ? (["record", "keys"] as const) : []),
    ...(outputs.receipt !== undefined ? (["receipt"] as const) : []),
  ];
}

/**
 * Which of a completed browser run's files the operator has not yet
 * downloaded. The files exist only in this page, so leaving it discards
 * whatever is listed here. Following a download link counts as taking the
 * file; a new set of outputs starts the count again.
 */
export function useDownloadsLeftBehind(outputs: RunOutputs | undefined): {
  leftBehind: Array<RunDownloadItem>;
  onDownload: (item: RunDownloadItem) => void;
} {
  const [taken, setTaken] = useState<{
    outputs: RunOutputs | undefined;
    items: ReadonlySet<RunDownloadItem>;
  }>({ outputs, items: new Set() });
  const items = taken.outputs === outputs ? taken.items : new Set();
  const leftBehind =
    outputs === undefined
      ? []
      : offeredDownloads(outputs).filter((item) => !items.has(item));
  return {
    leftBehind,
    onDownload: (item) =>
      setTaken((current) => ({
        outputs,
        items: new Set([
          ...(current.outputs === outputs ? current.items : []),
          item,
        ]),
      })),
  };
}

const DOWNLOAD_ITEM_NAMES: Record<RunDownloadItem, string> = {
  result: "the result",
  record: "the record",
  keys: "the verification keys",
  receipt: "the signed receipt",
};

/**
 * The confirm leaving a completed browser run owes while `leftBehind` names a
 * file not yet downloaded, or undefined once nothing would be lost.
 */
export function leftBehindConfirm(
  leftBehind: ReadonlyArray<RunDownloadItem>,
): { title: string; body: string } | undefined {
  if (leftBehind.length === 0) return undefined;
  const names = leftBehind.map((item) => DOWNLOAD_ITEM_NAMES[item]);
  const list =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")}${names.length > 2 ? "," : ""} or ${names.at(-1)}`;
  const [subject, object] =
    names.length === 1 ? ["It is", "it"] : ["They are", "them"];
  return {
    title: "Leave without your downloads?",
    body:
      `You have not downloaded ${list}. ${subject} kept only on this page, ` +
      `and leaving the page discards ${object}. Download ${object} first, ` +
      `or leave without ${object}.`,
  };
}

/** What the record holds, and where to check it with its keys. The link opens a
 * new tab: navigating this page away would discard a one-off run's only copy of
 * its downloads. `describeContents` is false where no record beside the note
 * holds the terms. */
export function RecordPurposeNote({
  describeContents = true,
}: {
  describeContents?: boolean;
}) {
  return (
    <p className={styles.small}>
      {describeContents ? `${RECORD_CONTENTS_NOTE} Check it` : "Check a record"}{" "}
      on the{" "}
      <Link to="/verify" target="_blank" rel="noreferrer">
        Verify page
        <NewTabNote />
      </Link>{" "}
      with the keys.
    </p>
  );
}

/**
 * The marker a line break inside a message's own value arrives as, read off the
 * treatment that writes it rather than restated: a value composed onto a cause
 * link has its control characters replaced where it is composed, so its breaks
 * reach this sink as printable text (docs/spec/DISPLAY_ESCAPE.md, "Display
 * sanitization escape format").
 */
const VALUE_LINE_BREAK_MARKER = replaceControlCharactersForDisplay("\n");

/**
 * Lay a failure's text out on the lines its values were written on: a break in
 * front of each {@link VALUE_LINE_BREAK_MARKER}, so a diagnosis a CLI child
 * wrote over several lines is read over several lines instead of as one wrapped
 * line of markers. Both places a failure's text renders go through it --
 * {@link FailureMessage} and the reported-cause block of {@link FailureBody} --
 * because which of the two holds the relayed chain depends on whether the
 * category states copy of its own in front of it (`failureFor` in
 * `./runFailure`), and the tail reaches the operator either way.
 *
 * Layout and nothing else: the marker stays in the text at the head of the line
 * it opens, so a line a value's own break started is told from a cause-link
 * boundary, which opens on the renderer's `caused by: ` text. That distinction
 * holds on the CAUSE-CHAIN path, whose text is escaped upstream
 * (`sanitizedFailureMessage` in `./runFailure`) and so arrives with a
 * value's breaks as markers alone; the column-name refusal path
 * (`JobIntentColumnNameError` -> `consoleJobColumnRefusalAlert`) states the
 * operator's own header bytes, which are bounded and bidi-isolated but not
 * control-escaped.
 */
export function layOutValueLineBreaks(text: string): string {
  return text.replaceAll(
    VALUE_LINE_BREAK_MARKER,
    `\n${VALUE_LINE_BREAK_MARKER}`,
  );
}

/**
 * The sink a {@link RunFailure} message is shown through. The seat composes
 * the message as a cause chain relying on `pre-line` to turn the error
 * renderer's newline (`sanitizedFailureMessage` in `./runFailure`)
 * into a line break, and the breaks {@link layOutValueLineBreaks} inserts with
 * it. {@link FailureAlert} and the strand-recovery panel
 * ({@link ../console/RecoveredExchangePanel}) reach it through
 * {@link FailureBody} rather than styling their own span, keeping the layout
 * `test/browser/failureMessageLayout.test.ts` measures to one component.
 */
export function FailureMessage({ message }: { message: string }) {
  return (
    <span style={{ whiteSpace: "pre-line" }}>
      {layOutValueLineBreaks(message)}
    </span>
  );
}

/** The label over a failure's reported cause. It names where the text came from
 * rather than what it says, which is the whole of what this application can
 * state about words it did not write. */
export const REPORTED_CAUSE_LABEL = "Reported by the exchange";

/**
 * The sink a failure's reported cause is shown through: the block of its own
 * under {@link REPORTED_CAUSE_LABEL} that separates the exchange's words from
 * this application's. The label is DOM text ahead of the report rather than an
 * accessible name, and the report is set in the mono face this design reserves
 * for data and protocol state (docs/notes/reported-failure-cause.md).
 *
 * The report is a rendered cause chain as a message can be, so it goes through
 * {@link layOutValueLineBreaks} too; its own rule sets the `pre-line` those
 * breaks need (`.reportedCauseText` in `../styles/app.module.css`). Every seat
 * reaches it through {@link FailureBody} rather than inlining the report in a
 * span of its own, which `scripts/check-run-failure-sink.mjs` holds.
 */
export function FailureReportedCause({
  reportedCause,
}: {
  reportedCause: string;
}) {
  return (
    <div className={styles.reportedCause}>
      <p className={styles.reportedCauseLabel}>{REPORTED_CAUSE_LABEL}</p>
      <p className={`${styles.mono} ${styles.reportedCauseText}`}>
        {layOutValueLineBreaks(reportedCause)}
      </p>
    </div>
  );
}

/**
 * The operator-facing text of a failed run, whichever seat classified it. The
 * two seats classify into types of their own -- `RunFailure` in
 * `./runFailure`, `ManagedRunFailure` in
 * `../recurring/managedRunLaunchModel`, each with the recovery its own surface
 * offers -- and satisfy this shape, so the two voices are separated by one
 * component on both rather than by a copy of it on each.
 */
export interface FailureText {
  /** This application's own words about the failure. */
  message: string;
  /** What the exchange itself reported, escaped for display; absent where the
   * seat has nothing to attribute to the exchange. */
  reportedCause?: string;
}

/**
 * A failure's body: this application's own message, and -- where the failure has
 * one -- the cause the exchange reported, under its own label. Every failure
 * surface renders through here, which keeps the separation of the two voices to
 * one component.
 */
export function FailureBody({ failure }: { failure: FailureText }) {
  return (
    <>
      <FailureMessage message={failure.message} />
      {failure.reportedCause !== undefined && (
        <FailureReportedCause reportedCause={failure.reportedCause} />
      )}
    </>
  );
}

/**
 * The failure alert block: the alert takes focus when it appears (so the
 * message is read before anything else) and states the category's message.
 * Whatever recovery the section supplies as its children stands below the
 * box: inside it, it would be read as part of the box's description.
 * The focus-on-appear effect is here so every seat's failure alert behaves the
 * same without each re-implementing it.
 */
export function FailureAlert({
  failure,
  underStoppedHeading = false,
  children,
}: {
  failure: RunFailure;
  /** Whether the heading above says the exchange stopped, so a title that says
   * only that is spoken and not shown. */
  underStoppedHeading?: boolean;
  children?: ReactNode;
}) {
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    alertRef.current?.focus();
  }, []);
  const titleShown =
    !underStoppedHeading || failure.title !== GENERIC_FAILURE_TITLE;
  return (
    <Box className={styles.wrapLongText} mb="md">
      <FocusedAlert
        color="error"
        icon={<IconAlertCircle aria-hidden />}
        {...(titleShown
          ? { title: failure.title }
          : { "aria-label": failure.title })}
        ref={alertRef}
        classNames={{ body: styles.wrapLongText }}
        mb="md"
        data-testid="run-failure"
      >
        <FailureBody failure={failure} />
      </FocusedAlert>
      {children}
    </Box>
  );
}

/** The title the untaken-record confirm heads with. It names what is about to be
 * lost rather than the recovery being taken, because the recovery is what the
 * operator already pressed and the record is the news. */
export const UNTAKEN_RECORD_CONFIRM_TITLE = "Leave the exchange record behind?";

/**
 * What the untaken-record confirm says. The record of a disclosure that
 * already happened is on the console, and the recovery the operator
 * pressed removes the run's folder with it. Stated as the irreversible
 * removal it is, and pointed at the download standing on the same screen.
 */
export const UNTAKEN_RECORD_CONFIRM_BODY =
  "This run disclosed your data before it stopped, and this console holds its " +
  "record of that disclosure. If you continue, this console deletes the run " +
  "and the record, and neither party can recreate the record. Download it " +
  "from the exchange-record panel on this page first if you need the " +
  "accounting entry.";

/** {@link UNTAKEN_RECORD_CONFIRM_BODY} for a run that finished. */
export const FINISHED_RECORD_CONFIRM_BODY =
  "This run finished, and this console holds its exchange record. If you " +
  "continue, this console deletes the run and the record, and neither party " +
  "can recreate the record. Download it from the exchange-record panel on " +
  "this page first if you need the accounting entry.";

/** The title the confirm heads with over a record the console holds and
 * cannot read. It names the file rather than the record's contents, which
 * is the part that is established. */
export const UNDESCRIBABLE_RECORD_CONFIRM_TITLE =
  "Leave the unreadable exchange record behind?";

/**
 * What that confirm says. The console offers no download for such a file,
 * so the confirm cannot point at the panel's own download as the
 * untaken-record one does; it points at the file where it sits instead. It
 * claims only the file's presence, not what the record states, since that
 * is precisely what could not be read.
 */
export const UNDESCRIBABLE_RECORD_CONFIRM_BODY =
  "This console holds a file for this run that it cannot read as an exchange " +
  "record, so this page cannot say what it records or offer it for download. " +
  "If you continue, this console deletes the run and that file, and neither " +
  "party can recreate the file. Copy it out of this run's folder inside your " +
  "working folder first if you need the accounting entry.";

/** The title the confirm heads with when the ask never answered. It asks about a
 * record it cannot say is there, because that is all an unanswered ask
 * established -- the alternative is a title that asserts one. */
export const UNKNOWN_RECORD_CONFIRM_TITLE =
  "Leave a possible exchange record behind?";

/**
 * What that confirm says. It names the silence rather than the record: the
 * ask ended without the console ever saying whether this run wrote one, so
 * the operator is deciding whether to remove a run that may hold the record
 * of a disclosure. Pointed at the one thing that turns the unknown back
 * into an answer, matching the standing notice on the record panel itself
 * ({@link ./RecordDownload}).
 */
export const UNKNOWN_RECORD_CONFIRM_BODY =
  "This console stopped answering whether this run wrote a disclosure " +
  "record. If you continue, this console deletes the run and anything it " +
  "wrote, including the signed receipt and the exchange record, which " +
  "neither party can recreate once the files are removed. Reload this page " +
  "to check first if you need the accounting entry.";

/**
 * What that confirm says while the ask is still running. Same unknown, different
 * reason for it and a different way out: nothing has stopped answering yet, and
 * the answer is coming to this page on its own, so it points at waiting rather
 * than at a reload that would start the asking over.
 */
export const PENDING_RECORD_CONFIRM_BODY =
  "This console has not yet answered whether this run wrote a disclosure " +
  "record. If you continue, this console deletes the run and anything it " +
  "wrote, including the signed receipt and the exchange record, which " +
  "neither party can recreate once the files are removed. Wait for the " +
  "answer first if you need the accounting entry.";

/** The title the confirm heads with once the ask has landed on the
 * console's own denial while the dialog is open. The record is settled and
 * there is none, so the question is only about the recovery the operator
 * already pressed. */
const NO_RECORD_CONFIRM_TITLE = "Remove this run and its files?";

/**
 * What that confirm says. It is the copy for a dialog the operator opened over an
 * unresolved ask that has since answered: the answer is stated, the interruption
 * is closed out rather than vanishing under the reader, and the removal is still
 * named for what it is.
 */
export const NO_RECORD_CONFIRM_BODY =
  "This console holds no exchange record for this run, so no record is lost. " +
  "If you continue, this console deletes the run and its files, and this " +
  "cannot be undone.";

/** The heading and body of one untaken-record confirm. */
export interface UntakenRecordConfirm {
  title: string;
  body: string;
}

/**
 * The confirm a control that discards the run owes in this record-ask
 * state, or undefined where it owes none and can act straight through.
 *
 * Only the console's own `none` -- and a seat with no ask at all -- skip
 * the confirm: `none` is the one definitive answer that the run wrote no
 * record, so discarding costs nothing unseen. Every other state confirms,
 * because a run that got this far may owe a record and the discard cannot
 * be undone. `finished` is a run that completed, whose record is not of a
 * disclosure cut short.
 */
export function untakenRecordConfirm(
  offer: JobExchangeRecordOfferState | undefined,
  finished = false,
): UntakenRecordConfirm | undefined {
  if (offer?.kind === "available")
    return {
      title: UNTAKEN_RECORD_CONFIRM_TITLE,
      body: finished
        ? FINISHED_RECORD_CONFIRM_BODY
        : UNTAKEN_RECORD_CONFIRM_BODY,
    };
  if (offer?.kind === "undescribable")
    return {
      title: UNDESCRIBABLE_RECORD_CONFIRM_TITLE,
      body: UNDESCRIBABLE_RECORD_CONFIRM_BODY,
    };
  if (offer?.kind === "unanswered")
    return {
      title: UNKNOWN_RECORD_CONFIRM_TITLE,
      body: UNKNOWN_RECORD_CONFIRM_BODY,
    };
  if (offer?.kind === "asking")
    return {
      title: UNKNOWN_RECORD_CONFIRM_TITLE,
      body: PENDING_RECORD_CONFIRM_BODY,
    };
  return undefined;
}

/**
 * The one recovery either seat offers when the fix for a browser SFTP run's
 * failure is in this party's SFTP connection (`RunFailure.changeSftpConnection`):
 * back to the step where that connection is set.
 */
export const CHANGE_SFTP_CONNECTION_LABEL = "Change SFTP connection";

/** Around a recovery, which stands beside or under another. */
const RECOVERY_SPACING = { mt: "sm", mr: "xs" } as const;

/**
 * One recovery a failure surface offers -- Try again, Start over, Back to
 * your columns -- with the confirm the console's discard hazard calls for.
 *
 * Every recovery here discards the console's exchange for this run, unless
 * the console no longer has it: the run's folder is DELETEd to free the
 * single slot, which is irreversible.
 * It acts straight through except where the run may have left an exchange
 * record standing untaken ({@link untakenRecordConfirm}), which it confirms
 * first, since that record cannot be recreated.
 *
 * `to` marks a recovery that navigates away rather than re-running in
 * place; the confirmed and unconfirmed forms land in the same place either
 * way. The confirming form is marked `data-asks-first`, since the two forms
 * share a label. It is not an `aria-haspopup`: a screen reader then says "pop
 * up button" of what is a plain Try again to its reader.
 *
 * An open confirm outlives the state that opened it: if the record-offer
 * ask answers while the dialog is open, the dialog stays mounted and shows
 * the answer that arrived rather than closing under the operator.
 */
export function FailureRecoveryButton({
  label,
  onAct,
  busy,
  heldReason,
  to,
  recordConfirm,
  confirmNote,
  folder,
}: {
  label: string;
  /** Fires once the operator has committed to the recovery -- immediately when
   * nothing is at risk, or from the confirm when something is. */
  onAct: () => void;
  /** Whether the recovery is under way, for one that acts in place and can
   * leave this seat as it is. */
  busy?: boolean;
  /** Why the recovery cannot be chosen yet, shown beside it. */
  heldReason?: string | undefined;
  /** The route the recovery navigates to, for a recovery that leaves this seat.
   * Omitted for one that acts in place. */
  to?: "/quick";
  /** The confirm this run's record offer calls for, or undefined where the
   * recovery destroys no record the seat can name or suspect. */
  recordConfirm: UntakenRecordConfirm | undefined;
  /** What the confirm adds where the recovery may yet leave the run. */
  confirmNote?: string;
  /** The run's folder and the files in it the recovery deletes, named in the
   * confirm when it shows; undefined where the console did not say. */
  folder?: DiscardFolder;
}) {
  const [confirming, setConfirming] = useState(false);
  const heldReasonId = useId();
  const hold =
    heldReason === undefined
      ? {}
      : { disabled: true, "aria-describedby": heldReasonId };
  const heldLine = heldReason !== undefined && (
    <p id={heldReasonId}>{heldReason}</p>
  );
  // A closing dialog cannot give the focus back to a button that is disabled
  // while it works, so the button takes it first.
  const opener = useRef<HTMLButtonElement>(null);
  const busyButton = busy !== undefined && (
    <BusyButton
      ref={opener}
      {...hold}
      color="error"
      variant="light"
      className={styles.wrapLabel}
      {...RECOVERY_SPACING}
      busy={busy}
      data-asks-first={recordConfirm === undefined ? undefined : true}
      onClick={recordConfirm === undefined ? onAct : () => setConfirming(true)}
    >
      {label}
    </BusyButton>
  );
  const commit = (spacing: typeof RECOVERY_SPACING | undefined) =>
    to === undefined || heldReason !== undefined ? (
      <Button
        {...hold}
        color="error"
        variant="light"
        className={styles.wrapLabel}
        {...spacing}
        onClick={() => {
          setConfirming(false);
          opener.current?.focus();
          onAct();
        }}
      >
        {label}
      </Button>
    ) : (
      <Button
        component={Link}
        to={to}
        color="error"
        variant="light"
        className={styles.wrapLabel}
        {...spacing}
        onClick={() => onAct()}
      >
        {label}
      </Button>
    );
  if (recordConfirm === undefined && !confirming)
    return (
      <>
        {busyButton || commit(RECOVERY_SPACING)}
        {heldLine}
      </>
    );
  // The dialog is open and the ask it was opened over has since answered that
  // there is no record: it closes out the interruption on that answer instead of
  // unmounting under the operator.
  const confirm = recordConfirm ?? {
    title: NO_RECORD_CONFIRM_TITLE,
    body: NO_RECORD_CONFIRM_BODY,
  };
  return (
    <>
      {busyButton || (
        <Button
          {...hold}
          color="error"
          variant="light"
          className={styles.wrapLabel}
          {...RECOVERY_SPACING}
          data-asks-first
          onClick={() => setConfirming(true)}
        >
          {label}
        </Button>
      )}
      {heldLine}
      <QuestionDialog
        opened={confirming}
        onClose={() => setConfirming(false)}
        title={confirm.title}
        says={
          <>
            <p>{confirm.body}</p>
            {confirmNote !== undefined && <p>{confirmNote}</p>}
            {folder !== undefined && <DiscardFolderList folder={folder} />}
            <p>{DISCARD_KEEPS_EXCHANGE_FILES}</p>
          </>
        }
      >
        <Group mt="md">
          <Button variant="default" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          {commit(undefined)}
        </Group>
      </QuestionDialog>
    </>
  );
}

/**
 * What the run-warnings region announces for `count` warnings. It states the
 * count rather than the alert's plural title so each further arrival is a
 * distinct string: a region set to the text it already holds has not changed,
 * and a second identical value is silent.
 */
export function runWarningsAnnouncement(count: number): string {
  if (count === 0) return "";
  return count === 1
    ? "The exchange reported a warning"
    : `The exchange reported ${count} warnings`;
}

/**
 * The run's non-fatal warnings, accumulated in arrival order -- the
 * driver's `onWarning` slot rendered for the operator (e.g. the CLI's
 * cross-party host-key divergence notice, which must reach the console
 * operator). Not a terminal and not dismissible: it stays up through
 * completion or failure so a warning cannot be scrolled away by the run
 * finishing. Messages are sanitized by the owning hook at its display
 * boundary before they reach this prop.
 *
 * The polite region is mounted through every phase of the run and announces
 * the headline alone; the visible Alert holds the messages and takes
 * `role="presentation"` to displace the Alert's live-region default, which
 * would announce each message a second time. Nothing visible renders while no
 * warning has arrived. `spoken` is false once the run is complete, where the
 * completion line says it ({@link completionLine}).
 *
 * `notices` are the driver's `onNotice` lines, the relayed CLI lines it logs at
 * information level (`isRelayedInformationSource`) or, on a run in this
 * browser, the ones its driver states (`onNotice` in `@psi/exchangeDriver`):
 * they show in an information Alert of their own, with no title and the
 * Alert's polite region, so they add nothing to the warning count.
 */
export function RunWarningsAlert({
  warnings,
  notices = [],
  spoken = true,
}: {
  warnings: ReadonlyArray<string>;
  notices?: ReadonlyArray<string>;
  spoken?: boolean;
}) {
  const announcement = useDeferredAnnouncement(
    spoken ? runWarningsAnnouncement(warnings.length) : "",
  );
  return (
    <>
      <VisuallyHidden
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="run-warnings-announcement"
      >
        {announcement}
      </VisuallyHidden>
      {warnings.length > 0 && (
        <Alert
          color="warn"
          icon={<IconAlertTriangle aria-hidden />}
          title={
            warnings.length === 1
              ? "The exchange reported a warning"
              : "The exchange reported warnings"
          }
          role="presentation"
          classNames={{ body: styles.wrapLongText }}
          mb="md"
        >
          {warnings.map((message, index) => (
            // Index keys are stable here: the list is append-only per run and
            // resets only with the whole run.
            <p key={index} style={{ whiteSpace: "pre-line", margin: 0 }}>
              {message}
            </p>
          ))}
        </Alert>
      )}
      {notices.length > 0 && (
        <Alert
          color="info"
          icon={<IconInfoCircle aria-hidden />}
          classNames={{ body: styles.wrapLongText }}
          mb="md"
          data-testid="run-notices"
        >
          {notices.map((message, index) => (
            <p
              key={index}
              style={{
                whiteSpace: "pre-line",
                margin: index === 0 ? 0 : "0.5rem 0 0",
              }}
            >
              {message}
            </p>
          ))}
        </Alert>
      )}
    </>
  );
}

/** The re-attachment notice's lead line, and the whole of what its polite
 * region announces. */
const REATTACHED_RUN_LEAD =
  "You are back on an exchange this console already holds.";

/** The reconnecting notice's lead line, announced the same way. */
const REATTACHING_LEAD =
  "Reconnecting to the exchange this console already holds...";

/** The three states a re-attached run can be in, and the control-neutral
 * recovery heading each shows -- shared with the strand-recovery panel
 * ({@link ../console/RecoveredExchangePanel}) so the copy an operator sees
 * when re-attaching to an exchange the console already holds cannot drift
 * between the two surfaces. */
export type ReattachedRunState = "running" | "finished" | "stopped";

/**
 * The heading a re-attached run shows in place of the fresh-run title. A busy
 * (409) create at start -- a second tab, a navigate-away-and-back, or a job the
 * server created whose recovery record was lost -- means this tab did not open
 * the exchange it is now watching, so the surface names it as an exchange already
 * started from this console rather than a fresh success.
 */
export function recoveredExchangeHeading(state: ReattachedRunState): string {
  return state === "running"
    ? "An exchange started from this console is still running"
    : state === "finished"
      ? "An exchange started from this console has finished"
      : "An exchange started from this console stopped";
}

/**
 * The recovery-style lead a re-attached console run shows under its
 * heading, in place of the fresh-run share framing: it names why the
 * operator is on an exchange they did not just start, and on a
 * still-running re-attachment says what the fresh-run callout would
 * ({@link ServerJobKeepOpen}). It has no live role: {@link ReattachNotice}'s region
 * announces the swap into recovery.
 */
function ReattachedRunNotice({
  state,
  finishingRecord,
}: {
  state: ReattachedRunState;
  finishingRecord: boolean | undefined;
}) {
  return (
    <div className={styles.callout}>
      <p className={styles.calloutLead}>{REATTACHED_RUN_LEAD}</p>
      <p className={styles.small}>
        {state === "finished"
          ? "This exchange was already running here - from another tab or an earlier visit - and has finished. Its results are below."
          : state === "stopped"
            ? "This exchange was already running here - from another tab or an earlier visit - and has stopped."
            : "This exchange was already running here - from another tab or an earlier visit - so you are watching it rather than starting a new one."}
      </p>
      {state === "running" && (
        <p className={styles.small}>
          <ServerJobKeepOpen finishingRecord={finishingRecord} reattached />
        </p>
      )}
    </div>
  );
}

/** The confirm discarding a stopped run owes where it may have left an
 * exchange record, on a screen that offers no download of it. */
export const RECORD_NOT_OFFERED_CONFIRM: UntakenRecordConfirm = {
  title: UNKNOWN_RECORD_CONFIRM_TITLE,
  body:
    "If you continue, this console deletes that run and anything it wrote. An " +
    "exchange record or signed receipt among its files cannot be recreated. " +
    "The start page shows what the run left, so check there first if you " +
    "need them.",
};

/** The heading of a run whose events this page lost. */
export const CONNECTION_LOST_HEADING = "Exchange may still be running";

/** The label of each way on that leads to the start page. */
export const START_PAGE_LABEL = "Go to start page";

/** The way to the start page, which leaves the run on the console. */
export function StartPageLink() {
  return (
    <div>
      <Button component={Link} to="/" variant="default" mt="sm">
        {START_PAGE_LABEL}
      </Button>
    </div>
  );
}

/** Where the files of a run the console no longer has are, where the console
 * says it left any. The next run started here takes the place of the only
 * pointer the start page has to that folder, so the failure names it. */
function LeftRunFolder({ folder }: { folder: DiscardFolder | undefined }) {
  if (folder === undefined) return null;
  return (
    <p>
      Its files are still in the folder <code>{folder.name}</code> in the
      console&apos;s working directory.
    </p>
  );
}

/** Where to find the files of a run started on this screen that the console no
 * longer has: their folder, or the start page where no folder is known. */
export function GoneRunFiles({
  folder,
}: {
  folder: DiscardFolder | undefined;
}) {
  return folder === undefined ? (
    <p>The start page shows any files it left.</p>
  ) : (
    <LeftRunFolder folder={folder} />
  );
}

/**
 * The run column once the run a busy create re-attached it to has failed, the
 * page has lost that run's events, or the console no longer has it: a fixed
 * account, the way to the start page, which leaves the run on the console, and,
 * with `onStartOwn`, the start of the exchange set up on the screen, which
 * discards the run. A run that is gone leaves nothing to go to the start page
 * for but its folder, which is named under the alert.
 */
export function ReattachedRunFailed({
  failure,
  onStartOwn,
  startOwnHeldReason,
  recordConfirm,
  folder,
}: {
  failure: RunFailure;
  /** Undefined where the screen's own exchange cannot be started here. */
  onStartOwn: (() => void) | undefined;
  /** Why it cannot be started yet. */
  startOwnHeldReason?: string | undefined;
  recordConfirm: UntakenRecordConfirm | undefined;
  folder: DiscardFolder | undefined;
}) {
  const gone = failure.runGone === true;
  const startOwnHeldReasonId = useId();
  return (
    <>
      <h1 tabIndex={-1}>This console already held another exchange</h1>
      <FailureAlert failure={failure}>
        {gone && <LeftRunFolder folder={folder} />}
        {(!gone || onStartOwn === undefined) && <StartPageLink />}
        {onStartOwn !== undefined &&
          (gone ? (
            <>
              <Button
                className={styles.wrapLabel}
                mt="sm"
                disabled={startOwnHeldReason !== undefined}
                aria-describedby={
                  startOwnHeldReason === undefined
                    ? undefined
                    : startOwnHeldReasonId
                }
                onClick={onStartOwn}
              >
                Start the exchange you set up here
              </Button>
              {startOwnHeldReason !== undefined && (
                <p id={startOwnHeldReasonId}>{startOwnHeldReason}</p>
              )}
            </>
          ) : (
            <FailureRecoveryButton
              label="Discard this run and start the one you set up here"
              onAct={onStartOwn}
              heldReason={startOwnHeldReason}
              recordConfirm={recordConfirm && RECORD_NOT_OFFERED_CONFIRM}
              folder={folder}
            />
          ))}
      </FailureAlert>
    </>
  );
}

/** The heading a re-attached run shows during the brief reconnecting
 * interim, in place of the fresh-run title, so the surface never reads
 * "Your invitation is ready" while it is actually re-attaching to an
 * exchange the console already holds. */
export const RECONNECTING_HEADING = "Reconnecting to your exchange";

/**
 * The interim notice shown the moment a busy (409) create is detected,
 * before the liveness probe resolves: it stands in for the fresh-run share
 * block (which is suppressed the same instant, so it never flashes). It
 * gives way to the full recovery view on a live probe, or to the run's alert
 * when no live exchange is found. It has no live role:
 * {@link ReattachNotice}'s region announces the reconnection.
 */
function ReattachingNotice() {
  return (
    <div className={styles.callout}>
      <p className={styles.calloutLead}>{REATTACHING_LEAD}</p>
      <p className={styles.small}>
        This console already holds an exchange. Reconnecting so you can watch it
        here.
      </p>
    </div>
  );
}

/**
 * The re-attachment notice for the state a console run column is in, and the
 * polite region that announces it. The region is mounted in every phase --
 * including the ordinary fresh run, where it holds nothing -- so a
 * re-attachment reaches an assistive technology as a change to a region it is
 * already observing rather than as a freshly inserted node. The notices
 * themselves have no live role, so what is announced is the lead line alone;
 * their bodies stay in reading order.
 */
export function ReattachNotice({
  reattaching,
  reattachedRun,
  state,
  finishingRecord,
}: {
  reattaching: boolean;
  reattachedRun: boolean;
  state: ReattachedRunState;
  /** Whether the run followed is stopped and saving its record. */
  finishingRecord?: boolean | undefined;
}) {
  const announcement = useDeferredAnnouncement(
    reattachedRun ? REATTACHED_RUN_LEAD : reattaching ? REATTACHING_LEAD : "",
  );
  return (
    <>
      <VisuallyHidden
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="reattach-announcement"
      >
        {announcement}
      </VisuallyHidden>
      {reattachedRun && (
        <ReattachedRunNotice state={state} finishingRecord={finishingRecord} />
      )}
      {reattaching && !reattachedRun && <ReattachingNotice />}
    </>
  );
}

/** The workfoot link out to a fresh exchange, shown at completion and after
 * an output failure (whose exchange already succeeded). `onNavigate` fires
 * as the operator leaves for a new exchange -- the console seat passes its
 * `abandonRun` here so a settled server-job exchange is discarded
 * (cancel-if-needed + DELETE), freeing the console's single slot for the
 * next one; the browser seat leaves it unset. It does not block the
 * navigation.
 *
 * On a server-job completion the result/record/keys exist only as console
 * endpoint hrefs, with no browser blob, so the discard is an irreversible
 * removal of data the operator may not have downloaded, and its seat always
 * passes a `leaveConfirm`. A browser run keeps its files only in this page, so
 * its seat passes one naming the files not yet downloaded
 * ({@link leftBehindConfirm}), and nothing once every one is. */
export function AnotherExchangeFoot({
  onNavigate,
  leaveConfirm,
  folder,
}: {
  onNavigate?: () => void;
  /** The confirm shown before leaving; undefined where leaving loses
   * nothing. */
  leaveConfirm?: { title: string; body: string };
  /** The run's folder and the files in it leaving deletes, named in the
   * confirm; undefined where the console did not say. */
  folder?: DiscardFolder;
}) {
  const [confirming, setConfirming] = useState(false);
  if (leaveConfirm === undefined)
    return (
      <div className={styles.workFoot}>
        <Button
          component={Link}
          to="/quick"
          variant="default"
          onClick={() => onNavigate?.()}
        >
          Set up another exchange
        </Button>
      </div>
    );
  return (
    <div className={styles.workFoot}>
      <Button
        variant="default"
        aria-haspopup="dialog"
        onClick={() => setConfirming(true)}
      >
        Set up another exchange
      </Button>
      <QuestionDialog
        opened={confirming}
        onClose={() => setConfirming(false)}
        title={leaveConfirm.title}
        says={
          <>
            <p>{leaveConfirm.body}</p>
            {folder !== undefined && <DiscardFolderList folder={folder} />}
          </>
        }
      >
        <Group mt="md">
          <Button variant="default" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
          <Button
            component={Link}
            to="/quick"
            color="error"
            variant="light"
            onClick={() => onNavigate?.()}
          >
            Set up another exchange
          </Button>
        </Group>
      </QuestionDialog>
    </div>
  );
}

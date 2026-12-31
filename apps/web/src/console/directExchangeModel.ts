import {
  DEFAULT_PRECISION_FLOOR_SELECTION,
  getDefaultLinkageTerms,
  precisionFloorSelectionStatement,
} from "@alcove/standardization/builtInLinkageTerms";
import {
  assessLinkageSatisfiability,
  decideLinkageTermsVerdict,
} from "@alcove/standardization/linkageSatisfiability";
import {
  heldBackColumnNames,
  withCommonIdAsRowLabel,
} from "@alcove/standardization/standardization";
import {
  inferMetadata,
  inferredRecordIdentifierStatement,
  overlongDisclosedColumnPositions,
} from "@alcove/linkage-terms/metadata";
import { UsageError } from "@alcove/errors/errors";
import { assertBothSidedDeduplicateImplemented } from "@alcove/linkage-terms/linkageTermsPolicy";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { heldByCard } from "@psi/firstProblemNamed";
import { payloadSendForMetadata } from "@psi/metadataEditing";

import { linkageRefusalFor } from "@psi/linkageRefusal";

import {
  emptyColumnPositions,
  sanitizedColumnsAlert,
  unnameableColumnsAlert,
} from "@psi/columnNames";

import { unlinkableFileAlert } from "@components/UnlinkableFileAlert";

import type {
  LinkageStrategy,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";

import type { AlertContent } from "@components/csvIntake";
import type { LinkageRefusal } from "@psi/linkageRefusal";
import type { ProfiledJobInput } from "@psi/jobClient/workInputClient";

/**
 * The pure model behind the "Direct exchange" console: the symmetric spine's
 * steps, the agreed-server step's continue gate, and the browser-side terms
 * preview the confirm screen renders. No React, no I/O -- the tested boundary for
 * "the previewed terms match what the CLI infers from the same columns" and for
 * which unresolved surface the step names.
 */

/** The transport a direct exchange runs over. SFTP composes its connection from
 * the console's effective authored server (`PUT /api/jobs/sftp`); filedrop from
 * the operator-configured rendezvous mount. No WebRTC arm, mirroring the CLI's
 * zero-setup channels. */
export type DirectTransport = "sftp" | "filedrop";

/** The four steps of the direct-exchange spine: choose the mounted input, author
 * the agreed server, confirm the inferred terms and affirm the trust model, then
 * run. Symmetric -- both parties walk the same steps against their own file. */
export type DirectStep = "file" | "server" | "confirm" | "run";

/** The step labels the top-bar stepper shows. */
export const DIRECT_STEP_LABELS: Record<DirectStep, string> = {
  file: "Your file",
  server: "Agreed server",
  confirm: "Confirm & start",
  run: "Results",
};

/** The spine order the stepper walks. */
export const DIRECT_STEP_ORDER: ReadonlyArray<DirectStep> = [
  "file",
  "server",
  "confirm",
  "run",
];

/**
 * The identity the preview stands the operator's label in for. The preview is
 * memoized on the committed file rather than rebuilt per keystroke, so it does
 * not read the identity field at all. That costs nothing: the preview is never
 * displayed with an identity -- the confirm screen's self-terms ("proposing")
 * framing does not show the identity string -- and a run that leaves the field
 * blank sends no identity rather than a stand-in.
 */
export const DEFAULT_PREVIEW_IDENTITY = "you";

/** The strategy a direct run uses until the operator chooses otherwise: the
 * CLI's own default, which a zero-setup command selects by including no
 * `--linkage-strategy` at all. */
export const DIRECT_LINKAGE_STRATEGY_DEFAULT: LinkageStrategy = "cascade";

/**
 * What the confirm screen states beside the strategy choice. A zero-setup
 * exchange has each party infer terms from its own file rather than one party
 * authoring them for both, and the strategy is a mandatory-consistency term, so
 * the two parties must select the same value or the exchange aborts -- the same
 * thing `docs/CLI.md` says of `--linkage-strategy` on the zero-setup command.
 */
export const DIRECT_LINKAGE_STRATEGY_AGREEMENT_NOTICE =
  "You and your partner must choose the same option. Each of you reads terms " +
  "from your own file here, so a mismatch stops the exchange before any " +
  "records are compared.";

/**
 * The strategy field a zero-setup intent holds for the operator's choice.
 * Only a non-default choice is emitted, matching every other zero-setup flag
 * (see `zeroSetupOptionsArgv`): a zero-setup run loads no configuration file
 * for a flag to override, so `--linkage-strategy=cascade` and no flag select
 * the same strategy, and the graduated command line stays the shortest one
 * that runs what was prototyped.
 */
export function directLinkageStrategyIntentFields(strategy: LinkageStrategy): {
  linkageStrategy?: LinkageStrategy;
} {
  return strategy === DIRECT_LINKAGE_STRATEGY_DEFAULT
    ? {}
    : { linkageStrategy: strategy };
}

/** This party's own side of the matching cardinality until the operator chooses
 * otherwise: the value a zero-setup run applies with no `--deduplicate` at all,
 * and the one an accepting party derives with no control (`deriveAcceptedLinkageTerms`). */
export const DIRECT_DEDUPLICATE_DEFAULT = false;

/**
 * What the confirm screen states beside the deduplicate control, where the
 * strategy above it states the agreement it needs. A direct exchange has no
 * invitation declaring either party's value, so the two values need not agree
 * and neither run reads the other's: the pair is settled when the exchange
 * runs, which is also when it is refused if no strategy matches it.
 */
export const DIRECT_DEDUPLICATE_SIDE_NOTICE =
  "Your partner sets its own side on its own run. The two of you need not " +
  "choose alike, and neither reads the other's choice until the exchange " +
  "runs.";

/**
 * What the confirm screen states of which columns a direct exchange sends:
 * none whose name the library's inference recognizes, and every other one. The
 * full rule is in the spec, not here. {@link directRecognizedColumnsNotice}
 * adds the file's own.
 */
export const DIRECT_RECOGNIZED_COLUMNS_NOTICE =
  "This run never sends a column whose name Alcove recognizes, " +
  "such as name, address, ssn, phone, id, or case_number. Every other column " +
  "is sent for each matched record.";

/** {@link DIRECT_RECOGNIZED_COLUMNS_NOTICE}, then the columns of this file the
 * run holds back, the ones the CLI's display before the run lists, and how to
 * send one. */
export function directRecognizedColumnsNotice({
  linkageTerms,
  metadata,
}: Pick<DirectTermsPreview, "linkageTerms" | "metadata">): string {
  const heldBack = heldBackColumnNames(
    metadata,
    metadata.map(({ name }) => name),
    linkageTerms,
    undefined,
  );
  if (heldBack.length === 0) return DIRECT_RECOGNIZED_COLUMNS_NOTICE;
  return (
    `${DIRECT_RECOGNIZED_COLUMNS_NOTICE} Held back from your file: ` +
    `${heldBack.map((name) => redactAndSanitizeForDisplay(name)).join(", ")}. ` +
    "To send one anyway, rename it to a name Alcove does not recognize, or " +
    "use an invitation."
  );
}

/** The rules a quick exchange runs, worded as the CLI's display before the run
 * words them. */
export const DIRECT_RULE_SELECTION_NOTICE = `Rules selected: ${precisionFloorSelectionStatement(
  DEFAULT_PRECISION_FLOOR_SELECTION,
)}.`;

/** The column a quick exchange on `metadata` indexes its records by, worded as
 * the CLI's display before the run words it. `metadata` is the preview's
 * inferred metadata ({@link previewInferredTerms}). */
export function directRecordIdentifierNotice(metadata: Metadata): string {
  return `Record identifier: ${inferredRecordIdentifierStatement(metadata)}.`;
}

/** What the quick exchange's confirm step tells the reader of a key marked
 * less certain to do to leave such keys out: a quick exchange writes every
 * built-in key the file supplies, and only an invitation chooses among them. */
export const DIRECT_LESS_CERTAIN_REMEDY =
  "A quick exchange always uses these keys. To leave them out, create an " +
  "invitation instead and turn them off on Customize > Matching keys.";

/**
 * The deduplicate field a zero-setup intent holds for the operator's choice,
 * emitted only for a non-default one for the reason
 * {@link directLinkageStrategyIntentFields} states: the CLI flag defaults to
 * off and a zero-setup run loads no configuration file for it to override, so
 * the graduated command line stays the shortest one that runs what was
 * prototyped.
 */
export function directDeduplicateIntentFields(deduplicate: boolean): {
  deduplicate?: boolean;
} {
  return deduplicate === DIRECT_DEDUPLICATE_DEFAULT ? {} : { deduplicate };
}

/**
 * What the run refuses if the PARTNER also declares `deduplicate` against
 * these terms, or `undefined` when the pair runs whatever the partner sets.
 *
 * The direct spine cannot read the partner's value: each party declares its
 * own on its own run, and there is no invitation between them. So this states
 * a consequence rather than gating the run the way the accept seat's
 * `acceptorDeduplicateRefusal` does, where the invitation declares the
 * partner's side and the pair is settled. What it can state exactly is the
 * pair BOTH sides declaring the term resolves to, read from
 * `assertBothSidedDeduplicateImplemented`, which the screen's own title
 * names -- the notice is that refusal alone, not a totalizing one.
 * Both shipped linkage strategies pair the agreed `(true, true)` one, so
 * nothing an operator can author here earns the notice; the library's own
 * message names the strategy to move to and the one-sided pair to fall back to
 * for a strategy that pairs none.
 *
 * Returns that refusal rather than throwing it: the confirm screen reads this
 * in its render body, where a throw takes the whole route to its error
 * boundary instead of the notice the operator can act on. Anything else the
 * assert can raise is left to throw, being a fault rather than a combination
 * the operator chose.
 */
export function directBothSidedDeduplicateNotice(
  linkageTerms: LinkageTerms,
): string | undefined {
  try {
    assertBothSidedDeduplicateImplemented(linkageTerms, linkageTerms);
    return undefined;
  } catch (error) {
    if (error instanceof UsageError) return error.message;
    throw error;
  }
}

/** What the agreed-server step is waiting on, by the reading order of the screen
 * itself: the transport at the top, then the two authoring cards below it, then
 * the retain-mode precondition stated just above the button. */
export interface DirectServerGates {
  transport: DirectTransport;
  /** Whether the chosen transport is usable: an authored SFTP connection, or a
   * mounted shared folder. */
  transportReady: boolean;
  /** Why the console cannot use the shared folders it has, in its own words. */
  sharedFolderProblem?: string;
  /** What the file-handling card holds that a run refuses. */
  exchangeFilesProblems: ReadonlyArray<string>;
  /** What the connection-tuning card holds that a run refuses.
   * Separate from {@link exchangeFilesProblems} because the two are separate
   * cards, and the sentence below names the one to open. */
  connectionTuningProblems: ReadonlyArray<string>;
  /** What the diagnostics-and-recovery card waits for, an unconfirmed sweep. A
   * third separate card, gated separately for the same reason. */
  runDiagnosticsProblems: ReadonlyArray<string>;
  /** Whether this console's two shared folders and the retain choice disagree
   * over the split-directory precondition. The remedy is stated in full by the step's own
   * alert, so the gate holds the state rather than a second copy of it. */
  splitDirectoryBlocked: boolean;
}

/**
 * Why the agreed-server step cannot be left yet, as the sentence shown beside
 * the disabled Continue button -- `undefined` exactly when nothing blocks,
 * which is what the step enables on. The gate and the explanation are ONE
 * derivation, so a state that disables the button while saying nothing is
 * unrepresentable. The chain follows the step's own reading order, sending
 * the operator to the first unresolved surface, and each sentence names the
 * card to open (both authoring cards are collapsed disclosures whose problem
 * notice is invisible until opened).
 */
export function directServerBlockedReason(
  gates: DirectServerGates,
): string | undefined {
  if (!gates.transportReady)
    return gates.transport === "sftp"
      ? "Set up the SFTP connection above to continue."
      : (gates.sharedFolderProblem ??
          "Mount a shared folder on this console, or choose SFTP, to continue.");
  const heldOn =
    heldByCard(
      gates.exchangeFilesProblems,
      "Resolve the file-handling settings above to continue.",
    ) ??
    heldByCard(
      gates.connectionTuningProblems,
      "Resolve the connection-tuning settings above to continue.",
    ) ??
    heldByCard(
      gates.runDiagnosticsProblems,
      "Resolve the diagnostics-and-recovery settings above to continue.",
    );
  if (heldOn !== undefined) return heldOn;
  if (gates.splitDirectoryBlocked)
    return 'Turn on "Keep every exchange file" above to continue.';
  return undefined;
}

/** The browser-side preview of the terms this file is EXPECTED to produce at run
 * time, computed from its columns exactly as the CLI's zero-setup command does
 * (`inferMetadata` -> `getDefaultLinkageTerms`), plus the linkage-terms refusal,
 * if any. Read-only display
 * -- the CLI re-infers over the real file at run time, and a file edited between
 * preview and run desyncs, caught by the runtime two-party terms check. */
interface DirectTermsPreview {
  /** The inferred linkage terms, with `payload.send` authored from the disclosed
   * columns so the terms display accurately reflects what leaves the machine (the
   * default terms hold no payload block; disclosure rides the metadata at run
   * time). */
  linkageTerms: LinkageTerms;
  /** The inferred column metadata the terms derive from. */
  metadata: Metadata;
  /** The 1-based positions of the disclosed columns whose name is too long to
   * hold ({@link overlongDisclosedColumnPositions}); non-empty means the run
   * would be refused at prepare time, so the confirm screen refuses it here
   * instead. This spine has no disclosure control -- the inferred metadata sends
   * every column it does not recognize -- so the remedy is a shorter header. */
  overlongDisclosedColumns: Array<number>;
  /** Why this file cannot be run under the previewed terms, or `undefined` when it
   * can. Derived from the same verdict the run boundary enforces, over the very
   * terms shown above, so the screen refuses exactly the files the run would. */
  refusal?: LinkageRefusal;
}

/**
 * Compute the direct-exchange terms preview from the input file's columns.
 * Mirrors the CLI's zero-setup inference (`prepareForExchange` in the `direct`
 * inference mode) so the preview matches what actually runs; `payload.send`
 * is authored from the inferred metadata's disclosed set, so the "columns
 * sent" display is accurate rather than empty. The operator's selected
 * `linkageStrategy` and `deduplicate` are applied over the inferred terms,
 * mirroring how the CLI applies `--linkage-strategy` and `--deduplicate` over
 * `prepareForExchange`'s terms.
 *
 * The refusal grades the PREVIEWED terms with the inferred metadata and no
 * authored standardization -- the same inputs `prepareForExchange` grades --
 * so the screen refuses exactly what the run would; when narrowing leaves no
 * key, the unsatisfied set is assessed against the FULL default terms
 * instead. `inferMetadata` throws on an empty column name, so callers pass
 * only named columns (the picker's commit refuses a blank header first).
 */
export function previewInferredTerms(
  columns: Array<string>,
  identity: string,
  linkageStrategy: LinkageStrategy,
  deduplicate: boolean,
): DirectTermsPreview {
  // Preview over columns the file step already committed: it read the header,
  // holds the sanitized positions, and refuses an empty name before this runs.
  const inferred = inferMetadata(columns, [], { mode: "direct" });
  const linkageTerms = {
    ...getDefaultLinkageTerms(identity, inferred),
    linkageStrategy,
    deduplicate,
  };
  const metadata = withCommonIdAsRowLabel(
    inferred,
    columns,
    linkageTerms,
    undefined,
  );
  const payload = payloadSendForMetadata(metadata);
  if (payload !== undefined) linkageTerms.payload = payload;
  const refusal = linkageRefusalFor(
    decideLinkageTermsVerdict(columns, linkageTerms, undefined, metadata),
    assessLinkageSatisfiability(columns, getDefaultLinkageTerms(identity))
      .unsatisfied,
    columns,
  );
  return {
    linkageTerms,
    metadata,
    overlongDisclosedColumns: overlongDisclosedColumnPositions(metadata),
    ...(refusal !== undefined && { refusal }),
  };
}

/**
 * What the file step holds: the mounted file committed to the run, and nothing
 * else. What the step states over that file -- the refusal it will not advance
 * past, the advisory about what the parse removed -- is read from the file
 * itself ({@link directFileRefusal}, {@link directFileSanitizedNotice}), so
 * neither can outlive the read it describes.
 */
export interface DirectFileState {
  /** The profiled mounted file the rest of the spine reads, or undefined where
   * the step holds none -- nothing committed yet, or a commit a delimiter change
   * voided. */
  source?: ProfiledJobInput;
}

/**
 * The file step holding nothing: where it starts, and where a delimiter change
 * under a committed file returns it. Those columns were read by the delimiter in
 * effect when the file was opened and the run reads the file by the new one, so a
 * set of columns the run does not produce cannot survive into the terms this
 * party confirms.
 */
export const DIRECT_NO_FILE: DirectFileState = {};

/**
 * The refusal a read that came back as ONE column stands under, or `undefined`
 * for a read of any other width. The grading is the confirm step's own
 * ({@link previewInferredTerms}) over those columns, taken at the spine's
 * defaults: the strategy and the side ride the terms without reaching the keys
 * the columns are graded against, which `directExchangeModel.test.ts` holds.
 */
function singleColumnRefusal(
  columns: Array<string>,
): LinkageRefusal | undefined {
  if (columns.length !== 1) return undefined;
  return previewInferredTerms(
    columns,
    DEFAULT_PREVIEW_IDENTITY,
    DIRECT_LINKAGE_STRATEGY_DEFAULT,
    DIRECT_DEDUPLICATE_DEFAULT,
  ).refusal;
}

/**
 * Why the file step will not run the committed read, or `undefined` when
 * nothing stops it.
 *
 * A blank header cell is refused with the shared unnameable alert -- @alcove/linkage-terms's
 * inferMetadata would otherwise throw at preview time. A read that came back as
 * ONE column is refused on the step holding the delimiter control that alert's
 * remedy names: that reading is what a file separated by another character
 * produces, and this step is where the operator changes it. The confirm step
 * grades the committed file again, for the refusals this step does not cover.
 */
export function directFileRefusal(
  profile: ProfiledJobInput,
): AlertContent | undefined {
  const unnameable = emptyColumnPositions(profile.columns);
  if (unnameable.length > 0)
    return unnameableColumnsAlert(unnameable, profile.sanitizedColumnPositions);
  const refusal = singleColumnRefusal(profile.columns);
  return refusal === undefined ? undefined : unlinkableFileAlert(refusal);
}

/** What the console's parse removed from the committed file's header, or
 * `undefined` where it removed nothing. Stated beside a refusal over the same
 * read, since the removal can be what left a column unnamed. The quick
 * exchange's terms come from the header alone, so no declared name is left to
 * mention. */
export function directFileSanitizedNotice(
  profile: ProfiledJobInput,
): AlertContent | undefined {
  const stripped = profile.sanitizedColumnPositions;
  return stripped.length > 0
    ? sanitizedColumnsAlert(stripped, { declaredNames: false })
    : undefined;
}

/**
 * The file step's state once the picker commits `profile`: the read itself, and
 * nothing derived from it. Whether the step advances past that read is
 * {@link directFileRefusal}'s over the same profile.
 */
export function directFileCommit(profile: ProfiledJobInput): DirectFileState {
  return { source: profile };
}

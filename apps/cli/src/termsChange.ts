/**
 * What `alcove exchange` does when its partner's linkage terms differ from
 * its configuration's at the terms exchange: show how they differ, and either
 * take them on -- written into the configuration, the run continuing under
 * them -- or refuse, writing them beside the configuration as a terms update
 * `alcove terms apply` reads. Also the question an attended run asks before it
 * takes a partner's first declared payload columns into a configuration that
 * lists none it receives.
 */

import path from "node:path";

import { besideFile } from "@alcove/cli-contract/config-paths";
import type { TermsSummaryOutput } from "@alcove/cli-contract";
import { payloadReceiveFilledNotice } from "@alcove/linkage-terms/recurringTerms";
import {
  columnsDifference,
  termsDifferenceSentence,
} from "@alcove/linkage-terms/termsDifferenceWords";
import { encodeTermsUpdate } from "@alcove/exchange-file/termsUpdate";
import {
  OperatorConfigError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { compareTerms } from "@alcove/exchange/linkageTermsNegotiation";
import { termsTakenOnByRun } from "@alcove/exchange/protocolSetup";
import { termsDeltaSections } from "@alcove/exchange/termsDeltaDisplay";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  DISPLAY_TRUNCATION_MARKER,
  sanitizeForDisplay,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import type { PayloadReceiveFillAnswer } from "@alcove/exchange/exchange";
import type { FailureCause } from "@alcove/failure-causes/failureCause";
import type {
  TermsDelta,
  TermsDifferenceKind,
} from "@alcove/exchange/linkageTermsNegotiation";
import type { ToldDifferences } from "@alcove/consent/termsChangeSummary";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { TermsChange } from "@alcove/exchange/protocolSetup";
import type { getLogger } from "@alcove/untrusted-text/logger";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";
import { writeFileOwnerOnly } from "@alcove/party-files/fileUtils";
import {
  shownPath,
  wholeCommandArgument,
} from "@alcove/party-files/commandLine";

import { termsUpdateWrite } from "./acceptedTermsRecords";
import {
  DEFAULT_CONFIG_PATH,
  persistTermsUpdate,
  termsUpdateInvalidTerm,
  type TermsUpdateWrite,
} from "./config";
import type { EventStreamEmitter } from "./eventStream";
import { markColumnsNotSent, markTermsApplyCommand } from "./failureRemedy";
import {
  consentSurfaceSink,
  type ConsentSurfaceSink,
} from "./invitationDisplay";
import { needsNoKeyFileFlag } from "./keyFile";
import {
  recordTermsChangeNotTaken,
  type TermsChangeNotTaken,
} from "./termsChangeNotTaken";
import {
  configuredTermsSummary,
  displayTermsSummary,
  type ConfiguredTerms,
  type ConfiguredTermsSummary,
} from "./termsSummary";
import { keyFilePathOf, type KeyStore } from "./keyStore";
import type { TermsStanding } from "./termsStanding";
import { readStoredPartnershipKey } from "./termsUpdateFiles";
import { promptConfirm, writePromptLine } from "./util/prompt";

/**
 * Where a run that does not take on its partner's changed terms writes them:
 * beside the configuration, named after it.
 */
export function termsProposalPath(configPath: string): string {
  return besideFile(
    configPath,
    `${path.parse(configPath).name}.proposed-terms`,
  );
}

/**
 * The `alcove terms apply` invocation that applies the proposal for `paths`; a
 * `keyPath` of `undefined` is a key kept outside a key file, so no
 * `--key-file` is named. Each path is whole and display-safe
 * ({@link wholeCommandArgument}), for the remedy line beneath the message,
 * which no message cap cuts.
 */
export function applyCommand(paths: {
  configPath: string;
  keyPath: string | undefined;
  proposalPath: string;
}): string {
  const flags = [
    ...(paths.configPath === DEFAULT_CONFIG_PATH
      ? []
      : [`--config-file=${wholeCommandArgument(paths.configPath)}`]),
    ...(paths.keyPath === undefined ||
    needsNoKeyFileFlag(paths.configPath, paths.keyPath)
      ? []
      : [`--key-file=${wholeCommandArgument(paths.keyPath)}`]),
  ];
  return [
    "alcove terms apply",
    ...flags,
    wholeCommandArgument(`@${paths.proposalPath}`),
  ].join(" ");
}

/**
 * Show `delta` under a blank row, in the sections every front end shows
 * (`termsDeltaSections`), each section's label its heading. Every name and
 * value in `delta` is the partner's and is escaped here.
 */
function displayTermsDelta(emit: ConsentSurfaceSink, delta: TermsDelta): void {
  // Spacing for the terminal alone, so a log file gets no empty record.
  writePromptLine("");
  for (const section of termsDeltaSections(delta)) {
    const heading = `${section.label[0].toUpperCase()}${section.label.slice(1)}`;
    switch (section.kind) {
      case "columns":
        emit(`${heading}:`);
        for (const column of section.columns)
          emit(`  ${redactAndSanitizeForDisplay(column)}`);
        break;
      case "partnerDeduplicate":
        emit(`${heading}: ${section.value}`);
        break;
      case "otherTerms":
        emit(`${heading}:`);
        for (const difference of section.differences)
          emit(
            `  ${redactAndSanitizeForDisplay(difference, {
              maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
            })}`,
          );
        break;
    }
  }
}

/** How `change` differs from `configured`, in the words the partner's own run
 * says it in, where this run asks nothing. */
function toldDifferences(
  configured: ConfiguredTerms,
  change: TermsChange,
): ToldDifferences {
  const { otherTermDifferences } = compareTerms(
    configured.linkageTerms,
    change.partnerTerms,
    { wording: "names-and-values" },
  );
  const over = (...kinds: TermsDifferenceKind[]): string[] =>
    otherTermDifferences
      .filter(({ kind }) => kinds.includes(kind))
      .map(({ message }) => termsDifferenceSentence(message));
  const columns = (direction: "sent" | "received"): string[] => {
    const unshared = change.delta[direction];
    return unshared === undefined
      ? []
      : [termsDifferenceSentence(columnsDifference(direction, unshared))];
  };
  return {
    sent: columns("sent"),
    received: columns("received"),
    results: over("output"),
    other: over("algorithm", "linkage-strategy", "legal-agreement"),
  };
}

/**
 * What `change` changes in `configured`: where the run asks, what a yes writes,
 * and else what `alcove terms apply` derives from the same terms, so the JSON
 * and the apply say the same; the terminal shows {@link toldDifferences}. The
 * terms the run would take on are used where that derivation refuses the
 * partner's.
 */
function termsChangeSummaryOf(
  configured: ConfiguredTerms,
  change: TermsChange,
  asks: boolean,
): ConfiguredTermsSummary {
  const { partnerTerms } = change;
  const { identity, deduplicate } = configured.linkageTerms;
  const summaryOf = (linkageTerms: LinkageTerms) =>
    configuredTermsSummary(
      configured,
      {
        linkageTerms,
        expectedPartnerDeduplicate: partnerTerms.deduplicate,
      },
      asks ? undefined : toldDifferences(configured, change),
    );
  if (asks) return summaryOf(termsTakenOnByRun(change));
  let linkageTerms: LinkageTerms;
  try {
    linkageTerms = {
      // The derivation takes a name, and a configuration need not state one.
      ...deriveAcceptedLinkageTerms(
        partnerTerms,
        identity ?? "unnamed",
        deduplicate,
      ),
      identity,
    };
  } catch {
    linkageTerms = termsTakenOnByRun(change);
  }
  return summaryOf(linkageTerms);
}

/** `terms` under the name `identity`, or under none where it is undefined. */
function underIdentity(
  terms: LinkageTerms,
  identity: string | undefined,
): LinkageTerms {
  if (identity !== undefined) return { ...terms, identity };
  const { identity: _replaced, ...unnamed } = terms;
  return unnamed;
}

/**
 * The {@link OperatorConfigError} stating the catalog's sentence for `cause`,
 * tagged with it.
 */
function catalogRefusal(cause: FailureCause): OperatorConfigError {
  return markFailureCause(
    new OperatorConfigError(failureCauseSentence(cause)),
    cause,
  );
}

/**
 * The refusal of a change this run did not take on and wrote beside the
 * configuration, holding the command that applies the proposal for the
 * remedy beneath the message.
 */
function proposalRefusal(
  change: TermsChange,
  paths: {
    configPath: string;
    keyPath: string | undefined;
    proposalPath: string;
  },
  summary: TermsSummaryOutput,
): OperatorConfigError {
  return notTaken(
    markTermsApplyCommand(
      catalogRefusal({
        kind: "terms-change-not-taken",
        reason: change.continuable ? "unattended" : "not-continuable",
      }),
      applyCommand(paths),
    ),
    change.delta,
    { summary, proposalWritten: true },
  );
}

/**
 * `refusal`, recorded as ending its run on `delta`, and marked as stating its
 * own next step: a terms change is settled by the operator or the partner, so
 * the retry the generic post-rotation advisory prescribes cannot succeed.
 */
function notTaken<E extends Error>(
  refusal: E,
  delta: TermsDelta,
  shown: Partial<Omit<TermsChangeNotTaken, "delta">> = {},
): E {
  const tagged = markStatesItsOwnNextStep(refusal);
  recordTermsChangeNotTaken(tagged, {
    proposalWritten: false,
    ...shown,
    delta,
  });
  return tagged;
}

/**
 * Whether a partner that sent every column this party receives would leave
 * nothing in `delta` for this party to refuse. The columns this party sends are
 * the partner's to decide on, so they are not counted.
 */
function columnsNotSentSettleAll(delta: TermsDelta): boolean {
  return (
    (delta.received?.added.length ?? 0) === 0 &&
    delta.partnerDeduplicate === undefined &&
    delta.otherTerms.length === 0
  );
}

/**
 * The `onTermsChange` an `alcove exchange` run passes to the library. Shows the
 * change from `configured`, the configuration the run was given, then:
 *
 * - `interactive` and the change can continue this run: refuses without
 *   asking where `configPath` would not load with the partner's terms
 *   written into it, or where that write meets a YAML anchor, alias, or
 *   merge key; otherwise asks, and on yes writes them through the
 *   write `alcove terms apply` makes (`termsUpdateWrite`) and resolves, so
 *   the run continues under them. A no refuses, and nothing is written.
 *   The write holds `fileIdentity`, the name the configuration file states,
 *   so a name given for this run alone is not saved.
 * - otherwise: writes the partner's terms as a terms update beside the
 *   configuration ({@link termsProposalPath}), authenticated under the
 *   shared secret in `keyStore`, and refuses naming the `alcove terms apply`
 *   command that applies it.
 *
 * Each refusal is an {@link OperatorConfigError} stating the catalog's
 * `terms-change-not-taken` sentence, with the CLI's remedy beneath it: exit
 * 64, event category `config`. On a `first-run` whose partner does not send a
 * column these terms receive, the question says how to receive it and how to go
 * on without it, and so does the remedy, except where another term differs and
 * the run could not go on either way.
 */
export function termsChangeHandler(params: {
  configPath: string;
  configured: ConfiguredTerms;
  fileIdentity: string | undefined;
  keyStore: KeyStore;
  interactive: boolean;
  standing: TermsStanding | undefined;
  log: ReturnType<typeof getLogger>;
}): (change: TermsChange) => Promise<void> {
  const {
    configPath,
    configured,
    fileIdentity,
    keyStore,
    interactive,
    standing,
    log,
  } = params;
  return async (change) => {
    const columnsNotSent =
      standing === "first-run"
        ? (change.delta.received?.removed.length ?? 0)
        : 0;
    const refusal = (error: OperatorConfigError): OperatorConfigError =>
      columnsNotSent === 0
        ? error
        : markColumnsNotSent(error, {
            count: columnsNotSent,
            onlyDifference: columnsNotSentSettleAll(change.delta),
          });
    const emit = consentSurfaceSink({
      log,
      toPromptStream: interactive,
      level: interactive ? "info" : "warn",
    });
    const shownConfig = shownPath(configPath);
    const asks = interactive && change.continuable;
    const { shown, output: summary } = termsChangeSummaryOf(
      configured,
      change,
      asks,
    );
    displayTermsSummary(
      emit,
      `Your partner's linkage terms differ from those in ${shownConfig}:`,
      shown,
      !asks,
    );

    if (asks) {
      // The partner's deduplicate stays under the record the operator last
      // applied.
      const write: TermsUpdateWrite = {
        ...termsUpdateWrite({
          linkageTerms: underIdentity(change.adoptedTerms, fileIdentity),
          expectedPartnerDeduplicate: change.partnerTerms.deduplicate,
          invitationRelay: undefined,
        }),
        expectedPartnerDeduplicate: "unchanged",
      };
      const invalidTerm = termsUpdateInvalidTerm(configPath, write);
      if (invalidTerm !== undefined)
        throw refusal(
          notTaken(
            catalogRefusal({
              kind: "terms-change-not-taken",
              reason: "would-not-load",
              invalidTerm,
            }),
            change.delta,
            { summary },
          ),
        );
      const [columns, pronoun] =
        columnsNotSent === 1
          ? ["that column", "it"]
          : ["those columns", "them"];
      if (columnsNotSent > 0)
        emit(
          `To receive ${columns}, answer no and ask your partner to send ` +
            `${pronoun}.`,
        );
      const accepted = await promptConfirm(
        `Accept your partner's terms${columnsNotSent > 0 ? ` without ${columns}` : ""}, write them to ${shownConfig}, and continue this exchange?`,
      );
      if (!accepted)
        throw refusal(
          notTaken(
            catalogRefusal({
              kind: "terms-change-not-taken",
              reason: "declined",
            }),
            change.delta,
            { summary },
          ),
        );
      persistTermsUpdate(configPath, write);
      log.info(
        `wrote your partner's linkage terms to ${shownConfig}; the exchange continues under them.`,
      );
      return;
    }

    const proposalPath = termsProposalPath(configPath);
    const proposal = await encodeTermsUpdate(
      { linkageTerms: change.partnerTerms },
      (await readStoredPartnershipKey(keyStore)).sharedSecret,
    );
    writeFileOwnerOnly(proposalPath, `${proposal}\n`);
    throw refusal(
      proposalRefusal(
        change,
        {
          configPath,
          keyPath: keyFilePathOf(keyStore),
          proposalPath,
        },
        summary,
      ),
    );
  };
}

/**
 * The `onPayloadReceiveFill` an attended run passes to the library, or
 * `undefined` for an unattended one, which takes the partner's declared columns
 * without asking. A quick exchange given `--consent-to-terms` passes
 * `interactive: false`. Shows the columns against the empty receive set the
 * configuration lists ({@link displayTermsDelta}), and asks whether to take
 * them. A yes accepts, and a run with a `configPath` records them there as `payload.receive` through its fill -- a zero-setup
 * `--save` run (`configSavedAfterExchange`) in the configuration it saves when
 * the exchange completes; a zero-setup run without `--save` has none and
 * records nothing. An online setup (`configWrittenAfterChecks`) has no
 * configuration yet, so its copy says the run writes one once the checks pass,
 * and a decline leaves none. A no declines with an {@link OperatorConfigError}
 * (exit 64, event category `config`) and records no receive columns.
 */
export function payloadReceiveFillConfirmation(params: {
  configPath: string | undefined;
  configSavedAfterExchange?: boolean;
  configWrittenAfterChecks?: boolean;
  interactive: boolean;
  log: ReturnType<typeof getLogger>;
}): ((columns: string[]) => Promise<PayloadReceiveFillAnswer>) | undefined {
  const { configPath, interactive, log } = params;
  const savedAfterExchange = params.configSavedAfterExchange === true;
  const writtenAfterChecks = params.configWrittenAfterChecks === true;
  if (!interactive) return undefined;
  return async (columns) => {
    const emit = consentSurfaceSink({ log, toPromptStream: true });
    const delta: TermsDelta = {
      received: { added: columns, removed: [] },
      sent: undefined,
      partnerDeduplicate: undefined,
      otherTerms: [],
    };
    const shownConfig =
      configPath === undefined ? undefined : shownPath(configPath);
    displayTermsDelta(emit, delta);
    const accepted = await promptConfirm(
      shownConfig === undefined
        ? "Receive these columns and continue this exchange?"
        : savedAfterExchange
          ? `Receive these columns, record them as linkage_terms.payload.receive in the configuration this run saves to ${shownConfig} when the exchange completes, and continue this exchange?`
          : writtenAfterChecks
            ? `Receive these columns, record them as linkage_terms.payload.receive in the configuration this run writes to ${shownConfig}, and continue this exchange?`
            : `Receive these columns, write them to ${shownConfig} as linkage_terms.payload.receive, and continue this exchange?`,
    );
    if (accepted) return { accepted: true };
    return {
      accepted: false,
      refusal: notTaken(
        catalogRefusal({
          kind: "payload-columns-declined",
          configuration:
            configPath === undefined
              ? "none"
              : writtenAfterChecks
                ? "not-written"
                : "not-recorded",
        }),
        delta,
      ),
    };
  };
}

const PAYLOAD_RECEIVE_TAKEN_HEADING =
  "this run took the payload columns your partner declares it sends you, without asking: ";

/** One copy of the notice, and how many columns its list names. */
interface PayloadReceiveTakenList {
  text: Displayable;
  shownColumns: number;
}

/** The sentence after the column list, naming `shownConfig` or none. */
function payloadReceiveTakenTail(shownConfig: Displayable | undefined): string {
  return shownConfig === undefined
    ? ". They were not written to any configuration."
    : `. They were written to ${shownConfig} as linkage_terms.payload.receive, and later exchanges refuse a partner that sends a different list.`;
}

/**
 * The notice with `columns` cut at a name boundary to the budget `tail`
 * leaves under `WARNING_MESSAGE_MAX_DISPLAY_LENGTH`.
 */
function composePayloadReceiveTaken(
  columns: readonly string[],
  tail: string,
): PayloadReceiveTakenList {
  const budget =
    WARNING_MESSAGE_MAX_DISPLAY_LENGTH -
    PAYLOAD_RECEIVE_TAKEN_HEADING.length -
    tail.length -
    DISPLAY_TRUNCATION_MARKER.length;
  let taken = "";
  let shownColumns = 0;
  for (const name of columns) {
    const quoted = `"${redactAndSanitizeForDisplay(name).replaceAll('"', '\\"')}"`;
    const next = taken === "" ? quoted : `${taken}, ${quoted}`;
    if (next.length > budget) {
      taken += DISPLAY_TRUNCATION_MARKER;
      break;
    }
    taken = next;
    shownColumns += 1;
  }
  // Every part is fixed copy or a value already rendered for display, and
  // quoting a name adds only printable ASCII to it.
  return {
    text: `${PAYLOAD_RECEIVE_TAKEN_HEADING}${taken}${tail}` as Displayable,
    shownColumns,
  };
}

/**
 * The line a run writes when it takes the payload columns its partner declares
 * without asking, in place of {@link payloadReceiveFillConfirmation}'s
 * question: each column taken, and the configuration `recordedIn` it was
 * written to as `payload.receive`, or that it was written to none. The
 * column names are the partner's: each is redacted and escaped on its own, so
 * a dangling private-key marker in one name cannot consume the names after
 * it, and a double quote inside a name is shown as `\"` so it cannot fake the
 * end of the quoted name. The list is cut at a name boundary, never inside an
 * escape, so the whole line stays within `WARNING_MESSAGE_MAX_DISPLAY_LENGTH`;
 * the path is the operator's.
 */
export function payloadReceiveTakenNotice(
  columns: readonly string[],
  recordedIn: string | undefined,
): Displayable {
  return composePayloadReceiveTaken(
    columns,
    payloadReceiveTakenTail(
      recordedIn === undefined ? undefined : shownPath(recordedIn),
    ),
  ).text;
}

/**
 * Report that this run filled `payload.receive` with `columns`, recorded in
 * the configuration `recordedIn` or in none. A run that took at least one
 * column without asking writes {@link payloadReceiveTakenNotice} through
 * `unattendedWriter`, the command's unfiltered writer
 * (`ConfiguredLogging.writePlainLine`), so the line shows at every
 * `--log-level`, and emits the notice on `eventStream` as a
 * `payloadReceiveTaken` warning whose message escapes the path, as every
 * event field is, and whose list is cut to the budget that escaped path
 * leaves, so it may name fewer columns than the line; any other fill
 * recorded in a configuration is logged at info.
 */
export function reportPayloadReceiveFill(params: {
  columns: readonly string[];
  recordedIn: string | undefined;
  unattendedWriter: ((line: string) => void) | undefined;
  eventStream: EventStreamEmitter | undefined;
  log: { info: (message: string) => void };
}): void {
  const { columns, recordedIn, unattendedWriter, eventStream, log } = params;
  if (unattendedWriter !== undefined && columns.length > 0) {
    unattendedWriter(payloadReceiveTakenNotice(columns, recordedIn));
    if (eventStream !== undefined) {
      const event = composePayloadReceiveTaken(
        columns,
        payloadReceiveTakenTail(
          recordedIn === undefined
            ? undefined
            : redactAndSanitizeForDisplay(recordedIn),
        ),
      );
      eventStream.payloadReceiveTaken(
        event.text,
        columns.slice(0, event.shownColumns),
        columns.length,
      );
    }
    return;
  }
  if (recordedIn !== undefined)
    log.info(
      sanitizeForDisplay(payloadReceiveFilledNotice(columns), {
        maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
      }),
    );
}

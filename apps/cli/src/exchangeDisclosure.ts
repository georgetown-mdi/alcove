// What a run whose terms this party settled for itself shows the operator
// before it puts anything on the wire -- terms written into a configuration
// file, or inferred from the input file a zero-setup run was pointed at. The
// outbound-payload confirmation covers the party that accepted an invitation;
// this covers the party whose terms no consent record and no acceptance
// display stands behind.

import { createHash } from "node:crypto";

import logLibrary from "loglevel";

import {
  disclosedColumnNames,
  inferredRecordIdentifierStatement,
  rowLabelRenameWarning,
  undeclaredColumnNames,
} from "@alcove/linkage-terms/metadata";
import {
  CONSENT_FACTS,
  COUNT_ONLY_DISCLOSURE_STATEMENT,
  DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT,
  DEDUPLICATE_PARTNER_DECLARED_SIDE_NOTE,
  ONE_FIELD_KEY_COPY,
} from "@alcove/consent/consentFacts";
import {
  matchedFieldEntry,
  matchedFieldsWithColumns,
  summarizeInvitation,
  withholdsPartnerAssociationTable,
} from "@alcove/consent/invitationSummary";
import {
  LINKAGE_STRATEGY_LABEL,
  MATCHING_METHOD_WITH_VALUE,
  linkageStrategyWithValue,
} from "@alcove/consent/termsSettingLabels";
import {
  DEFAULT_PRECISION_FLOOR_SELECTION,
  precisionFloorLabel,
} from "@alcove/standardization/builtInLinkageTerms";
import {
  heldBackColumnNames,
  matchedFieldColumns,
} from "@alcove/standardization/standardization";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { shownPath } from "@alcove/party-files/commandLine";
import { writeFileOwnerOnly } from "@alcove/party-files/fileUtils";
import { redactUrlCredentials } from "@alcove/connection-settings/urlComponents";

import {
  consentSurfaceSink,
  displayLessCertainNote,
  LESS_CERTAIN_REMEDY,
  logCandidateFacts,
  marked,
  type ConsentSurfaceSink,
} from "./invitationDisplay";
import { AS_TYPED, fieldsReadAsTyped } from "./fieldsReadAsTyped";
import { linkageStrategyNote } from "./linkageStrategyNote";
import {
  columnListLines,
  sendColumnsEdit,
  unsentListedColumns,
  type RunColumns,
  type RunConfiguration,
} from "./unsentColumns";
import {
  LOG_FILE_SEARCH_BYTES,
  logFileLinePattern,
  readLogFileTail,
} from "./util/logging";

import type { ProtocolConnectionConfig } from "./protocol";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";
import type { InvitationSummary } from "@alcove/consent/invitationSummary";
import type { PreparedExchange } from "@alcove/exchange/exchange";
import type { getLogger } from "@alcove/untrusted-text/logger";

/**
 * The heading the display leads with. It states nothing about timing: the
 * display asks nothing and the run goes on without a pause, so a note that
 * nothing has been sent yet would suggest a chance to stop that the run does
 * not offer, and one promising that nothing has connected would go stale once
 * an unpinned SFTP configuration probes for first-use host-key trust.
 */
const DISCLOSURE_HEADING = "What this exchange sends and matches on:";

/**
 * The line the display ends with on a file-sync run writing without
 * renaming, so the mode is on the record of what the run was set to do.
 */
const WRITE_WITHOUT_RENAMING_LINE =
  "  exchange files written directly under their final names, without a " +
  "rename: yes (write_without_renaming)";

/** What a quick exchange states beneath its held back line, one line each. */
const SEND_HELD_BACK_COLUMN_REMEDY = [
  "To send one anyway, rename it to a name Alcove does not recognize, such " +
    "as address_text, and check that it is listed as sent.",
  "Or write a configuration with alcove init URL INPUT_FILE, uncomment the " +
    "column's entry or set is_payload: true on the entry it has, and set the " +
    "exchange up with alcove invite and alcove accept.",
];

/** The label the outbound column list holds, spelled the way the acceptance
 * display and the outbound-payload confirmation both spell this same fact. */
const OUTBOUND_COLUMNS_LABEL = "columns you will send";

/**
 * What the display states for a count-only exchange whose input still marks a
 * column to send: `prepareForExchange` refuses that run a few lines later, so
 * the line states the outcome and the two ways out of it rather than a column
 * list the run will never transmit.
 */
const COUNT_ONLY_MARKED_COLUMNS_REFUSAL =
  "Your input marks one or more columns to send to your partner, which a " +
  "count-only exchange cannot do, so this run stops before it starts. Clear " +
  'the payload marking on those columns, or set the algorithm to "psi".';

/**
 * The columns this party transmits for matched records, from the metadata this
 * run resolved -- the set {@link disclosedColumnNames} gathers and the payload
 * step transmits, so the display cannot overstate or understate what leaves the
 * machine.
 *
 * Three shapes send nothing and say why rather than printing a bare "(none)":
 * a partner entitled to no result is sent no payload whatever the input file
 * holds, a count-only exchange sends none in either direction, and a resolved
 * set that is empty discloses only the fact of a match. A count-only run whose
 * metadata WOULD transmit a column is refused a few lines later, in
 * `prepareForExchange`, so it states that refusal beside the count-only fact
 * rather than listing a set no run of these terms transmits.
 *
 * Each name is redacted and escaped here, at the composition site, since these
 * are operator-file strings with no display boundary of their own.
 */
function displayOutboundColumns(
  emit: ConsentSurfaceSink,
  linkageTerms: LinkageTerms,
  columns: ReadonlyArray<string>,
): void {
  const label = `  ${marked(OUTBOUND_COLUMNS_LABEL, "outboundSendSelfAuthored")}`;
  // The count-only case comes first, ahead of the output direction: it holds
  // both directions at once, and it is the shape a marked column is refused
  // over.
  if (linkageTerms.algorithm === "psi-c") {
    emit(`${label}: (none)`);
    emit(`    ${CONSENT_FACTS.countOnlyNoPayload.note}`);
    if (columns.length > 0) emit(`    ${COUNT_ONLY_MARKED_COLUMNS_REFUSAL}`);
    return;
  }
  if (!linkageTerms.output.shareWithPartner) {
    emit(
      `${label}: (none) - your partner receives no result, so no payload is sent`,
    );
    return;
  }
  if (columns.length === 0) {
    emit(`${label}: (none) - only matched records`);
    return;
  }
  emit(`${label}:`);
  for (const column of columns)
    emit(`    - ${redactAndSanitizeForDisplay(column)}`);
}

/**
 * @internal exported for testing
 *
 * Print what this run discloses and what it matches on, through `emit`.
 *
 * The matching facts are derived through {@link summarizeInvitation}, which
 * reads `linkageTerms` alone: the fields the keys match on, each key's
 * one-liner, and whether the strategy applies the grouping and candidate-set
 * terms the document declares. Deriving them here instead would be a second
 * reading of the same terms, free to disagree with the one the acceptance
 * surfaces render. The COPY is this seat's own -- the terms are the operator's
 * own file rather than a partner's proposal, so no line names an inviting or
 * accepting party.
 *
 * `standardization` is the run's authored one, `undefined` where it has none:
 * it decides which column each linkage field reads, so which declared columns
 * the run holds back ({@link heldBackColumnNames}). `inputColumns` is the
 * header the run read, in input order, which the held back line lists from.
 *
 * `run` names the command the display is for. A quick exchange's display
 * states how to send a column it holds back and, since no file declares
 * either, which column inference took as the record identifier and which
 * built-in rules the run selected for its keys, on lines above them; the remedy
 * under a key marked less certain
 * is that command's own ({@link LESS_CERTAIN_REMEDY}).
 *
 * `configuration` is the one the run read, where it read one: the columns it
 * lists as sent and the run holds back are named beneath the held back line.
 */
export function renderExchangeDisclosure(
  emit: ConsentSurfaceSink,
  linkageTerms: LinkageTerms,
  metadata: Metadata,
  inputColumns: ReadonlyArray<string>,
  standardization: Standardization | undefined,
  run: "quickExchange" | "configuredExchange",
  configuration?: RunConfiguration,
): void {
  const summary = summarizeInvitation({ linkageTerms });
  emit(DISCLOSURE_HEADING);
  displayOutboundColumns(emit, linkageTerms, disclosedColumnNames(metadata));

  const receivesResult = linkageTerms.output.expectsOutput;
  emit(
    `  ${marked(
      "you will receive the result",
      receivesResult ? "viewerReceivesResult" : "viewerReceivesNoResult",
    )}: ${receivesResult ? "yes" : "no"}`,
  );
  if (!receivesResult) emit(`    ${CONSENT_FACTS.viewerReceivesNoResult.note}`);
  // The partner's receipt fact follows the value: a partner that receives is
  // one the run delivers to, while a partner that does not is the sender role
  // resolution seats, sent none of this party's columns.
  const partnerFact = linkageTerms.output.shareWithPartner
    ? "partnerReceivesResult"
    : "partnerReceivesNoResult";
  emit(
    `  ${marked("your partner will receive the result", partnerFact)}: ` +
      (linkageTerms.output.shareWithPartner ? "yes" : "no"),
  );
  if (linkageTerms.output.shareWithPartner)
    emit(`    ${CONSENT_FACTS.partnerReceivesResult.note}`);
  // What a partner entitled to no result still learns, which its receipt line
  // does not state: under `psi` an identifier-revealing match tells it which of
  // its own records are in this party's data, unless the run withholds its half
  // of the matched-pair table. No such line under `psi-c`, whose non-receiving
  // party is the sender -- it computes nothing from the round and is sent no
  // count report.
  //
  // The withheld variant here reads the two documents the parties wrote for
  // themselves -- `withholdsPartnerAssociationTable` holds this party's
  // declared `payload.receive` against the partner's declared `payload.send`
  // -- so it takes the fact worded for a seat that accepted no invitation
  // rather than the one the invitation seats read off their own token.
  if (
    !linkageTerms.output.shareWithPartner &&
    linkageTerms.algorithm === "psi"
  ) {
    const membershipFact = withholdsPartnerAssociationTable(linkageTerms)
      ? "partnerOwnMembershipWithheldSelfAuthored"
      : "partnerLearnsOwnMembership";
    emit(
      `  ${marked(
        "what your partner learns about its own records",
        membershipFact,
      )}:`,
    );
    emit(`    ${CONSENT_FACTS[membershipFact].note}`);
  }

  logAlgorithmAndStrategy(emit, linkageTerms);

  displayOwnGrouping(emit, linkageTerms);
  // Beside the record-level line above. The grouping line is stated
  // conditionally: this run holds its own side of the pair and reads the
  // partner's only when the exchange runs.
  logCandidateFacts(emit, summary);

  // The summary's own labels, each followed by the input column it reads where
  // that column's name differs, so the line names the column matched as the
  // held back line names the columns left out.
  const matched = matchedFieldsWithColumns(
    linkageTerms,
    matchedFieldColumns(metadata, linkageTerms, standardization),
    new Map(
      fieldsReadAsTyped(linkageTerms, { metadata, standardization }).map(
        ({ name }) => [name, AS_TYPED],
      ),
    ),
  );
  if (matched.length > 0)
    emit(
      `  ${marked("matched on", "matchedFields")}: ` +
        matched
          .map((entry) =>
            matchedFieldEntry(
              entry,
              entry.columns
                .filter(
                  (column) => spokenForm(column) !== spokenForm(entry.label),
                )
                .map((column) => redactAndSanitizeForDisplay(column)),
            ),
          )
          .join(", "),
    );
  const heldBack = heldBackColumnNames(
    metadata,
    inputColumns,
    linkageTerms,
    standardization,
  );
  if (heldBack.length > 0) {
    emit(
      `  ${marked("held back", "heldBackColumnsSelfAuthored")}: ` +
        heldBack.map((name) => redactAndSanitizeForDisplay(name)).join(", "),
    );
    if (run === "quickExchange") {
      for (const line of SEND_HELD_BACK_COLUMN_REMEDY) emit(`    ${line}`);
      const labelWarning = rowLabelRenameWarning(metadata, heldBack);
      if (labelWarning !== undefined) emit(`    ${labelWarning}`);
    }
  }
  if (configuration !== undefined)
    displayUnsentListedColumns(
      emit,
      configuration,
      {
        metadata,
        standardization,
        undeclaredColumns: undeclaredColumnNames(inputColumns, metadata),
      },
      inputColumns,
    );
  if (run === "quickExchange") {
    emit(`  record identifier: ${inferredRecordIdentifierStatement(metadata)}`);
    emit(
      "  rules selected: " +
        precisionFloorLabel(DEFAULT_PRECISION_FLOOR_SELECTION.floor),
    );
  }
  logLinkageKeyLines(emit, summary, LESS_CERTAIN_REMEDY[run]);
}

/**
 * The columns of the input `configuration` lists as sent and this run does not
 * send, and the edit that sends them. A statement only: the operator may have
 * decided not to send one.
 */
function displayUnsentListedColumns(
  emit: ConsentSurfaceSink,
  configuration: RunConfiguration,
  run: RunColumns,
  inputColumns: ReadonlyArray<string>,
): void {
  const unsent = unsentListedColumns(configuration, run.metadata, inputColumns);
  if (unsent.length === 0) return;
  const one = unsent.length === 1;
  const [these, them] = one ? ["this column", "it"] : ["these columns", "them"];
  emit(
    `    Your terms say you send ${these}, but ` +
      `${shownPath(configuration.path)} does not send ${them}:`,
  );
  for (const line of columnListLines(unsent)) emit(`      ${line}`);
  const { edit, lines } = sendColumnsEdit(
    unsent,
    run,
    configuration,
    writeFileOwnerOnly,
  );
  emit(
    `    To send ${them}, ${edit}, then run again. Without ${them}, your ` +
      "partner may stop the exchange.",
  );
  for (const line of lines?.text.split("\n") ?? []) emit(line);
}

/**
 * Whether this party groups its own records under its own `linkageTerms`, in
 * the lines `alcove exchange` states it in, and, where it does, what the
 * grouping discloses and which party pays it, in the wording for a seat where
 * each party declares its own value against its own file. A partner these terms
 * give no result is described by what its process is sent of the grouping.
 * Those two notes are withheld where the strategy applies no grouping, since
 * that run is refused.
 */
export function displayOwnGrouping(
  emit: ConsentSurfaceSink,
  linkageTerms: LinkageTerms,
): void {
  logOwnDuplicateMatches(emit, linkageTerms);
  if (
    linkageTerms.deduplicate &&
    summarizeInvitation({ linkageTerms }).deduplicateApplied
  ) {
    emit(`    ${ownGroupingDisclosure(linkageTerms)}`);
    emit(`    ${DEDUPLICATE_PARTNER_DECLARED_SIDE_NOTE}`);
  }
}

function logOwnDuplicateMatches(
  emit: ConsentSurfaceSink,
  linkageTerms: LinkageTerms,
): void {
  emit(
    `  ${marked("duplicate matches", "duplicateMatches")}: ` +
      (linkageTerms.deduplicate
        ? "several of your records may match a single one of your partner's"
        : "no more than one of your records matches a single one of your partner's"),
  );
}

function ownGroupingDisclosure(linkageTerms: LinkageTerms): string {
  if (linkageTerms.output.shareWithPartner)
    return DEDUPLICATE_PARTNER_DECLARED_DISCLOSURE_STATEMENT;
  return CONSENT_FACTS[
    withholdsPartnerAssociationTable(linkageTerms)
      ? "partnerDuplicateGroupingWithheld"
      : "partnerReadsDuplicateGrouping"
  ].note;
}

/**
 * The algorithm line, with what a count-only run reveals beneath it, and the
 * linkage strategy line with its note, in the lines and order the accept
 * display prints them.
 */
function logAlgorithmAndStrategy(
  emit: ConsentSurfaceSink,
  linkageTerms: LinkageTerms,
): void {
  emit(
    `  ${marked("PSI algorithm", "algorithm")}: ` +
      MATCHING_METHOD_WITH_VALUE[linkageTerms.algorithm],
  );
  if (linkageTerms.algorithm === "psi-c")
    emit(`    ${COUNT_ONLY_DISCLOSURE_STATEMENT}`);
  emit(
    `  ${marked(LINKAGE_STRATEGY_LABEL, "linkageStrategy")}: ` +
      linkageStrategyWithValue(linkageTerms.linkageStrategy),
  );
  const strategyNote = linkageStrategyNote(linkageTerms);
  if (strategyNote !== undefined) emit(`    ${strategyNote}`);
}

/**
 * One line per key: its name and the fields it combines, both already escaped
 * by the summary, and beneath it the one-field warning and a key condition's
 * line the acceptance display states, with no remedy after the key list. The
 * full element and transform detail stays in the acceptance display, where a
 * party is reading terms it did not write. `remedy`, how the reader leaves out
 * the keys marked less certain, follows the explanation of the mark.
 */
function logLinkageKeyLines(
  emit: ConsentSurfaceSink,
  summary: InvitationSummary,
  remedy: string,
): void {
  emit(`  ${marked("linkage keys", "linkageKeys")}:`);
  for (const key of summary.linkageKeys) {
    emit(
      `    - ${key.name}: ${key.headerFields.join(" - ")}` +
        (key.hasSwap ? " (matched in either order)" : "") +
        (key.lessCertainHeaderMarker !== undefined
          ? ` ${key.lessCertainHeaderMarker}`
          : ""),
    );
    if (key.oneField !== undefined)
      emit(`      ${ONE_FIELD_KEY_COPY.keyLine[key.oneField]}`);
    if (key.condition !== undefined) emit(`      ${key.condition}`);
  }
  if (summary.linkageKeys.some((key) => key.lessCertain))
    displayLessCertainNote(emit, remedy);
}

/** The heading of {@link renderInvitationTermsDisclosure}. */
const INVITATION_TERMS_DISCLOSURE_HEADING = "What these terms disclose:";

/**
 * Print what an invitation stating `linkageTerms` discloses, through `emit`:
 * the columns this party sends and asks for, the algorithm and the linkage
 * strategy with their notes, in the accept display's own lines, duplicate
 * matching where these terms turn it on, and each key with the mark and the
 * missing-field condition line the accept display states for it. Terms that
 * state no send list take the columns from the input file at each exchange,
 * and terms that state no receive list ask for none by name, so no line is
 * printed.
 */
export function renderInvitationTermsDisclosure(
  emit: ConsentSurfaceSink,
  linkageTerms: LinkageTerms,
  mode: "offlineInvitation" | "onlineInvitation",
): void {
  const summary = summarizeInvitation({ linkageTerms });
  emit(INVITATION_TERMS_DISCLOSURE_HEADING);
  const send = linkageTerms.payload?.send;
  if (
    send === undefined &&
    linkageTerms.algorithm === "psi" &&
    linkageTerms.output.shareWithPartner
  )
    emit(
      `  ${marked(OUTBOUND_COLUMNS_LABEL, "outboundSendSelfAuthored")}: ` +
        "the ones your input file supplies at each exchange",
    );
  else
    displayOutboundColumns(
      emit,
      linkageTerms,
      (send ?? []).map((column) => column.name),
    );
  if (linkageTerms.algorithm === "psi" && summary.payload?.receiveDeclared) {
    const label = marked("columns you ask for", "inboundPayloadColumns");
    const names = summary.payload.receive;
    emit(`  ${label}:${names.length === 0 ? " (none)" : ""}`);
    for (const name of names) emit(`    - ${name}`);
  }
  logAlgorithmAndStrategy(emit, linkageTerms);
  if (linkageTerms.deduplicate) logOwnDuplicateMatches(emit, linkageTerms);
  logLinkageKeyLines(emit, summary, LESS_CERTAIN_REMEDY[mode]);
}

/**
 * The routing the display renders through, on every path that shows it.
 *
 * It asks nothing and refuses nothing: a run that is valid without it stays
 * valid. Rendered through {@link consentSurfaceSink} on the prompt stream,
 * like the outbound-payload confirmation beside it: this is the only account
 * this party gets of what its run discloses, so a raised `--log-level` must
 * not drop it. The `--log-file` copy takes `warn` for the same reason -- at
 * `info` a run quieted to `warn` would print the surface and keep no record
 * of it -- leaving `error` and `silent` the levels that record none of it, as
 * they record no other line either.
 *
 * One case writes the log copy alone: an unattended run whose `--log-file`
 * records the display, where the last display recorded there is this one
 * ({@link lastRecordedDisclosureDigest}). A scheduler mails whatever reaches
 * stderr, so an unchanged display would reach its owner on every run.
 *
 * The digest also covers the party identity and the connection destination,
 * which the display does not render, so a run whose partner-facing identity or
 * destination changed is not silenced.
 */
function showDisclosure(params: {
  render: (emit: ConsentSurfaceSink) => void;
  linkageTerms: LinkageTerms;
  connection: ProtocolConnectionConfig;
  logFile: string | undefined;
  log: ReturnType<typeof getLogger>;
  unattended: boolean;
}): void {
  const { render, linkageTerms, connection, logFile, log, unattended } = params;
  const lines: string[] = [];
  render((line) => lines.push(line));
  if (
    (connection.channel === "sftp" || connection.channel === "filedrop") &&
    connection.options?.writeWithoutRenaming === true
  )
    lines.push(WRITE_WITHOUT_RENAMING_LINE);
  const digest = disclosureDigest(lines, linkageTerms, connection);
  const logRecordsDisplay =
    logFile !== undefined && log.getLevel() <= logLibrary.levels.WARN;
  const logCopyOnly =
    logRecordsDisplay &&
    unattended &&
    lastRecordedDisclosureDigest(logFile) === digest;
  const emit: ConsentSurfaceSink = logCopyOnly
    ? (line) => log.warn(line)
    : consentSurfaceSink({
        log,
        toPromptStream: true,
        level: "warn",
      });
  for (const line of lines) emit(line);
  if (logRecordsDisplay) log.warn(`${DISCLOSURE_DIGEST_LABEL}${digest}`);
}

/**
 * The text ahead of the display's digest on the log line recording it, which
 * {@link lastRecordedDisclosureDigest} matches on.
 */
const DISCLOSURE_DIGEST_LABEL = "Disclosure digest: sha256:";

/**
 * Where the connection points, with every credential removed: an sftp server's
 * scheme, host, port and path, a filedrop's path, a webrtc signaling endpoint.
 * Hashed but never displayed.
 *
 * @internal exported for testing
 */
export function disclosureDestination(
  connection: ProtocolConnectionConfig,
): string {
  const locate = (
    scheme: string,
    host: string,
    port: number | undefined,
    paths: readonly (string | undefined)[],
  ): string => {
    const authority = port === undefined ? host : `${host}:${port}`;
    const [first, ...rest] = paths.filter((p) => p !== undefined);
    const raw = `${scheme}://${authority}/${(first ?? "").replace(/^\//, "")}`;
    let located: string;
    try {
      located = redactUrlCredentials(new URL(raw));
    } catch {
      located = raw;
    }
    return [located, ...rest].join(" ");
  };
  switch (connection.channel) {
    case "sftp": {
      const { host, port, path, inboundPath, outboundPath } = connection.server;
      return locate("sftp", host, port, [path, inboundPath, outboundPath]);
    }
    case "filedrop": {
      const { path, inboundPath, outboundPath } = connection;
      return ["filedrop", path, inboundPath, outboundPath]
        .filter((p) => p !== undefined)
        .join(" ");
    }
    case "webrtc": {
      const { host, port, path, secure } = connection.server;
      return locate(secure === false ? "ws" : "wss", host, port, [path]);
    }
  }
}

/**
 * The digest of the display's lines plus two fixed-label lines the display
 * does not render: the party identity and the connection destination.
 *
 * @internal exported for testing
 */
export function disclosureDigest(
  lines: readonly string[],
  linkageTerms: LinkageTerms,
  connection: ProtocolConnectionConfig,
): string {
  const hashed = [
    ...lines,
    `party identity: ${linkageTerms.identity}`,
    `connection destination: ${disclosureDestination(connection)}`,
  ];
  return createHash("sha256").update(hashed.join("\n"), "utf8").digest("hex");
}

/**
 * The digest on the last line of `logFile` that records one, within its last
 * {@link LOG_FILE_SEARCH_BYTES}; `undefined` when there is none or
 * the file cannot be read.
 *
 * @internal exported for testing
 */
export function lastRecordedDisclosureDigest(
  logFile: string,
): string | undefined {
  const tail = readLogFileTail(logFile, LOG_FILE_SEARCH_BYTES);
  if (tail === undefined) return undefined;
  const pattern = logFileLinePattern(
    "warn",
    DISCLOSURE_DIGEST_LABEL,
    /([0-9a-f]{64})/,
  );
  let last: string | undefined;
  for (const match of tail.matchAll(pattern)) last = match[1];
  return last;
}

/**
 * A name as it reads aloud, for deciding whether a column name says what its
 * field label already does: `first_name` and `First Name` both read as
 * `first name`. Used only to choose whether the matched on line names a
 * column, never to match or bind one.
 */
function spokenForm(name: string): string {
  return name.replace(/[_-]+/g, " ").trim().toLowerCase();
}

/**
 * Show what this run will disclose and match on, before any credential, terms,
 * or data are sent.
 */
export function displayExchangeDisclosure(params: {
  /** The metadata this run resolved -- the source of what it would transmit. */
  metadata: Metadata;
  /** The input header this run read, in input order. */
  inputColumns: ReadonlyArray<string>;
  /** The terms this run resolved, which decide what it matches on. */
  linkageTerms: LinkageTerms;
  /** The configuration's standardization, which binds fields to columns. */
  standardization: Standardization | undefined;
  /** The configuration the run read; absent where it states no terms. */
  configuration?: RunConfiguration;
  /** The connection this run uses; only its destination is hashed. */
  connection: ProtocolConnectionConfig;
  /** The operator's `--log-file`, so the log keeps a copy of the surface. */
  logFile: string | undefined;
  log: ReturnType<typeof getLogger>;
  /** No terminal can answer a question on this run. */
  unattended: boolean;
}): void {
  const {
    metadata,
    inputColumns,
    linkageTerms,
    standardization,
    configuration,
    connection,
    logFile,
    log,
    unattended,
  } = params;
  showDisclosure({
    render: (emit) =>
      renderExchangeDisclosure(
        emit,
        linkageTerms,
        metadata,
        inputColumns,
        standardization,
        "configuredExchange",
        configuration,
      ),
    linkageTerms,
    connection,
    logFile,
    log,
    unattended,
  });
}

/**
 * Show the same display for a zero-setup run, whose terms and metadata are
 * inferred from the input file it was pointed at rather than read from a
 * configuration. The lines are the ones above: an operator who settled these
 * terms on a command line is owed the same account of what leaves the machine
 * as one who wrote them into a file.
 *
 * Takes the prepared exchange itself, the pair handed to the run, so the
 * display cannot state terms or columns other than the ones transmitted.
 *
 * There is no consent record to stand it down. A zero-setup run accepts no
 * invitation and loads no configuration, so nothing before it showed the
 * operator these facts.
 */
export function displayZeroSetupDisclosure(params: {
  /** The exchange this run prepared -- the source of what it transmits and
   * what it matches on. */
  prepared: PreparedExchange;
  /** The connection this run uses; only its destination is hashed. */
  connection: ProtocolConnectionConfig;
  /** The operator's `--log-file`, so the log keeps a copy of the surface. */
  logFile: string | undefined;
  log: ReturnType<typeof getLogger>;
  /** No terminal can answer a question on this run. */
  unattended: boolean;
}): void {
  const { prepared, connection, logFile, log, unattended } = params;
  // A zero-setup run authors no standardization: each field reads the column
  // its type infers, as the prepare step bound it. Its direct-mode metadata
  // declares every column of the header it read, in header order.
  showDisclosure({
    render: (emit) =>
      renderExchangeDisclosure(
        emit,
        prepared.linkageTerms,
        prepared.metadata,
        prepared.metadata.map((column) => column.name),
        undefined,
        "quickExchange",
      ),
    linkageTerms: prepared.linkageTerms,
    connection,
    logFile,
    log,
    unattended,
  });
}

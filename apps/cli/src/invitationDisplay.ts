import {
  turnUrlIsAllowed,
  webSocketRelayUrlIsAllowed,
} from "@alcove/connection-settings/connection";
import {
  builtInRuleChoiceStatement,
  CONSENT_BASIS_MARKERS,
  CONSENT_FACTS,
  COUNT_ONLY_DISCLOSURE_STATEMENT,
  DEDUPLICATE_ACCEPTOR_SETTABLE_SIDE_NOTE,
  DEDUPLICATE_ACCEPTOR_SIDE_NOTE,
  DEDUPLICATE_SHARED_RESULT_DISCLOSURE_STATEMENT,
  DEDUPLICATE_SOLE_RECEIVER_DISCLOSURE_STATEMENT,
  LESS_CERTAIN_KEY_COPY,
  ONE_FIELD_KEY_COPY,
  PROPOSED_NOT_APPLIED_NOTES,
  UNRECOGNIZED_TRANSFORM_NOTE,
} from "@alcove/core/consent/consentFacts";
import {
  MAX_DECLARED_NAMES_SHOWN,
  unshownDeclaredNamesLine,
} from "@alcove/core/consent/declaredNameBound";
import {
  LEGAL_AGREEMENT_FIELD_NOT_STATED,
  matchedFieldEntry,
  matchedFieldsWithColumns,
  summarizeInvitation,
} from "@alcove/core/consent/invitationSummary";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { localTimeText } from "@alcove/failure-causes/localTime";
import { partnerTermsApplyCommands } from "@alcove/failure-causes/partnerCommands";
import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  displayText,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  ALLOWED_RELAYS_SCOPE,
  KEPT_BY_ALLOWED_RELAYS,
  LEFT_OUT_BY_ALLOWED_RELAYS,
} from "./allowedRelays";
import { linkageStrategyNote } from "./linkageStrategyNote";
import { partnerCommandBlock } from "./partnerCommandLines";
import type { EndpointDirectories } from "@alcove/core/config/invitationFileHandling";
import { logFileSeparateFromStderr } from "./util/logging";
import { writePromptLine } from "./util/prompt";

import type { DialedBrokerHostAndPort } from "./connection/webrtc/brokerClient";
import type { PartnerPinReplacement } from "./config/acceptedPin";
import type {
  KeptConfigurationTake,
  KeptSettingDifference,
} from "./keptConfigurationTake";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ConsentFactId } from "@alcove/core/consent/consentFacts";
import type {
  InvitationKeySummary,
  InvitationSummary,
} from "@alcove/core/consent/invitationSummary";
import type { getLogger } from "@alcove/untrusted-text/logger";
import type { Displayable } from "@alcove/untrusted-text/sanitizeForDisplay";

/**
 * Where one rendered line of the consent surface is written. The renderer takes
 * this rather than a logger because where the surface has to appear depends on
 * whether the operator is about to be asked to consent to it --
 * {@link consentSurfaceSink} builds it for the asking and unattended paths alike.
 */
export type ConsentSurfaceSink = (line: string) => void;

/**
 * The level a consent line takes where the log records it. `info` is a surface
 * the log records at the level it is shown at; `warn` is for a line the run's
 * record has to hold even at a level that has already dropped the surface --
 * the notice an acceptance raises for an `--identity` its kept configuration
 * overrides, and the disclosure a self-authored exchange prints at every level
 * (`exchangeDisclosure.ts`), whose file copy would otherwise be the one thing
 * a raised level drops.
 */
export type ConsentSurfaceLevel = "info" | "warn";

/**
 * The sink a consent surface renders through, resolved from the operator's
 * diagnostic routing and whether the surface has to reach them whatever that
 * routing is.
 *
 * When `toPromptStream`, every line goes to {@link writePromptLine}
 * unformatted, regardless of `--log-level` and whether a terminal is
 * attached, plus the log at `level` when {@link logFileSeparateFromStderr}
 * (so the run's record gets a copy without a second print to the terminal).
 * That copy is an ordinary log line, so a `--log-level` above `level` leaves
 * the file without one while the printed copy stays whole -- a caller whose
 * surface prints at every level picks `level` accordingly. Otherwise lines are
 * ordinary diagnostic output at `level`, filtered by `--log-level` as usual.
 *
 * A caller passes it true for a surface a prompt is answered against, so
 * consent is never asked for terms this run did not show, and for one the
 * operator is owed on every run whatever they set.
 */
export function consentSurfaceSink(params: {
  log: ReturnType<typeof getLogger>;
  toPromptStream: boolean;
  level?: ConsentSurfaceLevel;
}): ConsentSurfaceSink {
  const { log, toPromptStream, level = "info" } = params;
  return (line: string) => {
    if (!toPromptStream) {
      log[level](line);
      return;
    }
    if (logFileSeparateFromStderr()) log[level](line);
    writePromptLine(line);
  };
}

/**
 * The label a classified fact takes: its own wording plus the terse basis
 * marker from the shared classification, standing in for the web consent
 * screen's styled tiering that a terminal has no budget for. The marker
 * sits on the first-party LABEL, before the value, so no partner-controlled
 * string can precede it or be read as holding it.
 *
 * An optional note joins the marker in the same parenthetical, for a label
 * whose value alone leaves a magnitude unstated; it must be first-party
 * text for the same reason.
 *
 * Shared with the disclosure a locally authored exchange shows before it runs
 * (`exchangeDisclosure.ts`), so one label cannot state a basis the other omits.
 */
export function marked(
  label: string,
  fact: ConsentFactId,
  note?: string,
): string {
  const basis = CONSENT_BASIS_MARKERS[CONSENT_FACTS[fact].basis];
  return `${label} (${note === undefined ? basis : `${basis}, ${note}`})`;
}

/**
 * The line the acceptance review shows under a relay whose invitation names a
 * registrar, `registrar` escaped in the summary: a run enrolls there before it
 * connects only when it allocates on that relay itself, not when traffic
 * reaches the relay only through the partner's relayed candidates
 * (`invitationRelayEnrollment.ts`), and then its operator sees this party's
 * address.
 */
export function invitationRelayRegistrarLine(registrar: Displayable): string {
  return (
    `A run registers this exchange at ${registrar} before it connects ` +
    "only when your side sets up its own connection on this relay, and " +
    "whoever runs that registrar then learns your network address."
  );
}

// The mark a TURN or WebSocket relay url of the invitation takes in the review
// under the kept configuration's `allowed_relays`; none where that setting is
// unset.
function allowedRelaysMark(
  kind: "turn" | "websocket",
  url: string,
  allowedRelays: ReadonlyArray<string> | undefined,
): string {
  if (allowedRelays === undefined) return "";
  const allowed =
    kind === "turn"
      ? turnUrlIsAllowed(url, allowedRelays)
      : webSocketRelayUrlIsAllowed(url, allowedRelays);
  return allowed
    ? ` (${KEPT_BY_ALLOWED_RELAYS})`
    : ` (${LEFT_OUT_BY_ALLOWED_RELAYS})`;
}

/**
 * The wording the outbound-send line takes when the acceptor's own
 * disclosed set is not yet determined at prompt time -- an offline
 * acceptance with no input file, so the resolved spec has no metadata to
 * prepare from.
 *
 * It names the checkpoint that resolves this later: `alcove exchange`
 * derives the set from the input file it is given (the config's metadata
 * if one was written, else the CSV header) and shows it for confirmation
 * before anything is sent. It also names the unattended case, where that
 * checkpoint is a refusal rather than a question.
 */
const OUTBOUND_SEND_FORWARD_REFERENCE = {
  value: "not yet known",
  note:
    "Determined from your input file when the exchange runs, which shows the " +
    "columns and asks you to confirm them before anything is sent; a run with " +
    "no terminal to ask on refuses instead of sending them.",
};

/**
 * The wording the outbound-send line takes when the invitation gives the
 * inviting party no result: the payload step sends an empty message in
 * place of any payload, so no column leaves this machine whatever the
 * input file holds, and listing one would overstate the disclosure the
 * `enforced` marker stands behind. The compatibility check enforces the
 * same direction acceptance mirrors into this party's own terms, so the
 * two cannot disagree.
 *
 * This case takes precedence over the not-yet-known and empty-set wordings
 * below: neither the input file nor an empty disclosure changes an answer
 * that depends only on whether the inviting party receives a result. Full
 * precedence argument: docs/notes/shared-consent-summary.md, "The
 * outbound-send line, and what it stands behind".
 */
const OUTBOUND_SEND_NO_PAYLOAD =
  "(none) - the inviting party receives no result, so no payload is sent";

/**
 * Render the coordination server an acceptance dials, for a line the
 * operator reads: the partner-supplied host escaped at this sink, the port
 * appended outside that escape.
 *
 * The port is safe unescaped: the broker-location resolver refuses one
 * outside 1-65535 before a location reaches here, so it is always this
 * side's own integer, never partner text. It sits outside the escape
 * because the escape truncates at a cap the host alone can already reach.
 *
 * Shared by the two sinks that name the server (the surface line and the
 * confirmation question), so neither can lose the port by re-escaping the
 * joined value.
 *
 * Returns {@link Displayable}, composed through {@link displayText}, so
 * dropping the escape is a compile error rather than a review catch; the
 * tag adds no bytes, so the rendered line is exactly what the template
 * produced.
 */
export function renderDialedBroker(
  broker: DialedBrokerHostAndPort,
): Displayable {
  return displayText`${redactAndSanitizeForDisplay(broker.host)}:${broker.port}`;
}

/**
 * States that this acceptance conducts the exchange itself, and where: the
 * one command both writes the configuration and dials, so the operator's
 * answer to the prompt below is the last checkpoint before their data
 * moves, on a locator they never typed.
 *
 * It heads the surface rather than sitting among the terms: the terms are
 * the inviting party's proposal, this is what THIS command does with them.
 * The prompt repeats the same locator, so it stays on screen at the
 * question.
 *
 * `brokerAuthority` is partner-supplied (the invitation's endpoint) and
 * reaches no display boundary of its own, so it is escaped here, at its
 * sink, behind a fixed first-party label like every other partner-
 * controlled value on this surface.
 */
function logAcceptanceRunsExchange(
  emit: ConsentSurfaceSink,
  brokerAuthority: DialedBrokerHostAndPort,
  promptFollows: boolean,
): void {
  emit(
    "This acceptance runs the exchange itself, through the coordination " +
      `server this invitation names: ${renderDialedBroker(brokerAuthority)}`,
  );
  emit(
    promptFollows
      ? "  Confirming connects to that server immediately and runs the " +
          "exchange from your input file, transmitting your linkage data on " +
          "the terms below; declining writes nothing and connects to nothing."
      : "  This run connects to that server immediately and runs the exchange " +
          "from your input file, transmitting your linkage data on the terms " +
          "below; --consent-to-terms recorded that consent in advance.",
  );
}

/**
 * The directory pair an acceptance takes from the invitation's endpoint,
 * whether this acceptance runs the exchange in it now (online) or records it in
 * the configuration it writes for a later `alcove exchange` (offline), and
 * whether the pair takes the place of the path in the acceptance's own URL.
 */
export interface EndpointDirectoriesOnSurface {
  directories: EndpointDirectories;
  runsExchange: boolean;
  replacesUrlPath: boolean;
  /** The run is from a kept configuration, on its connection rather than
   * one built from the acceptance's URL. */
  keptRun?: boolean;
}

/**
 * The two directory lines, each a fixed first-party label and then the
 * partner-supplied path escaped at this sink. Printed at the head of the
 * surface and again beneath the repeated decision block, so the paths are
 * on screen when the question is asked.
 */
function logEndpointDirectoryLines(
  emit: ConsentSurfaceSink,
  directories: EndpointDirectories,
): void {
  emit(
    "  inbound directory, where you read your partner's files: " +
      `${redactAndSanitizeForDisplay(directories.inboundPath)}`,
  );
  emit(
    "  outbound directory, where you write your files: " +
      `${redactAndSanitizeForDisplay(directories.outboundPath)}`,
  );
}

/**
 * States that this acceptance uses directories the invitation names, names
 * both, and says what confirming does with them: online, the run reads and
 * writes exchange files there and the configuration keeps them (a fresh one
 * records them, a kept one already holds them); offline, the configuration it
 * writes records them for `alcove exchange`. Where the pair takes the place of
 * the URL's path, it says so, and where a prompt follows names the arguments
 * that use the operator's own directories instead.
 */
function logEndpointDirectories(
  emit: ConsentSurfaceSink,
  {
    directories,
    runsExchange,
    replacesUrlPath,
    keptRun = false,
  }: EndpointDirectoriesOnSurface,
  promptFollows: boolean,
): void {
  const inPlaceOfUrlPath = replacesUrlPath
    ? ", in place of the path in your URL"
    : "";
  // With no prompt the acceptance goes on to write its configuration (and,
  // offline, its key file, which refuses a second acceptance), so only an edit
  // to that configuration changes the directories.
  const ownDirectories =
    keptRun && promptFollows
      ? "To use your own directories, decline and run again with " +
        "--outbound-path naming the one you write to."
      : replacesUrlPath && promptFollows
        ? "To use your own directories, decline and run again with your URL " +
          "naming the directory you read from, --outbound-path naming the one " +
          "you write to, and --retain-files."
        : "To use your own directories, edit the configuration's connection " +
          "block before " +
          (runsExchange && !promptFollows
            ? "the next 'alcove exchange'."
            : "running 'alcove exchange'.");
  if (runsExchange) {
    emit(
      "This acceptance runs the exchange in the two directories this " +
        `invitation names${inPlaceOfUrlPath}:`,
    );
    logEndpointDirectoryLines(emit, directories);
    emit(
      promptFollows
        ? "  Confirming runs the exchange in these directories, and your " +
            `configuration keeps them for later exchanges. ${ownDirectories}`
        : "  This run reads and writes the exchange files in these " +
            "directories, and your configuration keeps them for later " +
            "exchanges; --consent-to-terms recorded that consent in advance. " +
            ownDirectories,
    );
    return;
  }
  emit(
    "The configuration this acceptance writes uses the two directories this " +
      `invitation names${inPlaceOfUrlPath}:`,
  );
  logEndpointDirectoryLines(emit, directories);
  emit(
    promptFollows
      ? "  Confirming records these directories in your configuration, where " +
          `'alcove exchange' reads and writes the exchange files. ${ownDirectories}`
      : "  This acceptance records these directories in your configuration, " +
          "where 'alcove exchange' reads and writes the exchange files; " +
          `--consent-to-terms recorded that consent in advance. ${ownDirectories}`,
  );
}

/**
 * The heading above the repeated decision block on the prompting path, where the
 * question this block is answered against comes next.
 */
const REPEATED_FACTS_HEADING_BEFORE_PROMPT =
  "Before you accept, repeated from above:";

/**
 * The heading above the repeated decision block under `--consent-to-terms`, where
 * consent is already recorded and nothing follows to answer. The block beneath is
 * byte-identical to the prompting path's, which is what keeps both printings one
 * wording rather than two.
 */
const REPEATED_FACTS_HEADING_UNATTENDED = "Repeated from above:";

/**
 * What {@link displayInvitation} is shown for: an invitation being accepted,
 * or a terms update being applied to an established partnership. Only the
 * headings differ; the update's sender takes the inviting party's place in
 * every fact, as its terms take the invitation's.
 */
export type ConsentSurfaceKind = "invitation" | "update";

const SURFACE_HEADINGS: Record<
  ConsentSurfaceKind,
  { details: string; beforePrompt: string }
> = {
  invitation: {
    details: "Invitation details:",
    beforePrompt: REPEATED_FACTS_HEADING_BEFORE_PROMPT,
  },
  update: {
    details:
      "Terms update details (the party that sent the update is shown as " +
      "the inviting party):",
    beforePrompt: "Before you apply this update, repeated from above:",
  },
};

/**
 * Emits one indented line per entry, so a name containing the list separator
 * cannot be misread as two entries: `sanitizeForDisplay` neutralizes control,
 * bidi, and non-ASCII code points but leaves a printable ASCII comma intact, and
 * every list this renders holds partner- or operator-controlled names.
 */
function logList(
  emit: ConsentSurfaceSink,
  indent: string,
  entries: ReadonlyArray<string>,
): void {
  for (const entry of entries) emit(`${indent}- ${entry}`);
}

/** The label above the explanation of the less certain mark. */
export const LESS_CERTAIN_NOTE_LABEL = "why keys are marked less certain";

/**
 * What each CLI display adds after the explanation of the less certain mark:
 * the action that leaves such keys out, from where its reader stands.
 */
export const LESS_CERTAIN_REMEDY = {
  /** `alcove accept`, which takes the invitation's keys whole. */
  invitation: LESS_CERTAIN_KEY_COPY.acceptorRemedy,
  /** `alcove terms apply`, whose reader can decline the update. */
  update:
    "To leave them out, do not apply this update, and ask your partner for " +
    "one without them.",
  /** A quick exchange, which writes these keys whenever the file supplies
   * them. */
  quickExchange:
    "A quick exchange always uses these keys. To leave them out, write a " +
    "configuration with alcove init URL INPUT_FILE, delete them from " +
    "linkage_keys, and set the exchange up with alcove invite and alcove " +
    "accept.",
  /** `alcove invite` without a URL, which leaves a configuration and a key. */
  offlineInvitation:
    "To leave them out, withdraw this invitation, delete them from " +
    "linkage_keys in your configuration, and run alcove invite again.",
  /** `alcove invite` with a URL, which writes these keys whenever the file
   * supplies them. */
  onlineInvitation:
    "To leave them out, stop this command, write a configuration with " +
    "alcove init URL INPUT_FILE, delete them from linkage_keys, and run " +
    "alcove invite without a URL.",
  /** `alcove exchange`, whose partner runs the same keys. */
  configuredExchange:
    "To leave them out, delete them from linkage_keys in your configuration, " +
    "run alcove terms update, and have your partner apply what it prints. " +
    partnerCommandBlock(partnerTermsApplyCommands("@<file>")),
} as const;

/** The label above the remedy for keys on one field. */
export const ONE_FIELD_NOTE_LABEL = "keys on one field";

/**
 * The explanation of the less certain mark, printed once beneath a key list
 * holding a key marked so, in the words the web screens show behind their
 * info button, followed by `remedy`, one of {@link LESS_CERTAIN_REMEDY}.
 */
export function displayLessCertainNote(
  emit: ConsentSurfaceSink,
  remedy: string,
): void {
  emit(`  ${LESS_CERTAIN_NOTE_LABEL}:`);
  for (const line of `${LESS_CERTAIN_KEY_COPY.explanation} ${remedy}`.split(
    "\n",
  ))
    emit(`    ${line}`);
}

/**
 * One declared payload direction's column names, painted at most
 * {@link MAX_DECLARED_NAMES_SHOWN} deep and closed by the shared line
 * counting the names left out. Only the declared payload directions take
 * this bound; every other list {@link logList} renders is already bounded
 * at its source or is this party's own.
 *
 * The bound is on what is PAINTED: the direction's label, its "(none)"
 * case, and everything else the prompt derives from the declaration read
 * the whole set, so a cut list never understates what the operator is
 * consenting to ({@link declaredPayloadTotalNote}).
 *
 * The closing line has no bullet; a painted name always does
 * (`sanitizeForDisplay` neutralizes every control code point, so a name
 * cannot break its own line) -- that is what stops a declared name from
 * passing for the closing line.
 *
 * Known limit: a name padded to the terminal's wrap width can reproduce
 * the closing line's soft-wrapped shape at a matching width, since the
 * escape passes an ASCII space through untouched. The direction's own
 * heading states the true total above the first painted name regardless
 * ({@link declaredPayloadTotalNote}).
 */
function logDeclaredPayloadList(
  emit: ConsentSurfaceSink,
  indent: string,
  names: ReadonlyArray<string>,
): void {
  logList(emit, indent, names.slice(0, MAX_DECLARED_NAMES_SHOWN));
  const unshownCount = names.length - MAX_DECLARED_NAMES_SHOWN;
  if (unshownCount > 0)
    emit(`${indent}${unshownDeclaredNamesLine(unshownCount)}`);
}

/**
 * The magnitude note one declared payload direction's label takes: how many
 * names that direction's declaration holds, counted over the whole
 * declared set rather than the subset {@link logDeclaredPayloadList}
 * paints. The web consent screen states the same magnitude beside its
 * lists; this is the terminal's form of it.
 *
 * A count and a fixed word, like the closing line it corroborates: the
 * length of a partner-controlled list holds none of that list's free text,
 * so the label stays text the partner cannot reach.
 */
function declaredPayloadTotalNote(declaredCount: number): string {
  return `${declaredCount} declared`;
}

/**
 * One declared payload direction: its label marked with `fact` and the
 * declared total, then "(none)" for a declared empty set or the names
 * beneath it ({@link logDeclaredPayloadList}).
 */
function logDeclaredPayload(
  emit: ConsentSurfaceSink,
  label: string,
  fact: "inboundPayloadColumns" | "requestedPayloadColumns",
  names: ReadonlyArray<Displayable>,
): void {
  const markedLabel = marked(
    label,
    fact,
    declaredPayloadTotalNote(names.length),
  );
  if (names.length === 0) emit(`  ${markedLabel}: (none)`);
  else {
    emit(`  ${markedLabel}:`);
    logDeclaredPayloadList(emit, "    ", names);
  }
}

/**
 * The two candidate-set facts both consent surfaces state, the invitation
 * review and the disclosure a locally authored exchange shows, so neither
 * states one the other omits.
 *
 * Value-level matching multiplicity: a key element that splits its value
 * matches on each candidate, and the removal rule then decides how many
 * pairings result. Stated only where a `psi` exchange matches on the
 * candidates; a count-only exchange states its own line in its tier.
 *
 * Then what those several values group once both parties declare a
 * duplicate matching. Read from core's verdict over
 * every producer of a candidate set, so a swapped key order and a fuzzy
 * comparison state it where the split half alone is silent.
 */
export function logCandidateFacts(
  emit: ConsentSurfaceSink,
  summary: Pick<
    InvitationSummary,
    "fansOut" | "fanOutApplied" | "algorithm" | "candidateSetChainsGrouping"
  >,
): void {
  if (
    summary.fansOut &&
    summary.fanOutApplied &&
    summary.algorithm !== "psi-c"
  ) {
    emit(`  ${marked("several values per record", "fanOutCandidates")}:`);
    emit(`    ${CONSENT_FACTS.fanOutCandidates.note}`);
  }
  if (summary.candidateSetChainsGrouping) {
    emit(
      `  ${marked(
        "records grouped with no value in common",
        "candidateSetChainsGrouping",
      )}:`,
    );
    emit(`    ${CONSENT_FACTS.candidateSetChainsGrouping.note}`);
  }
}

/**
 * The declared matching rules of one linkage key: its ordered elements
 * with the field each derives from, the transforms it applies (each with
 * the plain-language consequence, its parameters, and any runtime
 * coercion), the fuzzy-comparison expansion it declares, and the swap the
 * key declares over two of them.
 *
 * Every value here arrives already escaped from {@link summarizeInvitation},
 * the single display boundary; nothing is escaped again (a second pass
 * would double a backslash in a partner name). The key's `id` -- the raw,
 * unsanitized key name -- stays untouched by design: `name` is the
 * displayable form.
 */
function displayLinkageKey(
  emit: ConsentSurfaceSink,
  key: InvitationKeySummary,
): void {
  emit(`    - ${key.name}`);
  // The derived field one-liner, above the declared rules: the only other
  // line at this key's own level besides the key's own (partner-authored)
  // name, so a heading scan does not read only inviter-chosen strings.
  // Each entry is a fixed compact label plus a fixed breadth marker. The one
  // partner text in it is a common ID's name, whose quotes a quote inside the
  // name cannot close, so the joined line cannot be misread across the
  // separator.
  emit(
    `      matches on: ${key.headerFields.join(" - ")}` +
      (key.swapHeaderMarker !== undefined ? ` ${key.swapHeaderMarker}` : "") +
      (key.lessCertainHeaderMarker !== undefined
        ? ` ${key.lessCertainHeaderMarker}`
        : ""),
  );
  if (key.oneField !== undefined)
    emit(`      ${ONE_FIELD_KEY_COPY.keyLine[key.oneField]}`);
  if (key.condition !== undefined) emit(`      ${key.condition}`);
  emit("      elements:");
  for (const element of key.elements) {
    emit(`        - ${element.fieldLabel}`);
    if (element.fuzzyComparison !== undefined)
      emit(
        `          also matches approximate variants (${element.fuzzyComparison})` +
          (element.fuzzyComparisonApplied
            ? ""
            : ` ${PROPOSED_NOT_APPLIED_NOTES.fuzzyComparisons}`),
      );
    for (const transform of element.transforms) {
      emit(`          transform: ${transform.function}`);
      // Lead with the plain matching consequence where there is one: the
      // literal slice phrase when faithful, else the glossary description.
      // An unrecognized function has neither and would otherwise print
      // like a recognized rule minus one line -- indistinguishable from
      // one Alcove understands. Mark it instead, so an unexplained rule
      // is as explicit as an inapplicable one.
      if (transform.effect !== undefined)
        emit(`            matches on ${transform.effect}`);
      else if (transform.description !== undefined)
        emit(`            ${transform.description}`);
      else emit(`            ${UNRECOGNIZED_TRANSFORM_NOTE}`);
      logList(emit, "            ", transform.params);
    }
  }
  if (key.hasSwap) {
    const swapNote =
      key.swap !== undefined
        ? `      swap: ${key.swap[0]} and ${key.swap[1]} may be matched in either order`
        : "      swap: two of these elements may be matched in either order";
    emit(swapNote);
  }
}

/**
 * The PII the linkage keys are computed over, each field with the data
 * standards the inviter commits it to.
 *
 * The categories the keys draw on are what the run computes, so they take
 * the enforced marker; the standards under them are the inviter's own
 * undertaking that Alcove warns about rather than filters on, so they sit
 * under their own trust-contingent heading rather than displaying as rules
 * the exchange applies. The allowed-character class is a partner-authored
 * regular expression, never paraphrased as a vetted allow-list -- a
 * crafted class (a leading `^` negation, a shorthand or bracket breakout)
 * admits a different set than it displays as. Its caveat is emitted once,
 * for the whole list, ahead of the first class it qualifies, so no class
 * is read before the note that it is unverified.
 */
function displayLinkageFields(
  emit: ConsentSurfaceSink,
  summary: InvitationSummary,
): void {
  if (summary.linkageFields.some((f) => f.allowedCharacters !== undefined)) {
    emit(
      `  ${marked("allowed-character patterns", "allowedCharacterPatterns")}:`,
    );
    emit(`    ${CONSENT_FACTS.allowedCharacterPatterns.note}`);
  }
  emit(`  ${marked("personal data used", "personalDataCategories")}:`);
  for (const field of summary.linkageFields) {
    emit(`    - ${field.label}`);
    const standards = [...field.constraints];
    if (field.allowedCharacters !== undefined)
      standards.push(`allowed characters: ${field.allowedCharacters}`);
    if (standards.length === 0) continue;
    emit(
      `      ${marked("declared data standards", "declaredDataStandards")}:`,
    );
    logList(emit, "        ", standards);
  }
}

/**
 * The entries of the matched on line, each common ID entry with the columns
 * of this party's input its field reads, after the field's name in the terms.
 * The column tells the operator which of their own IDs is compared.
 * `columnByField` is the binding `matchedFieldColumns` returns.
 */
function matchedOnEntries(
  linkageTerms: LinkageTerms,
  columnByField: ReadonlyMap<string, string>,
): Array<Displayable> {
  const commonIdColumns = new Map<string, string>();
  for (const { name, type } of linkageTerms.linkageFields) {
    const column = columnByField.get(name);
    if (type === "common_id" && column !== undefined)
      commonIdColumns.set(name, column);
  }
  return matchedFieldsWithColumns(linkageTerms, commonIdColumns).map((entry) =>
    matchedFieldEntry(
      entry,
      entry.columns.map((column) => redactAndSanitizeForDisplay(column)),
    ),
  );
}

/**
 * The count-only (`psi-c`) tier, printed beneath the algorithm line by the
 * accept display and by the run disclosure of `alcove exchange`, so an
 * operator reads the same facts whether the terms came from an invitation or
 * a configuration file. `bothPartiesReceive` is whether both parties are
 * entitled to the count, `countsCandidateSets` whether the terms declare a
 * key matching several values per record.
 */
export function logCountOnlyTier(
  emit: ConsentSurfaceSink,
  bothPartiesReceive: boolean,
  countsCandidateSets: boolean,
): void {
  emit(`    ${COUNT_ONLY_DISCLOSURE_STATEMENT}`);
  emit(`    ${CONSENT_FACTS.countOnlyResult.note}`);
  emit(
    `  ${marked("what a count-only exchange still discloses", "countOnlyRoundDisclosures")}:`,
  );
  emit(`    ${CONSENT_FACTS.countOnlyRoundDisclosures.note}`);
  if (countsCandidateSets) {
    emit(`  ${marked("several values per record", "countOnlyCandidateSets")}:`);
    emit(`    ${CONSENT_FACTS.countOnlyCandidateSets.note}`);
  }
  // Only where both parties are entitled to the count does one of them hold a
  // number it did not compute: where exactly one is entitled, that party is the
  // receiver by the role rule and computes its own, so the line would name a
  // report no run makes.
  if (bothPartiesReceive) {
    emit(
      `  ${marked("how the count reaches each of you", "countOnlyReportedCount")}:`,
    );
    emit(`    ${CONSENT_FACTS.countOnlyReportedCount.note}`);
  }
  // Last of the tier and never omitted: it is the bound on the guarantee the
  // headline states, and a reader who takes "only a number" for the safe option
  // is the reader this line is for.
  emit(
    `  ${marked("what a count-only exchange does not bound", "countOnlyInputChoice")}:`,
  );
  emit(`    ${CONSENT_FACTS.countOnlyInputChoice.note}`);
}

/**
 * @internal exported for testing
 *
 * The facts the acceptance decision turns on, printed by this one function
 * at both points the operator needs them: heading the terms, and again
 * immediately above the confirmation prompt. One function for both call
 * sites keeps the two printings byte-identical, so they cannot drift and
 * no check is needed to hold them in agreement.
 *
 * A count-only exchange puts its whole disclosure tier in this block
 * rather than the body below: under `psi-c` what the run discloses IS the
 * decision, so that is what the prompt must show.
 *
 * Every partner-controlled value keeps the treatment it has above:
 * preceded on its own line by a fixed first-party label, so none can begin
 * a line or manufacture one.
 */
export function logDecisionFacts(
  emit: ConsentSurfaceSink,
  summary: InvitationSummary,
  ownOutboundSend: ReadonlyArray<string> | undefined,
): void {
  // Lead with the acceptor's OWN outbound disclosure -- the columns it
  // will send the partner for matched records, its hardest-to-undo
  // consent -- before the inviter's proposed terms. `undefined` is the
  // not-yet-known case (no metadata resolved yet): name what resolves it
  // rather than assert a count. An empty array is a truthful "(none)", not
  // an assumed non-empty disclosure.
  const outboundLabel = marked("columns you will send", "outboundSend");
  const countOnly = summary.algorithm === "psi-c";
  // psi-c admits no payload in either direction (docs/spec/PSI_C.md,
  // PSI-C); the accept path already refuses a resolved metadata set that
  // disagrees (`assertCountOnlyTransmitsNoColumn`, applied in
  // validateAccept). This throw is the render-side safety check behind
  // that refusal, so printing "(none)" here can never mask a disclosure
  // that actually happens.
  if (countOnly && (ownOutboundSend?.length ?? 0) > 0)
    throw new InternalConsistencyError(
      "count-only exchange resolved a non-empty outbound column set: a psi-c " +
        "run sends no payload in either direction",
    );
  // The mirror check on what the INVITATION declares (printed below as
  // the received/requested column blocks): a psi-c document declaring a
  // send or receive asks for the payload movement the algorithm refuses.
  // The invitation is partner-controlled, so this side cannot assume the
  // authoring refusal ran; it can only assume its own decode applies the
  // same rule (`LinkageTermsSchema`). Checked in both directions.
  if (
    countOnly &&
    ((summary.payload?.send.length ?? 0) > 0 ||
      (summary.payload?.receive.length ?? 0) > 0)
  )
    throw new Error(
      "count-only terms declare a payload column: a psi-c run moves no " +
        "payload in either direction",
    );
  if (countOnly) {
    // A count-only exchange moves no payload in either direction whoever
    // receives the count, so the reason is the shared tier sentence below,
    // not `OUTBOUND_SEND_NO_PAYLOAD` (which covers a different case: an
    // entitled inviter who still receives nothing).
    emit(`  ${outboundLabel}: (none)`);
    emit(`    ${CONSENT_FACTS.countOnlyNoPayload.note}`);
  } else if (!summary.inviterReceivesOutput)
    emit(`  ${outboundLabel}: ${OUTBOUND_SEND_NO_PAYLOAD}`);
  else if (ownOutboundSend === undefined) {
    emit(`  ${outboundLabel}: ${OUTBOUND_SEND_FORWARD_REFERENCE.value}`);
    emit(`    ${OUTBOUND_SEND_FORWARD_REFERENCE.note}`);
  } else if (ownOutboundSend.length === 0)
    emit(`  ${outboundLabel}: (none) - only matched records`);
  else {
    emit(`  ${outboundLabel}:`);
    logList(
      emit,
      "    ",
      ownOutboundSend.map((column) => redactAndSanitizeForDisplay(column)),
    );
  }

  emit(
    `  ${marked("inviting party", "invitingParty")}: ${summary.invitingParty}`,
  );
  emit(`    ${CONSENT_FACTS.invitingParty.note}`);
  emit(`  ${marked("PSI algorithm", "algorithm")}: ${summary.algorithm}`);
  // A count-only algorithm states a disclosure guarantee, so its
  // qualifying tier sits with the headline it bears on, not further down.
  // `COUNT_ONLY_DISCLOSURE_STATEMENT` is shared wording, not shared
  // placement: the web screen uses it as the matching-method headline,
  // this prompt prints it beneath the algorithm name.
  if (countOnly)
    logCountOnlyTier(
      emit,
      summary.inviterReceivesOutput && summary.inviterSharesResult,
      summary.countOnlyCandidateSets,
    );

  // What outlives the run: an acceptor is agreeing to a permanent
  // transcript at the rendezvous location, so this belongs in the decision
  // block, not the terms. Printed wherever the invitation discloses retain
  // mode -- declared, or entailed by a split-directory endpoint this
  // accept would seed the mode from. Prints nothing for delete mode or an
  // undeclared strategy naming no such endpoint.
  //
  // The fact is repeated here; its caveat is not -- displayInvitation
  // prints the caveat once, beneath this block's first printing, never an
  // abridged stand-in. Full accounting of the printed-twice budget:
  // docs/notes/shared-consent-summary.md, "A fact repeated, a caveat
  // stated once".
  //
  // Last of the block so the caveat lands directly under the line it
  // explains; the accept unit suite checks that adjacency, not this
  // comment.
  if (summary.disclosesRetainedFiles)
    emit(
      `  ${marked("exchange files", "retainedFiles")}: kept as a permanent ` +
        "transcript, not deleted after the run",
    );
}

/**
 * @internal exported for testing
 *
 * Prints, before the acceptance prompt, everything the operator is
 * consenting to: their own outbound disclosure first, then every term of
 * the inviter's proposal that decides what is matched or disclosed.
 *
 * `emit` is a parameter rather than a logger because where the surface has
 * to land differs by path: the terminal the y/N question is asked on
 * during prompting, ordinary diagnostic output otherwise. Build it with
 * {@link consentSurfaceSink}; operator-facing behavior is documented in
 * docs/CLI.md, under acceptance.
 *
 * The inviter's terms are read through `summarizeInvitation`, the same
 * display model the web consent screen renders from, and classified
 * through `CONSENT_FACTS`, which supplies each label's basis marker and
 * caveat -- so neither surface decides for itself what is enforced or what
 * to say about it. A term this build does not apply is marked proposed,
 * in the shared wording; a term that widens disclosure includes the
 * shared statement of what it costs.
 *
 * `ownOutboundSend` is the columns THIS party will disclose to the partner
 * for matched records: `disclosedColumnNames` over the acceptor's own
 * resolved metadata, the same set `preparePayload` transmits, so the
 * prompt cannot overstate what leaves this machine. `undefined` means that
 * set is not yet determined ({@link OUTBOUND_SEND_FORWARD_REFERENCE}); an
 * empty array means the acceptor discloses nothing. Neither is rendered
 * when the invitation gives the inviting party no result
 * ({@link OUTBOUND_SEND_NO_PAYLOAD}). Escaped here, at its sink, since
 * these are operator-file strings with no display boundary of their own.
 *
 * `promptFollows` selects only the heading above the repeated decision
 * block and the tense of the run statement; the block itself renders
 * byte-identical either way.
 *
 * `runsExchangeThrough` is the coordination server a self-conducting
 * acceptance will dial, present on that path alone
 * ({@link logAcceptanceRunsExchange}).
 *
 * `endpointDirectories` is the directory pair an acceptance takes from the
 * invitation's endpoint, present only when it does
 * ({@link logEndpointDirectories}).
 *
 * `allowedRelays` is the `allowed_relays` of the configuration the acceptance
 * keeps, which governs every later run: each of the invitation's TURN urls is
 * marked kept or left out by it. Absent, no url is marked.
 *
 * `pinReplacement` is the partner fingerprint the kept configuration pins and
 * the different one the invitation states, present only when accepting
 * replaces the first with the second ({@link logPartnerPinReplacement}).
 *
 * `partnerSigns` is set where the invitation states the inviter's signing
 * fingerprint and the configuration the acceptance writes or keeps does not
 * sign ({@link logPartnerSigns}). `signingKeyElsewhere` beside it is set where
 * the signing key goes elsewhere ({@link SIGN_ELSEWHERE_STEP}). `firstPin` is
 * the partner fingerprint accepting pins where the configuration pins none, set
 * where no other line states it ({@link firstPinWords}).
 *
 * `keptConfigurationTake` is what taking the invitation into a kept
 * configuration and its stored key writes, present only on such a take
 * ({@link logKeptConfigurationTake}).
 *
 * `keptRunWrites` is what a run from a kept configuration with no take
 * writes into it at first contact ({@link logKeptRunWrites}).
 *
 * `ownColumnByField` is the column of this party's input each matched linkage
 * field reads, by field name, present only where an input file was given
 * ({@link matchedOnEntries}).
 *
 * `ownSideGrouped` is set where this party's own terms group its records, so
 * the grouping note does not say they are never grouped.
 */
export function displayInvitation(params: {
  token: Parameters<typeof summarizeInvitation>[0];
  ownOutboundSend: ReadonlyArray<string> | undefined;
  emit: ConsentSurfaceSink;
  promptFollows: boolean;
  runsExchangeThrough?: DialedBrokerHostAndPort;
  endpointDirectories?: EndpointDirectoriesOnSurface;
  surface?: ConsentSurfaceKind;
  allowedRelays?: ReadonlyArray<string>;
  pinReplacement?: PartnerPinReplacement;
  partnerSigns?: boolean;
  signingKeyElsewhere?: boolean;
  firstPin?: string;
  keptConfigurationTake?: KeptConfigurationTakeOnSurface;
  keptRunWrites?: KeptRunWritesOnSurface;
  ownColumnByField?: ReadonlyMap<string, string>;
  ownSideGrouped?: boolean;
  beforeRepeatedFacts?: () => void;
}): void {
  const {
    token,
    ownOutboundSend,
    emit,
    promptFollows,
    runsExchangeThrough,
    endpointDirectories,
    surface = "invitation",
    allowedRelays,
    pinReplacement,
    partnerSigns = false,
    signingKeyElsewhere = false,
    firstPin,
    keptConfigurationTake,
    keptRunWrites,
    ownColumnByField,
    ownSideGrouped = false,
    beforeRepeatedFacts,
  } = params;
  const summary = summarizeInvitation(token);
  if (runsExchangeThrough !== undefined)
    logAcceptanceRunsExchange(emit, runsExchangeThrough, promptFollows);
  if (endpointDirectories !== undefined)
    logEndpointDirectories(emit, endpointDirectories, promptFollows);
  emit(SURFACE_HEADINGS[surface].details);
  logDecisionFacts(emit, summary, ownOutboundSend);
  // The retain fact's shared caveat, once, directly under the block's own
  // last line, which is the fact it explains: the half of that fact the
  // run does not hold -- what becomes of the transcript afterwards, and
  // what the location shows anyone who can read it -- so it belongs in the
  // outline an acceptor reads through, not the block, which states the
  // fact itself at one line.
  if (summary.disclosesRetainedFiles)
    emit(`    ${CONSENT_FACTS.retainedFiles.note}`);
  // Named before consent because accepting sets this party's run to contact
  // it: the urls are the partner's, escaped in the summary.
  if (summary.relay !== undefined) {
    emit(`  ${marked("relay your partner named", "invitationRelay")}:`);
    // The summary's urls are the endpoint's, escaped, in the endpoint's order.
    const rawRelay =
      token.connectionEndpoint?.channel === "webrtc"
        ? token.connectionEndpoint.relay
        : undefined;
    const rawTurn = rawRelay?.turn ?? [];
    summary.relay.turn.forEach((url, index) =>
      emit(
        `    TURN ${url}${allowedRelaysMark("turn", rawTurn[index] ?? "", allowedRelays)}`,
      ),
    );
    for (const url of summary.relay.stun) emit(`    STUN ${url}`);
    if (summary.relay.websocket !== undefined)
      emit(
        `    WebSocket relay ${summary.relay.websocket}` +
          allowedRelaysMark(
            "websocket",
            rawRelay?.websocket ?? "",
            allowedRelays,
          ),
      );
    if (summary.relay.registrar !== undefined)
      emit(`    ${invitationRelayRegistrarLine(summary.relay.registrar)}`);
    emit(`    ${CONSENT_FACTS.invitationRelay.note}`);
    // The shared note names neither app's setting; the CLI's is named here.
    if (allowedRelays !== undefined) emit(`    ${ALLOWED_RELAYS_SCOPE}`);
  }
  // The linkage strategy is a mandatory-consistency term like the
  // algorithm, and single-pass is disclosure-affecting -- the critical
  // thing the acceptor consents to here -- so show it as written plus the
  // note for what the run does with it: the disclosure-tradeoff note for a
  // single-pass run, never for count-only terms, which run the cascade's
  // rounds (docs/spec/PSI_C.md, PSI-C). The value is a schema enum, not
  // partner free text; the note is shared with the inviter's selection
  // surface so both parties read identical framing.
  emit(
    `  ${marked("linkage strategy", "linkageStrategy")}: ` +
      summary.linkageStrategy,
  );
  const strategyNote = linkageStrategyNote(summary);
  if (strategyNote !== undefined) emit(`    ${strategyNote}`);
  // Stated from the accepting party's perspective: YOU receive iff the
  // inviter shares, and the inviter receives iff its terms expect output --
  // so a one-sided invitation tells the acceptor plainly whether it gets a
  // result, rather than leaving it to invert the "shares with partner" bit.
  //
  // The partner's fact follows the VALUE: a partner that receives is one the
  // run delivers to, its USE of the result resting on the agreement, while a
  // partner that does not is the sender role resolution seats, sent none of
  // this party's columns.
  emit(
    `  ${marked("you will receive the result", "viewerReceivesResult")}: ` +
      (summary.inviterSharesResult ? "yes" : "no"),
  );
  if (!summary.inviterSharesResult)
    emit(`    ${CONSENT_FACTS.viewerReceivesNoResult.note}`);
  emit(
    `  ${marked(
      "the inviting party will receive the result",
      summary.inviterReceivesOutput
        ? "partnerReceivesResult"
        : "partnerReceivesNoResult",
    )}: ` + (summary.inviterReceivesOutput ? "yes" : "no"),
  );
  if (summary.inviterReceivesOutput)
    emit(`    ${CONSENT_FACTS.partnerReceivesResult.note}`);
  // The honest-helper membership disclosure: what a partner entitled to no
  // result still learns, however honestly it behaves.
  //
  // Gated on the algorithm: by the role rule the non-receiving party of a
  // count-only run is the SENDER, which computes nothing from the round
  // and is sent no count-report frame (docs/spec/PSI_C.md, PSI-C), so
  // it learns no membership of its own records. What a count-only run
  // does disclose is the tier `logDecisionFacts` prints above.
  //
  // Under `psi`, WHICH of the two sentences prints follows core's
  // resolution of the run (`inviterTableWithheld`), never a reading of the
  // strategy and the payload declaration made here: the single-pass
  // combination the exchange closes leaves the partner's process no
  // membership to learn, so the disclosure sentence would overstate it.
  if (!summary.inviterReceivesOutput && summary.algorithm !== "psi-c") {
    const fact = summary.inviterTableWithheld
      ? "partnerOwnMembershipWithheld"
      : "partnerLearnsOwnMembership";
    emit(
      `  ${marked("what your partner learns about its own records", fact)}:`,
    );
    emit(`    ${CONSENT_FACTS[fact].note}`);
  }
  emit(
    `  ${marked("duplicate matches", "duplicateMatches")}: ` +
      (summary.deduplicate
        ? "more than one of the inviting party's records may match a single one of the accepting party's records"
        : "each of the inviting party's records matches at most one of the accepting party's records"),
  );
  // What a deduplicating match reveals that a one-to-one match does not,
  // beneath the headline it qualifies -- shared wording with the web
  // consent screen. Printed only for a deduplicating invitation, since a
  // one-to-one exchange discloses no grouping. WHICH sentence prints
  // follows the output shape: this party reads it where the inviter
  // shares the result, and reads nothing where the inviter is the sole
  // receiver. The direction note follows at the same level: the setting is
  // the inviting party's own, and which note prints follows this party's own
  // side (`ownSideGrouped`).
  //
  // Gated on `deduplicateApplied` too: an invitation whose strategy matches
  // no deduplicating cardinality is refused at acceptance
  // (`assertDeduplicateImplemented`), so a grouping statement here would
  // describe a run that does not happen.
  if (summary.deduplicate && summary.deduplicateApplied) {
    emit(
      `    ${
        summary.inviterSharesResult
          ? DEDUPLICATE_SHARED_RESULT_DISCLOSURE_STATEMENT
          : DEDUPLICATE_SOLE_RECEIVER_DISCLOSURE_STATEMENT
      }`,
    );
    // The sole-receiver statement covers the withholding this client
    // makes; what the exchange itself does with the grouping is the
    // separate fact beside it, read from the shared table with its own
    // basis. WHICH of the two prints follows core's resolution of the run
    // (`acceptorTableWithheld`), never a reading of the strategy and the
    // payload request made here. Printed only in that shape: where the
    // inviter shares the result, this party already sees the grouping
    // directly.
    if (!summary.inviterSharesResult)
      emit(
        `    ${
          CONSENT_FACTS[
            summary.acceptorTableWithheld
              ? "duplicateGroupingWithheld"
              : "duplicateGroupingDisplayLimit"
          ].note
        }`,
      );
    emit(
      `    ${ownSideGrouped ? DEDUPLICATE_ACCEPTOR_SETTABLE_SIDE_NOTE : DEDUPLICATE_ACCEPTOR_SIDE_NOTE}`,
    );
  }

  // Beside the record-level line above since the two are easily read as one.
  // An invitation holds only the element transforms, never the inviter's own
  // standardization, so the fan-out is the one the terms declare. The grouping
  // line is stated whichever value this party's side has: it is conditional on
  // the pair, and this party can set its side in its configuration file later.
  logCandidateFacts(emit, summary);

  // The fields the keys actually match on, one short line ahead of the two
  // long matching blocks, so the single fact consent most depends on stays
  // clear without scrolling back through the keys and their combinations.
  // Each entry is a fixed compact label, and for a common ID this party's
  // own column name, so the joined line holds no partner text.
  if (summary.matchedFields.length > 0)
    emit(
      `  ${marked("matched on", "matchedFields")}: ` +
        (ownColumnByField === undefined
          ? summary.matchedFields
          : matchedOnEntries(token.linkageTerms, ownColumnByField)
        ).join(", "),
    );

  if (summary.builtInRuleChoice !== undefined) {
    emit(`  ${marked("built-in rules", "builtInRuleChoice")}:`);
    emit(`    ${builtInRuleChoiceStatement(summary.builtInRuleChoice)}`);
  }

  // The short, high-level field list precedes the long key list: the keys enumerate
  // the combinations OF these fields, and on a terminal the block printed second is
  // the one that scrolls the first off the screen.
  displayLinkageFields(emit, summary);
  emit(`  ${marked("linkage keys", "linkageKeys")}:`);
  for (const key of summary.linkageKeys) displayLinkageKey(emit, key);
  if (summary.linkageKeys.some((key) => key.lessCertain))
    displayLessCertainNote(emit, LESS_CERTAIN_REMEDY[surface]);
  // A one-field key also marked less certain takes the remedy from the less
  // certain note above.
  if (
    summary.linkageKeys.some(
      (key) => key.oneField !== undefined && !key.lessCertain,
    )
  ) {
    emit(`  ${ONE_FIELD_NOTE_LABEL}:`);
    emit(`    ${LESS_CERTAIN_REMEDY[surface]}`);
  }

  // What this party will RECEIVE: the inviter's `payload.send`, which an
  // acceptance mirrors into this party's `payload.receive` and every terms
  // exchange compares against the send set the inviter's run states. An unset
  // send, or an invitation that hands this party no result, is omitted, so a
  // bare "(none)" is always a declared empty set.
  if (summary.payload?.sendDeclared === true)
    logDeclaredPayload(
      emit,
      "columns you will receive",
      "inboundPayloadColumns",
      summary.payload.send,
    );
  // The opposite direction: the columns the inviter requests FROM this party for
  // matched records -- what YOU may send. Same declaration gate as above: an absent
  // receive reconciles lazily (the inviter takes whatever your metadata discloses)
  // and prints nothing, so the "(none)" a declared empty set prints is the inviter
  // asking for no column rather than asking for none in particular.
  if (summary.payload?.receiveDeclared === true)
    logDeclaredPayload(
      emit,
      "columns the inviting party requests from you",
      "requestedPayloadColumns",
      summary.payload.receive,
    );

  if (summary.legalAgreement !== undefined) {
    emit(`  ${marked("legal agreement", "legalAgreement")}:`);
    emit(`    reference: ${summary.legalAgreement.reference}`);
    // "stated purpose", not "purpose": the value is partner-authored free text,
    // sanitized but never vetted -- only byte-compared against this party's own copy
    // at exchange time -- so the label marks it as partner-attested.
    emit(
      `    stated purpose: ${summary.legalAgreement.purpose ?? LEGAL_AGREEMENT_FIELD_NOT_STATED}`,
    );
    emit(
      `    agreement valid through: ${summary.legalAgreement.expirationDate ?? LEGAL_AGREEMENT_FIELD_NOT_STATED}`,
    );
  }

  if (summary.expires !== undefined)
    emit(
      `  ${marked("expires", "invitationExpiry")}: ` +
        localTimeText(summary.expires),
    );

  // Only this block, the two directory lines where the invitation supplies
  // them, and a pin replacement print after this, so the prompt is answered
  // against these facts, not the tail of the key list; the directory lines
  // and the pin replacement come last so they are on screen at the
  // question. Both headings say
  // "repeated" since the block introduces nothing new; only the framing
  // differs -- with no prompt following, a heading suggesting a decision
  // follows would be wrong.
  beforeRepeatedFacts?.();
  emit(
    promptFollows
      ? SURFACE_HEADINGS[surface].beforePrompt
      : REPEATED_FACTS_HEADING_UNATTENDED,
  );
  logDecisionFacts(emit, summary, ownOutboundSend);
  if (endpointDirectories !== undefined)
    logEndpointDirectoryLines(emit, endpointDirectories.directories);
  const pin =
    firstPin === undefined ? undefined : firstPinWords(firstPin, promptFollows);
  if (partnerSigns) logPartnerSigns(emit, signingKeyElsewhere, pin);
  else if (pin !== undefined) emit(`  signing.partner_fingerprint: ${pin}`);
  if (pinReplacement !== undefined)
    logPartnerPinReplacement(emit, pinReplacement, promptFollows);
  if (keptConfigurationTake !== undefined)
    logKeptConfigurationTake(emit, keptConfigurationTake, promptFollows);
  else if (keptRunWrites !== undefined) logKeptRunWrites(emit, keptRunWrites);
}

/** A take as the consent surface names it: the take, and the paths of the
 * configuration and key it writes, operator text already escaped. */
export interface KeptConfigurationTakeOnSurface {
  take: KeptConfigurationTake;
  configPath: Displayable;
  keyLocation: Displayable;
  /** The signing identity file `accept --identity-file` writes, with
   * `signing.mode: certificate`; absent where the take leaves signing. */
  signingIdentityFile?: Displayable;
  /** The signing identity at the default location the take signs with,
   * with `signing.mode: certificate` and no `signing.identity_file`. */
  signingIdentityDefault?: Displayable;
  /** Accepting makes the signing identity the take names. */
  signingIdentityMade?: boolean;
  /** The acceptance runs the exchange from the two once the take is
   * written. */
  runsExchange?: boolean;
  /** What that run writes into the configuration on its first contact. */
  runWrites?: KeptRunWrites;
}

/** The records a run from a kept configuration writes on its first contact
 * with the partner, as `alcove exchange` writes them. */
export interface KeptRunWrites {
  /** `signing.partner_fingerprint`, pinned to the partner's certificate. */
  pinsPartner: boolean;
  /** `linkage_terms.payload.receive`, filled from the partner's send set. */
  fillsReceive: boolean;
}

/** What a run from a kept configuration writes into it, on a surface with
 * no take: the configuration's path, already escaped, and the writes. */
export interface KeptRunWritesOnSurface {
  configPath: Displayable;
  writes: KeptRunWrites;
}

function logKeptRunWriteLines(
  emit: ConsentSurfaceSink,
  writes: KeptRunWrites | undefined,
): void {
  if (writes?.pinsPartner === true)
    emit(
      "  signing.partner_fingerprint: set by the exchange to the fingerprint " +
        "your partner presents at first contact",
    );
  if (writes?.fillsReceive === true)
    emit(
      "  linkage_terms.payload.receive: set by the exchange to the columns " +
        "your partner sends",
    );
}

/**
 * What a run from a kept configuration that takes no invitation into it
 * writes there at first contact, under a line naming the configuration;
 * nothing where it writes neither record.
 */
function logKeptRunWrites(
  emit: ConsentSurfaceSink,
  { configPath, writes }: KeptRunWritesOnSurface,
): void {
  if (!writes.pinsPartner && !writes.fillsReceive) return;
  emit(
    `The exchange this acceptance runs writes into the configuration at ${configPath}:`,
  );
  logKeptRunWriteLines(emit, writes);
}

/** The label of each setting a kept configuration keeps where the invitation
 * names another. */
export const KEPT_SETTING_LABEL: Readonly<
  Record<KeptSettingDifference["setting"], string>
> = {
  sftpServer: "SFTP server",
  folder: "folder",
  sftpRelay: "SFTP relay",
  coordinationServer: "coordination server",
};

/**
 * What taking the invitation into a kept configuration writes, last before
 * the question so it is on screen there: the secret it replaces and the
 * expiry it is held to, each record and retain-mode setting of the
 * configuration it writes, and each setting the invitation names
 * differently, which the configuration keeps. Where the acceptance then runs
 * the exchange, its first line says so. Every value but the configuration's
 * own paths is escaped here.
 */
function logKeptConfigurationTake(
  emit: ConsentSurfaceSink,
  {
    take,
    configPath,
    keyLocation,
    signingIdentityFile,
    signingIdentityDefault,
    signingIdentityMade = false,
    runsExchange = false,
    runWrites,
  }: KeptConfigurationTakeOnSurface,
  promptFollows: boolean,
): void {
  emit(
    (promptFollows ? "Accepting" : "This acceptance") +
      ` takes this invitation into the configuration at ${configPath}` +
      (runsExchange ? ", then runs the exchange from it at once:" : ":"),
  );
  emit(
    `  shared secret: the one stored in ${keyLocation} is replaced by the ` +
      "invitation's",
  );
  emit(
    take.next.expires === undefined
      ? "  the new secret expires: never"
      : `  the new secret expires: ${sanitizeForDisplay(localTimeText(take.next.expires))}`,
  );
  if (take.setsPin !== undefined)
    emit(
      "  signing.partner_fingerprint: set to the invitation's, " +
        sanitizeForDisplay(take.setsPin),
    );
  const made = signingIdentityMade
    ? "; accepting makes your signing key there"
    : "";
  if (signingIdentityFile !== undefined)
    emit(
      "  signing.mode: set to certificate, with signing.identity_file " +
        `${signingIdentityFile}${made}`,
    );
  if (signingIdentityDefault !== undefined)
    emit(
      "  signing.mode: set to certificate, signing with your signing " +
        `key at ${signingIdentityDefault}${made}`,
    );
  if (take.recordsPartnerDeduplicate !== undefined)
    emit(
      "  expected_partner_deduplicate: set to " +
        String(take.recordsPartnerDeduplicate),
    );
  if (take.relayChange === "set")
    emit(
      "  connection.invitation_relay: set to the relay this invitation names",
    );
  if (take.relayChange === "removed")
    emit(
      "  connection.invitation_relay: removed, since this invitation names no " +
        "relay",
    );
  for (const setting of take.retainModeSettings ?? [])
    emit(
      `  connection.options.${setting}: set to true, as this invitation ` +
        "requires",
    );
  for (const { setting, invitation, kept } of take.keptSettings)
    emit(
      `  the invitation names a different ${KEPT_SETTING_LABEL[setting]}, ` +
        `${redactAndSanitizeForDisplay(invitation)}; your configuration keeps ` +
        `${redactAndSanitizeForDisplay(kept)}`,
    );
  if (runsExchange) logKeptRunWriteLines(emit, runWrites);
  emit(
    "  Nothing else in the configuration changes." +
      (promptFollows
        ? " Decline to leave the configuration and its key as they are" +
          (runsExchange ? " and connect to nothing." : ".")
        : ""),
  );
}

/**
 * What this party sets to sign receipts, so a partner that signs does not
 * refuse the exchange ({@link SIGN_TOO_STEP}), for the lines that say so.
 */
export const SIGN_TOO_STEP =
  "turn signed receipts on with 'alcove config set " +
  "signing.mode=certificate', which makes your signing key if you have none";

/** {@link SIGN_TOO_STEP} where the signing key goes elsewhere than where the
 * acceptance would make it: it may not be written there, or the operator
 * answered no to an offer with a line about a shared folder. */
const SIGN_ELSEWHERE_STEP =
  "turn signed receipts on with 'alcove config set " +
  "signing.identity_file=PATH signing.mode=certificate', with PATH another " +
  "place for your signing key";

/** The sentence saying accepting pins the partner's signing `fingerprint`,
 * escaped here. */
function firstPinWords(fingerprint: string, promptFollows: boolean): string {
  return (
    (promptFollows ? "Accepting" : "This acceptance") +
    " pins your partner's signing fingerprint, " +
    `${sanitizeForDisplay(fingerprint)}, from the invitation.`
  );
}

/**
 * The line saying the partner signs receipts where the configuration the
 * acceptance writes or keeps does not, so the exchange is refused until this
 * party signs too, with the sentence `pin` where accepting pins the partner's
 * first fingerprint.
 */
function logPartnerSigns(
  emit: ConsentSurfaceSink,
  keyElsewhere: boolean,
  pin: string | undefined,
): void {
  emit(
    "  signing.mode: your partner signs receipts, so the " +
      "exchange is refused until you sign too: " +
      (keyElsewhere ? SIGN_ELSEWHERE_STEP : SIGN_TOO_STEP) +
      (pin === undefined ? "" : `. ${pin}`),
  );
}

/**
 * The partner signing fingerprint accepting replaces, and the invitation's
 * that replaces it. Both are escaped at this sink, like every other
 * partner-supplied value on the surface.
 */
function logPartnerPinReplacement(
  emit: ConsentSurfaceSink,
  { pinned, invitation }: PartnerPinReplacement,
  promptFollows: boolean,
): void {
  emit(
    (promptFollows ? "Accepting" : "This acceptance") +
      " replaces the signing fingerprint your configuration pins for your " +
      "partner:",
  );
  emit(`  on file:            ${sanitizeForDisplay(pinned)}`);
  emit(`  in this invitation: ${sanitizeForDisplay(invitation)}`);
  if (promptFollows)
    emit(
      "  Decline if you did not expect your partner's signing key to " +
        "change.",
    );
}

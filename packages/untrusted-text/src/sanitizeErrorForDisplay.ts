import { errorMessage } from "@alcove/errors/errors";
import {
  annotate,
  annotationKey,
  annotationOf,
  MAX_ERROR_CAUSE_DEPTH,
} from "@alcove/errors/failureAnnotation";
import { BIDI_CONTROL_PATTERN } from "./nameControls.ts";
import {
  displaySpansOf,
  operatorSuppliedSpans,
  operatorSuppliedValue,
} from "./operatorSuppliedText.ts";
import type {
  DisplaySpan,
  MessageWithOperatorText,
  OperatorSuppliedText,
} from "./operatorSuppliedText.ts";
import {
  boundRawFragmentForFit,
  clipToRenderedCost,
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  DISPLAY_TRUNCATION_MARKER,
  renderedDisplayCost,
  renderOperatorSuppliedSpanText,
  replaceControlCharactersForDisplay,
  sanitizeForDisplay,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "./sanitizeForDisplay.ts";
import type {
  Displayable,
  SanitizeForDisplayOptions,
} from "./sanitizeForDisplay.ts";

export { MAX_ERROR_CAUSE_DEPTH };

/**
 * Marker {@link sanitizeErrorForDisplay} appends to the last link it renders
 * when the walk stops at {@link MAX_ERROR_CAUSE_DEPTH} with the chain still
 * running. Holds no count: counting the remainder means walking it.
 *
 * Plain ASCII, so it is not authenticated: a link ending in the same text
 * renders identically. A copy can claim a loss that did not happen but cannot
 * conceal one that did, so the marker's absence is what an operator can rely
 * on (docs/spec/DISPLAY_REDACTION.md#message-display-budgets).
 * @internal
 */
export const CAUSE_DEPTH_ELISION_MARKER = "...[further causes elided]";

/**
 * {@link CAUSE_DEPTH_ELISION_MARKER} as it sits on a rendered chain's last
 * link; the renderer and the re-render in {@link sanitizeErrorChainLinks} both
 * write and look for it through this constant.
 */
const ELISION_SUFFIX = ` ${CAUSE_DEPTH_ELISION_MARKER}`;

/**
 * Separator placed between an error's message and each chained `cause`
 * message. Its leading newline is the one control character this module emits
 * itself; every message byte is escaped by {@link sanitizeForDisplay} before
 * the join, so no message can forge a `caused by:` boundary and
 * {@link sanitizeErrorChainLinks} can split on this text. A kept break
 * ({@link keepFirstPartyLineBreaks}) never stands in front of one either
 * ({@link refuseCauseSeparatorOpening}). HTML consumers need
 * `white-space: pre-line` to show the newline.
 */
const ERROR_CAUSE_SEPARATOR = "\ncaused by: ";

/**
 * Fallback for a link whose message cannot be read (a throwing getter or
 * `toString`, or a non-string `.message`). Plain ASCII, so the renderer stays
 * total.
 */
const UNREADABLE_LINK = "[unreadable error]";

const REDACTED_PRIVATE_KEY = "[redacted private key]";

/**
 * A PEM / OpenSSH private-key block, BEGIN marker to the next END marker, plus
 * a fallback for a truncated block (BEGIN with no END). PGP blocks are not
 * matched: Alcove uses no PGP keys.
 *
 * The tempered lookahead keeps the gap from crossing another BEGIN marker;
 * without it a long run of BEGIN markers with no END makes the lazy
 * `[\s\S]*?` rescan to the end of the string per attempt, O(n^2) on
 * partner-controlled error text.
 */
const PRIVATE_KEY_BLOCK =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----(?:(?!-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)[\s\S])*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const PRIVATE_KEY_DANGLING = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*/g;

/**
 * Last-resort redaction of PEM / OpenSSH private-key blocks in text about to
 * be shown to an operator. Not the primary defense: secret-bearing files are
 * parsed through the sensitive-file chokepoint so a parse error never holds
 * source.
 *
 * The dangling rule replaces from an unmatched BEGIN marker to the end of the
 * text and fails closed: a sliced key has no structure to infer a body end
 * from. It also consumes whatever was composed after the marker, so a
 * partner-controlled fragment is passed through this function at its
 * composition site, before interpolation. Idempotent.
 *
 * Redaction, not escaping: the fragment is escaped once, at the display sink
 * (CONTRIBUTING.md, Operator-facing escaping). It does not scrub by secret
 * shape, since a shared secret and a host-key fingerprint share one and
 * fingerprints are shown on purpose. The three sinks and their reach limits:
 * docs/spec/DISPLAY_REDACTION.md#private-key-redaction.
 */
export function redactPrivateKeyMaterial(text: string): string {
  return text
    .replace(PRIVATE_KEY_BLOCK, REDACTED_PRIVATE_KEY)
    .replace(PRIVATE_KEY_DANGLING, REDACTED_PRIVATE_KEY);
}

/**
 * Whether {@link redactPrivateKeyMaterial} would replace anything in `text`,
 * for a caller that refuses such a value rather than showing the marker
 * (`packages/linkage-terms/src/transformParamDisplay.ts`). It runs the redaction
 * and compares, so the two cannot disagree on what a marker is.
 */
export function holdsPrivateKeyMaterial(text: string): boolean {
  return redactPrivateKeyMaterial(text) !== text;
}

/**
 * One BEGIN or END marker, un-anchored and non-global, for the incremental
 * scan in {@link createPrivateKeyStreamRedactor}.
 */
const PRIVATE_KEY_BEGIN_MARKER = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const PRIVATE_KEY_END_MARKER = /-----END [A-Z0-9 ]*PRIVATE KEY-----/;

/**
 * The longest marker the streaming scan holds back for, in UTF-16 code units:
 * the fixed opener and closer around a label of at most 64. Bounds the
 * lookahead, not what matches: a marker with a longer label is still matched
 * inside one delivery, and only one whose label passes 64 characters across a
 * delivery boundary escapes (the longest label in use is ten).
 */
const PRIVATE_KEY_MARKER_LOOKAHEAD =
  "-----BEGIN ".length + 64 + "PRIVATE KEY-----".length;

/**
 * A redactor for private-key material arriving in pieces, for a sink that
 * keeps a window of what it is given -- the console's retained stderr tail
 * (`attachStderrTail` in `apps/console/src/jobs/cliDriver.ts`).
 *
 * A key longer than the window lands in it as body alone, with no marker for
 * {@link redactPrivateKeyMaterial} to see, so the stream is redacted in front
 * of the window. On a BEGIN marker the scan emits {@link REDACTED_PRIVATE_KEY}
 * once and nothing more until an END marker; a block still open at
 * {@link PrivateKeyStreamRedactor.close} stays redacted. An END with no BEGIN
 * is ordinary text: the reach is forward only.
 */
export interface PrivateKeyStreamRedactor {
  /** Redact `chunk` in the stream's state and return what may be emitted. */
  push(chunk: string): string;
  /**
   * The held-back remainder, redacted; nothing while a block is still open.
   * A caller that never calls it loses at most
   * {@link PRIVATE_KEY_MARKER_LOOKAHEAD} code units of the last delivery.
   */
  close(): string;
}

/** Open a {@link PrivateKeyStreamRedactor} over a fresh, empty stream. */
export function createPrivateKeyStreamRedactor(): PrivateKeyStreamRedactor {
  let held = "";
  let insideBlock = false;

  return {
    push(chunk: string): string {
      let pending = held + chunk;
      let emitted = "";
      for (;;) {
        if (insideBlock) {
          const end = PRIVATE_KEY_END_MARKER.exec(pending);
          if (end === null) break;
          pending = pending.slice(end.index + end[0].length);
          insideBlock = false;
          continue;
        }
        const begin = PRIVATE_KEY_BEGIN_MARKER.exec(pending);
        if (begin === null) break;
        emitted += pending.slice(0, begin.index) + REDACTED_PRIVATE_KEY;
        pending = pending.slice(begin.index + begin[0].length);
        insideBlock = true;
      }
      // Inside a block the remainder is held as context an END marker may
      // span; outside one all but the lookahead is emitted.
      const kept = Math.min(pending.length, PRIVATE_KEY_MARKER_LOOKAHEAD);
      if (!insideBlock) emitted += pending.slice(0, pending.length - kept);
      held = pending.slice(pending.length - kept);
      return emitted;
    },
    close(): string {
      const remainder = insideBlock ? "" : redactPrivateKeyMaterial(held);
      held = "";
      return remainder;
    },
  };
}

/**
 * Prepare a fragment somebody else chose for interpolation into a line that
 * reaches a log, console, or prompt sink: {@link redactPrivateKeyMaterial}
 * first, then {@link sanitizeForDisplay}, pairing with the per-argument pass
 * the log prefixer applies (`setLogPrefixer` in `./logger`).
 *
 * Redact before escaping: the cap would otherwise cut a long fragment between
 * its `BEGIN` and `END`, leaving a dangling marker where a whole block stood,
 * and a planted marker must not exist when the sink's pass runs or that pass
 * consumes the first-party text behind the fragment. Use it uniformly rather
 * than by position in the line. A fragment routed into an `Error` stays raw
 * and is escaped by {@link sanitizeErrorForDisplay}.
 *
 * Do not fit a length budget by comparing this against
 * {@link sanitizeForDisplay} at the same `maxLength`: the result can be the
 * longer of the two. {@link redactPrivateKeyMaterial} never lengthens its
 * input, and the budgeted callers fit over that.
 */
export function redactAndSanitizeForDisplay(
  value: string,
  options?: SanitizeForDisplayOptions,
): Displayable {
  return sanitizeForDisplay(redactPrivateKeyMaterial(value), options);
}

/**
 * `value` redacted and fitted so its single escape at the sink stays within
 * `budget`, but not escaped. Cut to a raw length first
 * ({@link boundRawFragmentForFit}), then redacted, then clipped: redacting
 * after the clip would let a dangling `BEGIN` in the kept prefix consume the
 * truncation marker ({@link clipToRenderedCost}).
 */
export function redactAndFitUnescaped(value: string, budget: number): string {
  return clipToRenderedCost(
    redactPrivateKeyMaterial(boundRawFragmentForFit(value, budget)),
    budget,
  );
}

/**
 * {@link redactAndSanitizeForDisplay} for a fragment the operator supplied:
 * {@link redactPrivateKeyMaterial} first, then
 * {@link ./sanitizeForDisplay.renderOperatorSuppliedText}, which leaves the
 * operator's own bytes as typed. The log, console and prompt half of the
 * fragment boundary; the error route renders the same text per span
 * (`./operatorSuppliedText`).
 *
 * Takes the mark on both routes: an unmarked value does not compile, and one
 * that arrives unmarked is escaped rather than rendered as given. Redaction
 * runs first for the reason {@link redactAndSanitizeForDisplay} gives.
 */
export function redactAndRenderOperatorSuppliedText(
  value: OperatorSuppliedText,
  options?: SanitizeForDisplayOptions,
): Displayable {
  const text = operatorSuppliedValue(value);
  return text === undefined
    ? redactAndSanitizeForDisplay(String(value), options)
    : renderOperatorSuppliedSpanText(redactPrivateKeyMaterial(text), options);
}

/**
 * {@link redactAndSanitizeForDisplay} for a whole warning, under the one budget
 * every warning sink applies ({@link WARNING_MESSAGE_MAX_DISPLAY_LENGTH}): a
 * span the operator supplied is rendered as typed and every other escaped. A
 * plain string is escaped whole, and so is a message whose joined text
 * redaction changes, since a key block can cross spans.
 */
export function redactAndRenderWarning(
  message: string | MessageWithOperatorText,
): Displayable {
  const spans = displaySpansOf(message);
  const text = spans.map((span) => span.text).join("");
  const options = { maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH };
  return holdsPrivateKeyMaterial(text)
    ? redactAndSanitizeForDisplay(text, options)
    : renderSpans(spans, options);
}

/**
 * Where the display form of a message whose line breaks are its own is kept
 * for {@link sanitizeErrorForDisplay} to read.
 *
 * Symbol-keyed, so no parsed value (`JSON.parse`, YAML, `structuredClone`
 * yield string keys alone) can ask for the treatment. Registered rather than
 * module-private, so a second copy of this module reads the mark the other
 * wrote instead of escaping the breaks.
 */
const FIRST_PARTY_LINE_BREAK_TEXT = Symbol.for(
  "alcove.errorDisplay.firstPartyLineBreaks",
);

/**
 * Keep the line breaks between `lines`, so {@link sanitizeErrorForDisplay}
 * renders them as line breaks rather than the escape's `\x0a`. For a
 * first-party composition whose structure is the line break, such as a
 * per-field conflict list above a recovery step.
 *
 * Only the breaks between `lines` are kept: every control character inside a
 * line becomes its printable marker ({@link replaceControlCharactersForDisplay}),
 * so a fragment somebody else chose opens no line of its own. Every line passes
 * through {@link refuseCauseSeparatorOpening}, so a fragment at the start of
 * one cannot forge a link boundary.
 *
 * Marks the error and returns it; `error.message` is untouched, so
 * classification and comparison read the same text.
 */
export function keepFirstPartyLineBreaks<E extends Error>(
  error: E,
  lines: ReadonlyArray<string>,
): E {
  const display = lines
    .map(replaceControlCharactersForDisplay)
    .map(refuseCauseSeparatorOpening)
    .join("\n");
  // Empty lines would render the link as nothing; the unmarked route shows the
  // message instead.
  if (display === "") return error;
  Object.defineProperty(error, FIRST_PARTY_LINE_BREAK_TEXT, {
    value: display,
    enumerable: false,
    configurable: true,
  });
  return error;
}

const STATES_CAUSE = annotationKey<true>("message states its cause");

/**
 * An error whose message is `frame`, a colon and the whole message of `cause`,
 * which is its cause. {@link sanitizeErrorForDisplay} shows that message once.
 * It acts on this mark alone: a text comparison would let a partner hide a
 * cause by sending its text ahead of it.
 */
export function errorStatingItsCause(frame: string, cause: unknown): Error {
  return annotate(
    new Error(`${frame}: ${errorMessage(cause)}`, { cause }),
    STATES_CAUSE,
    true,
  );
}

/** Whether {@link errorStatingItsCause} made `link`, read off it alone. */
function statesItsCause(link: unknown): boolean {
  return annotationOf(link, STATES_CAUSE, { ownOnly: true }) === true;
}

/** The text {@link ERROR_CAUSE_SEPARATOR} puts behind its newline. */
const CAUSE_SEPARATOR_LINE_OPENING = ERROR_CAUSE_SEPARATOR.slice("\n".length);

/**
 * `line` prefixed with a backslash where it opens on
 * {@link CAUSE_SEPARATOR_LINE_OPENING}, so a kept break in front of it does not
 * spell a link boundary. {@link sanitizeForDisplay} doubles the backslash, so
 * the line reaches the operator as `\\caused by: `, visibly not the separator.
 */
function refuseCauseSeparatorOpening(line: string): string {
  return line.startsWith(CAUSE_SEPARATOR_LINE_OPENING) ? `\\${line}` : line;
}

/**
 * What a block costs when shown with its line breaks kept
 * ({@link keepFirstPartyLineBreaks}): each line's {@link renderedDisplayCost}
 * plus one character per break, which is what {@link renderFirstPartyLineBreaks}
 * emits. {@link renderedDisplayCost} would price a break at the four characters
 * of `\x0a`, leaving three per line of the budget unspendable.
 *
 * A raw block measures what its marked form renders to: the mark's control
 * character replacement is as wide as the escape (every control character is
 * at or below U+009F), and the {@link refuseCauseSeparatorOpening} prefix is
 * applied here too.
 */
export function renderedDisplayCostKeepingLineBreaks(block: string): number {
  const lines = block.split("\n");
  return (
    lines.reduce(
      (total, line) =>
        total + renderedDisplayCost(refuseCauseSeparatorOpening(line)),
      0,
    ) +
    lines.length -
    1
  );
}

/**
 * The display form {@link keepFirstPartyLineBreaks} left on `link`, or
 * `undefined` for a link that asked for no such treatment.
 */
function firstPartyLineBreakText(link: unknown): string | undefined {
  if (typeof link !== "object" || link === null) return undefined;
  // Own property only: a mark on a prototype must not lend the treatment to
  // everything built from it.
  if (!Object.hasOwn(link, FIRST_PARTY_LINE_BREAK_TEXT)) return undefined;
  const kept = (link as Record<symbol, unknown>)[FIRST_PARTY_LINE_BREAK_TEXT];
  return typeof kept === "string" ? kept : undefined;
}

/**
 * Escape one link that kept its own line breaks: redact the whole text first,
 * so a private-key block spanning lines goes as one block, then escape each
 * line and join with the break.
 *
 * The budget is the link's: each line is charged its rendered length plus one
 * for the break behind it, so a many-line link is bounded at
 * {@link COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH} as a one-line link is. Lines
 * dropped for want of room are marked on the last line rendered.
 *
 * Each line passes {@link refuseCauseSeparatorOpening} again here, since this
 * reads a stored string that other code could have planted; applying it twice
 * changes nothing.
 */
function renderFirstPartyLineBreaks(text: string): string {
  return sanitizeKeepingLineBreaks(
    redactPrivateKeyMaterial(text)
      .split("\n")
      .map(refuseCauseSeparatorOpening)
      .join("\n"),
    COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  );
}

/**
 * `text` escaped by {@link sanitizeForDisplay} line by line and rejoined with
 * its line breaks, under one budget of `maxLength`: each line is charged its
 * escaped length plus one for the break behind it, and lines dropped for want
 * of room are marked on the last line kept. Every control character inside a
 * line is escaped, so only a break `text` already holds survives.
 *
 * For text whose raw breaks are first-party: a link or a next step
 * {@link sanitizeErrorForDisplay}'s output holds, where every partner byte was
 * escaped or control-replaced before the breaks were placed.
 */
export function sanitizeKeepingLineBreaks(
  text: string,
  maxLength: number,
): string {
  const rendered: string[] = [];
  let spent = 0;
  for (const line of text.split("\n")) {
    const room = maxLength - spent;
    if (room <= 0) {
      rendered[rendered.length - 1] += DISPLAY_TRUNCATION_MARKER;
      break;
    }
    const escaped = sanitizeForDisplay(line, { maxLength: room });
    rendered.push(escaped);
    // The escape truncated and marked this line; no room is left for the rest.
    if (escaped.length > room) break;
    spent += escaped.length + 1;
  }
  return rendered.join("\n");
}

/**
 * Escape one message span by span: operator-supplied spans render as typed, every
 * other span is escaped.
 *
 * The budget is the message's, spent in span order; the first span that does not
 * fit is cut and marked and the rest dropped. Redaction runs per span, so on
 * an error link that keeps no line breaks of its own a `BEGIN` marker in an
 * operator's path costs that path and not the sentence telling them what to
 * do; {@link redactAndRenderWarning} redacts the joined text instead.
 * `redacts` is false for text already redacted.
 * `keepsLineBreaks` keeps the breaks of the escaped spans; one inside an
 * operator-supplied span becomes its marker either way.
 */
function renderSpans(
  spans: ReadonlyArray<DisplaySpan>,
  options: SpanRenderOptions = {},
): Displayable {
  return joinedSpans(renderEachSpan(spans, options));
}

const joinedSpans = (rendered: ReadonlyArray<DisplaySpan>): Displayable =>
  rendered.map((span) => span.text).join("") as Displayable;

interface SpanRenderOptions {
  keepsLineBreaks?: boolean;
  maxLength?: number;
  redacts?: boolean;
}

/** {@link renderSpans}, each rendered span on its own. */
function renderEachSpan(
  spans: ReadonlyArray<DisplaySpan>,
  {
    keepsLineBreaks = false,
    maxLength = COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
    redacts = true,
  }: SpanRenderOptions,
): DisplaySpan[] {
  const rendered: DisplaySpan[] = [];
  let room = maxLength;
  for (const { text: raw, operatorSupplied } of spans) {
    if (raw === "") continue;
    if (room <= 0) {
      rendered.push({
        text: DISPLAY_TRUNCATION_MARKER,
        operatorSupplied: false,
      });
      break;
    }
    const text = redacts ? redactPrivateKeyMaterial(raw) : raw;
    const shown = operatorSupplied
      ? renderOperatorSuppliedSpanText(text, { maxLength: room })
      : keepsLineBreaks
        ? sanitizeKeepingLineBreaks(text, room)
        : sanitizeForDisplay(text, { maxLength: room });
    rendered.push({ text: shown, operatorSupplied });
    // The render truncated and marked this span; no room is left for the rest.
    if (shown.length > room) break;
    room -= shown.length;
  }
  return rendered;
}

/** A rendered text, and the rendered parts that join to it. */
export interface RenderedSpans {
  readonly text: Displayable;
  readonly spans: ReadonlyArray<DisplaySpan>;
}

/**
 * {@link sanitizeKeepingLineBreaks} for a text that may mark parts as the
 * operator's: those are rendered as typed and every other escaped as there,
 * under the one budget. `spans` are the rendered parts of `text`, each with its
 * mark, for a boundary that hands the text on to another. A plain string is one
 * escaped part. An operator's part holding a {@link BIDI_CONTROL_PATTERN}
 * character is escaped and loses its mark: it can reorder the partner's text
 * beside it.
 */
export function sanitizeSpansKeepingLineBreaks(
  message: string | MessageWithOperatorText,
  maxLength: number,
): RenderedSpans {
  const parts = displaySpansOf(message).map((span) => ({
    ...span,
    operatorSupplied:
      span.operatorSupplied && !BIDI_CONTROL_PATTERN.test(span.text),
  }));
  const spans = renderEachSpan(parts, {
    keepsLineBreaks: true,
    maxLength,
    redacts: false,
  });
  return { text: joinedSpans(spans), spans };
}

/**
 * Escape one link that kept its own line breaks and may hold operator-supplied
 * spans. The spans are rendered as typed only where the kept form is the
 * message itself, so no line of it opens as a link boundary, and it holds no
 * private-key marker, whose block could run across spans. Any other link has
 * every line escaped.
 */
function renderKeptLines(
  message: string,
  kept: string,
  spans: ReadonlyArray<DisplaySpan> | undefined,
): string {
  return spans !== undefined &&
    kept === message &&
    !holdsPrivateKeyMaterial(message)
    ? renderSpans(spans, { keepsLineBreaks: true })
    : renderFirstPartyLineBreaks(kept);
}

/**
 * Render an arbitrary thrown value as operator-safe display text: its own
 * message followed by each chained `cause` message, every link escaped by
 * {@link sanitizeForDisplay} and passed through
 * {@link redactPrivateKeyMaterial}, so partner- or server-controlled bytes
 * cannot reach a terminal, log line, or UI element. Redaction is fail-closed
 * past a truncated key, so a partner-controlled fragment is redacted where it
 * is composed rather than only here.
 *
 * A link marked by {@link keepFirstPartyLineBreaks} is escaped line by line and
 * joined with its breaks. A link marked by
 * {@link ./operatorSuppliedText.keepOperatorSuppliedText} is rendered span by
 * span, and the mark is read only where its spans join back to the link's own
 * message. A link with both marks keeps its breaks and renders its spans
 * ({@link renderKeptLines}).
 *
 * This is the display-boundary call for a raw error instance: the transport
 * and message layers keep the original error so it can be classified by type,
 * so escaping happens here. Never use it on a value used for comparison,
 * storage, or hashing (it is lossy). The walk:
 * - reads only each link's `.message` (via {@link errorMessage}) and `.cause`,
 *   never `.stack` or another property;
 * - is cycle-safe and bounded at {@link MAX_ERROR_CAUSE_DEPTH} links, each
 *   capped at {@link COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH}, so the output is
 *   bounded without a total-length cap;
 * - marks a chain that outruns the depth bound with
 *   {@link CAUSE_DEPTH_ELISION_MARKER}; a chain that ends on its own or on the
 *   cycle guard has no marker;
 * - suppresses a link whose raw message repeats the one before it (as
 *   `asConnectionError` makes a wrapper repeat its cause);
 * - leaves out the cause of an {@link errorStatingItsCause} where that error,
 *   as shown, ends with the whole of it; a cause shown in any other form, or
 *   one the cap cut, keeps its link;
 * - never throws: an unreadable link renders as `[unreadable error]`.
 *
 * An unmarked error with no `cause` renders as `errorMessage(err)` escaped at
 * {@link COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH}; a non-`Error` value renders its
 * `String(...)` form, matching {@link errorMessage}.
 */
export function sanitizeErrorForDisplay(err: unknown): string {
  const rawLinks: Array<{
    message: string;
    kept: string | undefined;
    spans: ReadonlyArray<DisplaySpan> | undefined;
    statesCause: boolean;
  }> = [];
  const seen = new Set<unknown>();
  let current: unknown = err;
  let elided = false;
  for (let depth = 0; depth < MAX_ERROR_CAUSE_DEPTH; depth++) {
    // Read each link defensively: a throwing getter or `toString`, or a
    // non-string `.message`, must yield a marker, never crash the renderer.
    let message: string;
    let kept: string | undefined;
    let spans: ReadonlyArray<DisplaySpan> | undefined;
    try {
      const raw = errorMessage(current);
      message = typeof raw === "string" ? raw : String(raw);
    } catch {
      message = UNREADABLE_LINK;
    }
    // A throwing mark read (a Proxy or getter) means no treatment, not an
    // unreadable link.
    try {
      kept = firstPartyLineBreakText(current);
    } catch {
      kept = undefined;
    }
    // Read after the message: kept only where its spans join back to it.
    try {
      spans = operatorSuppliedSpans(current, message);
    } catch {
      spans = undefined;
    }
    // Suppress a link repeating the previous raw message, keeping the marked
    // one of the two so an unmarked wrapper over a marked cause of the same
    // text still renders as written.
    const previous = rawLinks[rawLinks.length - 1];
    const statesCause = statesItsCause(current);
    if (previous?.message !== message)
      rawLinks.push({ message, kept, spans, statesCause });
    else {
      previous.statesCause ||= statesCause;
      if (previous.kept === undefined) previous.kept = kept;
      if (previous.spans === undefined) previous.spans = spans;
    }
    seen.add(current);
    // Not delegated to causeChainSome: this walk renders every link under a
    // depth bound and an elision marker. A throwing `.cause` getter ends the
    // chain.
    let next: unknown;
    try {
      next =
        typeof current === "object" && current !== null
          ? (current as { cause?: unknown }).cause
          : undefined;
    } catch {
      next = undefined;
    }
    if (next === undefined || next === null || seen.has(next)) break;
    // The bound is spent with a further link left: record it so the cut is
    // marked.
    if (depth === MAX_ERROR_CAUSE_DEPTH - 1) {
      elided = true;
      break;
    }
    current = next;
  }
  const rendered: string[] = rawLinks.map(({ message, kept, spans }) =>
    kept !== undefined
      ? renderKeptLines(message, kept, spans)
      : spans !== undefined
        ? renderSpans(spans)
        : sanitizeForDisplay(redactPrivateKeyMaterial(message), {
            maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
          }),
  );
  const links = rendered.filter((link, i) => {
    const wrapper = rawLinks[i - 1];
    return !(
      wrapper?.statesCause === true &&
      wrapper.message.endsWith(`: ${rawLinks[i]!.message}`) &&
      rendered[i - 1]!.endsWith(`: ${link}`)
    );
  });
  // Appended after the escape and the cap, so a link that spent its budget can
  // still say the chain went on.
  if (elided)
    links[links.length - 1] = `${links[links.length - 1]}${ELISION_SUFFIX}`;
  return joinErrorCauseChain(links);
}

/**
 * Join already-escaped links into the rendered chain
 * {@link sanitizeErrorForDisplay} produces, so a boundary that held the chain
 * link by link assembles the text by the same code.
 */
export function joinErrorCauseChain(links: ReadonlyArray<string>): string {
  return links.join(ERROR_CAUSE_SEPARATOR);
}

/**
 * Join raw links into one text {@link sanitizeRawErrorCauseChain} escapes. A
 * link that spells {@link ERROR_CAUSE_SEPARATOR} has a backslash put before its
 * `caused by: `, so the only separators in the text are the ones put here.
 */
export function joinRawErrorCauseChain(links: ReadonlyArray<string>): string {
  return joinErrorCauseChain(
    links.map((link) =>
      link
        .split("\n")
        .map((line, index) =>
          index === 0 ? line : refuseCauseSeparatorOpening(line),
        )
        .join("\n"),
    ),
  );
}

/**
 * Escape a text {@link joinRawErrorCauseChain} joined, whole and link by link:
 * the break before each `caused by: ` stays a line break, and one inside a link
 * shows as `\x0a`, as {@link sanitizeErrorForDisplay} shows it.
 */
export function sanitizeRawErrorCauseChain(text: string): string {
  return joinErrorCauseChain(
    text
      .split(ERROR_CAUSE_SEPARATOR)
      .map((link) => sanitizeForDisplay(link, { maxLength: Infinity })),
  );
}

/**
 * `err` as {@link sanitizeErrorForDisplay} renders it, with `step` after the
 * error's own message and before its cause chain. `step` is fixed text of the
 * caller's own, composed after the escape, so it is not escaped or capped.
 */
export function sanitizeErrorForDisplayWithStep(
  err: unknown,
  step: string,
): string {
  const rendered = sanitizeErrorForDisplay(err);
  const at = rendered.indexOf(ERROR_CAUSE_SEPARATOR);
  return at === -1
    ? `${rendered} ${step}`
    : `${rendered.slice(0, at)} ${step}${rendered.slice(at)}`;
}

/** `link` split at every place it names `ownPath`, each with a backslash
 * directly after it, as spans the operator supplied. */
function spansNaming(link: string, ownPath: string): Array<DisplaySpan> {
  const spans: Array<DisplaySpan> = [];
  let from = 0;
  for (;;) {
    const at = link.indexOf(ownPath, from);
    if (at === -1) break;
    let end = at + ownPath.length;
    if (link[end] === "\\") end += 1;
    spans.push({ text: link.slice(from, at), operatorSupplied: false });
    spans.push({ text: link.slice(at, end), operatorSupplied: true });
    from = end;
  }
  spans.push({ text: link.slice(from), operatorSupplied: false });
  return spans;
}

/**
 * Take a chain {@link sanitizeErrorForDisplay} already rendered and return its
 * links, each escaped and bounded as that renderer bounds them (at most
 * {@link MAX_ERROR_CAUSE_DEPTH} links, each escaped at
 * {@link COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH}). For a boundary that receives a
 * rendered chain as text and shows it: the console relay reading the CLI's fd-3
 * terminal error, and the console role rendering one. Escaping link by link,
 * not whole at the per-value {@link DEFAULT_MAX_DISPLAY_LENGTH}, keeps a later
 * link's recovery step from being cut off.
 *
 * The split on {@link ERROR_CAUSE_SEPARATOR} is exact. Each link is escaped
 * line by line ({@link sanitizeKeepingLineBreaks}), so a break kept through
 * {@link keepFirstPartyLineBreaks} stays a line break: the renderer escaped or
 * control-replaced every byte of a link before placing its breaks, so a raw
 * break in its output is the renderer's own. Text a subverted source composed
 * can hold a raw break anywhere, and gains extra lines in a link still escaped
 * and capped, as it gains extra links by spelling the separator.
 *
 * A chain arriving with {@link CAUSE_DEPTH_ELISION_MARKER} leaves with it: it
 * is lifted off the last link before the escape and appended after, so a cut
 * chain is not delivered as a whole one.
 *
 * It escapes and does not redact: redaction already ran at composition and per
 * link, and another pass would give a planted marker a second chance to
 * consume the recovery text behind it.
 *
 * `ownPath` is a path only this party chose, for a chain that holds no partner
 * or server text: it is rendered as typed wherever a link names it, with the
 * separator in front of a file name in it. A caller whose chain can hold such
 * text leaves it out.
 */
export function sanitizeErrorChainLinks(
  rendered: string,
  ownPath?: string,
): Array<string> {
  const links = rendered.split(ERROR_CAUSE_SEPARATOR);
  const kept = links.slice(0, MAX_ERROR_CAUSE_DEPTH);
  const last = kept.length - 1;
  const arrivedElided = kept[last].endsWith(ELISION_SUFFIX);
  if (arrivedElided) kept[last] = kept[last].slice(0, -ELISION_SUFFIX.length);
  const escaped = kept.map((link) =>
    ownPath === undefined || ownPath === ""
      ? sanitizeKeepingLineBreaks(link, COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH)
      : renderSpans(spansNaming(link, ownPath), {
          keepsLineBreaks: true,
          redacts: false,
        }),
  );
  // Appended after the escape and the cap, as the renderer does.
  if (arrivedElided || links.length > MAX_ERROR_CAUSE_DEPTH)
    escaped[last] = `${escaped[last]}${ELISION_SUFFIX}`;
  return escaped;
}

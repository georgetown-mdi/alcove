import { UsageError } from "@alcove/errors/errors";

declare const operatorSuppliedBrand: unique symbol;

/**
 * One string whose bytes the operator supplied (a path they typed, a value in
 * their own configuration), marked per fragment where it enters a message so
 * the display sink renders it as given; unmarked text is escaped. It marks who
 * chose the bytes: a path copied from a partner's invitation stays unmarked.
 * The control class is left out either way
 * ({@link ./sanitizeForDisplay.renderOperatorSuppliedText}). No parse produces
 * the symbol key the brand uses. See
 * docs/spec/DISPLAY_ESCAPE.md#display-sanitization-escape-format.
 */
export interface OperatorSuppliedText {
  readonly [operatorSuppliedBrand]: string;
}

const OPERATOR_SUPPLIED_VALUE = Symbol("alcove.display.operatorSuppliedText");

/** Mark one string the operator supplied as {@link OperatorSuppliedText}. */
export const operatorSuppliedText = (value: string): OperatorSuppliedText =>
  ({ [OPERATOR_SUPPLIED_VALUE]: value }) as unknown as OperatorSuppliedText;

/** One span of a composed message, with the treatment its origin takes. */
export interface DisplaySpan {
  /** The span's raw bytes, escaped or rendered where the message is shown. */
  readonly text: string;
  /** Whether the operator supplied these bytes; unmarked spans are escaped. */
  readonly operatorSupplied: boolean;
}

/**
 * A message with the spans the operator supplied marked. `text` is the raw
 * interpolation, what an `Error` built from it takes as its message. Build one
 * through {@link messageWithOperatorText}: a hand-built value of this shape
 * has no brand and interpolates as its own `text`, escaped.
 */
export interface MessageWithOperatorText {
  readonly text: string;
  readonly spans: ReadonlyArray<DisplaySpan>;
}

/**
 * The symbol key that stores a partitioned message's spans, on a composed
 * message and on a marked error. Registered rather than module-private, so a second
 * copy of this module in the process reads the mark.
 */
const OPERATOR_SUPPLIED_SPANS = Symbol.for(
  "alcove.errorDisplay.operatorSuppliedSpans",
);

/**
 * Compose a message as a tagged template, keeping each fragment's origin:
 * ``messageWithOperatorText`could not read ${operatorSuppliedText(path)}: ${detail}` ``.
 * Fixed spans and unmarked values take the escape; a marked value is rendered
 * as given. A message this function composed interpolates as its own spans
 * (as a {@link ../sensitiveFile.SensitiveFileLabel} does). The result reaches
 * the renderer only through {@link keepOperatorSuppliedText}.
 */
export function messageWithOperatorText(
  fixedSpans: TemplateStringsArray,
  ...values: ReadonlyArray<
    OperatorSuppliedText | MessageWithOperatorText | string | number
  >
): MessageWithOperatorText {
  const spans: DisplaySpan[] = [];
  const push = (text: string, operatorSupplied: boolean): void => {
    if (text !== "") spans.push({ text, operatorSupplied });
  };
  push(fixedSpans[0]!, false);
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]!;
    const composed = composedSpans(value);
    if (composed !== undefined) {
      for (const span of composed) push(span.text, span.operatorSupplied);
    } else {
      const supplied = operatorSuppliedValue(value);
      push(supplied ?? unmarkedText(value), supplied !== undefined);
    }
    push(fixedSpans[index + 1]!, false);
  }
  return markedMessage(spans);
}

function markedMessage(
  spans: ReadonlyArray<DisplaySpan>,
): MessageWithOperatorText {
  const message: MessageWithOperatorText = {
    text: spans.map((span) => span.text).join(""),
    spans,
  };
  Object.defineProperty(message, OPERATOR_SUPPLIED_SPANS, {
    value: spans,
    enumerable: false,
    configurable: true,
  });
  return message;
}

/**
 * An unmarked value's text: its own `text` where it has one, so a
 * message-shaped value {@link composedSpans} refuses does not render as
 * `[object Object]`, and the value as a string otherwise.
 */
function unmarkedText(value: unknown): string {
  if (typeof value === "object" && value !== null) {
    const { text } = value as { text?: unknown };
    if (typeof text === "string") return text;
  }
  return String(value);
}

/**
 * The spans of a value {@link messageWithOperatorText} composed, told by its
 * own {@link OPERATOR_SUPPLIED_SPANS} property, or `undefined`. The shape is
 * checked as {@link operatorSuppliedSpans} checks it: own `text` and `spans`,
 * every span well-formed, and the spans joining back to `text`.
 */
function composedSpans(value: unknown): ReadonlyArray<DisplaySpan> | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if (!Object.hasOwn(value, OPERATOR_SUPPLIED_SPANS)) return undefined;
  if (!Object.hasOwn(value, "text") || !Object.hasOwn(value, "spans"))
    return undefined;
  const { text, spans } = value as Partial<MessageWithOperatorText>;
  return typeof text === "string" ? spansJoiningTo(spans, text) : undefined;
}

/** `spans` where every one is well-formed and they join back to `text`, else
 * `undefined`. */
function spansJoiningTo(
  spans: unknown,
  text: string,
): ReadonlyArray<DisplaySpan> | undefined {
  if (!Array.isArray(spans)) return undefined;
  const checked: DisplaySpan[] = [];
  for (const span of spans as unknown[]) {
    if (typeof span !== "object" || span === null) return undefined;
    const { text: spanText, operatorSupplied } = span as Partial<DisplaySpan>;
    if (typeof spanText !== "string" || typeof operatorSupplied !== "boolean")
      return undefined;
    checked.push({ text: spanText, operatorSupplied });
  }
  return checked.map((span) => span.text).join("") === text
    ? checked
    : undefined;
}

/**
 * The spans of `message` where {@link messageWithOperatorText} composed it,
 * else the whole text as one unmarked span.
 */
export function displaySpansOf(
  message: string | MessageWithOperatorText,
): ReadonlyArray<DisplaySpan> {
  return (
    composedSpans(message) ?? [
      { text: unmarkedText(message), operatorSupplied: false },
    ]
  );
}

/**
 * The marked message `spans` state, for a process that received them as parsed
 * JSON beside the message's own `text`, or `undefined` where they are malformed
 * or do not join back to `text`. The one route by which parsed data gains the
 * mark: the caller has first established that the sender composed the message
 * (docs/spec/SERVER_JOB_SUBPROCESS.md, Relay validation at the trust boundary).
 */
export function messageFromReceivedSpans(
  text: string,
  spans: unknown,
): MessageWithOperatorText | undefined {
  const checked = spansJoiningTo(spans, text);
  return checked === undefined
    ? undefined
    : markedMessage(checked.filter((span) => span.text !== ""));
}

/**
 * `text` with the first occurrence of `ownValue` marked as the operator's, for
 * a sentence composed elsewhere from fixed text and this side's own values.
 * Never for one a partner or a server can have written part of, whose text
 * could spell the same bytes first.
 */
export function markOwnValue(
  text: string,
  ownValue: string,
): MessageWithOperatorText {
  const at = text.indexOf(ownValue);
  return at === -1
    ? messageWithOperatorText`${text}`
    : messageWithOperatorText`${text.slice(0, at)}${operatorSuppliedText(
        ownValue,
      )}${text.slice(at + ownValue.length)}`;
}

/**
 * {@link markOwnValue} at every place `text` names one of `ownValues`, the
 * longest where two start together, under the same limit on what `text` holds.
 */
export function markOwnValues(
  text: string,
  ownValues: ReadonlyArray<string>,
): MessageWithOperatorText {
  const longestFirst = ownValues
    .filter((value) => value !== "")
    .sort((a, b) => b.length - a.length);
  const spans: DisplaySpan[] = [];
  let rest = text;
  for (;;) {
    let at = -1;
    let named = "";
    for (const value of longestFirst) {
      const found = rest.indexOf(value);
      if (found !== -1 && (at === -1 || found < at)) {
        at = found;
        named = value;
      }
    }
    if (at === -1) break;
    if (at > 0)
      spans.push({ text: rest.slice(0, at), operatorSupplied: false });
    spans.push({ text: named, operatorSupplied: true });
    rest = rest.slice(at + named.length);
  }
  if (rest !== "") spans.push({ text: rest, operatorSupplied: false });
  return markedMessage(spans);
}

/** Whether a part of `message` is marked as the operator's. */
export function holdsOperatorSuppliedText(
  message: MessageWithOperatorText,
): boolean {
  return message.spans.some((span) => span.operatorSupplied);
}

/**
 * The string inside an {@link OperatorSuppliedText}, or `undefined` for a
 * value with no mark. The key is module-private, so a mark another copy of
 * this module made is treated as no mark and stringifies to `[object Object]`.
 */
export function operatorSuppliedValue(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const held = (value as Record<symbol, unknown>)[OPERATOR_SUPPLIED_VALUE];
  return typeof held === "string" ? held : undefined;
}

/**
 * Mark `error` with the spans of the message its `message` was built from, so
 * {@link ./sanitizeErrorForDisplay.sanitizeErrorForDisplay} renders the
 * operator's spans as given; spans that do not join back to the message are
 * ignored. Returns `error`, left unmarked when no span is the operator's.
 */
export function keepOperatorSuppliedText<E extends Error>(
  error: E,
  message: MessageWithOperatorText,
): E {
  if (!holdsOperatorSuppliedText(message)) return error;
  Object.defineProperty(error, OPERATOR_SUPPLIED_SPANS, {
    value: message.spans,
    enumerable: false,
    configurable: true,
  });
  return error;
}

/**
 * The message of `error` with the spans {@link keepOperatorSuppliedText} left
 * on it, for a second error that quotes it.
 */
export function messageOfError(error: Error): MessageWithOperatorText {
  const spans = operatorSuppliedSpans(error, error.message);
  return spans === undefined
    ? messageWithOperatorText`${error.message}`
    : markedMessage(spans);
}

/** The usage error `message` states, keeping the spans the operator supplied. */
export function operatorUsageError(
  message: MessageWithOperatorText,
): UsageError {
  return keepOperatorSuppliedText(new UsageError(message.text), message);
}

/**
 * The spans {@link keepOperatorSuppliedText} left on `link` whose text joins
 * back to `message`, or `undefined`, so the message is escaped whole. Read by
 * shape, not identity: any well-shaped array under the registered symbol is
 * accepted, which trusts only code running in the process.
 * @internal
 */
export function operatorSuppliedSpans(
  link: unknown,
  message: string,
): ReadonlyArray<DisplaySpan> | undefined {
  if (typeof link !== "object" || link === null) return undefined;
  // Own property only, so a prototype does not lend the mark.
  if (!Object.hasOwn(link, OPERATOR_SUPPLIED_SPANS)) return undefined;
  return spansJoiningTo(
    (link as Record<symbol, unknown>)[OPERATOR_SUPPLIED_SPANS],
    message,
  );
}

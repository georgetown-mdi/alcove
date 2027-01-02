/**
 * Issue params for a refusal whose message repeats the refused value, or a
 * form of it: `message` says the same without it, for a reader that may not
 * show the value ({@link messageWithoutValue}).
 */
export function quotesValue(message: string): { messageWithoutValue: string } {
  return { messageWithoutValue: message };
}

/**
 * The fewest characters of a value {@link repeatsValue} looks for, an arbitrary
 * working value: a shorter one is found in the ordinary words of a message.
 */
const SHORTEST_VALUE_SOUGHT = 4;

/**
 * Whether `text` repeats `value` as written, or any entry, key or value inside
 * it, for a refusal that may not. It finds no value under
 * {@link SHORTEST_VALUE_SOUGHT} characters, no yes or no, and no changed form
 * of one: a message that holds such a thing states its own
 * {@link quotesValue}.
 */
export function repeatsValue(text: string, value: unknown): boolean {
  if (value === undefined || value === null || typeof value === "boolean")
    return false;
  if (Array.isArray(value))
    return value.some((entry) => repeatsValue(text, entry));
  if (typeof value === "object")
    return Object.entries(value).some((entry) => repeatsValue(text, entry));
  const sought = String(value).trim();
  return sought.length >= SHORTEST_VALUE_SOUGHT && text.includes(sought);
}

/** The message of `issue` that leaves the refused value out, where its own
 * message repeats it ({@link quotesValue}). */
export function messageWithoutValue(issue: object): string | undefined {
  const { params } = issue as {
    params?: { messageWithoutValue?: unknown };
  };
  const message = params?.messageWithoutValue;
  return typeof message === "string" ? message : undefined;
}

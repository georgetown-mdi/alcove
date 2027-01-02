/**
 * Issue params for a refusal whose message repeats the refused value, or a
 * form of it: `message` says the same without it, for a reader that may not
 * show the value ({@link messageWithoutValue}).
 */
export function quotesValue(message: string): { messageWithoutValue: string } {
  return { messageWithoutValue: message };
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

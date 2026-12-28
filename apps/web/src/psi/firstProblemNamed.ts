/** The end of a sentence on `count` problems that names the first of them, in
 * the words the screen lists it in. */
export function firstProblemNamed(
  count: number,
  first: string | undefined,
): string {
  if (first === undefined) return "";
  return ` ${count === 1 ? "The problem" : "The first"}: ${first}`;
}

/**
 * What a held step says of a settings card that holds `problems`: `resolve`,
 * the sentence that names the card, then the first of them, since the card may
 * be closed. Undefined where it holds none.
 */
export function heldByCard(
  problems: ReadonlyArray<string>,
  resolve: string,
): string | undefined {
  return problems.length === 0
    ? undefined
    : resolve + firstProblemNamed(problems.length, problems[0]);
}

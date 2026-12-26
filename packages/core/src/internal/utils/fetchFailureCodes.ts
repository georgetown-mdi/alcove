/**
 * The error codes `err` -- what `fetch` rejected with -- names, outermost
 * first: the code on its `cause`, that of each error the cause aggregates, for
 * a connection tried at several addresses, and that of the cause's own cause,
 * where a request a proxy refused holds it.
 */
export function fetchFailureCodes(err: unknown): string[] {
  const cause = (err as { cause?: unknown } | null | undefined)?.cause as
    { cause?: unknown; errors?: unknown } | null | undefined;
  const aggregated: unknown[] = Array.isArray(cause?.errors)
    ? cause.errors
    : [];
  return [cause, ...aggregated, cause?.cause]
    .map((link) => (link as { code?: unknown } | null | undefined)?.code)
    .filter((code) => typeof code === "string");
}

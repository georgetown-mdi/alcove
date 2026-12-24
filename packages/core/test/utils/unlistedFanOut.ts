import { withNoListedFanOutFunctions } from "@alcove/linkage-terms/fanOutFunctions";

/**
 * Runs `body` with no function listed as a fan-out producer, so `split_on`
 * stands in for a standardizing function that expands one value into several
 * candidates without being listed as one. Only LISTED producers are bound by
 * the width bound and assembly cap; an unlisted one is routed to the
 * strategy, where count-only and single-pass refuse it. Membership is captured at
 * compile time: build the dataset or key under test inside `body`.
 */
export function withUnlistedFanOutFunctions<T>(body: () => T): T {
  return withNoListedFanOutFunctions(body);
}

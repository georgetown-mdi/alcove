// An exchange prepared over first-name terms.

import type {
  LinkageStrategy,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import {
  prepareForExchange,
  type PreparedExchange,
} from "../../src/exchange.ts";
import type { CSVRow } from "@alcove/csv/file";
import {
  bothOutput,
  firstNameTerms,
} from "@alcove/linkage-terms/testing/minimalTerms";

/** A first-name linkage column and a `note` column sent as payload. */
export const firstNameAndSentNote: Metadata = [
  { name: "first_name", type: "first_name", role: "linkage", isPayload: false },
  { name: "note", type: "other", role: "payload", isPayload: true },
];

/** What {@link prepared} varies. */
export interface PreparedOptions {
  /** Merged over {@link firstNameTerms}, `identity`, and {@link bothOutput}. */
  readonly terms?: Partial<LinkageTerms>;
  /** Used as given instead of the merge `terms` makes. */
  readonly linkageTerms?: LinkageTerms;
  readonly metadata?: Metadata;
  /** Default: `["first_name"]`. */
  readonly columns?: Array<string>;
}

/** {@link prepared} over `first_name` and a `note` column sent as payload. */
export const withSentNote: PreparedOptions = {
  metadata: firstNameAndSentNote,
  columns: ["first_name", "note"],
};

/** `rows` prepared for an exchange as `identity`, by default over first-name terms. */
export function prepared(
  identity: string,
  rows: Array<CSVRow>,
  options: PreparedOptions = {},
): PreparedExchange {
  const linkageTerms = options.linkageTerms ?? {
    ...firstNameTerms,
    identity,
    output: bothOutput,
    ...options.terms,
  };
  return prepareForExchange(
    {
      ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
      linkageTerms,
    },
    identity,
    rows,
    options.columns ?? ["first_name"],
  );
}

/**
 * The `i`th of a sequence of distinct first names, each a prefix no first-name
 * cleaning shortens or maps onto another name.
 */
export function distinctFirstName(i: number): string {
  let out = "";
  let n = i;
  do {
    out = String.fromCharCode(97 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `zq${out}`;
}

/** One `first_name` row per name, prepared as `Tester` under `strategy`. */
export function preparedFirstNames(
  firstNames: Array<string>,
  strategy: LinkageStrategy = "cascade",
  deduplicate = false,
): PreparedExchange {
  return prepared(
    "Tester",
    firstNames.map((name) => ({ first_name: name })),
    { terms: { linkageStrategy: strategy, deduplicate } },
  );
}

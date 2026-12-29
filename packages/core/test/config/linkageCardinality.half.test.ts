import { expect, test } from "vitest";

import {
  assertBothSidedDeduplicateImplemented,
  assertDeduplicateImplemented,
  DEDUPLICATE_IMPLEMENTED_BY_STRATEGY,
  MANY_TO_MANY_IMPLEMENTED_BY_STRATEGY,
} from "@alcove/linkage-terms/linkageTermsPolicy";

import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { parseLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { UsageError } from "@alcove/errors/errors";

import type {
  LinkageStrategy,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";

// The cardinality runExchange passes to the linkage strategies comes from the
// agreed `deduplicate` settings. Both strategies run every cardinality the
// pair resolves to. A pair a strategy does not match must be refused before the
// PSI rounds with the actionable UsageError -- never silently collapsed onto a
// narrower cardinality, and never left to the generic mid-run cardinality throw
// in singlePassLink.ts -- which is what these drive the strategy table to show.

// --- resolveLinkageCardinality: the mapping -----------------------------------

const cardinalityTerms = (
  deduplicate: boolean,
  linkageStrategy: LinkageStrategy = "cascade",
): LinkageTerms =>
  parseLinkageTerms({
    version: "1.0.0",
    identity: "Probe",
    date: "2026-01-01",
    algorithm: "psi",
    linkageStrategy,
    deduplicate,
    output: { expectsOutput: true, shareWithPartner: true },
    linkageFields: [{ name: "firstName", type: "first_name" }],
    linkageKeys: [{ name: "firstName", elements: [{ field: "firstName" }] }],
  });

// The strategy table is where a strategy declares whether it pairs the both-sided
// cardinality, and every reader of that verdict reads it rather than naming a
// strategy. Both shipped entries pair it, so a refusal is shown by driving an
// entry the other way rather than by a strategy that happens to refuse.
// Synchronous throughout, so no other test observes the flipped entry.
function withManyToManyVerdict<T>(
  strategy: LinkageStrategy,
  verdict: boolean,
  read: () => T,
): T {
  const shipped = MANY_TO_MANY_IMPLEMENTED_BY_STRATEGY[strategy];
  MANY_TO_MANY_IMPLEMENTED_BY_STRATEGY[strategy] = verdict;
  try {
    return read();
  } finally {
    MANY_TO_MANY_IMPLEMENTED_BY_STRATEGY[strategy] = shipped;
  }
}

test("the both-sided strategy guard reads the pair, not one party's document", () => {
  // The property that makes this a boundary of its own rather than a widening of
  // `assertDeduplicateImplemented`: it fires on the agreed PAIR, so a party
  // declaring `deduplicate: true` against a partner that does not is left alone
  // even under a strategy pairing no both-sided cardinality -- the run it asks
  // for is the one-sided one every strategy matches.
  withManyToManyVerdict("single-pass", false, () => {
    for (const [local, partner] of [
      [false, false],
      [true, false],
      [false, true],
    ] as const)
      expect(() =>
        assertBothSidedDeduplicateImplemented(
          cardinalityTerms(local, "single-pass"),
          cardinalityTerms(partner, "single-pass"),
        ),
      ).not.toThrow();
    expect(() =>
      assertBothSidedDeduplicateImplemented(
        cardinalityTerms(true, "single-pass"),
        cardinalityTerms(true, "single-pass"),
      ),
    ).toThrow(UsageError);
  });
  // Both shipped entries pair it, so the same pair passes under either.
  for (const strategy of ["cascade", "single-pass"] as const)
    expect(() =>
      assertBothSidedDeduplicateImplemented(
        cardinalityTerms(true, strategy),
        cardinalityTerms(true, strategy),
      ),
    ).not.toThrow();
});

test("assertDeduplicateImplemented passes every strategy this build ships", () => {
  for (const strategy of Object.keys(
    DEDUPLICATE_IMPLEMENTED_BY_STRATEGY,
  ) as LinkageStrategy[]) {
    expect(DEDUPLICATE_IMPLEMENTED_BY_STRATEGY[strategy]).toBe(true);
    expect(() =>
      assertDeduplicateImplemented(cardinalityTerms(false, strategy)),
    ).not.toThrow();
    expect(() =>
      assertDeduplicateImplemented(cardinalityTerms(true, strategy)),
    ).not.toThrow();
  }
});

test("acceptance derives every strategy-and-deduplicate pair this build runs", () => {
  // The derived acceptor value is false whatever the invitation declares, and
  // every combination the shipped strategies match derives rather than refuses --
  // the four the two axes give.
  for (const strategy of Object.keys(
    DEDUPLICATE_IMPLEMENTED_BY_STRATEGY,
  ) as LinkageStrategy[]) {
    for (const deduplicate of [false, true]) {
      expect(
        deriveAcceptedLinkageTerms(
          cardinalityTerms(deduplicate, strategy),
          "Acceptor",
        ).deduplicate,
      ).toBe(false);
    }
  }
});

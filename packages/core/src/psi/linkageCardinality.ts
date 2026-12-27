import type { RoundAcceptance } from "../internal/psi/roundResolution.ts";
import type { ClosureBlock } from "./entityClosure.ts";
import type { LinkageCardinality } from "@alcove/linkage-terms/linkageTermsPolicy";
import { manyToManyIsImplementedForStrategy } from "@alcove/linkage-terms/linkageTermsPolicy";
import { InternalConsistencyError } from "@alcove/errors/errors";

// One block of a round: for one matched value, the local rows that contributed
// it and the partner ranks that did, whose whole product a both-sided round
// accepts (docs/spec/DEDUPLICATING_MATCHES.md, The `many-to-many` entity closure).
export interface RoundBlock {
  readonly localRows: Array<number>;
  readonly partnerRanks: Array<number>;
}

// Those blocks in the two parties' ROW spaces, which is where the closure check
// reads them: this party's own rows as the round held them, and the partner's
// ranks resolved into its rows by the returned list's own check.
export function closureBlocks(
  blocksByIter: ReadonlyArray<ReadonlyArray<RoundBlock>>,
  rowsOfRankByIter: ReadonlyMap<number, ReadonlyMap<number, Array<number>>>,
): Array<ClosureBlock> {
  const blocks: Array<ClosureBlock> = [];
  for (let j = 0; j < blocksByIter.length; ++j) {
    const rowsOfRank = rowsOfRankByIter.get(j);
    for (const block of blocksByIter[j]) {
      const partnerRows = new Set<number>();
      for (const rank of block.partnerRanks) {
        const rows = rowsOfRank?.get(rank);
        if (rows === undefined)
          throw new InternalConsistencyError(
            "a linkage round matched a value whose partner records the " +
              "returned mapped-element list left without a row",
          );
        for (const row of rows) partnerRows.add(row);
      }
      blocks.push({
        localRows: block.localRows,
        partnerRows: [...partnerRows],
      });
    }
  }
  return blocks;
}

// Which side of a round's (record, value) incidence keeps its within-dataset
// duplicate values, read off this party's own resolved label. Both sides' rules
// are derived from that one label, so each party knows what its partner's frames
// hold without a second exchanged term and the lockstep rounds cannot diverge.
export interface MultiplicitySides {
  readonly localKeepsDuplicates: boolean;
  readonly partnerKeepsDuplicates: boolean;
}

// Exhaustive over the union with no default, so a cardinality added to the label
// set fails to compile here rather than resolving to a side rule by omission.
export function multiplicitySides(
  cardinality: LinkageCardinality,
): MultiplicitySides {
  switch (cardinality) {
    case "one-to-one":
      return { localKeepsDuplicates: false, partnerKeepsDuplicates: false };
    case "many-to-one":
      return { localKeepsDuplicates: true, partnerKeepsDuplicates: false };
    case "one-to-many":
      return { localKeepsDuplicates: false, partnerKeepsDuplicates: true };
    case "many-to-many":
      return { localKeepsDuplicates: true, partnerKeepsDuplicates: true };
  }
}

// Which cardinalities the single-pass strategy resolves. Exhaustive for the
// same reason as above.
//
// The both-sided verdict is read from the strategy table the agreed-terms
// refusal reads (linkageTermsPolicy.ts) rather than restated here, so the two
// points cannot come to different verdicts about the pair.
export function singlePassResolves(cardinality: LinkageCardinality): boolean {
  switch (cardinality) {
    case "one-to-one":
    case "many-to-one":
    case "one-to-many":
      return true;
    case "many-to-many":
      return manyToManyIsImplementedForStrategy("single-pass");
  }
}

// A side is held to one accepted pair per round exactly when it is NOT the
// "one" side of a deduplicating cardinality -- which is to say, when the other
// side does not hold the multiplicity. Both parties derive the same pair from
// their mirror labels and their own PSI role.
export function roundAcceptance(
  sides: MultiplicitySides,
  localIsSender: boolean,
): RoundAcceptance {
  const senderKeeps = localIsSender
    ? sides.localKeepsDuplicates
    : sides.partnerKeepsDuplicates;
  const receiverKeeps = localIsSender
    ? sides.partnerKeepsDuplicates
    : sides.localKeepsDuplicates;
  return {
    senderAcceptsOnce: !receiverKeeps,
    receiverAcceptsOnce: !senderKeeps,
  };
}

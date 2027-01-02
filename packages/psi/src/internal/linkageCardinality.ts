import type { RoundAcceptance } from "./roundResolution.ts";
import type { ClosureBlock } from "../entityClosure.ts";
import type { LinkageCardinality } from "@alcove/linkage-terms/linkageTermsPolicy";
import { manyToManyIsImplementedForStrategy } from "@alcove/linkage-terms/linkageTermsPolicy";
import { InternalConsistencyError } from "@alcove/errors/errors";
import { groupOf } from "./int32Groups.ts";
import { setOfAcceptedRank, type ReturnedRows } from "./partnerIndices.ts";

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
  returned: ReturnedRows,
): Array<ClosureBlock> {
  const blocks: Array<ClosureBlock> = [];
  // How many blocks there were once the latest one naming each set was built:
  // ranks accepted with one set share its rows, and no row is in two sets, so
  // a block takes each set once to name each of its rows once.
  const takenAt = new Int32Array(returned.placesOfSet.starts.length - 1);
  for (let j = 0; j < blocksByIter.length; ++j) {
    for (const block of blocksByIter[j]) {
      const partnerRows: Array<number> = [];
      for (const rank of block.partnerRanks) {
        const set = setOfAcceptedRank(returned, j, rank);
        if (set === 0)
          throw new InternalConsistencyError(
            "a linkage round matched a value whose partner records the " +
              "returned mapped-element list left without a row",
          );
        if (takenAt[set] === blocks.length + 1) continue;
        takenAt[set] = blocks.length + 1;
        for (const place of groupOf(returned.placesOfSet, set))
          partnerRows.push(returned.rows[place]);
      }
      blocks.push({ localRows: block.localRows, partnerRows });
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

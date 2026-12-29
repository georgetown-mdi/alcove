/**
 * The count-only index table's codec, for tests outside the engine's package.
 * The rest of the module stays internal: it holds the permutations.
 */
export {
  assertIndexTableNamesEachPseudonym,
  assertResponseElementsDistinct,
  decodeIndexTable,
  encodeIndexTable,
} from "../../internal/psi/countOnlyPermutation.ts";

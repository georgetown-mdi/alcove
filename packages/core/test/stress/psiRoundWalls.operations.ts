/**
 * The operations of a round the walls probe can run alone on the WebAssembly
 * engine, one a weekly job (scripts/list-stress-jobs.mjs).
 */
export const WALLS_OPERATIONS = [
  "createServerSetup",
  "createClientRequest",
  "processClientRequest",
  "computeAssociationTable",
] as const;

/** One of {@link WALLS_OPERATIONS}. */
export type WallsOperationName = (typeof WALLS_OPERATIONS)[number];

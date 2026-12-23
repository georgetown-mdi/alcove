// Every fuzz target, in the order the runner takes them. A pull request that
// changes a core file their `sources` name runs the fuzzing
// (.github/workflows/psi_reader_fuzz.yaml).

import { ENGINE_TARGETS } from "./engineTargets.ts";
import { EXCHANGE_TARGETS } from "./exchangeTargets.ts";
import { TABLE_TARGETS } from "./tableTargets.ts";

import type { FuzzTarget } from "./harness.ts";

export const TARGETS: ReadonlyArray<FuzzTarget> = [
  ...TABLE_TARGETS,
  ...ENGINE_TARGETS,
  ...EXCHANGE_TARGETS,
];

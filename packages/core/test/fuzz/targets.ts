// Every fuzz target, in the order the runner takes them. The core files their
// `sources` name are the ones whose change runs the fuzzing in a pull request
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

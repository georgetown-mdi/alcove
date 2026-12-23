import { PSI_CHUNK_MAX_ELEMENTS } from "@alcove/core/psi/psiChunks";

/**
 * The most PSI workers one browser exchange runs at once. Throughput stops
 * rising at the physical core count and falls past it, and each worker holds
 * its own engine of about 30 MB (docs/notes/wasm-parallel-evaluation.md).
 */
export const BROWSER_PSI_SHARD_CAP = 4;

/**
 * The longest gap measured between two progress reports of a split operation,
 * in milliseconds an element of one worker's chunk, rounded up. The page
 * measured it on the workers' merged count, so it is a lower bound on a
 * helper's own gap (docs/spec/PROTOCOL.md, "The browser runs its masking
 * across a pool of PSI workers").
 */
export const BROWSER_PSI_REPORT_GAP_MS_PER_ELEMENT = 1.98;

/**
 * How long one PSI worker of a split operation may report no progress before
 * the run fails as if it had stopped, and how long a helper's setup is waited
 * for: four times the longest measured gap over the largest chunk a worker
 * masks between two reports, rounded up to a minute.
 */
export const BROWSER_PSI_SHARD_PROGRESS_TIMEOUT_MS =
  Math.ceil(
    (4 * BROWSER_PSI_REPORT_GAP_MS_PER_ELEMENT * PSI_CHUNK_MAX_ELEMENTS) /
      60_000,
  ) * 60_000;

/**
 * The parts of `navigator` the shard policy reads; `navigator` itself
 * satisfies it. `userAgentData` is the Chromium client-hints object, absent
 * in other engines.
 */
export interface BrowserPsiShardEnvironment {
  readonly hardwareConcurrency?: number;
  readonly platform?: string;
  readonly userAgent?: string;
  readonly userAgentData?: { readonly platform?: string };
}

/**
 * Whether any of the browser's platform reports names a Mac. Any one is
 * enough, so a browser that reports a Mac through only one of them still
 * counts as macOS.
 */
export function browserRunsOnMacOs(
  environment: BrowserPsiShardEnvironment,
): boolean {
  if (environment.userAgentData?.platform === "macOS") return true;
  if (environment.platform?.startsWith("Mac") === true) return true;
  return environment.userAgent?.includes("Macintosh") === true;
}

/**
 * How many PSI workers a browser exchange runs: one on macOS, where Chrome's
 * renderer crashed at a low rate with several PSI engines computing at once
 * (docs/notes/wasm-parallel-evaluation.md, Renderer crash in the workers arm
 * on the Mac), and otherwise the reported logical core count up to
 * {@link BROWSER_PSI_SHARD_CAP}. A missing or unusable core count gives one.
 */
export function browserPsiShardCount(
  environment: BrowserPsiShardEnvironment,
): number {
  if (browserRunsOnMacOs(environment)) return 1;
  const cores = environment.hardwareConcurrency;
  if (cores === undefined || !Number.isInteger(cores) || cores < 1) return 1;
  return Math.min(cores, BROWSER_PSI_SHARD_CAP);
}

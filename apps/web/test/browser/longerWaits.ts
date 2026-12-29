import { vi } from "vitest";

/**
 * How long a browser test's `vi.waitFor` or `vi.waitUntil` waits where the call
 * states no limit; Vitest's own 1 s runs out on a loaded machine. Under the
 * browser project's test timeout, so that a wait that fails reports what it
 * waited for. A test of how quickly something happens states its own limit.
 */
const BROWSER_WAIT_TIMEOUT_MS = 10_000;

function withLimit(options: Parameters<typeof vi.waitFor>[1]) {
  if (typeof options === "number") return options;
  return { ...options, timeout: options?.timeout ?? BROWSER_WAIT_TIMEOUT_MS };
}

// Vitest has no setting for either limit, so both functions are replaced.
const waitFor = vi.waitFor;
const waitUntil = vi.waitUntil;
vi.waitFor = (callback, options) => waitFor(callback, withLimit(options));
vi.waitUntil = (callback, options) => waitUntil(callback, withLimit(options));

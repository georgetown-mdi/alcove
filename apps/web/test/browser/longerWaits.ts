import { server } from "vitest/browser";
import { vi } from "vitest";

/**
 * Gives a `vi.waitFor` or `vi.waitUntil` that states no limit the browser
 * project's `expect.poll.timeout`. A test of how quickly something happens
 * states its own limit.
 */
const UNSTATED_TIMEOUT_MS = server.config.expect.poll?.timeout;

function withLimit(options: Parameters<typeof vi.waitFor>[1]) {
  if (typeof options === "number") return options;
  return { ...options, timeout: options?.timeout ?? UNSTATED_TIMEOUT_MS };
}

// Vitest has no setting for either limit, so both functions are replaced.
const waitFor = vi.waitFor;
const waitUntil = vi.waitUntil;
vi.waitFor = (callback, options) => waitFor(callback, withLimit(options));
vi.waitUntil = (callback, options) => waitUntil(callback, withLimit(options));

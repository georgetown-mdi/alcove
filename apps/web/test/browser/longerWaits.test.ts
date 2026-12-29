import { describe, expect, test, vi } from "vitest";

/** Past the 1 s Vitest waits where a call states no limit. */
const LATE_MS = 1_500;

/** A check that holds only once {@link LATE_MS} have passed. */
function lateCheck(): () => boolean {
  const from = performance.now();
  return () => performance.now() - from >= LATE_MS;
}

describe.each(["waitFor", "waitUntil"] as const)("vi.%s", (name) => {
  const wait = (options?: number | { timeout?: number; interval?: number }) => {
    const done = lateCheck();
    return name === "waitFor"
      ? vi.waitFor(() => expect(done()).toBe(true), options)
      : vi.waitUntil(done, options);
  };

  test.each([
    ["no options", undefined],
    ["options without a limit", { interval: 20 }],
  ])("given %s, outlasts Vitest's own limit", async (_given, options) => {
    await expect(wait(options)).resolves.not.toThrow();
  });

  test.each([
    ["a number", 50],
    ["an option", { timeout: 50 }],
  ])("keeps a limit stated as %s", async (_form, options) => {
    await expect(wait(options)).rejects.toThrow();
  });
});

import { describe, expect, onTestFinished, test, vi } from "vitest";
import { page } from "vitest/browser";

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

describe("expect.poll", () => {
  test("given no limit, outlasts Vitest's own limit", async () => {
    await expect.poll(lateCheck()).toBe(true);
  });

  test("keeps a stated limit", async () => {
    await expect(
      expect.poll(lateCheck(), { timeout: 50 }).toBe(true),
    ).rejects.toThrow();
  });
});

// Vitest ends this wait with the test's own time where the call states no
// limit, so `expect.poll.timeout` does not reach it.
test("expect.element given no limit outlasts Vitest's 1 s", async () => {
  const late = document.createElement("p");
  late.textContent = "Arrived late";
  const timer = setTimeout(() => document.body.append(late), LATE_MS);
  onTestFinished(() => {
    clearTimeout(timer);
    late.remove();
  });
  await expect.element(page.getByText("Arrived late")).toBeInTheDocument();
});

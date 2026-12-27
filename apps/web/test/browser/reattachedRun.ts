import { expect, vi } from "vitest";
import { page } from "vitest/browser";

import { REATTACHED_RETRY_LABEL } from "@exchange/RunSurface";

/** The part of a screen's job API stub the steps below read and drive. */
interface ReattachedJobApi {
  captured: ReadonlyArray<{ url: string; method: string; body?: unknown }>;
  emitEvent: (event: object) => void;
  closeEvents: () => void;
}

/**
 * On a screen whose start answered 409, fail the run of an opened
 * `alcove.yaml` it re-attached to, `job-live`: the advice ends in the step that
 * opens that file, and the retry says that it starts this screen's exchange,
 * does so with the request the screen first made, and discards the run shown.
 * The stub answers the start after the discard with `job-7`.
 */
export async function expectReattachedRunLeftForOwnExchange(
  api: ReattachedJobApi,
): Promise<void> {
  const requested = (url: string, method = "GET") =>
    api.captured.filter((r) => r.url === url && r.method === method);
  await vi.waitFor(() =>
    expect(requested("/api/jobs/job-live/events")).toHaveLength(1),
  );
  api.emitEvent({
    v: 1,
    type: "error",
    category: "config",
    message: "the folder is missing",
    cause: { kind: "folder-missing", path: "/data/drop", code: "ENOENT" },
  });
  api.closeEvents();
  await expect
    .element(
      page.getByText(
        "Create or mount the folder, or correct its path in your working " +
          "folder's alcove.yaml, then discard this run on the start page, " +
          "choose Create an invitation there, and choose " +
          '"Open configuration in my folder".',
      ),
    )
    .toBeInTheDocument();
  expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
  const retry = page.getByRole("button", {
    name: "Discard this run and start the one you set up here",
  });
  expect(REATTACHED_RETRY_LABEL).toBe(
    "Discard this run and start the one you set up here",
  );
  await expect.element(retry).not.toHaveAttribute("aria-haspopup");
  await retry.click();
  await vi.waitFor(() =>
    expect(requested("/api/jobs/job-7/events")).toHaveLength(1),
  );
  expect(requested("/api/jobs/job-live", "DELETE")).toHaveLength(1);
  const starts = requested("/api/jobs", "POST");
  expect(starts).toHaveLength(2);
  expect(starts[1].body).toEqual(starts[0].body);
}

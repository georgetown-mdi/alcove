import { beforeEach, expect, test, vi } from "vitest";

import PSI from "@openmined/psi.js";

import { linkViaSinglePassPSI } from "../src/singlePassLink.ts";
import { PSI_SET_TOO_LARGE_ABORT_REASON } from "@alcove/connection/partnerAbortFrame";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import { RoundSetLimitError } from "@alcove/errors/errors";
import { fanOutFreeBounds } from "../src/testing/singlePassBounds.ts";
import { makeParticipant } from "../src/testing/psiRuns.ts";

import type { MessageConnection } from "@alcove/connection/messageConnection";

// The set maximum is millions of values, so the table build is given a lower
// one, or made to fail for another cause.
const build = vi.hoisted(() => ({
  setMaximum: undefined as number | undefined,
  failure: undefined as Error | undefined,
}));

vi.mock("../src/singlePassIndexTable.ts", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../src/singlePassIndexTable.ts")>();
  return {
    ...original,
    getDistinctValuesAndIndices: (
      ...[data, fansOut, cellWidths, setMaximum]: Parameters<
        typeof original.getDistinctValuesAndIndices
      >
    ) => {
      if (build.failure !== undefined) throw build.failure;
      return original.getDistinctValuesAndIndices(
        data,
        fansOut,
        cellWidths,
        build.setMaximum ?? setMaximum,
      );
    },
  };
});

const psiLibrary = await PSI();

beforeEach(() => {
  build.setMaximum = undefined;
  build.failure = undefined;
});

// What a run over four values of its own sent, and what it rejected with.
async function refusedRun(role: "starter" | "joiner") {
  const [conn] = createMessagePipe();
  const sent: Array<unknown> = [];
  const recording: MessageConnection = {
    send: (frame) => {
      sent.push(frame);
      return Promise.resolve();
    },
    receive: (timeoutMs) => conn.receive(timeoutMs),
    close: () => conn.close(),
  };
  const error: unknown = await linkViaSinglePassPSI(
    { cardinality: "one-to-one" },
    makeParticipant(psiLibrary, role),
    recording,
    [["a", "b", "c", "d"]],
    fanOutFreeBounds(1, 2),
    false,
    -1,
  ).then(
    () => {
      throw new Error("expected the run to be refused");
    },
    (reason: unknown) => reason,
  );
  return { sent, error };
}

test.each(["starter", "joiner"] as const)(
  "a %s whose own set is over the maximum sends the too-large abort, then its refusal",
  async (role) => {
    build.setMaximum = 3;
    const { sent, error } = await refusedRun(role);
    expect(error).toBeInstanceOf(RoundSetLimitError);
    expect((error as RoundSetLimitError).reason).toBe("over-set-maximum");
    expect(sent).toEqual([
      { decision: "abort", abortReasons: [PSI_SET_TOO_LARGE_ABORT_REASON] },
    ]);
  },
);

test("a table build that fails for another cause sends nothing and ends on its own error", async () => {
  build.failure = new Error("the table could not be built");
  const { sent, error } = await refusedRun("starter");
  expect(error).toBe(build.failure);
  expect(sent).toEqual([]);
});

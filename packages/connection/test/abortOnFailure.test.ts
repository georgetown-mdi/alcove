import { expect, test } from "vitest";

import {
  LOCAL_FAULT_ABORT_REASON,
  PSI_SET_REFUSED_ABORT_REASON,
  PSI_SET_TOO_LARGE_ABORT_REASON,
  abortOnFailure,
} from "../src/partnerAbortFrame.ts";

import type { AbortReasonAfterTerms } from "../src/partnerAbortFrame.ts";
import type { MessageConnection } from "../src/messageConnection.ts";

const failure = new Error("the step failed");

const abortFrame = (reason: AbortReasonAfterTerms) => ({
  decision: "abort",
  abortReasons: [reason],
});

// A connection recording what it is asked to send, then running `onSend`.
function recording(
  onSend: () => Promise<void> = () => Promise.resolve(),
  members: Partial<MessageConnection> = {},
): { conn: MessageConnection; sent: Array<unknown> } {
  const sent: Array<unknown> = [];
  return {
    sent,
    conn: {
      send: (frame) => {
        sent.push(frame);
        return onSend();
      },
      receive: () => new Promise<unknown>(() => {}),
      close: () => Promise.resolve(),
      ...members,
    },
  };
}

// What `run` rejected with, or a failed test where it did not reject.
const rejectionOf = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => {
      throw new Error("expected a rejection");
    },
    (err: unknown) => err,
  );

test.each([
  ["a value", () => "done"],
  ["a promise", () => Promise.resolve("done")],
])(
  "a step returning %s sends nothing and its result is returned",
  async (_form, step) => {
    const { conn, sent } = recording();
    expect(await abortOnFailure(conn, LOCAL_FAULT_ABORT_REASON, step)).toBe(
      "done",
    );
    expect(sent).toEqual([]);
  },
);

test.each([
  [
    "throws",
    () => {
      throw failure;
    },
  ],
  ["rejects", () => Promise.reject(failure)],
])(
  "a step that %s sends the fixed reason and its error propagates",
  async (_form, step) => {
    const { conn, sent } = recording();
    expect(
      await rejectionOf(abortOnFailure(conn, LOCAL_FAULT_ABORT_REASON, step)),
    ).toBe(failure);
    expect(sent).toEqual([abortFrame(LOCAL_FAULT_ABORT_REASON)]);
  },
);

test("a reason function picks the reason from the error", async () => {
  const other = new Error("another failure");
  const reason = (err: unknown) =>
    err === failure
      ? PSI_SET_TOO_LARGE_ABORT_REASON
      : PSI_SET_REFUSED_ABORT_REASON;
  const { conn, sent } = recording();
  for (const err of [failure, other])
    expect(
      await rejectionOf(
        abortOnFailure(conn, reason, () => Promise.reject(err)),
      ),
    ).toBe(err);
  expect(sent).toEqual([
    abortFrame(PSI_SET_TOO_LARGE_ABORT_REASON),
    abortFrame(PSI_SET_REFUSED_ABORT_REASON),
  ]);
});

test("a reason function returning undefined sends nothing, and the error propagates", async () => {
  const { conn, sent } = recording();
  expect(
    await rejectionOf(
      abortOnFailure(
        conn,
        () => undefined,
        () => Promise.reject(failure),
      ),
    ),
  ).toBe(failure);
  expect(sent).toEqual([]);
});

test("the step's error propagates where sending the abort fails", async () => {
  const failingSend = recording(() => Promise.reject(new Error("closed")));
  const failingWait = recording(undefined, {
    setPartnerStepWait: () => {
      throw new Error("the connection is gone");
    },
  });
  for (const { conn } of [failingSend, failingWait])
    expect(
      await rejectionOf(
        abortOnFailure(conn, LOCAL_FAULT_ABORT_REASON, () =>
          Promise.reject(failure),
        ),
      ),
    ).toBe(failure);
  expect(failingSend.sent).toEqual([abortFrame(LOCAL_FAULT_ABORT_REASON)]);
});

test("the error propagates only once the abort is sent", async () => {
  let finishSend = (): void => {};
  const { conn, sent } = recording(
    () =>
      new Promise((resolve) => {
        finishSend = resolve;
      }),
  );
  let settled = false;
  const run = rejectionOf(
    abortOnFailure(conn, LOCAL_FAULT_ABORT_REASON, () =>
      Promise.reject(failure),
    ),
  ).finally(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(sent).toHaveLength(1);
  expect(settled).toBe(false);
  finishSend();
  expect(await run).toBe(failure);
});

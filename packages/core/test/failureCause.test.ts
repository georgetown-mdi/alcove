import { describe, expect, test } from "vitest";

import { bilateralMismatch } from "../src/connection/fileSyncRendezvous.ts";
import {
  BilateralModeMismatchError,
  ConnectionError,
} from "@alcove/errors/errors";
import { classifyFailure } from "../src/failureClass.ts";
import {
  failureCauseOf,
  failureCauseSentence,
  UNREAD_MESSAGES_OVER_LIMIT_REMEDY,
  unreadMessagesOverLimitError,
} from "@alcove/failure-causes/failureCause";
import {
  TURN_PROVIDER_REQUEST_TIMEOUT_MS,
  turnProviderMintFailureCause,
} from "../src/turnProvider.ts";

describe("the failure-cause catalog", () => {
  test.each([
    [{ kind: "refused", status: 401 }, { status: 401 }],
    [{ kind: "refused", status: 403 }, { status: 403 }],
    [{ kind: "refused", status: 404 }, { status: 404 }],
    [
      { kind: "refused", status: 429 },
      { failure: "refused", status: 429 },
    ],
    [
      { kind: "unreachable", reason: "timeout" },
      { failure: "no-answer", timedOutMs: 2_000 },
    ],
    [{ kind: "unreachable", reason: "network" }, { failure: "no-connection" }],
    [
      { kind: "malformed", problem: "not-ice-servers" },
      { failure: "not-ice-servers" },
    ],
    [
      { kind: "malformed", problem: "no-kept-url" },
      { failure: "no-usable-server" },
    ],
  ] as const)("a mint outcome %j is the cause %j", (outcome, facts) => {
    const cause = turnProviderMintFailureCause("cloudflare", outcome, 2_000);
    expect(cause).toEqual({
      kind:
        "failure" in facts ? "turn-credential-not-minted" : "turn-key-refused",
      provider: "cloudflare",
      ...facts,
    });
  });

  test("a timed-out mint states the default wait when none is given", () => {
    expect(
      turnProviderMintFailureCause("cloudflare", {
        kind: "unreachable",
        reason: "timeout",
      }),
    ).toMatchObject({ timedOutMs: TURN_PROVIDER_REQUEST_TIMEOUT_MS });
  });

  test("a file-handling mismatch is the hello's refusal stating the sentence, its setting the one compared first", () => {
    const hello = {
      retainFiles: true,
      locklessRendezvous: true,
    } as Parameters<typeof bilateralMismatch>[0];
    const both = bilateralMismatch(hello, {
      retainFiles: false,
      locklessRendezvous: false,
    });
    expect(both).toBeInstanceOf(BilateralModeMismatchError);
    expect(failureCauseOf(both)).toEqual({
      kind: "file-handling-mismatch",
      setting: "retain-files",
      thisSideOn: false,
    });
    expect(both?.message).toBe(failureCauseSentence(failureCauseOf(both)!));
    expect(
      failureCauseOf(
        bilateralMismatch(hello, {
          retainFiles: true,
          locklessRendezvous: false,
        }),
      ),
    ).toEqual({
      kind: "file-handling-mismatch",
      setting: "lockless-rendezvous",
      thisSideOn: false,
    });
    expect(
      bilateralMismatch(hello, { retainFiles: true, locklessRendezvous: true }),
    ).toBeUndefined();
  });

  test("unread messages over a bound are a transport failure, which a retry can get past, stating the sentence", () => {
    const error = unreadMessagesOverLimitError({
      limit: "messages",
      limitMessages: 1_024,
    });
    expect(error).toBeInstanceOf(ConnectionError);
    expect(error.kind).toBe("transport");
    expect(classifyFailure(error)).toBe("unavailable");
    expect(failureCauseOf(error)).toEqual({
      kind: "unread-messages-over-limit",
      limit: "messages",
      limitMessages: 1_024,
    });
    expect(error.message).toBe(failureCauseSentence(failureCauseOf(error)!));
    expect(UNREAD_MESSAGES_OVER_LIMIT_REMEDY).toBe(
      "Run the exchange again when this computer is less busy, or on a faster computer.",
    );
  });
});

import { describe, expect, test } from "vitest";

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
});

import { describe, expect, test } from "vitest";

import { AuthenticationError, markStatesItsOwnNextStep } from "@alcove/core";

import {
  HOST_KEY_MISMATCH_TITLE,
  failureFor,
} from "@exchange/useInviterExchange";
import { BROWSER_HOST_KEY_MISMATCH_GUIDANCE } from "@psi/transport/browserSsh/browserHostKeyMismatch";

// A browser SFTP run whose server key matched no pin: the alert names the
// server key, not a dead invitation, and states the browser's own step.

function mismatch(): AuthenticationError {
  return markStatesItsOwnNextStep(
    new AuthenticationError(
      "The SFTP server's host key SHA256:presented matches no pinned key.",
      { cause: new Error(BROWSER_HOST_KEY_MISMATCH_GUIDANCE) },
    ),
  );
}

describe("a browser SFTP host-key mismatch", () => {
  test.each(["inviter", "acceptor"] as const)(
    "takes its own title and recovery step in the %s's alert, with no retry",
    (seat) => {
      const failure = failureFor("security", mismatch(), { seat });
      expect(failure.title).toBe(HOST_KEY_MISMATCH_TITLE);
      expect(failure.message).toContain(BROWSER_HOST_KEY_MISMATCH_GUIDANCE);
      expect(failure.hostKeyMismatch).toBe(true);
      expect(failure.retry).toBe("withheld");
    },
  );

  test("leaves another self-explaining security refusal its invitation title", () => {
    const refusal = markStatesItsOwnNextStep(
      new AuthenticationError(
        "This invitation has expired. Ask for a new one.",
      ),
    );
    const failure = failureFor("security", refusal, { seat: "acceptor" });
    expect(failure.title).toBe("This invitation can no longer be used");
    expect(failure.hostKeyMismatch).toBeUndefined();
  });
});

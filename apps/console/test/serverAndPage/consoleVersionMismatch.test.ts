import { describe, expect, test, vi } from "vitest";

import { PARTNER_REFUSED_EXIT_CODE } from "@alcove/cli-contract";

import { failureFor } from "@exchange/runFailure";
import { relayedTerminalErrorOf } from "@psi/jobClient/serverJobExchangeDriver";
import { validateAndSanitizeEvent } from "@jobs/cliDriver";

import type { OlderVersionSide } from "@alcove/errors/errors";

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (
    await import("../../../web/test/utils/clientConfigMock")
  ).consoleClientConfigMock(importOriginal),
);

// The CLI's terminal events for each side of a version mismatch: the report
// is the refusal raised at the key exchange, or at a file-sync rendezvous
// hello.
const KEX_REPORT: Record<OlderVersionSide, string> = {
  "this-party":
    "the partner runs a version of Alcove this party cannot exchange with; " +
    "this party runs the older version and must update",
  partner:
    "the partner runs a version of Alcove this party cannot exchange with; " +
    "the partner runs the older version and must update",
  unknown:
    "the partner runs a version of Alcove this party cannot exchange with; " +
    "the party on the older version must update",
};

const FILE_SYNC_REPORT =
  "the partner runs a version of Alcove this party cannot exchange with: " +
  "this party supports protocol versions 1 and the partner supports 2, 3; " +
  "this party runs the older version and must update";

const CLI_NEXT_STEP =
  "You run the older version of Alcove: update it to the latest version " +
  "(in a container, pull the latest image, or move a pinned version to " +
  "it), then run the exchange again.";

const LEAD =
  "The exchange stopped because you and your partner run different " +
  "versions of Alcove, and running it again stops the same way. ";

const HOW_EACH_PARTY_UPDATES =
  "In a browser, reloading the page updates it; on the command line, " +
  "updating to the latest version does (in a container, by pulling the " +
  "latest image or moving a pinned version to it), and a console also " +
  "needs a restart.";

const REMEDY: Record<OlderVersionSide, string> = {
  "this-party":
    "This console runs the older version: update Alcove to the latest " +
    "version (in a container, pull the latest image, or move a pinned " +
    "version to it), then start the console again.",
  partner:
    "Your partner runs the older version: ask them to update Alcove. " +
    HOW_EACH_PARTY_UPDATES,
  unknown:
    "Whichever of you runs the older version updates Alcove. " +
    HOW_EACH_PARTY_UPDATES,
};

function relayedMismatch(report: string, olderVersion: unknown) {
  const event = validateAndSanitizeEvent({
    v: 1,
    type: "error",
    category: "exchange",
    message: `${report}\n${CLI_NEXT_STEP}`,
    nextStep: CLI_NEXT_STEP,
    recoveryHint: true,
    exitCode: PARTNER_REFUSED_EXIT_CODE,
    olderVersion,
  });
  if (event === null) throw new Error("the relay refused the event");
  return { event, error: relayedTerminalErrorOf(event) };
}

describe("a console run refused over a version mismatch", () => {
  test.each(["this-party", "partner", "unknown"] as const)(
    "names the side the CLI states (%s) and its update, in place of the partner refusal",
    (olderVersion) => {
      for (const seat of ["inviter", "acceptor"] as const) {
        const { error } = relayedMismatch(
          KEX_REPORT[olderVersion],
          olderVersion,
        );
        expect(error.olderVersion).toBe(olderVersion);
        const failure = failureFor("exchange", error, {
          channel: "webrtc",
          seat,
        });
        expect(failure).toMatchObject({
          category: "config",
          title: "You and your partner run different versions of Alcove",
          message: LEAD + REMEDY[olderVersion],
          settingsCannotResolve: true,
          retry: "withheld",
          reportedCause: KEX_REPORT[olderVersion],
        });
        expect(failure.message).not.toContain(CLI_NEXT_STEP);
      }
    },
  );

  test("the file-sync refusal reaches the same copy", () => {
    const { error } = relayedMismatch(FILE_SYNC_REPORT, "this-party");
    const failure = failureFor("exchange", error, { channel: "filedrop" });
    expect(failure.title).toBe(
      "You and your partner run different versions of Alcove",
    );
    expect(failure.message).toBe(LEAD + REMEDY["this-party"]);
    expect(failure.reportedCause).toBe(FILE_SYNC_REPORT);
  });

  test.each([["older"], [1], [null], [{ side: "partner" }]])(
    "drops a side the CLI does not emit (%j), leaving the partner refusal",
    (olderVersion) => {
      const { event, error } = relayedMismatch(
        KEX_REPORT.partner,
        olderVersion,
      );
      expect("olderVersion" in event).toBe(false);
      expect(error.olderVersion).toBeUndefined();
      expect(failureFor("exchange", error, { channel: "webrtc" }).title).toBe(
        "Your partner refused this exchange",
      );
    },
  );
});

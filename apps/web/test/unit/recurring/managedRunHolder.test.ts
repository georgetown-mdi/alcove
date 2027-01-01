import { describe, expect, test } from "vitest";

import {
  runNotStartedHere,
  runNotStartedHereText,
} from "@recurring/managedRunHolder";

// Which run a saved exchange's page did not start, and what its top says of it.

const FREE = {
  lockHeld: false,
  windowStage: undefined,
  heldHere: false,
  readDuringOwnRun: false,
};

describe("runNotStartedHere", () => {
  test("names a run of this window by its stage, and one of another", () => {
    expect(runNotStartedHere(FREE, false)).toBeUndefined();
    const here = { ...FREE, lockHeld: true, heldHere: true };
    expect(runNotStartedHere({ ...here, windowStage: "waiting" }, false)).toBe(
      "here-waiting",
    );
    expect(
      runNotStartedHere({ ...here, windowStage: "exchanging" }, false),
    ).toBe("here-exchanging");
    expect(runNotStartedHere({ ...FREE, lockHeld: true }, false)).toBe(
      "elsewhere",
    );
  });

  test("names none for the page's own run, its reading included after it ends", () => {
    const own = {
      lockHeld: true,
      windowStage: "exchanging",
      heldHere: true,
      readDuringOwnRun: true,
    } as const;
    expect(runNotStartedHere(own, true)).toBeUndefined();
    expect(runNotStartedHere(own, false)).toBeUndefined();
  });

  test("names none where this window holds the lock for something other than a run", () => {
    expect(
      runNotStartedHere({ ...FREE, lockHeld: true, heldHere: true }, false),
    ).toBeUndefined();
  });
});

describe("runNotStartedHereText", () => {
  test("says of each run only what the page knows of it", () => {
    expect(runNotStartedHereText("here-waiting", true)).toBe(
      "A scheduled run of this exchange is waiting for your partner in this " +
        "window. You can stop it here: turn off the schedule under Local " +
        "settings and save. It then ends within about 10 minutes.",
    );
    expect(runNotStartedHereText("here-waiting", false)).toBe(
      "A scheduled run of this exchange is waiting for your partner in this " +
        "window. Its schedule is off, so it ends within about 10 minutes.",
    );
    expect(runNotStartedHereText("here-exchanging", true)).toBe(
      "A scheduled run of this exchange has reached your partner and is going " +
        "on in this window. It cannot be stopped here.",
    );
    expect(runNotStartedHereText("elsewhere", true)).toBe(
      "This exchange is running in another window or tab of this app, or in " +
        "the installed app.",
    );
  });
});

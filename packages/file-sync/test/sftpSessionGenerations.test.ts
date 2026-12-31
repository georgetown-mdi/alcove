import { describe, expect, test } from "vitest";

import { InternalConsistencyError } from "@alcove/errors/errors";
import { markFailureCause } from "@alcove/failure-causes/failureCause";

import {
  dialFailureToReport,
  SftpSessionGenerations,
} from "../src/sftpSessionGenerations.ts";

const NO_LOSSES = { partner: 0, deliberate: 0, teardown: 0, fatal: 0 };

describe("dialFailureToReport", () => {
  const unmarked = new Error("connection refused");
  const marked = markFailureCause(new Error("too many sessions"), {
    kind: "sftp-connections-refused",
  });

  test("a failure with no marked cause does not replace one that has it", () => {
    expect(dialFailureToReport(marked, unmarked)).toBe(marked);
  });

  test("the latest is reported otherwise", () => {
    const later = new Error("timed out");
    expect(dialFailureToReport(undefined, unmarked)).toBe(unmarked);
    expect(dialFailureToReport(unmarked, later)).toBe(later);
    expect(dialFailureToReport(unmarked, marked)).toBe(marked);
  });
});

describe("SftpSessionGenerations", () => {
  test("starts with no session and no loss", () => {
    const sessions = new SftpSessionGenerations();
    expect(sessions.established).toBe(0);
    expect(sessions.liveGeneration).toBeUndefined();
    expect(sessions.losses).toEqual(NO_LOSSES);
  });

  test("operations cut off by one drop charge one lost session", () => {
    const sessions = new SftpSessionGenerations();
    const lost = sessions.dialSucceeded();
    expect(sessions.recordLoss(lost, "partner")).toBe(true);
    expect(sessions.recordLoss(lost, "partner")).toBe(false);
    expect(sessions.recordLoss(sessions.liveGeneration, "partner")).toBe(false);
    expect(sessions.losses).toEqual({ ...NO_LOSSES, partner: 1 });
  });

  test("a late report of an old loss leaves the session that replaced it live", () => {
    const sessions = new SftpSessionGenerations();
    const first = sessions.dialSucceeded();
    sessions.recordLoss(first, "partner");
    const second = sessions.dialSucceeded();
    expect(sessions.recordLoss(first, "partner")).toBe(false);
    expect(sessions.liveGeneration).toBe(second);
    expect(sessions.established).toBe(2);
  });

  test("two sessions lost are two losses, each under its own cause", () => {
    const sessions = new SftpSessionGenerations();
    sessions.recordLoss(sessions.dialSucceeded(), "partner");
    sessions.recordLoss(sessions.dialSucceeded(), "teardown");
    expect(sessions.losses).toEqual({ ...NO_LOSSES, partner: 1, teardown: 1 });
  });

  test("refuses a dial over a session whose end was not recorded", () => {
    const sessions = new SftpSessionGenerations();
    const live = sessions.dialSucceeded();
    expect(() => sessions.dialSucceeded()).toThrow(InternalConsistencyError);
    expect(sessions.liveGeneration).toBe(live);
    expect(sessions.established).toBe(1);
  });
});

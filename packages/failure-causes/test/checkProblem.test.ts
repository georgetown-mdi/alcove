import { describe, expect, test } from "vitest";

import {
  changeSettingStep,
  grantAccessStep,
  LOCAL_CHECK_CAUSE_SENTENCES,
  mountFolderStep,
  mountPointStep,
  SHARE_SIGN_IN_STEP,
  signInToShareStep,
  unfinishedRunSentences,
} from "../src/checkProblem.ts";

const SUBJECT = "/work/subject";

describe("the sentence of each cause", () => {
  test.each(Object.entries(LOCAL_CHECK_CAUSE_SENTENCES))(
    "%s is a whole sentence naming what it is about",
    (kind, sentence) => {
      // A settingUnusable reason is whole sentences already.
      const text = sentence(
        kind === "settingUnusable" ? `${SUBJECT}.` : SUBJECT,
      );
      expect(text).toMatch(/^[A-Z/].*\.$/);
      expect(text.includes(SUBJECT)).toBe(kind !== "connectionRoleMissing");
    },
  );
});

test("the note of an earlier run says when it may have sent, where known, and what becomes of the note", () => {
  const startedAt = "2026-11-02T09:00:00Z";
  const checked = unfinishedRunSentences(SUBJECT, startedAt, "check");
  expect(checked).toContain(`to your partner at ${startedAt}, and no `);
  expect(checked).toContain(`Its note is at ${SUBJECT}, and the next run`);
  const undated = unfinishedRunSentences(SUBJECT, undefined, "run");
  expect(undated).toContain("to your partner, and no ");
  expect(undated).toContain(`Its note is at ${SUBJECT}, and this run's own`);
});

describe("the steps", () => {
  test("a setting to change is named, and a missing role and refused terms have steps of their own", () => {
    expect(changeSettingStep("notAFile", "signing.identity_file", false)).toBe(
      "set signing.identity_file in the config file.",
    );
    expect(
      changeSettingStep("connectionRoleMissing", "connection.role", false),
    ).toContain("role: acceptor");
    expect(
      changeSettingStep("termsRefused", "linkage_terms.output", false),
    ).toContain("alcove terms update");
    expect(
      changeSettingStep("termsRefused", "linkage_terms.output", true),
    ).toContain("from a new invitation");
    expect(
      changeSettingStep("settingUnusable", "connection.server.host", false),
    ).toBe("correct connection.server.host in the config file.");
  });

  test("a folder to mount says why where it holds the key file", () => {
    expect(mountFolderStep("folderMissing", "/work", false)).toContain(
      "mount /work so this process can reach it",
    );
    expect(mountFolderStep("folderUnreachable", "/work", true)).toContain(
      "saves the rotated key there",
    );
    expect(mountFolderStep("keyFileMounted", "/work", true)).toBe(
      "mount the folder /work instead of the key file alone.",
    );
  });

  test("a folder the image has a mount point for is offered both", () => {
    expect(mountPointStep("/sync", "/rendezvous", "connection.path")).toBe(
      "mount the folder at /sync, or mount it at /rendezvous and set " +
        "connection.path to /rendezvous in the config file.",
    );
  });

  test("access is asked for as the cause needs it", () => {
    expect(grantAccessStep("folderUnreachable", "/work")).toContain(
      "read and write in /work",
    );
    expect(grantAccessStep("fileUnreadable", "/work/f")).toContain(
      "to read /work/f",
    );
  });

  test("a share's sign-in is asked for of the account that runs the exchange", () => {
    expect(signInToShareStep("//host/share")).toBe(
      "run 'alcove doctor mount' on //host/share as the account that will " +
        `run the exchange. ${SHARE_SIGN_IN_STEP}`,
    );
  });
});

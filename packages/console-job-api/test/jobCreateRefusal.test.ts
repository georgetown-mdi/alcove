import { describe, expect, test } from "vitest";

import {
  isJobCreateRefusalReason,
  isZeroSetupSftpRefusalReason,
} from "@alcove/console-job-api/jobCreateRefusal";

// The tokens a console sends today, written out rather than read from the
// module, so a token dropped from or renamed in the list fails here.
const SENT_TOKENS = [
  "signing-identity-in-rendezvous",
  "sftp-url-directory",
  "mounted-key-file-absent",
  "mounted-key-file-invalid",
  "mounted-key-file-newer",
  "mounted-signing-identity-mismatch",
  "opened-configuration-not-runnable",
  "sftp-credential-console-file",
  "working-folder-configuration-present",
  "working-folder-console-exchange",
  "working-folder-unwritable",
  "coordination-server-changed",
  "sftp-server-changed",
] as const;

const ZERO_SETUP_TOKENS = ["sftp-url-directory"];

const UNLISTED_VALUES: ReadonlyArray<unknown> = [
  "who-knows",
  "sftp-connection-changed",
  "",
  "SFTP-URL-DIRECTORY",
  "sftp-url-directory ",
  " sftp-url-directory",
  "constructor",
  "toString",
  "__proto__",
  "hasOwnProperty",
  undefined,
  null,
  0,
  true,
  {},
  ["sftp-url-directory"],
  { reason: "sftp-url-directory" },
  new String("sftp-url-directory"),
];

describe("the job-create refusal allowlist", () => {
  test.each(SENT_TOKENS)("admits the sent token %s", (token) => {
    expect(isJobCreateRefusalReason(token)).toBe(true);
  });

  test("refuses every value that is not a listed token", () => {
    for (const value of UNLISTED_VALUES)
      expect(isJobCreateRefusalReason(value)).toBe(false);
  });

  test("admits only the remote-directory token as a zero-setup refusal", () => {
    for (const token of SENT_TOKENS)
      expect(isZeroSetupSftpRefusalReason(token)).toBe(
        ZERO_SETUP_TOKENS.includes(token),
      );
    for (const value of UNLISTED_VALUES)
      expect(isZeroSetupSftpRefusalReason(value)).toBe(false);
  });
});

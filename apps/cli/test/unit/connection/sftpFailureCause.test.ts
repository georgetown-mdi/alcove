import { describe, expect, test } from "vitest";

import {
  NAME_NOT_RESOLVED_CODES,
  NO_CONNECTION_CODES,
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import {
  explainDialFailure,
  explainFolderOpenFailure,
} from "../../../src/connection/sftpFailureCause";

// The rejections as the installed ssh2 raises them; the same failures are
// driven against a server in test/integration/sftpFailureCauses.test.ts.
const REFUSED = new Error(
  "getConnection: All configured authentication methods failed",
);
const SERVER = { host: "sftp.example.org", username: "ana" };
const PASSWORD = "hunter2-value";
const PRIVATE_KEY =
  "-----BEGIN OPENSSH PRIVATE KEY-----\nc2VjcmV0LWJ5dGVz\n" +
  "-----END OPENSSH PRIVATE KEY-----";

const withCode = (code: unknown): Error =>
  Object.assign(new Error("getConnection: failed"), { code });

describe("a refused sign-in", () => {
  test.each([
    ["a password", { password: PASSWORD }, "password"],
    ["a key", { privateKey: PRIVATE_KEY }, "key"],
    [
      "a password and a key",
      { password: PASSWORD, privateKey: PRIVATE_KEY },
      "password-and-key",
    ],
  ])(
    "with %s states which was offered and never its value",
    (_, offered, credential) => {
      const failure = explainDialFailure(
        REFUSED,
        { ...SERVER, ...offered },
        "sign-in-refused",
      );
      const cause = failureCauseOf(failure);
      expect(cause).toEqual({
        kind: "sftp-sign-in-refused",
        username: "ana",
        credential,
      });
      const shown = sanitizeErrorForDisplay(failure) + JSON.stringify(cause);
      expect(shown).not.toContain(PASSWORD);
      expect(shown).not.toContain("c2VjcmV0LWJ5dGVz");
      expect(shown).toContain("All configured authentication methods failed");
    },
  );

  test("with no credential states none", () => {
    expect(
      failureCauseOf(explainDialFailure(REFUSED, SERVER, "sign-in-refused")),
    ).toEqual({
      kind: "sftp-sign-in-refused",
      username: "ana",
    });
  });

  test.each(["sign-in-refused", "sign-in-dropped"] as const)(
    "shows the username of %s as typed and escapes the server's text",
    (ending) => {
      const username = "COUNTY\\ana";
      const failure = explainDialFailure(
        new Error("getConnection: refused by a\\b"),
        { ...SERVER, username },
        ending,
      );
      const shown = sanitizeErrorForDisplay(failure);
      expect(shown).toContain(username);
      expect(shown).not.toContain("COUNTY\\\\ana");
      expect(shown).toContain("a\\\\b");
    },
  );

  test("strips a private key pasted as the username", () => {
    const failure = explainDialFailure(
      REFUSED,
      { ...SERVER, username: PRIVATE_KEY },
      "sign-in-refused",
    );
    expect(sanitizeErrorForDisplay(failure)).not.toContain("c2VjcmV0LWJ5dGVz");
  });
});

describe("a sign-in the server did not finish", () => {
  const offered = { ...SERVER, password: PASSWORD, readyTimeout: 30_000 };

  test("is the server's drop whatever code the error has", () => {
    const failure = explainDialFailure(
      withCode("ECONNREFUSED"),
      offered,
      "sign-in-dropped",
    );
    expect(failureCauseOf(failure)).toEqual({
      kind: "sftp-sign-in-unfinished",
      username: "ana",
      credential: "password",
    });
    expect((failure as Error).message).toBe(
      "The connection to the SFTP server ended during the sign-in for user ana.",
    );
    expect(sanitizeErrorForDisplay(failure)).not.toContain(PASSWORD);
  });

  test("states the connect timeout that ended it", () => {
    expect(
      failureCauseOf(
        explainDialFailure(new Error("any"), offered, "sign-in-timed-out"),
      ),
    ).toEqual({
      kind: "sftp-sign-in-unfinished",
      username: "ana",
      credential: "password",
      timedOutMs: 30_000,
    });
  });
});

test("a key this side cannot sign with takes no cause", () => {
  const failure = new Error("Error signing data with key");
  expect(explainDialFailure(failure, SERVER, "key-cannot-sign")).toBe(failure);
});

describe("a server not reached", () => {
  test.each([
    ...NO_CONNECTION_CODES.map((code) => [code, "no-connection"] as const),
    ...NAME_NOT_RESOLVED_CODES.map(
      (code) => [code, "name-not-resolved"] as const,
    ),
  ])("under %s is %s, naming the default port", (code, failure) => {
    const explained = explainDialFailure(withCode(code), SERVER, undefined);
    const cause = failureCauseOf(explained);
    expect(cause).toEqual({
      kind: "sftp-server-unreachable",
      host: "sftp.example.org",
      port: 22,
      failure,
      code,
    });
    expect(explained).toMatchObject({
      message: cause && failureCauseSentence(cause),
      code,
    });
  });

  test("past the connect timeout states that timeout", () => {
    const timeout = new Error(
      "getConnection: Timed out while waiting for handshake",
    );
    expect(
      failureCauseOf(
        explainDialFailure(
          timeout,
          { ...SERVER, port: 2222, readyTimeout: 30_000 },
          "connect-timed-out",
        ),
      ),
    ).toEqual({
      kind: "sftp-server-unreachable",
      host: "sftp.example.org",
      port: 2222,
      failure: "no-answer",
      timedOutMs: 30_000,
    });
  });
});

test("ssh2's own words for either cause name nothing by themselves", () => {
  const timeout = new Error(
    "getConnection: Timed out while waiting for handshake",
  );
  for (const error of [REFUSED, timeout])
    expect(
      explainDialFailure(
        error,
        { ...SERVER, password: PASSWORD, readyTimeout: 30_000 },
        undefined,
      ),
    ).toBe(error);
});

test("any other dial failure, and one that already has a cause, is returned as it stands", () => {
  const reset = withCode("ECONNRESET");
  expect(explainDialFailure(reset, SERVER, undefined)).toBe(reset);
  const named = markFailureCause(withCode("ECONNREFUSED"), {
    kind: "sftp-connections-refused",
  });
  expect(explainDialFailure(named, SERVER, undefined)).toBe(named);
});

test("only no such file names a missing folder", () => {
  const denied = Object.assign(new Error("Permission denied"), { code: 3 });
  expect(explainFolderOpenFailure(denied, "/exchange")).toBe(denied);
  const missing = Object.assign(new Error("No such file"), { code: 2 });
  const explained = explainFolderOpenFailure(missing, "/exchange");
  expect(explained).toMatchObject({ code: 2, cause: missing });
  expect(failureCauseOf(explained)).toEqual({
    kind: "sftp-folder-missing",
    path: "/exchange",
  });
});

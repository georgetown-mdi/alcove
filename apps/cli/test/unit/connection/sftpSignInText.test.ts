import logLibrary from "loglevel";
import { describe, expect, test } from "vitest";
import { setLogLevel } from "@alcove/untrusted-text/logger";
import { withCapturedLogs } from "@alcove/untrusted-text/testing/capturedLogs";

import { SSH2SFTPClientAdapter } from "../../../src/connection/ssh2SftpAdapter";
import {
  disconnectHidesText,
  signInErrorWithoutServerText,
  signInTraceLine,
  withTextNotShownNotice,
} from "../../../src/connection/sftpSignInText";

// What the installed stack raises and traces, and where a server's text is in
// it, is driven against a real server in
// test/integration/signInServerText.test.ts.

const raised = (message: string, fields: object = {}): Error =>
  Object.assign(new Error(message), fields);

describe("signInErrorWithoutServerText", () => {
  test.each([
    [1, "this host is not allowed to connect"],
    [2, "protocol error"],
    [11, "disconnected by application"],
    [12, "too many connections"],
    [15, "illegal user name"],
    [0, "it gave a reason this side does not know"],
    [4, "it gave a reason this side does not know"],
    [16, "it gave a reason this side does not know"],
  ])("states a disconnect with reason %i by a fixed phrase", (code, phrase) => {
    const shown = signInErrorWithoutServerText(raised("any words", { code }));
    expect(shown?.message).toBe(`the server disconnected: ${phrase}`);
    expect(shown).not.toHaveProperty("code");
    expect(shown).not.toHaveProperty("cause");
  });

  test.each(["handshake", "protocol", "a level of a later version", undefined])(
    "does not keep the message of an error at level %s",
    (level) => {
      const shown = signInErrorWithoutServerText(
        raised("any words", { level }),
      );
      expect(shown?.message).not.toContain("any words");
    },
  );

  test.each([
    raised("read ECONNRESET", { level: "client-socket", code: "ECONNRESET" }),
    raised("Timed out while waiting for handshake", {
      level: "client-timeout",
    }),
    raised("All configured authentication methods failed", {
      level: "client-authentication",
    }),
    raised("Host denied (verification failed)", { level: "handshake" }),
  ])("leaves this side's own error, $message", (error) => {
    expect(signInErrorWithoutServerText(error)).toBeUndefined();
  });
});

test.each([
  ["", false],
  ["Too many authentication failures", false],
  ["Too many authentication failures for ana", true],
  ["PROTOCOL_ERROR", true],
  ["any words", true],
])("a disconnect described as %j hides text: %s", (description, hides) => {
  expect(disconnectHidesText(description)).toBe(hides);
});

test("the notice follows the failure's own words and keeps its code", () => {
  const noticed = withTextNotShownNotice(
    raised("read ECONNRESET", { code: "ECONNRESET" }),
  );
  expect(noticed).toMatchObject({
    message:
      "read ECONNRESET. The server also sent a message. It is not shown " +
      "because it could contain a password. The server's administrator can " +
      "look it up.",
    code: "ECONNRESET",
  });
});

describe("signInTraceLine", () => {
  test.each([
    "Outbound: Sending USERAUTH_REQUEST (keyboard-interactive)",
    "Outbound: Sending USERAUTH_REQUEST (publickey -- check)",
    "Outbound: Sending SERVICE_REQUEST (ssh-userauth)",
    "Inbound: Received USERAUTH_SUCCESS",
    "Inbound: NEWKEYS",
    "Client: password auth failed",
    "Socket ended",
    "Socket error: read ECONNRESET",
    "CLIENT[sftp]: Global end event: Handling end event",
    "CLIENT[sftp]: getConnection endListener - handling unexpected end event",
  ])("shows %j whole", (line) => {
    expect(signInTraceLine(line)).toBe(line);
  });

  test("shows the known sign-in methods once each, in a fixed order", () => {
    expect(
      signInTraceLine(
        "Inbound: Received USERAUTH_FAILURE (password,other,publickey,password)",
      ),
    ).toBe("Inbound: Received USERAUTH_FAILURE (publickey,password)");
  });

  test.each([
    'Debug output from server: "Socket ended"',
    'Debug output from server: "\nSocket ended"',
    'Inbound: Received DISCONNECT (2, "any\nInbound: NEWKEYS")',
    "Inbound: GLOBAL_REQUEST (any)",
    "Inbound: Received USERAUTH_FAILURE (any\npassword)",
    "Client: Automatic rejection of unsupported incoming channel open type: any",
    "CLIENT[sftp]: Global error event: any",
    "Socket ended\nany",
    "CLIENT[sftp]: getConnection: any (2)",
  ])("shows none of the server's text in %j", (line) => {
    expect(signInTraceLine(line)).not.toMatch(/any|Socket ended|NEWKEYS/);
  });
});

test.each([
  { signingIn: true, shown: "the server disconnected: too many connections" },
  { signingIn: false, shown: "any words" },
])(
  "an error outside an operation, a sign-in under way $signingIn, is logged as $shown",
  async ({ signingIn, shown }) => {
    const previousLevel = logLibrary.getLevel();
    setLogLevel(logLibrary.levels.TRACE);
    try {
      const [, logs] = await withCapturedLogs(
        async () => {
          const adapter = new SSH2SFTPClientAdapter({ verbosity: 3 });
          const internals = adapter as unknown as {
            lastDialWatch: { signInUnfinished(): boolean };
            client: { client: NodeJS.EventEmitter };
          };
          internals.lastDialWatch = { signInUnfinished: () => signingIn };
          internals.client.client.emit(
            "error",
            raised("any words", { code: 12 }),
          );
        },
        () => true,
      );
      expect(logs.map((entry) => entry.message)).toEqual([
        expect.stringMatching(
          new RegExp(`ssh2 client error outside an operation: ${shown}$`),
        ),
      ]);
    } finally {
      setLogLevel(previousLevel);
    }
  },
);

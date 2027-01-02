import { describe, expect, test } from "vitest";

import {
  BrowserSftpFolderError,
  SFTP_FOLDER_UNUSABLE_TITLE,
} from "@psi/transport/browserSftpFolderError";
import { BrowserSftpTransport } from "@psi/transport/browserSsh/browserSftpTransport";
import { BrowserSshRelayClosedError } from "@psi/transport/browserSsh/browserSshErrors";

import { failureFor } from "@exchange/runFailure";

const OPTIONS = {
  username: "ana",
  hostVerifier: () => true,
  readyTimeout: 30_000,
};

/** What a run's first connection through `relayUrl` rejects with where the
 * dial rejects with `stopped`. */
async function stoppedFirst(relayUrl: string, stopped: Error): Promise<Error> {
  const transport = new BrowserSftpTransport({
    relayUrl,
    password: "typed",
    dial: () => Promise.reject(stopped),
  });
  return transport.connect(OPTIONS).then(
    () => {
      throw new Error("the dial went through");
    },
    (error: unknown) => error as Error,
  );
}

const notOpened = (reason = "") =>
  new BrowserSshRelayClosedError(1006, reason, false, false);
const serverUnreachable = () => new BrowserSshRelayClosedError(4001, "", false);

const RELAY = "wss://relay.example.org/sftp";

describe("an SFTP relay a run could not use", () => {
  test.each([
    {
      whose: "the inviter's own",
      context: { seat: "inviter" },
      message:
        `This browser could not connect to ${RELAY}, your SFTP relay. Check ` +
        "the address. If it is right, ask whoever runs the relay whether it " +
        "is running and accepts connections from this site, then choose Try " +
        "again.",
    },
    {
      whose: "the one the acceptor entered",
      context: { seat: "acceptor", enteredRelayHost: "sftp.example.org" },
      message:
        `This browser could not connect to ${RELAY}, the SFTP relay you ` +
        "entered. Check the address. If it is right, ask whoever runs the " +
        "relay whether it is running and accepts connections from this site, " +
        "then choose Try again.",
    },
    {
      whose: "the invitation's",
      context: { seat: "acceptor" },
      message:
        `This browser could not connect to ${RELAY}, the SFTP relay your ` +
        "partner's invitation names. Ask your partner whether the address is " +
        "right, and whether the relay is running and accepts connections " +
        "from this site, then choose Try again. Or choose Back to your " +
        "columns and enter an SFTP relay of your own.",
    },
  ] as const)(
    "that did not open, $whose, is named by its address",
    async ({ context, message }) => {
      const error = await stoppedFirst(RELAY, notOpened());
      expect(failureFor("exchange", error, context)).toMatchObject({
        category: "exchange",
        title: "Could not reach the SFTP relay",
        message,
        reportedCause:
          "The connection to the SFTP relay did not open (code 1006).",
        connectionMayResolve: true,
        retry: "offered",
      });
    },
  );

  test.each([
    {
      whose: "the inviter's own",
      context: { seat: "inviter" },
      message:
        `This browser connected to ${RELAY}, your SFTP relay, but the relay ` +
        "could not connect to the SFTP server. Check the relay's address. If " +
        "it is right, ask whoever runs the relay to check that the server is " +
        "running and that the relay has the server's address and port, then " +
        "choose Try again.",
    },
    {
      whose: "the invitation's",
      context: { seat: "acceptor" },
      message:
        `This browser connected to ${RELAY}, the SFTP relay your partner's ` +
        "invitation names, but the relay could not connect to the SFTP " +
        "server. Ask your partner to check that the server is running and " +
        "that the relay has the server's address and port, then choose Try " +
        "again. Or choose Back to your columns and enter an SFTP relay of " +
        "your own.",
    },
  ] as const)(
    "that could not reach the server, $whose, takes the same steps",
    async ({ context, message }) => {
      const error = await stoppedFirst(RELAY, serverUnreachable());
      expect(failureFor("exchange", error, context)).toMatchObject({
        title: "The SFTP relay could not reach the SFTP server",
        message,
        reportedCause: "The SFTP relay closed the connection (code 4001).",
        connectionMayResolve: true,
        retry: "offered",
      });
    },
  );

  test("has its address and its close reason escaped, and the address cut", async () => {
    const error = await stoppedFirst(
      `wss://relay.ex\u0430mple.org/${"x".repeat(5000)}`,
      notOpened("moved\u202Eaway"),
    );
    const { message, reportedCause } = failureFor("exchange", error, {
      seat: "acceptor",
    });
    expect(message).toContain("wss://relay.ex\\u0430mple.org/xxx");
    expect(message.length).toBeLessThan(1000);
    expect(reportedCause).toContain("moved\\u202eaway");
  });

  test("is not named where the relay was lost later in the run", () => {
    const lost = new Error("The server could not be reached.", {
      cause: new BrowserSshRelayClosedError(1006, "", true),
    });
    const failure = failureFor("exchange", lost, { seat: "inviter" });
    expect(failure.message).toBe(
      "The exchange stopped before it finished. The reason is below.",
    );
    expect(failure.connectionMayResolve).toBeUndefined();
  });
});

describe("a folder on the SFTP server a run could not use", () => {
  const missing = "The folder /x does not exist on the SFTP server.";
  const unreadable = "The SFTP account is not allowed to read the folder /x.";

  test.each([
    {
      seat: "inviter",
      problem: "missing",
      folder: "/x",
      message:
        `${missing} To use another folder, choose Change SFTP connection. If ` +
        "this one is right, ask the server's administrator to create it, " +
        "then choose Try again.",
    },
    {
      seat: "inviter",
      problem: "not-readable",
      folder: "/x",
      message:
        `${unreadable} To use another folder, choose Change SFTP ` +
        "connection. If this one is right, ask the server's administrator to " +
        "allow it, then choose Try again.",
    },
    {
      seat: "acceptor",
      problem: "missing",
      folder: "/x",
      message:
        `${missing} The folder comes from your partner's invitation. Ask ` +
        "your partner whether it is the right one. If it is, ask the " +
        "server's administrator to create it, then choose Try again. If not, " +
        "ask them for a new invitation.",
    },
    {
      seat: "acceptor",
      problem: "not-writable",
      folder: "",
      message:
        "The SFTP account is not allowed to write to its home directory. " +
        "Your partner's invitation names no folder. Ask your partner for a " +
        "new invitation that names a folder, or ask the server's " +
        "administrator to allow it, then choose Try again.",
    },
    {
      seat: "acceptor",
      problem: "missing",
      folder: "",
      message:
        "The folder . does not exist on the SFTP server. Your partner's " +
        "invitation names no folder, so this is the account's home " +
        "directory. Ask your partner for a new invitation that names a " +
        "folder, or ask the server's administrator to create it, then choose " +
        "Try again.",
    },
  ] as const)(
    "$problem, on the $seat's side",
    ({ seat, problem, folder, message }) => {
      const failure = failureFor(
        "exchange",
        new BrowserSftpFolderError(problem, folder),
        { seat },
      );
      expect(failure.title).toBe(SFTP_FOLDER_UNUSABLE_TITLE);
      expect(failure.message).toBe(message);
      expect(failure.reportedCause).toBeUndefined();
      expect(failure.retry).toBe("offered");
      expect(failure.changeSftpConnection).toBeUndefined();
      expect(failure.connectionMayResolve).toBe(
        seat === "inviter" ? true : undefined,
      );
    },
  );

  test("is named escaped", () => {
    expect(
      failureFor(
        "exchange",
        new BrowserSftpFolderError("missing", "/\u202Ex"),
        {
          seat: "acceptor",
        },
      ).message,
    ).toContain("The folder /\\u202ex does not exist");
  });
});

import { describe, expect, test, vi } from "vitest";

import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { statesItsOwnNextStep } from "@alcove/errors/errors";

import {
  BrowserSftpPasswordMissingError,
  browserSftpSignInFailure,
  browserSftpSignInRecovery,
} from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshConnectionsRefusedError,
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
  BrowserSshSignInKeyUnusableError,
  BrowserSshSignInUnfinishedError,
} from "@psi/transport/browserSsh/browserSshErrors";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";

// A sign-in refusal raised by the transport's connect leaves the run
// connection unchanged and marked as stating its own next step, so an alert
// shows it in place of the temporary-connection copy.

function refusingTransport(error: Error): FileTransportClient {
  const unused = () => Promise.reject(new Error("not reached before connect"));
  return {
    connect: vi.fn(() => Promise.reject(error)),
    end: vi.fn(() => Promise.resolve()),
    list: unused,
    get: unused,
    put: unused,
    delete: unused,
    safeDelete: () => Promise.resolve(),
    rename: unused,
    createExclusive: unused,
    exists: unused,
  };
}

describe("openSftpRunConnection", () => {
  test("rejects a refused connection with its cause intact", async () => {
    const failure = await openSftpRunConnection({
      connection: {
        channel: "sftp",
        server: { host: "sftp.example.org", username: "ana" },
      },
      relayUrl: "wss://relay.example.org/sftp",
      password: "typed at the run",
      signal: new AbortController().signal,
      transport: () =>
        refusingTransport(new BrowserSshConnectionsRefusedError()),
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failureCauseOf(failure)).toEqual({
      kind: "sftp-connections-refused",
    });
  });

  test.each([
    ["refused", new BrowserSshAuthenticationRefusedError("ana")],
    [
      "server-ended",
      new BrowserSshSignInUnfinishedError("ana", "key", { serverEnded: true }),
    ],
    ["ended", new BrowserSshSignInUnfinishedError("ana", "key")],
    [
      "ended",
      new BrowserSshSignInUnfinishedError("ana", "key", { timedOutMs: 30_000 }),
    ],
    [
      "key-unusable",
      new BrowserSshSignInKeyUnusableError({ cause: new Error("cannot sign") }),
    ],
    ["refused", new BrowserSshPasswordNotOfferedError("ana")],
    [undefined, new BrowserSshConnectionsRefusedError()],
  ] as const)(
    "leaves a sign-in that failed as %s to be read from the rejection, whatever its text",
    async (expected, error) => {
      error.message = "The SFTP server closed the connection. serverEnded";
      const connect = vi.fn(() => Promise.reject(error));
      const failure = await openSftpRunConnection({
        connection: {
          channel: "sftp",
          server: { host: "sftp.example.org", username: "ana" },
        },
        relayUrl: "wss://relay.example.org/sftp",
        password: "typed at the run",
        signal: new AbortController().signal,
        transport: () => ({ ...refusingTransport(error), connect }),
      }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      expect(browserSftpSignInFailure(failure)).toBe(expected);
      expect(connect).toHaveBeenCalledTimes(1);
    },
  );

  test("leaves a refused key this browser made to be an alert's to explain", () => {
    const refusal = new BrowserSshAuthenticationRefusedError("ana");
    expect(browserSftpSignInRecovery(refusal)).toBeUndefined();
  });

  test.each([
    ["a refused password", new BrowserSshPasswordRefusedError("ana")],
    [
      "a password sign-in the server did not finish",
      new BrowserSshSignInUnfinishedError("ana", "password"),
    ],
    [
      "a server that takes no password",
      new BrowserSshPasswordNotOfferedError("ana"),
    ],
    ["an empty password", new BrowserSftpPasswordMissingError()],
    [
      "a refused key file",
      new BrowserSshAuthenticationRefusedError("ana", "key-file"),
    ],
  ])(
    "rejects with %s, marked as stating its own next step",
    async (_name, refusal) => {
      const failure = await openSftpRunConnection({
        connection: {
          channel: "sftp",
          server: { host: "sftp.example.org", username: "ana" },
        },
        relayUrl: "wss://relay.example.org/sftp",
        password: "typed at the run",
        signal: new AbortController().signal,
        transport: () => refusingTransport(refusal),
      }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBe(refusal);
      expect(statesItsOwnNextStep(failure, { ownOnly: true })).toBe(true);
    },
  );
});

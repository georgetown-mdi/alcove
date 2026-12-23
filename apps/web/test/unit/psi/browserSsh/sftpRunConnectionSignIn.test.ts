import { describe, expect, test, vi } from "vitest";

import { statesItsOwnNextStep } from "@alcove/errors/errors";

import {
  BrowserSshPasswordNotOfferedError,
  BrowserSshPasswordRefusedError,
} from "@psi/transport/browserSsh/browserSshErrors";
import { BrowserSftpPasswordMissingError } from "@psi/transport/browserSsh/browserSftpSignInRefusal";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import type { FileTransportClient } from "@alcove/core/connection/fileSyncConnection";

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
  test.each([
    ["a refused password", new BrowserSshPasswordRefusedError("ana")],
    [
      "a server that takes no password",
      new BrowserSshPasswordNotOfferedError("ana"),
    ],
    ["an empty password", new BrowserSftpPasswordMissingError()],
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

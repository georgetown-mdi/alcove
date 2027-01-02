import { describe, expect, test, vi } from "vitest";

import { AuthenticationError } from "@alcove/errors/errors";
import { computeHostKeyFingerprint } from "@alcove/file-sync/sshHostKey";

import {
  BrowserSshHostKeyRefusedError,
  BrowserSshRelayClosedError,
  BrowserSshSignInUnfinishedError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  HOST_KEY_MISMATCH_TITLE,
  SFTP_SIGN_IN_REFUSED_TITLE,
  failureFor,
} from "@exchange/runFailure";
import {
  connectBrowserSsh,
  provideBufferGlobal,
} from "@psi/transport/browserSsh/browserSshClient";
import { BROWSER_HOST_KEY_MISMATCH_GUIDANCE } from "@psi/transport/browserSsh/browserHostKeyMismatch";
import { BrowserSftpTransport } from "@psi/transport/browserSsh/browserSftpTransport";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";
import { sftpRelayFailureOf } from "@psi/transport/browserSsh/browserSftpRelayFailure";

import { startLibraryServer } from "./libraryServer";

import type { LibraryServer } from "./libraryServer";

// The SSH library names the global object as a browser does.
vi.hoisted(() => {
  (globalThis as { self?: unknown }).self = globalThis;
});

// A first connection the SFTP relay closed as this browser refused the
// server's key, or during the sign-in. The relay chooses its close code, so the
// alert states what the browser refused or had begun, whatever the code.

const SEATS = ["inviter", "acceptor"] as const;

/** Not the key of any server here. */
const PINNED = await computeHostKeyFingerprint(
  Uint8Array.from([0, 0, 0, 4, 1, 2, 3, 4]),
);

const ED25519_BLOB = Uint8Array.from([
  ...[0, 0, 0, 11],
  ...new TextEncoder().encode("ssh-ed25519"),
  ...[0, 0, 0, 32],
  ...new Uint8Array(32).fill(7),
]);

type Dial = NonNullable<
  ConstructorParameters<typeof BrowserSftpTransport>[0]["dial"]
>;

/** What a run through a transport dialing with `dial` rejects with. */
async function runStopped(dial: Dial): Promise<unknown> {
  return openSftpRunConnection({
    connection: {
      channel: "sftp",
      server: {
        host: "sftp.example.org",
        username: "ana",
        path: "/exchange",
        hostKeyFingerprint: [PINNED],
      },
    },
    relayUrl: "wss://relay.example.org/sftp",
    password: "typed at the run",
    signal: new AbortController().signal,
    transport: (options) => new BrowserSftpTransport({ ...options, dial }),
  }).then(
    () => {
      throw new Error("the dial went through");
    },
    (error: unknown) => error,
  );
}

function expectMismatchAlert(error: unknown, code: number): void {
  expect(error).toBeInstanceOf(AuthenticationError);
  expect(sftpRelayFailureOf(error)?.kind).toBe(
    code === 4001 ? "server-not-reached" : "relay-ended",
  );
  for (const seat of SEATS) {
    const failure = failureFor("security", error, { seat, channel: "sftp" });
    expect(failure).toMatchObject({
      title: HOST_KEY_MISMATCH_TITLE,
      retry: "withheld",
      changeSftpConnection: true,
    });
    expect(failure.message).toContain("The SFTP server presented ");
    expect(failure.message).toContain(BROWSER_HOST_KEY_MISMATCH_GUIDANCE);
    expect(failure.connectionMayResolve).toBeUndefined();
    expect(failure.signInRefused).toBeUndefined();
    expect(failure.reportedCause).toBeUndefined();
  }
}

describe("a server key that does not match, and a relay that closes", () => {
  test.each([1000, 1006, 4000, 4001])(
    "states the fingerprint where the relay closes with %i",
    async (code) => {
      const error = await runStopped(async ({ onHostKey }) => {
        const permitted = await onHostKey({
          algorithm: "ssh-ed25519",
          blob: ED25519_BLOB,
        });
        if (permitted) throw new BrowserSshHostKeyRefusedError();
        // The relay's close goes ahead of the refusal in `connectBrowserSsh`.
        throw new BrowserSshRelayClosedError(code, "", true);
      });
      expectMismatchAlert(error, code);
    },
  );

  test("states the fingerprint where the SSH client's relay closes with 4001", async () => {
    provideBufferGlobal();
    let library: LibraryServer | undefined;
    const error = await runStopped(async (options) => {
      const server = await startLibraryServer(() => undefined);
      library = server;
      return connectBrowserSsh({
        ...options,
        createSocket: server.createSocket,
        onHostKey: async (hostKey) => {
          const permitted = await options.onHostKey(hostKey);
          if (!permitted) server.socket.remoteClose(4001);
          return permitted;
        },
      });
    });
    library?.dispose();
    expectMismatchAlert(error, 4001);
  });
});

describe("a sign-in the relay's close ended", () => {
  test.each(["password", "key-file"] as const)(
    "with a %s, is stated as a sign-in where the close is 4001",
    async (credential) => {
      const error = await runStopped(() =>
        Promise.reject(
          new BrowserSshSignInUnfinishedError("ana", credential, {
            cause: new BrowserSshRelayClosedError(4001, "", true),
          }),
        ),
      );
      expect(sftpRelayFailureOf(error)?.kind).toBe("server-not-reached");
      for (const seat of SEATS)
        expect(
          failureFor("exchange", error, { seat, channel: "sftp" }),
        ).toMatchObject({
          title: SFTP_SIGN_IN_REFUSED_TITLE,
          retry: "offered",
          signInRefused: true,
        });
    },
  );
});

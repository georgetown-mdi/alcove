import { describe, expect, test, vi } from "vitest";

import { AuthenticationError } from "@alcove/errors/errors";
import { computeHostKeyFingerprint } from "@alcove/file-sync/sshHostKey";

import {
  BrowserSshHostKeyRefusedError,
  BrowserSshRelayClosedError,
  BrowserSshSignInUnfinishedError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  GENERIC_FAILURE_TITLE,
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

import { FakeRelaySocket } from "./fakeRelaySocket";
import { startLibraryServer } from "./libraryServer";

import type { LibraryServer } from "./libraryServer";

// The SSH library names the global object as a browser does.
vi.hoisted(() => {
  (globalThis as { self?: unknown }).self = globalThis;
});

// A first connection the SFTP relay closed. The relay chooses its close code,
// so 4001 says that it could not reach the server only before the server has
// sent anything; after that it is read as any other close, and what the browser
// refused or had begun is stated as itself.

const SEATS = ["inviter", "acceptor"] as const;

const SERVER_NOT_REACHED_TITLE =
  "The SFTP relay could not reach the SFTP server";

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

/** {@link runStopped} over the SSH client and the library's server, with
 * `hooks` on the dial and `onChannel` at the server's first channel. */
async function clientStopped(
  hooks: (
    server: LibraryServer,
    options: Parameters<Dial>[0],
  ) => Partial<Pick<Parameters<Dial>[0], "onHostKey" | "onSigningIn">>,
  onChannel: (server: LibraryServer) => void = () => undefined,
): Promise<unknown> {
  provideBufferGlobal();
  let library: LibraryServer | undefined;
  const error = await runStopped(async (options) => {
    const server: LibraryServer = await startLibraryServer(() =>
      onChannel(server),
    );
    library = server;
    return connectBrowserSsh({
      ...options,
      ...hooks(server, options),
      createSocket: server.createSocket,
    });
  });
  library?.dispose();
  return error;
}

function expectMismatchAlert(error: unknown): void {
  expect(error).toBeInstanceOf(AuthenticationError);
  expect(sftpRelayFailureOf(error)?.kind).toBe("relay-ended");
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

/** The general alert, over a 4001 the relay sent after the server answered. */
function expectGeneralAlert(error: unknown): void {
  expect(sftpRelayFailureOf(error)?.kind).toBe("relay-ended");
  for (const seat of SEATS) {
    const failure = failureFor("exchange", error, { seat, channel: "sftp" });
    expect(failure).toMatchObject({
      title: GENERIC_FAILURE_TITLE,
      retry: "offered",
      connectionMayResolve: true,
    });
    expect(failure.reportedCause).toContain(
      "The SFTP relay closed the connection (code 4001).",
    );
    expect(JSON.stringify(failure)).not.toContain("could not reach");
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
      expectMismatchAlert(error);
    },
  );

  test("states the fingerprint where the SSH client's relay closes with 4001", async () => {
    const error = await clientStopped((server, options) => ({
      onHostKey: async (hostKey) => {
        const permitted = await options.onHostKey(hostKey);
        if (!permitted) server.socket.remoteClose(4001);
        return permitted;
      },
    }));
    expectMismatchAlert(error);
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
      expect(sftpRelayFailureOf(error)?.kind).toBe("relay-ended");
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

/** {@link runStopped} over the SSH client and a relay that, at the client's
 * first message, delivers `fromServer` if any and closes with 4001. */
async function closedAtFirstMessage(fromServer?: string): Promise<unknown> {
  provideBufferGlobal();
  const socket = new FakeRelaySocket();
  socket.onSend = () =>
    queueMicrotask(() => {
      if (fromServer !== undefined)
        socket.receive(new TextEncoder().encode(fromServer));
      socket.remoteClose(4001);
    });
  return runStopped((options) =>
    connectBrowserSsh({
      ...options,
      createSocket: () => {
        setTimeout(() => socket.open());
        return socket;
      },
    }),
  );
}

describe("a relay close of 4001 with nothing refused or begun", () => {
  test("takes the general alert after the server's first bytes, before the sign-in", async () => {
    expectGeneralAlert(await closedAtFirstMessage("S"));
  });

  test("takes the general alert after a sign-in that succeeded", async () => {
    const signingIn: Array<boolean> = [];
    const error = await clientStopped(
      () => ({
        onHostKey: () => true,
        onSigningIn: (value) => signingIn.push(value),
      }),
      (server) => server.socket.remoteClose(4001),
    );
    expect(signingIn).toEqual([true, false]);
    expectGeneralAlert(error);
  });

  test("says the server was not reached before any byte of it", async () => {
    const error = await closedAtFirstMessage();
    expect(sftpRelayFailureOf(error)?.kind).toBe("server-not-reached");
    for (const seat of SEATS)
      expect(
        failureFor("exchange", error, { seat, channel: "sftp" }),
      ).toMatchObject({ title: SERVER_NOT_REACHED_TITLE, retry: "offered" });
  });
});

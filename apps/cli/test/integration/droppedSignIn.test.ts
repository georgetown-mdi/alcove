import net from "node:net";
import type { AddressInfo, Socket } from "node:net";

import ssh2 from "ssh2";
import { afterEach, expect, test, vi } from "vitest";

import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import {
  type NativeSshdHandle,
  type NativeSshdServer,
  nativeSshdPasswordSupported,
  startNativeSshdServer,
} from "@alcove/testkit/nativeSshd";

import { SSH2SFTPClientAdapter } from "../../src/connection/ssh2SftpAdapter";
import { selectedBackend, selectedNativeProfile } from "../sftpServer";

// How often a run offers a credential to a real sshd that answers a refused one
// by ending the connection, which OpenSSH does where the refusal reaches
// `MaxAuthTries`: once, by sshd's own log. The same rule against a server that
// just closes the connection is in refusedSignIn.test.ts. These servers are the
// file's own, so it runs once, on the baseline native leg.

const nativeBaseline =
  selectedBackend() === "native" && selectedNativeProfile() === "baseline";

vi.setConfig({ testTimeout: 60_000 });

const PASSWORD = "example-test-password";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function sshd(
  options: Parameters<typeof startNativeSshdServer>[0] = {},
): Promise<NativeSshdServer> {
  const server = await startNativeSshdServer(options);
  cleanups.push(() => server.stop());
  return server;
}

/** How many connections sshd has ended over a refused sign-in. */
const signInsDropped = (server: NativeSshdServer): number =>
  server.log().split("maximum authentication attempts exceeded").length - 1;

/** An endpoint that forwards each connection to the server `forwardTo` last
 * named, and counts them. Each is one dial. */
async function endpointTo(first: NativeSshdHandle): Promise<{
  host: string;
  port: number;
  connections: () => number;
  forwardTo: (handle: NativeSshdHandle) => void;
  /** Close the next `count` connections as they are accepted, so none of them
   * reaches a key exchange. */
  closeNext: (count: number) => void;
  dropSessions: () => void;
}> {
  let target = first;
  let connections = 0;
  let closing = 0;
  const sockets: Socket[] = [];
  const server = net.createServer((accepted) => {
    connections += 1;
    accepted.on("error", () => {});
    if (closing > 0) {
      closing -= 1;
      accepted.destroy();
      return;
    }
    const forwarded = net.connect(target.port, target.host);
    sockets.push(accepted, forwarded);
    forwarded.on("error", () => accepted.destroy());
    accepted.on("close", () => forwarded.destroy());
    accepted.pipe(forwarded);
    forwarded.pipe(accepted);
  });
  await new Promise<void>((listening) => {
    server.listen(0, "127.0.0.1", () => listening());
  });
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((closed) => server.close(() => closed()));
  });
  return {
    host: "127.0.0.1",
    port: (server.address() as AddressInfo).port,
    connections: () => connections,
    forwardTo: (handle) => {
      target = handle;
    },
    closeNext: (count) => {
      closing = count;
    },
    dropSessions: () => {
      for (const socket of sockets) socket.end();
    },
  };
}

function adapterFor(ephemeralSessions = false): SSH2SFTPClientAdapter {
  const adapter = new SSH2SFTPClientAdapter({ ephemeralSessions });
  cleanups.push(() =>
    adapter.end().then(
      () => {},
      () => {},
    ),
  );
  return adapter;
}

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (error: unknown) => error,
  );

test.skipIf(!nativeBaseline || !nativeSshdPasswordSupported())(
  "a first connection offers a password sshd ends the connection over once",
  async () => {
    const server = await sshd({
      password: PASSWORD,
      extraDirectives: ["MaxAuthTries 1"],
    });
    const endpoint = await endpointTo(server.handle);
    const { username } = server.handle.usera;
    const options = {
      host: endpoint.host,
      port: endpoint.port,
      username,
      password: "wrong-password-value",
      maxReconnectAttempts: 3,
    };
    const adapter = adapterFor();
    const failure = await failureOf(adapter.connect(options));
    expect(failureCauseOf(failure)).toEqual({
      kind: "sftp-sign-in-unfinished",
      username,
      credential: "password",
    });
    expect((failure as Error).message).toBe(
      `The connection to the SFTP server ended during the sign-in for user ${username}.`,
    );
    expect((failure as Error).cause).toMatchObject({
      message: "the server disconnected: too many authentication failures",
    });
    expect(await failureOf(adapter.connect(options))).toBe(failure);
    expect(endpoint.connections()).toBe(1);
    await vi.waitFor(() => expect(signInsDropped(server)).toBe(1));
  },
);

test.skipIf(!nativeBaseline)(
  "a connection lost before the key exchange is tried again, up to the one sign-in sshd drops",
  async () => {
    const server = await sshd({ extraDirectives: ["MaxAuthTries 1"] });
    const endpoint = await endpointTo(server.handle);
    endpoint.closeNext(2);
    const { username } = server.handle.usera;
    const { private: privateKey } = ssh2.utils.generateKeyPairSync("ed25519");
    const failure = await failureOf(
      adapterFor().connect({
        host: endpoint.host,
        port: endpoint.port,
        username,
        privateKey,
        maxReconnectAttempts: 4,
      }),
    );
    expect(failureCauseOf(failure)).toEqual({
      kind: "sftp-sign-in-unfinished",
      username,
      credential: "key",
    });
    expect(endpoint.connections()).toBe(3);
    await vi.waitFor(() => expect(signInsDropped(server)).toBe(1));
  },
);

test.skipIf(!nativeBaseline).each([
  ["a reconnection after a lost session", false],
  ["the start of a connection_per_poll cycle", true],
])(
  "%s retries a connection lost before the key exchange and offers a key sshd ends the connection over once",
  async (_, ephemeralSessions) => {
    const admitting = await sshd();
    const dropping = await sshd({ extraDirectives: ["MaxAuthTries 1"] });
    const endpoint = await endpointTo(admitting.handle);
    const { username, privateKey } = admitting.handle.usera;
    const adapter = adapterFor(ephemeralSessions);
    await adapter.connect({
      host: endpoint.host,
      port: endpoint.port,
      username,
      privateKey,
      maxReconnectAttempts: 3,
    });
    const redial = (): Promise<unknown> =>
      failureOf(
        ephemeralSessions
          ? adapter.ensureConnected()
          : adapter.list(admitting.handle.remoteRoot),
      );

    endpoint.forwardTo(dropping.handle);
    endpoint.closeNext(1);
    if (ephemeralSessions) await adapter.releaseForIdle();
    else endpoint.dropSessions();
    expect(failureCauseOf(await redial())).toEqual({
      kind: "sftp-sign-in-unfinished",
      username,
      credential: "key",
    });
    expect(endpoint.connections()).toBe(1 + 2);

    expect(await redial()).toBeInstanceOf(Error);
    adapter.beginTeardown();
    expect(await redial()).toBeInstanceOf(Error);
    expect(endpoint.connections()).toBe(1 + 2);
    await vi.waitFor(() => expect(signInsDropped(dropping)).toBe(1));
  },
);

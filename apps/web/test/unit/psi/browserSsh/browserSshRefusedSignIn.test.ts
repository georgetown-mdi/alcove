import { expect, test, vi } from "vitest";

import { SshServerSession } from "@microsoft/dev-tunnels-ssh/sshServerSession";

import {
  BaseStream,
  Buffer,
  SshAlgorithms,
} from "@psi/transport/browserSsh/sshLibrary";
import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshPasswordRefusedError,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  connectBrowserSsh,
  provideBufferGlobal,
} from "@psi/transport/browserSsh/browserSshClient";
import { KeyFileKeyPair } from "@psi/transport/browserSsh/keyFileKeyPair";
import { NonExtractableEcdsaP256KeyPair } from "@psi/transport/browserSsh/nonExtractableEcdsaKey";
import { createBrowserSshConfiguration } from "@psi/transport/browserSsh/sshSessionConfiguration";

import { FakeRelaySocket } from "./fakeRelaySocket";

import type { BrowserSshCredential } from "@psi/transport/browserSsh/browserSshClient";

// The SSH library names the global object as a browser does.
vi.hoisted(() => {
  (globalThis as { self?: unknown }).self = globalThis;
});

/** The server's end of the connection, joined to the relay socket by the test. */
class ServerStream extends BaseStream {
  onWrite: (data: Buffer) => void = () => undefined;
  push(data: Uint8Array): void {
    this.onData(Buffer.from(data));
  }
  write(data: Buffer): Promise<void> {
    this.onWrite(Buffer.from(data));
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.disposed = true;
    return Promise.resolve();
  }
}

const afterRefusal = {
  "in the same task": (close: () => void) => close(),
  "a microtask later": (close: () => void) => queueMicrotask(close),
  "a task later": (close: () => void) => void setImmediate(close),
};

/** What connecting rejects with where the server refuses `credential` and the
 * relay closes the socket with `code`, `when` after the refusal arrived. */
async function refusedThenClosed(
  credential: BrowserSshCredential,
  code: number,
  when: keyof typeof afterRefusal,
): Promise<{ error: unknown; closed: boolean }> {
  const socket = new FakeRelaySocket();
  const stream = new ServerStream();
  const server = new SshServerSession(
    createBrowserSshConfiguration(
      credential.key === undefined ? "password" : "publickey",
    ),
  );
  server.credentials.publicKeys = [
    await SshAlgorithms.publicKey.ecdsaSha2Nistp384!.generateKeyPair(),
  ];
  let refused = false;
  let closed = false;
  server.onAuthenticating((event) => {
    refused = true;
    event.authenticationPromise = Promise.resolve(null);
  });
  socket.onSend = (data) => stream.push(data);
  stream.onWrite = (data) => {
    if (closed) return;
    const refusal = refused;
    closed = refusal;
    setImmediate(() => {
      socket.receive(data);
      if (refusal) afterRefusal[when](() => socket.remoteClose(code));
    });
  };
  void server.connect(stream).catch(() => undefined);
  const error: unknown = await connectBrowserSsh({
    relayUrl: "wss://relay.example",
    username: "ana",
    ...credential,
    onHostKey: () => true,
    createSocket: () => {
      setTimeout(() => socket.open());
      return socket;
    },
  }).then(
    () => undefined,
    (reason: unknown) => reason,
  );
  return { error, closed };
}

test.each(
  [4000, 1001, 1006].flatMap((code) =>
    (Object.keys(afterRefusal) as Array<keyof typeof afterRefusal>).map(
      (when) => ({ code, when }),
    ),
  ),
)(
  "a refused sign-in is reported as refused where the relay closes with $code $when",
  async ({ code, when }) => {
    provideBufferGlobal();
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    const key = await NonExtractableEcdsaP256KeyPair.fromCryptoKeyPair(pair);
    const keyFile = new KeyFileKeyPair(
      "ecdsa-p256",
      pair.privateKey,
      new Uint8Array(await key.getPublicKeyBytes()),
    );

    const byKey = await refusedThenClosed({ key }, code, when);
    const byKeyFile = await refusedThenClosed({ key: keyFile }, code, when);
    const byPassword = await refusedThenClosed(
      { password: "wrong" },
      code,
      when,
    );

    expect(byKey.closed).toBe(true);
    expect(byKey.error).toBeInstanceOf(BrowserSshAuthenticationRefusedError);
    expect(byKey.error).toMatchObject({ credential: "key" });
    expect(byKeyFile.closed).toBe(true);
    expect(byKeyFile.error).toBeInstanceOf(
      BrowserSshAuthenticationRefusedError,
    );
    expect(byKeyFile.error).toMatchObject({ credential: "key-file" });
    expect(byPassword.closed).toBe(true);
    expect(byPassword.error).toBeInstanceOf(BrowserSshPasswordRefusedError);
  },
);

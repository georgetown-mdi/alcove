import { afterEach, beforeAll, expect, test, vi } from "vitest";

import { SshServerSession } from "@microsoft/dev-tunnels-ssh/sshServerSession";

import {
  BrowserSshAuthenticationRefusedError,
  BrowserSshSignInUnfinishedError,
  BrowserSshSubsystemRefusedError,
  RSA_SHA512_CHECK,
} from "@psi/transport/browserSsh/browserSshErrors";
import {
  connectBrowserSsh,
  provideBufferGlobal,
} from "@psi/transport/browserSsh/browserSshClient";
import { SshAlgorithms } from "@psi/transport/browserSsh/sshLibrary";
import { createBrowserSshConfiguration } from "@psi/transport/browserSsh/sshSessionConfiguration";

import { openedRsaKeyFile } from "../../../utils/sftpSignInFixtures";

import { FakeRelaySocket } from "./fakeRelaySocket";
import { FakeServerStream } from "./fakeServerStream";

import type { KeyFileKeyPair } from "@psi/transport/browserSsh/keyFileKeyPair";

// The SSH library names the global object as a browser does.
vi.hoisted(() => {
  (globalThis as { self?: unknown }).self = globalThis;
});

const SERVICE_REQUEST = 5;
const USERAUTH_REQUEST = 50;

let key: KeyFileKeyPair;

beforeAll(async () => {
  provideBufferGlobal();
  key = await openedRsaKeyFile();
});

afterEach(() => vi.restoreAllMocks());

/** A server that records the sign-in requests it gets. Its list is sent by the
 * time it is asked for the sign-in service, so `onServiceRequest` can change
 * what it takes; one that returns `false` leaves the request unanswered. */
class RecordingServer extends SshServerSession {
  signInRequests = 0;
  onServiceRequest: () => boolean = () => true;
  protected override handleMessage(
    ...args: Parameters<SshServerSession["handleMessage"]>
  ): ReturnType<SshServerSession["handleMessage"]> {
    const { messageType } = args[0];
    if (messageType === USERAUTH_REQUEST) this.signInRequests += 1;
    if (messageType === SERVICE_REQUEST && !this.onServiceRequest())
      return undefined;
    return super.handleMessage(...args);
  }
}

interface ServerOptions {
  /** The RSA signature algorithms its list has, or `null` where it sends no
   * list. */
  lists: ReadonlyArray<string> | null;
  accepts?: boolean;
  closesAtServiceRequest?: boolean;
}

/**
 * Sign in with the RSA key to a server whose every write arrives alone and 10
 * ms after the one before, so the list comes well after the host key. Gives how
 * the sign-in ended, the hash of each RSA signature the client made, and how
 * many sign-in requests the server got.
 */
async function signIn({
  lists,
  accepts = true,
  closesAtServiceRequest = false,
}: ServerOptions) {
  const hashes: Array<string> = [];
  const sign = crypto.subtle.sign.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "sign").mockImplementation((...args) => {
    const { name, hash } = args[1].algorithm as RsaHashedKeyAlgorithm;
    if (name === "RSASSA-PKCS1-v1_5") hashes.push(hash.name);
    return sign(...args);
  });

  const config = createBrowserSshConfiguration();
  const hostAlgorithm = SshAlgorithms.publicKey.ecdsaSha2Nistp384!;
  const rsaAlgorithms = [
    SshAlgorithms.publicKey.rsaWithSha512!,
    SshAlgorithms.publicKey.rsaWithSha256!,
  ];
  config.publicKeyAlgorithms.splice(
    0,
    Infinity,
    hostAlgorithm,
    ...rsaAlgorithms.filter(({ name }) => lists?.includes(name)),
  );
  if (lists === null) config.protocolExtensions.splice(0);
  const server = new RecordingServer(config);
  server.credentials.publicKeys = [await hostAlgorithm.generateKeyPair()];
  server.onAuthenticating((event) => {
    event.authenticationPromise = Promise.resolve(accepts ? {} : null);
  });

  const socket = new FakeRelaySocket();
  const stream = new FakeServerStream();
  server.onServiceRequest = () => {
    if (closesAtServiceRequest) socket.remoteClose(1000);
    config.publicKeyAlgorithms.push(...rsaAlgorithms);
    return !closesAtServiceRequest;
  };
  socket.onSend = (data) => stream.push(data);
  let delivered = Promise.resolve();
  stream.onWrite = (data) => {
    delivered = delivered.then(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      socket.receive(data);
    });
  };
  void server.connect(stream).catch(() => undefined);

  const signingIn: Array<boolean> = [];
  const outcome = await connectBrowserSsh({
    relayUrl: "wss://relay.example",
    username: "ana",
    key,
    onHostKey: () => true,
    onSigningIn: (value) => signingIn.push(value),
    createSocket: () => {
      setTimeout(() => socket.open());
      return socket;
    },
  }).catch((reason: unknown) => reason);
  return { outcome, hashes, requests: server.signInRequests, signingIn };
}

const [SHA512, SHA256] = ["rsa-sha2-512", "rsa-sha2-256"];

test.each([
  ["both", [SHA512, SHA256], "SHA-512"],
  ["rsa-sha2-256 alone", [SHA256], "SHA-256"],
  ["rsa-sha2-512 alone", [SHA512], "SHA-512"],
  ["neither", [], "SHA-512"],
  ["nothing, sending no list", null, "SHA-512"],
])("a server that lists %s gets one signature", async (_name, lists, hash) => {
  const { outcome, ...signed } = await signIn({ lists });
  // Which comes after the sign-in: the server here has no SFTP.
  expect(outcome).toBeInstanceOf(BrowserSshSubsystemRefusedError);
  expect(signed).toEqual({
    hashes: [hash],
    requests: 1,
    signingIn: [true, false],
  });
});

test.each([
  ["both", [SHA512, SHA256], "SHA-512", true],
  ["rsa-sha2-256 alone", [SHA256], "SHA-256", false],
  ["nothing, sending no list", null, "SHA-512", true],
])(
  "a refusal by a server that lists %s is not followed by the other algorithm",
  async (_name, lists, hash, namesTheAlgorithm) => {
    const { outcome, hashes, requests } = await signIn({
      lists,
      accepts: false,
    });
    expect({ hashes, requests }).toEqual({ hashes: [hash], requests: 1 });
    expect(outcome).toBeInstanceOf(BrowserSshAuthenticationRefusedError);
    expect((outcome as Error).message.includes(RSA_SHA512_CHECK)).toBe(
      namesTheAlgorithm,
    );
  },
);

test("a connection that ends before the server's list ends the sign-in unsigned", async () => {
  const { outcome, hashes, requests } = await signIn({
    lists: [SHA256],
    closesAtServiceRequest: true,
  });
  expect(outcome).toBeInstanceOf(BrowserSshSignInUnfinishedError);
  expect({ hashes, requests }).toEqual({ hashes: [], requests: 0 });
});

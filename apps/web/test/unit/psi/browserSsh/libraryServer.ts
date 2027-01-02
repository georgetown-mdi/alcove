import {
  BaseStream,
  Buffer,
  SshAlgorithms,
} from "@psi/transport/browserSsh/sshLibrary";
import { SshServerSession } from "@microsoft/dev-tunnels-ssh/sshServerSession";
import { createBrowserSshConfiguration } from "@psi/transport/browserSsh/sshSessionConfiguration";

import { FakeRelaySocket } from "./fakeRelaySocket";

import type {
  Signer,
  SshChannel,
  SshSessionConfiguration,
} from "@psi/transport/browserSsh/sshLibrary";

/** Messages one way between the two sides, delivered in order, each in its
 * own task, unless held. */
export class Direction {
  #held: Array<Uint8Array> | undefined;
  deliver: (data: Uint8Array) => void = () => undefined;

  send(data: Uint8Array): void {
    const copy = new Uint8Array(data);
    if (this.#held !== undefined) this.#held.push(copy);
    else setImmediate(() => this.deliver(copy));
  }

  hold(): void {
    this.#held ??= [];
  }

  release(): void {
    const held = this.#held ?? [];
    this.#held = undefined;
    for (const data of held) this.send(data);
  }

  /** Release what is held as one message. */
  releaseAtOnce(): void {
    const held = this.#held ?? [];
    this.#held = undefined;
    this.send(Buffer.concat(held));
  }
}

class ServerStream extends BaseStream {
  constructor(private readonly towardClient: Direction) {
    super();
  }
  push(data: Uint8Array): void {
    this.onData(Buffer.from(data));
  }
  write(data: Buffer): Promise<void> {
    this.towardClient.send(data);
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.disposed = true;
    return Promise.resolve();
  }
}

/** What {@link sealPacket} uses of the library's private protocol object. */
interface PacketProtocol {
  algorithms: {
    cipher: { transform: (data: Buffer) => Promise<Buffer> };
    messageSigner: Signer & {
      encryptThenMac?: boolean;
      authenticatedEncryption?: boolean;
    };
  };
  /** Sends past the key exchange the server has under way. */
  sendMessage: SshServerSession["sendMessage"];
  outboundPacketSequence: number;
  computeHmac: (signer: Signer, data: Buffer, seq: number) => Promise<Buffer>;
}

/** `payload` as the server's next packet with the most padding SSH allows,
 * which the library itself never adds. */
export async function sealPacket(
  { protocol }: Pick<DrivenServer, "protocol">,
  payload: Buffer,
): Promise<Buffer> {
  const { cipher, messageSigner: signer } = protocol.algorithms;
  const lengthIsClear =
    signer.encryptThenMac === true || signer.authenticatedEncryption === true;
  const padded = (lengthIsClear ? 0 : 4) + 1 + payload.length;
  const padding = 255 - ((padded + 255) % 16);
  const packet = Buffer.concat([
    Buffer.alloc(5),
    payload,
    Buffer.alloc(padding),
  ]);
  packet.writeUInt32BE(packet.length - 4, 0);
  packet.writeUInt8(padding, 4);
  const sequence = protocol.outboundPacketSequence++;
  if (!lengthIsClear) {
    const mac = await protocol.computeHmac(signer, packet, sequence);
    return Buffer.concat([await cipher.transform(packet), mac]);
  }
  const body = await cipher.transform(packet.subarray(4));
  const sealed = Buffer.concat([packet.subarray(0, 4), body]);
  const mac =
    signer.encryptThenMac === true
      ? await protocol.computeHmac(signer, sealed, sequence)
      : await signer.sign(body);
  return Buffer.concat([sealed, mac]);
}

/** The library's server session, with the members a case drives. */
export type DrivenServer = Pick<
  SshServerSession,
  | "sendMessage"
  | "credentials"
  | "close"
  | "algorithms"
  | "onAuthenticating"
  | "openChannel"
> & {
  kexService: NonNullable<SshServerSession["kexService"]>;
  protocol: PacketProtocol;
};

/** The library's server session, signing in any credential, over a fake relay
 * socket a client connects through. */
export interface LibraryServer {
  server: DrivenServer;
  socket: FakeRelaySocket;
  towardClient: Direction;
  towardServer: Direction;
  /** The socket, opened in a later task. */
  createSocket: () => FakeRelaySocket;
  dispose: () => void;
}

/** `serve` is given each channel the client opens, and `configure` the
 * server's configuration. */
export async function startLibraryServer(
  serve: (channel: SshChannel) => void,
  configure?: (config: SshSessionConfiguration) => void,
): Promise<LibraryServer> {
  const socket = new FakeRelaySocket();
  const towardClient = new Direction();
  const towardServer = new Direction();
  const stream = new ServerStream(towardClient);
  const config = createBrowserSshConfiguration("password");
  configure?.(config);
  const server = new SshServerSession(config);
  server.credentials.publicKeys = [await newHostKey()];
  server.onAuthenticating((event) => {
    event.authenticationPromise = Promise.resolve({});
  });
  server.onChannelOpening(({ channel, isRemoteRequest }) => {
    if (!isRemoteRequest) return;
    channel.onRequest((event) => (event.isAuthorized = true));
    serve(channel);
  });
  socket.onSend = (data) => towardServer.send(data);
  towardServer.deliver = (data) => stream.push(data);
  towardClient.deliver = (data) => socket.receive(data);
  void server.connect(stream).catch(() => undefined);
  return {
    server: server as unknown as DrivenServer,
    socket,
    towardClient,
    towardServer,
    createSocket: () => {
      setTimeout(() => socket.open());
      return socket;
    },
    dispose: () => server.dispose(),
  };
}

function newHostKey() {
  return SshAlgorithms.publicKey.ecdsaSha2Nistp384!.generateKeyPair();
}

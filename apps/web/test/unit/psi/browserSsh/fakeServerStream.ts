import { BaseStream, Buffer } from "@psi/transport/browserSsh/sshLibrary";

/** The server's end of the connection, joined to the relay socket by the test. */
export class FakeServerStream extends BaseStream {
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

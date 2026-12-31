import {
  SftpFailureError,
  SftpNoSuchFileError,
  SftpSessionClosedError,
} from "@psi/transport/browserSsh/sftp/sftpErrors";
import { SftpOpenFlags } from "@psi/transport/browserSsh/sftp/sftpPacket";

import type { SftpNameEntry } from "@psi/transport/browserSsh/sftp/sftpPacket";
import type { SftpOperations } from "@psi/transport/browserSsh/browserSftpTransport";

/** What the transport asks of a session. */
export type Operation = Exclude<keyof SftpOperations, "ended">;

interface OpenHandle {
  path: string;
  flags: number;
  directory: boolean;
  batch: number;
}

/** An in-memory SFTP server behind the operations the transport uses. */
export class FakeSftp implements SftpOperations {
  /** Operations the server never answers. */
  readonly withheld = new Set<Operation>();
  /** Each request, by operation. */
  readonly calls: Array<{ operation: Operation; args: Array<unknown> }> = [];
  /** Handles the client has closed. */
  closedHandles = 0;
  /** When set, the batches each READDIR returns, in turn, then end-of-directory. */
  batches: Array<Array<SftpNameEntry>> | undefined;
  /** When set, answers each READ in place of the file. */
  readReply:
    | ((offset: number, length: number) => Promise<Uint8Array | null>)
    | undefined;
  /** When set, answers each WRITE. */
  writeReply: (() => Promise<void>) | undefined;
  /** Where the session drops, one operation at a time, and whether the server
   * had carried that request out. */
  cuts: Array<{ operation: Operation; effect: "none" | "done" }> = [];

  private dropped: Error | undefined;
  private readonly unanswered: Array<(error: Error) => void> = [];

  private resolveEnded: (error: Error) => void = () => {};
  readonly ended = new Promise<Error>((resolve) => {
    this.resolveEnded = resolve;
  });

  /** @param files - The server's files, which outlast the session. */
  constructor(readonly files = new Map<string, Uint8Array>()) {}

  /** The session ends: every unanswered and later request rejects. */
  endSession(error: Error = new SftpSessionClosedError()): void {
    this.dropped = error;
    for (const reject of this.unanswered.splice(0)) reject(error);
    this.resolveEnded(error);
  }

  private readonly handles = new Map<number, OpenHandle>();
  private nextHandle = 1;

  private request<T>(
    operation: Operation,
    args: Array<unknown>,
    answer: () => T | Promise<T>,
  ): Promise<T> {
    this.calls.push({ operation, args });
    if (this.dropped) return Promise.reject(this.dropped);
    if (this.withheld.has(operation))
      return new Promise((_, reject) => this.unanswered.push(reject));
    try {
      if (this.cuts.at(0)?.operation === operation) {
        if (this.cuts.shift()?.effect === "done") void answer();
        this.endSession();
        return Promise.reject(new SftpSessionClosedError());
      }
      return Promise.resolve(answer());
    } catch (error) {
      return Promise.reject(error);
    }
  }

  count(operation: Operation): number {
    return this.calls.filter((call) => call.operation === operation).length;
  }

  private handle(handle: Uint8Array): OpenHandle {
    const open = this.handles.get(new DataView(handle.buffer).getUint32(0));
    if (open === undefined) throw new Error("no such handle");
    return open;
  }

  private issue(open: OpenHandle): Uint8Array {
    const id = this.nextHandle++;
    this.handles.set(id, open);
    const handle = new Uint8Array(4);
    new DataView(handle.buffer).setUint32(0, id);
    return handle;
  }

  open(path: string, flags: number): Promise<Uint8Array> {
    return this.request("open", [path, flags], () => {
      const present = this.files.has(path);
      if (flags & SftpOpenFlags.exclusive && present)
        throw new SftpFailureError("", { name: "open", path });
      if (!present && !(flags & SftpOpenFlags.create))
        throw new SftpNoSuchFileError("", { name: "open", path });
      if (!present || flags & SftpOpenFlags.truncate)
        this.files.set(path, new Uint8Array(0));
      return this.issue({ path, flags, directory: false, batch: 0 });
    });
  }

  close(handle: Uint8Array): Promise<void> {
    return this.request("close", [handle], () => {
      this.handle(handle);
      this.closedHandles += 1;
    });
  }

  read(
    handle: Uint8Array,
    offset: number,
    length: number,
  ): Promise<Uint8Array | null> {
    return this.request("read", [handle, offset, length], () => {
      if (this.readReply) return this.readReply(offset, length);
      const file = this.files.get(this.handle(handle).path) ?? new Uint8Array();
      if (offset >= file.length) return null;
      return file.slice(offset, offset + length);
    });
  }

  write(handle: Uint8Array, offset: number, data: Uint8Array): Promise<void> {
    return this.request("write", [handle, offset, data.length], () => {
      if (this.writeReply) return this.writeReply();
      const open = this.handle(handle);
      const file = this.files.get(open.path) ?? new Uint8Array();
      const at = open.flags & SftpOpenFlags.append ? file.length : offset;
      const grown = new Uint8Array(Math.max(file.length, at + data.length));
      grown.set(file);
      grown.set(data, at);
      this.files.set(open.path, grown);
    });
  }

  opendir(path: string): Promise<Uint8Array> {
    return this.request("opendir", [path], () =>
      this.issue({ path, flags: 0, directory: true, batch: 0 }),
    );
  }

  readdir(handle: Uint8Array): Promise<Array<SftpNameEntry> | null> {
    return this.request("readdir", [handle], () => {
      const open = this.handle(handle);
      const batches = this.batches ?? [
        [...this.files].map(([path, data]) =>
          entry(path.slice(path.lastIndexOf("/") + 1), data.length),
        ),
      ];
      return open.batch < batches.length ? batches[open.batch++] : null;
    });
  }

  remove(path: string): Promise<void> {
    return this.request("remove", [path], () => {
      if (!this.files.delete(path))
        throw new SftpNoSuchFileError("", { name: "removal", path });
    });
  }

  rename(oldPath: string, newPath: string): Promise<void> {
    return this.request("rename", [oldPath, newPath], () => {
      const file = this.files.get(oldPath);
      if (file === undefined)
        throw new SftpNoSuchFileError("", { name: "rename", path: oldPath });
      if (this.files.has(newPath))
        throw new SftpFailureError("", { name: "rename", path: newPath });
      this.files.delete(oldPath);
      this.files.set(newPath, file);
    });
  }

  stat(path: string): Promise<{ size: number }> {
    return this.request("stat", [path], () => {
      const file = this.files.get(path);
      if (file === undefined)
        throw new SftpNoSuchFileError("", { name: "stat", path });
      return { size: file.length };
    });
  }

  realpath(path: string): Promise<string> {
    return this.request("realpath", [path], () => "/exchange");
  }

  /** Never rejects, as the client's does not. */
  end(): Promise<void> {
    this.calls.push({ operation: "end", args: [] });
    this.resolveEnded(new SftpSessionClosedError());
    return this.withheld.has("end") ? new Promise(() => {}) : Promise.resolve();
  }
}

/** One entry of a READDIR reply. */
export function entry(filename: string, size = 0, mtime = 0): SftpNameEntry {
  return { filename, longname: "", attributes: { size, mtime } };
}

import { vi } from "vitest";

import type {
  FileInfo,
  FileTransportClient,
} from "@alcove/core/connection/fileSyncConnection";

/** An SFTP server held in memory: `files` by path. `modified` is when each file was written; one it does not name was written
 * as it is listed. */
export function transportHolding(
  files: Map<string, Buffer>,
  modified: ReadonlyMap<string, number> = new Map(),
): FileTransportClient {
  const namesIn = (directory: string): Array<FileInfo> =>
    [...files.entries()]
      .filter(([path]) => path.slice(0, path.lastIndexOf("/")) === directory)
      .map(([path, body]) => ({
        name: path.slice(directory.length + 1),
        modifyTime: modified.get(path) ?? Date.now(),
        size: body.length,
      }));
  return {
    connect: vi.fn(() => Promise.resolve()),
    end: vi.fn(() => Promise.resolve()),
    list: (directory) => Promise.resolve(namesIn(directory)),
    get: (path) => {
      const body = files.get(path);
      return body === undefined
        ? Promise.reject(new Error(`no file at ${path}`))
        : Promise.resolve(body);
    },
    put: (source, destination) => {
      files.set(
        destination,
        Array.isArray(source)
          ? Buffer.concat(source)
          : Buffer.isBuffer(source)
            ? source
            : Buffer.from(String(source)),
      );
      return Promise.resolve();
    },
    delete: (path) => {
      files.delete(path);
      return Promise.resolve();
    },
    safeDelete: (path) => {
      files.delete(path);
      return Promise.resolve();
    },
    rename: (from, to) => {
      const body = files.get(from);
      if (body === undefined)
        return Promise.reject(new Error(`no file at ${from}`));
      files.delete(from);
      files.set(to, body);
      return Promise.resolve();
    },
    createExclusive: (path) => {
      if (files.has(path)) {
        const exists = Object.assign(new Error(`${path} exists`), {
          code: "EEXIST",
        });
        return Promise.reject(exists);
      }
      files.set(path, Buffer.alloc(0));
      return Promise.resolve();
    },
    exists: (path) => Promise.resolve(files.has(path)),
  };
}

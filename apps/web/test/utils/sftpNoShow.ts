import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import type { FileTransportClient } from "@alcove/core/connection/fileSyncConnection";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

const DIRECTORY = "/exchange";

const CONNECTION: SFTPConnectionConfig = {
  channel: "sftp",
  server: {
    host: "sftp.example.org",
    path: DIRECTORY,
    username: "riverbend",
    hostKeyFingerprint: ["SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s"],
  },
};

/** The fields that make a saved exchange one that runs over SFTP. */
export const SFTP_RECORD_FIELDS: Pick<
  ManagedExchangeRecord,
  "exchangeFile" | "sftpRelayUrl"
> = {
  exchangeFile: composeManagedExchangeFile({
    connection: CONNECTION,
    linkageTerms: getDefaultLinkageTerms("County Health Dept"),
  }),
  sftpRelayUrl: "wss://relay.example.org/sftp",
};

/** A server whose directory only this party writes to. */
function emptyServer(): FileTransportClient {
  const files = new Map<string, Buffer>();
  const remove = (path: string) => {
    files.delete(path);
    return Promise.resolve();
  };
  return {
    connect: () => Promise.resolve(),
    end: () => Promise.resolve(),
    list: () =>
      Promise.resolve(
        [...files.entries()].map(([path, body]) => ({
          name: path.slice(DIRECTORY.length + 1),
          modifyTime: 0,
          size: body.length,
        })),
      ),
    put: (source: unknown, path: string) => {
      files.set(
        path,
        Buffer.isBuffer(source) ? source : Buffer.from(String(source)),
      );
      return Promise.resolve();
    },
    rename: (from: string, to: string) => {
      files.set(to, files.get(from) ?? Buffer.alloc(0));
      return remove(from);
    },
    delete: remove,
    safeDelete: remove,
  } as unknown as FileTransportClient;
}

/** What a browser SFTP run fails with once it has waited in its exchange
 * directory and no partner came: the failure core's own wait raises. */
export async function sftpNoShowError(): Promise<unknown> {
  try {
    await openSftpRunConnection({
      connection: {
        ...CONNECTION,
        options: { peerTimeoutMs: 20, pollIntervalMs: 5 },
      },
      relayUrl: "wss://relay.example.org/sftp",
      password: "typed at the run",
      signal: new AbortController().signal,
      transport: emptyServer,
    });
  } catch (error) {
    return error;
  }
  throw new Error("the run met a partner in a directory nobody else wrote to");
}

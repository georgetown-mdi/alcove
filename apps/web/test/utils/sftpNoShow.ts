import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";

const DIRECTORY = "/exchange";

/** The one host key {@link SFTP_RECORD_FIELDS} pins. */
export const SFTP_RECORD_FINGERPRINT =
  "SHA256:uNiVztksCsDhcc0u9e8BujQXVUpKZIDTMczCvj3tD2s";

const CONNECTION: SFTPConnectionConfig = {
  channel: "sftp",
  server: {
    host: "sftp.example.org",
    path: DIRECTORY,
    username: "riverbend",
    hostKeyFingerprint: [SFTP_RECORD_FINGERPRINT],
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

/** A server whose directory holds `files`. */
function serverHolding(files: Map<string, Buffer>): FileTransportClient {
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

async function failedRun(
  files: Map<string, Buffer>,
  options: SFTPConnectionConfig["options"],
): Promise<unknown> {
  try {
    await openSftpRunConnection({
      connection: { ...CONNECTION, options },
      relayUrl: "wss://relay.example.org/sftp",
      password: "typed at the run",
      signal: new AbortController().signal,
      transport: () => serverHolding(files),
    });
  } catch (error) {
    return error;
  }
  throw new Error("the run met a partner");
}

/** What a browser SFTP run fails with once it has waited in its exchange
 * directory and no partner came: the failure file-sync's own wait raises. */
export function sftpNoShowError(): Promise<unknown> {
  return failedRun(new Map(), { peerTimeoutMs: 20, pollIntervalMs: 5 });
}

const NAMED_OPTIONS = {
  peerId: "site-%K",
  timestampInFilename: true,
  peerTimeoutMs: 200,
  pollIntervalMs: 5,
};

/** What a browser SFTP run fails with where the directory already holds a
 * file under its own name as it starts. */
export function sftpSharedNameAtEntryError(): Promise<unknown> {
  return failedRun(
    new Map([
      [`${DIRECTORY}/site-0123456789abcdef-hello-2.json`, Buffer.from("{}")],
    ]),
    NAMED_OPTIONS,
  );
}

/** What a browser SFTP run fails with once it has waited beside a partner that
 * writes under the same name, whose file it takes for its own. */
export async function sftpSharedNameError(): Promise<unknown> {
  const files = new Map<string, Buffer>();
  const [error] = await Promise.all([
    failedRun(files, NAMED_OPTIONS),
    failedRun(files, NAMED_OPTIONS),
  ]);
  return error;
}

import { expect, test, vi } from "vitest";

import { openSftpRunConnection } from "@psi/transport/sftpRunConnection";

import type { BrowserSftpTransportOptions } from "@psi/transport/browserSsh/browserSftpTransport";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";

test.each([
  { set: true, passed: true },
  { set: false, passed: undefined },
  { set: undefined, passed: undefined },
])(
  "connection_per_poll $set in the connection reaches the transport as $passed",
  async ({ set, passed }) => {
    const refused = new Error("not dialed in this test");
    const transport = vi.fn(
      (_options: BrowserSftpTransportOptions) =>
        ({
          connect: () => Promise.reject(refused),
          end: () => Promise.resolve(),
        }) as Partial<FileTransportClient> as FileTransportClient,
    );
    await expect(
      openSftpRunConnection({
        connection: {
          channel: "sftp",
          server: { host: "sftp.example.org", username: "ana" },
          ...(set !== undefined && { options: { connectionPerPoll: set } }),
        },
        relayUrl: "wss://relay.example.org/sftp",
        password: "typed at the run",
        signal: new AbortController().signal,
        transport,
      }),
    ).rejects.toThrow();
    expect(transport).toHaveBeenCalledOnce();
    expect(transport.mock.calls[0]?.[0].connectionPerPoll).toBe(passed);
  },
);

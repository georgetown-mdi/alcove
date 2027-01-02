// Writing without renaming (docs/spec/FILE_SYNC_RUN.md, Writing without
// renaming): with the option on, every write site writes its final name
// directly, pre-tracks it in delete mode, and issues no rename; with it off,
// a rename the server refuses ends the run naming the option.

import { describe, expect, test } from "vitest";

import {
  FileSyncConnection,
  type FileTransportClient,
} from "@alcove/file-sync/fileSyncConnection";
import { fromEventConnection } from "@alcove/connection/messageConnection";

import {
  TransportOperationStalledError,
  TransportWriteIndeterminateError,
  causeChainSome,
} from "@alcove/errors/errors";
import { exchangePayloads } from "../src/payloadExchange.ts";
import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";

import { helloName } from "@alcove/file-sync/testing/fileSyncConnectionFixture";

const ID_A = "00000000-0000-4000-8000-000000000001";
const ID_B = "ffffffff-ffff-4fff-bfff-ffffffffffff";
const DIR = "/test";

const baseName = (p: string): string => p.slice(p.lastIndexOf("/") + 1);

// One party's view of the shared in-memory directory, recording every write,
// rename and delete it issues by file name. `failPutTo` makes a put write its
// bytes and then reject, as a connection lost after the server created the
// file does. `holdDelete` parks a delete until the returned promise settles.
// `failDeleteOnce` makes the first delete of that name reject without deleting.
function recordingClient(
  files: Map<string, Buffer>,
  opts: {
    failPutTo?: (name: string) => boolean;
    holdDelete?: (name: string) => Promise<void> | undefined;
    failDeleteOnce?: string;
    renameError?: Error;
  } = {},
): {
  client: FileTransportClient;
  ops: string[];
  written: Map<string, Buffer>;
} {
  const { client } = makeMockClient({
    files,
    ...(opts.renameError !== undefined
      ? { renameError: opts.renameError }
      : {}),
  });
  const ops: string[] = [];
  const written = new Map<string, Buffer>();
  let deleteFailurePending = opts.failDeleteOnce !== undefined;
  return {
    ops,
    written,
    client: {
      ...client,
      put: async (src, dest, putOptions) => {
        ops.push(`put:${baseName(dest)}`);
        await client.put(src, dest, putOptions);
        written.set(baseName(dest), files.get(dest)!);
        if (opts.failPutTo?.(baseName(dest)))
          throw new Error("connection lost after the write began");
      },
      rename: async (from, to) => {
        ops.push(`rename:${baseName(from)}->${baseName(to)}`);
        return client.rename(from, to);
      },
      delete: async (p) => {
        ops.push(`delete:${baseName(p)}`);
        if (deleteFailurePending && baseName(p) === opts.failDeleteOnce) {
          deleteFailurePending = false;
          throw Object.assign(new Error("_delete: Permission denied"), {
            code: 3,
          });
        }
        await opts.holdDelete?.(baseName(p));
        return client.delete(p);
      },
      safeDelete: async (p) => {
        ops.push(`safeDelete:${baseName(p)}`);
        return client.safeDelete(p);
      },
    },
  };
}

type PartyOptions = Partial<
  ConstructorParameters<typeof FileSyncConnection>[1]
>;

function party(
  id: string,
  client: FileTransportClient,
  opts: PartyOptions,
): FileSyncConnection {
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 5,
    timeToLive: new Date(Date.now() + 10_000),
    verbose: -1,
    ...opts,
  });
  conn.id = id;
  conn.connected = true;
  conn.path = DIR;
  return conn;
}

describe("a payload send that fails, through the message bridge", () => {
  async function payloadSendReport(
    writeWithoutRenaming: boolean,
    failPutTo: (name: string) => boolean,
    renameError?: Error,
  ): Promise<{ raised: unknown; reported: number }> {
    const files = new Map<string, Buffer>();
    const a = recordingClient(files, { failPutTo, renameError });
    const conn = party(ID_A, a.client, { writeWithoutRenaming });
    conn.peerId = ID_B;
    const messages = fromEventConnection(conn);
    let reported = 0;
    const raised = await exchangePayloads(
      messages,
      "initiator",
      { hasData: false },
      1_000,
      () => reported++,
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    await messages.close().catch(() => {});
    await conn.cleanup();
    return { raised, reported };
  }

  test("with the mode on, a direct write of the message opens the record obligation", async () => {
    const { raised, reported } = await payloadSendReport(
      true,
      (n) => n.startsWith(`${ID_A}-`) && n !== helloName(ID_A),
    );
    expect(
      causeChainSome(
        raised,
        (link) => link instanceof TransportWriteIndeterminateError,
      ),
    ).toBe(true);
    expect(reported).toBe(1);
  });

  test("with the mode off, a rename that stalls opens it, the stall unchanged", async () => {
    const stall = new TransportOperationStalledError("the rename stalled");
    const { raised, reported } = await payloadSendReport(
      false,
      () => false,
      stall,
    );
    expect(causeChainSome(raised, (link) => link === stall)).toBe(true);
    expect(reported).toBe(1);
  });

  test("with the mode off, a rename the server refuses opens it too", async () => {
    const { raised, reported } = await payloadSendReport(
      false,
      () => false,
      Object.assign(new Error("Permission denied"), { code: 3 }),
    );
    expect(
      causeChainSome(
        raised,
        (link) =>
          link instanceof Error && link.message.includes("Permission denied"),
      ),
    ).toBe(true);
    expect(reported).toBe(1);
  });

  test("with the mode off, a put of the temp before any rename does not", async () => {
    const { raised, reported } = await payloadSendReport(false, (n) =>
      n.startsWith("temp-"),
    );
    expect(
      causeChainSome(
        raised,
        (link) =>
          link instanceof Error && link.message.includes("connection lost"),
      ),
    ).toBe(true);
    expect(
      causeChainSome(
        raised,
        (link) => link instanceof TransportWriteIndeterminateError,
      ),
    ).toBe(false);
    expect(reported).toBe(0);
  });
});

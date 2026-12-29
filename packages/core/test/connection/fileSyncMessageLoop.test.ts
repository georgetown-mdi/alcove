import { describe, expect, test, vi } from "vitest";

import { FileSyncMessageLoop } from "@alcove/file-sync/fileSyncMessageLoop";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";

import { EncryptedMessageConnection } from "@alcove/session/encryptedMessageConnection";
import { fromEventConnection } from "@alcove/connection/messageConnection";

import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";

describe("FileSyncMessageLoop requireBinaryFrames", () => {
  test("the encryption layer over a file-sync connection requires binary frames of its message loop", async () => {
    const { client } = makeMockClient();
    const conn = new FileSyncConnection(client, { verbose: -1 });
    const loop = (conn as unknown as { messageLoop: FileSyncMessageLoop })
      .messageLoop;
    const required = vi.spyOn(loop, "requireBinaryFrames");

    await EncryptedMessageConnection.create(
      fromEventConnection(conn),
      new Uint8Array(32),
      "initiator",
    );

    expect(required).toHaveBeenCalledTimes(1);
  });
});

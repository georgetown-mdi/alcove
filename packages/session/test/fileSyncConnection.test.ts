import { expect, test } from "vitest";

import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";

import {
  serializeFileSyncMessage,
  MESSAGE_TYPE_BINARY,
  MESSAGE_HEADER_BYTES,
} from "@alcove/connection/fileSyncFraming";

import {
  CHUNKED_ENVELOPE_VERSION,
  EncryptedMessageConnection,
} from "../src/encryptedMessageConnection.ts";
import {
  AEAD_ENVELOPE_OVERHEAD_BYTES,
  MAX_AEAD_FRAME_BYTES,
  SINGLE_CALL_ENVELOPE_VERSION,
} from "@alcove/connection/envelopeSize";

import { FrameSizeExceededError, ConnectionError } from "@alcove/errors/errors";
import { MAX_FRAME_SIZE_BYTES } from "@alcove/connection/frameSize";

import { fromEventConnection } from "@alcove/connection/messageConnection";

import { makeConnectedConn } from "@alcove/file-sync/testing/fileSyncConnectionFixture";
import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";
function binaryMessage(payload: Uint8Array, seq = 0): Buffer {
  return serializeFileSyncMessage(MESSAGE_TYPE_BINARY, seq, payload);
}

test("the encrypted bridged connection states the message-file bound the partner's read gate applies", async () => {
  const { client } = makeMockClient();
  const conn = new FileSyncConnection(client, { verbose: -1 });
  const bridged = fromEventConnection(conn);
  const encrypted = await EncryptedMessageConnection.create(
    bridged,
    new Uint8Array(32).fill(0x42) as Uint8Array<ArrayBuffer>,
    "initiator",
  );
  expect(bridged.outboundFileSyncFrameBound?.()).toBe(MAX_FRAME_SIZE_BYTES);
  expect(encrypted.outboundFileSyncFrameBound()).toBe(MAX_FRAME_SIZE_BYTES);
  expect(encrypted.outboundWebRtcFrameBound()).toBeUndefined();
});

// The message file around the largest envelope version 1 of the AEAD
// decorator opens: the file header, the envelope's overhead, and its largest
// frame.
const LARGEST_ENVELOPE_FILE_BYTES =
  MESSAGE_HEADER_BYTES + AEAD_ENVELOPE_OVERHEAD_BYTES + MAX_AEAD_FRAME_BYTES;

// Receives through an encrypted connection over a file-sync read gate, under a
// cap above the version-1 AEAD limit, with one peer message file listed and
// named at `fileBytes` (its body is a stand-in: only the gate's decision is
// read).
async function receiveListedAt(
  fileBytes: number,
  envelope = SINGLE_CALL_ENVELOPE_VERSION,
): Promise<{ result: unknown; gets: string[] }> {
  const peerId = "peer-test";
  const name = `${peerId}-${fileBytes}.json`;
  const gets: string[] = [];
  const { client, files } = makeMockClient({
    listScript: (entries) =>
      entries.map((entry) =>
        entry.name === name ? { ...entry, size: fileBytes } : entry,
      ),
    onGet: (path) => gets.push(path),
  });
  files.set(`/test/${name}`, binaryMessage(new Uint8Array(1)));
  const conn = await makeConnectedConn(client, {
    pollingFrequency: 10,
    inactivityTimeoutMs: 2_000,
  });
  conn.peerId = peerId;
  const encrypted = await EncryptedMessageConnection.create(
    fromEventConnection(conn),
    {
      sessionKey: new Uint8Array(32).fill(0x42) as Uint8Array<ArrayBuffer>,
      negotiated: { kex: 3, protocol: 1, envelope },
    },
    "responder",
  );
  encrypted.setInboundFrameCap(LARGEST_ENVELOPE_FILE_BYTES * 2);
  conn.start();
  const result = await encrypted.receive().catch((e: unknown) => e);
  conn.stop();
  return { result, gets };
}

test("under a cap above the AEAD's limit, the inner read gate refuses a file over the largest envelope's unread", async () => {
  expect(LARGEST_ENVELOPE_FILE_BYTES).toBe(2_147_483_669);
  const { result, gets } = await receiveListedAt(
    LARGEST_ENVELOPE_FILE_BYTES + 1,
  );
  expect(result).toBeInstanceOf(ConnectionError);
  const cause = (result as ConnectionError).cause ?? result;
  expect(cause).toBeInstanceOf(FrameSizeExceededError);
  expect((cause as Error).message).toMatch(
    `exceeding the maximum inbound frame size of ${LARGEST_ENVELOPE_FILE_BYTES} bytes`,
  );
  expect(gets).toEqual([]);
});

test("under envelope version 2, the inner read gate reads a file over version 1's largest envelope, held to the cap alone", async () => {
  const { gets } = await receiveListedAt(
    LARGEST_ENVELOPE_FILE_BYTES + 1,
    CHUNKED_ENVELOPE_VERSION,
  );
  expect(gets).toEqual([
    `/test/peer-test-${LARGEST_ENVELOPE_FILE_BYTES + 1}.json`,
  ]);
});

test("under a cap above the AEAD's limit, the inner read gate reads a file at the largest envelope", async () => {
  const { result, gets } = await receiveListedAt(LARGEST_ENVELOPE_FILE_BYTES);
  expect(gets).toEqual([`/test/peer-test-${LARGEST_ENVELOPE_FILE_BYTES}.json`]);
  expect((result as Error).cause ?? result).not.toBeInstanceOf(
    FrameSizeExceededError,
  );
});

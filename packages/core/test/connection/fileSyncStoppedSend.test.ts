// A send still outstanding when its connection closes writes no further
// message (docs/spec/CHANNEL_SECURITY.md, Authenticated abort marker).

import { describe, expect, test } from "vitest";

import { ConnectionClosedError, ConnectionError } from "@alcove/errors/errors";
import { fromEventConnection } from "@alcove/connection/messageConnection";

import {
  FileSyncConnection,
  type FileTransportClient,
} from "../../src/connection/fileSyncConnection.ts";
import {
  ackMarkerName,
  isMessageName,
} from "../../src/connection/fileSyncNames.ts";
import { abortMarkerName } from "../../src/internal/connection/abortMarker.ts";
import { makeMockClient } from "../utils/memoryFileTransport.ts";

const DIR = "/test";
const SELF = "self";
const PEER = "peer";
const TOKEN_SELF = new Uint8Array(32).fill(0x11);
const TOKEN_PEER = new Uint8Array(32).fill(0x22);
const MARKER_NAME = abortMarkerName(SELF, TOKEN_SELF);

const FIRST = { message: "first" };
const SECOND = { message: "the second, of another length" };

interface Mode {
  name: string;
  retainFiles?: boolean;
  writeWithoutRenaming?: boolean;
}

const MODES: Mode[] = [
  { name: "delete mode" },
  { name: "retain mode", retainFiles: true },
  { name: "delete mode, writing without renaming", writeWithoutRenaming: true },
];

/** A transport call held open: `reached` resolves as it starts, and it goes on
 * to the store once `release` is called. */
class Hold {
  release!: () => void;
  readonly released = new Promise<void>((resolve) => (this.release = resolve));
  private arrive!: () => void;
  readonly reached = new Promise<void>((resolve) => (this.arrive = resolve));

  async pass(): Promise<void> {
    this.arrive();
    await this.released;
  }
}

async function openParty(mode: Mode): Promise<{
  conn: FileSyncConnection;
  files: Map<string, Buffer>;
  hold: { list?: Hold; markerPut?: Hold; messagePut?: Hold };
  messages: () => string[];
  /** Take the message this party has in the folder, as the partner would. */
  takeMessage: () => void;
}> {
  const { client, files } = makeMockClient();
  const hold: { list?: Hold; markerPut?: Hold; messagePut?: Hold } = {};
  const held: FileTransportClient = {
    ...client,
    list: async (path) => {
      await hold.list?.pass();
      return client.list(path);
    },
    put: async (src, dest, options) => {
      // The marker is one Buffer; a message is a header and payload list.
      await (Array.isArray(src) ? hold.messagePut : hold.markerPut)?.pass();
      return client.put(src, dest, options);
    },
  };
  const conn = new FileSyncConnection(held, {
    peerId: SELF,
    pollingFrequency: 1,
    verbose: -1,
  });
  await conn.open({
    channel: "filedrop",
    path: DIR,
    options: {
      inactivityTimeoutMs: 5_000,
      ...(mode.retainFiles && {
        retainFiles: true,
        locklessRendezvous: true,
        timestampInFilename: true,
      }),
      ...(mode.writeWithoutRenaming && { writeWithoutRenaming: true }),
    },
  });
  conn.peerId = PEER;
  const messages = () =>
    [...files.keys()]
      .map((path) => path.slice(DIR.length + 1))
      .filter((name) => isMessageName(name) && name !== MARKER_NAME);
  return {
    conn,
    files,
    hold,
    messages,
    takeMessage: () => {
      const [name, ...others] = messages();
      expect(others).toEqual([]);
      if (mode.retainFiles)
        files.set(
          `${DIR}/${ackMarkerName(PEER, name.slice(0, -".json".length))}`,
          Buffer.alloc(0),
        );
      else files.delete(`${DIR}/${name}`);
    },
  };
}

describe.each(MODES)(
  "a send outstanding as the connection closes: $name",
  (mode) => {
    const messagesLeft = mode.retainFiles ? 1 : 0;

    test("one waiting on the partner writes nothing while the abort marker is written, though the partner then takes the earlier message", async () => {
      const { conn, files, hold, messages, takeMessage } =
        await openParty(mode);
      conn.armAbort(TOKEN_SELF, TOKEN_PEER);
      await conn.send(FIRST);
      const waiting = conn.send(SECOND);
      const markerPut = (hold.markerPut = new Hold());

      const written = conn.writeAbortMarker();
      const closed = conn.close();
      await markerPut.reached;
      takeMessage();

      await expect(waiting).rejects.toBeInstanceOf(ConnectionClosedError);
      expect(messages()).toHaveLength(messagesLeft);

      markerPut.release();
      await written;
      await closed;
      expect(files.has(`${DIR}/${MARKER_NAME}`)).toBe(true);
      expect(messages()).toHaveLength(messagesLeft);
    });

    test("one whose directory listing is in flight writes nothing, though that listing shows the earlier message taken", async () => {
      const { conn, hold, messages, takeMessage } = await openParty(mode);
      await conn.send(FIRST);
      const listing = (hold.list = new Hold());
      const waiting = conn.send(SECOND);
      await listing.reached;

      const closed = conn.close();
      takeMessage();
      listing.release();

      await expect(waiting).rejects.toBeInstanceOf(ConnectionClosedError);
      await closed;
      expect(messages()).toHaveLength(messagesLeft);
    });
  },
);

test.each(MODES.filter((mode) => !mode.writeWithoutRenaming))(
  "a close while a message is written to its temporary name leaves it unsent and removes the temporary file: $name",
  async (mode) => {
    const { conn, files, hold } = await openParty(mode);
    const messagePut = (hold.messagePut = new Hold());
    const sending = conn.send(FIRST);
    await messagePut.reached;

    const closed = conn.close();
    messagePut.release();

    await expect(sending).rejects.toBeInstanceOf(ConnectionClosedError);
    await closed;
    expect([...files.keys()]).toEqual([]);
  },
);

test("a fault while a send waits on the partner ends the send and the receive with the fault, and its marker is written", async () => {
  const { conn, files, hold, messages, takeMessage } = await openParty(
    MODES[0],
  );
  conn.armAbort(TOKEN_SELF, TOKEN_PEER);
  const bridge = fromEventConnection(conn);
  await bridge.send(FIRST);
  const sending = bridge.send(SECOND);
  const receiving = bridge.receive();
  const markerPut = (hold.markerPut = new Hold());

  const fault = new ConnectionError("the folder is gone", "transport");
  conn.emit("error", fault);
  await expect(sending).rejects.toBe(fault);
  await expect(receiving).rejects.toBe(fault);

  const written = conn.writeAbortMarker();
  await markerPut.reached;
  takeMessage();
  markerPut.release();
  await written;
  await conn.close();
  await expect(bridge.receive()).rejects.toBe(fault);
  expect(files.has(`${DIR}/${MARKER_NAME}`)).toBe(true);
  expect(messages()).toEqual([]);
});

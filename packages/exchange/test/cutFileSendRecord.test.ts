// The exchange record of a run ended by something else while the first part of
// its payload is being put in the shared folder (docs/spec/EXCHANGE_RECORD.md,
// When a record is owed), through a started exchange of two file-sync parties.

import PSI from "@openmined/psi.js";
import { describe, expect, test } from "vitest";

import { fromEventConnection } from "@alcove/connection/messageConnection";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import {
  PeerAbortError,
  TransportWriteIndeterminateError,
  UsageError,
  causeChainSome,
} from "@alcove/errors/errors";
import { failureCauseError } from "@alcove/failure-causes/failureCause";
import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import type {
  FileInfo,
  FileTransportClient,
} from "@alcove/file-sync/fileSyncConnection";
import { isMessageName } from "@alcove/file-sync/fileSyncNames";
import { sessionLostAgainError } from "@alcove/file-sync/sftpOperationRecovery";
import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";

import { runExchange } from "../src/exchange.ts";
import type { ExchangeResult } from "../src/exchange.ts";
import {
  exchangeRecordFromFailure,
  exchangeRecordOwedButUnbuilt,
} from "../src/failureRecords.ts";
import { prepared, withSentNote } from "./preparedExchange.ts";

const psiLibrary = await PSI();

const DIR = "/test";
const SELF_ID = "00000000-0000-4000-8000-000000000001";
const PARTNER_ID = "ffffffff-ffff-4fff-bfff-ffffffffffff";
const SELF_TOKEN = new Uint8Array(32).fill(0x11);
const PARTNER_TOKEN = new Uint8Array(32).fill(0x22);
const SHORT_LIMIT_MS = 1_500;
const LONG_LIMIT_MS = 30_000;

const baseName = (path: string): string =>
  path.slice(path.lastIndexOf("/") + 1);

const rows = [
  { first_name: "Carol", note: "a" },
  { first_name: "Elizabeth", note: "b" },
];

type Role = "initiator" | "responder";

/** This party's run, its payload send held where `hold` says. */
interface HeldRun {
  /** Makes each look this party takes at the folder end as `look` does. */
  failLooks: (look: () => Promise<Array<FileInfo>>) => void;
  /** Makes this party's next reconnection fail with `error`. */
  failReconnection: (error: Error) => void;
  messages: MessageConnection;
  partner: FileSyncConnection;
}

/**
 * Ends the run with `cut` while this party's first payload part is held, and
 * returns what the run failed with and this party's messages in the folder then.
 * `hold` is where: `write` once the file is under its final name and its answer
 * is held back, `partner` before anything is written, the partner not having
 * read this party's last message.
 */
async function cutPayloadSend(options: {
  role: Role;
  writeWithoutRenaming: boolean;
  hold: "write" | "partner";
  lookLimitMs?: number;
  sendLimitMs?: number;
  cut: (run: HeldRun) => void | Promise<void>;
}): Promise<{ failure: unknown; messagesInFolder: Array<string> }> {
  const { role, writeWithoutRenaming, hold } = options;
  const files = new Map<string, Buffer>();
  let aboutToSend = false;
  let lastMessage: string | undefined;
  let reachedHold!: () => void;
  const heldNow = new Promise<void>((resolve) => (reachedHold = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let look: (() => Promise<Array<FileInfo>>) | undefined;
  let reconnectFailure: Error | undefined;

  const { client } = makeMockClient({ files });
  const messageWritten = async (path: string): Promise<void> => {
    const name = baseName(path);
    if (!isMessageName(name)) return;
    lastMessage = name;
    if (!aboutToSend || hold !== "write") return;
    reachedHold();
    await released;
  };
  const selfClient: FileTransportClient = {
    ...client,
    ensureConnected: () =>
      reconnectFailure === undefined
        ? Promise.resolve(true)
        : Promise.reject(reconnectFailure),
    list: async (path) => {
      if (look !== undefined) return look();
      const listing = await client.list(path);
      if (!aboutToSend || hold !== "partner" || lastMessage === undefined)
        return listing;
      reachedHold();
      const unread = lastMessage;
      return listing.some(({ name }) => name === unread)
        ? listing
        : [...listing, { name: unread, modifyTime: Date.now(), size: 1 }];
    },
    put: async (source, path, putOptions) => {
      await client.put(source, path, putOptions);
      await messageWritten(path);
    },
    rename: async (from, to) => {
      await client.rename(from, to);
      await messageWritten(to);
    },
  };

  const open = async (
    id: string,
    transport: FileTransportClient,
    direct: boolean,
    limitMs: number,
  ): Promise<FileSyncConnection> => {
    const conn = new FileSyncConnection(transport, {
      pollingFrequency: 2,
      verbose: -1,
      writeWithoutRenaming: direct,
    });
    await conn.open({
      channel: "filedrop",
      path: DIR,
      options: { inactivityTimeoutMs: limitMs },
    });
    conn.id = id;
    return conn;
  };
  const self = await open(
    SELF_ID,
    selfClient,
    writeWithoutRenaming,
    options.lookLimitMs ?? LONG_LIMIT_MS,
  );
  const partner = await open(
    PARTNER_ID,
    makeMockClient({ files }).client,
    false,
    LONG_LIMIT_MS,
  );
  await Promise.all([self.synchronize(), partner.synchronize()]);
  self.armAbort(SELF_TOKEN, PARTNER_TOKEN);
  partner.armAbort(PARTNER_TOKEN, SELF_TOKEN);
  const messages = fromEventConnection(self, {
    inactivityTimeoutMs: options.sendLimitMs ?? LONG_LIMIT_MS,
  });
  const partnerMessages = fromEventConnection(partner, {
    inactivityTimeoutMs: LONG_LIMIT_MS,
  });
  self.start();
  partner.start();

  const partnerRun = runExchange(
    partnerMessages,
    role === "initiator" ? "responder" : "initiator",
    prepared("Partner Co", rows, withSentNote),
    { psiLibrary },
  ).catch((reason: unknown) => reason);
  const run: Promise<ExchangeResult> = runExchange(
    messages,
    role,
    prepared("Own Co", rows, withSentNote),
    {
      psiLibrary,
      beforePayloadSend: () => {
        aboutToSend = true;
      },
    },
  );
  const failed = run.then(
    () => {
      throw new Error("expected the cut to end the run");
    },
    (reason: unknown) => reason,
  );

  await Promise.race([heldNow, failed]);
  const messagesInFolder = [...files.keys()]
    .map(baseName)
    .filter((name) => name.startsWith(SELF_ID) && isMessageName(name));
  await options.cut({
    failLooks: (ending) => (look = ending),
    failReconnection: (error) => (reconnectFailure = error),
    messages,
    partner,
  });
  const failure = await failed;

  // An empty folder, so that neither close waits for a message to be read.
  aboutToSend = false;
  look = undefined;
  reconnectFailure = undefined;
  files.clear();
  release();
  self.sealAbort();
  partner.sealAbort();
  await Promise.allSettled([messages.close(), partnerMessages.close()]);
  await partnerRun;
  return { failure, messagesInFolder };
}

const CUTS: Array<
  [
    string,
    {
      cut: (run: HeldRun) => void | Promise<void>;
      lookLimitMs?: number;
      sendLimitMs?: number;
    },
  ]
> = [
  [
    "a folder check that stalls",
    {
      lookLimitMs: SHORT_LIMIT_MS,
      cut: ({ failLooks }) => failLooks(() => new Promise(() => {})),
    },
  ],
  [
    "a folder check cut off twice",
    {
      cut: ({ failLooks }) =>
        failLooks(() =>
          Promise.reject(sessionLostAgainError(new Error("session dropped"))),
        ),
    },
  ],
  [
    "a failed reconnection",
    {
      cut: ({ failReconnection }) =>
        failReconnection(
          failureCauseError({ kind: "sftp-sign-in-refused", username: "a" }),
        ),
    },
  ],
  [
    "the partner's stop message",
    { cut: ({ partner }) => partner.writeAbortMarker() },
  ],
  ["the time limit on a send", { sendLimitMs: SHORT_LIMIT_MS, cut: () => {} }],
  [
    "a person stopping the run",
    { cut: ({ messages }) => void messages.close().catch(() => {}) },
  ],
];

describe.each(["initiator", "responder"] as const)(
  "on the %s's side",
  (role) => {
    describe.each([
      ["rename", false],
      ["direct write", true],
    ] as const)(
      "while the first part's %s waits",
      (_, writeWithoutRenaming) => {
        test.each(CUTS)("%s leaves a record", async (_cut, ending) => {
          const { failure, messagesInFolder } = await cutPayloadSend({
            role,
            writeWithoutRenaming,
            hold: "write",
            ...ending,
          });

          expect(messagesInFolder).toHaveLength(1);
          const kept = exchangeRecordFromFailure(failure);
          expect(kept?.record.outcome).toBe("receipt-swap-terminated");
          expect(kept?.record.governance.payloadSent).toEqual([
            { name: "note" },
          ]);
          expect(kept?.record.governance.payloadReceived).toEqual(
            role === "initiator" ? [] : [{ name: "note" }],
          );
        });
      },
    );

    test.each([
      ...CUTS,
      [
        "a folder check ended by a write of its own that cannot be confirmed",
        {
          cut: ({ failLooks }: HeldRun) =>
            failLooks(() =>
              Promise.reject(
                new UsageError("the folder check failed", {
                  cause: new TransportWriteIndeterminateError("write torn", {
                    cause: new Error("session dropped"),
                  }),
                }),
              ),
            ),
        },
      ] as (typeof CUTS)[number],
    ])(
      "%s leaves no record while the part waits for the partner",
      async (_, ending) => {
        const { failure } = await cutPayloadSend({
          role,
          writeWithoutRenaming: false,
          hold: "partner",
          ...ending,
        });

        expect(failure).toBeInstanceOf(Error);
        expect(exchangeRecordFromFailure(failure)).toBeUndefined();
        expect(exchangeRecordOwedButUnbuilt(failure)).toBe(false);
      },
    );
  },
);

test("the partner's stop message ends the run as itself, the record kept with it", async () => {
  const { failure } = await cutPayloadSend({
    role: "initiator",
    writeWithoutRenaming: false,
    hold: "write",
    cut: ({ partner }) => partner.writeAbortMarker(),
  });

  expect(
    causeChainSome(failure, (link) => link instanceof PeerAbortError),
  ).toBe(true);
  expect(exchangeRecordFromFailure(failure)).toBeDefined();
});

import { expect, test } from "vitest";

import { FileSyncConnection } from "@alcove/file-sync/fileSyncConnection";
import type { FileTransportClient } from "@alcove/file-sync/fileSyncConnection";
import type { FileDropConnectionConfig } from "@alcove/connection-settings/connection";
import { PeerAbortError } from "@alcove/errors/errors";
import {
  serializeFileSyncMessage,
  MESSAGE_TYPE_OBJECT,
} from "@alcove/connection/fileSyncFraming";
import {
  fromEventConnection,
  type MessageConnection,
} from "@alcove/connection/messageConnection";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { exchangeTerms } from "../src/protocolSetup.ts";
import { PROTOCOL_VERSION } from "@alcove/connection/versionHello";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { toBase64Url } from "@alcove/crypto-primitives/crypto";

import { abortNameFor } from "@alcove/file-sync/testing/fileSyncConnectionFixture";
import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";

const TOKEN_SELF = new Uint8Array(32).fill(0x11);
const TOKEN_PEER = new Uint8Array(32).fill(0x22);

const TEST_DIR = "/test";

// The in-memory transport with an op log, so a test can assert ordering (the
// marker rename completed before the transport was ended), and with writes that
// reject once end() has run, as on a real transport whose channel end()
// destroyed. Optionally delays writes (to race a missing await) or hangs them
// forever (for the write-budget tests).
function makeAbortTestClient(opts?: {
  writeDelayMs?: number;
  hangWrite?: boolean;
}): {
  client: FileTransportClient;
  files: Map<string, Buffer>;
  ops: string[];
} {
  const ops: string[] = [];
  const { client, files } = makeMockClient({
    ...opts,
    ops,
    rejectWritesAfterEnd: true,
    withBeginTeardown: true,
  });
  return { client, files, ops };
}

async function makeArmedConn(
  client: FileTransportClient,
  opts?: {
    retainFiles?: boolean;
    inactivityTimeoutMs?: number;
    arm?: boolean;
    peerId?: string;
  },
): Promise<FileSyncConnection> {
  const conn = new FileSyncConnection(client, {
    pollingFrequency: 5,
    verbose: -1,
  });
  const config: FileDropConnectionConfig = {
    channel: "filedrop",
    path: TEST_DIR,
    options: {
      inactivityTimeoutMs: opts?.inactivityTimeoutMs ?? 200,
      ...(opts?.retainFiles ? { retainFiles: true } : {}),
    },
  };
  await conn.open(config);
  // peerId is normally committed by synchronize(); the read-side tests set it
  // directly to drive poll() without a full rendezvous (mirroring the existing
  // poll() tests in packages/file-sync/test/fileSyncConnection.test.ts).
  if (opts?.peerId !== undefined) conn.peerId = opts.peerId;
  if (opts?.arm !== false) conn.armAbort(TOKEN_SELF, TOKEN_PEER);
  return conn;
}

const PEER_ID = "peer-test";

// Plants a peer marker holding `token`, named for its own byte count.
function plantPeerMarker(files: Map<string, Buffer>, token: Uint8Array): void {
  const body = Buffer.from(
    JSON.stringify({
      version: 1,
      token: toBase64Url(token as Uint8Array<ArrayBuffer>),
    }),
  );
  files.set(`${TEST_DIR}/${abortNameFor(PEER_ID, body)}`, body);
}

test("a partner's abort frame waiting beside its marker fails the run with the frame's cause", async () => {
  const { client, files } = makeAbortTestClient();
  const conn = await makeArmedConn(client, { peerId: PEER_ID });
  plantPeerMarker(files, TOKEN_PEER);
  const frame = Buffer.from(
    JSON.stringify({
      linkageTerms: { identity: "Party B" },
      decision: "abort",
      abortReasons: ["partner record count out of range"],
      protocolVersion: PROTOCOL_VERSION,
    }),
  );
  const body = serializeFileSyncMessage(MESSAGE_TYPE_OBJECT, 0, frame);
  files.set(`${TEST_DIR}/${PEER_ID}-${body.length}.json`, body);

  // This party's own terms send is not under test: a delete-mode send waits
  // for the partner to consume the file, and no partner runs here. The
  // poller starts at that send, as it would once the terms are written.
  const bridged = fromEventConnection(conn);
  const mc: MessageConnection = {
    send: async () => {
      conn.start();
    },
    receive: (timeoutMs) => bridged.receive(timeoutMs),
    close: () => bridged.close(),
  };
  const terms = { identity: "Party A" } as unknown as LinkageTerms;
  const err = await exchangeTerms(mc, "initiator", terms, 1).catch(
    (e: unknown) => e,
  );
  conn.sealAbort();
  await mc.close();

  expect(err).not.toBeInstanceOf(PeerAbortError);
  const rendered = sanitizeErrorForDisplay(err);
  expect(rendered).toContain(
    "Your partner stopped the exchange at the linkage terms",
  );
  expect(rendered).toContain("partner record count out of range");
  expect(rendered).not.toContain(new PeerAbortError().message);
});

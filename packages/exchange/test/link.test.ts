import { expect, test } from "vitest";

import PSI from "@openmined/psi.js";

import { linkViaPSI } from "@alcove/psi/cascadeLink";
import { linkViaSinglePassPSI } from "@alcove/psi/singlePassLink";

import { singlePassRequestByteCap } from "@alcove/psi/singlePassSizing";

import {
  createMessagePipe,
  fromEventConnection,
} from "@alcove/connection/messageConnection";
import {
  MESSAGE_TYPE_OBJECT,
  serializeFileSyncMessage,
} from "@alcove/connection/fileSyncFraming";
import { makeConnectedConn } from "@alcove/file-sync/testing/fileSyncConnectionFixture";

import { PeerAbortError } from "@alcove/errors/errors";
import {
  ABORT_REASONS_AFTER_TERMS,
  MAX_ABORT_FRAME_AFTER_TERMS_BYTES,
  decisionOnlyAbortFrame,
} from "@alcove/connection/partnerAbortFrame";
import { sortAssociationTable } from "@alcove/psi/testing/associationTableOrder";

import { fanOutFreeBounds } from "@alcove/psi/testing/singlePassBounds";

import { makeMockClient } from "@alcove/file-sync/testing/memoryFileTransport";
import { makeParticipant } from "@alcove/psi/testing/psiRuns";

const psiLibrary = await PSI();

const [serverConn, clientConn] = createMessagePipe();

const server = makeParticipant(psiLibrary, "starter");

const client = makeParticipant(psiLibrary, "joiner");

const serverData = [
  ["Alice", "Bob", "Carol", "David", "Elizabeth", "Frank", "Greta"],
  ["1", "2", "1", "1", "1", "1", "1"],
];

const clientData = [
  ["Carol", "Elizabeth", "Henry"],
  ["3", "3", "2"],
];

let [serverResult, clientResult] = await (async () => {
  return await Promise.all([
    linkViaPSI(
      { cardinality: "one-to-one" },
      server,
      serverConn,
      serverData,
      fanOutFreeBounds(serverData.length, clientData[0].length),
      -1,
    ),
    linkViaPSI(
      { cardinality: "one-to-one" },
      client,
      clientConn,
      clientData,
      fanOutFreeBounds(clientData.length, serverData[0].length),
      -1,
    ),
  ]);
})();

serverResult = sortAssociationTable(serverResult);
clientResult = sortAssociationTable(clientResult, true);

const abortFrameJsonBytes = (reason: string): number =>
  Buffer.byteLength(JSON.stringify(decisionOnlyAbortFrame([reason])));

const LONGEST_ABORT_REASON_AFTER_TERMS = ABORT_REASONS_AFTER_TERMS.reduce(
  (longest, reason) =>
    abortFrameJsonBytes(reason) > abortFrameJsonBytes(longest)
      ? reason
      : longest,
);

// Runs one side of a one-slot single-pass exchange over a real file-sync read
// gate and writes the partner's abort with the longest reason once `ready`
// resolves: the sender's request gate is set, or the receiver's request sent.
async function oneSlotRunEndedByLongestAbort(
  role: "starter" | "joiner",
): Promise<unknown> {
  const peerId = "peer-test";
  const { client, files } = makeMockClient();
  const fileSync = await makeConnectedConn(client, {
    pollingFrequency: 10,
    inactivityTimeoutMs: 2_000,
  });
  fileSync.peerId = peerId;
  let markReady!: () => void;
  const ready = new Promise<void>((resolve) => (markReady = resolve));
  const setCap = fileSync.setInboundFrameCap.bind(fileSync);
  fileSync.setInboundFrameCap = (maxBytes) => {
    setCap(maxBytes);
    if (role === "starter" && maxBytes !== undefined) markReady();
  };
  const conn = fromEventConnection(fileSync);
  const send = conn.send.bind(conn);
  conn.send = async (data) => {
    await send(data);
    if (role === "joiner") markReady();
  };
  fileSync.start();
  const run = linkViaSinglePassPSI(
    { cardinality: "one-to-one" },
    makeParticipant(psiLibrary, role),
    conn,
    [["a"]],
    fanOutFreeBounds(1, 1),
    false,
    -1,
  );
  await ready;
  const abort = serializeFileSyncMessage(
    MESSAGE_TYPE_OBJECT,
    0,
    Buffer.from(
      JSON.stringify(
        decisionOnlyAbortFrame([LONGEST_ABORT_REASON_AFTER_TERMS]),
      ),
    ),
  );
  expect(abort.length).toBe(10 + MAX_ABORT_FRAME_AFTER_TERMS_BYTES);
  files.set(`/test/${peerId}-${abort.length}.json`, abort);
  const error = await run.catch((e: unknown) => e);
  fileSync.stop();
  await conn.close().catch(() => {});
  return error;
}

test("on a one-slot exchange, the longest partner abort read while the sender waits for the request ends the run as the partner's", async () => {
  // The request cap for one slot is under the largest abort frame, so without
  // the gate's floor the abort is refused as over the read gate.
  expect(
    singlePassRequestByteCap({ effectiveKeyCount: 1, recordCount: 1 }),
  ).toBeLessThan(MAX_ABORT_FRAME_AFTER_TERMS_BYTES);
  const error = await oneSlotRunEndedByLongestAbort("starter");
  expect(error).toBeInstanceOf(PeerAbortError);
});

test("on a one-slot exchange, the longest partner abort read while the receiver waits for the reply ends the run as the partner's", async () => {
  const error = await oneSlotRunEndedByLongestAbort("joiner");
  expect(error).toBeInstanceOf(PeerAbortError);
});

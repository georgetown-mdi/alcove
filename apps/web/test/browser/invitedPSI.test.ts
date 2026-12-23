/// <reference types="@vitest/browser-playwright/context" />

import { beforeAll, expect, inject, test } from "vitest";

import { prepareForExchange, runExchange } from "@alcove/core/exchange";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { AEAD_ENVELOPE_VERSION } from "@alcove/core/connection/encryptedMessageConnection";
// @ts-ignore this is really there
import PSI from "@openmined/psi.js/psi_wasm_web";
import { sortAssociationTable } from "@alcove/core/testing/associationTableOrder";

import { authenticateExchange } from "../../src/psi/authenticateExchange.js";
import { openPeerMessageConnection } from "../../src/psi/transport/peerMessageConnection.js";

import {
  canReachServer,
  clientRows,
  firstNameOnlyTerms,
  serverRows,
} from "../utils/pspiFixtures.js";
import { connectRendezvousPair } from "../utils/rendezvousPair.js";

import type { PackedEngine } from "@openmined/psi.js/packed";

interface AddressInfo {
  address: string;
  family: string;
  port: number;
}

const addressInfo: AddressInfo = {
  address: "127.0.0.1",
  family: "IpV4",
  // The `browser` project's globalSetup publishes the port of the standalone
  // signaling broker it started (browser tests run in Chromium and cannot read
  // `process.env`), so the probe and exchange below target that exact port.
  // Run without that setup, the probe finds no broker and skips the suite.
  port: inject("signalingBrokerPort") ?? 0,
};
const protocol = "http:";

const hostString =
  `${protocol}//${addressInfo.address}` +
  `${addressInfo.port ? ":" + addressInfo.port.toString() : ""}`;

const serverUnreachableNote = `PeerJS coordination server at ${hostString} unreachable`;

// Undefined until a reachable server lets beforeAll run the exchange; the tests
// gate on this, so an unreachable server skips rather than reading a stale or
// absent result.
let serverResult: ReturnType<typeof sortAssociationTable> | undefined;
let clientResult: ReturnType<typeof sortAssociationTable> | undefined;
// Every frame either data channel delivered before the close.
let dataChannelFrames: Array<unknown> | undefined;

// Generous timeout: peer coordination, the WASM load, and the round-trip
// exchange all happen here. The hook timeout turns a stuck server into a clear
// failure, not a hang.
beforeAll(async () => {
  const reachable = await canReachServer(hostString);
  if (!reachable) return;

  // The backend-free rendezvous stands in for the invitation: a fresh shared
  // secret, both peer ids derived from it (no /api/psi/* session). The inviter
  // (PSI responder) listens; the acceptor (PSI initiator) dials. Hermetic ICE and
  // the loopback-candidate reasoning live in connectRendezvousPair.
  const sharedSecret = generateSharedSecret();
  const { inviterPeer, acceptorPeer, inviterConn, acceptorConn } =
    await connectRendezvousPair(sharedSecret, addressInfo);

  const psiLibrary = await (PSI() as Promise<PackedEngine>);

  const serverPrepared = prepareForExchange(
    { linkageTerms: { ...firstNameOnlyTerms, identity: "server" } },
    "server",
    serverRows,
    ["first_name"],
  );
  const clientPrepared = prepareForExchange(
    { linkageTerms: { ...firstNameOnlyTerms, identity: "client" } },
    "client",
    clientRows,
    ["first_name"],
  );

  const serverMc = await openPeerMessageConnection(inviterConn);
  const clientMc = await openPeerMessageConnection(acceptorConn);
  const delivered: Array<unknown> = [];
  for (const conn of [inviterConn, acceptorConn])
    conn.on("data", (data) => delivered.push(data));

  // Mirror the production lifecycle: authenticate the peer over the real data
  // channel (the P-256 handshake the inviter/acceptor derive from the same
  // shared secret) before any PSI frame, then run the exchange on the AEAD
  // wrapper the handshake returns. This is the end-to-end check that the
  // key-exchange messages round-trip over PeerJS and that both ends agree.
  const runServerPSI = async () => {
    const { connection } = await authenticateExchange(
      serverMc,
      "responder",
      sharedSecret,
    );
    const { associationTable } = await runExchange(
      connection,
      "responder",
      serverPrepared,
      { psiLibrary },
    );
    return { associationTable, connection };
  };

  const runClientPSI = async () => {
    const { connection } = await authenticateExchange(
      clientMc,
      "initiator",
      sharedSecret,
    );
    const { associationTable } = await runExchange(
      connection,
      "initiator",
      clientPrepared,
      { psiLibrary },
    );
    return { associationTable, connection };
  };

  const [server, client] = await Promise.all([runServerPSI(), runClientPSI()]);
  const rawServerResult = server.associationTable;
  const rawClientResult = client.associationTable;
  dataChannelFrames = [...delivered];

  await server.connection.close();
  await client.connection.close();
  inviterPeer.disconnect();
  acceptorPeer.disconnect();

  // Both parties' terms are both-output, so each is entitled to the result and
  // the exchange returns a table to both; the withholding gate only fires for a
  // non-receiving party. Narrow off the now-optional return, failing loudly if
  // that invariant ever breaks here.
  if (rawServerResult === undefined || rawClientResult === undefined)
    throw new Error(
      "both-output exchange unexpectedly withheld a result table",
    );
  serverResult = sortAssociationTable(rawServerResult);
  clientResult = sortAssociationTable(rawClientResult, true);
}, 60_000);

test("server and client yield identical results", (ctx) => {
  if (!serverResult || !clientResult) return ctx.skip(serverUnreachableNote);
  expect(serverResult[0]).toStrictEqual(clientResult[1]);
  expect(serverResult[1]).toStrictEqual(clientResult[0]);
});

test("psi yields correct results", (ctx) => {
  if (!serverResult) return ctx.skip(serverUnreachableNote);
  expect(serverResult[0]).toStrictEqual([2, 4]);
  expect(serverResult[1]).toStrictEqual([0, 1]);
});

test("every frame after the key exchange crosses the data channel as an AEAD envelope", (ctx) => {
  if (!dataChannelFrames) return ctx.skip(serverUnreachableNote);
  const isKexMessage = (frame: unknown) =>
    typeof frame === "object" && frame !== null && "kexMsg" in frame;
  const kexFrames = dataChannelFrames.filter(isKexMessage);
  const exchangeFrames = dataChannelFrames.filter(
    (frame) => !isKexMessage(frame),
  );
  expect(kexFrames).toHaveLength(3);
  expect(exchangeFrames.length).toBeGreaterThan(0);
  // The data channel can hand a sent Uint8Array over as an ArrayBuffer.
  for (const frame of exchangeFrames) {
    const bytes = frame instanceof ArrayBuffer ? new Uint8Array(frame) : frame;
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect((bytes as Uint8Array)[0]).toBe(AEAD_ENVELOPE_VERSION);
  }
});

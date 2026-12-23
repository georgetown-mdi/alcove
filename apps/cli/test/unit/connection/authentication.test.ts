import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { authenticateConnection } from "@alcove/core/auth";
import { FileSyncConnection } from "@alcove/core/connection/fileSyncConnection";
import {
  fromEventConnection,
  createMessagePipe,
} from "@alcove/core/connection/messageConnection";
import { statesItsOwnNextStep } from "@alcove/errors/errors";
import type { HandshakeRole } from "@alcove/core/connection/handshakeRole";
import type { MessageConnection } from "@alcove/core/connection/messageConnection";

import { LocalFSClient } from "../../../src/connection/localFSClient";

// 32 zero bytes and 32 0x01 bytes, each in base64url without padding (43 chars)
const TOKEN_A = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const TOKEN_B = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";

let tmpDir: string;
let dropDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "alcove-auth-test-"));
  dropDir = path.join(tmpDir, "drop");
  fs.mkdirSync(dropDir);
});

afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function makeConn(): FileSyncConnection {
  // Explicit fast poll so the two-party handshake completes within the test
  // timeout; do not inherit the channel default (defaultPollingFrequencyMs),
  // which is set for real directories and servers, not test speed.
  return new FileSyncConnection(new LocalFSClient(), {
    verbose: -1,
    pollingFrequency: 10,
  });
}

// Opens and synchronizes both connections, then bridges each event-based
// FileSyncConnection into the pull-based MessageConnection that
// authenticateConnection consumes - mirroring how runProtocol wires the
// transport. The bridge attaches before any key-exchange frame is in flight (the
// initiator's first message is sent inside authenticateConnection), so no
// inbound data can slip past between start() and the bridge.
async function openAndSync(
  connA: FileSyncConnection,
  connB: FileSyncConnection,
): Promise<[MessageConnection, MessageConnection]> {
  const config = { channel: "filedrop" as const, path: dropDir };
  await Promise.all([connA.open(config), connB.open(config)]);
  await Promise.all([connA.synchronize(), connB.synchronize()]);
  connA.start();
  connB.start();
  return [fromEventConnection(connA), fromEventConnection(connB)];
}

// Call teardown only after both parties have completed authentication
// (i.e., as a .finally() on the Promise.all that awaits both auth calls).
// Each party's last outgoing key-exchange message is consumed by the peer's poller
// before authenticateConnection() returns, so cleanup() can safely delete
// the responsible files with no TOCTOU race.
async function teardown(
  connA: FileSyncConnection,
  connB: FileSyncConnection,
): Promise<void> {
  connA.stop();
  connB.stop();
  await Promise.allSettled([connA.cleanup(), connB.cleanup()]);
  await Promise.allSettled([connA.close(), connB.close()]);
}

function roles(
  connA: FileSyncConnection,
  connB: FileSyncConnection,
): [HandshakeRole, HandshakeRole] {
  expect(connA.handshakeRole).toBeDefined();
  expect(connB.handshakeRole).toBeDefined();
  return [
    connA.handshakeRole as HandshakeRole,
    connB.handshakeRole as HandshakeRole,
  ];
}

// --- Token rotation ----------------------------------------------------------

test("both parties hold the same next-secret inputs over a real connection", async () => {
  const connA = makeConn();
  const connB = makeConn();

  const [mcA, mcB] = await openAndSync(connA, connB);
  const [roleA, roleB] = roles(connA, connB);

  const [a, b] = await Promise.all([
    authenticateConnection(mcA, { sharedSecret: TOKEN_A }, roleA, true, {
      history: [],
    }),
    authenticateConnection(mcB, { sharedSecret: TOKEN_A }, roleB, true, {
      history: [],
    }),
  ]).finally(() => teardown(connA, connB));

  // The next secret itself is derived at the terms exchange.
  expect(a.nextSecretInputs.initiatorValue).toEqual(
    b.nextSecretInputs.initiatorValue,
  );
  expect(a.nextSecretInputs.keyAgreementOutput).toEqual(
    b.nextSecretInputs.keyAgreementOutput,
  );
  // Both parties requested encryption, so both show the same wrap decision.
  expect(a.applyEncryption).toBe(true);
  expect(b.applyEncryption).toBe(true);
});

test("applyEncryption shows own-OR-peer through authenticateConnection across flag combinations", async () => {
  // The OR semantics are pinned at the runKex layer; this asserts they survive
  // through authenticateConnection, whose AuthResult holds applyEncryption. All
  // four combinations are exercised, not just the (true, true) success path
  // above. Run over an in-memory pipe -- the handshake completes the same as
  // over a real transport, without the file-drop setup the rotation tests need.
  const combos: Array<[boolean, boolean, boolean]> = [
    [false, false, false],
    [true, false, true],
    [false, true, true],
    [true, true, true],
  ];
  for (const [reqInit, reqResp, expected] of combos) {
    const [a, b] = createMessagePipe();
    const [resA, resB] = await Promise.all([
      authenticateConnection(
        a,
        { sharedSecret: TOKEN_A },
        "initiator",
        reqInit,
        { history: [] },
      ),
      authenticateConnection(
        b,
        { sharedSecret: TOKEN_A },
        "responder",
        reqResp,
        { history: [] },
      ),
    ]);
    expect(resA.applyEncryption).toBe(expected);
    expect(resB.applyEncryption).toBe(expected);
    // The next secret's inputs still agree regardless of the flag values.
    expect(resA.nextSecretInputs.initiatorValue).toEqual(
      resB.nextSecretInputs.initiatorValue,
    );
  }
});

// --- Input validation --------------------------------------------------------

test("authentication throws for an expired token without opening a connection", async () => {
  const mc = fromEventConnection(makeConn());
  await expect(
    authenticateConnection(
      mc,
      { sharedSecret: TOKEN_A, expires: "2000-01-01T00:00:00.000Z" },
      "initiator",
      true,
      { history: [] },
    ),
  ).rejects.toThrow("shared secret expired");
});

test("authentication marks a pre-handshake-expiry error as stating its own next step", async () => {
  const mc = fromEventConnection(makeConn());
  // Direct mark assertion, symmetric with the malformed-secret and post-
  // handshake-expiry paths: the pre-handshake expiry error (checked before any
  // network activity) holds the recovery-hint mark so the CLI shows its
  // specific "re-invite" instruction instead of the generic advisory.
  const err = await authenticateConnection(
    mc,
    { sharedSecret: TOKEN_A, expires: "2000-01-01T00:00:00.000Z" },
    "initiator",
    true,
    { history: [] },
  ).catch((e: unknown) => e);
  expect(statesItsOwnNextStep(err, { ownOnly: true })).toBe(true);
});

test("authentication throws for a token that is not 43 base64url characters", async () => {
  const mc = fromEventConnection(makeConn());
  await expect(
    authenticateConnection(
      mc,
      { sharedSecret: "tooshort" },
      "initiator",
      true,
      { history: [] },
    ),
  ).rejects.toThrow(
    "The key file's sharedSecret is not a base64url-encoded 32-byte value",
  );
});

test("authentication throws for a token containing non-base64url characters", async () => {
  const mc = fromEventConnection(makeConn());
  // 43 chars but contains '=' (standard base64 padding, not valid base64url)
  const badToken = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  await expect(
    authenticateConnection(mc, { sharedSecret: badToken }, "initiator", true, {
      history: [],
    }),
  ).rejects.toThrow(
    "The key file's sharedSecret is not a base64url-encoded 32-byte value",
  );
});

test("authentication throws for a token with valid base64url characters but wrong final character", async () => {
  const mc = fromEventConnection(makeConn());
  // 42 'A's + 'B': all valid base64url characters, but 'B' is not in
  // [AEIMQUYcgkosw048] -- the 16-character set that encodes 4 data bits +
  // 2 zero padding bits for a 32-byte value.
  const badToken = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB";
  await expect(
    authenticateConnection(mc, { sharedSecret: badToken }, "initiator", true, {
      history: [],
    }),
  ).rejects.toThrow(
    "The key file's sharedSecret is not a base64url-encoded 32-byte value",
  );
});

test("authentication marks a malformed-secret error as stating its own next step", async () => {
  const mc = fromEventConnection(makeConn());
  // The secret-format error holds the recovery-hint mark so the CLI shows
  // its specific "re-invite" instruction instead of stacking the generic
  // transport-failure advisory on top (see runProtocol's catch).
  const err = await authenticateConnection(
    mc,
    { sharedSecret: "tooshort" },
    "initiator",
    true,
    { history: [] },
  ).catch((e: unknown) => e);
  expect(statesItsOwnNextStep(err, { ownOnly: true })).toBe(true);
});

// --- Authentication failure --------------------------------------------------

test("authentication throws when tokens differ", async () => {
  const connA = makeConn();
  const connB = makeConn();

  const [mcA, mcB] = await openAndSync(connA, connB);
  const [roleA, roleB] = roles(connA, connB);

  const [resultA, resultB] = await Promise.allSettled([
    authenticateConnection(mcA, { sharedSecret: TOKEN_A }, roleA, true, {
      history: [],
    }),
    authenticateConnection(mcB, { sharedSecret: TOKEN_B }, roleB, true, {
      history: [],
    }),
  ]).finally(() => teardown(connA, connB));

  expect(resultA.status).toBe("rejected");
  expect(resultB.status).toBe("rejected");
  expect((resultA as PromiseRejectedResult).reason).toBeInstanceOf(Error);
  expect((resultA as PromiseRejectedResult).reason.message).toContain(
    "key exchange authentication failed",
  );
  expect((resultB as PromiseRejectedResult).reason).toBeInstanceOf(Error);
  expect((resultB as PromiseRejectedResult).reason.message).toContain(
    "key exchange authentication failed",
  );
});

// --- Legacy proof-of-concept client interop ----------------------------------
//
// SPAKE2 has been removed; the X25519 key exchange is wire-incompatible with it.
// An old proof-of-concept client speaks the SPAKE2 frame shape (`pakeMsg` /
// `point` / `mac`), which fails the new strict `.strict()` message schemas. Both
// directions must fail closed with the single generic, non-oracular error and
// without hanging -- not crash opaquely or stall until the handshake timeout.

test("a legacy SPAKE2-shaped first message fails a new responder with a clean error", async () => {
  const [a, b] = createMessagePipe();
  // `a` is the new responder running the X25519 handshake via authenticateConnection.
  const newSide = authenticateConnection(
    a,
    { sharedSecret: TOKEN_A },
    "responder",
    true,
    { history: [] },
  );
  // `b` is the legacy client: it opens with a SPAKE2 message-1 shape.
  await b.send({ pakeMsg: "1", point: TOKEN_A });
  await expect(newSide).rejects.toThrow("key exchange authentication failed");
});

test("a legacy SPAKE2-shaped reply fails a new initiator with a clean error", async () => {
  const [a, b] = createMessagePipe();
  // `a` is the new initiator; it sends X25519 message 1 first.
  const newSide = authenticateConnection(
    a,
    { sharedSecret: TOKEN_A },
    "initiator",
    true,
    { history: [] },
  );
  // `b` is the legacy responder: it consumes the initiator's frame and replies
  // with a SPAKE2 message-2 shape, which the new initiator cannot parse.
  await b.receive();
  await b.send({ pakeMsg: "2", point: TOKEN_A, mac: TOKEN_A });
  await expect(newSide).rejects.toThrow("key exchange authentication failed");
});

// --- Expiry during the handshake ---------------------------------------------
//
// authenticateConnection checks `expires` before the key exchange starts; a
// secret that lapses during the round-trip is refused at the terms exchange,
// before either side stores the next secret, so the handshake hands `expires`
// on. The clock is advanced synchronously after both pre-handshake checks.

test("a secret that lapses during the handshake completes it and is handed to the terms exchange", async () => {
  const expires = "2030-01-01T00:00:00.000Z";
  vi.useFakeTimers({
    toFake: ["Date"],
    now: new Date("2029-12-31T23:59:59.000Z"),
  });
  const [a, b] = createMessagePipe();
  const pA = authenticateConnection(
    a,
    { sharedSecret: TOKEN_A, expires },
    "initiator",
    true,
    { history: [] },
  );
  const pB = authenticateConnection(
    b,
    { sharedSecret: TOKEN_A, expires },
    "responder",
    true,
    { history: [] },
  );
  vi.setSystemTime(new Date("2030-01-01T00:00:01.000Z"));
  const [resultA, resultB] = await Promise.all([pA, pB]);
  expect(resultA.nextSecretInputs.expires).toBe(expires);
  expect(resultB.nextSecretInputs.expires).toBe(expires);
});

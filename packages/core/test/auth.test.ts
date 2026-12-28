import {
  ConnectionError,
  HostKeyRefusedError,
  InternalConsistencyError,
  statesItsOwnNextStep,
} from "@alcove/errors/errors";
import { afterEach, expect, test, vi } from "vitest";

import {
  AEAD_CONTEXTS,
  NEW_INVITATION_REMEDY,
  assertSharedSecretReadyForHandshake,
  authenticateConnection,
  deriveAeadKey,
  offerablePrevious,
} from "../src/auth.ts";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import {
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { RotationState } from "../src/auth.ts";
import { EncryptedMessageConnection } from "../src/connection/encryptedMessageConnection.ts";
import type { Authentication } from "@alcove/connection-settings/connection";
import { toBase64Url } from "@alcove/crypto-primitives/crypto";

// A well-formed shared secret: 43 base64url characters whose final character is
// in [AEIMQUYcgkosw048], so an expiry case turns on expiry alone.
const SHARED_SECRET = "oaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaGhoaE";

// A second well-formed secret, for the mismatched-credential handshake.
const OTHER_SHARED_SECRET = toBase64Url(
  new Uint8Array(32).fill(0x5a) as Uint8Array<ArrayBuffer>,
);

// Every shape SHARED_SECRET_REGEX must refuse: absent, empty, too short, too
// long, and 43 characters whose final character has non-zero trailing bits.
const MALFORMED_SECRETS: Array<string | undefined> = [
  undefined,
  "",
  "not-a-shared-secret",
  SHARED_SECRET.slice(0, 42),
  `${SHARED_SECRET}A`,
  `${SHARED_SECRET.slice(0, 42)}B`,
];

const NOW_MS = Date.UTC(2026, 0, 15, 12, 0, 0);

function authenticationExpiringAt(offsetMs: number): Authentication {
  return {
    sharedSecret: SHARED_SECRET,
    expires: new Date(NOW_MS + offsetMs).toISOString(),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

test("a shared secret expiring exactly now is expired (the boundary is inclusive)", () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
  expect(() =>
    assertSharedSecretReadyForHandshake(authenticationExpiringAt(0)),
  ).toThrow(/shared secret expired/);
});

test("a shared secret expiring one millisecond from now is still usable", () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
  expect(() =>
    assertSharedSecretReadyForHandshake(authenticationExpiringAt(1)),
  ).not.toThrow();
});

test("a well-formed shared secret with no expiry set is ready for the handshake", () => {
  // The expiry guard must stay conditional on `expires` being set: an unexpiring
  // credential is the common case, and an absent date parses to NaN, which the
  // guard treats as expired -- so reaching it at all refuses every such secret.
  expect(() =>
    assertSharedSecretReadyForHandshake({ sharedSecret: SHARED_SECRET }),
  ).not.toThrow();
});

test("an absent, empty, or wrong-length shared secret is refused as malformed, not as expired", () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
  for (const sharedSecret of MALFORMED_SECRETS) {
    // A live expiry, so only the format guard can be what rejects these; the two
    // refusals have different recovery instructions and must stay distinct.
    const authentication: Authentication = {
      sharedSecret,
      expires: new Date(NOW_MS + 86_400_000).toISOString(),
    };
    expect(() => assertSharedSecretReadyForHandshake(authentication)).toThrow(
      /base64url-encoded 32-byte value/,
    );
    expect(() =>
      assertSharedSecretReadyForHandshake(authentication),
    ).not.toThrow(/expired/);
  }
});

test("a malformed shared secret is refused as malformed even when it is also expired", () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
  expect(() =>
    assertSharedSecretReadyForHandshake({
      sharedSecret: "",
      expires: new Date(NOW_MS - 1).toISOString(),
    }),
  ).toThrow(/base64url-encoded 32-byte value/);
});

test("both pre-handshake refusals mark themselves as having emitted a recovery hint", () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
  // A higher-level catch suppresses its own generic advisory on this mark, so a
  // refusal that lost it would show the user two contradictory messages.
  for (const authentication of [
    { sharedSecret: "" },
    authenticationExpiringAt(0),
  ]) {
    let thrown: unknown;
    try {
      assertSharedSecretReadyForHandshake(authentication);
    } catch (err) {
      thrown = err;
    }
    expect(statesItsOwnNextStep(thrown, { ownOnly: true })).toBe(true);
  }
});

test("both pre-handshake refusals state the catalog's sentence, tagged with the cause each app's remedy map words", () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW_MS);
  const expires = new Date(NOW_MS).toISOString();
  for (const [authentication, cause] of [
    [
      { sharedSecret: "" },
      { kind: "shared-secret-unusable", problem: "malformed" },
    ],
    [
      authenticationExpiringAt(0),
      {
        kind: "shared-secret-unusable",
        problem: "expired",
        expires,
        stage: "before-handshake",
      },
    ],
  ] as const) {
    let thrown: unknown;
    try {
      assertSharedSecretReadyForHandshake(authentication);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(failureCauseOf(thrown)).toEqual(cause);
    expect((thrown as Error).message).toBe(failureCauseSentence(cause));
    expect(statesItsOwnNextStep(thrown)).toBe(true);
  }
});

// --- authenticateConnection over an in-memory connection pair ----------------

function authenticateOverPipe(
  initiatorSecret: string,
  responderSecret: string,
) {
  const [initiatorConn, responderConn] = createMessagePipe();
  return Promise.allSettled([
    authenticateConnection(
      initiatorConn,
      { sharedSecret: initiatorSecret },
      "initiator",
      false,
      { history: [] },
    ),
    authenticateConnection(
      responderConn,
      { sharedSecret: responderSecret },
      "responder",
      true,
      { history: [] },
    ),
  ]);
}

test("authenticateConnection returns an agreed session key, the next secret's inputs, and the encryption decision", async () => {
  const [initiator, responder] = await authenticateOverPipe(
    SHARED_SECRET,
    SHARED_SECRET,
  );
  if (initiator.status !== "fulfilled" || responder.status !== "fulfilled") {
    throw new Error("the handshake did not complete on both sides");
  }

  expect(initiator.value.sessionKey).toHaveLength(32);
  expect(initiator.value.sessionKey).toEqual(responder.value.sessionKey);
  // Both sides hold the same inputs; the next secret itself is derived only at
  // the terms exchange, once the responder's value arrives.
  const mine = initiator.value.nextSecretInputs;
  const theirs = responder.value.nextSecretInputs;
  expect(mine.sessionKey).toEqual(initiator.value.sessionKey);
  expect(mine.keyAgreementOutput).toEqual(theirs.keyAgreementOutput);
  expect(mine.initiatorValue).toEqual(theirs.initiatorValue);
  expect(mine.expires).toBeUndefined();
  expect("rotatedSecret" in initiator.value).toBe(false);
  // Only the responder requested the encryption layer; the transcript-bound OR
  // turns it on for both.
  expect(initiator.value.applyEncryption).toBe(true);
  expect(responder.value.applyEncryption).toBe(true);
});

test("the next secret's inputs depend on neither the shared secret nor the session key", async () => {
  // ka is the ECDH output and the initiator's value is drawn fresh, so neither
  // equals any value derived from the session key the current secret feeds.
  const [initiator] = await authenticateOverPipe(SHARED_SECRET, SHARED_SECRET);
  if (initiator.status !== "fulfilled") {
    throw new Error("the handshake did not complete");
  }
  const { sessionKey, nextSecretInputs } = initiator.value;
  for (const context of AEAD_CONTEXTS) {
    const aeadKey = await deriveAeadKey(sessionKey, context);
    expect(nextSecretInputs.keyAgreementOutput).not.toEqual(aeadKey);
    expect(nextSecretInputs.initiatorValue).not.toEqual(aeadKey);
  }
  expect(nextSecretInputs.keyAgreementOutput).not.toEqual(sessionKey);
});

test("authenticateConnection passes the secret's expires to the terms exchange rather than checking it after the handshake", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW_MS);
  const expires = new Date(NOW_MS + 1).toISOString();
  const [initiatorConn, responderConn] = createMessagePipe();
  const both = Promise.all([
    authenticateConnection(
      initiatorConn,
      { sharedSecret: SHARED_SECRET, expires },
      "initiator",
      true,
      { history: [] },
    ),
    authenticateConnection(
      responderConn,
      { sharedSecret: SHARED_SECRET, expires },
      "responder",
      true,
      { history: [] },
    ),
  ]);
  // Lapses after the pre-handshake check: the handshake still completes.
  vi.setSystemTime(NOW_MS + 10);
  const [initiator, responder] = await both;
  expect(initiator.nextSecretInputs.expires).toBe(expires);
  expect(responder.nextSecretInputs.expires).toBe(expires);
});

test("the initiator reads the responder's abort on a failed message 3 as a security failure of the encrypted connection", async () => {
  const [initiatorConn, responderConn] = createMessagePipe();
  // A changed wrapped value in transit fails the initiator's tag at the
  // responder, after the initiator has completed.
  const tampering: MessageConnection = {
    send: async (data) => {
      const frame = data as Record<string, unknown>;
      const value = String(frame.initiatorValue);
      const changed = `${value.startsWith("A") ? "B" : "A"}${value.slice(1)}`;
      await initiatorConn.send(
        frame.kexMsg === "3" ? { ...frame, initiatorValue: changed } : frame,
      );
    },
    receive: (timeoutMs) => initiatorConn.receive(timeoutMs),
    close: () => initiatorConn.close(),
  };
  const responder = authenticateConnection(
    responderConn,
    { sharedSecret: SHARED_SECRET },
    "responder",
    true,
    { history: [] },
  );
  responder.catch(() => {});
  const initiator = await authenticateConnection(
    tampering,
    { sharedSecret: SHARED_SECRET },
    "initiator",
    true,
    { history: [] },
  );
  await expect(responder).rejects.toThrow("key exchange authentication failed");
  const secure = await EncryptedMessageConnection.create(
    tampering,
    initiator.sessionKey,
    "initiator",
  );
  const err = await secure.receive(1_000).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("security");
});

test("authenticateConnection propagates a failed key exchange as a security-kind ConnectionError", async () => {
  const settled = await authenticateOverPipe(
    SHARED_SECRET,
    OTHER_SHARED_SECRET,
  );
  for (const outcome of settled) {
    expect(outcome.status).toBe("rejected");
    const reason = (outcome as PromiseRejectedResult).reason as unknown;
    // The kind is the trust-boundary marker consumers classify on, and the
    // handshake failure must reach them with it intact rather than re-wrapped as
    // a transport fault.
    expect(reason).toBeInstanceOf(ConnectionError);
    expect((reason as ConnectionError).kind).toBe("security");
  }
});

test.each<{
  path: string;
  limit: string;
  conn: () => Promise<MessageConnection>;
}>([
  {
    path: "the send",
    limit: "1 message",
    conn: async () => {
      const [conn, partner] = createMessagePipe({ capacity: 1 });
      await partner.send("one");
      await partner.send("two");
      return conn;
    },
  },
  {
    path: "a receive",
    limit: "10 bytes",
    conn: async () => {
      const [flooded, partner] = createMessagePipe({ byteCapacity: 10 });
      for (let frame = 0; frame < 3; frame++)
        await partner.send(new Uint8Array(4));
      await flooded.receive();
      await flooded.receive();
      const overflow = await flooded.receive().catch((e: unknown) => e);
      return {
        send: () => Promise.resolve(),
        receive: () => Promise.reject(overflow as Error),
        close: () => Promise.resolve(),
      };
    },
  },
])(
  "unread messages over the inbound queue's bound at $path of the key exchange are the partner's protocol refusal, with no cause",
  async ({ conn, limit }) => {
    const err: unknown = await authenticateConnection(
      await conn(),
      { sharedSecret: SHARED_SECRET },
      "initiator",
      true,
      { history: [] },
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConnectionError);
    expect((err as ConnectionError).kind).toBe("protocol");
    expect((err as ConnectionError).message).toBe(
      "Your partner sent messages out of turn during the key exchange, and " +
        `the unread messages went over the limit of ${limit}.`,
    );
    expect(failureCauseOf(err)).toBeUndefined();
    expect((err as Error).cause).toBeUndefined();
  },
);

test("a host key refused during the key exchange is not reported as a partner not verified", async () => {
  const refusal = markFailureCause(new HostKeyRefusedError("refused key"), {
    kind: "sftp-host-key-changed",
    presented: `SHA256:${"A".repeat(43)}`,
  });
  const thrown: unknown = await authenticateConnection(
    {
      send: () => Promise.resolve(),
      receive: () => Promise.reject(refusal),
      close: () => Promise.resolve(),
    },
    { sharedSecret: SHARED_SECRET },
    "initiator",
    true,
    { history: [] },
  ).catch((e: unknown) => e);
  expect(thrown).toBe(refusal);
  expect(failureCauseOf(thrown)).toMatchObject({
    kind: "sftp-host-key-changed",
  });
});

test("authenticateConnection refuses a malformed secret before touching the connection", async () => {
  const [conn, peer] = createMessagePipe();
  let peerReceived = false;
  void peer.receive().then(
    () => {
      peerReceived = true;
    },
    () => {},
  );

  await expect(
    authenticateConnection(conn, { sharedSecret: "" }, "initiator", false, {
      history: [],
    }),
  ).rejects.toThrow(/base64url-encoded 32-byte value/);
  expect(peerReceived).toBe(false);

  await conn.close();
});

test.each<{ name: string; state: RotationState; message: RegExp }>([
  {
    name: "previous secret",
    state: { previous: { sharedSecret: `${SHARED_SECRET}A` }, history: [] },
    message:
      /the previous shared secret is not a base64url-encoded 32-byte value/,
  },
  {
    name: "rotation history verifier",
    state: { history: [{ verifier: `${SHARED_SECRET}A` }] },
    message:
      /a rotation history verifier is not a base64url-encoded 32-byte value/,
  },
])(
  "authenticateConnection refuses a malformed $name before touching the connection",
  async ({ state, message }) => {
    const refuse = () =>
      Promise.reject(new ConnectionError("the connection was used", "usage"));
    const conn = {
      send: vi.fn(refuse),
      receive: vi.fn(refuse),
      close: () => Promise.resolve(),
    };

    const reason: unknown = await authenticateConnection(
      conn,
      { sharedSecret: SHARED_SECRET },
      "initiator",
      false,
      state,
    ).catch((err: unknown) => err);

    expect(reason).toBeInstanceOf(InternalConsistencyError);
    expect((reason as Error).message).toMatch(message);
    expect(conn.send).not.toHaveBeenCalled();
    expect(conn.receive).not.toHaveBeenCalled();
  },
);

test("a previous secret equal to the current one is not offered", () => {
  expect(
    offerablePrevious({ sharedSecret: SHARED_SECRET }, SHARED_SECRET, NOW_MS),
  ).toBeUndefined();
  const distinct = { sharedSecret: OTHER_SHARED_SECRET };
  expect(offerablePrevious(distinct, SHARED_SECRET, NOW_MS)).toBe(distinct);
});

test("the shared-secret remedy names asking the partner and the CLI command", () => {
  expect(NEW_INVITATION_REMEDY).toContain("Ask your partner");
  expect(NEW_INVITATION_REMEDY).toContain("'alcove invite'");
});

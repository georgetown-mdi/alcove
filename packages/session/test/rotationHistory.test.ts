import { AsyncLocalStorage } from "node:async_hooks";

import { afterEach, describe, expect, test, vi } from "vitest";

import { authenticateConnection } from "../src/auth.ts";
import type { RotationState } from "../src/auth.ts";
import { runKex, supportedVersions } from "../src/kex.ts";
import { encodeHello } from "@alcove/connection/versionHello";
import {
  ROTATION_HISTORY_MAX_ENTRIES,
  deriveHistoryVerifier,
  isHistoryVerifierOf,
} from "../src/rotationHistory.ts";
import type { RotationHistoryEntry } from "../src/rotationHistory.ts";
import { createMessagePipe } from "@alcove/connection/messageConnection";
import type { MessageConnection } from "@alcove/connection/messageConnection";
import {
  AuthenticationError,
  LocalCopyBehindError,
  PartnerCopyBehindError,
} from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { randomBytes, toBase64Url } from "@alcove/crypto-primitives/crypto";
import type { HandshakeRole } from "@alcove/connection/handshakeRole";

// The key exchange's previous-secret trial verification and the history proofs
// and behind notices (docs/spec/KEY_EXCHANGE.md, "Which secret a handshake uses",
// and docs/spec/SHARED_SECRET_ROTATION.md, "The rotation history").

const GENERIC_FAILURE = "key exchange authentication failed";

const secret = (): string => toBase64Url(randomBytes(32));

const HELLO_WIRE = toBase64Url(encodeHello(supportedVersions()));
const SUITE = String(supportedVersions().kex[0]);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface Side {
  current: string;
  state?: RotationState;
}

async function entriesFor(
  retired: ReadonlyArray<string>,
): Promise<RotationHistoryEntry[]> {
  return Promise.all(
    retired.map(async (s) => ({ verifier: await deriveHistoryVerifier(s) })),
  );
}

function authenticate(
  conn: MessageConnection,
  side: Side,
  role: HandshakeRole,
) {
  return authenticateConnection(
    conn,
    { sharedSecret: side.current },
    role,
    true,
    side.state ?? { history: [] },
  );
}

async function handshake(initiator: Side, responder: Side) {
  const [a, b] = createMessagePipe();
  return Promise.allSettled([
    authenticate(a, initiator, "initiator"),
    authenticate(b, responder, "responder"),
  ]);
}

/** A fresh P-256 share in its wire encoding. */
async function freshShare(): Promise<string> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  return toBase64Url(
    new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)),
  );
}

function reasonOf(outcome: PromiseSettledResult<unknown>): unknown {
  if (outcome.status !== "rejected") throw new Error("expected a rejection");
  return outcome.reason;
}

function valueOf<T>(outcome: PromiseSettledResult<T>): T {
  if (outcome.status !== "fulfilled")
    throw new Error("expected the handshake to complete", {
      cause: (outcome as PromiseRejectedResult).reason,
    });
  return outcome.value;
}

describe("which secret a handshake completes under", () => {
  test("two sides on one secret complete under it whatever each keeps besides", async () => {
    const x = secret();
    const [i, r] = await handshake(
      {
        current: x,
        state: {
          previous: { sharedSecret: secret() },
          history: await entriesFor([secret()]),
        },
      },
      {
        current: x,
        state: { previous: { sharedSecret: secret() }, history: [] },
      },
    );
    expect(valueOf(i).secretUsed).toEqual({
      local: "current",
      partner: "current",
    });
    expect(valueOf(r).secretUsed).toEqual({
      local: "current",
      partner: "current",
    });
    expect(valueOf(i).sessionKey).toEqual(valueOf(r).sessionKey);
  });

  const x = secret();
  const y = secret();
  const z = secret();
  const cases: ReadonlyArray<{
    name: string;
    initiator: Side;
    responder: Side;
    initiatorUsed: "current" | "previous";
    responderUsed: "current" | "previous";
  }> = [
    {
      name: "the initiator ahead",
      initiator: {
        current: y,
        state: { previous: { sharedSecret: x }, history: [] },
      },
      responder: { current: x },
      initiatorUsed: "previous",
      responderUsed: "current",
    },
    {
      name: "the responder ahead",
      initiator: { current: x },
      responder: {
        current: y,
        state: { previous: { sharedSecret: x }, history: [] },
      },
      initiatorUsed: "current",
      responderUsed: "previous",
    },
    {
      name: "both ahead on different secrets from one previous",
      initiator: {
        current: y,
        state: { previous: { sharedSecret: x }, history: [] },
      },
      responder: {
        current: z,
        state: { previous: { sharedSecret: x }, history: [] },
      },
      initiatorUsed: "previous",
      responderUsed: "previous",
    },
  ];
  for (const c of cases) {
    test(`${c.name}: both complete under the shared secret and each learns which side used its previous one`, async () => {
      const [i, r] = await handshake(c.initiator, c.responder);
      expect(valueOf(i).secretUsed).toEqual({
        local: c.initiatorUsed,
        partner: c.responderUsed,
      });
      expect(valueOf(r).secretUsed).toEqual({
        local: c.responderUsed,
        partner: c.initiatorUsed,
      });
      expect(valueOf(i).sessionKey).toEqual(valueOf(r).sessionKey);
      expect(valueOf(i).nextSecretInputs.initiatorValue).toEqual(
        valueOf(r).nextSecretInputs.initiatorValue,
      );
    });
  }

  test("a previous secret whose expires has passed is not offered", async () => {
    const past = new Date(Date.now() - 1_000).toISOString();
    const [i, r] = await handshake(
      {
        current: y,
        state: { previous: { sharedSecret: x, expires: past }, history: [] },
      },
      { current: x },
    );
    for (const outcome of [i, r]) {
      expect(reasonOf(outcome)).toBeInstanceOf(AuthenticationError);
      expect(failureCauseOf(reasonOf(outcome))).toEqual({
        kind: "partner-not-verified",
      });
    }
  });

  test("the expires the terms exchange checks is the one of the secret the handshake used", async () => {
    const later = new Date(Date.now() + 60_000).toISOString();
    const [i] = await handshake(
      {
        current: y,
        state: { previous: { sharedSecret: x, expires: later }, history: [] },
      },
      { current: x },
    );
    expect(valueOf(i).nextSecretInputs.expires).toBe(later);
  });

  test("a changed previous-secret flag in message 3 fails the responder's tag", async () => {
    const [a, b] = createMessagePipe();
    const flipping: MessageConnection = {
      send: async (data) => {
        const frame = data as Record<string, unknown>;
        await a.send(
          frame.kexMsg === "3"
            ? { ...frame, usedPrevious: !(frame.usedPrevious as boolean) }
            : frame,
        );
      },
      receive: (t) => a.receive(t),
      close: () => a.close(),
    };
    const responder = authenticate(
      b,
      { current: y, state: { previous: { sharedSecret: x }, history: [] } },
      "responder",
    );
    responder.catch(() => {});
    await authenticate(flipping, { current: x }, "initiator");
    await expect(responder).rejects.toThrow(GENERIC_FAILURE);
  });

  const swapCases: ReadonlyArray<{ name: string; responder: Side }> = [
    { name: "neither side holds a previous secret", responder: { current: x } },
    {
      name: "the responder uses its previous secret",
      responder: {
        current: y,
        state: { previous: { sharedSecret: x }, history: [] },
      },
    },
  ];
  for (const c of swapCases) {
    test(`swapping message 2's two responder tags in transit fails the handshake on both sides: ${c.name}`, async () => {
      const [a, b] = createMessagePipe();
      const swapping: MessageConnection = {
        send: async (data) => {
          const frame = data as Record<string, unknown>;
          await b.send(
            frame.kexMsg === "2"
              ? {
                  ...frame,
                  confirm: frame.previousConfirm,
                  previousConfirm: frame.confirm,
                }
              : frame,
          );
        },
        receive: (t) => b.receive(t),
        close: () => b.close(),
      };
      const [i, r] = await Promise.allSettled([
        authenticate(a, { current: x }, "initiator"),
        authenticate(swapping, c.responder, "responder"),
      ]);
      for (const outcome of [i, r]) {
        expect(reasonOf(outcome)).toBeInstanceOf(AuthenticationError);
        expect((reasonOf(outcome) as Error).message).toBe(GENERIC_FAILURE);
      }
    });
  }
});

describe("the history proof and the behind notice", () => {
  // A copy `behind` rotations old: the current side retired its secret then.
  async function staleCopy(behind: number) {
    const retired = Array.from({ length: behind + 1 }, secret);
    const current = retired.shift()!;
    const stale = retired[behind - 1]!;
    return {
      current: { current, state: { history: await entriesFor(retired) } },
      stale: { current: stale },
    };
  }

  for (const staleRole of ["initiator", "responder"] as const) {
    for (const behind of [1, 3]) {
      test(`a copy ${behind} rotation(s) behind, as the ${staleRole}: the current side names the bound and the stale side is told`, async () => {
        const { current, stale } = await staleCopy(behind);
        const [i, r] =
          staleRole === "initiator"
            ? await handshake(stale, current)
            : await handshake(current, stale);
        const [staleOutcome, currentOutcome] =
          staleRole === "initiator" ? [i, r] : [r, i];
        const onCurrent = reasonOf(currentOutcome);
        expect(onCurrent).toBeInstanceOf(PartnerCopyBehindError);
        expect(onCurrent).toBeInstanceOf(AuthenticationError);
        expect(
          (onCurrent as PartnerCopyBehindError).rotationsBehindAtMost,
        ).toBe(behind);
        const onStale = reasonOf(staleOutcome);
        expect(onStale).toBeInstanceOf(LocalCopyBehindError);
        expect((onStale as Error).message).toMatch(
          /^This copy of the exchange is older than the one on the other side\./,
        );
        expect((onStale as Error).message).not.toContain(String(behind));
        for (const reason of [onCurrent, onStale])
          expect(failureCauseOf(reason)).toBeUndefined();
      });
    }
  }

  const STARTED_AGAIN_FIRST =
    "The other side used a shared secret your side has replaced. If your " +
    "partner confirms they started again with the same invitation, you need " +
    "a new one. If they ran an older key file or saved exchange, have them " +
    "run the newest. If they confirm neither, treat this as a compromise and " +
    "re-invite.";
  const olderCopy = (bound: string): string =>
    `The other side connected with an older copy of this exchange, no more ` +
    `than ${bound} behind yours, such as an older copy of your partner's key ` +
    "file or saved exchange. Ask your partner to run from their newest copy; " +
    "if they did not restore or copy one, treat this as a compromise and " +
    "re-invite.";

  // A partner that starts again on the invitation holds the secret the newest
  // entry was made from; only the invitation verifier can tell it apart.
  test.each([
    {
      name: "the invitation's secret, by the verifier the key keeps",
      retired: 1,
      invitation: 0,
      partnerOn: 0,
      message: STARTED_AGAIN_FIRST,
    },
    {
      name: "the only secret retired, with no invitation verifier",
      retired: 1,
      invitation: undefined,
      partnerOn: 0,
      message: STARTED_AGAIN_FIRST,
    },
    {
      name: "the only entry left, which is not the invitation's",
      retired: 1,
      invitation: "pruned",
      partnerOn: 0,
      message: olderCopy("1 rotation"),
    },
    {
      name: "a later secret than the invitation's",
      retired: 2,
      invitation: 1,
      partnerOn: 0,
      message: olderCopy("1 rotation"),
    },
    {
      name: "the newest of several retired, with no invitation verifier",
      retired: 3,
      invitation: undefined,
      partnerOn: 0,
      message: STARTED_AGAIN_FIRST,
    },
    {
      name: "a secret replaced more than once since, with no invitation verifier",
      retired: 2,
      invitation: undefined,
      partnerOn: 1,
      message: olderCopy("2 rotations"),
    },
    {
      name: "the invitation's secret, replaced more than once since",
      retired: 2,
      invitation: 1,
      partnerOn: 1,
      message: olderCopy("2 rotations"),
    },
  ])(
    "the current side's words for a partner on $name",
    async ({ retired, invitation, partnerOn, message }) => {
      const secrets = Array.from({ length: retired }, secret);
      const history = await entriesFor(secrets);
      const current: Side = {
        current: secret(),
        state: {
          history,
          ...(invitation !== undefined && {
            invitationVerifier:
              typeof invitation === "number"
                ? history[invitation]!.verifier
                : await deriveHistoryVerifier(secret()),
          }),
        },
      };
      const stale: Side = { current: secrets[partnerOn]! };
      const [asInitiator] = await handshake(current, stale);
      const [, asResponder] = await handshake(stale, current);
      expect((reasonOf(asInitiator) as Error).message).toBe(message);
      expect((reasonOf(asResponder) as Error).message).toBe(message);
    },
  );

  test("only a reply to a behind notice is marked unread, and the initiator that sent the notice reads nothing after it", async () => {
    const recording = (
      conn: MessageConnection,
      calls: string[],
    ): MessageConnection => ({
      send: (data) => {
        calls.push(`send ${(data as { kexMsg: string }).kexMsg}`);
        return conn.send(data);
      },
      receive: (t) => {
        calls.push("receive");
        return conn.receive(t);
      },
      close: () => conn.close(),
      markLastSentUnread: () => calls.push("markLastSentUnread"),
    });
    const { current, stale } = await staleCopy(1);
    const run = async (initiator: Side, responder: Side) => {
      const calls = { initiator: [] as string[], responder: [] as string[] };
      const [a, b] = createMessagePipe();
      await Promise.allSettled([
        authenticate(recording(a, calls.initiator), initiator, "initiator"),
        authenticate(recording(b, calls.responder), responder, "responder"),
      ]);
      return calls;
    };

    const staleResponder = await run(current, stale);
    expect(staleResponder.initiator.at(-1)).toBe("send abort");
    expect(staleResponder.responder.slice(-2)).toEqual([
      "send abort",
      "markLastSentUnread",
    ]);

    const staleInitiator = await run(stale, current);
    expect(staleInitiator.initiator.at(-1)).toBe("receive");
    expect(staleInitiator.responder).not.toContain("markLastSentUnread");

    const strangers = await run(
      { current: secret() },
      { current: secret(), state: { history: await entriesFor([secret()]) } },
    );
    expect(strangers.responder).not.toContain("markLastSentUnread");
  });

  test("the answer to a behind notice is not marked unread when the notice does not verify or the answer was not sent", async () => {
    const marks: string[] = [];
    const marking = (
      conn: MessageConnection,
      label: string,
      failAbortSend = false,
    ): MessageConnection => ({
      send: (data) =>
        failAbortSend && (data as { kexMsg: string }).kexMsg === "abort"
          ? Promise.reject(new Error("send failed"))
          : conn.send(data),
      receive: (t) => conn.receive(t),
      close: () => conn.close(),
      markLastSentUnread: () => marks.push(label),
    });

    const [a, b] = createMessagePipe();
    const forging: MessageConnection = {
      ...marking(b, "forged"),
      receive: async (t) => {
        const frame = (await b.receive(t)) as Record<string, unknown>;
        return frame.kexMsg === "abort"
          ? {
              ...frame,
              behindNotice: { count: 1, tag: toBase64Url(randomBytes(32)) },
            }
          : frame;
      },
    };
    const [, forged] = await Promise.allSettled([
      runKex(a, "initiator", randomBytes(32), true),
      runKex(forging, "responder", randomBytes(32), true),
    ]);
    expect((reasonOf(forged) as Error).message).toBe(GENERIC_FAILURE);

    const { current, stale } = await staleCopy(1);
    const [c, d] = createMessagePipe();
    const [, unsent] = await Promise.allSettled([
      authenticate(c, current, "initiator"),
      authenticate(marking(d, "unsent", true), stale, "responder"),
    ]);
    expect(reasonOf(unsent)).toBeInstanceOf(LocalCopyBehindError);

    expect(marks).toEqual([]);
  });

  test("a stranger meets the generic failure on both sides, whatever the histories hold", async () => {
    const [i, r] = await handshake(
      {
        current: secret(),
        state: { history: await entriesFor([secret(), secret()]) },
      },
      { current: secret(), state: { history: await entriesFor([secret()]) } },
    );
    for (const outcome of [i, r]) {
      const reason = reasonOf(outcome) as Error;
      expect(reason).toBeInstanceOf(AuthenticationError);
      expect(reason).not.toBeInstanceOf(PartnerCopyBehindError);
      expect(reason).not.toBeInstanceOf(LocalCopyBehindError);
      expect(reason.message).toBe(GENERIC_FAILURE);
    }
  });

  test("an expired entry is not checked and keeps its place in the count", async () => {
    const past = new Date(Date.now() - 1_000).toISOString();
    const [current, newest, older] = [secret(), secret(), secret()];
    const history: RotationHistoryEntry[] = [
      { verifier: await deriveHistoryVerifier(newest), expires: past },
      { verifier: await deriveHistoryVerifier(older) },
    ];
    const counted = await handshake(
      { current, state: { history } },
      { current: older },
    );
    expect(
      (reasonOf(counted[0]) as PartnerCopyBehindError).rotationsBehindAtMost,
    ).toBe(2);
    const unchecked = await handshake(
      { current, state: { history } },
      { current: newest },
    );
    expect((reasonOf(unchecked[0]) as Error).message).toBe(GENERIC_FAILURE);
  });

  test(`only the ${ROTATION_HISTORY_MAX_ENTRIES} newest entries are checked`, async () => {
    const retired = Array.from(
      { length: ROTATION_HISTORY_MAX_ENTRIES + 1 },
      secret,
    );
    const history = await entriesFor(retired);
    const [last] = await handshake(
      { current: secret(), state: { history } },
      { current: retired[ROTATION_HISTORY_MAX_ENTRIES - 1]! },
    );
    expect(
      (reasonOf(last) as PartnerCopyBehindError).rotationsBehindAtMost,
    ).toBe(ROTATION_HISTORY_MAX_ENTRIES);
    const [beyond] = await handshake(
      { current: secret(), state: { history } },
      { current: retired[ROTATION_HISTORY_MAX_ENTRIES]! },
    );
    expect((reasonOf(beyond) as Error).message).toBe(GENERIC_FAILURE);
  });

  test("a behind notice that does not verify leaves the generic failure", async () => {
    const [a, b] = createMessagePipe();
    const forging: MessageConnection = {
      send: (data) => b.send(data),
      receive: async (t) => {
        const frame = (await b.receive(t)) as Record<string, unknown>;
        return frame.kexMsg === "abort"
          ? {
              ...frame,
              behindNotice: { count: 1, tag: toBase64Url(randomBytes(32)) },
            }
          : frame;
      },
      close: () => b.close(),
    };
    const [i, r] = await Promise.allSettled([
      runKex(a, "initiator", randomBytes(32), true),
      runKex(forging, "responder", randomBytes(32), true),
    ]);
    expect((reasonOf(i) as Error).message).toBe(GENERIC_FAILURE);
    expect((reasonOf(r) as Error).message).toBe(GENERIC_FAILURE);
  });

  test("the responder answers an abort holding a proof even with no match, and not a plain one", async () => {
    const cases: ReadonlyArray<[Record<string, unknown>, boolean]> = [
      [{ kexMsg: "abort", historyProof: toBase64Url(randomBytes(32)) }, true],
      [{ kexMsg: "abort" }, false],
    ];
    for (const [abort, answered] of cases) {
      const [a, b] = createMessagePipe();
      const responder = runKex(b, "responder", randomBytes(32), true);
      responder.catch(() => {});
      await a.send({
        kexMsg: "1",
        hello: HELLO_WIRE,
        e: { [SUITE]: await freshShare() },
        reqEnc: true,
      });
      expect(await a.receive()).toMatchObject({ kexMsg: "2" });
      await a.send(abort);
      await expect(responder).rejects.toThrow(GENERIC_FAILURE);
      if (answered) expect(await a.receive(1_000)).toEqual({ kexMsg: "abort" });
      else await expect(a.receive(50)).rejects.toThrow();
    }
  });

  test("an initiator whose partner sends no reply to its proof fails with the generic failure", async () => {
    const [a, b] = createMessagePipe();
    const initiator = runKex(a, "initiator", randomBytes(32), true);
    initiator.catch(() => {});
    expect(await b.receive()).toMatchObject({ kexMsg: "1" });
    await b.send({
      kexMsg: "2",
      hello: HELLO_WIRE,
      e: await freshShare(),
      confirm: toBase64Url(randomBytes(32)),
      previousConfirm: toBase64Url(randomBytes(32)),
      historyProof: toBase64Url(randomBytes(32)),
      reqEnc: true,
    });
    const abort = (await b.receive()) as Record<string, unknown>;
    expect(abort.kexMsg).toBe("abort");
    expect(typeof abort.historyProof).toBe("string");
    expect(abort).not.toHaveProperty("behindNotice");
    await b.close();
    const err = await initiator.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AuthenticationError);
    expect((err as Error).message).toBe(GENERIC_FAILURE);
  });
});

describe("the work of a completed handshake does not depend on the previous secret", () => {
  const SUBTLE_METHODS = [
    "decrypt",
    "deriveBits",
    "deriveKey",
    "digest",
    "encrypt",
    "exportKey",
    "generateKey",
    "importKey",
    "sign",
    "unwrapKey",
    "verify",
    "wrapKey",
  ] as const;

  // Counts each side's crypto.subtle calls, by method, through an async
  // context each side's handshake runs in.
  async function workPerSide(initiator: Side, responder: Side) {
    const side = new AsyncLocalStorage<HandshakeRole>();
    const counts = {
      initiator: new Map<string, number>(),
      responder: new Map<string, number>(),
    };
    for (const method of SUBTLE_METHODS) {
      const original = crypto.subtle[method].bind(crypto.subtle) as (
        ...args: unknown[]
      ) => unknown;
      vi.spyOn(crypto.subtle, method).mockImplementation(((
        ...args: unknown[]
      ) => {
        const role = side.getStore();
        if (role !== undefined)
          counts[role].set(method, (counts[role].get(method) ?? 0) + 1);
        return original(...args);
      }) as never);
    }
    const [a, b] = createMessagePipe();
    const outcomes = await Promise.allSettled([
      side.run("initiator", () => authenticate(a, initiator, "initiator")),
      side.run("responder", () => authenticate(b, responder, "responder")),
    ]);
    vi.restoreAllMocks();
    valueOf(outcomes[0]);
    valueOf(outcomes[1]);
    return {
      initiator: Object.fromEntries(counts.initiator),
      responder: Object.fromEntries(counts.responder),
    };
  }

  test("each side does the same work whether either holds a previous secret, and whichever secret completes", async () => {
    const x = secret();
    const y = secret();
    const withPrevious = (current: string, previous: string): Side => ({
      current,
      state: { previous: { sharedSecret: previous }, history: [] },
    });
    const baseline = await workPerSide({ current: x }, { current: x });
    expect(baseline.initiator).not.toEqual({});
    expect(baseline.responder).not.toEqual({});
    for (const [initiator, responder] of [
      [withPrevious(x, secret()), withPrevious(x, secret())],
      [withPrevious(y, x), { current: x }],
      [{ current: x }, withPrevious(y, x)],
    ] as const) {
      expect(await workPerSide(initiator, responder)).toEqual(baseline);
    }
  });
});

describe("isHistoryVerifierOf", () => {
  test("is true only of the verifier of the secret it is given", async () => {
    const own = secret();
    const other = secret();
    const verifier = await deriveHistoryVerifier(own);
    expect(await isHistoryVerifierOf(verifier, own)).toBe(true);
    expect(await isHistoryVerifierOf(verifier, other)).toBe(false);
    expect(await isHistoryVerifierOf(own, own)).toBe(false);
  });

  test("is false of a stored value of another length", async () => {
    const own = secret();
    const verifier = await deriveHistoryVerifier(own);
    expect(await isHistoryVerifierOf(verifier.slice(0, 40), own)).toBe(false);
  });
});

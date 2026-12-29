import { EventEmitter } from "node:events";

import { expect, test, vi } from "vitest";

import { watchDialEnding } from "../../../src/connection/sftpDialEnding";
import type { DialEnding } from "../../../src/connection/sftpDialEnding";

// The events as the installed ssh2 raises them, driven against real sockets in
// test/integration/sftpFailureCauses.test.ts.
type Event = "handshake" | "ready" | { level?: string; code?: unknown };

const REFUSED = { level: "client-authentication" };
const TIMED_OUT = { level: "client-timeout" };

test.each<[string, Event[], DialEnding | undefined]>([
  ["a refused sign-in", ["handshake", REFUSED], "sign-in-refused"],
  ["a refused sign-in before the key exchange", [REFUSED], undefined],
  [
    "a key this side could not sign with",
    [
      "handshake",
      { ...REFUSED, code: "ERR_OSSL_RSA_DIGEST_TOO_BIG_FOR_RSA_KEY" },
      REFUSED,
    ],
    "key-cannot-sign",
  ],
  [
    "a key this side could not sign with before the key exchange",
    [{ ...REFUSED, code: "ERR_OSSL_RSA_DIGEST_TOO_BIG_FOR_RSA_KEY" }],
    undefined,
  ],
  ["the connect timer", [TIMED_OUT], "connect-timed-out"],
  [
    "the connect timer after the key exchange",
    ["handshake", TIMED_OUT],
    "sign-in-timed-out",
  ],
  [
    "a keepalive timeout after sign-in",
    ["handshake", "ready", TIMED_OUT],
    undefined,
  ],
  ["a server's disconnect", [{ code: 2 }], undefined],
  [
    "a server's disconnect with the timer behind it",
    [{ code: 2 }, TIMED_OUT],
    undefined,
  ],
  [
    "a server's disconnect during sign-in",
    ["handshake", { code: 2 }],
    "sign-in-dropped",
  ],
  [
    "a reset during sign-in",
    ["handshake", { level: "client-socket", code: "ECONNRESET" }],
    "sign-in-dropped",
  ],
  [
    "a connection closed during sign-in with no error",
    ["handshake"],
    "sign-in-dropped",
  ],
  ["a connection closed before the key exchange", [], undefined],
  ["a connection lost after sign-in", ["handshake", "ready"], undefined],
  [
    "a sign-in that succeeds after a server's disconnect",
    ["handshake", { code: 2 }, "ready"],
    "sign-in-dropped",
  ],
  [
    "a sign-in that succeeds after a refused one",
    ["handshake", REFUSED, "ready"],
    "sign-in-refused",
  ],
])("%s", async (_, events, expected) => {
  const client = new EventEmitter();
  client.on("error", () => {});
  const watch = watchDialEnding(client);
  for (const event of events)
    if (typeof event === "string") client.emit(event);
    else client.emit("error", Object.assign(new Error("any words"), event));
  expect(await watch.ending(Promise.resolve())).toBe(expected);
  watch.cancel();
  expect(["handshake", "ready"].flatMap((e) => client.listeners(e))).toEqual(
    [],
  );
  expect(client.listenerCount("error")).toBe(1);
});

test.each<[string, Event[]]>([
  ["an error", ["handshake", { code: 2 }]],
  ["no error", ["handshake"]],
])(
  "a sign-in stays unfinished where it succeeds after the dial failed with %s",
  (_, events) => {
    const client = new EventEmitter();
    client.on("error", () => {});
    const watch = watchDialEnding(client);
    for (const event of events)
      if (typeof event === "string") client.emit(event);
      else client.emit("error", Object.assign(new Error("any words"), event));
    void watch.ending(new Promise(() => {}));
    client.emit("ready");
    expect(watch.signInUnfinished()).toBe(true);
  },
);

type Verdict = (permitted: boolean) => void;

test.each<[string, (key: Buffer, verify: Verdict) => boolean | void]>([
  ["by callback", (_key, verify) => verify(false)],
  ["by return value", () => false],
])("a host key the verifier refuses %s", async (_, verifier) => {
  const client = new EventEmitter();
  client.on("error", () => {});
  const settled = vi.fn();
  const watch = watchDialEnding(client, verifier);
  const answer = (watch.hostVerifier as typeof verifier)(
    Buffer.alloc(0),
    settled,
  );
  expect([answer, ...settled.mock.calls.flat()]).toContain(false);
  client.emit("error", new Error("any words"));
  expect(await watch.ending(Promise.resolve())).toBe("host-key-refused");
});

/** A watched dial whose verifier answers only when the test does. */
function dialAwaitingAnswers() {
  const client = new EventEmitter();
  client.on("error", () => {});
  const answers: Verdict[] = [];
  const watch = watchDialEnding(client, (_key: Buffer, verify: Verdict) => {
    answers.push(verify);
  });
  const present = (): void => {
    (watch.hostVerifier as (key: Buffer, verify: Verdict) => void)(
      Buffer.alloc(0),
      () => {},
    );
  };
  return { client, answers, watch, present };
}

test.each<[string, Event[], boolean, DialEnding | undefined]>([
  ["refused after a disconnect", [{ code: 2 }], false, "host-key-refused"],
  [
    "refused after a drop during the sign-in",
    ["handshake", { code: 2 }],
    false,
    "host-key-refused",
  ],
  ["accepted after a disconnect", [{ code: 2 }], true, undefined],
])(
  "the ending waits for the answer about a host key %s",
  async (_, events, permitted, expected) => {
    const { client, answers, watch, present } = dialAwaitingAnswers();
    present();
    for (const event of events)
      if (typeof event === "string") client.emit(event);
      else client.emit("error", Object.assign(new Error("any words"), event));
    const settled = vi.fn();
    const ending = watch.ending(Promise.resolve());
    void ending.then(settled);
    await new Promise((turn) => setImmediate(turn));
    expect(settled).not.toHaveBeenCalled();
    answers[0]!(permitted);
    expect(await ending).toBe(expected);
  },
);

test("a host key presented while the failed dial closes counts", async () => {
  const { client, answers, watch, present } = dialAwaitingAnswers();
  client.emit("error", Object.assign(new Error("any words"), TIMED_OUT));
  let closed!: () => void;
  const ending = watch.ending(
    new Promise<void>((resolve) => {
      closed = resolve;
    }),
  );
  present();
  closed();
  answers[0]!(false);
  expect(await ending).toBe("host-key-refused");
});

test("a key refused after the dial succeeded is read, and one watch says nothing of another", async () => {
  const { answers, watch, present } = dialAwaitingAnswers();
  present();
  answers[0]!(true);
  watch.cancel();
  expect(await watch.hostKeyRefused()).toBe(false);
  present();
  answers[1]!(false);
  expect(await watch.hostKeyRefused()).toBe(true);
  expect(await dialAwaitingAnswers().watch.hostKeyRefused()).toBe(false);
});

test("a host key the verifier accepts leaves the ending to the events", async () => {
  const client = new EventEmitter();
  client.on("error", () => {});
  const settled = vi.fn();
  const watch = watchDialEnding(client, (_key: Buffer, verify: Verdict) =>
    verify(true),
  );
  (watch.hostVerifier as (key: Buffer, verify: Verdict) => void)(
    Buffer.alloc(0),
    settled,
  );
  expect(settled).toHaveBeenCalledExactlyOnceWith(true);
  client.emit("handshake");
  client.emit("error", Object.assign(new Error("any words"), REFUSED));
  expect(await watch.ending(Promise.resolve())).toBe("sign-in-refused");
});

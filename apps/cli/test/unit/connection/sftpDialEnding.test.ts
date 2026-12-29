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
])("%s", (_, events, expected) => {
  const client = new EventEmitter();
  client.on("error", () => {});
  const watch = watchDialEnding(client);
  for (const event of events)
    if (typeof event === "string") client.emit(event);
    else client.emit("error", Object.assign(new Error("any words"), event));
  expect(watch.ending()).toBe(expected);
  watch.cancel();
  expect(["handshake", "ready"].flatMap((e) => client.listeners(e))).toEqual(
    [],
  );
  expect(client.listenerCount("error")).toBe(1);
});

type Verdict = (permitted: boolean) => void;

test.each<[string, (key: Buffer, verify: Verdict) => boolean | void]>([
  ["by callback", (_key, verify) => verify(false)],
  ["by return value", () => false],
])("a host key the verifier refuses %s", (_, verifier) => {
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
  expect(watch.ending()).toBe("host-key-refused");
});

test("a host key the verifier accepts leaves the ending to the events", () => {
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
  expect(watch.ending()).toBe("sign-in-refused");
});

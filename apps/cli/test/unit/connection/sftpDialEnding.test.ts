import { EventEmitter } from "node:events";

import { expect, test } from "vitest";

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
    undefined,
  ],
  ["the connect timer", [TIMED_OUT], "connect-timed-out"],
  [
    "the connect timer after the key exchange",
    ["handshake", TIMED_OUT],
    "connect-timed-out",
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
    ["handshake", { code: 2 }, REFUSED],
    undefined,
  ],
])("%s", (_, events, expected) => {
  const client = new EventEmitter();
  client.on("error", () => {});
  const watch = watchDialEnding(client, {});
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

test.each([true, false])(
  "a host-key verdict of %s reaches ssh2 and decides the ending",
  (permitted) => {
    const watch = watchDialEnding(new EventEmitter(), {
      hostVerifier: (_key: Buffer, verify: (permitted: boolean) => void) =>
        verify(permitted),
    });
    const verdicts: boolean[] = [];
    expect(
      watch.options.hostVerifier(Buffer.alloc(0), (verdict) =>
        verdicts.push(verdict),
      ),
    ).toBeUndefined();
    expect(verdicts).toEqual([permitted]);
    expect(watch.ending()).toBe(permitted ? undefined : "host-key-refused");
  },
);

test("a verdict a verifier returns is read as well", () => {
  const watch = watchDialEnding(new EventEmitter(), {
    hostVerifier: () => false,
  });
  expect(watch.options.hostVerifier()).toBe(false);
  expect(watch.ending()).toBe("host-key-refused");
});

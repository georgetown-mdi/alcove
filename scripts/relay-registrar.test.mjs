import { deriveRelayKey } from "@alcove/relay/relayCredential";
import { REMOVED_EXCHANGE_ID_TEXT } from "@alcove/relay/relayRegistrarClient";
import { relayRegistrarAuthorization } from "@alcove/relay-protocol/relayRegistrarProof";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect as netConnect } from "node:net";
import { connect, getCACertificates, setDefaultCACertificates } from "node:tls";
import { join, resolve } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { registerRelayKey } from "../apps/cli/src/relayKeyRotation.ts";
import { enrollRelayKey } from "../apps/cli/src/relayRegistrar.ts";
import {
  DAY,
  HEX64,
  ID_REFUSAL,
  KEY_A,
  KEY_B,
  KEY_C,
  KEY_LISTED,
  KEY_REFUSAL,
  MAX_TOKEN_MAX_AGE_DAYS,
  REGISTRAR_TOKEN,
  call,
  callRaw,
  expectNoCredentialsAllowed,
  certDir,
  enroll,
  fixtureHost,
  keyBody,
  listed,
  nowSeconds,
  proven,
  python,
  rawRequest,
  repo,
  readCounters,
  registrarEnv,
  relay,
  removeFixtureHosts,
  runningAsRoot,
  seenHeaders,
  startRegistrar,
  startRegistrarWith,
  useRegistrarFixtures,
} from "./lib/relayFixture.mjs";

// registrar.py started on a fixture host (lib/relayFixture.mjs): its token and
// proof routes, its bounds, and the CLI's client of it.
// relay-registrar-tokenless.test.mjs drives enrollment without a token.

afterEach(removeFixtureHosts);
useRegistrarFixtures();

const MAX_AGE_REFUSAL =
  "maxAgeDays must be a whole number of days from 1 to 36500, or null for no lapse";
const TABLE_FAILURE =
  "the registrar could not read or write the relay's secrets table, and nothing changed; try again later, and if it persists ask the relay's operator, whose registrar log names the cause";
const BUSY_REFUSAL =
  "the registrar is answering as many requests as it can; try again in a few seconds";
const BODY_REFUSAL =
  'the request body must be {"key": "<key-hex64>", "maxAgeDays": <days> | null}; maxAgeDays is required';

// Each test starts a Python process; a loaded host takes longer than the
// default five seconds.
describe.skipIf(runningAsRoot)("registrar.py", { timeout: 60000 }, () => {
  it.each([
    ["PUT", undefined, {}],
    ["PUT", "8".repeat(64), {}],
    ["PUT", undefined, { Authorization: `Basic ${REGISTRAR_TOKEN}` }],
    ["PUT", undefined, { Authorization: REGISTRAR_TOKEN }],
    ["PUT", undefined, { Cookie: `token=${REGISTRAR_TOKEN}` }],
    ["PUT", undefined, { "X-Authorization": `Bearer ${REGISTRAR_TOKEN}` }],
    ["DELETE", undefined, {}],
    ["DELETE", REGISTRAR_TOKEN.slice(1), {}],
    ["GET", undefined, {}],
    ["POST", undefined, {}],
  ])(
    "refuses %s without the token (%j, %j) and writes nothing",
    async (method, token, headers) => {
      const host = fixtureHost();
      host.register("exchange-1", KEY_A);
      const { port } = await startRegistrar(host);
      const before = host.mapping();
      const response = await call(port, method, "/exchanges/exchange-1", {
        token,
        headers,
        body: keyBody(KEY_B),
      });
      expect(response.status).toBe(401);
      expect(response.headers["www-authenticate"]).toContain("Bearer");
      expect(host.mapping()).toEqual(before);
    },
  );

  it("refuses the token given in the query string", async () => {
    const host = fixtureHost();
    const { port } = await startRegistrar(host);
    const response = await call(
      port,
      "DELETE",
      `/exchanges/exchange-1?token=${REGISTRAR_TOKEN}`,
    );
    expect(response.status).toBe(401);
  });

  it("answers a CORS preflight without the token, allowing no credentials", async () => {
    const host = fixtureHost();
    const { port } = await startRegistrar(host);
    const response = await call(port, "OPTIONS", "/exchanges/exchange-1");
    expect(response.status).toBe(204);
    expect(response.headers["access-control-allow-methods"]).toBe(
      "POST, PUT, DELETE",
    );
    expect(response.headers["access-control-allow-headers"]).toBe(
      "Authorization, Content-Type",
    );
    expect(host.mapping()).toEqual([]);
  });

  it("registers, replaces the prior row, and revokes, stating each lapse", async () => {
    const host = fixtureHost();
    const { port, log } = await startRegistrar(host);
    const first = await call(port, "PUT", "/exchanges/exchange-1", {
      token: REGISTRAR_TOKEN,
      body: keyBody(KEY_A, "30"),
    });
    expect(first.status, first.text).toBe(200);
    const firstBody = JSON.parse(first.text);
    expect(firstBody.message).toContain("registered exchange exchange-1");
    expect(firstBody.maxAgeDays).toBe(30);
    expect(
      Date.parse(firstBody.lapsesAt) - (Date.now() + 30 * DAY * 1000),
    ).toBeLessThan(60000);
    expect(host.mapping()).toMatchObject([
      { id: "exchange-1", key: KEY_A, days: 30 },
    ]);
    expect(host.rows()).toContain(listed(KEY_A));

    const second = await call(port, "PUT", "/exchanges/exchange-1", {
      token: REGISTRAR_TOKEN,
      body: keyBody(KEY_B, "null"),
    });
    expect(second.status, second.text).toBe(200);
    const secondBody = JSON.parse(second.text);
    expect(secondBody.message).toContain("it has no lapse");
    expect(secondBody.maxAgeDays).toBeNull();
    expect(secondBody.lapsesAt).toBeNull();
    expect(host.mapping()).toMatchObject([
      { id: "exchange-1", key: KEY_B, days: null },
    ]);
    expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_B)].sort());

    const revoked = await call(port, "DELETE", "/exchanges/exchange-1", {
      token: REGISTRAR_TOKEN,
    });
    expect(revoked.status, revoked.text).toBe(200);
    expect(host.mapping()).toEqual([]);
    expect(host.rows()).toEqual([listed(KEY_LISTED)]);

    await vi.waitFor(() => {
      expect(log.stderr).toMatch(
        /credential issuance: exchange=exchange-1 \S+ outcome=registered authority=relay-owner-token/,
      );
      expect(log.stderr).toMatch(
        /credential issuance: exchange=exchange-1 time=\S+ outcome=revoked authority=relay-owner-token\n/,
      );
    });
    for (const text of [first.text, second.text, revoked.text, log.stderr]) {
      expect(text).not.toMatch(HEX64);
      expect(text).not.toContain(REGISTRAR_TOKEN);
    }
  });

  it("refuses a body without maxAgeDays, so a re-registration keeps its lapse", async () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A, "30");
    const { port } = await startRegistrar(host);
    const response = await call(port, "PUT", "/exchanges/exchange-1", {
      token: REGISTRAR_TOKEN,
      body: JSON.stringify({ key: KEY_B }),
    });
    expect(response.status).toBe(400);
    expect(JSON.parse(response.text).error).toBe(BODY_REFUSAL);
    expect(host.mapping()).toMatchObject([{ key: KEY_A, days: 30 }]);
  });

  it("refuses an id under verify.sh's prefix unless the request is verify.sh's", async () => {
    const host = fixtureHost();
    const { port } = await startRegistrar(host);
    const refused = await call(port, "PUT", "/exchanges/alcove-verify-x", {
      token: REGISTRAR_TOKEN,
      body: keyBody(KEY_A),
    });
    expect(refused.status).toBe(400);
    expect(JSON.parse(refused.text).error).toContain(
      "may not start with 'alcove-verify-'",
    );
    expect(host.mapping()).toEqual([]);
    const verifying = await call(port, "PUT", "/exchanges/alcove-verify-x", {
      token: REGISTRAR_TOKEN,
      body: keyBody(KEY_A),
      headers: { "Alcove-Relay-Verify-Run": "1" },
    });
    expect(verifying.status, verifying.text).toBe(200);
  });

  it("answers a refusal of the exchange's state 409 and never the key", async () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    const { port, log } = await startRegistrar(host);
    const held = await call(port, "PUT", "/exchanges/exchange-2", {
      token: REGISTRAR_TOKEN,
      body: keyBody(KEY_A),
    });
    expect(held.status).toBe(409);
    expect(JSON.parse(held.text).error).toContain(
      "already registered for exchange exchange-1",
    );
    const unregistered = await call(port, "DELETE", "/exchanges/exchange-9", {
      token: REGISTRAR_TOKEN,
    });
    expect(unregistered.status).toBe(409);
    expect(JSON.parse(unregistered.text).error).toContain(
      "exchange-id exchange-9 is not registered",
    );
    for (const text of [held.text, log.stderr]) {
      expect(text).not.toContain(KEY_A);
    }
  });

  it("answers a fixed 500 when the table cannot be written, and logs the cause", async () => {
    const host = fixtureHost();
    const { port, log } = await startRegistrar(host);
    host.makeTableReadOnly();
    const response = await call(port, "PUT", "/exchanges/exchange-1", {
      token: REGISTRAR_TOKEN,
      body: keyBody(KEY_A),
    });
    expect(response.status).toBe(500);
    expect(JSON.parse(response.text)).toEqual({ error: TABLE_FAILURE });
    await vi.waitFor(() =>
      expect(log.stderr).toMatch(
        /could not \S+ the secrets table .*readonly database; nothing changed/,
      ),
    );
    expect(log.stderr).not.toContain(KEY_A);
  });

  it("answers the same fixed 500 to any caller when the table is missing, naming no path", async () => {
    const host = fixtureHost();
    const { port, log } = await startRegistrar(host);
    host.removeTable();
    const responses = [
      await call(port, "PUT", "/exchanges/exchange-1", {
        token: REGISTRAR_TOKEN,
        body: keyBody(KEY_A),
      }),
      await call(port, "PUT", "/exchanges/exchange-1", {
        body: keyBody(KEY_A),
        headers: {
          Authorization: `Alcove-Relay-Proof ts=${nowSeconds()},mac=${"0".repeat(64)}`,
        },
      }),
    ];
    for (const response of responses) {
      expect(response.status).toBe(500);
      expect(JSON.parse(response.text)).toEqual({ error: TABLE_FAILURE });
      expect(response.text).not.toContain(host.root);
    }
    await vi.waitFor(() =>
      expect(log.stderr).toContain(`no secrets table at ${host.turndb}`),
    );
  });

  it("checks a proof before opening the table for writing", async () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    const { port } = await startRegistrar(host);
    host.makeTableReadOnly();
    const refused = await call(port, "DELETE", "/exchanges/exchange-1", {
      headers: {
        Authorization: `Alcove-Relay-Proof ts=${nowSeconds()},mac=${"0".repeat(64)}`,
      },
    });
    expect(refused.status, refused.text).toBe(409);
    expect(JSON.parse(refused.text).error).toBe(
      "the request's proof does not verify against the key exchange exchange-1 holds on this relay",
    );
  });

  it("closes a connection whose request trickles in past the deadline, and keeps answering others", async () => {
    const host = fixtureHost();
    const { port, log } = await startRegistrar(host, {
      REQUEST_DEADLINE_SECONDS: 2,
    });
    const started = Date.now();
    const closedAfter = await new Promise((resolveClosed, reject) => {
      const socket = connect(
        {
          host: "127.0.0.1",
          port,
          servername: "relay.example",
          ca: readFileSync(join(certDir, "fullchain.pem")),
        },
        () => {
          const line = "DELETE /exchanges/exchange-1 HTTP/1.1\r\n";
          let sent = 0;
          const trickle = setInterval(() => {
            if (sent < line.length && !socket.destroyed) {
              socket.write(line[sent]);
              sent += 1;
            }
          }, 250);
          socket.on("close", () => {
            clearInterval(trickle);
            resolveClosed(Date.now() - started);
          });
        },
      );
      socket.on("error", () => {});
      setTimeout(() => {
        socket.destroy();
        reject(new Error("the registrar did not close a trickling connection"));
      }, 8000);
    });
    expect(closedAfter).toBeGreaterThanOrEqual(1500);
    expect(closedAfter).toBeLessThan(5000);
    await vi.waitFor(() =>
      expect(log.stderr).toContain(
        "request timed out: it did not arrive whole within 2 s",
      ),
    );
    const fresh = await call(port, "DELETE", "/exchanges/exchange-1");
    expect(fresh.status).toBe(401);
  });

  it("answers a write 200 after its read deadline lapsed, and a request whose table wait outlasts the deadline 503 with no write", async () => {
    const host = fixtureHost();
    const { port } = await startRegistrar(host, {
      REQUEST_DEADLINE_SECONDS: 2,
      RESPONSE_DEADLINE_SECONDS: 5,
      "relay_table.BUSY_TIMEOUT_SECONDS": 8,
    });
    const holder = spawn("python3", [
      "-B",
      "-c",
      `import sqlite3, sys, time
conn = sqlite3.connect(sys.argv[1], isolation_level=None)
conn.execute("BEGIN IMMEDIATE")
print("held", flush=True)
time.sleep(4)
conn.execute("ROLLBACK")`,
      host.turndb,
    ]);
    try {
      await new Promise((resolveHeld) =>
        holder.stdout.once("data", resolveHeld),
      );
      const slow = call(port, "PUT", "/exchanges/exchange-1", {
        token: REGISTRAR_TOKEN,
        body: keyBody(KEY_A),
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 500));
      const starved = await call(port, "PUT", "/exchanges/exchange-2", {
        token: REGISTRAR_TOKEN,
        body: keyBody(KEY_B),
      });
      expect(starved.status).toBe(503);
      expect(starved.headers["retry-after"]).toBe("3");
      const answered = await slow;
      expect(answered.status, answered.text).toBe(200);
      expect(host.mapping().map((row) => row.id)).toEqual(["exchange-1"]);
    } finally {
      holder.kill();
    }
  });

  // Bounds a registrar that never frees a slot, well inside the describe's
  // timeout.
  const SLOT_FREED_WAIT = { timeout: 20_000, interval: 50 };

  it("answers 503 past the handler cap, closes past the busy cap, counts both, and serves again once a slot frees", async () => {
    const host = fixtureHost();
    // Deadlines past the test's own timeout, so no held connection lapses and
    // frees its slot between the cap assertions on a loaded host.
    const { port } = await startRegistrar(host, {
      MAX_HANDLERS: 2,
      MAX_BUSY_ANSWERS: 1,
      REQUEST_DEADLINE_SECONDS: 120,
      BUSY_DEADLINE_SECONDS: 120,
      COUNTERS_WRITE_SECONDS: 0.2,
    });
    const silent = () =>
      new Promise((resolveSocket, reject) => {
        const socket = connect(
          {
            host: "127.0.0.1",
            port,
            servername: "relay.example",
            ca: readFileSync(join(certDir, "fullchain.pem")),
          },
          () => resolveSocket(socket),
        );
        socket.on("error", reject);
      });
    const held = [await silent(), await silent()];
    try {
      const busy = await call(port, "DELETE", "/exchanges/exchange-1");
      expect(busy.status).toBe(503);
      expect(JSON.parse(busy.text)).toEqual({ error: BUSY_REFUSAL });
      expect(busy.headers["retry-after"]).toBe("3");
      // The registrar frees the busy slot just after closing the 503's
      // connection, so a connection made at once can still find it taken and be
      // closed unanswered; one that completes a handshake holds the slot.
      held.push(await vi.waitFor(() => silent(), SLOT_FREED_WAIT));
      await expect(
        call(port, "DELETE", "/exchanges/exchange-1"),
      ).rejects.toThrow();
      // The 503, the connection holding the busy slot, and the one closed
      // unanswered; a connection the wait above saw closed counts too.
      await vi.waitFor(() =>
        expect(Number(readCounters(host).busy_refusals)).toBeGreaterThanOrEqual(
          3,
        ),
      );
    } finally {
      for (const socket of held) socket.destroy();
    }
    await vi.waitFor(async () => {
      const served = await call(port, "DELETE", "/exchanges/exchange-1");
      expect(served.status).toBe(401);
    }, SLOT_FREED_WAIT);
  });

  it("refuses a request whose headers exceed the bound", async () => {
    const host = fixtureHost();
    const { port } = await startRegistrar(host);
    const response = await call(port, "DELETE", "/exchanges/exchange-1", {
      token: REGISTRAR_TOKEN,
      headers: { "X-Padding": "p".repeat(9000) },
    });
    expect(response.status).toBe(431);
    expect(host.mapping()).toEqual([]);
  });

  it("answers 414 to a request line over 4096 bytes, and reads one of 4096", async () => {
    const host = fixtureHost();
    const { port } = await startRegistrar(host);
    // The request line counts its closing CRLF, as the registrar reads it.
    const requestOfLine = (lineBytes) => {
      const opening = "DELETE /exchanges/";
      const closing = " HTTP/1.1\r\n";
      const id = "a".repeat(lineBytes - opening.length - closing.length);
      return (
        `${opening}${id}${closing}` +
        "Host: relay.example\r\n" +
        `Authorization: Bearer ${REGISTRAR_TOKEN}\r\n` +
        "Content-Length: 0\r\n\r\n"
      );
    };
    const answer = async (lineBytes) => {
      const text = await callRaw(port, [requestOfLine(lineBytes)]);
      const [head, body] = text.split("\r\n\r\n");
      return {
        status: Number(/^HTTP\/1\.1 (\d{3}) /.exec(text)?.[1]),
        head,
        body,
      };
    };

    const atBound = await answer(4096);
    expect(atBound.status, atBound.body).toBe(400);
    expect(JSON.parse(atBound.body).error).toBe(ID_REFUSAL);

    const overBound = await answer(4097);
    expect(overBound.status, overBound.body).toBe(414);
    expect(overBound.head).toMatch(
      /\r\nContent-Type: application\/json(?:\r\n|$)/,
    );
    expect(overBound.head).toMatch(/\r\nConnection: close(?:\r\n|$)/);
    expect(JSON.parse(overBound.body).error).toMatch(
      /^the request is malformed: /,
    );
    expect(overBound.body).not.toContain("aaaa");
    expect(host.mapping()).toEqual([]);
  });

  it("accepts the managed-exchange record's largest max age", async () => {
    const host = fixtureHost();
    const { port } = await startRegistrar(host);
    const response = await call(port, "PUT", "/exchanges/exchange-1", {
      token: REGISTRAR_TOKEN,
      body: keyBody(KEY_A, `${MAX_TOKEN_MAX_AGE_DAYS}`),
    });
    expect(response.status, response.text).toBe(200);
    expect(host.mapping()[0].days).toBe(MAX_TOKEN_MAX_AGE_DAYS);
  });

  it.each([
    ["an id of $(id)", "PUT", "/exchanges/$(id)", keyBody(KEY_A), ID_REFUSAL],
    ["an id of $(id)", "DELETE", "/exchanges/$(id)", "", ID_REFUSAL],
    [
      "an id with a semicolon",
      "PUT",
      "/exchanges/a;b",
      keyBody(KEY_A),
      ID_REFUSAL,
    ],
    [
      "a 3000-character id",
      "PUT",
      `/exchanges/${"a".repeat(3000)}`,
      keyBody(KEY_A),
      ID_REFUSAL,
    ],
    ["an id starting with '-'", "DELETE", "/exchanges/-rf", "", ID_REFUSAL],
    [
      "an id shaped like a key",
      "PUT",
      `/exchanges/${KEY_B}`,
      keyBody(KEY_A),
      ID_REFUSAL,
    ],
    [
      "an id of a name and a key",
      "PUT",
      `/exchanges/name-${KEY_B}`,
      keyBody(KEY_A),
      ID_REFUSAL,
    ],
    [
      "a key with a newline",
      "PUT",
      "/exchanges/exchange-1",
      keyBody(`${KEY_A.slice(1)}\n`),
      KEY_REFUSAL,
    ],
    [
      "an uppercase key",
      "PUT",
      "/exchanges/exchange-1",
      keyBody(KEY_A.toUpperCase()),
      KEY_REFUSAL,
    ],
    [
      "maxAgeDays 0",
      "PUT",
      "/exchanges/exchange-1",
      keyBody(KEY_A, "0"),
      MAX_AGE_REFUSAL,
    ],
    [
      "maxAgeDays as a string",
      "PUT",
      "/exchanges/exchange-1",
      keyBody(KEY_A, '"3"'),
      MAX_AGE_REFUSAL,
    ],
    [
      "maxAgeDays as a boolean",
      "PUT",
      "/exchanges/exchange-1",
      keyBody(KEY_A, "true"),
      MAX_AGE_REFUSAL,
    ],
    [
      "a fractional maxAgeDays",
      "PUT",
      "/exchanges/exchange-1",
      keyBody(KEY_A, "1.5"),
      MAX_AGE_REFUSAL,
    ],
    [
      "one day over the largest maxAgeDays",
      "PUT",
      "/exchanges/exchange-1",
      keyBody(KEY_A, `${MAX_TOKEN_MAX_AGE_DAYS + 1}`),
      MAX_AGE_REFUSAL,
    ],
    [
      "an unknown field",
      "PUT",
      "/exchanges/exchange-1",
      JSON.stringify({ key: KEY_A, maxAgeDays: null, label: "x" }),
      BODY_REFUSAL,
    ],
    [
      "no key",
      "PUT",
      "/exchanges/exchange-1",
      JSON.stringify({ maxAgeDays: 3 }),
      BODY_REFUSAL,
    ],
    [
      "an array",
      "PUT",
      "/exchanges/exchange-1",
      JSON.stringify([KEY_A, null]),
      BODY_REFUSAL,
    ],
    [
      "not JSON",
      "PUT",
      "/exchanges/exchange-1",
      "{",
      "the request body is not JSON",
    ],
  ])(
    "refuses %s (%s) 400 naming the field and writes nothing",
    async (_, method, path, body, refusal) => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      const response = await call(port, method, path, {
        token: REGISTRAR_TOKEN,
        body: body === "" ? undefined : body,
      });
      expect(response.status).toBe(400);
      expect(JSON.parse(response.text).error).toBe(refusal);
      expect(response.text).not.toContain(KEY_A);
      expect(host.mapping()).toEqual([]);
      expect(host.rows()).toEqual([listed(KEY_LISTED)]);
    },
  );

  it("journals no path that can carry a key", async () => {
    const host = fixtureHost();
    const { port, log } = await startRegistrar(host);
    const put = await call(port, "PUT", `/exchanges/${KEY_A}`, {
      token: REGISTRAR_TOKEN,
      body: keyBody(KEY_B),
    });
    expect(put.status).toBe(400);
    const deleted = await call(port, "DELETE", `/exchanges/${KEY_A}`, {
      token: REGISTRAR_TOKEN,
    });
    expect(deleted.status).toBe(400);
    const unauthorized = await call(port, "DELETE", `/exchanges/${KEY_A}`);
    expect(unauthorized.status).toBe(401);
    const malformed = await Promise.all(
      [
        `PUT /exchanges/${KEY_A} HTTP/1.1 extra\r\n\r\n`,
        `${KEY_A} /exchanges/exchange-1 HTTP/1.1\r\nConnection: close\r\n\r\n`,
        `PUT ${KEY_A}\r\n\r\n`,
        `PUT /exchanges/exchange-1 HTTP/${KEY_A}\r\n\r\n`,
      ].map((line) => callRaw(port, [line])),
    );
    for (const text of malformed) {
      expect(text).not.toContain(KEY_A);
    }
    await vi.waitFor(() => {
      expect(
        log.stderr.split("\n").filter((line) => / 40\d$/.test(line)),
      ).toHaveLength(7);
    });
    expect(log.stderr).toContain("(path withheld) 400");
    expect(log.stderr).not.toMatch(HEX64);
    const registered = await call(port, "DELETE", "/exchanges/exchange-1", {
      token: REGISTRAR_TOKEN,
    });
    expect(registered.status).toBe(409);
    await vi.waitFor(() =>
      expect(log.stderr).toContain("DELETE /exchanges/exchange-1 409"),
    );
  });

  it.each(["TRACE", "PROPFIND", "CONNECT", "GET"])(
    "refuses %s in JSON, 401 without the token and 405 with it",
    async (method) => {
      const host = fixtureHost();
      host.register("exchange-1", KEY_A);
      const { port } = await startRegistrar(host);
      for (const [headers, status] of [
        [{}, "401"],
        [{ Authorization: `Bearer ${REGISTRAR_TOKEN}` }, "405"],
      ]) {
        const text = await callRaw(port, [
          rawRequest(method, "/exchanges/exchange-1", {
            ...headers,
            Connection: "close",
          }),
        ]);
        expect(text).toMatch(new RegExp(`^HTTP/1\\.1 ${status} `));
        expect(text).toMatch(/^Content-Type: application\/json\r$/im);
        expect(
          JSON.parse(text.slice(text.indexOf("\r\n\r\n") + 4)),
        ).toHaveProperty("error");
      }
      expect(host.mapping().map(({ id }) => id)).toEqual(["exchange-1"]);
    },
  );

  it("refuses an oversized or unsized body before reading it", async () => {
    const host = fixtureHost();
    const { port } = await startRegistrar(host);
    const oversized = await call(port, "PUT", "/exchanges/exchange-1", {
      token: REGISTRAR_TOKEN,
      body: JSON.stringify({ key: KEY_A, pad: "x".repeat(2000) }),
    });
    expect(oversized.status).toBe(413);
    const chunked = await call(port, "PUT", "/exchanges/exchange-1", {
      token: REGISTRAR_TOKEN,
      headers: { "Transfer-Encoding": "chunked" },
    });
    expect(chunked.status).toBe(411);
    expect(host.mapping()).toEqual([]);
  });

  it("reads Content-Length as ASCII digits only, answering every other value and journaling the request", async () => {
    const host = fixtureHost();
    const { port, log } = await startRegistrar(host);
    const put = (length, headers) =>
      [
        "PUT /exchanges/exchange-1 HTTP/1.1",
        "Host: relay.example",
        ...headers,
        `Content-Length: ${length}`,
        "Connection: close",
        "",
        "",
      ].join("\r\n");
    const status = (text) => /^HTTP\/1\.1 (\d{3}) /.exec(text)?.[1];
    const withToken = [`Authorization: Bearer ${REGISTRAR_TOKEN}`];
    const cases = [
      // The body is read: a length that is not ASCII digits is no length.
      ["\xb2", withToken, "411"],
      ["1\xb3", withToken, "411"],
      ["99999", withToken, "413"],
      ["9".repeat(5000), withToken, "413"],
      // The body is never read: the refusal is answered whatever the length.
      ["\xb2", [], "401"],
      ["1\xb3", [], "401"],
      ["9".repeat(5000), [], "401"],
    ];
    for (const [length, headers, expected] of cases) {
      const text = await callRaw(port, [put(length, headers)], "latin1");
      expect(status(text), JSON.stringify(length)).toBe(expected);
    }
    await vi.waitFor(() => {
      const lines = log.stderr
        .split("\n")
        .filter((line) => line.startsWith("PUT "));
      expect(lines).toEqual(
        cases.map(([, , expected]) => `PUT /exchanges/exchange-1 ${expected}`),
      );
    });
    expect(log.stderr).not.toContain("connection ended");
    expect(host.mapping()).toEqual([]);
  });

  it.each(["/exchanges/", "/exchanges/a/b", "/exchanges/a?b=c", "/other"])(
    "answers %s 404 with the token and writes nothing",
    async (path) => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      const response = await call(port, "DELETE", path, {
        token: REGISTRAR_TOKEN,
      });
      expect(response.status).toBe(404);
    },
  );

  it("answers one request a connection, closing it after the answer whatever the request asks", async () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    const { port } = await startRegistrar(host);
    const auth = { Authorization: `Bearer ${REGISTRAR_TOKEN}` };
    const statuses = (text) =>
      [...text.matchAll(/^HTTP\/1\.1 (\d{3})/gm)].map((match) => match[1]);
    const revoked = await callRaw(port, [
      rawRequest(
        "DELETE",
        "/exchanges/exchange-1",
        { ...auth, Connection: "keep-alive" },
        '{"ignored": 1}',
      ),
      rawRequest("PUT", "/exchanges/exchange-2", auth, keyBody(KEY_B)),
    ]);
    expect(statuses(revoked)).toEqual(["200"]);
    expect(revoked).toMatch(/^Connection: close\r$/im);
    const preflight = await callRaw(port, [
      rawRequest("OPTIONS", "/exchanges/exchange-2", {}, '{"ignored": 2}'),
      rawRequest("PUT", "/exchanges/exchange-2", auth, keyBody(KEY_B)),
    ]);
    expect(statuses(preflight)).toEqual(["204"]);
    expect(preflight).toMatch(/^Connection: close\r$/im);
    expect(host.mapping()).toEqual([]);
  });

  it("ends the connection after a DELETE whose body it does not read", async () => {
    const host = fixtureHost();
    host.register("exchange-1", KEY_A);
    const { port } = await startRegistrar(host);
    const text = await callRaw(port, [
      rawRequest(
        "DELETE",
        "/exchanges/exchange-1",
        { Authorization: `Bearer ${REGISTRAR_TOKEN}` },
        "x".repeat(2000),
      ),
    ]);
    expect(text).toMatch(/^HTTP\/1\.1 200/);
    expect(text).toMatch(/^Connection: close\r$/im);
    expect(host.mapping()).toEqual([]);
  });

  it.each([
    ["a short token", "a".repeat(31)],
    ["a token with punctuation", `${"a".repeat(40)}!`],
    ["an empty token", ""],
  ])("refuses to start with %s", (_, token) => {
    const host = fixtureHost();
    const result = spawnSync("python3", [join(relay, "registrar.py")], {
      encoding: "utf8",
      env: { ...registrarEnv(host, token), ALCOVE_RELAY_REGISTRAR_PORT: "0" },
      timeout: 10000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("registrar-token");
  });

  it("binds its port without looking up a hostname", () => {
    python(`import socket
import registrar
def refuse(*args):
    raise AssertionError("looked up a hostname")
socket.getfqdn = socket.gethostbyaddr = refuse
shared = registrar.shared_state(b"x", False, 1, 0)
registrar.RegistrarServer(("127.0.0.1", 0), registrar.RegistrarHandler, shared).server_close()`);
  });

  it("reads the token and certificate from systemd's credentials directory", async () => {
    const host = fixtureHost();
    const credentials = join(host.root, "credentials");
    rmSync(credentials, { recursive: true, force: true });
    spawnSync("cp", ["-r", certDir, credentials]);
    writeFileSync(join(credentials, "registrar-token"), `${REGISTRAR_TOKEN}\n`);
    const env = registrarEnv(host);
    delete env.ALCOVE_RELAY_REGISTRAR_TOKEN_FILE;
    delete env.ALCOVE_RELAY_CERT_DIR;
    env.CREDENTIALS_DIRECTORY = credentials;
    const { port } = await startRegistrarWith(env);
    const response = await call(port, "PUT", "/exchanges/exchange-1", {
      token: REGISTRAR_TOKEN,
      body: keyBody(KEY_A),
    });
    expect(response.status, response.text).toBe(200);
  });
});

// The vector block under docs/spec/RELAY_CREDENTIALS.md's "The registrar
// request proof": a group of shared fields, then one group per request.
const protocolVectors = () => {
  const text = readFileSync(
    resolve(repo, "docs/spec/RELAY_CREDENTIALS.md"),
    "utf8",
  );
  const section = text.slice(text.indexOf("\n## The registrar request proof"));
  const open = section.indexOf("\n```text\n");
  const block = section.slice(open + 9, section.indexOf("\n```", open + 9));
  const [shared, ...requests] = block.split("\n\n").map((group) =>
    Object.fromEntries(
      group.split("\n").map((line) => {
        const match = /^([a-z0-9_]+) +=(?: (.*))?$/.exec(line);
        if (match === null) throw new Error(`unparsed vector line: ${line}`);
        return [match[1], match[2] ?? ""];
      }),
    ),
  );
  return { shared, requests };
};

describe("registrar.py proof verifier", () => {
  it("derives and checks RELAY_CREDENTIALS.md's vectors, and no other key's or request's proof", () => {
    const { shared, requests } = protocolVectors();
    expect(requests.map(({ method }) => method)).toEqual(["PUT", "DELETE"]);
    const result = python(
      `import json, sys
import registrar
shared, requests = json.loads(sys.argv[1]), json.loads(sys.argv[2])
key, exchange_id, ts = shared["relay_key"], shared["exchange_id"], int(shared["ts"])
out = {"proof_key": registrar.proof_key(key).hex(), "requests": []}
for request in requests:
    body = request["body"].encode("utf-8")
    scheme, _, parameters = request["authorization"].partition(" ")
    match = registrar.PROOF_PARAMETERS.fullmatch(parameters)
    proof = registrar.Proof(int(match.group(1)), match.group(2))
    other_method = "DELETE" if request["method"] == "PUT" else "PUT"
    out["requests"].append({
        "scheme": scheme,
        "body_sha256": registrar.hashlib.sha256(body).hexdigest(),
        "mac": registrar.proof_mac(key, request["method"], exchange_id, body, ts),
        "verifies": proof.made_under(key, request["method"], exchange_id, body),
        "under_other_key": proof.made_under("0" * 64, request["method"], exchange_id, body),
        "for_other_method": proof.made_under(key, other_method, exchange_id, body),
        "for_other_id": proof.made_under(key, request["method"], "exchange-2", body),
        "for_other_body": proof.made_under(key, request["method"], exchange_id, body + b" "),
    })
print(json.dumps(out))`,
      [JSON.stringify(shared), JSON.stringify(requests)],
      { PYTHONDONTWRITEBYTECODE: "1" },
    );
    expect(result.proof_key).toBe(shared.proof_key);
    for (const [i, request] of requests.entries()) {
      expect(result.requests[i]).toEqual({
        scheme: "Alcove-Relay-Proof",
        body_sha256: request.body_sha256,
        mac: request.mac,
        verifies: true,
        under_other_key: false,
        for_other_method: false,
        for_other_id: false,
        for_other_body: false,
      });
    }
  });
});

describe.skipIf(runningAsRoot)(
  "registrar.py enrollment and proofs",
  { timeout: 60000 },
  () => {
    it("enrolls under the token, accepts the same key again unchanged, and refuses another key", async () => {
      const host = fixtureHost();
      const { port, log } = await startRegistrar(host);
      const first = await enroll(port, "exchange-1", KEY_A, "30");
      expect(first.status, first.text).toBe(200);
      expect(JSON.parse(first.text).message).toContain(
        "registered exchange exchange-1",
      );
      const before = host.mapping();
      const same = await enroll(port, "exchange-1", KEY_A, "null");
      expect(same.status, same.text).toBe(200);
      expect(JSON.parse(same.text)).toMatchObject({
        maxAgeDays: 30,
        message: expect.stringContaining(
          "already enrolled with this key; nothing changed",
        ),
      });
      const other = await enroll(port, "exchange-1", KEY_B);
      expect(other.status).toBe(409);
      expect(JSON.parse(other.text).error).toContain(
        "already enrolled on this relay with another key",
      );
      expect(host.mapping()).toEqual(before);
      expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_A)].sort());
      await vi.waitFor(() =>
        expect(log.stderr).toMatch(
          /credential issuance: exchange=exchange-1 \S+ outcome=registered authority=relay-owner-token/,
        ),
      );
      for (const text of [first.text, same.text, other.text, log.stderr]) {
        expect(text).not.toMatch(HEX64);
      }
    });

    // docs/notes/webrtc-relay-deployment.md, What the relay host keeps,
    // states this line's format.
    it("journals one issuance line a registration, naming the exchange and the time and nothing about the caller", async () => {
      const host = fixtureHost();
      const { port, log } = await startRegistrar(host);
      const started = Date.now();
      const responses = [
        await enroll(port, "exchange-1", KEY_A),
        await enroll(port, "exchange-1", KEY_A),
        await proven(port, "PUT", "exchange-1", KEY_A, {
          body: keyBody(KEY_B),
        }),
        await proven(port, "PUT", "exchange-1", KEY_B, {
          body: keyBody(KEY_B),
        }),
      ];
      for (const response of responses) {
        expect(response.status, response.text).toBe(200);
      }
      const issuance = () =>
        log.stderr
          .split("\n")
          .filter((line) => line.startsWith("credential issuance:"));
      await vi.waitFor(() => expect(issuance()).toHaveLength(4));
      const lines = issuance();
      const shape =
        /^credential issuance: exchange=exchange-1 time=(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) outcome=(\w+) authority=([\w-]+)$/;
      expect(lines.map((line) => shape.exec(line)?.slice(2))).toEqual([
        ["registered", "relay-owner-token"],
        ["unchanged", "relay-owner-token"],
        ["replaced", "proof"],
        ["renewed", "proof"],
      ]);
      for (const line of lines) {
        const at = Date.parse(shape.exec(line)[1]);
        expect(at).toBeGreaterThanOrEqual(Math.floor(started / 1000) * 1000);
        expect(at).toBeLessThanOrEqual(Date.now());
      }
      // The whole journal, not only the issuance lines: the request lines
      // beside them name no caller either.
      expect(log.stderr).not.toContain("127.0.0.1");
      expect(log.stderr).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
      expect(log.stderr).not.toMatch(/\[?::1\]?|::ffff:/);
      expect(log.stderr).not.toMatch(HEX64);
      expect(log.stderr).not.toContain(REGISTRAR_TOKEN);
      expect(log.stderr).not.toContain("Alcove-Relay-Proof");
      // Revocation, refusals and connection errors write to the same journal.
      const revokedUnderToken = await call(
        port,
        "DELETE",
        "/exchanges/exchange-1",
        { token: REGISTRAR_TOKEN },
      );
      expect(revokedUnderToken.status, revokedUnderToken.text).toBe(200);
      expect((await enroll(port, "exchange-2", KEY_A)).status).toBe(200);
      const revokedUnderProof = await proven(
        port,
        "DELETE",
        "exchange-2",
        KEY_A,
      );
      expect(revokedUnderProof.status, revokedUnderProof.text).toBe(200);
      expect((await enroll(port, "exchange-3", KEY_A)).status).toBe(200);
      const badToken = await call(port, "POST", "/exchanges/exchange-4", {
        token: REGISTRAR_TOKEN.slice(1),
        body: keyBody(KEY_A),
      });
      expect(badToken.status).toBe(401);
      const wrongKey = await proven(port, "PUT", "exchange-3", KEY_B, {
        body: keyBody(KEY_C),
      });
      expect(wrongKey.status).toBe(409);
      await new Promise((resolveDone) => {
        const plain = netConnect({ host: "127.0.0.1", port }, () =>
          plain.write("GET /exchanges/exchange-3 HTTP/1.1\r\nHost: x\r\n\r\n"),
        );
        plain.on("error", () => {});
        plain.on("close", resolveDone);
        setTimeout(() => plain.destroy(), 1000);
      });
      await new Promise((resolveDone) => {
        const bare = netConnect({ host: "127.0.0.1", port }, () =>
          bare.destroy(),
        );
        bare.on("error", () => {});
        bare.on("close", resolveDone);
        setTimeout(() => bare.destroy(), 1000);
      });
      await new Promise((resolveDone) => {
        const truncated = connect(
          {
            host: "127.0.0.1",
            port,
            servername: "relay.example",
            ca: readFileSync(join(certDir, "fullchain.pem")),
          },
          () => {
            truncated.write(
              [
                "POST /exchanges/exchange-5 HTTP/1.1",
                "Host: relay.example",
                `Authorization: Bearer ${REGISTRAR_TOKEN}`,
                "Content-Length: 500",
                "",
                '{"key": "',
              ].join("\r\n"),
            );
            truncated.end();
          },
        );
        truncated.on("error", () => {});
        truncated.on("close", resolveDone);
        setTimeout(() => truncated.destroy(), 1000);
      });
      await vi.waitFor(() => {
        expect(issuance()).toHaveLength(8);
        expect(log.stderr).toContain("POST /exchanges/exchange-4 401");
        expect(log.stderr).toContain("PUT /exchanges/exchange-3 409");
      });
      expect(
        issuance().filter((line) => line.includes("outcome=revoked")),
      ).toHaveLength(2);
      expect(log.stderr).not.toMatch(
        /(?<![\d:])\d{1,3}(\.\d{1,3}){3}(?![\d:])/,
      );
      expect(log.stderr).not.toMatch(
        /(?<![\d:])(\p{AHex}{0,4}:){2,7}\p{AHex}{0,4}(?![\d:])(?<!\d\d:\d\d:\d\d)/u,
      );
      expect(log.stderr).not.toMatch(/::/);
      expect(log.stderr).not.toMatch(HEX64);
      expect(log.stderr).not.toContain(REGISTRAR_TOKEN);
      expect(log.stderr).not.toContain(REGISTRAR_TOKEN.slice(1));
      expect(log.stderr.toLowerCase()).not.toContain("alcove-relay-proof");
    });

    it("refuses to enroll under a proof", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      const response = await call(port, "POST", "/exchanges/exchange-1", {
        body: keyBody(KEY_A),
        headers: {
          Authorization: await relayRegistrarAuthorization({
            relayKey: KEY_A,
            method: "PUT",
            exchangeId: "exchange-1",
            body: keyBody(KEY_A),
            now: new Date(),
          }),
        },
      });
      expect(response.status).toBe(401);
      expect(JSON.parse(response.text).error).toContain(
        "enroll with Authorization: Bearer",
      );
      expect(host.mapping()).toEqual([]);
    });

    it("rotates and revokes under proofs alone, never the token", async () => {
      const host = fixtureHost();
      const { port, log } = await startRegistrar(host);
      await enroll(port, "exchange-1", KEY_A);
      const rotated = await proven(port, "PUT", "exchange-1", KEY_A, {
        body: keyBody(KEY_B, "7"),
      });
      expect(rotated.status, rotated.text).toBe(200);
      expect(JSON.parse(rotated.text)).toMatchObject({
        maxAgeDays: 7,
        message: expect.stringContaining("replacing its prior key"),
      });
      expect(host.mapping()).toMatchObject([{ key: KEY_B, days: 7 }]);
      expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_B)].sort());
      const revoked = await proven(port, "DELETE", "exchange-1", KEY_B);
      expect(revoked.status, revoked.text).toBe(200);
      expect(host.mapping()).toEqual([]);
      expect(host.rows()).toEqual([listed(KEY_LISTED)]);
      await vi.waitFor(() => {
        expect(log.stderr).toMatch(
          /credential issuance: exchange=exchange-1 \S+ outcome=replaced authority=proof/,
        );
        expect(log.stderr).toMatch(
          /credential issuance: exchange=exchange-1 time=\S+ outcome=revoked authority=proof\n/,
        );
      });
      expect(log.stderr).not.toMatch(HEX64);
    });

    it("refuses a proof under a key the exchange does not hold, and a forged one", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enroll(port, "exchange-1", KEY_A);
      const refusals = [
        await proven(port, "PUT", "exchange-1", KEY_C, {
          body: keyBody(KEY_B),
        }),
        await proven(port, "DELETE", "exchange-1", KEY_C),
        await call(port, "PUT", "/exchanges/exchange-1", {
          body: keyBody(KEY_B),
          headers: {
            Authorization: `Alcove-Relay-Proof ts=${nowSeconds()},mac=${"0".repeat(64)}`,
          },
        }),
      ];
      for (const refused of refusals) {
        expect(refused.status).toBe(409);
        expect(JSON.parse(refused.text).error).toBe(
          "the request's proof does not verify against the key exchange exchange-1 holds on this relay",
        );
      }
      expect(host.mapping().map(({ key }) => key)).toEqual([KEY_A]);
    });

    const enrollVerifyRun = async (port) => {
      const enrolled = await call(port, "POST", "/exchanges/alcove-verify-x", {
        token: REGISTRAR_TOKEN,
        body: keyBody(KEY_A),
        headers: { "Alcove-Relay-Verify-Run": "1" },
      });
      expect(enrolled.status, enrolled.text).toBe(200);
    };

    it("rotates a verify.sh id under a proof sent with the verify-run header", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enrollVerifyRun(port);
      const rotated = await proven(port, "PUT", "alcove-verify-x", KEY_A, {
        body: keyBody(KEY_B),
        headers: { "Alcove-Relay-Verify-Run": "1" },
      });
      expect(rotated.status, rotated.text).toBe(200);
      expect(host.mapping().map(({ key }) => key)).toEqual([KEY_B]);
    });

    it("refuses to rotate a verify.sh id under a proof sent without the verify-run header", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enrollVerifyRun(port);
      const refused = await proven(port, "PUT", "alcove-verify-x", KEY_A, {
        body: keyBody(KEY_B),
      });
      expect(refused.status).toBe(400);
      expect(JSON.parse(refused.text).error).toContain(
        "may not start with 'alcove-verify-'",
      );
      expect(host.mapping().map(({ key }) => key)).toEqual([KEY_A]);
    });

    it("refuses a proof signed for another request", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enroll(port, "exchange-1", KEY_A);
      const signedFor = async (method, exchangeId, body) =>
        relayRegistrarAuthorization({
          relayKey: KEY_A,
          method,
          exchangeId,
          body,
          now: new Date(),
        });
      const cases = [
        // A rotation's proof presented with another body.
        [
          "PUT",
          "exchange-1",
          keyBody(KEY_B, "30"),
          await signedFor("PUT", "exchange-1", keyBody(KEY_B, "null")),
        ],
        // A rotation's proof presented as a revocation.
        [
          "DELETE",
          "exchange-1",
          undefined,
          await signedFor("PUT", "exchange-1", ""),
        ],
      ];
      for (const [method, exchangeId, body, authorization] of cases) {
        const response = await call(port, method, `/exchanges/${exchangeId}`, {
          body,
          headers: { Authorization: authorization },
        });
        expect(response.status, `${method} ${exchangeId}`).toBe(409);
      }
      expect(host.mapping().map(({ key }) => key)).toEqual([KEY_A]);
    });

    it.each([
      ["305 s behind", -305],
      ["305 s ahead of", 305],
    ])(
      "refuses a proof %s the registrar's clock with 401 and its time",
      async (_, offsetSeconds) => {
        const host = fixtureHost();
        const { port } = await startRegistrar(host);
        await enroll(port, "exchange-1", KEY_A);
        const now = new Date(Date.now() + offsetSeconds * 1000);
        for (const response of [
          await proven(port, "PUT", "exchange-1", KEY_A, {
            body: keyBody(KEY_B),
            now,
          }),
          await proven(port, "DELETE", "exchange-1", KEY_A, { now }),
        ]) {
          expect(response.status).toBe(401);
          const answer = JSON.parse(response.text);
          expect(answer.error).toContain(
            "more than 300 s from the registrar's clock",
          );
          expect(Math.abs(answer.serverTime - nowSeconds())).toBeLessThan(30);
          expect(response.headers["www-authenticate"]).toContain(
            "Alcove-Relay-Proof",
          );
        }
        expect(host.mapping().map(({ key }) => key)).toEqual([KEY_A]);
      },
    );

    it("accepts a proof inside the window on either side", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enroll(port, "exchange-1", KEY_A);
      const behind = await proven(port, "PUT", "exchange-1", KEY_A, {
        body: keyBody(KEY_B),
        now: new Date(Date.now() - 280 * 1000),
      });
      expect(behind.status, behind.text).toBe(200);
      const ahead = await proven(port, "PUT", "exchange-1", KEY_B, {
        body: keyBody(KEY_C),
        now: new Date(Date.now() + 280 * 1000),
      });
      expect(ahead.status, ahead.text).toBe(200);
      expect(host.mapping().map(({ key }) => key)).toEqual([KEY_C]);
    });

    it.each([
      ["no mac", `Alcove-Relay-Proof ts=${1767225600}`],
      ["an uppercase mac", `Alcove-Relay-Proof ts=1,mac=${"A".repeat(64)}`],
      ["a leading-zero ts", `Alcove-Relay-Proof ts=01,mac=${"a".repeat(64)}`],
      [
        "a space after the comma",
        `Alcove-Relay-Proof ts=1, mac=${"a".repeat(64)}`,
      ],
      [
        "the token beside a proof",
        `Alcove-Relay-Proof ts=1,mac=${"a".repeat(64)},token=${REGISTRAR_TOKEN}`,
      ],
    ])("refuses a proof header with %s, 401", async (_, authorization) => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enroll(port, "exchange-1", KEY_A);
      const response = await call(port, "PUT", "/exchanges/exchange-1", {
        body: keyBody(KEY_B),
        headers: { Authorization: authorization },
      });
      expect(response.status).toBe(401);
      expect(JSON.parse(response.text).error).toContain(
        "send the proof as Authorization: Alcove-Relay-Proof",
      );
      expect(response.text).not.toContain(REGISTRAR_TOKEN);
      expect(host.mapping().map(({ key }) => key)).toEqual([KEY_A]);
    });

    it("matches the proof scheme without regard to case", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enroll(port, "exchange-1", KEY_A);
      const authorization = await relayRegistrarAuthorization({
        relayKey: KEY_A,
        method: "DELETE",
        exchangeId: "exchange-1",
        body: "",
        now: new Date(),
      });
      const response = await call(port, "DELETE", "/exchanges/exchange-1", {
        headers: {
          Authorization: authorization.replace(
            "Alcove-Relay-Proof",
            "alcove-relay-proof",
          ),
        },
      });
      expect(response.status, response.text).toBe(200);
    });

    it("refuses a proven write to an exchange not enrolled", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      for (const response of [
        await proven(port, "PUT", "exchange-1", KEY_A, {
          body: keyBody(KEY_A),
        }),
        await proven(port, "DELETE", "exchange-1", KEY_A),
      ]) {
        expect(response.status).toBe(409);
        expect(JSON.parse(response.text).error).toBe(
          "exchange-id exchange-1 is not enrolled on this relay; enroll it with the relay-owner token",
        );
      }
      expect(host.mapping()).toEqual([]);
    });

    it("renews the row when the second party registers the key its partner already did", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enroll(port, "exchange-1", KEY_A);
      // Both parties rotate from KEY_A to KEY_B and each registers KEY_B under
      // a proof made with KEY_A, the key it held.
      const first = await proven(port, "PUT", "exchange-1", KEY_A, {
        body: keyBody(KEY_B, "30"),
      });
      expect(first.status, first.text).toBe(200);
      host.stamp("exchange-1", 100);
      const second = await proven(port, "PUT", "exchange-1", KEY_A, {
        body: keyBody(KEY_B, "30"),
      });
      expect(second.status, second.text).toBe(200);
      expect(JSON.parse(second.text).message).toContain(
        "renewed exchange exchange-1",
      );
      const [row] = host.mapping();
      expect(row).toMatchObject({ key: KEY_B, days: 30 });
      expect(row.at).toBeGreaterThan(100);
      // A renewal under a proof made with the held key is the same write.
      const third = await proven(port, "PUT", "exchange-1", KEY_B, {
        body: keyBody(KEY_B, "30"),
      });
      expect(third.status, third.text).toBe(200);
    });

    it("refuses a rotation replayed after the key has moved on, and a replayed revocation", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enroll(port, "exchange-1", KEY_A);
      const body = keyBody(KEY_B);
      const captured = await relayRegistrarAuthorization({
        relayKey: KEY_A,
        method: "PUT",
        exchangeId: "exchange-1",
        body,
        now: new Date(),
      });
      const replay = () =>
        call(port, "PUT", "/exchanges/exchange-1", {
          body,
          headers: { Authorization: captured },
        });
      expect((await replay()).status).toBe(200);
      const onward = await proven(port, "PUT", "exchange-1", KEY_B, {
        body: keyBody(KEY_C),
      });
      expect(onward.status, onward.text).toBe(200);
      expect((await replay()).status).toBe(409);
      expect(host.mapping().map(({ key }) => key)).toEqual([KEY_C]);

      const revocation = await relayRegistrarAuthorization({
        relayKey: KEY_C,
        method: "DELETE",
        exchangeId: "exchange-1",
        body: "",
        now: new Date(),
      });
      const revoke = () =>
        call(port, "DELETE", "/exchanges/exchange-1", {
          headers: { Authorization: revocation },
        });
      expect((await revoke()).status).toBe(200);
      await enroll(port, "exchange-1", KEY_A);
      expect((await revoke()).status).toBe(409);
      expect(host.mapping().map(({ key }) => key)).toEqual([KEY_A]);
    });

    it("lets only one of two concurrent rotations proven under one key land", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enroll(port, "exchange-1", KEY_A);
      const racing = await Promise.all(
        [KEY_B, KEY_C].map((key) =>
          proven(port, "PUT", "exchange-1", KEY_A, { body: keyBody(key) }),
        ),
      );
      const statuses = racing.map(({ status }) => status);
      expect([...statuses].sort()).toEqual([200, 409]);
      const winner = statuses[0] === 200 ? KEY_B : KEY_C;
      expect(host.mapping().map(({ key }) => key)).toEqual([winner]);
      expect(host.rows()).toEqual([listed(KEY_LISTED), listed(winner)].sort());
    });

    it("hashes a proven revocation's body, so one signed empty is refused with a body", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enroll(port, "exchange-1", KEY_A);
      const withBody = await call(port, "DELETE", "/exchanges/exchange-1", {
        body: "{}",
        headers: {
          Authorization: await relayRegistrarAuthorization({
            relayKey: KEY_A,
            method: "DELETE",
            exchangeId: "exchange-1",
            body: "",
            now: new Date(),
          }),
        },
      });
      expect(withBody.status).toBe(409);
      const signedBody = await proven(port, "DELETE", "exchange-1", KEY_A, {
        body: "{}",
      });
      expect(signedBody.status, signedBody.text).toBe(200);
    });

    it("keeps the token's register and revoke as the operator's recovery route", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      await enroll(port, "exchange-1", KEY_A);
      const replaced = await call(port, "PUT", "/exchanges/exchange-1", {
        token: REGISTRAR_TOKEN,
        body: keyBody(KEY_B),
      });
      expect(replaced.status, replaced.text).toBe(200);
      expect(host.mapping().map(({ key }) => key)).toEqual([KEY_B]);
      const revoked = await call(port, "DELETE", "/exchanges/exchange-1", {
        token: REGISTRAR_TOKEN,
      });
      expect(revoked.status, revoked.text).toBe(200);
      expect(host.mapping()).toEqual([]);
    });
  },
);

// The CLI's registrar client, whose unit tests answer from a fake, sent to the
// real registrar. The client reaches it by address, as a configured
// relay_registrar.url does, and trusts the fixture certificate through the
// process's default CA list, since the client takes no CA of its own.
describe.skipIf(runningAsRoot)(
  "the CLI registrar client against registrar.py",
  { timeout: 60000 },
  () => {
    let defaultCertificates;

    beforeAll(() => {
      defaultCertificates = getCACertificates("default");
      setDefaultCACertificates([
        ...defaultCertificates,
        readFileSync(join(certDir, "fullchain.pem"), "utf8"),
      ]);
    });

    afterAll(() => {
      setDefaultCACertificates(defaultCertificates);
    });

    const sharedSecret = () => randomBytes(32).toString("base64url");

    it("enrolls, rotates under a proof, and is refused a rotation signed with the replaced key", async () => {
      const host = fixtureHost();
      const { port, log } = await startRegistrar(host);
      const registrar = {
        url: `https://127.0.0.1:${port}`,
        exchangeId: "exchange-1",
      };
      const enrolledSecret = sharedSecret();
      const rotatedSecret = sharedSecret();
      const enrolledKey = await deriveRelayKey(enrolledSecret);
      const rotatedKey = await deriveRelayKey(rotatedSecret);
      const noRetries = { retryDelaysMs: [] };

      const enrolled = await enrollRelayKey({
        registrar,
        sharedSecret: enrolledSecret,
        maxAgeDays: 30,
        ownerToken: REGISTRAR_TOKEN,
        replace: false,
      });
      expect(enrolled, log.stderr).toMatchObject({
        kind: "registered",
        maxAgeDays: 30,
        lapsesAt: expect.stringMatching(/Z$/),
      });
      expect(host.mapping()).toMatchObject([
        { id: "exchange-1", key: enrolledKey, days: 30 },
      ]);

      const rotated = await registerRelayKey(
        {
          registrar,
          signingSecret: enrolledSecret,
          registeredSecret: rotatedSecret,
          maxAgeDays: null,
        },
        noRetries,
      );
      expect(rotated, log.stderr).toEqual({
        kind: "registered",
        maxAgeDays: null,
        lapsesAt: null,
      });
      expect(host.mapping()).toMatchObject([
        { id: "exchange-1", key: rotatedKey, days: null },
      ]);
      expect(host.rows()).toEqual(
        [listed(KEY_LISTED), listed(rotatedKey)].sort(),
      );

      const stale = await registerRelayKey(
        {
          registrar,
          signingSecret: enrolledSecret,
          registeredSecret: sharedSecret(),
          maxAgeDays: 30,
        },
        noRetries,
      );
      expect(stale).toEqual({
        kind: "refused",
        status: 409,
        reason: `the request's proof does not verify against the key exchange ${REMOVED_EXCHANGE_ID_TEXT} holds on this relay`,
      });
      expect(host.mapping()).toMatchObject([
        { id: "exchange-1", key: rotatedKey, days: null },
      ]);
      expect(host.rows()).toEqual(
        [listed(KEY_LISTED), listed(rotatedKey)].sort(),
      );
    });
  },
);

// The CORS invariant: the registrar authenticates on the Authorization header
// alone, and no answer allows credentials, so a browser's ambient cookies or
// client certificate can never authenticate a cross-origin call.
describe("registrar.py CORS invariant", () => {
  it("reads only the Authorization header when authenticating, and no Cookie anywhere", () => {
    const reads = python(
      `import ast, json, sys
tree = ast.parse(open(sys.argv[1]).read())
constants = {
    target.id: node.value.value
    for node in tree.body
    if isinstance(node, ast.Assign) and isinstance(node.value, ast.Constant)
    for target in node.targets
    if isinstance(target, ast.Name)
}
def header_name(node):
    if isinstance(node, ast.Constant):
        return node.value
    if isinstance(node, ast.Name) and node.id in constants:
        return constants[node.id]
    return ast.dump(node)
reads = []
for function in ast.walk(tree):
    if not isinstance(function, ast.FunctionDef):
        continue
    for node in ast.walk(function):
        name = None
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "get":
            target = node.func.value
            if isinstance(target, ast.Attribute) and target.attr == "headers" and node.args:
                name = node.args[0]
        elif isinstance(node, ast.Subscript) and isinstance(node.value, ast.Attribute) and node.value.attr == "headers":
            name = node.slice.value if isinstance(node.slice, ast.Index) else node.slice
        elif isinstance(node, ast.Compare) and any(
            isinstance(c, ast.Attribute) and c.attr == "headers" for c in node.comparators
        ):
            name = node.left
        if name is not None:
            reads.append([function.name, header_name(name)])
print(json.dumps(reads))`,
      [join(relay, "registrar.py")],
    );
    expect(reads.filter(([fn]) => fn === "credential")).toEqual([
      ["credential", "Authorization"],
    ]);
    for (const [, header] of reads) {
      expect(typeof header === "string" && /^[A-Za-z-]+$/.test(header)).toBe(
        true,
      );
      expect(header.toLowerCase()).not.toBe("cookie");
    }
    expect(readFileSync(join(relay, "registrar.py"), "utf8")).not.toMatch(
      /allow-credentials/i,
    );
  });

  it.skipIf(runningAsRoot)(
    "sends Access-Control-Allow-Credentials on no answer",
    async () => {
      const host = fixtureHost();
      host.register("exchange-1", KEY_A);
      const { port } = await startRegistrar(host);
      await call(port, "OPTIONS", "/exchanges/exchange-1");
      await call(port, "PUT", "/exchanges/exchange-2", {
        token: REGISTRAR_TOKEN,
        body: keyBody(KEY_B),
      });
      await call(port, "PUT", "/exchanges/exchange-2", {
        token: REGISTRAR_TOKEN,
        body: "{",
      });
      await call(port, "DELETE", "/exchanges/exchange-9", {
        token: REGISTRAR_TOKEN,
      });
      await call(port, "DELETE", "/exchanges/exchange-1", {
        headers: { Origin: "https://elsewhere.example", Cookie: "a=b" },
      });
      await call(port, "GET", "/exchanges/exchange-1", {
        token: REGISTRAR_TOKEN,
      });
      await call(port, "DELETE", "/other", { token: REGISTRAR_TOKEN });
      await callRaw(port, ["PUT /x HTTP/1.1 junk\r\n\r\n"]);
      expect(seenHeaders.length).toBeGreaterThanOrEqual(8);
      expectNoCredentialsAllowed();
    },
  );
});

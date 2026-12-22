import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { connect as netConnect } from "node:net";
import { connect } from "node:tls";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  HEX64,
  KEY_A,
  KEY_B,
  KEY_C,
  KEY_LISTED,
  REGISTRAR_TOKEN,
  TOKENLESS_LIFETIME_SECONDS,
  call,
  certDir,
  enroll,
  fixtureHost,
  keyBody,
  listed,
  proven,
  python,
  rawRequest,
  readCounters,
  registrarEnv,
  registrars,
  relay,
  removeFixtureHosts,
  runningAsRoot,
  startOpenRegistrar,
  startRegistrar,
  useRegistrarFixtures,
} from "./lib/relayFixture.mjs";

// registrar.py's enrollment without a token, on a fixture host
// (lib/relayFixture.mjs): the fixed lapse, the rate limit, the cap on each
// client, the ceiling, and the address held for each row.

afterEach(removeFixtureHosts);
useRegistrarFixtures();

const TOKENLESS_MAX_AGE_REFUSAL =
  'an enrollment without a token sends "maxAgeDays": null; the registrar sets its lapse, which the answer\'s lapsesAt states';

// Prints the ids the registrar's in-memory record of which address enrolled
// each row holds, on stdout, after each change to it, and after a read that
// drops the lapsed rows.
const REPORT_ROW_CLIENTS = `import json
class ReportingRowClients(registrar.TokenlessRowClients):
    def report(self):
        print("row clients: " + json.dumps(sorted(self.rows)), flush=True)
    def held_by(self, *args):
        held = super().held_by(*args)
        self.report()
        return held
    def add(self, *args):
        super().add(*args)
        self.report()
    def forget(self, *args):
        super().forget(*args)
        self.report()
registrar.TokenlessRowClients = ReportingRowClients
`;

// The ids the record held after its last change, as REPORT_ROW_CLIENTS prints
// them.
const lastRowClients = (log) => {
  const reports = [...log.stdout.matchAll(/^row clients: (.*)$/gm)];
  return reports.length === 0 ? undefined : JSON.parse(reports.at(-1)[1]);
};

// Each state the record reported, in order.
const rowClientsReports = (log) =>
  [...log.stdout.matchAll(/^row clients: (.*)$/gm)].map(([, ids]) =>
    JSON.parse(ids),
  );

const enrollWithoutToken = (port, exchangeId, key, maxAgeDays = "null") =>
  call(port, "POST", `/exchanges/${exchangeId}`, {
    body: keyBody(key, maxAgeDays),
  });

// One request on the registrar's front port, as the 443 front makes it: the
// PROXY header `proxyHeader`, then TLS and the request on the same connection.
// Resolves with the answer, or with `{ closed: true }` when the registrar
// closes the connection without one.
const callThroughFront = (
  frontPort,
  proxyHeader,
  method,
  path,
  body = "",
  headers = {},
) =>
  new Promise((resolveResponse) => {
    const raw = netConnect({ host: "127.0.0.1", port: frontPort }, () => {
      raw.write(proxyHeader);
      const socket = connect(
        {
          socket: raw,
          servername: "relay.example",
          ca: readFileSync(join(certDir, "fullchain.pem")),
        },
        () =>
          socket.write(
            rawRequest(method, path, { Connection: "close", ...headers }, body),
          ),
      );
      let text = "";
      socket.on("data", (chunk) => {
        text += chunk;
      });
      socket.on("end", () => {
        const status = /^HTTP\/1\.1 (\d{3}) /.exec(text);
        if (status === null) {
          resolveResponse({ closed: true });
          return;
        }
        const [head, payload] = text.split("\r\n\r\n");
        const headers = Object.fromEntries(
          head
            .split("\r\n")
            .slice(1)
            .map((line) => [
              line.slice(0, line.indexOf(":")).toLowerCase(),
              line.slice(line.indexOf(":") + 1).trim(),
            ]),
        );
        resolveResponse({ status: Number(status[1]), headers, text: payload });
      });
      socket.on("error", () => resolveResponse({ closed: true }));
    });
    raw.on("error", () => resolveResponse({ closed: true }));
  });

// Writes `opening` to the registrar's front port and nothing after it, ending
// the connection when `endAfterWrite`. Resolves with the bytes the registrar
// sent before it closed the connection.
const openFrontConnection = (frontPort, opening, endAfterWrite) =>
  new Promise((resolveAnswer) => {
    const received = [];
    const raw = netConnect({ host: "127.0.0.1", port: frontPort }, () => {
      if (endAfterWrite) raw.end(opening);
      else raw.write(opening);
    });
    raw.on("data", (chunk) => received.push(chunk));
    raw.on("close", () => resolveAnswer(Buffer.concat(received)));
    raw.on("error", () => {});
  });

const proxyHeaderFor = (address) =>
  `PROXY TCP4 ${address} 127.0.0.1 40000 443\r\n`;

describe.skipIf(runningAsRoot)(
  "registrar.py enrollment without a token",
  { timeout: 60000 },
  () => {
    it("enrolls an id not yet held, lapsing at the time the registrar fixes, and counts it", async () => {
      const host = fixtureHost();
      const { port, log } = await startOpenRegistrar(host, {
        COUNTERS_WRITE_SECONDS: 0.2,
      });
      const before = Date.now();
      const response = await enrollWithoutToken(port, "exchange-1", KEY_A);
      expect(response.status, response.text).toBe(200);
      const body = JSON.parse(response.text);
      expect(body.maxAgeDays).toBeNull();
      const lapse = Date.parse(body.lapsesAt);
      expect(lapse).toBeGreaterThanOrEqual(
        Math.floor(before / 1000) * 1000 + TOKENLESS_LIFETIME_SECONDS * 1000,
      );
      expect(lapse).toBeLessThanOrEqual(
        Date.now() + TOKENLESS_LIFETIME_SECONDS * 1000,
      );
      expect(body.message).toContain("enrolled without a token");
      expect(host.mapping()).toMatchObject([
        { id: "exchange-1", key: KEY_A, days: 1 },
      ]);
      expect(host.rows()).toContain(listed(KEY_A));
      await vi.waitFor(() => {
        expect(log.stderr).toMatch(
          /credential issuance: exchange=exchange-1 time=\S+ outcome=registered authority=none\n/,
        );
        expect(readCounters(host)).toMatchObject({
          tokenless_enrollments: "1",
          rate_limit_refusals: "0",
        });
      });
      expect(readCounters(host).started).toMatch(
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/,
      );
      for (const text of [response.text, log.stderr]) {
        expect(text).not.toMatch(HEX64);
      }
    });

    it("refuses a lifetime the caller asks for, and writes nothing", async () => {
      const host = fixtureHost();
      const { port } = await startOpenRegistrar(host);
      const response = await enrollWithoutToken(port, "exchange-1", KEY_A, "1");
      expect(response.status).toBe(400);
      expect(JSON.parse(response.text).error).toBe(TOKENLESS_MAX_AGE_REFUSAL);
      expect(host.mapping()).toEqual([]);
      expect(host.rows()).toEqual([listed(KEY_LISTED)]);
    });

    it("keeps the fixed lapse through a renewal and a rotation under a proof, and the sweep revokes the row once it passes", async () => {
      const host = fixtureHost();
      const { port } = await startOpenRegistrar(host, {
        TOKENLESS_LIFETIME_SECONDS: 3,
      });
      const enrolled = await enrollWithoutToken(port, "exchange-1", KEY_A);
      expect(enrolled.status, enrolled.text).toBe(200);
      const { lapsesAt } = JSON.parse(enrolled.text);
      const renewal = await proven(port, "PUT", "exchange-1", KEY_A, {
        body: keyBody(KEY_A, "30"),
      });
      expect(renewal.status, renewal.text).toBe(200);
      expect(JSON.parse(renewal.text)).toMatchObject({
        maxAgeDays: null,
        lapsesAt,
      });
      const rotation = await proven(port, "PUT", "exchange-1", KEY_A, {
        body: keyBody(KEY_B, "null"),
      });
      expect(rotation.status, rotation.text).toBe(200);
      expect(JSON.parse(rotation.text)).toMatchObject({
        maxAgeDays: null,
        lapsesAt,
      });
      expect(host.mapping()).toMatchObject([{ id: "exchange-1", key: KEY_B }]);
      const kept = host.sweep();
      expect(kept.status, kept.stderr).toBe(0);
      expect(host.mapping()).toHaveLength(1);
      await new Promise((resolveWait) =>
        setTimeout(
          resolveWait,
          Math.max(0, Date.parse(lapsesAt) - Date.now()) + 1100,
        ),
      );
      const swept = host.sweep();
      expect(swept.status, swept.stderr).toBe(0);
      expect(swept.stdout).toContain("revoked exchange exchange-1");
      expect(host.mapping()).toEqual([]);
      expect(host.rows()).toEqual([listed(KEY_LISTED)]);
    });

    it("answers the held key again with the registration as held, and another key 409, leaving the row", async () => {
      const host = fixtureHost();
      const { port, log } = await startOpenRegistrar(host);
      const first = await enrollWithoutToken(port, "exchange-1", KEY_A);
      expect(first.status, first.text).toBe(200);
      const before = host.mapping();
      const again = await enrollWithoutToken(port, "exchange-1", KEY_A);
      expect(again.status, again.text).toBe(200);
      expect(JSON.parse(again.text)).toMatchObject({
        maxAgeDays: null,
        lapsesAt: JSON.parse(first.text).lapsesAt,
        message: expect.stringContaining("nothing changed"),
      });
      const other = await enrollWithoutToken(port, "exchange-1", KEY_B);
      expect(other.status).toBe(409);
      expect(JSON.parse(other.text).error).toContain(
        "already enrolled on this relay with another key",
      );
      expect(host.mapping()).toEqual(before);
      expect(host.rows()).toEqual([listed(KEY_LISTED), listed(KEY_A)].sort());

      const held = await enroll(port, "exchange-2", KEY_C, "30");
      expect(held.status, held.text).toBe(200);
      const squat = await enrollWithoutToken(port, "exchange-2", KEY_B);
      expect(squat.status).toBe(409);
      expect(host.mapping()).toMatchObject([
        { id: "exchange-1", key: KEY_A },
        { id: "exchange-2", key: KEY_C, days: 30 },
      ]);
      await vi.waitFor(() =>
        expect(log.stderr).toMatch(
          /credential issuance: exchange=exchange-1 time=\S+ outcome=unchanged authority=none\n/,
        ),
      );
    });

    it("answers 429 past the limit, writing nothing, and enrolls again once the window ends", async () => {
      const host = fixtureHost();
      const { port, log } = await startOpenRegistrar(host, {
        TOKENLESS_ENROLLMENTS_PER_WINDOW: 2,
        TOKENLESS_WINDOW_SECONDS: 2,
        COUNTERS_WRITE_SECONDS: 0.2,
      });
      const started = Date.now();
      for (const id of ["exchange-1", "exchange-2"]) {
        const response = await enrollWithoutToken(
          port,
          id,
          id === "exchange-1" ? KEY_A : KEY_B,
        );
        expect(response.status, response.text).toBe(200);
      }
      const refused = await enrollWithoutToken(port, "exchange-3", KEY_C);
      expect(refused.status).toBe(429);
      expect(Number(refused.headers["retry-after"])).toBeGreaterThanOrEqual(1);
      expect(Number(refused.headers["retry-after"])).toBeLessThanOrEqual(2);
      expect(refused.headers["access-control-expose-headers"]).toBe(
        "Retry-After",
      );
      expect(JSON.parse(refused.text).error).toMatch(
        /^this address has sent 2 enrollment requests without a token within 1 minutes; try again in [12] s$/,
      );
      expect(host.mapping().map(({ id }) => id)).toEqual([
        "exchange-1",
        "exchange-2",
      ]);
      await vi.waitFor(() =>
        expect(readCounters(host)).toMatchObject({
          tokenless_enrollments: "2",
          rate_limit_refusals: "1",
        }),
      );
      await new Promise((resolveWait) =>
        setTimeout(resolveWait, Math.max(0, started + 2100 - Date.now())),
      );
      const admitted = await enrollWithoutToken(port, "exchange-3", KEY_C);
      expect(admitted.status, admitted.text).toBe(200);
      expect(host.mapping().map(({ id }) => id)).toContain("exchange-3");
      expect(log.stderr).toMatch(/POST \/exchanges\/exchange-3 429\n/);
    });

    it("counts each request before reading it, so a malformed one costs one too", async () => {
      const host = fixtureHost();
      const { port } = await startOpenRegistrar(host, {
        TOKENLESS_ENROLLMENTS_PER_WINDOW: 1,
      });
      const malformed = await call(port, "POST", "/exchanges/exchange-1", {
        body: "{",
      });
      expect(malformed.status).toBe(400);
      const refused = await enrollWithoutToken(port, "exchange-1", KEY_A);
      expect(refused.status).toBe(429);
      expect(host.mapping()).toEqual([]);
    });

    it("takes the client's address from the front's PROXY header, not the loopback address it connects from", async () => {
      const host = fixtureHost();
      const { port, frontPort, log } = await startOpenRegistrar(host, {
        TOKENLESS_ENROLLMENTS_PER_WINDOW: 1,
      });
      expect(frontPort).toBeGreaterThan(0);
      const first = await callThroughFront(
        frontPort,
        proxyHeaderFor("203.0.113.7"),
        "POST",
        "/exchanges/exchange-1",
        keyBody(KEY_A),
      );
      expect(first.status, first.text).toBe(200);
      const second = await callThroughFront(
        frontPort,
        proxyHeaderFor("203.0.113.7"),
        "POST",
        "/exchanges/exchange-2",
        keyBody(KEY_B),
      );
      expect(second.status).toBe(429);
      const otherClient = await callThroughFront(
        frontPort,
        proxyHeaderFor("198.51.100.9"),
        "POST",
        "/exchanges/exchange-2",
        keyBody(KEY_B),
      );
      expect(otherClient.status, otherClient.text).toBe(200);
      const direct = await enrollWithoutToken(port, "exchange-3", KEY_C);
      expect(direct.status, direct.text).toBe(200);
      const directAgain = await enrollWithoutToken(
        port,
        "exchange-4",
        "b".repeat(64),
      );
      expect(directAgain.status).toBe(429);
      expect(host.mapping().map(({ id }) => id)).toEqual([
        "exchange-1",
        "exchange-2",
        "exchange-3",
      ]);
      expect(log.stderr).not.toContain("203.0.113.7");
      expect(log.stderr).not.toContain("198.51.100.9");
    });

    it("answers a token and a proof on the front's port as on its own", async () => {
      const host = fixtureHost();
      const { frontPort } = await startOpenRegistrar(host);
      const response = await new Promise((resolveResponse, reject) => {
        const raw = netConnect({ host: "127.0.0.1", port: frontPort }, () => {
          raw.write(proxyHeaderFor("203.0.113.7"));
          const socket = connect(
            {
              socket: raw,
              servername: "relay.example",
              ca: readFileSync(join(certDir, "fullchain.pem")),
            },
            () =>
              socket.write(
                rawRequest(
                  "PUT",
                  "/exchanges/exchange-1",
                  {
                    Connection: "close",
                    Authorization: `Bearer ${REGISTRAR_TOKEN}`,
                  },
                  keyBody(KEY_A, "30"),
                ),
              ),
          );
          let text = "";
          socket.on("data", (chunk) => {
            text += chunk;
          });
          socket.on("end", () => resolveResponse(text));
          socket.on("error", reject);
        });
        raw.on("error", reject);
      });
      expect(response).toMatch(/^HTTP\/1\.1 200 /);
      expect(host.mapping()).toMatchObject([
        { id: "exchange-1", key: KEY_A, days: 30 },
      ]);
    });

    it.each([
      ["no header", "POST /exchanges/exchange-1 HTTP/1.1\r\n"],
      ["a malformed header", "PROXY TCP4 not-an-address 127.0.0.1 1 2\r\n"],
      ["an address of the wrong family", "PROXY TCP4 ::1 ::1 1 2\r\n"],
      ["a header over 107 bytes", `PROXY TCP4 ${"1".repeat(120)}\r\n`],
      ["the UNKNOWN form", "PROXY UNKNOWN\r\n"],
      [
        "the UNKNOWN form with addresses",
        "PROXY UNKNOWN 127.0.0.1 127.0.0.1 1 2\r\n",
      ],
      ["non-ASCII bytes", "PROXY TCP4 éé 127.0.0.1 1 2\r\n"],
    ])(
      "closes a front connection starting with %s unanswered, and writes nothing",
      async (_, opening) => {
        const host = fixtureHost();
        const { frontPort, log } = await startOpenRegistrar(host);
        const answer = await callThroughFront(
          frontPort,
          opening,
          "POST",
          "/exchanges/exchange-1",
          keyBody(KEY_A),
        );
        expect(answer).toEqual({ closed: true });
        expect(host.mapping()).toEqual([]);
        await vi.waitFor(() =>
          expect(log.stderr).toContain("connection ended: "),
        );
        expect(log.stderr).not.toContain("not-an-address");
      },
    );

    it("closes a front connection whose header ends before its line does, and writes nothing", async () => {
      const host = fixtureHost();
      const { frontPort, log } = await startOpenRegistrar(host);
      const answer = await openFrontConnection(
        frontPort,
        "PROXY TCP4 203.0.113.7 127.0.0.1 4",
        true,
      );
      expect(answer.length).toBe(0);
      expect(host.mapping()).toEqual([]);
      await vi.waitFor(() =>
        expect(log.stderr).toContain(
          "connection ended: the connection closed before the 443 front's PROXY header ended",
        ),
      );
    });

    it("closes a front connection whose header never completes at the deadline, and writes nothing", async () => {
      const host = fixtureHost();
      const { frontPort, log } = await startOpenRegistrar(host, {
        REQUEST_DEADLINE_SECONDS: 0.5,
      });
      const started = Date.now();
      const answer = await openFrontConnection(
        frontPort,
        "PROXY TCP4 203.0.113.7 127.0.0.1 4",
        false,
      );
      expect(Date.now() - started).toBeGreaterThanOrEqual(400);
      expect(answer.length).toBe(0);
      expect(host.mapping()).toEqual([]);
      await vi.waitFor(() =>
        expect(log.stderr).toContain("connection ended: timed out"),
      );
    });

    // Opens a connection to the registrar's own port, or to the front's port
    // with the PROXY header the front sends first. With `requests` unset it
    // sends nothing more; otherwise it makes the TLS handshake and writes
    // them. Resolves with the answer's text and the milliseconds from the
    // connection's open to the registrar closing it.
    const timedConnection = (ports, listener, requests) =>
      new Promise((resolveClosed, reject) => {
        const started = Date.now();
        const received = [];
        const raw = netConnect(
          {
            host: "127.0.0.1",
            port: listener === "front" ? ports.frontPort : ports.port,
          },
          () => {
            if (listener === "front") raw.write(proxyHeaderFor("203.0.113.7"));
            if (requests === undefined) return;
            const socket = connect(
              {
                socket: raw,
                servername: "relay.example",
                ca: readFileSync(join(certDir, "fullchain.pem")),
              },
              () => socket.write(requests),
            );
            socket.on("data", (chunk) => received.push(chunk));
            socket.on("error", () => {});
          },
        );
        const bound = setTimeout(() => {
          raw.destroy();
          reject(new Error("the registrar did not close the connection"));
        }, 10_000);
        raw.on("close", () => {
          clearTimeout(bound);
          resolveClosed({
            text: Buffer.concat(received).toString(),
            closedAfter: Date.now() - started,
          });
        });
        raw.on("error", () => {});
      });

    it.each(["own", "front"])(
      "at its production bounds, closes a connection on its %s port that sends no request within the deadline, and one that sent requests after its first answer",
      async (listener) => {
        const host = fixtureHost();
        const ports = await startOpenRegistrar(host);
        const silent = await timedConnection(ports, listener);
        expect(silent.text).toBe("");
        expect(silent.closedAfter).toBeGreaterThanOrEqual(2500);
        expect(silent.closedAfter).toBeLessThan(8000);
        const request = [
          "DELETE /exchanges/exchange-1 HTTP/1.1",
          "Host: relay.example",
          "Connection: keep-alive",
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n");
        const answered = await timedConnection(
          ports,
          listener,
          request + request,
        );
        expect(
          [...answered.text.matchAll(/^HTTP\/1\.1 (\d{3})/gm)].map(
            (match) => match[1],
          ),
        ).toEqual(["401"]);
        expect(answered.text).toMatch(/^Connection: close\r$/im);
        expect(answered.closedAfter).toBeLessThan(2000);
      },
    );

    it("refuses an address past the number of addresses it tracks", async () => {
      const host = fixtureHost();
      const { frontPort } = await startOpenRegistrar(host, {
        MAX_TRACKED_ADDRESSES: 1,
      });
      const first = await callThroughFront(
        frontPort,
        proxyHeaderFor("203.0.113.7"),
        "POST",
        "/exchanges/exchange-1",
        keyBody(KEY_A),
      );
      expect(first.status, first.text).toBe(200);
      const second = await callThroughFront(
        frontPort,
        proxyHeaderFor("198.51.100.9"),
        "POST",
        "/exchanges/exchange-2",
        keyBody(KEY_B),
      );
      expect(second.status).toBe(429);
      expect(JSON.parse(second.text).error).toMatch(
        /^the registrar is answering enrollments without a token from as many addresses as it can; try again in \d+ s$/,
      );
    });

    it("answers a new id 503 at the ceiling, writing nothing, still answers the held key 200, and counts the refusal", async () => {
      const host = fixtureHost();
      const { port } = await startOpenRegistrar(
        host,
        { COUNTERS_WRITE_SECONDS: 0.2 },
        { ALCOVE_RELAY_REGISTRAR_TOKENLESS_CEILING: "2" },
      );
      for (const [id, key] of [
        ["exchange-1", KEY_A],
        ["exchange-2", KEY_B],
      ]) {
        const response = await enrollWithoutToken(port, id, key);
        expect(response.status, response.text).toBe(200);
      }
      const mappingAtCeiling = host.mapping();
      const rowsAtCeiling = host.rows();
      const refused = await enrollWithoutToken(port, "exchange-3", KEY_C);
      expect(refused.status).toBe(503);
      const wait = Number(refused.headers["retry-after"]);
      expect(wait).toBeGreaterThanOrEqual(1);
      expect(wait).toBeLessThanOrEqual(TOKENLESS_LIFETIME_SECONDS);
      expect(refused.headers["access-control-expose-headers"]).toBe(
        "Retry-After",
      );
      expect(JSON.parse(refused.text).error).toBe(
        `the relay holds as many exchanges enrolled without a token as it serves; try again in ${wait} s, or run the exchange without this relay`,
      );
      expect(host.mapping()).toEqual(mappingAtCeiling);
      expect(host.rows()).toEqual(rowsAtCeiling);

      const again = await enrollWithoutToken(port, "exchange-1", KEY_A);
      expect(again.status, again.text).toBe(200);
      expect(JSON.parse(again.text).message).toContain("nothing changed");
      const other = await enrollWithoutToken(port, "exchange-1", KEY_C);
      expect(other.status).toBe(409);

      const underToken = await enroll(port, "exchange-4", KEY_C, "30");
      expect(underToken.status, underToken.text).toBe(200);
      await vi.waitFor(() =>
        expect(readCounters(host)).toMatchObject({
          tokenless_enrollments: "2",
          rate_limit_refusals: "0",
          tokenless_ceiling_refusals: "1",
        }),
      );
    });

    it("admits a new id again once a row at the ceiling lapses, and once one is revoked", async () => {
      const host = fixtureHost();
      const { port } = await startOpenRegistrar(
        host,
        { TOKENLESS_LIFETIME_SECONDS: 3 },
        { ALCOVE_RELAY_REGISTRAR_TOKENLESS_CEILING: "1" },
      );
      const first = await enrollWithoutToken(port, "exchange-1", KEY_A);
      expect(first.status, first.text).toBe(200);
      const refused = await enrollWithoutToken(port, "exchange-2", KEY_B);
      expect(refused.status).toBe(503);
      expect(Number(refused.headers["retry-after"])).toBeLessThanOrEqual(3);
      await new Promise((resolveWait) =>
        setTimeout(
          resolveWait,
          Math.max(
            0,
            Date.parse(JSON.parse(first.text).lapsesAt) - Date.now(),
          ) + 1100,
        ),
      );
      const afterLapse = await enrollWithoutToken(port, "exchange-2", KEY_B);
      expect(afterLapse.status, afterLapse.text).toBe(200);
      expect(host.mapping().map(({ id }) => id)).toEqual([
        "exchange-1",
        "exchange-2",
      ]);

      const atCeiling = await enrollWithoutToken(port, "exchange-3", KEY_C);
      expect(atCeiling.status).toBe(503);
      const revoked = await call(port, "DELETE", "/exchanges/exchange-2", {
        token: REGISTRAR_TOKEN,
      });
      expect(revoked.status, revoked.text).toBe(200);
      const afterRevoke = await enrollWithoutToken(port, "exchange-3", KEY_C);
      expect(afterRevoke.status, afterRevoke.text).toBe(200);
    });

    it("answers 429 past the cap on one address's rows, writing nothing, still answers its held key 200, and counts the refusal", async () => {
      const host = fixtureHost();
      const { frontPort, log } = await startOpenRegistrar(host, {
        TOKENLESS_ROWS_PER_CLIENT: 2,
        COUNTERS_WRITE_SECONDS: 0.2,
      });
      const from = (address, id, key) =>
        callThroughFront(
          frontPort,
          proxyHeaderFor(address),
          "POST",
          `/exchanges/${id}`,
          keyBody(key),
        );
      for (const [id, key] of [
        ["exchange-1", KEY_A],
        ["exchange-2", KEY_B],
      ]) {
        const response = await from("203.0.113.7", id, key);
        expect(response.status, response.text).toBe(200);
      }
      const mappingAtCap = host.mapping();
      const rowsAtCap = host.rows();
      const refused = await from("203.0.113.7", "exchange-3", KEY_C);
      expect(refused.status).toBe(429);
      const wait = Number(refused.headers["retry-after"]);
      expect(wait).toBeGreaterThanOrEqual(1);
      expect(wait).toBeLessThanOrEqual(TOKENLESS_LIFETIME_SECONDS);
      expect(refused.headers["access-control-expose-headers"]).toBe(
        "Retry-After",
      );
      expect(JSON.parse(refused.text).error).toBe(
        `this address holds 2 exchanges enrolled without a token that have not lapsed; try again in ${wait} s, or run the exchange without this relay`,
      );
      expect(host.mapping()).toEqual(mappingAtCap);
      expect(host.rows()).toEqual(rowsAtCap);

      const again = await from("203.0.113.7", "exchange-1", KEY_A);
      expect(again.status, again.text).toBe(200);
      expect(JSON.parse(again.text).message).toContain("nothing changed");

      const otherClient = await from("198.51.100.9", "exchange-3", KEY_C);
      expect(otherClient.status, otherClient.text).toBe(200);
      expect(host.mapping().map(({ id }) => id)).toEqual([
        "exchange-1",
        "exchange-2",
        "exchange-3",
      ]);
      await vi.waitFor(() =>
        expect(readCounters(host)).toMatchObject({
          tokenless_enrollments: "3",
          rate_limit_refusals: "0",
          client_cap_refusals: "1",
          tokenless_ceiling_refusals: "0",
        }),
      );
      expect(log.stderr).not.toContain("203.0.113.7");
      expect(log.stderr).not.toContain("198.51.100.9");
    });

    it("derives the cap on one address's rows as 70 from the rate limit and the row lifetime", () => {
      const derived = python(
        `import json, registrar
print(json.dumps({
    "cap": registrar.TOKENLESS_ROWS_PER_CLIENT,
    "perWindow": registrar.TOKENLESS_ENROLLMENTS_PER_WINDOW,
    "window": registrar.TOKENLESS_WINDOW_SECONDS,
    "perExchange": registrar.TOKENLESS_ENROLLMENTS_PER_EXCHANGE,
    "lifetime": registrar.TOKENLESS_LIFETIME_SECONDS,
}))`,
      );
      expect(derived).toEqual({
        cap: 70,
        perWindow: 20,
        window: 600,
        perExchange: 2,
        lifetime: 4200,
      });
      expect(derived.cap).toBe(
        (derived.perWindow / derived.perExchange) *
          (derived.lifetime / derived.window),
      );
    });

    it("accepts the 70th row of one address and refuses the 71st", async () => {
      const host = fixtureHost();
      const { port } = await startOpenRegistrar(host, {
        TOKENLESS_ENROLLMENTS_PER_WINDOW: 1000,
      });
      const keyFor = (index) => index.toString(16).padStart(64, "0");
      for (let index = 1; index <= 70; index += 1) {
        const response = await enrollWithoutToken(
          port,
          `exchange-${index}`,
          keyFor(index),
        );
        expect(response.status, `row ${index}: ${response.text}`).toBe(200);
      }
      const refused = await enrollWithoutToken(port, "exchange-71", keyFor(71));
      expect(refused.status, refused.text).toBe(429);
      expect(JSON.parse(refused.text).error).toMatch(
        /^this address holds 70 exchanges enrolled without a token that have not lapsed;/,
      );
      expect(host.mapping()).toHaveLength(70);
    });

    it("frees a slot under an address's cap once one of its rows is revoked or lapses", async () => {
      const host = fixtureHost();
      const { port } = await startOpenRegistrar(host, {
        TOKENLESS_ROWS_PER_CLIENT: 1,
        TOKENLESS_LIFETIME_SECONDS: 3,
      });
      const first = await enrollWithoutToken(port, "exchange-1", KEY_A);
      expect(first.status, first.text).toBe(200);
      const atCap = await enrollWithoutToken(port, "exchange-2", KEY_B);
      expect(atCap.status).toBe(429);
      expect(Number(atCap.headers["retry-after"])).toBeLessThanOrEqual(3);
      const revoked = await proven(port, "DELETE", "exchange-1", KEY_A);
      expect(revoked.status, revoked.text).toBe(200);
      const afterRevoke = await enrollWithoutToken(port, "exchange-2", KEY_B);
      expect(afterRevoke.status, afterRevoke.text).toBe(200);

      const stillAtCap = await enrollWithoutToken(port, "exchange-3", KEY_C);
      expect(stillAtCap.status).toBe(429);
      await new Promise((resolveWait) =>
        setTimeout(
          resolveWait,
          Math.max(
            0,
            Date.parse(JSON.parse(afterRevoke.text).lapsesAt) - Date.now(),
          ) + 1100,
        ),
      );
      const afterLapse = await enrollWithoutToken(port, "exchange-3", KEY_C);
      expect(afterLapse.status, afterLapse.text).toBe(200);
    });

    it("holds which address enrolled a row in memory only: a revocation drops it, no file holds it, and a restart clears it", async () => {
      const host = fixtureHost();
      const address = "203.0.113.7";
      const bounds = { TOKENLESS_ROWS_PER_CLIENT: 1 };
      const from = (frontPort, id, key) =>
        callThroughFront(
          frontPort,
          proxyHeaderFor(address),
          "POST",
          `/exchanges/${id}`,
          keyBody(key),
        );
      const { port, frontPort, log } = await startOpenRegistrar(
        host,
        bounds,
        {},
        REPORT_ROW_CLIENTS,
      );
      const expectRecord = (log, ids) =>
        vi.waitFor(() => expect(lastRowClients(log)).toEqual(ids));

      const first = await from(frontPort, "exchange-1", KEY_A);
      expect(first.status, first.text).toBe(200);
      await expectRecord(log, ["exchange-1"]);
      const byToken = await call(port, "DELETE", "/exchanges/exchange-1", {
        token: REGISTRAR_TOKEN,
      });
      expect(byToken.status, byToken.text).toBe(200);
      await expectRecord(log, []);

      const second = await from(frontPort, "exchange-2", KEY_B);
      expect(second.status, second.text).toBe(200);
      await expectRecord(log, ["exchange-2"]);
      const byProof = await proven(port, "DELETE", "exchange-2", KEY_B);
      expect(byProof.status, byProof.text).toBe(200);
      await expectRecord(log, []);

      const third = await from(frontPort, "exchange-3", KEY_C);
      expect(third.status, third.text).toBe(200);
      await expectRecord(log, ["exchange-3"]);
      const atCap = await from(frontPort, "exchange-4", KEY_A);
      expect(atCap.status).toBe(429);

      const filesHolding = (text) =>
        readdirSync(host.root, { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name))
          .filter((path) => readFileSync(path).includes(text));
      expect(filesHolding(address)).toEqual([]);

      const running = registrars.pop();
      running.kill();
      await new Promise((resolveExit) => running.once("exit", resolveExit));
      const restarted = await startOpenRegistrar(
        host,
        bounds,
        {},
        REPORT_ROW_CLIENTS,
      );
      expect(host.mapping().map(({ id }) => id)).toEqual(["exchange-3"]);
      const afterRestart = await from(restarted.frontPort, "exchange-4", KEY_A);
      expect(afterRestart.status, afterRestart.text).toBe(200);
      await expectRecord(restarted.log, ["exchange-4"]);
      expect(host.mapping().map(({ id }) => id)).toEqual([
        "exchange-3",
        "exchange-4",
      ]);
    });

    it("keeps a lapsed row's held address until the next enrollment without a token, which drops it", async () => {
      const host = fixtureHost();
      const { frontPort, log } = await startOpenRegistrar(
        host,
        { TOKENLESS_LIFETIME_SECONDS: 2 },
        {},
        REPORT_ROW_CLIENTS,
      );
      const from = (address, id, key) =>
        callThroughFront(
          frontPort,
          proxyHeaderFor(address),
          "POST",
          `/exchanges/${id}`,
          keyBody(key),
        );
      const first = await from("203.0.113.7", "exchange-1", KEY_A);
      expect(first.status, first.text).toBe(200);
      await vi.waitFor(() =>
        expect(lastRowClients(log)).toEqual(["exchange-1"]),
      );
      await new Promise((resolveWait) =>
        setTimeout(
          resolveWait,
          Math.max(
            0,
            Date.parse(JSON.parse(first.text).lapsesAt) - Date.now(),
          ) + 1100,
        ),
      );
      expect(lastRowClients(log)).toEqual(["exchange-1"]);
      const reportsBefore = rowClientsReports(log).length;

      const second = await from("203.0.113.8", "exchange-2", KEY_B);
      expect(second.status, second.text).toBe(200);
      await vi.waitFor(() =>
        expect(rowClientsReports(log).slice(reportsBefore)).toEqual([
          [],
          ["exchange-2"],
        ]),
      );
    });

    // Enrolls a row that lapses first, and a younger row 2.5 s later (so it
    // lapses at least 2 s after the first, the lapse being whole seconds),
    // then waits until only the first has lapsed. Needs a lifetime of 4 s.
    const enrollLapsedAndYoungerRow = async (from, lapsedAddress) => {
      const lapsed = await from(lapsedAddress, "exchange-1", KEY_A);
      expect(lapsed.status, lapsed.text).toBe(200);
      await new Promise((resolveWait) => setTimeout(resolveWait, 2500));
      const younger = await from("203.0.113.7", "exchange-2", KEY_B);
      expect(younger.status, younger.text).toBe(200);
      await new Promise((resolveWait) =>
        setTimeout(
          resolveWait,
          Math.max(
            0,
            Date.parse(JSON.parse(lapsed.text).lapsesAt) - Date.now(),
          ) + 300,
        ),
      );
    };

    it("drops a lapsed row's held address at an enrollment that repeats a held key, which adds no row", async () => {
      const host = fixtureHost();
      const { frontPort, log } = await startOpenRegistrar(
        host,
        { TOKENLESS_LIFETIME_SECONDS: 4 },
        {},
        REPORT_ROW_CLIENTS,
      );
      const from = (address, id, key) =>
        callThroughFront(
          frontPort,
          proxyHeaderFor(address),
          "POST",
          `/exchanges/${id}`,
          keyBody(key),
        );
      await enrollLapsedAndYoungerRow(from, "203.0.113.8");
      await vi.waitFor(() =>
        expect(lastRowClients(log)).toEqual(["exchange-1", "exchange-2"]),
      );
      const reportsBefore = rowClientsReports(log).length;

      const repeated = await from("203.0.113.7", "exchange-2", KEY_B);
      expect(repeated.status, repeated.text).toBe(200);
      await vi.waitFor(() =>
        expect(rowClientsReports(log).slice(reportsBefore)).toEqual([
          ["exchange-2"],
        ]),
      );
    });

    it("drops a lapsed row's held address at an enrollment refused for the cap on each client", async () => {
      const host = fixtureHost();
      const { frontPort, log } = await startOpenRegistrar(
        host,
        { TOKENLESS_LIFETIME_SECONDS: 4, TOKENLESS_ROWS_PER_CLIENT: 1 },
        {},
        REPORT_ROW_CLIENTS,
      );
      const from = (address, id, key) =>
        callThroughFront(
          frontPort,
          proxyHeaderFor(address),
          "POST",
          `/exchanges/${id}`,
          keyBody(key),
        );
      await enrollLapsedAndYoungerRow(from, "203.0.113.8");
      await vi.waitFor(() =>
        expect(lastRowClients(log)).toEqual(["exchange-1", "exchange-2"]),
      );
      const reportsBefore = rowClientsReports(log).length;

      const refused = await from("203.0.113.7", "exchange-3", KEY_C);
      expect(refused.status, refused.text).toBe(429);
      await vi.waitFor(() =>
        expect(rowClientsReports(log).slice(reportsBefore)).toEqual([
          ["exchange-2"],
        ]),
      );
      expect(host.mapping().map(({ id }) => id)).toEqual([
        "exchange-1",
        "exchange-2",
      ]);
    });

    it("counts an IPv6 address under its /48 for the cap on rows", async () => {
      const host = fixtureHost();
      const { frontPort } = await startOpenRegistrar(host, {
        TOKENLESS_ROWS_PER_CLIENT: 1,
      });
      const from = (address, id, key) =>
        callThroughFront(
          frontPort,
          `PROXY TCP6 ${address} ::1 40000 443\r\n`,
          "POST",
          `/exchanges/${id}`,
          keyBody(key),
        );
      const first = await from("2001:db8:1:1::7", "exchange-1", KEY_A);
      expect(first.status, first.text).toBe(200);
      const sameSite = await from("2001:db8:1:2::7", "exchange-2", KEY_B);
      expect(sameSite.status).toBe(429);
      const otherSite = await from("2001:db8:2:1::7", "exchange-2", KEY_B);
      expect(otherSite.status, otherSite.text).toBe(200);
    });

    it("holds the ceiling across addresses each under its own cap", async () => {
      const host = fixtureHost();
      const { frontPort } = await startOpenRegistrar(
        host,
        { TOKENLESS_ROWS_PER_CLIENT: 2, COUNTERS_WRITE_SECONDS: 0.2 },
        { ALCOVE_RELAY_REGISTRAR_TOKENLESS_CEILING: "5" },
      );
      const statuses = [];
      for (let n = 0; n < 4; n += 1) {
        for (let m = 0; m < 2; m += 1) {
          const response = await callThroughFront(
            frontPort,
            proxyHeaderFor(`203.0.113.${n + 1}`),
            "POST",
            `/exchanges/exchange-${n}-${m}`,
            keyBody(`${n}${m}`.repeat(32)),
          );
          statuses.push(response.status);
        }
      }
      expect(statuses).toEqual([200, 200, 200, 200, 200, 503, 503, 503]);
      expect(host.mapping()).toHaveLength(5);
      await vi.waitFor(() =>
        expect(readCounters(host)).toMatchObject({
          tokenless_enrollments: "5",
          client_cap_refusals: "0",
          tokenless_ceiling_refusals: "3",
        }),
      );
    });

    it("refuses to start with a ceiling that is not a whole number of at least 1", () => {
      const host = fixtureHost();
      const result = spawnSync("python3", [join(relay, "registrar.py")], {
        encoding: "utf8",
        env: {
          ...registrarEnv(host),
          PYTHONPATH: relay,
          ALCOVE_RELAY_REGISTRAR_PORT: "0",
          ALCOVE_RELAY_REGISTRAR_TOKENLESS_CEILING: "0",
        },
        timeout: 10000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "ALCOVE_RELAY_REGISTRAR_TOKENLESS_CEILING is '0'; set it to a whole number of at least 1",
      );
    });

    it("enrolls an id under verify.sh's prefix without a token only from loopback, whatever the request's header", async () => {
      const host = fixtureHost();
      const { port, frontPort } = await startOpenRegistrar(host);
      const verifyRun = { "Alcove-Relay-Verify-Run": "1" };
      const refused = await callThroughFront(
        frontPort,
        proxyHeaderFor("203.0.113.7"),
        "POST",
        "/exchanges/alcove-verify-registrar",
        keyBody(KEY_A),
        verifyRun,
      );
      expect(refused.status).toBe(400);
      expect(JSON.parse(refused.text).error).toContain(
        "may not start with 'alcove-verify-'",
      );
      expect(host.mapping()).toEqual([]);
      expect(host.rows()).toEqual([listed(KEY_LISTED)]);

      const throughFront = await callThroughFront(
        frontPort,
        proxyHeaderFor("127.0.0.1"),
        "POST",
        "/exchanges/alcove-verify-registrar",
        keyBody(KEY_A),
        verifyRun,
      );
      expect(throughFront.status, throughFront.text).toBe(200);
      const direct = await call(port, "POST", "/exchanges/alcove-verify-a", {
        body: keyBody(KEY_B),
        headers: verifyRun,
      });
      expect(direct.status, direct.text).toBe(200);
      const withoutHeader = await enrollWithoutToken(
        port,
        "alcove-verify-b",
        KEY_C,
      );
      expect(withoutHeader.status).toBe(400);
      expect(host.mapping().map(({ id }) => id)).toEqual([
        "alcove-verify-a",
        "alcove-verify-registrar",
      ]);
    });

    it("counts the IPv6 addresses of one /64 as one client", () => {
      const keys = python(
        `import json, registrar
print(json.dumps([registrar.client_key(a) for a in ["2001:db8:1:2::5", "2001:db8:1:2:ffff::9", "2001:db8:1:3::5", "::ffff:203.0.113.7", "203.0.113.7"]]))`,
      );
      expect(keys).toEqual([
        "2001:db8:1:2::/64",
        "2001:db8:1:2::/64",
        "2001:db8:1:3::/64",
        "203.0.113.7",
        "203.0.113.7",
      ]);
    });

    it("refuses to start with a tokenless setting other than on or off", () => {
      const host = fixtureHost();
      const result = spawnSync("python3", [join(relay, "registrar.py")], {
        encoding: "utf8",
        env: {
          ...registrarEnv(host),
          PYTHONPATH: relay,
          ALCOVE_RELAY_REGISTRAR_PORT: "0",
          ALCOVE_RELAY_REGISTRAR_TOKENLESS_ENROLLMENT: "yes",
        },
        timeout: 10000,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "ALCOVE_RELAY_REGISTRAR_TOKENLESS_ENROLLMENT is 'yes'; set it to on or off",
      );
    });

    it("answers a POST with no credential 401 where enrollment without a token is off", async () => {
      const host = fixtureHost();
      const { port } = await startRegistrar(host);
      const response = await enrollWithoutToken(port, "exchange-1", KEY_A);
      expect(response.status).toBe(401);
      expect(host.mapping()).toEqual([]);
    });
  },
);

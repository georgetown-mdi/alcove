import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, expect, test, vi } from "vitest";

import { UsageError, ConnectionError } from "@alcove/errors/errors";
import { PROXY_VARIABLES } from "@alcove/testkit/connectProxy";
import { useEnvironmentProxy } from "@alcove/connection-settings/environmentProxy";
import type { ServerProvision } from "@alcove/connection-settings/connection";
import {
  DEFAULT_PROVISION_PORT,
  PROVISION_WAIT_LIMIT_MS,
  callProvisionEndpoint,
  provisionEndpointLabel,
  provisionRequest,
  serverProvisionOf,
} from "../../src/config/serverProvision.ts";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

const BEARER = "provision-bearer-0123";
const PATH = "/wake/path-token-4567";

const provision: ServerProvision = {
  host: "api.example.org",
  path: PATH,
  auth: { bearer: BEARER },
};

interface RecordedCall {
  url: string;
  init: RequestInit;
}

/** A fetch answering every call with `status`, recording what it was sent and
 * whether the body was read. */
function fakeFetch(status: number, body = "server-said-something-secret") {
  const calls: RecordedCall[] = [];
  const state = { bodyCancelled: false, bodyRead: false };
  const fetch = (async (input: URL | RequestInfo, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          state.bodyRead = true;
          controller.enqueue(new TextEncoder().encode(body));
          controller.close();
        },
        cancel() {
          state.bodyCancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const nullBody = status === 204 || (status >= 300 && status < 400);
    return new Response(nullBody ? null : stream, {
      status,
      headers:
        nullBody && status >= 300
          ? { location: "https://other.example.org/" }
          : {},
    });
  }) as typeof globalThis.fetch;
  return { fetch, calls, state };
}

/** Render a failure the way the CLI shows it, so an assertion over it covers
 * the whole cause chain. */
function rendered(err: unknown): string {
  return String(sanitizeErrorForDisplay(err));
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("expected a rejection");
}

// --- serverProvisionOf -------------------------------------------------------

test("serverProvisionOf reads the block on sftp and webrtc and none on filedrop", () => {
  expect(
    serverProvisionOf({
      channel: "sftp",
      server: { host: "h", provision },
    }),
  ).toBe(provision);
  expect(
    serverProvisionOf({
      channel: "webrtc",
      role: "acceptor",
      server: { host: "h", provision },
    }),
  ).toBe(provision);
  expect(
    serverProvisionOf({ channel: "sftp", server: { host: "h" } }),
  ).toBeUndefined();
  expect(
    serverProvisionOf({ channel: "filedrop", path: "/drop" }),
  ).toBeUndefined();
});

// --- provisionRequest --------------------------------------------------------

test("provisionRequest composes a POST to https host:443/path with a bearer header", () => {
  const { url, init } = provisionRequest(provision);
  expect(url.href).toBe(`https://api.example.org${PATH}`);
  expect(url.port).toBe("");
  expect(DEFAULT_PROVISION_PORT).toBe(443);
  expect(init.method).toBe("POST");
  expect(init.redirect).toBe("manual");
  expect(init.body).toBeUndefined();
  expect(init.headers.get("accept")).toBe("application/json");
  expect(init.headers.get("authorization")).toBe(`Bearer ${BEARER}`);
});

test("provisionRequest takes a stated port, defaults the path to /, and prefixes a bare one", () => {
  expect(
    provisionRequest({ host: "api.example.org", port: 8443 }).url.href,
  ).toBe("https://api.example.org:8443/");
  expect(
    provisionRequest({ host: "api.example.org", path: "start" }).url.href,
  ).toBe("https://api.example.org/start");
  expect(provisionRequest({ host: "::1", port: 9000 }).url.href).toBe(
    "https://[::1]:9000/",
  );
});

test("provisionRequest keeps a query string in the path", () => {
  expect(
    provisionRequest({ host: "api.example.org", path: "/start?id=7" }).url.href,
  ).toBe("https://api.example.org/start?id=7");
});

test("provisionRequest sends HTTP Basic credentials as UTF-8 base64", () => {
  const { init } = provisionRequest({
    host: "api.example.org",
    auth: { username: "user", password: "päss" },
  });
  const header = init.headers.get("authorization") ?? "";
  expect(header.startsWith("Basic ")).toBe(true);
  expect(Buffer.from(header.slice(6), "base64").toString("utf8")).toBe(
    "user:päss",
  );
});

test("provisionRequest sends no authorization header without auth", () => {
  const { init } = provisionRequest({ host: "api.example.org" });
  expect(init.headers.has("authorization")).toBe(false);
});

/** The refusal `provisionRequest` raises for `host`, which must throw. */
function hostRefusal(host: string): Error {
  try {
    provisionRequest({ host });
  } catch (err) {
    return err as Error;
  }
  throw new Error(`provisionRequest accepted ${JSON.stringify(host)}`);
}

test.each([
  ["a path segment", "api.example.org/other"],
  ["userinfo", "user@other.example.org"],
  ["a query", "api.example.org?x"],
  ["a fragment", "api.example.org#x"],
  ["a port", "api.example.org:8080"],
  ["a space", "api example.org"],
  ["a tab", "api.example.org\tother.example.org"],
  ["a carriage return", "api.example.org\rother.example.org"],
  ["a line feed", "api.example.org\nother.example.org"],
  ["an underscore", "api_host.example.org"],
  ["a non-ASCII letter", "münchen.example.org"],
  ["a percent-escape", "api%2eexample.org"],
  ["a bracketed IPv6 address", "[2001:db8::1]"],
  ["a leading-hyphen label", "-bad.example.org"],
  ["consecutive dots", "a..b"],
  ["only dots", ".."],
  ["a bare colon", ":"],
])(
  "provisionRequest refuses a host holding %s, naming the field",
  (_, host) => {
    const refusal = hostRefusal(host);
    expect(refusal).toBeInstanceOf(UsageError);
    expect(refusal.message).toContain(
      "connection.server.provision.host holds a character a host name cannot contain",
    );
    expect(refusal.message).not.toContain(host);
  },
);

test.each([
  ["a hexadecimal IPv4 address", "0x7f.1"],
  ["a shortened IPv4 address", "127.1"],
  ["an IPv6 address with a zero run written out", "0:0::1"],
  ["an IPv4-mapped IPv6 address in dotted form", "::ffff:127.0.0.1"],
])(
  "provisionRequest refuses %s the URL parser would rewrite, naming the field",
  (_, host) => {
    const refusal = hostRefusal(host);
    expect(refusal).toBeInstanceOf(UsageError);
    expect(refusal.message).toContain(
      "connection.server.provision.host is not in the form the request would use",
    );
    expect(refusal.message).not.toContain(host);
  },
);

test.each([
  ["a mixed-case name", "API.Example.org", "api.example.org"],
  [
    "an internationalized name in its xn-- form",
    "xn--mnchen-3ya.de",
    "xn--mnchen-3ya.de",
  ],
  ["an IPv4 address", "127.0.0.1", "127.0.0.1"],
  ["a hyphenated label", "sftp-1.example.org", "sftp-1.example.org"],
  ["a dotted-quad IPv4 address", "192.0.2.7", "192.0.2.7"],
  ["a bare IPv6 address", "::1", "[::1]"],
  [
    "a bare IPv6 address with a run of hex groups",
    "2001:db8::1",
    "[2001:db8::1]",
  ],
])("provisionRequest sends to %s as written", (_, host, hostname) => {
  expect(provisionRequest({ host }).url.hostname).toBe(hostname);
});

test("provisionRequest keeps a protocol-relative-looking path on the configured host", () => {
  const { url } = provisionRequest({
    host: "api.example.org",
    path: "//other.example.org/x",
  });
  expect(url.host).toBe("api.example.org");
});

test.each([
  ["a line break", "tok\nen-secret"],
  ["a carriage return", "tok\ren-secret"],
  ["a space", "tok en-secret"],
  ["a non-ASCII character", "tokén-secret"],
  ["nothing", ""],
])(
  "provisionRequest refuses a bearer holding %s, naming the field only",
  (_, bearer) => {
    let err: unknown;
    try {
      provisionRequest({ host: "api.example.org", auth: { bearer } });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(UsageError);
    expect((err as Error).message).toContain(
      "connection.server.provision.auth.bearer",
    );
    expect(rendered(err)).not.toContain("secret");
  },
);

test("provisionRequest refuses a Basic username holding a colon", () => {
  expect(() =>
    provisionRequest({
      host: "api.example.org",
      auth: { username: "a:b", password: "pw-secret" },
    }),
  ).toThrow("connection.server.provision.auth.username holds a colon");
});

// --- callProvisionEndpoint: classification ----------------------------------

test.each([200, 201, 202, 204])(
  "an HTTP %s answer resolves, sending one POST",
  async (status) => {
    const { fetch, calls } = fakeFetch(status);
    await expect(
      callProvisionEndpoint(provision, { fetch }),
    ).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`https://api.example.org${PATH}`);
    expect(calls[0].init.method).toBe("POST");
    expect(calls[0].init.redirect).toBe("manual");
    expect(calls[0].init.signal).toBeInstanceOf(AbortSignal);
  },
);

test.each([
  [
    401,
    UsageError,
    "refused the credentials in connection.server.provision.auth (HTTP 401)",
  ],
  [
    403,
    UsageError,
    "refused the credentials in connection.server.provision.auth (HTTP 403)",
  ],
  [404, UsageError, "refused the request (HTTP 404)"],
  [400, UsageError, "refused the request (HTTP 400)"],
  [301, UsageError, "answered with a redirect (HTTP 301)"],
  [302, UsageError, "answered with a redirect (HTTP 302)"],
  [307, UsageError, "answered with a redirect (HTTP 307)"],
  [500, ConnectionError, "could not start the server (HTTP 500)"],
  [501, ConnectionError, "could not start the server (HTTP 501)"],
])(
  "an HTTP %s answer rejects with %o after one ask",
  async (status, errorClass, fragment) => {
    const { fetch, calls, state } = fakeFetch(status);
    const err = await caught(callProvisionEndpoint(provision, { fetch }));
    expect(calls).toHaveLength(1);
    expect(err).toBeInstanceOf(errorClass);
    if (err instanceof ConnectionError) expect(err.kind).toBe("transport");
    expect((err as Error).message).toContain(
      "the provisioning endpoint at api.example.org:443",
    );
    expect((err as Error).message).toContain(fragment);
    expect(state.bodyRead).toBe(false);
    const shown = rendered(err);
    expect(shown).not.toContain(BEARER);
    expect(shown).not.toContain("path-token");
    expect(shown).not.toContain("server-said-something-secret");
  },
);

test("the response body is cancelled unread on success", async () => {
  const { fetch, state } = fakeFetch(200);
  await callProvisionEndpoint(provision, { fetch });
  expect(state.bodyRead).toBe(false);
  expect(state.bodyCancelled).toBe(true);
});

test("a fetch that rejects is a transport failure naming the endpoint, the cause kept", async () => {
  const networkFailure = new TypeError("fetch failed", {
    cause: new Error("getaddrinfo ENOTFOUND api.example.org"),
  });
  const fetch = (async () => {
    throw networkFailure;
  }) as typeof globalThis.fetch;
  const err = await caught(callProvisionEndpoint(provision, { fetch }));
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("transport");
  expect((err as Error).message).toContain(
    "could not reach the provisioning endpoint at api.example.org:443",
  );
  expect((err as Error).cause).toBe(networkFailure);
  expect(rendered(err)).not.toContain("path-token");
});

// --- callProvisionEndpoint: asking again --------------------------------------

const MINUTE_MS = 60_000;

/** A clock only pauses and the fake endpoint move, and the asks it saw. */
function fakeWait() {
  const clock = { ms: 0 };
  const asks: RecordedCall[] = [];
  const met: string[] = [];
  /** Each ask takes what `answer` adds to the clock. */
  const options = (answer: (ask: number) => Response | Error) => ({
    fetch: (async (input: URL | RequestInfo, init?: RequestInit) => {
      asks.push({ url: String(input), init: init ?? {} });
      const outcome = answer(asks.length);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    }) as typeof globalThis.fetch,
    now: () => clock.ms,
    sleep: async (ms: number) => {
      clock.ms += ms;
    },
    onAskAgain: (what: string) => {
      met.push(what);
    },
  });
  return { clock, asks, met, options };
}

function answered(status: number): Response {
  return new Response(null, { status });
}

/** The rejection `fetch` raises, its cause holding `code`. */
function rejectedWith(code: string): Error {
  return new TypeError("fetch failed", {
    cause: Object.assign(new Error(code), { code }),
  });
}

test.each([
  ["a service that answers 503 at once", 0, 503],
  ["a gateway that gives up after 30 seconds", 30_000, 504],
  ["a gateway that gives up after 100 seconds", 100_000, 524],
])(
  "a server that takes 10 minutes is waited for behind %s",
  async (_, heldMs, status) => {
    const { clock, asks, met, options } = fakeWait();
    const upAt = 10 * MINUTE_MS;
    await callProvisionEndpoint(
      provision,
      options(() => {
        if (clock.ms + heldMs >= upAt) {
          clock.ms = Math.max(clock.ms, upAt);
          return answered(200);
        }
        clock.ms += heldMs;
        return answered(status);
      }),
    );
    expect(clock.ms).toBeGreaterThanOrEqual(upAt);
    expect(clock.ms).toBeLessThanOrEqual(PROVISION_WAIT_LIMIT_MS);
    expect(met).toHaveLength(asks.length - 1);
    expect(new Set(met)).toEqual(new Set([`HTTP ${status}`]));
  },
);

test("every ask is the same request", async () => {
  const { asks, options } = fakeWait();
  await callProvisionEndpoint(
    provision,
    options((ask) => answered(ask < 3 ? 503 : 200)),
  );
  expect(asks).toHaveLength(3);
  for (const { url, init } of asks) {
    expect(url).toBe(`https://api.example.org${PATH}`);
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("manual");
    expect(init.body).toBeUndefined();
    expect([...new Headers(init.headers)]).toEqual([
      ["accept", "application/json"],
      ["authorization", `Bearer ${BEARER}`],
    ]);
  }
});

test.each([
  ["HTTP 408", () => answered(408)],
  ["HTTP 429", () => answered(429)],
  ["HTTP 502", () => answered(502)],
  ["HTTP 503", () => answered(503)],
  ["HTTP 504", () => answered(504)],
  ["HTTP 524", () => answered(524)],
  ["connection closed before an answer", () => rejectedWith("ECONNRESET")],
  ["connection closed before an answer", () => rejectedWith("EPIPE")],
  ["connection closed before an answer", () => rejectedWith("UND_ERR_SOCKET")],
  ["no answer", () => new DOMException("timed out", "TimeoutError")],
])("an ask that meets %s is sent again", async (what, outcome) => {
  const { asks, met, options } = fakeWait();
  await callProvisionEndpoint(
    provision,
    options((ask) => (ask === 1 ? outcome() : answered(200))),
  );
  expect(asks).toHaveLength(2);
  expect(met).toEqual([what]);
});

test.each([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
])(
  "a request that gets no connection (%s) ends the first ask and is waited out later",
  async (code) => {
    const first = fakeWait();
    const err = await caught(
      callProvisionEndpoint(
        provision,
        first.options(() => rejectedWith(code)),
      ),
    );
    expect(err).toBeInstanceOf(ConnectionError);
    expect((err as Error).message).toContain("could not reach");
    expect(first.asks).toHaveLength(1);

    const later = fakeWait();
    await callProvisionEndpoint(
      provision,
      later.options((ask) =>
        ask === 1
          ? answered(503)
          : ask === 2
            ? rejectedWith(code)
            : answered(200),
      ),
    );
    expect(later.met).toEqual(["HTTP 503", "no connection"]);
  },
);

test("a connection refused at every address of a host is waited out on a later ask", async () => {
  const { met, options } = fakeWait();
  await callProvisionEndpoint(
    provision,
    options((ask) =>
      ask === 2
        ? new TypeError("fetch failed", {
            cause: new AggregateError([{ code: "EHOSTUNREACH" }], "failed"),
          })
        : answered(ask === 1 ? 503 : 200),
    ),
  );
  expect(met).toEqual(["HTTP 503", "no connection"]);
});

test.each([
  ["a refused credential", () => answered(401), UsageError],
  ["a refused request", () => answered(404), UsageError],
  ["a redirect", () => answered(302), UsageError],
  ["a server error", () => answered(500), ConnectionError],
  [
    "a TLS failure",
    () => rejectedWith("ERR_TLS_CERT_ALTNAME_INVALID"),
    ConnectionError,
  ],
])("%s on a later ask ends the run at once", async (_, outcome, errorClass) => {
  const { asks, options } = fakeWait();
  const err = await caught(
    callProvisionEndpoint(
      provision,
      options((ask) => (ask === 1 ? answered(503) : outcome())),
    ),
  );
  expect(err).toBeInstanceOf(errorClass);
  expect(asks).toHaveLength(2);
});

test("a server that never comes up ends the run within the limit, saying what to do", async () => {
  const { clock, asks, options } = fakeWait();
  const err = await caught(
    callProvisionEndpoint(
      provision,
      options(() => answered(503)),
    ),
  );
  expect(clock.ms).toBeGreaterThan(10 * MINUTE_MS);
  expect(clock.ms).toBeLessThanOrEqual(PROVISION_WAIT_LIMIT_MS);
  expect(asks.length).toBeGreaterThan(1);
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("transport");
  expect((err as Error).message).toBe(
    "the provisioning endpoint at api.example.org:443 did not say within " +
      "11 minutes that the server is up (last call: HTTP 503). Check that the " +
      "server is starting and that the service answers once it is up, then " +
      "run the command again.",
  );
  const shown = rendered(err);
  expect(shown).not.toContain("path-token");
  expect(shown).not.toContain(BEARER);
});

test("a pause that outlasts the limit leaves one last ask", async () => {
  const { asks, options } = fakeWait();
  let ms = 0;
  await callProvisionEndpoint(provision, {
    ...options((ask) => answered(ask === 1 ? 503 : 200)),
    now: () => ms,
    sleep: async () => {
      ms = 2 * PROVISION_WAIT_LIMIT_MS;
    },
  });
  expect(asks).toHaveLength(2);
});

test("provisionEndpointLabel names host and port, never the path", () => {
  expect(provisionEndpointLabel(provision)).toBe(
    "the provisioning endpoint at api.example.org:443",
  );
  expect(provisionEndpointLabel({ host: "::1", port: 8080 })).toBe(
    "the provisioning endpoint at [::1]:8080",
  );
});

// --- real fetch against a loopback server -----------------------------------
// The request always goes to https; these route the composed request to a
// plain-http loopback server by rewriting the scheme and authority only, so the
// options the real fetch receives (redirect, signal, headers) are the ones
// callProvisionEndpoint composed.

const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        }),
    ),
  );
});

async function listen(handler: http.RequestListener): Promise<number> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

function loopbackFetch(port: number): typeof globalThis.fetch {
  return ((input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    url.protocol = "http:";
    url.host = `127.0.0.1:${port}`;
    return globalThis.fetch(url, init);
  }) as typeof globalThis.fetch;
}

test("real fetch: a redirect is not followed and the credential never reaches its target", async () => {
  const targetRequests: http.IncomingHttpHeaders[] = [];
  const targetPort = await listen((req, res) => {
    targetRequests.push(req.headers);
    res.writeHead(200).end();
  });
  const received: { method?: string; headers?: http.IncomingHttpHeaders }[] =
    [];
  const port = await listen((req, res) => {
    received.push({ method: req.method, headers: req.headers });
    res
      .writeHead(302, { location: `http://127.0.0.1:${targetPort}/stolen` })
      .end();
  });
  const err = await caught(
    callProvisionEndpoint(provision, { fetch: loopbackFetch(port) }),
  );
  expect(err).toBeInstanceOf(UsageError);
  expect((err as Error).message).toContain(
    "answered with a redirect (HTTP 302)",
  );
  expect(received).toHaveLength(1);
  expect(received[0].method).toBe("POST");
  expect(received[0].headers?.authorization).toBe(`Bearer ${BEARER}`);
  expect(targetRequests).toHaveLength(0);
});

test("real fetch: a 2xx answer resolves", async () => {
  const port = await listen((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  await expect(
    callProvisionEndpoint(provision, { fetch: loopbackFetch(port) }),
  ).resolves.toBeUndefined();
});

test("real fetch: an endpoint that never answers is asked again, then is a transport failure", async () => {
  let asks = 0;
  const port = await listen(() => {
    // Hold the request open: no answer is ever written.
    asks += 1;
  });
  const err = await caught(
    callProvisionEndpoint(provision, {
      fetch: loopbackFetch(port),
      limitMs: 1000,
      requestTimeoutMs: 200,
      pauseMs: 10,
    }),
  );
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("transport");
  expect((err as Error).message).toContain(
    "did not say within 1 second that the server is up (last call: no answer)",
  );
  expect(asks).toBeGreaterThan(1);
});

test.each([
  ["closed", (socket: Socket) => socket.destroy()],
  ["reset", (socket: Socket) => socket.resetAndDestroy()],
])(
  "real fetch: a connection %s before an answer is asked again",
  async (_, cut) => {
    let asks = 0;
    const port = await listen((req, res) => {
      asks += 1;
      if (asks === 1) cut(req.socket);
      else res.writeHead(200).end();
    });
    await callProvisionEndpoint(provision, {
      fetch: loopbackFetch(port),
      pauseMs: 10,
    });
    expect(asks).toBe(2);
  },
);

test.each(["502", "503", "504", "closed"])(
  "real fetch: a proxy that answers CONNECT with %s ends the first ask and is waited out later",
  async (answer) => {
    const proxy = http.createServer();
    servers.push(proxy);
    let tunnels = 0;
    proxy.on("connect", (_request, socket) => {
      tunnels += 1;
      if (answer === "closed") socket.destroy();
      else socket.end(`HTTP/1.1 ${answer} Refused\r\n\r\n`);
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    for (const name of PROXY_VARIABLES) vi.stubEnv(name, undefined);
    const { port } = proxy.address() as AddressInfo;
    vi.stubEnv("HTTPS_PROXY", `http://127.0.0.1:${port}`);
    const undoProxy = useEnvironmentProxy();
    try {
      const err = await caught(
        callProvisionEndpoint(provision, { pauseMs: 1 }),
      );
      expect(err).toBeInstanceOf(ConnectionError);
      expect((err as Error).message).toContain("could not reach");
      expect(tunnels).toBe(1);

      let asks = 0;
      const met: string[] = [];
      await callProvisionEndpoint(provision, {
        fetch: (async (input: URL | RequestInfo, init?: RequestInit) => {
          asks += 1;
          if (asks === 2) return globalThis.fetch(input, init);
          return answered(asks === 1 ? 503 : 200);
        }) as typeof globalThis.fetch,
        pauseMs: 1,
        onAskAgain: (what) => {
          met.push(what);
        },
      });
      expect(met).toEqual(["HTTP 503", "no connection"]);
      expect(tunnels).toBe(2);
    } finally {
      undoProxy();
      vi.unstubAllEnvs();
    }
  },
);

test("real fetch: a malformed answer ends the run after one ask", async () => {
  let asks = 0;
  const port = await listen((req) => {
    asks += 1;
    req.socket.end("not an HTTP answer\r\n\r\n");
  });
  const err = await caught(
    callProvisionEndpoint(provision, {
      fetch: loopbackFetch(port),
      pauseMs: 10,
    }),
  );
  expect(err).toBeInstanceOf(ConnectionError);
  expect(asks).toBe(1);
});

test("real fetch: a refused connection is a transport failure that shows no path", async () => {
  const port = await listen(() => {});
  const server = servers.pop();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  const err = await caught(
    callProvisionEndpoint(provision, { fetch: loopbackFetch(port) }),
  );
  expect(err).toBeInstanceOf(ConnectionError);
  expect((err as ConnectionError).kind).toBe("transport");
  const shown = rendered(err);
  expect(shown).toContain("could not reach the provisioning endpoint");
  expect(shown).not.toContain("path-token");
  expect(shown).not.toContain(BEARER);
});

import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { once } from "node:events";

import {
  PROXIED_HOST,
  PROXIED_IPV6,
  PROXY_VARIABLES,
  startConnectProxy,
  withoutProxyVariables,
} from "@alcove/testkit/connectProxy";
import { loopbackTlsCert } from "@alcove/testkit/loopbackTlsCert";
import type { AddressInfo } from "node:net";
import type { ConnectProxy } from "@alcove/testkit/connectProxy";
import type { Server } from "node:http";

import {
  connectedThroughProxy,
  onProxyNotice,
  proxyFailureSteps,
  useEnvironmentProxy,
} from "../src/environmentProxy.ts";
import { stubNameLookup } from "./stubNameLookup.ts";
import type { ProxyNotice } from "../src/environmentProxy.ts";

const PASSWORD = "pr0xy-secret";

let plain: Server;
let secure: Server | undefined;
let proxy: ConnectProxy;
let closedPort: number;
let portHolder: net.Socket;
let portHolderPeer: net.Server;
let installedAuthorities: string[];
let lookups: ReturnType<typeof stubNameLookup>;
let undo: () => void = () => undefined;

/** Answer an upgrade as a WebSocket server does, and nothing after it. */
function acceptUpgrade(request: http.IncomingMessage, socket: net.Socket) {
  const accept = createHash("sha1")
    .update(
      `${request.headers["sec-websocket-key"] ?? ""}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`,
    )
    .digest("base64");
  socket.on("error", () => {});
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n" +
      `Connection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
}

/** The status a `node:http` request to `url` is answered with, or `undefined`
 * where it fails. */
function getStatus(url: string): Promise<number | undefined> {
  return new Promise((resolve) => {
    http
      .get(url, (response) => {
        response.resume();
        resolve(response.statusCode);
      })
      .on("error", () => resolve(undefined));
  });
}

const listen = (server: net.Server): Promise<void> =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const portOf = (server: Server | undefined): number =>
  (server?.address() as AddressInfo).port;

/** Whether a WebSocket to `url` opened. */
function dialWebSocket(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new WebSocket(url);
    socket.addEventListener("open", () => resolve(true), { once: true });
    socket.addEventListener("error", () => resolve(false), { once: true });
  });
}

/** Set the proxy variables to `variables` alone and use them. */
function useProxy(
  variables: Partial<Record<(typeof PROXY_VARIABLES)[number], string>>,
): ProxyNotice[] {
  for (const name of PROXY_VARIABLES) vi.stubEnv(name, variables[name]);
  const notices: ProxyNotice[] = [];
  undo = useEnvironmentProxy();
  onProxyNotice((notice) => notices.push(notice));
  return notices;
}

beforeAll(async () => {
  lookups = stubNameLookup();
  // Each answer closes its connection, so no test is given one an earlier test
  // opened.
  plain = http.createServer((request, response) => {
    response.statusCode = Number(
      /^\/status\/(\d+)$/.exec(request.url!)?.[1] ?? 200,
    );
    response.setHeader("Connection", "close").end("plain");
  });
  plain.on("upgrade", acceptUpgrade);
  await listen(plain);
  // The local port of an open connection: nothing listens on it, and no other
  // socket can bind it while the connection is open.
  portHolderPeer = net.createServer();
  await listen(portHolderPeer);
  portHolder = net.connect(
    (portHolderPeer.address() as AddressInfo).port,
    "127.0.0.1",
  );
  await once(portHolder, "connect");
  closedPort = portHolder.localPort!;
  installedAuthorities = tls.getCACertificates("default");
  if (loopbackTlsCert === null) return;
  tls.setDefaultCACertificates([loopbackTlsCert.cert]);
  secure = https.createServer(loopbackTlsCert, (_request, response) =>
    response.end("secure"),
  );
  secure.on("upgrade", acceptUpgrade);
  await listen(secure);
});

afterEach(async () => {
  undo();
  undo = () => undefined;
  vi.unstubAllEnvs();
  lookups.asked.length = 0;
  await proxy.close();
});

afterAll(() => {
  lookups.restore();
  portHolder.destroy();
  portHolderPeer.close();
  tls.setDefaultCACertificates(installedAuthorities);
  for (const server of [plain, secure]) {
    server?.closeAllConnections();
    server?.close();
  }
});

test.skipIf(loopbackTlsCert === null)(
  "https and wss connections go through the proxy, stated once",
  async () => {
    proxy = await startConnectProxy();
    const notices = useProxy({ HTTPS_PROXY: `http://${proxy.address}` });
    const target = `${PROXIED_HOST}:${portOf(secure)}`;

    const response = await fetch(`https://${target}/`);
    expect(await response.text()).toBe("secure");
    expect(await dialWebSocket(`wss://${target}/`)).toBe(true);

    expect(proxy.reached).toEqual([target, target]);
    expect(notices).toEqual([
      {
        level: "info",
        text:
          "HTTP and WebSocket connections go through the proxy " +
          `${proxy.address}, which HTTPS_PROXY names. If a host must be ` +
          "reached directly, list it in NO_PROXY.",
      },
    ]);
    expect(
      connectedThroughProxy({ host: PROXIED_HOST, port: portOf(secure) }),
    ).toBe(true);
    expect(proxyFailureSteps()).toEqual([]);
  },
);

test.skipIf(loopbackTlsCert === null)(
  "an IPv6 address reached through the proxy is not reported as failed",
  async () => {
    proxy = await startConnectProxy();
    useProxy({ HTTPS_PROXY: `http://${proxy.address}` });
    const target = `[${PROXIED_IPV6}]:${portOf(secure)}`;

    expect(await (await fetch(`https://${target}/`)).text()).toBe("secure");

    expect(proxy.reached).toEqual([target]);
    expect(
      connectedThroughProxy({
        host: `[${PROXIED_IPV6}]`,
        port: portOf(secure),
      }),
    ).toBe(true);
    expect(proxyFailureSteps()).toEqual([]);
  },
);

test("http and ws connections go through the proxy HTTP_PROXY names", async () => {
  proxy = await startConnectProxy();
  const notices = useProxy({ http_proxy: `http://${proxy.address}` });
  const target = `${PROXIED_HOST}:${portOf(plain)}`;

  expect(await (await fetch(`http://${target}/`)).text()).toBe("plain");
  expect(await dialWebSocket(`ws://${target}/`)).toBe(true);

  expect(new Set(proxy.reached)).toEqual(new Set([target]));
  expect(proxy.reached).toHaveLength(2);
  expect(notices.map(({ text }) => text)).toEqual([
    expect.stringContaining(`${proxy.address}, which http_proxy names`),
  ]);
  expect(proxyFailureSteps()).toEqual([]);
});

// Windows reads one variable under either spelling, so both are set alike here.
test.each([
  ["win32", "HTTP_PROXY"],
  ["linux", "http_proxy"],
] as const)(
  "on %s, a proxy both spellings give is named by %s",
  async (platform, named) => {
    const real = Object.getOwnPropertyDescriptor(process, "platform")!;
    onTestFinished(() => {
      Object.defineProperty(process, "platform", real);
    });
    Object.defineProperty(process, "platform", { ...real, value: platform });
    proxy = await startConnectProxy({ refuse: true });
    const url = `http://${proxy.address}`;
    const notices = useProxy({ HTTP_PROXY: url, http_proxy: url });

    await fetch("http://peers.invalid/");

    expect(notices.map(({ text }) => text)).toEqual([
      expect.stringContaining(`${proxy.address}, which ${named} names`),
    ]);
    expect(proxyFailureSteps()).toEqual([
      expect.stringContaining(`${proxy.address}, which ${named} names`),
    ]);
  },
);

// A name only the proxy reaches: a connection to it fails where it is dialed
// directly.
test.each([
  { name: "NO_PROXY", variables: { NO_PROXY: PROXIED_HOST } },
  { name: "no_proxy", variables: { no_proxy: PROXIED_HOST } },
  { name: "NO_PROXY=*", variables: { NO_PROXY: "*" } },
  {
    name: "NODE_USE_ENV_PROXY=0",
    variables: { NODE_USE_ENV_PROXY: "0" },
  },
])("$name keeps a connection off the proxy", async ({ variables }) => {
  proxy = await startConnectProxy();
  const notices = useProxy({
    HTTP_PROXY: `http://${proxy.address}`,
    ...variables,
  });
  const target = `${PROXIED_HOST}:${portOf(plain)}`;

  await expect(fetch(`http://${target}/`)).rejects.toThrow();
  expect(await dialWebSocket(`ws://${target}/`)).toBe(false);

  expect(new Set(lookups.asked)).toEqual(new Set([PROXIED_HOST]));
  expect(proxy.reached).toEqual([]);
  expect(notices).toEqual([]);
  expect(
    connectedThroughProxy({ host: PROXIED_HOST, port: portOf(plain) }),
  ).toBe(false);
});

test.each([
  { setting: "no NO_PROXY", noProxy: undefined },
  { setting: "the operator's own NO_PROXY", noProxy: "vault.invalid" },
])(
  "this machine's loopback addresses are dialed directly with $setting",
  async ({ noProxy }) => {
    proxy = await startConnectProxy({ refuse: true });
    const notices = useProxy({
      HTTP_PROXY: `http://${proxy.address}`,
      NO_PROXY: noProxy,
    });
    const port = portOf(plain);

    for (const host of ["127.0.0.1", "localhost"]) {
      const response = await fetch(`http://${host}:${port}/`);
      expect(await response.text()).toBe("plain");
      expect(await dialWebSocket(`ws://${host}:${port}/`)).toBe(true);
      expect(await getStatus(`http://${host}:${port}/`)).toBe(200);
    }
    // Nothing need listen at these: what is asserted is that none is proxied.
    await fetch(`http://[::1]:${closedPort}/`).catch(() => undefined);
    await getStatus(`http://[::1]:${closedPort}/`);
    await getStatus(`http://127.0.0.2:${closedPort}/`);
    if (noProxy !== undefined)
      await expect(fetch(`http://${noProxy}/`)).rejects.toThrow();

    expect(proxy.reached).toEqual([]);
    expect(notices).toEqual([]);
    expect(connectedThroughProxy({ host: "127.0.0.1", port })).toBe(false);
    expect((await fetch(`http://${PROXIED_HOST}:${port}/`)).status).toBe(403);
    expect(proxy.reached).toEqual([`${PROXIED_HOST}:${port}`]);
  },
);

test.each(["agency.example", ".agency.example"])(
  "NO_PROXY=%s covers agency.example and the hosts under it",
  async (entry) => {
    proxy = await startConnectProxy({ refuse: true });
    useProxy({ HTTP_PROXY: `http://${proxy.address}`, NO_PROXY: entry });

    for (const host of ["agency.example", "vault.agency.example"]) {
      await fetch(`http://${host}/`).catch(() => undefined);
      await dialWebSocket(`ws://${host}/`);
    }

    expect(new Set(lookups.asked)).toEqual(
      new Set(["agency.example", "vault.agency.example"]),
    );
    expect(proxy.reached).toEqual([]);
    expect((await fetch("http://notagency.example/")).status).toBe(403);
    expect(proxy.reached).toEqual(["notagency.example"]);
  },
);

// The limit docs/WHEN_A_RUN_FAILS.md states beside NO_PROXY.
test("fetch reaches another 127 address through the proxy unless NO_PROXY lists it", async () => {
  proxy = await startConnectProxy({ refuse: true });
  useProxy({ HTTP_PROXY: `http://${proxy.address}` });

  expect((await fetch(`http://127.0.0.2:${closedPort}/`)).status).toBe(403);

  expect(proxy.reached).toEqual([`127.0.0.2:${closedPort}`]);
});

test.each([403, 407, 502, 503, 504])(
  "a plain request answered %i through the proxy is reported",
  async (status) => {
    proxy = await startConnectProxy();
    useProxy({ HTTP_PROXY: `http://${proxy.address}` });
    const target = `${PROXIED_HOST}:${portOf(plain)}`;

    const response = await fetch(`http://${target}/status/${status}`).catch(
      () => undefined,
    );
    // Node fails a request answered 407 rather than give its response.
    expect(response?.status).toBe(status === 407 ? undefined : status);

    expect(proxyFailureSteps()).toEqual([
      expect.stringContaining(`The connection to ${target} went through`),
    ]);
  },
);

test.each([301, 401, 404, 429, 500])(
  "a plain request the host answers %i through the proxy counts as reached",
  async (status) => {
    proxy = await startConnectProxy();
    useProxy({ HTTP_PROXY: `http://${proxy.address}` });

    const response = await fetch(
      `http://${PROXIED_HOST}:${portOf(plain)}/status/${status}`,
      { redirect: "manual" },
    );
    expect(response.status).toBe(status);

    expect(proxyFailureSteps()).toEqual([]);
  },
);

test("a listener added after the first connection is given its notice", async () => {
  proxy = await startConnectProxy();
  useProxy({ HTTP_PROXY: `http://${proxy.address}` });
  await fetch(`http://${PROXIED_HOST}:${portOf(plain)}/`);

  const late: string[] = [];
  onProxyNotice(({ text }) => late.push(text));
  expect(late).toHaveLength(1);
});

test("a refused connection names the proxy, the host and NO_PROXY, and no password", async () => {
  proxy = await startConnectProxy({ refuse: true });
  const notices = useProxy({
    HTTPS_PROXY: `http://vince:${PASSWORD}@${proxy.address}`,
  });

  await expect(fetch("https://vault.invalid:8200/")).rejects.toThrow();
  expect(await dialWebSocket("wss://relay.invalid/")).toBe(false);

  expect(proxy.reached).toEqual(["vault.invalid:8200", "relay.invalid:443"]);
  expect(proxyFailureSteps("wss://relay.invalid/")).toEqual([
    "The connection to relay.invalid:443 went through the proxy " +
      `${proxy.address}, which HTTPS_PROXY names. Check that the proxy ` +
      "allows it. If relay.invalid must be reached directly, list it in " +
      "NO_PROXY.",
  ]);
  const steps = proxyFailureSteps();
  expect(steps).toHaveLength(2);
  expect(JSON.stringify([steps, notices])).not.toMatch(
    new RegExp(`${PASSWORD}|vince`),
  );
});

test("a plain request the proxy refuses names the proxy", async () => {
  proxy = await startConnectProxy({ refuse: true });
  useProxy({ HTTP_PROXY: `http://${proxy.address}` });

  expect((await fetch("http://vault.invalid:8200/")).status).toBe(403);

  expect(proxyFailureSteps()).toEqual([
    expect.stringContaining(
      "The connection to vault.invalid:8200 went through the proxy",
    ),
  ]);
});

test("a proxy that is not there is named", async () => {
  proxy = await startConnectProxy();
  const { address } = proxy;
  await proxy.close();
  const notices = useProxy({ HTTPS_PROXY: `http://${address}` });

  await expect(fetch("https://relay.invalid/")).rejects.toThrow();

  expect(notices).toHaveLength(1);
  expect(proxyFailureSteps()).toEqual([
    expect.stringContaining(`went through the proxy ${address}`),
  ]);
});

test.each([
  "proxy.example:8080",
  `vince:${PASSWORD}@proxy.example:8080`,
  `http://vince:${PASSWORD}/x@proxy.example:8080`,
  `http://${PASSWORD}/x@proxy.example:8080`,
  `http://${PASSWORD}#x@proxy.example:8080`,
  `http://${PASSWORD}?x@proxy.example:8080`,
  `http://${PASSWORD}\\x@proxy.example:8080`,
  `http://vince:${PASSWORD}@proxy.example:80800`,
  `ftp://vince:${PASSWORD}@proxy.example`,
  `socks5://vince:${PASSWORD}@proxy.example:1080`,
  `http://vince:${PASSWORD}%of@proxy.example:8080`,
  `http://vince%:${PASSWORD}@proxy.example:8080`,
  `http://vince:${PASSWORD}%FF@proxy.example:8080`,
  "http://",
])("%j is reported as no proxy address and not repeated", async (value) => {
  proxy = await startConnectProxy();
  const notices = useProxy({ HTTP_PROXY: value });
  expect(notices).toEqual([]);

  const direct = await fetch(`http://127.0.0.1:${portOf(plain)}/`);
  expect(await direct.text()).toBe("plain");

  expect(notices).toEqual([
    {
      level: "warn",
      text:
        "HTTP_PROXY does not hold the address of a proxy, so it is not " +
        "used. Set it to an address such as http://proxy.example:8080, or " +
        "unset it.",
    },
  ]);
  expect(proxyFailureSteps()).toEqual([]);

  await expect(fetch(`http://127.0.0.1:${closedPort}/`)).rejects.toThrow();
  expect(proxyFailureSteps()).toEqual([notices[0]?.text]);
});

test("an https connection uses HTTP_PROXY where HTTPS_PROXY names no proxy", async () => {
  proxy = await startConnectProxy({ refuse: true });
  const notices = useProxy({
    HTTPS_PROXY: PASSWORD,
    HTTP_PROXY: `http://${proxy.address}`,
  });

  await expect(fetch("https://relay.invalid/")).rejects.toThrow();

  expect(proxy.reached).toEqual(["relay.invalid:443"]);
  expect(notices.map(({ level }) => level)).toEqual(["warn", "info"]);
  expect(notices[1]?.text).toContain("which HTTP_PROXY names");
});

test("an http connection goes direct where HTTP_PROXY names no proxy and HTTPS_PROXY does", async () => {
  proxy = await startConnectProxy();
  const notices = useProxy({
    HTTPS_PROXY: `http://${proxy.address}`,
    HTTP_PROXY: `http://${PASSWORD}#x@proxy.example:8080`,
  });

  await expect(
    fetch(`http://${PROXIED_HOST}:${portOf(plain)}/`),
  ).rejects.toThrow();

  expect(lookups.asked).toEqual([PROXIED_HOST]);
  expect(proxy.reached).toEqual([]);
  expect(notices.map(({ level }) => level)).toEqual(["warn"]);
  expect(process.env["HTTP_PROXY"]).toContain(PASSWORD);
});

test("with no variable set, nothing is observed or stated", async () => {
  proxy = await startConnectProxy();
  const notices = useProxy({});

  await expect(fetch(`http://127.0.0.1:${closedPort}/`)).rejects.toThrow();

  expect(notices).toEqual([]);
  expect(proxyFailureSteps()).toEqual([]);
});

const HTTP_CLIENTS = [
  "fetch-http.test",
  "websocket-plain.test",
  "node-http.test",
];
const HTTPS_CLIENTS = [
  "fetch-https.test:443",
  "websocket-secure.test:443",
  "node-https.test:443",
];

// Node takes both of these at startup, and neither is a proxy address here.
const socks5 = (address: string): string => `socks5://${address}`;
const emptyQuery = (address: string): string => `http://${address}?`;

test.each([
  {
    setting: "no usable proxy",
    variables: (refused: string) => ({
      HTTPS_PROXY: socks5(refused),
      HTTP_PROXY: socks5(refused),
    }),
    proxied: [],
  },
  {
    setting: "no usable proxy, an empty query",
    variables: (refused: string) => ({
      HTTPS_PROXY: emptyQuery(refused),
      HTTP_PROXY: emptyQuery(refused),
    }),
    proxied: [],
  },
  {
    setting: "a usable HTTPS_PROXY alone",
    variables: (refused: string, good: string) => ({
      HTTPS_PROXY: good,
      HTTP_PROXY: emptyQuery(refused),
    }),
    proxied: HTTPS_CLIENTS,
  },
  {
    // node:https reads HTTPS_PROXY alone, so it goes direct.
    setting: "a usable HTTP_PROXY alone",
    variables: (refused: string, good: string) => ({
      HTTPS_PROXY: emptyQuery(refused),
      HTTP_PROXY: good,
    }),
    proxied: [...HTTP_CLIENTS, ...HTTPS_CLIENTS.slice(0, 2)],
  },
  {
    setting: "NODE_USE_ENV_PROXY=0 and --use-env-proxy",
    variables: (_refused: string, good: string) => ({
      HTTPS_PROXY: good,
      HTTP_PROXY: good,
      NODE_USE_ENV_PROXY: "0",
      NODE_OPTIONS: "--use-env-proxy",
    }),
    proxied: [],
  },
])(
  "a proxy Node installed at startup is replaced: $setting",
  async ({ variables, proxied }) => {
    let refusedConnections = 0;
    const refused = net.createServer((socket) => {
      refusedConnections += 1;
      socket.destroy();
    });
    await listen(refused);
    proxy = await startConnectProxy({ refuse: true });

    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("startupProxyChild.ts", import.meta.url))],
      {
        env: {
          ...withoutProxyVariables(process.env),
          NODE_USE_ENV_PROXY: "1",
          NODE_OPTIONS: "",
          ...variables(
            `127.0.0.1:${(refused.address() as AddressInfo).port}`,
            `http://${proxy.address}`,
          ),
        },
        stdio: "ignore",
        timeout: 30_000,
      },
    );
    const exitCode = await new Promise((resolve) => child.on("exit", resolve));
    refused.close();

    expect(exitCode).toBe(0);
    expect(refusedConnections).toBe(0);
    expect([...proxy.reached].sort()).toEqual([...proxied].sort());
  },
  40_000,
);

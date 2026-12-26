import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { createHash } from "node:crypto";

import {
  PROXY_VARIABLES,
  startConnectProxy,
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
import type { ProxyNotice } from "../src/environmentProxy.ts";

const PASSWORD = "pr0xy-secret";

let plain: Server;
let secure: Server | undefined;
let proxy: ConnectProxy;
let closedPort: number;
let installedAuthorities: string[];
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

const listen = (server: Server): Promise<void> =>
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
  // Each answer closes its connection, so no test is given one an earlier test
  // opened.
  plain = http.createServer((_request, response) =>
    response.setHeader("Connection", "close").end("plain"),
  );
  plain.on("upgrade", acceptUpgrade);
  await listen(plain);
  const closed = http.createServer();
  await listen(closed);
  closedPort = portOf(closed);
  await new Promise((resolve) => closed.close(resolve));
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
  await proxy.close();
});

afterAll(() => {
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
    const target = `localhost:${portOf(secure)}`;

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
      connectedThroughProxy({ host: "localhost", port: portOf(secure) }),
    ).toBe(true);
    expect(proxyFailureSteps()).toEqual([]);
  },
);

test("http and ws connections go through the proxy HTTP_PROXY names", async () => {
  proxy = await startConnectProxy();
  const notices = useProxy({ http_proxy: `http://${proxy.address}` });
  const target = `127.0.0.1:${portOf(plain)}`;

  expect(await (await fetch(`http://${target}/`)).text()).toBe("plain");
  expect(await dialWebSocket(`ws://${target}/`)).toBe(true);

  expect(new Set(proxy.reached)).toEqual(new Set([target]));
  expect(proxy.reached).toHaveLength(2);
  expect(notices.map(({ text }) => text)).toEqual([
    expect.stringContaining(`${proxy.address}, which http_proxy names`),
  ]);
  expect(proxyFailureSteps()).toEqual([]);
});

test.each([
  { name: "NO_PROXY", variables: { NO_PROXY: "127.0.0.1" } },
  { name: "no_proxy", variables: { no_proxy: "127.0.0.1" } },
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
  const target = `127.0.0.1:${portOf(plain)}`;

  expect(await (await fetch(`http://${target}/`)).text()).toBe("plain");
  expect(await dialWebSocket(`ws://${target}/`)).toBe(true);

  expect(proxy.reached).toEqual([]);
  expect(notices).toEqual([]);
  expect(
    connectedThroughProxy({ host: "127.0.0.1", port: portOf(plain) }),
  ).toBe(false);
});

test("a listener added after the first connection is given its notice", async () => {
  proxy = await startConnectProxy();
  useProxy({ HTTP_PROXY: `http://${proxy.address}` });
  await fetch(`http://127.0.0.1:${portOf(plain)}/`);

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

  const direct = await fetch(`http://127.0.0.1:${portOf(plain)}/`);

  expect(await direct.text()).toBe("plain");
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

import http from "node:http";
import net from "node:net";

import type { AddressInfo } from "node:net";

/** The variables a process reads its HTTP proxy from, in both spellings. */
export const PROXY_VARIABLES = [
  "HTTPS_PROXY",
  "https_proxy",
  "HTTP_PROXY",
  "http_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_USE_ENV_PROXY",
] as const;

/** A host name and an IPv6 address that {@link startConnectProxy} connects to
 * 127.0.0.1, and that no machine reaches otherwise: a test's way to send a
 * connection through its proxy, since a loopback host never goes through one. */
export const PROXIED_HOST = "proxied.test";
export const PROXIED_IPV6 = "2001:db8::1";

const connectsTo = (hostname: string): string => {
  const host = hostname.replace(/^\[|\]$/g, "");
  return host === PROXIED_HOST || host === PROXIED_IPV6 ? "127.0.0.1" : host;
};

/** A copy of `env` naming no proxy, so a process a test starts connects as it
 * would on a network with none, whatever this machine's settings. */
export function withoutProxyVariables(
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const unset: ReadonlySet<string> = new Set(PROXY_VARIABLES);
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !unset.has(name)),
  );
}

/** Pass bytes both ways between two sockets until either closes. */
function join(client: net.Socket, upstream: net.Socket): void {
  upstream.on("error", () => client.destroy());
  upstream.on("close", () => client.destroy());
  client.on("close", () => upstream.destroy());
  upstream.pipe(client);
  client.pipe(upstream);
}

/** A running HTTP proxy on 127.0.0.1. */
export interface ConnectProxy {
  /** Its `host:port`. */
  address: string;
  /** Every `host:port` it was asked for, tunnels and plain requests alike. */
  reached: Array<string>;
  close: () => Promise<void>;
}

/**
 * Start an HTTP proxy that tunnels CONNECT requests and forwards plain ones,
 * or, with `refuse`, answers each with a 403 and connects to nothing.
 */
export async function startConnectProxy(
  options: { refuse?: boolean } = {},
): Promise<ConnectProxy> {
  const reached: Array<string> = [];
  const sockets = new Set<net.Socket>();
  const server = http.createServer((request, response) => {
    const target = new URL(request.url ?? "");
    reached.push(target.host);
    if (options.refuse === true) {
      response.writeHead(403).end();
      return;
    }
    const upstream = http.request(
      {
        agent: false,
        host: connectsTo(target.hostname),
        port: target.port,
        path: target.pathname + target.search,
        method: request.method,
        headers: request.headers,
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(response);
      },
    );
    upstream.on("error", () => response.writeHead(502).end());
    request.pipe(upstream);
  });
  server.on("upgrade", (request, client: net.Socket) => {
    const target = new URL(request.url ?? "");
    reached.push(target.host);
    if (options.refuse === true) {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const upstream = net.connect(
      Number(target.port || 80),
      connectsTo(target.hostname),
    );
    const headers = [];
    for (let at = 0; at < request.rawHeaders.length; at += 2)
      headers.push(`${request.rawHeaders[at]}: ${request.rawHeaders[at + 1]}`);
    upstream.write(
      [`GET ${target.pathname} HTTP/1.1`, ...headers, "", ""].join("\r\n"),
    );
    join(client, upstream);
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("connect", (request, client: net.Socket) => {
    const target = request.url ?? "";
    reached.push(target);
    if (options.refuse === true) {
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const { hostname, port } = new URL(`http://${target}`);
    const host = connectsTo(hostname);
    const upstream = net.connect(Number(port || 80), host, () => {
      client.write("HTTP/1.1 200 Connection established\r\n\r\n");
      join(client, upstream);
    });
    upstream.on("error", () => client.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    address: `127.0.0.1:${(server.address() as AddressInfo).port}`,
    reached,
    close: () => {
      const closed = new Promise<void>((resolve) =>
        server.close(() => resolve()),
      );
      for (const socket of sockets) socket.destroy();
      return closed;
    },
  };
}

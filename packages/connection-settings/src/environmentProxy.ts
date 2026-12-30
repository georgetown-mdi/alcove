// The network's HTTP proxy, as HTTPS_PROXY, HTTP_PROXY and NO_PROXY name it,
// for the command line and the console's server: Node only. The text here
// names a proxy by host and port alone, and never repeats a variable's value,
// which can hold a password.

import { subscribe, unsubscribe } from "node:diagnostics_channel";
import { setGlobalProxyFromEnv } from "node:http";

/** What a process states about its proxy: raw text for each sink to escape. */
export interface ProxyNotice {
  /** `warn` where a variable holds no proxy address, which someone must fix. */
  readonly level: "info" | "warn";
  readonly text: string;
}

type ProxyNoticeListener = (notice: ProxyNotice) => void;

/** A variable that is set, and the proxy it names when it names one. */
interface ProxyVariable {
  readonly name: string;
  readonly proxy?: { readonly url: string; readonly address: string };
}

/** The last connection made to one host and port. */
interface Dial {
  readonly host: string;
  readonly address: string;
  readonly secure: boolean;
  proxied: boolean;
  open: boolean;
}

interface EnvironmentProxy {
  /** The variables an https: or wss: connection reads, first one first: every
   * one set, since it falls back to HTTP_PROXY. */
  readonly secure: readonly ProxyVariable[];
  /** The variables an http: or ws: connection reads. */
  readonly plain: readonly ProxyVariable[];
  /** Keyed by {@link addressOf}. */
  readonly dials: Map<string, Dial>;
  /** Keyed by the proxy's address, or by the variable that holds none. */
  readonly notices: Map<string, ProxyNotice>;
}

const HTTPS_NAMES = ["https_proxy", "HTTPS_PROXY"];
const HTTP_NAMES = ["http_proxy", "HTTP_PROXY"];

const EXAMPLE_PROXY = "http://proxy.example:8080";

/**
 * This machine's own loopback addresses, which a network proxy cannot reach,
 * added to what `NO_PROXY` lists. Node reads the address range for `node:http`
 * and `node:https` alone: `fetch` and `WebSocket` take only `127.0.0.1` of
 * 127.0.0.0/8 from this list.
 */
const LOOPBACK_HOSTS = [
  "localhost",
  "127.0.0.1",
  "127.0.0.0-127.255.255.255",
  "::1",
];

/**
 * Every connection direct: `no_proxy: "*"` excepts every host, so the address
 * is never dialed. Installed before any proxy of ours: a proxy Node installed
 * at startup, under `NODE_USE_ENV_PROXY=1` or `--use-env-proxy`, stays for each
 * scheme a later call names none for.
 */
const DIRECT = {
  http_proxy: "http://direct.invalid",
  https_proxy: "http://direct.invalid",
  no_proxy: "*",
};

/** The statuses a proxy answers with when it blocks a host or cannot reach it:
 * any other answer to a plain request counts as the host's own. */
const PROXY_FAILURE_STATUSES: ReadonlySet<number> = new Set([
  403, 407, 502, 503, 504,
]);

let active: EnvironmentProxy | undefined;
const listeners = new Set<ProxyNoticeListener>();

const defaultPort = (protocol: string): string =>
  protocol === "https:" || protocol === "wss:" ? "443" : "80";

/** `host:port`, an IPv6 address in brackets: a URL gives one with them, Node's
 * connection messages without. */
const addressOf = (host: string, port: string | number): string => {
  const bracketed =
    host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `${bracketed}:${String(port)}`;
};

/** Whether `text` percent-decodes. Node decodes a proxy's user name and
 * password, and throws on one that does not. */
function decodes(text: string): boolean {
  try {
    decodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * The proxy `value` names, or `undefined` when it is not an address of one. A
 * path, query or fragment is refused, since a `/`, `?` or `#` in a password
 * ends the host there and leaves part of the password read as the host.
 */
function proxyNamedBy(value: string): ProxyVariable["proxy"] {
  const url = URL.canParse(value) ? new URL(value) : undefined;
  if (
    url === undefined ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    (url.pathname !== "" && url.pathname !== "/") ||
    /[?#\\]/.test(value) ||
    !decodes(url.username) ||
    !decodes(url.password)
  )
    return undefined;
  return {
    url: url.href,
    address: addressOf(url.hostname, url.port || defaultPort(url.protocol)),
  };
}

/** The variable set under the first of `names` holding a value, as Node picks
 * between the two spellings. Windows ignores the case of a name, so there both
 * read one variable, named in upper case as the guides name it. */
function readVariable(
  env: NodeJS.ProcessEnv,
  names: readonly string[],
): ProxyVariable[] {
  for (const name of process.platform === "win32"
    ? [...names].reverse()
    : names) {
    const value = (env[name] ?? "").trim();
    if (value === "") continue;
    const proxy = proxyNamedBy(value);
    return [proxy === undefined ? { name } : { name, proxy }];
  }
  return [];
}

/**
 * `run` with `names` unset in the environment. `setGlobalProxyFromEnv` reads a
 * proxy it is not given from `process.env`, where it would throw on a value
 * {@link proxyNamedBy} refuses, or connect to part of a password.
 */
function withoutVariables<T>(names: readonly string[], run: () => T): T {
  const held = names.map((name) => [name, process.env[name]] as const);
  for (const name of names) delete process.env[name];
  try {
    return run();
  } finally {
    for (const [name, value] of held)
      if (value !== undefined) process.env[name] = value;
  }
}

/** State `notice` unless one was already stated about `subject`. */
function notify(subject: string, notice: ProxyNotice): void {
  if (active === undefined || active.notices.has(subject)) return;
  active.notices.set(subject, notice);
  for (const listener of listeners) listener(notice);
}

const malformedText = ({ name }: ProxyVariable): string =>
  `${name} does not hold the address of a proxy, so it is not used. Set it ` +
  `to an address such as ${EXAMPLE_PROXY}, or unset it.`;

const variablesFor = (
  { secure, plain }: EnvironmentProxy,
  dial: Pick<Dial, "secure">,
): readonly ProxyVariable[] => (dial.secure ? secure : plain);

/** The variables read for `dial` before the one whose proxy it goes through. */
const malformedFor = (
  proxy: EnvironmentProxy,
  dial: Pick<Dial, "secure">,
): readonly ProxyVariable[] => {
  const variables = variablesFor(proxy, dial);
  const usable = variables.findIndex((variable) => variable.proxy);
  return usable === -1 ? variables : variables.slice(0, usable);
};

const usedFor = (
  proxy: EnvironmentProxy,
  dial: Pick<Dial, "secure">,
): { name: string; address: string } | undefined => {
  for (const variable of variablesFor(proxy, dial))
    if (variable.proxy !== undefined)
      return { name: variable.name, address: variable.proxy.address };
  return undefined;
};

function recordDial(
  target: { protocol: string; hostname: string; port: string },
  proxied: boolean,
): void {
  if (active === undefined) return;
  const secure = defaultPort(target.protocol) === "443";
  const port = target.port || defaultPort(target.protocol);
  const address = addressOf(target.hostname, port);
  // The connection to a proxy itself is no connection of the caller's.
  if (
    !proxied &&
    active.secure.some((variable) => variable.proxy?.address === address)
  )
    return;
  active.dials.set(address, {
    host: target.hostname.replace(/^\[|\]$/g, ""),
    address,
    secure,
    proxied,
    open: false,
  });
  for (const variable of malformedFor(active, { secure }))
    notify(variable.name, { level: "warn", text: malformedText(variable) });
  const used = proxied ? usedFor(active, { secure }) : undefined;
  if (used !== undefined)
    notify(used.address, {
      level: "info",
      text:
        "HTTP and WebSocket connections go through the proxy " +
        `${used.address}, which ${used.name} names. If a host must be ` +
        "reached directly, list it in NO_PROXY.",
    });
}

// The fields of Node's `undici:*` diagnostics messages read here.
interface ConnectMessage {
  connectParams: { protocol: string; hostname: string; port: string };
}
interface RequestMessage {
  request: { method: string; path: string };
  response?: { statusCode: number };
}

function onBeforeConnect(message: unknown): void {
  recordDial((message as ConnectMessage).connectParams, false);
}

function onConnected(message: unknown): void {
  const { protocol, hostname, port } = (message as ConnectMessage)
    .connectParams;
  const dial = active?.dials.get(
    addressOf(hostname, port || defaultPort(protocol)),
  );
  if (dial !== undefined) dial.open = true;
}

/** The target of a request sent through the proxy: an https: or wss: one asks
 * for a tunnel, an http: or ws: one names the whole address in its path. */
function proxiedTarget({ request }: RequestMessage): URL | undefined {
  const target =
    request.method === "CONNECT"
      ? `https://${request.path}`
      : request.path.startsWith("http://")
        ? request.path
        : undefined;
  return target !== undefined && URL.canParse(target)
    ? new URL(target)
    : undefined;
}

function onRequest(message: unknown): void {
  const target = proxiedTarget(message as RequestMessage);
  if (target !== undefined) recordDial(target, true);
}

function onResponse(message: unknown): void {
  const { request, response } = message as RequestMessage;
  // A CONNECT is answered before the connection inside the tunnel is made.
  if (request.method === "CONNECT") return;
  const target = proxiedTarget({ request });
  if (target === undefined) return;
  const dial = active?.dials.get(
    addressOf(target.hostname, target.port || defaultPort(target.protocol)),
  );
  if (
    dial !== undefined &&
    response !== undefined &&
    !PROXY_FAILURE_STATUSES.has(response.statusCode)
  )
    dial.open = true;
}

const CHANNELS = [
  ["undici:client:beforeConnect", onBeforeConnect],
  ["undici:client:connected", onConnected],
  ["undici:request:create", onRequest],
  ["undici:request:headers", onResponse],
] as const;

/**
 * Send this process's HTTP, HTTPS and WebSocket connections through the proxy
 * the environment names, the hosts in `NO_PROXY` and {@link LOOPBACK_HOSTS}
 * excepted, and directly where it names none that is usable or
 * `NODE_USE_ENV_PROXY` is `0`, whatever proxy Node installed at startup. Does
 * nothing where no proxy variable is set or a call before it is in effect.
 * Returns the function that undoes it.
 *
 * Node applies its own switches before any of this runs, and ends the process
 * there on a value it cannot parse.
 */
export function useEnvironmentProxy(): () => void {
  const env = process.env;
  if (active !== undefined) return () => undefined;
  const https = readVariable(env, HTTPS_NAMES);
  const http = readVariable(env, HTTP_NAMES);
  if (https.length === 0 && http.length === 0) return () => undefined;
  const off = env.NODE_USE_ENV_PROXY === "0";
  const restore = withoutVariables([...HTTPS_NAMES, ...HTTP_NAMES], () => {
    const direct = setGlobalProxyFromEnv(DIRECT);
    if (off) return direct;
    const own = setGlobalProxyFromEnv({
      https_proxy: https[0]?.proxy?.url,
      http_proxy: http[0]?.proxy?.url,
      no_proxy: [env["no_proxy"] || env["NO_PROXY"], ...LOOPBACK_HOSTS]
        .filter(Boolean)
        .join(","),
    });
    return () => {
      own();
      direct();
    };
  });
  if (off) return restore;
  active = {
    secure: [...https, ...http],
    plain: http,
    dials: new Map(),
    notices: new Map(),
  };
  for (const [channel, listener] of CHANNELS) subscribe(channel, listener);
  return () => {
    for (const [channel, listener] of CHANNELS) unsubscribe(channel, listener);
    active = undefined;
    listeners.clear();
    restore();
  };
}

/**
 * Hand `listener` each {@link ProxyNotice} once, those already given first:
 * the proxy in use, at the first connection through it, and a variable that
 * holds no proxy address, at the first connection it would have covered.
 */
export function onProxyNotice(listener: ProxyNoticeListener): void {
  if (active === undefined) return;
  for (const notice of active.notices.values()) listener(notice);
  listeners.add(listener);
}

/**
 * Whether the last connection this process made to `host` and `port` went
 * through the proxy. `host` is a URL's, an IPv6 address with its brackets.
 */
export function connectedThroughProxy(target: {
  readonly host: string;
  readonly port: number;
}): boolean {
  const url = `http://${target.host}`;
  if (active === undefined || !URL.canParse(url)) return false;
  const { hostname } = new URL(url);
  return active.dials.get(addressOf(hostname, target.port))?.proxied === true;
}

/**
 * What to check about the proxy when a connection failed, as raw text for the
 * caller's sink to escape: a line for each host not reached through it, and
 * for each variable read for such a host that holds no proxy address. Empty
 * when the proxy settings had no part in it. `url` limits the answer to that
 * address's host.
 */
export function proxyFailureSteps(url?: string): string[] {
  if (active === undefined) return [];
  const only =
    url !== undefined && URL.canParse(url) ? new URL(url) : undefined;
  const steps = new Set<string>();
  for (const dial of active.dials.values()) {
    if (dial.open) continue;
    if (
      only !== undefined &&
      dial.address !==
        addressOf(only.hostname, only.port || defaultPort(only.protocol))
    )
      continue;
    const used = dial.proxied ? usedFor(active, dial) : undefined;
    if (used !== undefined)
      steps.add(
        `The connection to ${dial.address} went through the proxy ` +
          `${used.address}, which ${used.name} names. Check that the proxy ` +
          `allows it. If ${dial.host} must be reached directly, list it in ` +
          "NO_PROXY.",
      );
    for (const variable of malformedFor(active, dial))
      steps.add(malformedText(variable));
  }
  return [...steps];
}

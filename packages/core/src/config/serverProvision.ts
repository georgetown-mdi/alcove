/**
 * The HTTPS call a connection's `server.provision` block states. `alcove
 * exchange` sends it before the run connects, to wake a primary server kept
 * down between exchanges; a 2xx answer ends the asking. An answer or a cut
 * connection that means the server may still
 * be starting has the call sent again, up to a limit; every other outcome stops
 * the command, classified so the exit code says whether a retry can help. The
 * contract the endpoint meets: docs/EXCHANGE_REFERENCE.md, "On-demand server
 * provisioning".
 *
 * Only the status is read: the body is network content the operator cannot
 * inspect, and is cancelled unread. Neither the path (which may hold a token)
 * nor any credential is composed into a message; the endpoint is named by host
 * and port alone.
 */

import {
  InternalConsistencyError,
  UsageError,
  ConnectionError,
} from "@alcove/errors/errors";
import { enc } from "@alcove/crypto-primitives/crypto";
import {
  NAME_NOT_RESOLVED_CODES,
  NO_CONNECTION_CODES,
  formatWaitDuration,
} from "@alcove/failure-causes/failureCause";
import { fetchFailureCodes } from "../internal/utils/fetchFailureCodes.ts";
import { isBareIpv6Address } from "@alcove/connection-settings/sftpUrl";
import type {
  ConnectionConfig,
  ServerProvision,
  ServerProvisionMode,
} from "@alcove/connection-settings/connection";

/** The port a provisioning endpoint is reached on when `port` is unset. */
export const DEFAULT_PROVISION_PORT = 443;

/**
 * How long the run waits in all for the server to be up: the asks, and on
 * `sftp` the tries of the server's port that follow a 2xx answer, the first
 * of which may run past it. A
 * working value: ten minutes for the start, and one for the ask that follows
 * it. Its sources: docs/spec/SFTP_CONNECTION.md, "How long the run waits".
 */
export const PROVISION_WAIT_LIMIT_MS = 660_000;

/**
 * How long one ask may go unanswered before it is given up and sent again.
 * Arbitrary working value.
 */
export const PROVISION_REQUEST_TIMEOUT_MS = 120_000;

/** The pause between two asks, or two tries of the SFTP port. Arbitrary
 * working value. */
export const PROVISION_ASK_PAUSE_MS = 15_000;

/** The statuses that say the server may still be starting: a service that is
 * not ready or asks for fewer calls, or a gateway that gave up before the
 * service answered. */
const ASK_AGAIN_STATUSES: ReadonlySet<number> = new Set([
  408, 429, 502, 503, 504, 524,
]);

/** The codes `fetch` gives, in its rejection's cause, for a connection closed
 * before the answer. */
const CUT_OFF_CODES: readonly string[] = [
  "ECONNRESET",
  "EPIPE",
  "UND_ERR_SOCKET",
];

/** The codes for a request that got no connection: the last two are a proxy
 * that refused the connection, and one that closed it. */
const UNCONNECTED_CODES: readonly string[] = [
  ...NO_CONNECTION_CODES,
  ...NAME_NOT_RESOLVED_CODES,
  "UND_ERR_ABORTED",
  "UND_ERR_PRX_CONN",
];

/** A DNS label: 1-63 characters of letters, digits and hyphens, neither
 * leading nor trailing with a hyphen. */
const HOST_LABEL_PATTERN = /^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/**
 * A host name (an internationalized one in its `xn--` form) or an IPv4
 * address, both label sequences separated by `.` with no empty label.
 */
function isHostName(host: string): boolean {
  return host.split(".").every((label) => HOST_LABEL_PATTERN.test(label));
}

function isHostNameOrIpAddress(host: string): boolean {
  return isHostName(host) || isBareIpv6Address(host);
}

/** The request a provisioning block describes, before a signal is attached. */
export interface ProvisionRequest {
  url: URL;
  init: RequestInit & { method: "POST"; redirect: "manual"; headers: Headers };
}

/** Options for {@link callProvisionEndpoint}. */
export interface CallProvisionEndpointOptions {
  /** The fetch implementation; `globalThis.fetch` when unset. */
  fetch?: typeof globalThis.fetch;
  /** Defaults to {@link PROVISION_WAIT_LIMIT_MS}. */
  limitMs?: number;
  /** Defaults to {@link PROVISION_REQUEST_TIMEOUT_MS}. */
  requestTimeoutMs?: number;
  /** Defaults to {@link PROVISION_ASK_PAUSE_MS}. */
  pauseMs?: number;
  /** A clock in milliseconds that never goes back; `performance.now` when
   * unset. */
  now?: () => number;
  /** Waits out a pause; a timer when unset. */
  sleep?: (ms: number) => Promise<void>;
  /** Called before each pause with what the last ask met, such as `HTTP 503`. */
  onAskAgain?: (met: string) => void;
}

/**
 * The `server.provision` block of a connection, or `undefined` when it states
 * none or its channel has no primary server.
 */
export function serverProvisionOf(
  connection: ConnectionConfig,
): ServerProvision | undefined {
  switch (connection.channel) {
    case "sftp":
    case "webrtc":
      return connection.server.provision;
    case "filedrop":
      return undefined;
    default: {
      const unreachable: never = connection;
      throw new InternalConsistencyError(
        `unhandled channel ${(unreachable as { channel: string }).channel}`,
      );
    }
  }
}

/** The mode a block states: `start` when it states none. */
export function provisionModeOf(
  provision: ServerProvision,
): ServerProvisionMode {
  return provision.mode ?? "start";
}

/**
 * A host as a URL authority or a message names it: a bare IPv6 literal in
 * brackets, any other host unchanged.
 */
export function hostForAuthority(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

/**
 * How messages name the endpoint: `the provisioning endpoint at host:port`,
 * never its path.
 */
export function provisionEndpointLabel(provision: ServerProvision): string {
  const port = provision.port ?? DEFAULT_PROVISION_PORT;
  return `the provisioning endpoint at ${hostForAuthority(provision.host)}:${port}`;
}

function base64OfUtf8(value: string): string {
  let binary = "";
  for (const byte of enc.encode(value)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function provisionUrl(provision: ServerProvision): URL {
  const port = provision.port ?? DEFAULT_PROVISION_PORT;
  // Checked before parsing because the URL parser drops a tab, CR or LF
  // anywhere in its input, so `a.com\nevil.com` would reach a.comevil.com.
  if (!isHostNameOrIpAddress(provision.host))
    throw new UsageError(
      "connection.server.provision.host holds a character a host name cannot " +
        "contain; set it to a bare host name (letters, digits, hyphens, and " +
        "dots; an internationalized name in its xn-- form) or an IP address.",
    );
  const invalid = () =>
    new UsageError(
      "connection.server.provision.host and path do not form a valid https URL; " +
        "set host to a bare host name and path to a path beginning with /.",
    );
  const authorityHost = hostForAuthority(provision.host);
  let origin: URL;
  try {
    origin = new URL(`https://${authorityHost}:${port}`);
  } catch {
    throw invalid();
  }
  // The parser rewrites some hosts it accepts -- a numeric form such as
  // 0x7f.1 becomes 127.0.0.1 -- so the request goes only to the host as
  // written.
  if (origin.hostname !== authorityHost.toLowerCase())
    throw new UsageError(
      "connection.server.provision.host is not in the form the request would " +
        "use; write an IP address in its standard form (for example " +
        "127.0.0.1, or ::1 for IPv6).",
    );
  // A host holding `/`, `@`, `?` or `#` parses as some other URL part, which
  // would move the request (and its credential) to a different host.
  if (
    origin.pathname !== "/" ||
    origin.username !== "" ||
    origin.password !== "" ||
    origin.search !== "" ||
    origin.hash !== ""
  )
    throw invalid();
  const rawPath = provision.path ?? "/";
  const path = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  let url: URL;
  try {
    url = new URL(origin.origin + path);
  } catch {
    throw invalid();
  }
  if (url.origin !== origin.origin) throw invalid();
  return url;
}

function provisionHeaders(provision: ServerProvision): Headers {
  const auth = provision.auth;
  const headers = new Headers({ accept: "application/json" });
  if (auth?.bearer !== undefined) {
    if (!/^[\x21-\x7e]+$/.test(auth.bearer))
      throw new UsageError(
        "connection.server.provision.auth.bearer is empty or holds a space, " +
          "line break, or non-ASCII character, which an HTTP header cannot " +
          "send; check the file it names.",
      );
    headers.set("authorization", `Bearer ${auth.bearer}`);
  } else if (auth?.username !== undefined && auth.password !== undefined) {
    if (auth.username.includes(":"))
      throw new UsageError(
        "connection.server.provision.auth.username holds a colon, which HTTP " +
          "Basic authentication cannot send; use a username without one.",
      );
    headers.set(
      "authorization",
      `Basic ${base64OfUtf8(`${auth.username}:${auth.password}`)}`,
    );
  }
  return headers;
}

/**
 * The request {@link callProvisionEndpoint} sends: a POST with an empty body to
 * `https://host:port/path`, redirects not followed so the credential never
 * reaches a second host. Throws a {@link UsageError} naming the field when the
 * block cannot form one.
 */
export function provisionRequest(provision: ServerProvision): ProvisionRequest {
  return {
    url: provisionUrl(provision),
    init: {
      method: "POST",
      redirect: "manual",
      headers: provisionHeaders(provision),
    },
  };
}

function isTimeout(err: unknown): boolean {
  return err instanceof Error && err.name === "TimeoutError";
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The status is already read; a body that fails to close changes nothing.
  }
}

/**
 * The failure a non-2xx answer outside {@link ASK_AGAIN_STATUSES} means: a
 * server-side status is a transport failure a later run can clear; a refused
 * credential, a redirect, or any other client-error status is a configuration
 * the operator corrects.
 */
function failureForStatus(
  provision: ServerProvision,
  response: Response,
): Error | undefined {
  const label = provisionEndpointLabel(provision);
  const status = response.status;
  if (response.type === "opaqueredirect" || (status >= 300 && status < 400))
    return new UsageError(
      `${label} answered with a redirect (HTTP ${status}), which is not ` +
        "followed; set connection.server.provision to the address it " +
        "redirects to.",
    );
  if (status >= 200 && status < 300) return undefined;
  if (status === 401 || status === 403)
    return new UsageError(
      `${label} refused the credentials in connection.server.provision.auth ` +
        `(HTTP ${status}); check the token or password the configuration names.`,
    );
  if (status >= 500)
    return new ConnectionError(
      `${label} could not start the server (HTTP ${status}); try the ` +
        "run again later.",
      "transport",
    );
  return new UsageError(
    `${label} refused the request (HTTP ${status}); check the host, port, ` +
      "and path in connection.server.provision.",
  );
}

/** What one ask met that has the call sent again. */
interface AskAgain {
  met: string;
  cause?: unknown;
}

/**
 * What a rejected request met, where that leaves the server possibly still
 * starting. A request that got no connection counts only on a later ask: on
 * the first, the address is as likely to be wrong.
 */
function askAgainAfterRejection(
  err: unknown,
  firstAsk: boolean,
): AskAgain | undefined {
  if (isTimeout(err)) return { met: "no answer" };
  const code = fetchFailureCodes(err).find(
    (known) =>
      CUT_OFF_CODES.includes(known) || UNCONNECTED_CODES.includes(known),
  );
  if (code === undefined) return undefined;
  if (CUT_OFF_CODES.includes(code))
    return { met: "connection closed before an answer", cause: err };
  return firstAsk ? undefined : { met: "no connection", cause: err };
}

/** Send one ask: resolves to `undefined` once the endpoint answers 2xx, and
 * rejects on an outcome that ends the run. */
async function askOnce(
  provision: ServerProvision,
  { url, init }: ProvisionRequest,
  fetchImpl: typeof globalThis.fetch,
  timeoutMs: number,
  firstAsk: boolean,
): Promise<AskAgain | undefined> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const again = askAgainAfterRejection(err, firstAsk);
    if (again !== undefined) return again;
    throw new ConnectionError(
      `could not reach ${provisionEndpointLabel(provision)}; check the host ` +
        "and port in connection.server.provision and the network path to it.",
      "transport",
      { cause: err },
    );
  }
  await discardBody(response);
  if (ASK_AGAIN_STATUSES.has(response.status))
    return { met: `HTTP ${response.status}` };
  const failure = failureForStatus(provision, response);
  if (failure !== undefined) throw failure;
  return undefined;
}

/**
 * Send the wake call, again after a pause while the server may still be
 * starting, and resolve once the endpoint answers 2xx. Each ask is the same
 * request. Rejects with a `transport`-kind {@link ConnectionError} (exit 69)
 * once the limit is reached, on a network or TLS failure that is not waited
 * out, or on any other 5xx answer, and with a {@link UsageError} (exit 64)
 * on any other answer or on a block that cannot form a request.
 */
export async function callProvisionEndpoint(
  provision: ServerProvision,
  options: CallProvisionEndpointOptions = {},
): Promise<void> {
  const request = provisionRequest(provision);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const limitMs = options.limitMs ?? PROVISION_WAIT_LIMIT_MS;
  const requestTimeoutMs =
    options.requestTimeoutMs ?? PROVISION_REQUEST_TIMEOUT_MS;
  const pauseMs = options.pauseMs ?? PROVISION_ASK_PAUSE_MS;
  const now = options.now ?? (() => performance.now());
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + limitMs;
  for (let firstAsk = true; ; firstAsk = false) {
    // AbortSignal.timeout refuses a fraction or a negative, and a pause can
    // outlast the limit on a computer that slept.
    const timeoutMs = Math.max(
      1,
      Math.ceil(Math.min(requestTimeoutMs, deadline - now())),
    );
    const again = await askOnce(
      provision,
      request,
      fetchImpl,
      timeoutMs,
      firstAsk,
    );
    if (again === undefined) return;
    if (deadline - now() <= pauseMs)
      throw new ConnectionError(
        `${provisionEndpointLabel(provision)} did not say within ` +
          `${formatWaitDuration(limitMs)} that the server is up (last call: ` +
          `${again.met}). Check that the server is starting and that the ` +
          "service answers once it is up, then run the command again.",
        "transport",
        { cause: again.cause },
      );
    options.onAskAgain?.(again.met);
    await sleep(pauseMs);
  }
}

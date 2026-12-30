import { isIP } from "node:net";
import { connect } from "node:tls";

import { connectedThroughProxy } from "@alcove/connection-settings/environmentProxy";

import type { BrokerLocation } from "./brokerClient";
import type { TLSSocket } from "node:tls";

/**
 * Why a TLS signaling socket would not come up, answered after it failed. Node's
 * `WebSocket` reports a failed `wss://` handshake as an empty `TypeError`, so
 * this handshakes with the endpoint once more, verification on and nothing
 * written, and reports what the certificate check said. `tls.connect` uses no
 * proxy, so a dial that went through one is told no check was made:
 * docs/WHEN_A_RUN_FAILS.md#when-a-webrtc-exchange-does-not-connect.
 */

/**
 * Ceiling on the diagnostic handshake, so a server that accepts and then says
 * nothing cannot hold the report open.
 */
export const SIGNALING_TLS_PROBE_TIMEOUT_MS = 5_000;

/**
 * The endpoint a certificate check handshakes with: a signaling server's, or
 * the WebSocket relay's `alcove relay check` asks about.
 */
export type TlsEndpoint = Pick<BrokerLocation, "host" | "port" | "secure">;

/**
 * Answers what the certificate check said about a signaling endpoint: the
 * verification failure's code, or `undefined` when the certificate was not the
 * problem. `signal` releases the handshake, answering `undefined` at once.
 */
export type SignalingCertificateProbe = (
  location: TlsEndpoint,
  signal?: AbortSignal,
) => Promise<string | undefined>;

/**
 * What a failed signaling dial is told about the endpoint's certificate;
 * `undefined` adds nothing to the failure the caller already has.
 */
export type SignalingCertificateAnswer =
  /** The certificate did not verify, under this verification failure code. */
  | { kind: "verification-failed"; code: string }
  /** No check was made: the dial went through a proxy, and a check would not. */
  | { kind: "not-checked-proxied" }
  | undefined;

/**
 * The host to hand `tls.connect`: the URL parser's, so it matches the
 * signaling socket's dial including IDNA normalization, with an IPv6 literal's
 * brackets removed, since `tls.connect` would look "[::1]" up as a name.
 */
function dialedHost(location: TlsEndpoint): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(`wss://${location.host}`);
  } catch {
    return undefined;
  }
  const { hostname } = parsed;
  return hostname.startsWith("[") ? hostname.slice(1, -1) : hostname;
}

/** Read `authorizationError`, which Node sets as a code string or an Error. */
function verificationFailureCode(socket: TLSSocket): string | undefined {
  const failure: unknown = socket.authorizationError;
  if (typeof failure === "string") return failure === "" ? undefined : failure;
  if (failure instanceof Error) {
    const code = (failure as { code?: unknown }).code;
    return typeof code === "string" ? code : failure.message;
  }
  return undefined;
}

/**
 * Handshake with `location` once and report the certificate verification
 * failure, if that is what stopped it. Never rejects: every other outcome is
 * `undefined`.
 */
export const probeSignalingCertificate: SignalingCertificateProbe = (
  location,
  signal,
) =>
  new Promise<string | undefined>((resolve) => {
    const host = dialedHost(location);
    if (!location.secure || host === undefined || signal?.aborted === true) {
      resolve(undefined);
      return;
    }
    // Send the same SNI the `WebSocket` dial sends, so the answer is about the
    // same certificate; `tls.connect` sends none unless told, and throws on an
    // IP literal (RFC 6066).
    const port = location.port;
    let socket: TLSSocket;
    try {
      socket =
        isIP(host) === 0
          ? connect({ host, port, servername: host })
          : connect({ host, port });
    } catch {
      resolve(undefined);
      return;
    }
    // The socket stays referenced, or a run whose last handle is this handshake
    // exits before the failure is reported; an interrupt destroys it instead.
    const timer = setTimeout(
      () => settle(undefined),
      SIGNALING_TLS_PROBE_TIMEOUT_MS,
    );
    timer.unref();
    function settle(code: string | undefined): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(code);
    }
    function onAbort(): void {
      settle(undefined);
    }
    signal?.addEventListener("abort", onAbort);
    socket.on("secureConnect", () => settle(undefined));
    socket.on("error", () => settle(verificationFailureCode(socket)));
  });

/**
 * What to tell a failed signaling dial to `location` about the endpoint's
 * certificate, the one place this is decided. A `ws://` dial is told nothing;
 * one that went through the proxy is told no check was made, since the probe
 * would not reach the endpoint the dial did.
 */
export async function askSignalingCertificate(
  location: TlsEndpoint,
  probe: SignalingCertificateProbe,
  signal?: AbortSignal,
): Promise<SignalingCertificateAnswer> {
  if (!location.secure) return undefined;
  if (connectedThroughProxy(location)) return { kind: "not-checked-proxied" };
  const code = await probe(location, signal);
  return code === undefined ? undefined : { kind: "verification-failed", code };
}

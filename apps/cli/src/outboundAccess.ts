// Outbound access from this host to a relay or registrar it did not reach:
// the `openOutboundAccess` remedy `alcove check` reports
// (docs/spec/CLI_EVENTS.md, Remedies), and the words `alcove relay check`
// states for it (docs/spec/CLI_DOCTOR.md, The relay check).

import type { CheckRemedy } from "@alcove/cli-contract";
import { turnUrlRelay, turnUrlTransport } from "@alcove/core";

/** The `openOutboundAccess` remedy: the host, port and protocol to open. */
export type OutboundAccess = Extract<
  CheckRemedy,
  { kind: "openOutboundAccess" }
>;

/** The default port of each url scheme {@link urlOutboundAccess} reads. */
const DEFAULT_PORTS: Readonly<Record<string, number>> = {
  "https:": 443,
  "wss:": 443,
};

/**
 * The outbound access a run needs to reach the TURN relay at `url`: its host
 * and port, over UDP for a url that runs over UDP and TCP otherwise.
 * `undefined` for a url that names no relay.
 */
export function turnRelayOutboundAccess(
  url: string,
): OutboundAccess | undefined {
  const relay = turnUrlRelay(url);
  if (relay?.port === undefined) return undefined;
  return {
    kind: "openOutboundAccess",
    host: relay.host,
    port: relay.port,
    protocol: turnUrlTransport(url) === "udp" ? "udp" : "tcp",
  };
}

/**
 * The outbound access a run needs to reach the WebSocket relay or registrar
 * at `url`: its host, and its port or the scheme's default, over TCP.
 * `undefined` for a url that is not an `https:` or `wss:` url, the schemes
 * an invitation's WebSocket relay and registrar take.
 */
export function urlOutboundAccess(url: string): OutboundAccess | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const defaultPort = DEFAULT_PORTS[parsed.protocol];
  if (defaultPort === undefined || parsed.hostname === "") return undefined;
  return {
    kind: "openOutboundAccess",
    host: parsed.hostname,
    port: parsed.port === "" ? defaultPort : Number(parsed.port),
    protocol: "tcp",
  };
}

/**
 * The step `access` asks for, as a clause starting in lowercase. Raw: the
 * host can be the partner's text, escaped where shown.
 */
export function outboundAccessStep({
  host,
  port,
  protocol,
}: OutboundAccess): string {
  return (
    `give this host outbound access to ${host} on ` +
    `${protocol.toUpperCase()} port ${port}: have that port opened in this ` +
    "network's firewall or proxy, or run from a network that allows it"
  );
}

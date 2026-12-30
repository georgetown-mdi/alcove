// Outbound access from this host to a relay or registrar it did not reach:
// the `openOutboundAccess` remedy `alcove check` reports
// (docs/spec/CLI_STDOUT_LINES.md, Remedies), and the words `alcove relay check`
// states for it (docs/spec/CLI_DOCTOR.md, The relay check).

import type { CheckRemedy } from "@alcove/cli-contract";
import { turnUrlRelay } from "@alcove/connection-settings/connection";
import { turnUrlTransport } from "@alcove/relay/relayCheck";
import type { RelayRegistrarUnreachableFailure } from "@alcove/failure-causes/failureCause";

/**
 * Why an invitation's relay or registrar was not reached, by class: no
 * connection to its resolved host was made (`no-connection`), its host name
 * did not resolve (`name-not-resolved`), or it did not answer (`no-answer`).
 * Only `no-connection` is remedied by opening outbound access.
 */
export type UnreachableFailure = RelayRegistrarUnreachableFailure["failure"];

/** What to do on a network that intercepts TLS, as a clause for a sentence. */
export const TRUST_THE_NETWORK_CA =
  "set the NODE_EXTRA_CA_CERTS environment variable to the path of its " +
  "certificate authority's file (in a container, mount the file read-only " +
  "and use its path there)";

/**
 * What to do about a relay's certificate that does not verify on a network
 * that does not intercept TLS: the relay's operator is asked, or the partner
 * where the partner runs the relay.
 */
export function askAboutRelayCertificate(partnerRunsRelay: boolean): string {
  return (
    "ask " +
    (partnerRunsRelay
      ? "your partner whether the relay's certificate"
      : "the relay's operator whether its certificate") +
    " is current and issued for its host."
  );
}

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
 * {@link urlOutboundAccess} for a relay whose url was not reached by
 * `failure`; `undefined` unless no connection was made to the host.
 */
export function unreachedUrlOutboundAccess(
  url: string,
  failure: UnreachableFailure,
): OutboundAccess | undefined {
  return failure === "no-connection" ? urlOutboundAccess(url) : undefined;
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

/**
 * The step at a relay this host already has outbound access to, as a sentence
 * with no full stop: the partner is asked about a relay they run, and the url
 * of one's own is checked.
 */
export function accessAlreadyOpenStep(partnerRunsRelay: boolean): string {
  return (
    "If this host already has that access, " +
    (partnerRunsRelay
      ? "ask your partner whether the relay is up"
      : "check that the url names the relay's address and port")
  );
}

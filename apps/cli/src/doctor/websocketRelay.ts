import { lookup } from "node:dns/promises";

import { connectedThroughProxy } from "@alcove/connection-settings/environmentProxy";
import {
  failureCauseOf,
  NAME_NOT_RESOLVED_CODES,
} from "@alcove/failure-causes/failureCause";
import { isWebSocketRelayRefusal } from "@alcove/relay/relayCheck";
import { WebSocketRelayCloseCode } from "@alcove/relay-protocol/websocketRelayCloseCodes";

import {
  askSignalingCertificate,
  probeSignalingCertificate,
} from "../connection/webrtc/signalingTls";
import type {
  SignalingCertificateProbe,
  TlsEndpoint,
} from "../connection/webrtc/signalingTls";
import { parkWebSocketRelay } from "../connection/webrtc/websocketRelayConnection";
import type { ConnectionError } from "@alcove/errors/errors";
import type { ParkedRelay } from "@alcove/relay/relayFallback";
import type { WebSocketRelayDial } from "../connection/webrtc/websocketRelayConnection";
import type { UnreachableFailure } from "../outboundAccess";

// Whether a WebSocket relay a run dials admits the run's proof, asked through
// the run's own relay transport (parkWebSocketRelay): the same derivation, the
// same hello, the same correction of an expired proof on the relay's clock.
// The relay answers an admitted hello with nothing until a partner arrives, so
// the check parks two sockets in this side's role: the relay checks the role
// only once a proof has verified, so the second hello it admits is refused as
// role taken (4006), and that refusal is the admission. Contract:
// docs/spec/CLI_DOCTOR.md, The relay check.

/** What the check found at one WebSocket relay. */
export type WebSocketRelayAnswer =
  | { outcome: "admitted" }
  | {
      outcome: "not_admitted";
      closeCode: number;
      /**
       * Present on a 4005 refusing a proof made again on the relay's clock,
       * after a first 4005 stated that clock.
       */
      proofRemadeOnRelayClock?: true;
    }
  | { outcome: "unexpected_message" }
  | {
      outcome: "not_reached";
      /**
       * Why: no socket opened to a resolved host, including the bound running
       * out before any opened (`no-connection`), the host name did not resolve
       * (`name-not-resolved`), or a socket opened and then closed, or opened
       * and the bound ran out, with no answer (`no-answer`).
       */
      failure: UnreachableFailure;
      /** The socket went through a proxy, so no certificate was checked. */
      certificateNotChecked: boolean;
    }
  | { outcome: "certificate_not_verified" };

/**
 * Ask one WebSocket relay whether it admits the proof `dial` makes, until
 * `signal` aborts, which reports it not reached.
 */
export type WebSocketRelayAsking = (
  dial: WebSocketRelayDial,
  signal: AbortSignal,
) => Promise<WebSocketRelayAnswer>;

/** What a test can vary about {@link askWebSocketRelay}. */
export interface WebSocketRelayAskOptions {
  /** Tests only. */
  socketFactory?: (url: string) => WebSocket;
  /** Tests only. */
  certificateProbe?: SignalingCertificateProbe;
  /** Tests only. */
  nameResolves?: NameResolves;
}

/** Whether `host` resolves to an address, until `signal` aborts. */
export type NameResolves = (
  host: string,
  signal: AbortSignal,
) => Promise<boolean | "aborted">;

/** Look `host` up as a dial does; a literal address needs no lookup. */
const hostResolves: NameResolves = async (host, signal) => {
  if (host.startsWith("[")) return true;
  const aborted = new Promise<"aborted">((resolve) => {
    if (signal.aborted) resolve("aborted");
    signal.addEventListener("abort", () => resolve("aborted"), { once: true });
  });
  const looked = lookup(host).then(
    () => true,
    (error: unknown) =>
      !NAME_NOT_RESOLVED_CODES.some(
        (code) => code === (error as { code?: unknown } | null)?.code,
      ),
  );
  return Promise.race([looked, aborted]);
};

/** Whether the relay sent a message the run's relay client does not take. */
function isUnexpectedMessage(failure: ConnectionError): boolean {
  const cause = failureCauseOf(failure);
  return (
    cause?.kind === "relay-connection-failed" &&
    cause.failure === "unexpected-message"
  );
}

/** Two sockets in one role: the relay refuses the second it admits as role taken. */
const ADMISSION_SOCKETS = 2;

function tlsEndpointOf(url: string): TlsEndpoint | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const secure = parsed.protocol === "wss:";
  const port =
    parsed.port === "" ? (secure ? 443 : 80) : Number.parseInt(parsed.port);
  return { host: parsed.hostname, port, secure };
}

/**
 * The answer for a socket that closed before it opened: what the certificate
 * check says about the relay's endpoint, as a failed signaling socket is told,
 * after whether its host name resolves. Where the socket went through the
 * network's proxy, the proxy resolves the name, so none is looked up.
 */
async function unopenedAnswer(
  url: string,
  probe: SignalingCertificateProbe,
  nameResolves: NameResolves,
  signal: AbortSignal,
): Promise<WebSocketRelayAnswer> {
  const endpoint = tlsEndpointOf(url);
  if (endpoint === undefined)
    return {
      outcome: "not_reached",
      failure: "no-connection",
      certificateNotChecked: false,
    };
  if (!connectedThroughProxy(endpoint)) {
    const resolves = await nameResolves(endpoint.host, signal);
    if (resolves === "aborted")
      return {
        outcome: "not_reached",
        failure: "no-connection",
        certificateNotChecked: false,
      };
    if (!resolves)
      return {
        outcome: "not_reached",
        failure: "name-not-resolved",
        certificateNotChecked: false,
      };
  }
  let certificate: Awaited<ReturnType<typeof askSignalingCertificate>>;
  try {
    certificate = await askSignalingCertificate(endpoint, probe, signal);
  } catch {
    certificate = undefined;
  }
  if (certificate?.kind === "verification-failed")
    return { outcome: "certificate_not_verified" };
  return {
    outcome: "not_reached",
    failure: "no-connection",
    certificateNotChecked: certificate?.kind === "not-checked-proxied",
  };
}

/**
 * Ask the relay `dial` names whether it admits the proof a run presents: park
 * {@link ADMISSION_SOCKETS} sockets in the run's role and read the first
 * answer. A pairing, or a refusal as role taken, is an admission; a refusal of
 * the hello before that is not; a message the run's relay client does not
 * take at that point is its own answer; a socket that closes any other way, or
 * no answer before `signal` aborts, is not reached, asking the certificate
 * check first where the socket never opened. Every socket is closed before
 * this resolves.
 *
 * @throws {ConnectionError} where the run's relay client ends with a failure
 *   of its own, such as a socket it could not dial at all.
 */
export function askWebSocketRelay(
  dial: WebSocketRelayDial,
  signal: AbortSignal,
  options: WebSocketRelayAskOptions = {},
): Promise<WebSocketRelayAnswer> {
  return new Promise((resolve, reject) => {
    const parked: ParkedRelay[] = [];
    const removeListeners: Array<() => void> = [];
    const lastClose = new Map<number, number>();
    const expiredOnce = new Set<number>();
    let concluded = false;
    let anySocketOpened = false;

    function conclude(): boolean {
      if (concluded) return false;
      concluded = true;
      signal.removeEventListener("abort", onAbort);
      for (const remove of removeListeners) remove();
      for (const relay of parked) relay.close();
      return true;
    }
    function answer(value: WebSocketRelayAnswer): void {
      if (conclude()) resolve(value);
    }
    function onAbort(): void {
      answer({
        outcome: "not_reached",
        failure: anySocketOpened ? "no-answer" : "no-connection",
        certificateNotChecked: false,
      });
    }
    function onSocketClose(index: number, code: number, opened: boolean) {
      if (concluded) return;
      lastClose.set(index, code);
      if (code === WebSocketRelayCloseCode.roleTaken)
        return answer({ outcome: "admitted" });
      // The transport makes the proof again at once on the relay's clock.
      if (
        code === WebSocketRelayCloseCode.proofExpired &&
        !expiredOnce.has(index)
      ) {
        expiredOnce.add(index);
        return;
      }
      if (isWebSocketRelayRefusal(code))
        return answer({
          outcome: "not_admitted",
          closeCode: code,
          ...(code === WebSocketRelayCloseCode.proofExpired && {
            proofRemadeOnRelayClock: true,
          }),
        });
      if (opened)
        return answer({
          outcome: "not_reached",
          failure: "no-answer",
          certificateNotChecked: false,
        });
      if (conclude())
        void unopenedAnswer(
          dial.url,
          options.certificateProbe ?? probeSignalingCertificate,
          options.nameResolves ?? hostResolves,
          signal,
        ).then(resolve);
    }

    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    const openSocket =
      options.socketFactory ?? ((url: string) => new WebSocket(url));
    for (let index = 0; index < ADMISSION_SOCKETS; index += 1) {
      const relay = parkWebSocketRelay(dial, {
        createSocket: (url) => {
          const socket = openSocket(url);
          let opened = false;
          socket.addEventListener("open", () => {
            opened = true;
            anySocketOpened = true;
          });
          socket.addEventListener("close", (event: CloseEvent) =>
            onSocketClose(index, event.code, opened),
          );
          return socket;
        },
      });
      const readRelay = (): void => {
        if (relay.paired) return answer({ outcome: "admitted" });
        const failure = relay.failure;
        if (failure === undefined) return;
        if (isUnexpectedMessage(failure))
          return answer({ outcome: "unexpected_message" });
        const code = lastClose.get(index);
        if (code !== undefined && isWebSocketRelayRefusal(code))
          return answer({ outcome: "not_admitted", closeCode: code });
        if (conclude()) reject(failure);
      };
      parked.push(relay);
      removeListeners.push(relay.onChange(readRelay));
      // An address the client refuses is its failure as it returns.
      readRelay();
      if (concluded) return;
    }
  });
}

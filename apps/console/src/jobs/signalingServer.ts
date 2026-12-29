import { z } from "zod";

import { ConnectionError, UsageError } from "@alcove/errors/errors";
import {
  MAX_SIGNALING_SERVER_URL_LENGTH,
  publishedSignalingServerURL,
} from "@alcove/webrtc/signalingDiscovery";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import { proxyFailureSteps } from "@alcove/connection-settings/environmentProxy";
import { resolveWebAppSignalingServer } from "@alcove/webrtc/webAppSignaling";

import {
  OWN_RELAY_REFUSED_PREFIX,
  jobOwnRelaySchema,
} from "@alcove/console-job-api/signalingServer";
import { jobInvitationRelaySchema } from "@alcove/console-job-api/intentSchemas";

import { JobApiConfigError } from "./gate";

import type { JobOwnRelay } from "@alcove/console-job-api/signalingServer";
import type { RelayLocator } from "@alcove/connection-settings/connection";

/**
 * The coordination server the operator authored for a webrtc job: where the
 * run dials, as its `connection.server` states it, plus the web app the
 * address was resolved through and the relay a run uses: for an accepted
 * invitation the one it names, and for this console's own invitations the
 * one the operator set. Contract: docs/spec/SERVER_JOB_CONNECTIONS.md,
 * "The coordination server".
 */
export interface AuthoredSignalingServer {
  host: string;
  /** Absent for the scheme's default port. */
  port?: number;
  /** The server's mount, ending in `/`. */
  path: string;
  secure: boolean;
  webAppOrigin?: string;
  /** The relay an accepted invitation names, which only an acceptor's run
   * uses, as `connection.invitation_relay`. */
  invitationRelay?: RelayLocator;
  /** The relay the operator set for this console's invitations, which only
   * an inviter's run uses, as `connection.turn`,
   * `connection.websocket_relay`, and `connection.relay_registrar`. */
  ownRelay?: JobOwnRelay;
}

/**
 * Thrown when the web app the operator named cannot be reached, or does not
 * answer usably in time. The message is `@alcove/webrtc`'s, ending on what to
 * type instead, then what to check about the network's proxy where the read
 * went through one; the route answers it with a `502`.
 */
export class SignalingServerUnreachableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SignalingServerUnreachableError";
  }
}

/** Options for {@link resolveAuthoredSignalingServer}. */
export interface ResolveAuthoredSignalingServerOptions {
  /** The fetch the web app's published file is read with. */
  fetch?: typeof globalThis.fetch;
  /** How long that read may take. */
  timeoutMs?: number;
}

const BODY_REFUSED =
  "The request body must be an object with address, a string of at most " +
  `${MAX_SIGNALING_SERVER_URL_LENGTH} characters, and optionally ` +
  "invitationRelay, the turn and stun lists, websocket url with its exchange " +
  "id, and registrar of an accepted invitation's relay, and ownRelay, the " +
  "turn urls, websocket url, and registrar of this console's relay.";

/** The refusal of a relay setting the schema's rules refuse, naming the first
 * rule it breaks. */
function ownRelayRefused(rule: string): string {
  return `${OWN_RELAY_REFUSED_PREFIX}${rule}. Correct it and set it again.`;
}

const TYPE_INSTEAD =
  "Type the coordination server's wss:// address or the web app's https:// " +
  "address.";

/** The refusal of an address that is not a URL with one of the four schemes. */
export const SIGNALING_ADDRESS_SCHEME_REFUSED =
  "The address is not a ws://, wss://, http:// or https:// URL. " +
  TYPE_INSTEAD;

/** The refusal of an address stating a user name or password. It never echoes
 * the address, which would repeat the password. */
export const SIGNALING_ADDRESS_CREDENTIALS_REFUSED =
  "The address contains a user name or password, which a coordination " +
  "server address cannot hold. Type the address without them.";

const SERVER_SHAPE_REFUSED =
  "A coordination server address must name a host and an optional port and " +
  "path, with no query, fragment, or percent-escape. Correct the address.";

const PORT_REFUSED =
  "The address names port 0, which cannot be dialed. Type a port from 1 to " +
  "65535.";

const WEB_APP_REMEDY =
  "Type the coordination server's own wss:// address instead.";

/** The advisory a `ws:` server gets: the operator may choose it, and it is
 * what a broker on this machine uses. */
export const SIGNALING_UNENCRYPTED_WARNING =
  "ws:// is not encrypted, so anyone on the network between here and the " +
  "server can read the rendezvous ids and both parties' addresses. Use " +
  "wss:// unless the server runs on this machine.";

const authorBodySchema = z.strictObject({
  address: z.string().check(maxCodeUnits(MAX_SIGNALING_SERVER_URL_LENGTH)),
  invitationRelay: jobInvitationRelaySchema.optional(),
  ownRelay: z.unknown().optional(),
});

/** The server a web app address names, through the file it publishes. */
async function serverPublishedBy(
  address: URL,
  options: ResolveAuthoredSignalingServerOptions,
): Promise<URL> {
  try {
    return await resolveWebAppSignalingServer(address, {
      ...options,
      remedy: WEB_APP_REMEDY,
    });
  } catch (error) {
    if (!(error instanceof UsageError || error instanceof ConnectionError))
      throw error;
    const message = [error.message, ...proxyFailureSteps(address.href)].join(
      " ",
    );
    if (error instanceof UsageError) throw new JobApiConfigError(message);
    throw new SignalingServerUnreachableError(message, { cause: error });
  }
}

/**
 * Validate a `PUT /api/jobs/webrtc` body and resolve the coordination server
 * it names: a `ws:`/`wss:` address held to @alcove/webrtc's
 * {@link publishedSignalingServerURL}, the rule the web app's build applies
 * to the server it publishes, or an `http:`/`https:` web app address resolved
 * through the server that app publishes. A `ws:` server is admitted with
 * {@link SIGNALING_UNENCRYPTED_WARNING}. An `invitationRelay` is held beside
 * it, each url held to the schema's TURN or STUN url rule, and so is an `ownRelay`
 * under {@link jobOwnRelaySchema}, refused with the rule it breaks.
 *
 * @throws {JobApiConfigError} when the body or address is refused, or the web
 *   app publishes no usable server.
 * @throws {SignalingServerUnreachableError} when the web app cannot be read.
 */
export async function resolveAuthoredSignalingServer(
  rawBody: unknown,
  options: ResolveAuthoredSignalingServerOptions = {},
): Promise<{ server: AuthoredSignalingServer; warnings: Array<string> }> {
  const body = authorBodySchema.safeParse(rawBody);
  if (!body.success) throw new JobApiConfigError(BODY_REFUSED);
  let ownRelay: JobOwnRelay | undefined;
  if (body.data.ownRelay !== undefined) {
    const parsed = jobOwnRelaySchema.safeParse(body.data.ownRelay);
    if (!parsed.success)
      throw new JobApiConfigError(
        ownRelayRefused(parsed.error.issues[0]?.message ?? "it is malformed"),
      );
    ownRelay = parsed.data;
  }
  const text = body.data.address.trim();
  let address: URL;
  try {
    address = new URL(text);
  } catch {
    throw new JobApiConfigError(SIGNALING_ADDRESS_SCHEME_REFUSED);
  }
  if (address.username !== "" || address.password !== "")
    throw new JobApiConfigError(SIGNALING_ADDRESS_CREDENTIALS_REFUSED);

  let dialed: URL | undefined;
  let webAppOrigin: string | undefined;
  if (address.protocol === "ws:" || address.protocol === "wss:") {
    dialed = publishedSignalingServerURL(text);
    if (dialed === undefined) throw new JobApiConfigError(SERVER_SHAPE_REFUSED);
  } else if (address.protocol === "http:" || address.protocol === "https:") {
    dialed = await serverPublishedBy(address, options);
    webAppOrigin = address.origin;
  } else throw new JobApiConfigError(SIGNALING_ADDRESS_SCHEME_REFUSED);

  if (dialed.port === "0") throw new JobApiConfigError(PORT_REFUSED);
  const secure = dialed.protocol === "wss:";
  const { invitationRelay } = body.data;
  const server: AuthoredSignalingServer = {
    host: dialed.hostname,
    ...(dialed.port !== "" ? { port: Number(dialed.port) } : {}),
    path: dialed.pathname,
    secure,
    ...(webAppOrigin !== undefined ? { webAppOrigin } : {}),
    ...(invitationRelay !== undefined ? { invitationRelay } : {}),
    ...(ownRelay !== undefined ? { ownRelay } : {}),
  };
  return { server, warnings: secure ? [] : [SIGNALING_UNENCRYPTED_WARNING] };
}

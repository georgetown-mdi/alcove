/**
 * The changes to the connection of a saved exchange record: its SFTP host-key
 * pins, its coordination server, and its allowed relays.
 */

import { HOST_KEY_FINGERPRINT_REGEX } from "@alcove/connection-settings/connection";
import { UsageError } from "@alcove/errors/errors";
import { WebRTCEndpointSchema } from "@alcove/exchange-file/invitation";

import { refusedSignalingEndpointField } from "../transport/signalingAddress";

import {
  MANAGED_RUN_CHANNEL,
  parseManagedExchangeRecord,
} from "./managedExchangeRecord";

import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { ManagedExchangeRecord } from "./managedExchangeRecord";
import type { WebRTCExchangeLocator } from "@alcove/exchange-file/exchangeFile";

/**
 * Pin `fingerprint` as a host key the record's SFTP server may present, in
 * its document's `connection.server.host_key_fingerprint`, so every later
 * run checks the server against it. Where pins are already set it is added
 * beside them, as a rotated key is staged; one already pinned changes
 * nothing. The input record is not mutated.
 *
 * @throws {UsageError} where the record is not an SFTP exchange or
 *   `fingerprint` is not a SHA256 host-key fingerprint.
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangeHostKeyPin(
  record: ManagedExchangeRecord,
  fingerprint: string,
): ManagedExchangeRecord {
  const { connection } = record.exchangeFile;
  if (connection.channel !== "sftp")
    throw new UsageError(
      "this exchange does not connect to an SFTP server, so it has no host " +
        "key to pin",
    );
  if (!HOST_KEY_FINGERPRINT_REGEX.test(fingerprint))
    throw new UsageError(
      "the host key to pin is not a SHA256 fingerprint; enter it as the " +
        "server's administrator gives it",
    );
  const current = connection.server.hostKeyFingerprint;
  const pins =
    current === undefined ? [] : Array.isArray(current) ? current : [current];
  if (pins.includes(fingerprint)) return record;
  return parseManagedExchangeRecord({
    ...record,
    exchangeFile: {
      ...record.exchangeFile,
      connection: {
        ...connection,
        server: {
          ...connection.server,
          hostKeyFingerprint:
            pins.length === 0 ? fingerprint : [...pins, fingerprint],
        },
      },
    },
  });
}

/**
 * The connection `allowedRelays` sets: the webrtc connection with the list,
 * or without one for `null`. Another channel has no allowed relays, so an
 * edit naming them there is refused rather than dropped by the parse.
 */
export function connectionWithAllowedRelays(
  connection: ExchangeSpec["connection"],
  allowedRelays: ReadonlyArray<string> | null,
): ExchangeSpec["connection"] {
  if (connection.channel !== MANAGED_RUN_CHANNEL)
    throw new Error(
      `allowed relays apply to a webrtc connection, not ${connection.channel}`,
    );
  const { allowedRelays: _replaced, ...rest } = connection;
  return allowedRelays === null
    ? rest
    : { ...rest, allowedRelays: [...allowedRelays] };
}

/** The stored `server` of a webrtc connection: only the host, port and path
 * of `server`, as a fresh invitation's expanded locator holds them. */
export function signalingServerLocator(
  server: Pick<WebRTCExchangeLocator, "host" | "port" | "path">,
): Pick<WebRTCExchangeLocator, "host" | "port" | "path"> {
  return {
    host: server.host,
    ...(server.port !== undefined ? { port: server.port } : {}),
    ...(server.path !== undefined ? { path: server.path } : {}),
  };
}

/**
 * The connection `server` sets: the webrtc connection naming only the host,
 * port and path given, as a fresh invitation's expanded locator does. A
 * server a run would refuse (`managedSignalingEndpoint`), and an edit on
 * another channel, which has no coordination server, are refused.
 */
export function connectionWithSignalingServer(
  connection: ExchangeSpec["connection"],
  server: Pick<WebRTCExchangeLocator, "host" | "port" | "path">,
): ExchangeSpec["connection"] {
  if (connection.channel !== MANAGED_RUN_CHANNEL)
    throw new Error(
      `a coordination server applies to a webrtc connection, not ${connection.channel}`,
    );
  const endpoint = WebRTCEndpointSchema.parse({ channel: "webrtc", ...server });
  if (refusedSignalingEndpointField(endpoint) !== undefined)
    throw new Error("a run would refuse this coordination server address");
  return { ...connection, server: signalingServerLocator(server) };
}

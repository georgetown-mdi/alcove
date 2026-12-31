/**
 * The changes to the connection of a saved exchange record: its SFTP server,
 * relay and host-key pins, its coordination server, and its allowed relays.
 */

import {
  HOST_KEY_FINGERPRINT_REGEX,
  MAX_PEER_ID_BYTES,
} from "@alcove/connection-settings/connection";
import { RETAIN_MODE_OPTIONS } from "@alcove/exchange-file/invitationFileHandling";
import { UsageError } from "@alcove/errors/errors";
import { WebRTCEndpointSchema } from "@alcove/exchange-file/invitation";
import { peerIdWithDateAndTime } from "@alcove/connection-settings/peerIdTemplate";
import { unusableSettings } from "@alcove/exchange-file/unusableSettings";

import { refusedSignalingEndpointField } from "../transport/signalingAddress";

import {
  MANAGED_RUN_CHANNEL,
  managedSftpHostKeyPins,
  managedSftpRunTarget,
  parseManagedExchangeRecord,
  sameHostKeyPins,
  sameSftpRelay,
  sameSftpServer,
  setOrDelete,
} from "./managedExchangeRecord";

import type {
  FileSyncOptions,
  SFTPConnectionConfig,
} from "@alcove/connection-settings/connection";
import type { BrowserHostKeyServer } from "../transport/browserSsh/browserHostKeyTrust";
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
 * `readFrom` is the server the key was read from. Undefined, and nothing
 * pinned, where the record names another: its server was changed after the key
 * was read.
 *
 * @throws {UsageError} where the record is not an SFTP exchange or
 *   `fingerprint` is not a SHA256 host-key fingerprint.
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangeHostKeyPin(
  record: ManagedExchangeRecord,
  fingerprint: string,
  readFrom: BrowserHostKeyServer,
): ManagedExchangeRecord | undefined {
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
  if (!sameSftpServer(connection.server, readFrom)) return undefined;
  const pins = managedSftpHostKeyPins(record);
  if (pins.includes(fingerprint)) return record;
  return recordWithHostKeyPin(
    record,
    connection,
    pins.length === 0 ? fingerprint : [...pins, fingerprint],
  );
}

function recordWithHostKeyPin(
  record: ManagedExchangeRecord,
  connection: SFTPConnectionConfig,
  hostKeyFingerprint: string | Array<string>,
): ManagedExchangeRecord {
  return parseManagedExchangeRecord({
    ...record,
    exchangeFile: {
      ...record.exchangeFile,
      connection: {
        ...connection,
        server: { ...connection.server, hostKeyFingerprint },
      },
    },
  });
}

/** What names the server a record's runs reach, and the keys it may present. */
type SftpServerFields = Pick<
  ManagedExchangeRecord,
  "exchangeFile" | "sftpRelayUrl"
>;

function sameSftpServerAndRelay(
  one: SftpServerFields,
  other: SftpServerFields,
): boolean {
  const target = managedSftpRunTarget(one);
  const otherTarget = managedSftpRunTarget(other);
  return (
    target !== undefined &&
    otherTarget !== undefined &&
    sameSftpServer(target.connection.server, otherTarget.connection.server) &&
    sameSftpRelay(target, otherTarget)
  );
}

/** Whether both records run over SFTP here and name one host, port and relay
 * and the same pins. */
export function sameSftpServerRelayAndPins(
  one: SftpServerFields,
  other: SftpServerFields,
): boolean {
  return (
    sameSftpServerAndRelay(one, other) &&
    sameHostKeyPins(managedSftpHostKeyPins(one), managedSftpHostKeyPins(other))
  );
}

/**
 * Make `fingerprint` the one host key the record's SFTP server may present, in
 * place of every pin it holds: the person's answer to the question that showed
 * it. Nothing else changes, and the input record is not mutated.
 *
 * `shown` is what the question was about. Undefined, and nothing pinned, where
 * the record names another host, port or relay, or holds other pins: another
 * window changed them since. A record already holding `fingerprint` alone is
 * returned as it is.
 *
 * @throws {ZodError} if the resulting record is invalid.
 */
export function applyManagedExchangeReplacedHostKeyPin(
  record: ManagedExchangeRecord,
  fingerprint: string,
  shown: SftpServerFields,
): ManagedExchangeRecord | undefined {
  const target = managedSftpRunTarget(record);
  if (target === undefined || !sameSftpServerAndRelay(record, shown))
    return undefined;
  const pins = managedSftpHostKeyPins(record);
  if (sameHostKeyPins(pins, [fingerprint])) return record;
  if (!sameHostKeyPins(pins, managedSftpHostKeyPins(shown))) return undefined;
  return recordWithHostKeyPin(record, target.connection, fingerprint);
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

/**
 * New SFTP settings for a saved exchange, each absent where it stays as it is.
 * A `null` drops a setting: the port for the default one, the folder for the
 * account's home folder, and one form of the folders where the other takes its
 * place.
 */
export interface ManagedSftpSettings {
  relayUrl?: string;
  host?: string;
  port?: number | null;
  /** The one folder both parties use. */
  path?: string | null;
  /** The folder this party reads, where the two are separate. */
  inboundPath?: string | null;
  /** The folder this party writes, where the two are separate. */
  outboundPath?: string | null;
  username?: string;
}

const SFTP_SERVER_SETTINGS = [
  "host",
  "port",
  "path",
  "inboundPath",
  "outboundPath",
  "username",
] as const satisfies ReadonlyArray<
  keyof ManagedSftpSettings & keyof SFTPConnectionConfig["server"]
>;

function hasSeparateFolders({
  server,
}: Pick<SFTPConnectionConfig, "server">): boolean {
  return server.outboundPath !== undefined;
}

/** The change to the options' `peer_id` where the connection goes to separate
 * folders. Undefined where there is none: no `peer_id`, or one with fields. */
function peerIdForSeparateFolders(
  options: FileSyncOptions | undefined,
): { from: string; to: string } | undefined {
  const from = options?.peerId;
  if (from === undefined) return undefined;
  const to = peerIdWithDateAndTime(from, MAX_PEER_ID_BYTES);
  return to === undefined ? undefined : { from, to };
}

/** What a change of `record`, which runs over SFTP in one shared folder, to
 * separate ones makes of its fixed `peer_id`; undefined where it changes
 * none. */
export function separateFoldersPeerIdChange(
  record: ManagedExchangeRecord,
): { from: string; to: string } | undefined {
  return peerIdForSeparateFolders(
    managedSftpRunTarget(record)?.connection.options,
  );
}

/**
 * The options of a connection that goes from one shared folder to `separate`
 * ones, or back: retain mode's three for separate folders, which run in no
 * other mode, and none of them for one. A `peer_id` keeps the timestamped file
 * names it needs, and a fixed one takes the date and time of each run for
 * separate folders, since a run is refused over kept files of the same names.
 * Every other option stays.
 */
function optionsForFolders(
  options: FileSyncOptions | undefined,
  separate: boolean,
): FileSyncOptions | undefined {
  if (separate) {
    const peerId = peerIdForSeparateFolders(options)?.to;
    return {
      ...options,
      ...RETAIN_MODE_OPTIONS,
      ...(peerId !== undefined && { peerId }),
    };
  }
  if (options === undefined) return undefined;
  const {
    retainFiles: _retain,
    locklessRendezvous: _lockless,
    timestampInFilename,
    ...rest
  } = options;
  const kept: FileSyncOptions =
    rest.peerId !== undefined && timestampInFilename !== undefined
      ? { ...rest, timestampInFilename }
      : rest;
  return Object.keys(kept).length === 0 ? undefined : kept;
}

/**
 * The record fields `settings` set on an exchange that runs over SFTP. A host
 * or port other than the record's drops the host-key pins, which are the old
 * server's; every other change keeps them. A change between one folder and
 * separate ones sets the file handling that goes with it
 * ({@link optionsForFolders}).
 *
 * @throws {Error} where the record does not run over SFTP here, or a run would
 *   refuse a setting given.
 */
export function recordWithSftpSettings(
  record: ManagedExchangeRecord,
  settings: ManagedSftpSettings,
): Pick<ManagedExchangeRecord, "exchangeFile" | "sftpRelayUrl"> {
  const target = managedSftpRunTarget(record);
  if (target === undefined)
    throw new Error("SFTP settings apply to an exchange that runs over SFTP");
  const server = { ...target.connection.server };
  for (const field of SFTP_SERVER_SETTINGS)
    setOrDelete(server, field, settings[field]);
  if (!sameSftpServer(target.connection.server, server))
    delete server.hostKeyFingerprint;
  const { options, ...unchanged } = target.connection;
  const separate = hasSeparateFolders({ server });
  const nextOptions =
    separate === hasSeparateFolders(target.connection)
      ? options
      : optionsForFolders(options, separate);
  const connection: SFTPConnectionConfig = {
    ...unchanged,
    server,
    ...(nextOptions !== undefined && { options: nextOptions }),
  };
  const given = SFTP_SERVER_SETTINGS.filter(
    (field) => settings[field] !== undefined,
  );
  if (
    unusableSettings({ connection }).some(
      ({ path: [, block, field] }) =>
        block === "server" && given.some((each) => each === field),
    )
  )
    throw new Error("a run would refuse this SFTP server");
  return {
    exchangeFile: { ...record.exchangeFile, connection },
    sftpRelayUrl: settings.relayUrl ?? target.relayUrl,
  };
}

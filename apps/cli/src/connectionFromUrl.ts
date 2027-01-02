import { fileURLToPath } from "node:url";

import { parseSftpUrl } from "@alcove/connection-settings/sftpUrl";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import { decodeUrlComponent } from "@alcove/connection-settings/urlComponents";
import { isWebAppAddress } from "@alcove/webrtc/webAppSignaling";
import type {
  ConnectionConfig,
  FileDropConnectionConfig,
  SFTPConnectionConfig,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";

import { applyConnectionOverrides, type ConnectionOverrides } from "./config";
import { brokerLocationFromConnection } from "./connection/webrtc/weriftPeer";

// The channels connectionFromURL turns a URL into: file-sync only.
// `runProtocol` also runs webrtc, but a webrtc connection needs a `role`
// naming which end of the rendezvous this party is, and no URL states one.
// The commands that know their own end stamp it themselves
// (connectionFromEndpoint for accept, inviterConnectionFromURL for invite),
// so webrtc stays outside this type.
export type RunnableConnectionConfig = Extract<
  ConnectionConfig,
  { channel: "sftp" | "filedrop" }
>;

/**
 * The connection an online `alcove invite` builds from its URL: the file-sync
 * pair plus webrtc. Invite is the one URL-driven command that can stand up a
 * webrtc rendezvous, because it is the side that both takes the `inviter` end
 * and mints the invitation naming the coordination server for its partner.
 */
export type InviterConnectionConfig =
  RunnableConnectionConfig | WebRTCConnectionConfig;

/**
 * The relay an online inviter names for itself on the command line
 * (`--turn` / `--stun`): TURN urls whose credential is minted from the shared
 * secret on each run, and STUN urls. Urls only; a flag has no credential form.
 */
export interface InviterOwnRelay {
  turn?: ReadonlyArray<string>;
  stun?: ReadonlyArray<string>;
}

/**
 * The refusal a `ws:`/`wss:` URL gets on the acceptance and zero-setup paths.
 *
 * The channel runs -- `alcove exchange` dispatches it -- but on these paths
 * not from a URL: the connection needs a `role` no URL has, and an acceptor's
 * comes from the invitation it was sent. The message names the routes that do
 * produce a webrtc connection, so this is not treated as "the CLI cannot do
 * WebRTC", which it can.
 */
export const WEBRTC_URL_REFUSED =
  "a ws:// or wss:// URL cannot be used here: this command runs a webrtc " +
  "exchange from a saved connection, not from a URL. 'alcove invite' takes " +
  "one and mints an invitation naming that coordination server; accepting an " +
  "invitation writes the connection block, and 'alcove exchange' then runs it.";

/**
 * The refusal a `ws:`/`wss:` URL naming anything past the broker's location
 * gets on the invite path.
 *
 * A webrtc URL names only where the coordination server is; the PeerJS API
 * key (`server.key`) and a username have no URL form the CLI reads, so
 * dropping one silently would dial under the default key and report only the
 * broker's own rejection later. See docs/CLI.md#inviting-over-webrtc.
 */
export const WEBRTC_URL_EXTRAS_REFUSED =
  "a ws:// or wss:// URL names only the coordination server's host, port, and " +
  "path; it cannot include a user, an API key, or any other query. For a " +
  "coordination server that needs a key, author `channel: webrtc` (with " +
  "`server.key`) in alcove.yaml and run 'alcove exchange'.";

/**
 * The connection channel a server URL protocol (`sftp:`, `file:`, ...) maps
 * to, or undefined for a protocol no channel takes.
 */
export function channelForScheme(
  protocol: string,
): ConnectionConfig["channel"] | undefined {
  switch (protocol) {
    case "sftp:":
    case "ssh:":
      return "sftp";
    case "ws:":
    case "wss:":
      return "webrtc";
    case "file:":
      return "filedrop";
    default:
      return undefined;
  }
}

/**
 * True when `value` parses as a URL whose scheme is one the CLI understands as
 * a transport (`sftp`, `ssh`, `ws`, `wss`, `file`). Used to tell an online
 * invocation (first positional is a server URL) from an offline one (first
 * positional is an input file or invitation string). Restricting to the known
 * schemes means a Windows path (`C:\data.csv`), an `@path` reference, a
 * base64url invitation, or a bare filename is never mistaken for a URL.
 */
export function looksLikeUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return channelForScheme(url.protocol) !== undefined;
}

/**
 * True when `value` begins with a scheme {@link looksLikeUrl} takes and does
 * not parse as a URL. False for one holding a `#`, as an accept link does.
 */
export function isUnreadableServerAddress(value: string | undefined): boolean {
  return (
    value !== undefined &&
    /^(sftp|ssh|ws|wss|file):\//i.test(value) &&
    !value.includes("#") &&
    !URL.canParse(value)
  );
}

/**
 * The refusal of a first argument that does not parse as a URL. It repeats no
 * part of the argument, which can hold a password.
 */
export function unreadableServerAddressError(): UsageError {
  const example =
    process.platform === "win32" ? "file:///C:/share" : "file:///mnt/share";
  return new UsageError(
    "The first argument is not an address Alcove can read. Write a folder " +
      `as ${example} and a server as sftp://host/folder, or as ` +
      "sftp://host:2222/folder with a port.",
  );
}

/**
 * Maps a server URL protocol to a connection channel identifier.
 * @internal exported for testing
 */
export function channelFromURL(url: URL): ConnectionConfig["channel"] {
  const channel = channelForScheme(url.protocol);
  if (channel === undefined)
    // Invalid caller input (exit 64), not a transport failure.
    throw new UsageError(
      `unsupported URL scheme: ${url.protocol}; expected sftp://, ` +
        "ssh://, ws://, wss://, or file://",
    );
  return channel;
}

// The directory a file:// URL names on THIS platform. `fileURLToPath` rejects
// a URL whose pathname is not an absolute path here -- on Windows that is any
// URL naming neither a drive nor a server, so file:///mnt/share (the form a
// POSIX host takes) has no Windows path at all, and a percent-encoded
// separator is rejected everywhere. Each is the operator's own argument, so it
// is a usage error rather than the raw TypeError, which would leave the run
// reporting an internal failure.
function localDirectoryFromFileURL(url: URL): string {
  const windows = process.platform === "win32";
  try {
    return fileURLToPath(url, { windows });
  } catch (cause) {
    throw new UsageError(
      "file:// URL names no directory on this system" +
        (windows
          ? "; on Windows name a drive or a network share, e.g. " +
            "file:///C:/share/drop or file://server/share/drop"
          : ""),
      { cause },
    );
  }
}

/**
 * Build a connection config from a server URL, for CLI paths with no end of a
 * rendezvous of their own (the online accept path and the zero-setup
 * exchange). Constrained to the file-sync channels: `webrtc` or an
 * unsupported scheme is a usage error; the online invite path goes through
 * {@link inviterConnectionFromURL} instead, which adds the webrtc channel.
 * The returned config has no `authentication` field; the caller adds the
 * shared secret separately and never persists it here. Overrides arrive
 * pre-built as {@link ConnectionOverrides}.
 *
 * @internal exported for testing
 */
export function connectionFromURL(
  url: URL,
  overrides: ConnectionOverrides,
): RunnableConnectionConfig {
  const channel = channelFromURL(url);

  if (channel === "filedrop") {
    if (url.hostname && url.hostname !== "localhost") {
      if (process.platform !== "win32")
        throw new UsageError(
          "file:// URLs must use three slashes (e.g. file:///mnt/share/drop) " +
            "or file://localhost/path",
        );
      // Without a share, `\\server\` resolves to a folder on the current drive.
      if (/^\/*$/.test(url.pathname))
        throw new UsageError(
          "a file:// URL that names a server must also name a share, e.g. " +
            "file://server/share/drop",
        );
    }
    if (url.href.includes("?") || url.href.includes("#"))
      throw new UsageError(
        "a file:// URL takes no ? or # after the folder; for a folder whose " +
          "name holds one, write ? as %3F and # as %23",
      );
    const base: FileDropConnectionConfig = {
      channel: "filedrop",
      path: localDirectoryFromFileURL(url),
    };
    // applyConnectionOverrides ignores the server-* fields on a filedrop
    // connection and refuses a provision endpoint, so the full override set is
    // safe here -- only the shared and file-sync options take effect.
    return applyConnectionOverrides(
      base,
      overrides,
    ) as RunnableConnectionConfig;
  }

  if (channel !== "sftp") throw new UsageError(WEBRTC_URL_REFUSED);

  const { host, port, username, password, path } = parseSftpUrl(url);
  const base: SFTPConnectionConfig = {
    channel: "sftp",
    server: { host, port, username, password, path },
  };
  return applyConnectionOverrides(base, overrides) as RunnableConnectionConfig;
}

/**
 * Build the connection an online `alcove invite` runs on from its server URL:
 * {@link connectionFromURL}'s file-sync channels, plus a `ws:`/`wss:` URL as
 * the webrtc coordination server this party meets its partner through. A web
 * app address is resolved to the server it publishes before this is called
 * (`resolveWebAppSignalingServer`). The caller stamps the `inviter` role
 * (`withWebRTCPeerRole`) and mints the invitation, whose credential-free
 * endpoint states the same locator so the acceptor reaches this coordination
 * server rather than a hard-coded default.
 *
 * A webrtc URL maps scheme to `secure` (`wss:` leaves it unset, defaulting to
 * TLS; `ws:` sets it false) and its host, port, and path to the `server`
 * block the broker location resolves from; nothing else on the URL is read
 * (see {@link WEBRTC_URL_EXTRAS_REFUSED}).
 *
 * The mount point is always recorded, unlike the sftp branch's working
 * directory: a partner running a different client resolves an absent path to
 * ITS OWN default rather than this one's, so recording the value this CLI
 * resolves keeps the endpoint self-describing. See
 * docs/spec/WEBRTC_TRANSPORT.md#broker-socket.
 *
 * `ws:`/`wss:` are special schemes to the URL parser and `sftp:` is not, so
 * (unlike the sftp branch) the parse this receives always names a host and a
 * mount point; both are asserted in the unit suite against the parser itself,
 * not a reading of it.
 *
 * `ownRelay` becomes the connection's `turn` entries (url only, so each run
 * mints their credential from the shared secret) and its `stun` list, which
 * the written configuration keeps and the invitation names through
 * `endpointFromConnection`. It applies to a webrtc URL alone; the caller
 * reports it ignored on the file-sync channels.
 *
 * `brokerLocationFromConnection` resolves the connection before it is
 * returned, so a shape the dial would refuse is a usage error HERE, at the
 * mint boundary, not raised later inside the exchange. The warn callback is a
 * no-op: the plaintext advisory belongs to the run that dials; the inviting
 * command names the endpoint's own plaintext limitation itself.
 *
 * @internal exported for testing
 */
export function inviterConnectionFromURL(
  url: URL,
  overrides: ConnectionOverrides,
  ownRelay: InviterOwnRelay = {},
): InviterConnectionConfig {
  if (isWebAppAddress(url))
    throw new InternalConsistencyError(
      "a web app address reached the connection builder unresolved",
    );
  if (channelFromURL(url) !== "webrtc")
    return connectionFromURL(url, overrides);

  if (url.username || url.password || url.search || url.hash)
    throw new UsageError(WEBRTC_URL_EXTRAS_REFUSED);

  const base: WebRTCConnectionConfig = {
    channel: "webrtc",
    server: {
      host: decodeUrlComponent(url.hostname),
      // ws:/wss: are special schemes to the URL parser, so a port equal to the
      // scheme's default is already normalized away here and the connection's
      // own default (443 or 80, to match `secure`) covers it.
      port: url.port ? Number(url.port) : undefined,
      // The parser yields "/" for a bare-host URL, so this is always set (see
      // the doc comment on why the mount point is never left to a default).
      path: decodeUrlComponent(url.pathname),
      // Only the plaintext choice is recorded: leaving `secure` unset on a wss:
      // URL keeps the config's TLS default, which is what the field means when
      // omitted, rather than restating it.
      ...(url.protocol === "ws:" ? { secure: false } : {}),
    },
    ...(ownRelay.turn !== undefined && ownRelay.turn.length > 0
      ? { turn: ownRelay.turn.map((turnUrl) => ({ url: turnUrl })) }
      : {}),
    ...(ownRelay.stun !== undefined && ownRelay.stun.length > 0
      ? { stun: [...ownRelay.stun] }
      : {}),
  };
  // applyConnectionOverrides applies the shared timeouts on every channel and
  // ignores the file-sync-only ones here; --outbound-path, which has no
  // meaning without a directory, is refused there rather than dropped. The
  // invite's --accept-timeout never arrives here: it bounds only the live
  // run, applied in runOnlineBootstrap.
  const connection = applyConnectionOverrides(
    base,
    overrides,
  ) as WebRTCConnectionConfig;
  brokerLocationFromConnection(connection.server, () => {});
  return connection;
}

import path from "node:path";

import { safeParseConnectionConfig } from "@alcove/connection-settings/connection";
import {
  PLACEHOLDER_SFTP_HOST,
  PLACEHOLDER_SSH_USERNAME,
} from "@alcove/core/config/endpointProducer";
import { endpointRequiresRetainedFiles } from "@alcove/core/config/invitation";
import { normalizeFiledropPath } from "@alcove/core/connection/fileSyncConnection";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/core/failureCause";
import { withTimeout } from "@alcove/connection-settings/promise";
import type {
  ConnectionConfig,
  FileDropConnectionConfig,
  FileSyncOptions,
  SFTPConnectionConfig,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/core/config/invitation";
import type { FolderMissingCode } from "@alcove/core/failureCause";

import { checkFiledropDirectory } from "./connection/localFSClient";
import type { RunnableConnectionConfig } from "./connectionFromUrl";
import { InputNotFoundError } from "./util/exit";

// Options seeded onto an acceptor's file-sync connection where the invitation
// puts the inviter in retain mode: retain mode is bilateral, and requires
// lockless rendezvous and timestamped filenames (@alcove/connection-settings's ConnectionConfig
// schema). Seeded exactly where invitationRequiresRetainedFiles holds.
const RETAIN_MODE_OPTIONS: FileSyncOptions = {
  retainFiles: true,
  locklessRendezvous: true,
  timestampInFilename: true,
};

/**
 * Whether an acceptance of `token` runs in retain mode: the inviter declared
 * it, or the endpoint's split pair requires it. The same two grounds the
 * consent display states the retention on (`disclosesRetainedFiles` in core's
 * invitation summary).
 */
export function invitationRequiresRetainedFiles(
  token: Pick<InvitationToken, "connectionEndpoint" | "inviterRetainsFiles">,
): boolean {
  return (
    token.inviterRetainsFiles === true ||
    endpointRequiresRetainedFiles(token.connectionEndpoint)
  );
}

/**
 * `connection` with the retain-mode trio merged over its options, where it is
 * a file-sync connection and {@link invitationRequiresRetainedFiles} holds for
 * `token`. Unchanged otherwise.
 */
export function withInvitationRetainMode<T extends ConnectionConfig>(
  connection: T,
  token: Pick<InvitationToken, "connectionEndpoint" | "inviterRetainsFiles">,
): T {
  if (!invitationRetainModeApplies(connection, token)) return connection;
  return {
    ...connection,
    options: { ...connection.options, ...RETAIN_MODE_OPTIONS },
  } as T;
}

function invitationRetainModeApplies(
  connection: ConnectionConfig,
  token: Pick<InvitationToken, "connectionEndpoint" | "inviterRetainsFiles">,
): boolean {
  return (
    (connection.channel === "sftp" || connection.channel === "filedrop") &&
    invitationRequiresRetainedFiles(token)
  );
}

/**
 * The `--no-` forms of the retain-mode flags the operator passed that
 * {@link withInvitationRetainMode} turns back on for `connection` and
 * `token`, in the order the help lists them; empty where it changes nothing.
 */
export function retainModeFlagsOverridden(
  connection: ConnectionConfig,
  token: Pick<InvitationToken, "connectionEndpoint" | "inviterRetainsFiles">,
  flags: Pick<
    FileSyncOptions,
    "locklessRendezvous" | "retainFiles" | "timestampInFilename"
  >,
): string[] {
  if (!invitationRetainModeApplies(connection, token)) return [];
  return [
    flags.locklessRendezvous === false ? "--no-lockless-rendezvous" : [],
    flags.timestampInFilename === false ? "--no-timestamp-in-filename" : [],
    flags.retainFiles === false ? "--no-retain-files" : [],
  ].flat();
}

/**
 * Result of {@link connectionFromEndpoint}: the connection block to write into
 * the acceptor's config, and whether it was seeded from the invitation's
 * endpoint (so the caller can tailor the "you still need to ..." notice).
 */
export interface SeededConnection {
  connection: ConnectionConfig;
  /** True when seeded from an invitation endpoint; false for a placeholder. */
  seeded: boolean;
}

/**
 * Build the connection block for a config written without a server URL (the
 * offline accept path, and the offline invite path). When the invitation
 * has a credential-free `connectionEndpoint`, seed the locator from it and
 * mark the credential field with a `REPLACE_WITH_...` placeholder for the user
 * to fill in (the endpoint type declares no credential field, and core's strict
 * endpoint schema rejects a document holding one). When it does not, write a
 * clearly-marked `sftp` placeholder the user replaces wholesale.
 *
 * The endpoint's `path` is written verbatim for the user to review (for
 * `filedrop`, possibly a folder name the acceptor replaces with their own path).
 * An sftp endpoint's `relayUrl` is written as `sftp_relay`, which the CLI does
 * not dial and a browser importing the file pre-fills.
 *
 * Split-directory endpoints (sftp/filedrop holding an inbound/outbound pair) are
 * mirror-swapped here -- the inviter's outbound becomes this acceptor's inbound
 * and vice versa -- so the two parties start as mirror images and an operator can
 * keep a fixed mount layout while the invite conveys the role swap. This is the
 * single swap site (the offline invite path calls this with `undefined`, so it
 * never reaches a seeded branch and cannot double-swap). The swapped paths are
 * the inviter's own strings: the role assignment is exact, but the concrete
 * paths, host, and channel remain the operator's to reconcile, as for the single
 * `path` form. Split mode requires retain mode, so {@link RETAIN_MODE_OPTIONS} is
 * seeded alongside the pair. The pair is always whole here: the endpoint schema
 * rejects a half pair, and this runs only on a decoded (validated) endpoint.
 *
 * @internal exported for testing
 */
export function connectionFromEndpoint(
  endpoint: ConnectionEndpoint | undefined,
): SeededConnection {
  if (endpoint === undefined) {
    const connection: SFTPConnectionConfig = {
      channel: "sftp",
      server: {
        host: PLACEHOLDER_SFTP_HOST,
        username: PLACEHOLDER_SSH_USERNAME,
      },
    };
    return { connection, seeded: false };
  }

  switch (endpoint.channel) {
    case "sftp": {
      const sftpRelay =
        endpoint.relayUrl !== undefined ? { sftpRelay: endpoint.relayUrl } : {};
      if (endpointRequiresRetainedFiles(endpoint)) {
        // Split-directory endpoint: mirror-swap the inviter's pair (inviter's
        // outbound -> this acceptor's inbound, inviter's inbound -> outbound).
        const connection: SFTPConnectionConfig = {
          channel: "sftp",
          server: {
            host: endpoint.host,
            port: endpoint.port,
            inboundPath: endpoint.outboundPath,
            outboundPath: endpoint.inboundPath,
            // The endpoint never holds credentials; mark the field the user
            // must supply (a password or private key is added via @path).
            username: PLACEHOLDER_SSH_USERNAME,
          },
          options: RETAIN_MODE_OPTIONS,
          ...sftpRelay,
        };
        return { connection, seeded: true };
      }
      const connection: SFTPConnectionConfig = {
        channel: "sftp",
        server: {
          host: endpoint.host,
          port: endpoint.port,
          path: endpoint.path,
          // The endpoint never holds credentials; mark the field the user
          // must supply (a password or private key is added via @path).
          username: PLACEHOLDER_SSH_USERNAME,
        },
        ...sftpRelay,
      };
      return { connection, seeded: true };
    }
    case "filedrop": {
      if (endpointRequiresRetainedFiles(endpoint)) {
        // Split-directory endpoint: mirror-swap the inviter's pair (see the sftp
        // branch). filedrop holds no credentials, so no placeholder is needed.
        const connection: FileDropConnectionConfig = {
          channel: "filedrop",
          inboundPath: endpoint.outboundPath,
          outboundPath: endpoint.inboundPath,
          options: RETAIN_MODE_OPTIONS,
        };
        return { connection, seeded: true };
      }
      if (endpoint.path === undefined)
        // Unreachable for a decoded endpoint: the schema requires a filedrop
        // endpoint to name a directory in one form (path, or the split pair
        // handled above), but `path` is optional in the type, so guard a caller
        // that bypasses decode with a clear error here rather than letting an
        // undefined path reach connection.ts as an opaque schema failure
        // (onlineBootstrap.test.ts, "connectionFromEndpoint: throws on a
        // filedrop endpoint naming no directory").
        throw new InternalConsistencyError(
          "filedrop endpoint has neither a path nor a split " +
            "inbound_path/outbound_path pair",
        );
      const connection: FileDropConnectionConfig = {
        channel: "filedrop",
        path: endpoint.path,
      };
      return { connection, seeded: true };
    }
    case "webrtc": {
      // No `role` here: an invitation's locator says where the coordination
      // server is, never which end of the rendezvous this party is. The caller
      // stamps it (withWebRTCPeerRole), and `alcove exchange` refuses a
      // connection that reaches it without one (see webRtcDialFrom). webrtc
      // needs no credential placeholder either -- it authenticates from the
      // shared secret, not a username/password. The inviter's relay is kept
      // as `invitation_relay`, beside and never inside this party's own
      // `turn`/`stun`, which stay the operator's to set.
      const connection: WebRTCConnectionConfig = {
        channel: "webrtc",
        server: {
          host: endpoint.host,
          port: endpoint.port,
          path: endpoint.path,
        },
        ...(endpoint.relay !== undefined
          ? { invitationRelay: endpoint.relay }
          : {}),
      };
      return { connection, seeded: true };
    }
  }
}

/**
 * Read the split inbound/outbound directory pair off a file-sync connection,
 * regardless of which channel holds it (sftp keeps the pair under `server`,
 * filedrop at the top level). Empty for a shared (single-path) or webrtc
 * connection. Used to lift the mirror-swapped pair out of a
 * {@link connectionFromEndpoint} result so {@link applyEndpointSplitDirectories}
 * can graft it onto the URL-built connection without re-implementing the swap.
 */
function splitDirectoriesOf(connection: ConnectionConfig): {
  inboundPath?: string;
  outboundPath?: string;
} {
  if (connection.channel === "sftp")
    return {
      inboundPath: connection.server.inboundPath,
      outboundPath: connection.server.outboundPath,
    };
  if (connection.channel === "filedrop")
    return {
      inboundPath: connection.inboundPath,
      outboundPath: connection.outboundPath,
    };
  return {};
}

/**
 * Whether a filedrop endpoint's `path`, `inbound_path` or `outbound_path` is a
 * folder name rather than an absolute path, by the filedrop connection
 * schema's own absolute-path rule. An offline filedrop invitation names its
 * folders this way.
 */
export function isFiledropFolderName(folder: string): boolean {
  return !safeParseConnectionConfig({ channel: "filedrop", path: folder })
    .success;
}

/**
 * The inbound and outbound directories an acceptance takes from the
 * invitation's split endpoint, mirror-swapped to this party's side: inbound is
 * where the partner's files are read from, outbound where this party's files
 * are written.
 */
export interface EndpointDirectories {
  inboundPath: string;
  outboundPath: string;
}

/**
 * The split directory pair on a connection {@link connectionFromEndpoint}
 * built, or undefined when it holds none (a shared path, or webrtc). The
 * offline accept names it on the consent display for the configuration it
 * writes.
 */
export function endpointDirectoriesOf(
  connection: ConnectionConfig,
): EndpointDirectories | undefined {
  const { inboundPath, outboundPath } = splitDirectoriesOf(connection);
  return inboundPath !== undefined && outboundPath !== undefined
    ? { inboundPath, outboundPath }
    : undefined;
}

/**
 * Result of {@link applyEndpointSplitDirectories}: the connection the online
 * accept will use, and the directory pair an invitation endpoint's split form
 * supplied to it, so the caller can name both directories before consent.
 */
export interface EndpointSplitMerge {
  connection: RunnableConnectionConfig;
  /** The pair placed on `connection`; absent when the endpoint supplied none. */
  endpointDirectories?: EndpointDirectories;
  /**
   * The mirrored pair the endpoint names, where the URL's directory governs
   * instead ({@link urlAdoptsEndpointPair}): the invitation's own text, so
   * escape it before display.
   */
  endpointPairNotAdopted?: EndpointDirectories;
}

/** The SFTP port a connection naming none uses. */
const DEFAULT_SFTP_PORT = 22;

/**
 * Whether an sftp URL connection names the server an sftp endpoint names: the
 * same host in any letter case, and the same port with 22 standing for none.
 */
function urlNamesEndpointServer(
  connection: ConnectionConfig,
  endpoint: ConnectionEndpoint,
): boolean {
  return (
    connection.channel === "sftp" &&
    endpoint.channel === "sftp" &&
    connection.server.host.toLowerCase() === endpoint.host.toLowerCase() &&
    (connection.server.port ?? DEFAULT_SFTP_PORT) ===
      (endpoint.port ?? DEFAULT_SFTP_PORT)
  );
}

/**
 * Whether `candidate` is `folder` or lies under it, compared by path text in
 * the form a run opens (backslashes folded), so a `\\host\share` text is the
 * network path the run reaches and not a name under the working directory.
 * Off Windows a `candidate` holding a `..` is not within it: the system follows
 * a link before a `..`, so the text does not say where such a path leads.
 */
function isWithinFolder(folder: string, candidate: string): boolean {
  const onDisk = normalizeFiledropPath(candidate);
  if (!path.isAbsolute(onDisk)) return false;
  if (process.platform !== "win32" && onDisk.split("/").includes(".."))
    return false;
  const relative = path.relative(
    path.resolve(normalizeFiledropPath(folder)),
    path.resolve(onDisk),
  );
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

/**
 * Whether an online acceptance takes the endpoint's split pair in place of the
 * URL's directory: on an sftp URL naming the endpoint's own server, or on a
 * file URL where both swapped folders of a filedrop endpoint are absolute paths
 * inside the URL's folder. A pair of folder names, as `alcove invite` writes a
 * filedrop pair, names no path, so the URL's folder governs.
 */
function urlAdoptsEndpointPair(
  urlConnection: RunnableConnectionConfig,
  endpoint: ConnectionEndpoint,
  directories: EndpointDirectories,
): boolean {
  if (urlConnection.channel === "sftp")
    return urlNamesEndpointServer(urlConnection, endpoint);
  if (urlConnection.channel !== "filedrop" || endpoint.channel !== "filedrop")
    return false;
  const urlFolder = urlConnection.path;
  return (
    urlFolder !== undefined &&
    [directories.inboundPath, directories.outboundPath].every(
      (folder) =>
        !isFiledropFolderName(folder) && isWithinFolder(urlFolder, folder),
    )
  );
}

/**
 * Seed an ONLINE acceptor's split inbound/outbound directories from the
 * invitation's connection endpoint -- the online counterpart to what the offline
 * accept path gets directly from {@link connectionFromEndpoint}.
 *
 * Merges the typed URL (channel, host, port, credentials) with the
 * credential-free endpoint's split-directory role mapping: when the endpoint
 * names a split pair the URL adopts ({@link urlAdoptsEndpointPair}), grafts
 * the mirror-swapped pair (via {@link connectionFromEndpoint}, the single swap
 * site) and the {@link RETAIN_MODE_OPTIONS} retain trio onto the URL-built
 * connection, replacing its single directory; host, port, credentials, and
 * channel stay the URL's. URL-derived `options` are preserved, with the retain
 * trio merged on top. Skipped when `--outbound-path` was passed (that explicit
 * override wins).
 *
 * A no-op (no `endpointDirectories`) with no endpoint, a webrtc
 * endpoint, or a single shared `path` rather than a split pair, and, marked
 * `endpointPairNotAdopted`, with a split pair the URL does not adopt or that
 * `keepUrlFolder` (`--keep-url-folder`) declines.
 *
 * @internal exported for testing
 */
export function applyEndpointSplitDirectories(
  urlConnection: RunnableConnectionConfig,
  endpoint: ConnectionEndpoint | undefined,
  keepUrlFolder = false,
): EndpointSplitMerge {
  // The undefined half is spelled out rather than left to the predicate (which
  // answers false for it too) so the endpoint stays narrowed for the delegation
  // below; the shape test itself is the predicate's alone.
  if (endpoint === undefined || !endpointRequiresRetainedFiles(endpoint))
    return { connection: urlConnection };

  // connectionFromEndpoint performs the one mirror swap; take only its swapped
  // directory pair (the inviter's host/placeholder credentials it also seeds are
  // not used online -- those come from the acceptor's own URL).
  const directories = endpointDirectoriesOf(
    connectionFromEndpoint(endpoint).connection,
  );
  if (directories === undefined)
    // Unreachable for a decoded endpoint: the schema rejects a half pair, but
    // both halves are optional in the type, so guard a caller that bypasses
    // decode (onlineBootstrap.test.ts, "applyEndpointSplitDirectories: throws
    // on an endpoint naming only one directory").
    throw new InternalConsistencyError(
      "split endpoint names only one of inbound_path and outbound_path",
    );
  if (
    keepUrlFolder ||
    !urlAdoptsEndpointPair(urlConnection, endpoint, directories)
  )
    return { connection: urlConnection, endpointPairNotAdopted: directories };
  const { inboundPath, outboundPath } = directories;

  const result = structuredClone(urlConnection);
  // Retain mode (with the lockless rendezvous + timestamped names it implies) is
  // mandatory for a split directory; merge it over any URL-derived options rather
  // than replacing them, so a --connection-timeout etc. set on the URL survives.
  const options: FileSyncOptions = {
    ...result.options,
    ...RETAIN_MODE_OPTIONS,
  };
  // Place the swapped pair per the URL's channel. Explicit per-channel branches
  // (matching diffConnectionAgainstTarget) rather than a bare else, so a future
  // RunnableConnectionConfig channel falls through to fail the schema validation
  // below instead of silently writing filedrop-shaped fields onto it.
  if (result.channel === "sftp") {
    delete result.server.path;
    result.server.inboundPath = inboundPath;
    result.server.outboundPath = outboundPath;
  } else if (result.channel === "filedrop") {
    delete result.path;
    result.inboundPath = inboundPath;
    result.outboundPath = outboundPath;
  }
  result.options = options;

  // The grafted split form has invariants the plain shared connection does
  // not (a filedrop pair must be absolute; the pair is set together and differs).
  // Validate once -- mirroring applyConnectionOverrides' --outbound-path assembly
  // -- so a degenerate endpoint fails here, before any network activity, with the
  // schema's own messages rather than as an opaque connect error later.
  const validation = safeParseConnectionConfig(result);
  if (!validation.success)
    throw new UsageError(
      validation.error.issues.map((i) => i.message).join("; "),
    );

  return { connection: result, endpointDirectories: directories };
}

/**
 * `connection` with the invitation endpoint's SFTP relay as `sftp_relay`,
 * where both are sftp and name the same server: the relay reaches only the
 * server the inviter named, so a URL naming another server keeps none. The
 * CLI does not dial it; a browser importing the kept file pre-fills it.
 *
 * @internal exported for testing
 */
export function withEndpointSftpRelay<T extends ConnectionConfig>(
  connection: T,
  endpoint: ConnectionEndpoint | undefined,
): T {
  if (
    endpoint?.channel !== "sftp" ||
    endpoint.relayUrl === undefined ||
    !urlNamesEndpointServer(connection, endpoint)
  )
    return connection;
  return { ...connection, sftpRelay: endpoint.relayUrl };
}

/**
 * The arguments that name an online acceptor's own folders for a split
 * filedrop invitation, typed in place of the URL: the folder it reads from as
 * the URL, the folder it writes to as `--outbound-path`, and the retain mode a
 * split pair requires.
 */
export function ownSplitFolderArguments(
  readFrom: string,
  writeTo: string,
): string {
  return `--outbound-path=${writeTo} --retain-files file://${readFrom}`;
}

/** {@link ownSplitFolderArguments} with a placeholder for each folder. */
export const OWN_SPLIT_FOLDER_ARGUMENTS_TEMPLATE = ownSplitFolderArguments(
  "<YOUR PATH TO THE FOLDER YOU READ FROM>",
  "<YOUR PATH TO THE FOLDER YOU WRITE TO>",
);

/**
 * Whether `folderPath` is written as a network path: two leading separators
 * of either kind, which Windows opens as a UNC path on the host it names.
 * Decided by the text alone, the same on every platform.
 *
 * @internal exported for testing
 */
export function isNetworkFolderPath(folderPath: string): boolean {
  return /^[/\\]{2}/.test(folderPath);
}

/**
 * The refusal for a filedrop folder pair taken from the invitation when either
 * folder is not on this computer, checked before the terms are shown: the pair
 * is the inviter's own paths, which name this computer's folders only where
 * both parties mount the share at the same place. Undefined when neither
 * folder is refused. Each folder goes through the run's own check
 * ({@link checkFiledropDirectory}) under the run's deadline, `deadlineMs`, and
 * the refusal takes its exit code from what that check reports: 66
 * ({@link InputNotFoundError}) for nothing at the path, 64
 * ({@link UsageError}) for something other than a folder. A check that
 * outlasts the deadline, or fails otherwise, is left to the run.
 *
 * A folder written as a network path ({@link isNetworkFolderPath}) is not
 * opened: opening it would contact a host the partner chose before the
 * operator has agreed to anything. The run checks it after consent.
 *
 * `runs` is whether the acceptance goes on to run the exchange. An acceptance
 * that does not run is shown the refusal as a warning, so its steps name what
 * to do before `alcove exchange` rather than asking to run the accept again,
 * which the key file it writes would refuse.
 */
export async function endpointFoldersRefusal(
  directories: EndpointDirectories,
  deadlineMs: number,
  runs = true,
): Promise<InputNotFoundError | UsageError | undefined> {
  const { inboundPath, outboundPath } = directories;
  // Both checks at once, so a stalled mount holds the acceptance for one
  // deadline rather than one per folder.
  const checked = await Promise.all(
    [inboundPath, outboundPath].map(
      async (
        folderPath,
      ): Promise<Array<{ folderPath: string; code: FolderMissingCode }>> => {
        if (isNetworkFolderPath(folderPath)) return [];
        try {
          await withTimeout(
            checkFiledropDirectory(folderPath),
            deadlineMs,
            `timed out checking ${folderPath} after ${deadlineMs} ms`,
          );
          return [];
        } catch (err) {
          const cause = failureCauseOf(err);
          return cause?.kind === "folder-missing"
            ? [{ folderPath, code: cause.code }]
            : [];
        }
      },
    ),
  );
  const problems = checked.flat();
  if (problems.length === 0) return undefined;
  // Both paths come from the partner's invitation, composed raw for the
  // display sink to escape.
  const stated = problems
    .map(({ folderPath, code }) =>
      code === "ENOENT"
        ? `"${folderPath}" does not exist`
        : `"${folderPath}" does not name a folder`,
    )
    .join(" and ");
  const allAbsent = problems.every(({ code }) => code === "ENOENT");
  const steps = runs
    ? `Run again with your own folders: ${OWN_SPLIT_FOLDER_ARGUMENTS_TEMPLATE}` +
      (allAbsent
        ? `, or mount the shared ${problems.length === 1 ? "folder at that path" : "folders at those paths"} and run again.`
        : ".")
    : "Before running 'alcove exchange', " +
      (allAbsent
        ? `mount the shared ${problems.length === 1 ? "folder at that path" : "folders at those paths"}, or edit`
        : "edit") +
      " the configuration's connection block to name your own folders.";
  const message =
    `this invitation names "${inboundPath}" as the folder you read from and ` +
    `"${outboundPath}" as the folder you write to, and on this computer ` +
    `${stated}. ${steps}`;
  return allAbsent ? new InputNotFoundError(message) : new UsageError(message);
}

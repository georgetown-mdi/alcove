import path from "node:path";

import type { Arguments } from "yargs";

import {
  COUNT_ONLY_DECLARED_STRATEGY_STATEMENT,
  deriveHistoryVerifier,
  endpointRequiresRetainedFiles,
  failureCauseOf,
  firstLinkBehindTransportWraps,
  getLogger,
  InternalConsistencyError,
  loadCSVFile,
  prepareForExchange,
  inferMetadata,
  inferMetadataForEveryColumn,
  linkageDateOfBirthColumn,
  DEFAULT_LINKAGE_RULE_SET,
  linkageTermsFromRuleSet,
  getDefaultStandardization,
  columnValues,
  inferDateFormat,
  keepOperatorSuppliedText,
  LinkageStrategySchema,
  messageWithOperatorText,
  normalizeFiledropPath,
  OperatorConfigError,
  operatorSuppliedText,
  PeerAbortError,
  PLACEHOLDER_SFTP_HOST,
  PLACEHOLDER_SSH_USERNAME,
  redactAndRenderOperatorSuppliedText,
  runsSinglePassLink,
  safeParseConnectionConfig,
  UsageError,
  withTimeout,
} from "@alcove/core";
import type {
  BuiltInLinkageRuleSet,
  ConnectionConfig,
  ConnectionEndpoint,
  CSVRow,
  ExchangeSpec,
  ExchangeDataSpec,
  FileDropConnectionConfig,
  FileSyncOptions,
  FolderMissingCode,
  InvitationToken,
  LinkageStrategy,
  LinkageTerms,
  Metadata,
  Standardization,
  PreparedExchange,
  ServerProvision,
  SFTPConnectionConfig,
  WebRTCConnectionConfig,
} from "@alcove/core";

import {
  acceptedSigningBlock,
  applyConnectionOverrides,
  persistFilledPayloadReceive,
  saveConfig,
} from "./config";
import { checkFiledropDirectory } from "./connection/localFSClient";
import { outcomeLineWriter } from "./exchangeOutcome";
import {
  configAppearedLateStep,
  configAppearedLateStepShown,
  isConfigAppearedLate,
  markConfigAppearedLate,
} from "./failureRemedy";
import { detectFileConflicts, FileExistsError } from "./fileUtils";
import { fileKeyStore, type KeyStore } from "./keyStore";
import {
  acceptedPinNotice,
  writeAcceptanceRecordReportingLoss,
} from "./acceptedTermsRecords";
import {
  applyConnectionCredentials,
  readConnectionCredentials,
} from "./util/atSignRefs";
import type { ResolvedConnectionCredentials } from "./util/atSignRefs";
import {
  assertHostKeyTrustCanBeEstablished,
  establishHostKeyTrust,
  type HostKeyPersistence,
} from "./hostKeyTrust";
import {
  checkInputFitsMainThreadHeap,
  checkInputFitsRunMemory,
  countCsvRecords,
} from "./inputHeapCheck";
import { openInputSource } from "./util/dataIo";
import { InputNotFoundError } from "./util/exit";
import { singleValue } from "./util/flags";
import {
  isNoHealSaveFailure,
  runProtocol,
  type AuthPersist,
  type ProtocolConnectionConfig,
  type RunProtocolResult,
  type SigningPersist,
} from "./protocol";
import { preflightRun } from "./run/prepare";
import {
  channelForScheme,
  type RunnableConnectionConfig,
} from "./connectionFromUrl";
import type { EventStreamEmitter } from "./eventStream";
import { startModeProvisionAsRead, wakeServerThrough } from "./serverProvision";
import {
  payloadReceiveFillConfirmation,
  reportPayloadReceiveFill,
} from "./termsChange";

/**
 * The exchange-data portion of a spec: linkage terms (always present once
 * resolved) plus the optional metadata and standardization. Distinct from
 * core's ExchangeDataSpec, whose linkageTerms is Partial because it models the
 * not-yet-resolved input to prepareForExchange; here resolution has happened.
 */
export type ResolvedDataSpec = Omit<ExchangeSpec, "connection">;

// Options seeded onto an acceptor's file-sync connection where the invitation
// puts the inviter in retain mode: retain mode is bilateral, and requires
// lockless rendezvous and timestamped filenames (core's ConnectionConfig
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
 * Default time the inviter waits, from printing the invitation to receiving the
 * partner's acceptance, before giving up. 15 minutes, per docs/SECURITY_DESIGN.md.
 */
export const DEFAULT_ACCEPT_TIMEOUT_SECONDS = 15 * 60;

// --- URL / endpoint -> connection -------------------------------------------

/**
 * True when `value` parses as a URL whose scheme is one the CLI understands as
 * a transport (`sftp`, `ssh`, `ws`, `wss`, `file`). Used to tell an online
 * invocation (first positional is a server URL) from an offline one (first
 * positional is an input file or invitation string). Restricting to the known
 * schemes means a Windows path (`C:\data.csv`), an `@path` reference, a
 * base64url invitation, or a bare filename is never mistaken for a URL.
 *
 * @internal exported for testing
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

// --- connection -> endpoint (producer) --------------------------------------

/**
 * The credential-free connection-endpoint producer lives in @alcove/core, next
 * to the endpoint schemas; re-exported here so the CLI's invitation call sites
 * keep importing it from this module. Its EndpointSourceConnectionConfig
 * parameter is structurally the CLI's ProtocolConnectionConfig less filedrop,
 * whose invitation names its folders (filedropInvitationEndpoint in
 * commands/invite.ts), so the invite-side callers pass an sftp or webrtc
 * connection unchanged.
 */
export { endpointFromConnection } from "@alcove/core";

// --- shared secret --------------------------------------------------------------

/**
 * Secret generation lives in @alcove/core (one definition shared with the web
 * inviter, per the CONTRIBUTING rule against re-implementing crypto helpers);
 * re-exported here so the CLI's invitation call sites keep importing it from this
 * module.
 */
export { generateSharedSecret } from "@alcove/core";

// --- Input data --------------------------------------------------------------

/**
 * Load and parse a CSV input into raw rows and column names -- the one loader
 * every command that reads an exchange INPUT goes through (`invite`, `accept`,
 * `exchange`, `zero-setup`), so the data-level gate below cannot be forgotten at a
 * call site. `input` is a file path or `-` for stdin; the caller gates stdin via
 * `allowStdin` because the commands sharing this loader differ on it -- `invite`,
 * `exchange`, and `zero-setup` support `-`, and `accept` rejects it unless
 * `--consent-to-terms` skips the confirmation prompt that otherwise owns stdin.
 * Defaults to stdin disabled so the shared loader never enables it
 * unconditionally. `csvDelimiter` is the field-delimiter choice the party made
 * for this run, from its `--csv-delimiter` or its configuration; omitted, the
 * read takes a comma.
 * `runsExchange` says the command goes on to run an exchange over these rows,
 * so an input file whose matching and rows together need more memory than the
 * process has is refused before it is read; the same check on the records read
 * (`checkRunMemoryBudget`) covers stdin.
 * `allowMemoryShortfall` is the run's `--allow-memory-shortfall`: an input
 * that check or the main thread's heap is estimated not to hold is read with
 * a warning rather than refused.
 *
 * A row-level parse fault rejects inside `loadCSVFile` (a `CsvRowParseError`,
 * which is a `UsageError` -> exit 64). A dataset with no data rows is refused
 * here, before any exchange work, since it is not a parse failure and every
 * stage downstream would otherwise accept it as a real, if empty, run (see the
 * thrown message below); the refusal is unconditional rather than a warning.
 *
 * `receipt verify` does NOT come through here: its result CSV is legitimately
 * empty for a zero-match exchange.
 *
 * A header that lost a control character at the parse
 * (`CSVParseMeta.sanitizedColumnPositions`, `packages/core/src/file.ts`) is reported
 * here as a warning rather than a refusal, so the CLI operator is told what the
 * web intake seats tell theirs. The line names the 1-based column positions and
 * never the header itself: printing the name would put the removed characters
 * back into the diagnostic.
 * Those positions are returned as `sanitizedColumnPositions` too: the empty-name
 * refusal downstream (`inferMetadata`) states the removal as the cause of a name
 * the removal emptied only when the caller hands it this list.
 */
export async function loadInputRows(
  input: string,
  {
    allowStdin = false,
    csvDelimiter,
    runsExchange = false,
    allowMemoryShortfall = false,
  }: {
    allowStdin?: boolean;
    csvDelimiter?: string;
    runsExchange?: boolean;
    allowMemoryShortfall?: boolean;
  } = {},
): Promise<{
  rawRows: Array<CSVRow>;
  columns: string[];
  sanitizedColumnPositions: Array<number>;
}> {
  let counted: Promise<number> | undefined;
  const memoryCheck = {
    allowShortfall: allowMemoryShortfall,
    countRecords: (path: string) => (counted ??= countCsvRecords(path)),
  };
  if (runsExchange) await checkInputFitsRunMemory(input, memoryCheck);
  await checkInputFitsMainThreadHeap(input, memoryCheck);
  const csvResult = await loadCSVFile(
    openInputSource(input, { allowStdin }),
    undefined,
    csvDelimiter,
  );
  if (csvResult.data.length === 0)
    throw new UsageError(
      `${describeInputSource(input)} has no data rows. An exchange over an ` +
        "empty dataset writes an empty result indistinguishable from a real " +
        "non-match, so it is refused here; check the export that produced the " +
        "file.",
    );
  warnSanitizedColumns(csvResult.meta.sanitizedColumnPositions);
  return {
    rawRows: csvResult.data,
    columns: csvResult.meta.fields ?? [],
    sanitizedColumnPositions: csvResult.meta.sanitizedColumnPositions,
  };
}

/**
 * Tell the operator which column positions lost a control character at the
 * parse, or say nothing when none did. Shared by every CLI read of an operator
 * CSV -- the loader below and `init`'s bounded inference read -- so no seat
 * authors a config or runs an exchange on a changed name silently. The logger is
 * built at warn time rather than held at module scope so it binds the level and
 * sink the command handler installed.
 *
 * The line states the collision case rather than claiming the name kept is the
 * rest of the header: where the removal leaves two columns sharing one name, the
 * parser numbers the later one (`name`, `name_1`), which is neither position's
 * header and can be the untouched column's.
 *
 * What it says about disclosure is bounded by what this read reaches: the names
 * it derives from the header, which are the matching name and the sent name
 * where the exchange takes that from the header. A name declared outside the
 * header -- a linkage field, an explicit metadata block -- is not read from the
 * header at all, and the name shape is what refuses it: a document declaring
 * such a name fails to parse, naming the field. A standardization `input` or
 * `output` is outside that shape, so the line names it as the one declared name
 * no refusal reaches. It names no remedy: this read serves every CLI path,
 * including an accept whose declared names are the partner's invitation and a
 * zero-setup run with no configuration at all, so no one document is the
 * operator's to edit.
 */
export function warnSanitizedColumns(positions: ReadonlyArray<number>): void {
  if (positions.length === 0) return;
  const plural = positions.length > 1;
  getLogger("input").info(
    `column${plural ? "s" : ""} ${positions.join(", ")} of your CSV input ` +
      `had ${plural ? "names that held" : "a name that held"} invisible ` +
      `control characters, a class that includes the text-direction ones. ` +
      `The characters are ` +
      `gone from every name ` +
      `this read takes from the header: the ` +
      `name${plural ? "s" : ""} matched on, and the ` +
      `name${plural ? "s" : ""} sent to your partner where the exchange ` +
      `takes ${plural ? "them" : "it"} from the header. This read does not ` +
      `change a name declared outside the header: a linkage terms name or a ` +
      `metadata column name that holds these characters is refused when the ` +
      `document is read, and a standardization input or output name is not ` +
      `held to that rule. ` +
      `Where that left two columns with the same name, the later one was ` +
      `numbered to keep the two apart. Check that ` +
      `${plural ? "those columns" : "the column"} still ` +
      `${plural ? "read" : "reads"} the way your file names ` +
      `${plural ? "them" : "it"}; if not, edit the header row and run again.`,
  );
}

/** Name an input in a refusal message: a path as given, or stdin as what it is. */
export function describeInputSource(input: string): string {
  return input === "-" ? "the CSV read from stdin" : `the CSV input ${input}`;
}

// --- Linkage strategy selection ----------------------------------------------

/**
 * Apply the operator-selected linkage strategy onto CLI-authored default terms.
 * A no-op when `strategy` is undefined (the operator did not pass
 * `--linkage-strategy`, so the schema default the factory already set --
 * `cascade` -- stands) or when it already equals the terms' current value;
 * since CLI-authored default terms have `cascade`, in practice only an explicit
 * `single-pass` selection changes anything. Returns a fresh object so the
 * caller's input is not mutated. Shared by the two CLI commands that author fresh
 * terms (`invite` via {@link buildDataSpec}, `zero-setup` over its prepared
 * terms) so the selection is applied one way.
 */
export function withLinkageStrategy(
  terms: LinkageTerms,
  strategy: LinkageStrategy | undefined,
): LinkageTerms {
  if (strategy === undefined || strategy === terms.linkageStrategy)
    return terms;
  return { ...terms, linkageStrategy: strategy };
}

/**
 * Apply this party's own `deduplicate` selection onto CLI-authored default
 * terms. A no-op when the value already equals the terms' current one; since
 * CLI-authored default terms declare `false`, in practice only an explicit
 * `--deduplicate` changes anything. Returns a fresh object so the caller's
 * input is not mutated.
 *
 * Kept beside {@link withLinkageStrategy} because the two are applied together
 * over the same terms: the pair decides whether the run has a deduplicating
 * cardinality to match at all (`assertDeduplicateImplemented`), and a caller
 * applying one without the other would assert over half a selection.
 */
export function withDeduplicate(
  terms: LinkageTerms,
  deduplicate: boolean,
): LinkageTerms {
  if (deduplicate === terms.deduplicate) return terms;
  return { ...terms, deduplicate };
}

/**
 * Parse the optional `--linkage-strategy` flag to a validated
 * {@link LinkageStrategy}, or `undefined` when the operator did not select one
 * (the caller then leaves the authored terms at their `cascade` default). A
 * repeated flag is rejected by {@link singleValue} before its array value could
 * reach the enum check, and an unrecognized value is a clean {@link UsageError}
 * (exit 64), the same shape the CLI rejects other bad enum flags with (e.g.
 * `--log-level`). The rejected value is echoed verbatim like that path -- it is
 * the operator's own argument, not partner-controlled.
 */
export function parseLinkageStrategyFlag(
  argv: Arguments,
): LinkageStrategy | undefined {
  const raw = singleValue(argv, "linkage-strategy") as string | undefined;
  if (raw === undefined) return undefined;
  const parsed = LinkageStrategySchema.safeParse(raw);
  if (!parsed.success)
    throw new UsageError(
      `unrecognized linkage-strategy: ${raw}; expected cascade or single-pass`,
    );
  return parsed.data;
}

/**
 * The note shown when `single-pass` is selected (on the authoring side) or
 * included in an invitation (on the accepting consent prompt): single-pass is a
 * consented disclosure tradeoff, not a free speed-up. It discloses the sender's
 * full per-key value structure to the receiver -- the receiver observes matches
 * on less precise keys the cascade would have filtered out -- in exchange for a
 * round-trip count constant in the number of keys. The matched result is
 * identical either way. Shared by `invite` (selection time) and `accept`
 * (consent prompt) so the operator and the partner read the same framing, and
 * points at the operator-facing reference, not the internal design note.
 */
export function singlePassDisclosureNotice(): string {
  return (
    "single-pass linkage means one of you sends the other everything it " +
    "prepared for every linkage key at once, so that party also sees matches " +
    "on the weaker keys, not only the strongest. Which of you sends is " +
    "decided when the exchange runs, so it may be you. The matched result is " +
    "the same either way; what differs is how much your partner can observe " +
    "while it runs - a consented disclosure tradeoff for a round-trip count " +
    "that stays constant as keys are added, not a free speed-up. See " +
    "https://github.com/georgetown-mdi/alcove/blob/main/docs/" +
    "EXCHANGE_REFERENCE.md (linkage_terms.linkage_strategy)."
  );
}

/**
 * The note a consent surface prints under the linkage strategy: the
 * single-pass disclosure note for a run that is single-pass in fact
 * (`runsSinglePassLink`), the count-only statement for `psi-c` terms declaring
 * single-pass, which run the cascade's rounds, and none for a cascade.
 */
export function linkageStrategyNote(
  terms: Pick<LinkageTerms, "algorithm" | "linkageStrategy">,
): string | undefined {
  if (runsSinglePassLink(terms)) return singlePassDisclosureNotice();
  if (terms.linkageStrategy === "single-pass")
    return COUNT_ONLY_DECLARED_STRATEGY_STATEMENT;
  return undefined;
}

/** The input rows {@link buildDataSpec} infers a spec from. */
interface BuildDataSpecRows {
  rawRows: Array<CSVRow>;
  columns: string[];
  /** The 1-based positions this read removed control characters from
   * ({@link loadInputRows}'s own field), so the empty-name refusal below names
   * the removal. Required: an omitted list states the trailing-comma cause. */
  sanitizedColumnPositions: Array<number>;
}

/** The arguments of {@link buildDataSpec}. */
interface BuildDataSpecArgs {
  terms?: LinkageTerms;
  identity: string;
  rows?: BuildDataSpecRows;
  dateInputFormat?: string;
  linkageStrategy?: LinkageStrategy;
  ruleSet?: BuiltInLinkageRuleSet;
  listColumns?: ReadonlyArray<string>;
}

/** A {@link ResolvedDataSpec} inferred from input rows. */
export type InferredDataSpec = ResolvedDataSpec & {
  metadata: Metadata;
  standardization: Standardization;
};

/**
 * Resolve the exchange-data portion of a config.
 *
 * - With input rows: infer metadata, then either infer linkage terms (invite,
 *   `terms` undefined) or use the supplied terms (accept), and derive the default
 *   standardization over both; the spec includes all three. A linkage field the
 *   input columns cannot bind simply gets no transformation, and naming those
 *   fields to the operator belongs to the satisfiability pre-flight
 *   (`checkLinkageSatisfiability`), which runs before this.
 * - Without input rows (accept with no input file): `terms` is required and the
 *   spec is just those terms.
 *
 * `linkageStrategy`, when given, is applied ONLY to terms this function authors
 * from the defaults (the invite infer-from-input and online paths, where `terms`
 * is absent); it is the operator's `--linkage-strategy` selection. When `terms`
 * is supplied (accept derives them from the invitation, which already has the
 * agreed strategy), the selection is not applied -- the partner's choice stands.
 * Absent (or `cascade`) leaves the default strategy untouched.
 *
 * `ruleSet`, when given, is the built-in rule set the terms this function
 * authors are drawn from; it is the default set otherwise, and it is ignored
 * where `terms` are supplied, which were drawn from whatever their author drew
 * them from.
 *
 * `dateInputFormat`, when given, is the DOB date-input format the caller already
 * inferred (via `inferDateInputFormatFromSource`, from a bounded sample) and
 * short-circuits this function's own inference from `rawRows`. `init` uses it
 * because its bounded read has no full row set to scan; the invite/accept paths
 * omit it and this function infers the format from their full `rawRows`.
 *
 * `listColumns`, when given, names input columns the metadata lists, not sent,
 * where inference leaves them out ({@link metadataListingColumns}). Every name
 * must be a column of `rows`; the caller refuses one that is not.
 *
 * Given `rows`, the spec always states its metadata and standardization, and
 * the return type says so.
 */
export function buildDataSpec(
  args: BuildDataSpecArgs & { rows: BuildDataSpecRows },
): InferredDataSpec;
export function buildDataSpec(args: BuildDataSpecArgs): ResolvedDataSpec;
export function buildDataSpec(args: BuildDataSpecArgs): ResolvedDataSpec {
  const { terms, identity, rows, linkageStrategy } = args;
  const ruleSet = args.ruleSet ?? DEFAULT_LINKAGE_RULE_SET;

  if (rows === undefined) {
    if (terms === undefined)
      // Unreachable through the CLI (offline invite always has input, accept
      // always has terms); guards a direct caller against an empty spec
      // (onlineBootstrap.test.ts, "buildDataSpec: neither terms nor input rows
      // is refused rather than yielding an empty spec").
      throw new InternalConsistencyError(
        "buildDataSpec requires either terms or input rows",
      );
    return { linkageTerms: terms };
  }

  const metadata =
    args.listColumns === undefined
      ? inferMetadata(rows.columns, rows.sanitizedColumnPositions)
      : metadataListingColumns(
          inferMetadataForEveryColumn(
            rows.columns,
            rows.sanitizedColumnPositions,
          ),
          args.listColumns,
        );
  const linkageTerms =
    terms ??
    withLinkageStrategy(
      linkageTermsFromRuleSet(ruleSet, identity, metadata),
      linkageStrategy,
    );

  const dobCol = linkageDateOfBirthColumn(metadata);
  const dateInputFormat =
    args.dateInputFormat ??
    (dobCol !== undefined
      ? inferDateFormat(columnValues(rows.rawRows, dobCol.name))
      : undefined);

  const standardization = getDefaultStandardization(metadata, linkageTerms, {
    dateInputFormat,
  });
  return { linkageTerms, metadata, standardization } satisfies InferredDataSpec;
}

/**
 * The metadata {@link inferMetadata} gives, with an entry for each column
 * named in `listColumns` that inference leaves out: its inferred type,
 * `role: payload` and `is_payload: false`, so it is listed and not sent, and
 * setting `is_payload: true` sends it. `everyColumn` is
 * {@link inferMetadataForEveryColumn} over the same header. Every other column
 * is exactly as inference has it, so the columns sent are inference's. A name
 * `everyColumn` does not hold adds nothing.
 *
 * @internal exported for testing
 */
export function metadataListingColumns(
  everyColumn: Metadata,
  listColumns: ReadonlyArray<string>,
): Metadata {
  const listed = new Set(listColumns);
  return everyColumn.flatMap((column): Metadata => {
    if (column.role !== "ignored") return [column];
    return listed.has(column.name)
      ? [{ ...column, role: "payload", isPayload: false }]
      : [];
  });
}

/** Build a {@link PreparedExchange} for an online run from a resolved spec. */
export function prepareForOnlineExchange(
  dataSpec: ResolvedDataSpec,
  identity: string,
  rows: { rawRows: Array<CSVRow>; columns: string[] },
): PreparedExchange {
  return prepareForExchange(
    dataSpec as ExchangeDataSpec,
    identity,
    rows.rawRows,
    rows.columns,
  );
}

// --- Online exchange ---------------------------------------------------------

/** What {@link runOnlineBootstrap} resolves with. */
export interface OnlineBootstrapResult {
  /** The run's outcome, as {@link RunProtocolResult.outcome} states it. */
  outcome: RunProtocolResult["outcome"];
  /** The config write's failure, when the hook could not write it. */
  configWriteError?: unknown;
}

// The note for a run that wrote or kept its configuration and then read its
// partner's abort. A check that refuses on one side only (the acceptor's
// deduplicate check, the receiving side's payload-fill confirmation) leaves
// the partner a key file and no configuration to retry from; the partner's
// run states which step it needs.
function partnerEndedAfterConfigurationNote(params: {
  config: string;
  key: RotatedKeyWords;
  accepting: boolean;
}): string {
  const { config, key, accepting } = params;
  const startOver = accepting
    ? `run 'alcove accept' on the new invitation your partner sends, ` +
      `which replaces the key ${key.place} in place`
    : `delete ${key.location}, then run 'alcove invite' without a URL to ` +
      `make a new invitation from ${config}`;
  return (
    `Your partner ended the exchange after the terms were exchanged. The ` +
    `configuration at ${config} and the rotated key ${key.place} ${key.kept}. ` +
    `If your partner's run says to start again from a new invitation, ` +
    `${startOver}. Otherwise, retry with 'alcove exchange'.`
  );
}

/** How the recovery notes name where the run saved its rotated key. */
interface RotatedKeyWords {
  /** The store's location, rendered for display. */
  location: string;
  /** "at" or "in" the location. */
  place: string;
  /** What the configuration and the key are, together. */
  kept: string;
}

function rotatedKeyWords(keyStore: KeyStore): RotatedKeyWords {
  const location = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(keyStore.location),
  );
  return keyStore.kind === "file"
    ? { location, place: `at ${location}`, kept: "are on disk" }
    : { location, place: `in ${location}`, kept: "are saved" };
}

/**
 * Run the connect -> key exchange -> exchange path shared by online invite
 * and online accept, persisting the config once the terms exchange and the
 * checks after it have passed. `runProtocol` opens the connection, completes
 * the handshake with `sharedSecret`/`expires`, writes the rotated (persistent,
 * no-expiry) token to `keyPath` inside the terms exchange, then -- via the
 * `onlineSetup.writeConfig` step passed below -- writes the config, and
 * finally runs the exchange.
 *
 * Persisting from that step (not after `runProtocol` returns) means a run whose
 * data exchange fails after it still leaves both the rotated key and the
 * config on disk, recoverable without re-inviting; a run that ends before it
 * -- a failed handshake, or terms either party refused at the terms exchange
 * or a check after it -- never reaches it, so it leaves no config.
 * A config-write failure is non-fatal -- the exchange still runs -- and is
 * returned as `configWriteError` rather than claiming the config was saved.
 *
 * Every persistence this path can lose without losing the exchange -- that
 * config write and the reuse path's consent-record refreshes -- reports through
 * {@link reportPersistenceLoss}: the human log states the cause, the
 * machine-interface stream sends a `warning`, and the process exits
 * `PERSISTENCE_LOSS_EXIT_CODE` rather than a clean 0 an unattended
 * supervisor would read as a fully provisioned setup.
 *
 * When the exchange itself fails after the config was already written, this
 * function logs that the config and key are on disk -- so the user retries with
 * `alcove exchange` rather than re-inviting -- and then rejects with the
 * exchange error (the handler's error path reports the error itself). A run
 * the partner's abort ended gets a note naming both steps, starting over and
 * retrying, since the partner may hold no configuration. The note is logged
 * only when the config write actually succeeded, so a write failure followed
 * by an exchange failure never claims a config that is not there.
 * A run that saved the rotated key and stopped before the configuration step
 * gets the step for what it left from `runProtocol`, which takes this run's
 * configuration as `onlineSetup`. A run a signal cut short resolves with
 * `outcome: "interrupted"` after the same note, and the caller writes no
 * completion summary for it.
 *
 * The persisted config holds the plain `connection` (no `authentication`);
 * `saveConfig` strips any shared-secret material regardless. A budget that
 * bounds this run alone (`runOnlyPeerTimeoutSeconds`) is applied to the live
 * connection below and to nothing else, so it reaches neither write.
 *
 * With `reuseExistingConfig`, the config write is skipped: the accept path has
 * already reconciled a pre-existing config against the invitation and the URL,
 * so its connection, linkage, and operator content stand (the rotated key is
 * still saved by `runProtocol`). The acceptance's own machine-managed consent
 * record -- the partner's declared deduplicate -- is the exception, refreshed
 * surgically in place. Otherwise
 * the hook re-gates the config path immediately before writing, matching the
 * offline path's `provisionConfigAndKey` re-gate, and reports a conflict as a
 * non-fatal `configWriteError` rather than aborting the already-completed
 * exchange.
 */
export async function runOnlineBootstrap(params: {
  connection: ProtocolConnectionConfig;
  dataSpec: ResolvedDataSpec;
  prepared: PreparedExchange;
  sharedSecret: string;
  expires: string | undefined;
  keyPath: string;
  /**
   * The store the rotated secret is saved in, holding nothing before the run:
   * the Vault secret the `key_store` of the kept configuration, or of the one
   * `dataSpec` writes, names, opened. Absent, the key file at `keyPath`.
   */
  keyStore?: KeyStore;
  configPath: string;
  output: string | undefined;
  /**
   * The field delimiter this run's result CSV is written with -- the one its
   * input was read by. Omit it, or choose detection, to write commas. The
   * configuration this bootstrap saves records it through `dataSpec`, so a
   * later recurring `alcove exchange` reads and writes by the same delimiter
   * with no flag.
   */
  csvDelimiter?: string;
  verbosity: number;
  loggerName: string;
  /**
   * The `--log-file` path this command's diagnostics were redirected to, or
   * `undefined` when they go to stderr. Threaded to runProtocol, whose PSI
   * progress display draws its live line only on a terminal it shares with
   * them.
   */
  logFile?: string;
  writeRecord?: boolean;
  /** `--sweep-exchange-files` and `--force-retain-sweep`, as `alcove
   * exchange` takes them (see protocol.FileSyncRuntimeOptions). */
  sweepExchangeFiles?: boolean;
  forceRetainSweep?: boolean;
  /**
   * `--event-stream`: emit the opt-in NDJSON machine-interface stream on fd 3
   * for the online exchange (see protocol.FileSyncRuntimeOptions and
   * docs/spec/CLI_EVENTS.md): the emitter the command opened, or the flag,
   * which this bootstrap opens before its host-key step. Either way the
   * emitter is handed to runProtocol. Undefined/false on the offline
   * invite/accept paths, which never reach runProtocol.
   */
  eventStream?: boolean | EventStreamEmitter;
  /**
   * `--allow-memory-shortfall`: warn rather than refuse a run whose matching
   * and input need more memory than the process has (see checkRunMemoryBudget
   * in run/prepare.ts).
   */
  allowMemoryShortfall?: boolean;
  /**
   * Keep a pre-existing, already-reconciled config: skip the config write, and
   * refresh only the acceptance's machine-managed consent records in place.
   */
  reuseExistingConfig?: boolean;
  /**
   * The online ACCEPTOR's terms-side commitment for THIS acceptance: the
   * `deduplicate` the invitation declared for the INVITING party's own side
   * (`token.linkageTerms.deduplicate`), recorded as the config's
   * `expectedPartnerDeduplicate` so a later recurring `alcove exchange` refuses a
   * partner presenting any other value at the terms exchange
   * (assertPresentedDeduplicateMatchesInvitation) -- the online sibling of the
   * offline-accept persistence. Known before the exchange, so it rides the
   * acceptance hook's first write on a fresh config and a surgical in-place
   * refresh of the kept config on the reuse path.
   *
   * `undefined` is a caller with no declaration to bind -- the online INVITER,
   * which accepted nothing -- and persists no field, leaving whatever the config
   * already has. The linkage-terms schema makes `deduplicate` mandatory, so an
   * acceptance always passes a boolean and never lands the config unbound.
   */
  expectedPartnerDeduplicate?: boolean;
  /**
   * The online ACCEPTOR's pin of the inviter's signing fingerprint, where the
   * invitation states one: written as `signing.partner_fingerprint` in the
   * acceptance hook's first write. Not written on the reuse path, whose caller
   * pins the kept config before the run starts. Absent, no pin is written.
   */
  inviterSigningFingerprint?: string;
  /**
   * The online ACCEPTOR's own signing identity: the run signs with
   * `persist`, and a fresh configuration is written signing with
   * `identityFile`, as given, or with no path where the identity is at the
   * default location. Absent, the run does not sign.
   */
  acceptorSigning?: { persist: SigningPersist; identityFile?: string };
  /**
   * The arrival wait THIS run alone is bounded by, in seconds: the online
   * inviter's `--accept-timeout`, which bounds its wait for the partner at the
   * rendezvous. Applied to the live connection here and to nothing that is
   * written, so the configuration this bootstrap saves has only the budget its
   * `connection` already holds -- the operator's own `--peer-timeout`, or none,
   * in which case a later recurring `alcove exchange` takes the documented
   * `peer_timeout_ms` default rather than a wait sized for one interactive
   * setup. Absent for a caller whose run budget and persisted
   * budget are the same value (the online acceptor), which needs no override.
   */
  runOnlyPeerTimeoutSeconds?: number;
  /**
   * The start-mode `server.provision` block `connection` states, with its auth
   * `@path` references already read by the command's argument parsing
   * (`serverProvisionRead`), so an unreadable file ends the command before it
   * prints an invitation. `connection` keeps the references, which the
   * configuration saved below records.
   */
  provision?: ServerProvision;
  /** Values behind `connection`'s `@path` references when the caller already read them; absent, read here. */
  credentials?: ResolvedConnectionCredentials;
  /**
   * Whether the operator is there to answer a question: set, a run that fills
   * `payload.receive` from the partner's declared send set, holding no list of
   * the columns it receives, first asks whether to take them
   * (`payloadReceiveFillConfirmation`). Absent or false, it takes them without
   * asking.
   */
  interactive?: boolean;
  /**
   * The command's unfiltered writer (`ConfiguredLogging.writePlainLine`),
   * which an unattended run's fill notice goes through so it reaches stderr
   * or the `--log-file` at every `--log-level`.
   */
  writePlainLine: (line: string) => void;
  /** See {@link RunProtocolOptions.onSignalingRegistered}. */
  onSignalingRegistered?: () => void;
}): Promise<OnlineBootstrapResult> {
  // `connection` is already narrowed to the channels runProtocol supports
  // (ProtocolConnectionConfig); authentication is passed to runProtocol on its
  // own parameter rather than embedded in the connection config.
  const keyStore = params.keyStore ?? fileKeyStore(params.keyPath);
  const auth: AuthPersist = {
    sharedSecret: params.sharedSecret,
    expires: params.expires,
    keyStore,
    saveKeyFileExclusively: true,
    invitationVerifier: await deriveHistoryVerifier(params.sharedSecret),
  };

  // Read the files any `@path` credential ref names, holding the values aside
  // rather than applying them: params.connection must keep the reference so the
  // saveConfig in the hook below persists it and not the secret. A missing,
  // unreadable, or empty referenced file is a UsageError (exit 64) decided from
  // this party's own filesystem, so it is checked here rather than after the
  // host-key step below, whose first-use probe opens a real transport to the
  // server.
  const credentials =
    params.credentials ?? readConnectionCredentials(params.connection);
  const provision = startModeProvisionAsRead(
    params.connection,
    params.provision,
  );
  // Hold the machine-interface stream here rather than leaving it to
  // runProtocol: this bootstrap's own persistence losses (both hooks below)
  // must ride the same fd-3 channel as the run's terminal result event, and
  // runProtocol drives the emitter but does not hand it to a hook. preflightRun
  // opens it where the command has not, and makes runProtocol's own local
  // checks -- the shared secret and its key-file path, the memory the round
  // needs, the first round's size, and the webrtc rendezvous -- so each, like
  // the non-interactive host-key refusal after it, comes before the wake call
  // and the host-key probe, as in `alcove exchange`.
  const hostKeyPersistence: HostKeyPersistence = params.reuseExistingConfig
    ? { mode: "write-now", configPath: params.configPath }
    : { mode: "save-with-config", configPath: params.configPath };
  const signing = params.acceptorSigning?.persist ?? null;
  const {
    eventStream,
    signingWithoutRecordWarned,
    undeclaredColumnsWarned,
    memoryBudgetReported,
  } = await preflightRun({
    connection: params.connection,
    auth,
    prepared: params.prepared,
    output: params.output,
    signing,
    writeRecord: params.writeRecord,
    verbosity: params.verbosity,
    loggerName: params.loggerName,
    logFile: params.logFile,
    eventStream: params.eventStream,
    allowMemoryShortfall: params.allowMemoryShortfall,
  });
  assertHostKeyTrustCanBeEstablished(params.connection, hostKeyPersistence);

  await wakeServerThrough(provision, getLogger(params.loggerName));

  // Establish first-use SSH host-key trust before connecting, on the ORIGINAL
  // params.connection so the pin reaches both the live connect (via the clone
  // below) and the persisted config. A pinned connection is a no-op; an unpinned
  // one prompts on a TTY (online invite/accept are interactive) and fails closed
  // otherwise. When reusing a pre-existing config the configuration step does
  // not re-write it, so the pin is written in place now (write-now); a fresh
  // config instead defers the mutation to its saveConfig (save-with-config), so a
  // failure before that step runs leaves the pin unwritten and the next attempt
  // re-prompts (still failing closed, never silently downgraded).
  await establishHostKeyTrust(params.connection, {
    verbosity: params.verbosity,
    loggerName: params.loggerName,
    persistence: hostKeyPersistence,
  });

  // The connection this run dials: params.connection with the credential values
  // read above applied and this run's own peer budget on top; params.connection
  // itself keeps neither, so the saveConfig in the step below persists the
  // `@path` reference (not the secret) and no run-only wait. Cloned HERE rather
  // than at the read, so the host-key step's just-written pin rides into the
  // live connect. The budget goes through applyConnectionOverrides for its
  // cloning: required because the credential application returns a non-sftp
  // connection as-is, and mutating that would put the run-only budget straight
  // into what is persisted. The cast is safe: it only restores the
  // ProtocolConnectionConfig narrowing that both widen to ConnectionConfig, and
  // neither changes the channel.
  const liveConnection = applyConnectionOverrides(
    applyConnectionCredentials(params.connection, credentials),
    { options: { peerTimeout: params.runOnlyPeerTimeoutSeconds } },
  ) as ProtocolConnectionConfig;

  // Set inside the configuration step once saveConfig returns, so the catch
  // below can tell a "config is on disk, retry without re-inviting" recovery
  // from a run where the config write never succeeded (the step threw, or the
  // run never reached it).
  let configWritten = false;
  // Set at the very top of the configuration step, before the reuse
  // early-return. runProtocol invokes it only once this side's terms exchange
  // has completed, which saves the rotated key, so reaching it is proof the
  // key is on disk. The reuse branch keeps a pre-existing config and writes no
  // fresh one (configWritten stays false), so without this flag the catch
  // below could not tell a reuse run that reached the step (key saved) from
  // one that ended earlier -- and would falsely promise `alcove exchange`
  // recovery in the latter.
  let keyPersisted = false;
  const logRecoveryNoteIfOnDisk = (err?: unknown): void => {
    if (!(configWritten || (params.reuseExistingConfig && keyPersisted)))
      return;
    const config = redactAndRenderOperatorSuppliedText(
      operatorSuppliedText(params.configPath),
    );
    const key = rotatedKeyWords(keyStore);
    getLogger(params.loggerName).error(
      firstLinkBehindTransportWraps(err) instanceof PeerAbortError
        ? partnerEndedAfterConfigurationNote({
            config,
            key,
            accepting: params.expectedPartnerDeduplicate !== undefined,
          })
        : `the configuration at ${config} and the rotated key ${key.place} ` +
            `${key.kept}; retry with 'alcove exchange' to recover without ` +
            `re-inviting.`,
    );
  };
  try {
    const runResult = await runProtocol({
      connection: liveConnection,
      auth,
      prepared: params.prepared,
      output: params.output,
      csvDelimiter: params.csvDelimiter,
      verbosity: params.verbosity,
      loggerName: params.loggerName,
      logFile: params.logFile,
      writeRecord: params.writeRecord,
      signing,
      signingWithoutRecordWarned,
      undeclaredColumnsWarned,
      memoryBudgetReported,
      arrivalWait:
        params.runOnlyPeerTimeoutSeconds === undefined
          ? "exchange"
          : "online-invitation",
      onSignalingRegistered: params.onSignalingRegistered,
      writeOutcomeLine: outcomeLineWriter(
        getLogger(params.loggerName),
        params.writePlainLine,
      ),
      onlineSetup: {
        configPath: params.configPath,
        kept: params.reuseExistingConfig === true,
        // Persist the configuration once the terms are agreed on: runProtocol
        // invokes this once, after this side's terms exchange and the checks
        // after it have passed, and before any linkage key or payload row
        // moves. Writing here (rather than after runProtocol returns) means a
        // data-exchange failure after that leaves both the rotated key and the
        // config on disk -- no re-invite needed to recover.
        //
        // saveConfig is synchronous, so `configWritten` is set only after the
        // write has completed, and a failed write throws before it -- what
        // runProtocol's configWriteError and the catch below depend on. If
        // saveConfig is ever made async, this step must become `async` and
        // `await` the call: an unawaited async saveConfig would set
        // `configWritten` before the write settles, so a rejected write would
        // resolve cleanly and masquerade as a success.
        writeConfig: () => {
          // Reaching this step means runProtocol already saved the rotated key
          // (the terms exchange did so before this call). Record that before
          // the reuse early-return so the recovery message below is gated on
          // the key actually being on disk.
          keyPersisted = true;
          if (params.reuseExistingConfig) {
            // The reconcile check already confirmed the pre-existing config
            // agrees with the invitation and URL; its connection and linkage
            // blocks are kept untouched. The rotated key is saved by
            // runProtocol above; no fresh config is written here, so
            // `configWritten` stays false.
            //
            // The machine-managed consent record is the exception, refreshed
            // surgically in place: leaving a prior acceptance's value stale
            // would false-abort the next recurring exchange against an honest
            // partner. A lost write is not fatal -- the kept config retains
            // its prior state. Its presence marks an acceptance, whose
            // declaration the operator has just consented to; the inviter
            // never reaches it.
            if (params.expectedPartnerDeduplicate !== undefined)
              writeAcceptanceRecordReportingLoss(
                params.configPath,
                params.expectedPartnerDeduplicate,
                {
                  log: {
                    warn: (message: string) =>
                      getLogger(params.loggerName).warn(message),
                  },
                  eventStream,
                },
              );
            // Unlike the offline path and the non-reuse branch below, there is
            // no config re-gate here: runProtocol already rotated and saved the
            // key before invoking this step, so a config deleted during the
            // handshake window is unpreventable. That window is the documented
            // immaterial single-user TOCTOU (see assertNoProvisionConflicts).
            return;
          }
          // Re-gate immediately before writing: a config that appeared
          // between the pre-network conflict check and now must not be
          // silently overwritten, consistent with the offline path's
          // provisionConfigAndKey re-gate. The terms exchange has already
          // completed and the rotated key is saved, so this throw becomes a
          // non-fatal configWriteError (caught by runProtocol's step
          // handling) rather than aborting the exchange.
          const configAppearedLate = (): UsageError => {
            const message = messageWithOperatorText`refusing to overwrite ${operatorSuppliedText(
              params.configPath,
            )}: a file appeared there after the initial conflict check. The rotated key was saved. ${configAppearedLateStep(
              params.configPath,
            )}`;
            return markConfigAppearedLate(
              keepOperatorSuppliedText(new UsageError(message.text), message),
            );
          };
          if (detectFileConflicts([params.configPath]).length > 0)
            throw configAppearedLate();
          const firstConfig: ExchangeSpec = {
            connection: params.connection,
            ...params.dataSpec,
            // The acceptance's terms-side commitment, known before the
            // exchange: the invitation declared the inviter's cardinality side
            // and the consent surface stated it, so a later recurring run
            // refuses a partner presenting anything else. Absent for the
            // inviter, which accepted no declaration.
            ...(params.expectedPartnerDeduplicate !== undefined
              ? {
                  expectedPartnerDeduplicate: params.expectedPartnerDeduplicate,
                }
              : {}),
            ...(params.inviterSigningFingerprint !== undefined
              ? {
                  signing: acceptedSigningBlock(
                    params.inviterSigningFingerprint,
                    params.acceptorSigning,
                  ),
                }
              : {}),
          };
          try {
            saveConfig(params.configPath, firstConfig, {
              exclusive: true,
              log: getLogger(params.loggerName),
            });
          } catch (err) {
            if (err instanceof FileExistsError) throw configAppearedLate();
            throw err;
          }
          configWritten = true;
          if (params.inviterSigningFingerprint !== undefined) {
            const notice = acceptedPinNotice(
              "set",
              params.inviterSigningFingerprint,
              params.configPath,
            );
            if (notice !== undefined) getLogger(params.loggerName).info(notice);
          }
        },
      },
      // The machine stream opened above is undefined when the flag is off,
      // which is runProtocol's own "no stream" state.
      fileSyncRuntime: {
        sweepExchangeFiles: params.sweepExchangeFiles,
        forceRetainSweep: params.forceRetainSweep,
        eventStream,
      },
      // Record a receive list the run fills into the configuration the step
      // above wrote or kept. A run whose configuration write failed has none
      // to record into, so it stops before any data moves, as a failed record
      // does.
      recordPayloadReceiveFill: (columns) => {
        if (configWritten || params.reuseExistingConfig === true) {
          persistFilledPayloadReceive(params.configPath, columns);
          return;
        }
        const message = messageWithOperatorText`the payload columns your partner declares it sends could not be recorded as linkage_terms.payload.receive, because ${operatorSuppliedText(
          params.configPath,
        )} was not written, so the run stopped before any data moved. Resolve the configuration write error reported above and run again.`;
        throw keepOperatorSuppliedText(
          new OperatorConfigError(message.text),
          message,
        );
      },
      payloadReceiveFillNotice: (columns) =>
        reportPayloadReceiveFill({
          columns,
          recordedIn: params.configPath,
          unattendedWriter:
            params.interactive === true ? undefined : params.writePlainLine,
          eventStream,
          log: getLogger(params.loggerName),
        }),
      onPayloadReceiveFill: payloadReceiveFillConfirmation({
        configPath: params.configPath,
        configWrittenAfterChecks: params.reuseExistingConfig !== true,
        interactive: params.interactive === true,
        log: getLogger(params.loggerName),
      }),
    });

    if (runResult.outcome === "interrupted") {
      logRecoveryNoteIfOnDisk();
      return { outcome: "interrupted" };
    }
    return {
      outcome: "completed",
      configWriteError: runResult.configWriteError,
    };
  } catch (err) {
    // When the configuration step ran and BOTH the config and the rotated key
    // are on disk, tell the user to retry with `alcove exchange` rather than
    // re-invite, at error level beside the error the handler reports. A run
    // that ended before that step gets its next step from runProtocol. A
    // rotated secret one side could not save leaves the two on different
    // secrets, and the error states the new invitation instead.
    if (!isNoHealSaveFailure(err)) logRecoveryNoteIfOnDisk(err);
    throw err;
  }
}

/**
 * Log the post-exchange outcome of an online invite/accept run. On a clean run
 * both files were written. When a pre-existing config was reused
 * (`reuseExistingConfig`), the message reflects that: the rotated key was saved
 * and the config was kept, refreshed only in its machine-managed consent
 * records. When the config write failed at acceptance (`configWriteError` set),
 * the rotated key was still saved but the config was not; the underlying error
 * was already logged at error level by `runProtocol`, so this only corrects the
 * summary and points back to it. The failure summary is logged at `error`, not
 * `warn`, so it stays visible alongside the error it references.
 *
 * An interrupted run gets no summary: the signal handler reports it, and
 * nothing here may say a file was saved that the run did not write.
 *
 * This is the human summary only: it moves no process state. The exit code a
 * wrapper gates on to catch a half-provisioned setup (a rotated key with no
 * configuration) is `PERSISTENCE_LOSS_EXIT_CODE`, set by `runProtocol` at the
 * failure itself, not by this function.
 */
export function logOnlineBootstrapOutcome(
  log: ReturnType<typeof getLogger>,
  params: {
    outcome: OnlineBootstrapResult["outcome"];
    configFile: string;
    keyFile: string;
    /** The store the run saved its key in, where it is not the key file. */
    keyStore?: KeyStore;
    configWriteError?: unknown;
    reuseExistingConfig?: boolean;
  },
): void {
  if (params.outcome === "interrupted") return;
  const inStore =
    params.keyStore !== undefined && params.keyStore.kind !== "file";
  // " to PATH" or " in LOCATION", after "saved".
  const keyPlace = `${inStore ? " in" : " to"} ${redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(
      inStore && params.keyStore !== undefined
        ? params.keyStore.location
        : params.keyFile,
    ),
  )}`;
  const keepPrivate = inStore ? "" : " Keep the key file private.";
  if (params.reuseExistingConfig && params.configWriteError === undefined) {
    // Reuse skips the config write, so there is normally no configWriteError; the
    // existing config stands and only the rotated key was saved. The
    // `configWriteError === undefined` guard makes that invariant explicit: a
    // contradictory error here is not swallowed as success but falls through to
    // the error branch below.
    log.info(
      `exchange complete; reused the existing configuration at ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(params.configFile),
      )} and saved the rotated key${keyPlace}.${keepPrivate}`,
    );
    return;
  }
  if (params.configWriteError === undefined) {
    log.info(
      `exchange complete; saved config to ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(params.configFile),
      )} and the rotated key${keyPlace}.${keepPrivate}`,
    );
    return;
  }
  // Both sentences below name the same path, and it is the operator's own, so
  // it renders once as they typed it rather than escaped per mention.
  const configFileDisplay = redactAndRenderOperatorSuppliedText(
    operatorSuppliedText(params.configFile),
  );
  if (isConfigAppearedLate(params.configWriteError)) {
    log.error(
      `exchange complete and the rotated key was saved${keyPlace}, but a ` +
        `file appeared at ${configFileDisplay} after the initial ` +
        `conflict check, so the configuration was not written. ` +
        `${configAppearedLateStepShown(params.configFile)}${keepPrivate}`,
    );
    return;
  }
  log.error(
    `exchange complete and the rotated key was saved${keyPlace}, ` +
      `but the configuration could not be written to ${configFileDisplay} ` +
      `(its cause was logged when the write failed). The rotated key is saved, ` +
      `so you do not need to re-invite: recreate ${configFileDisplay} to ` +
      `match your connection and linkage settings before running a recurring ` +
      `'alcove exchange'.${keepPrivate}`,
  );
}

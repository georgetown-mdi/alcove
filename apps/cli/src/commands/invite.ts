import type { Argv, Arguments } from "yargs";

import {
  MAX_RELAY_LOCATOR_URL_LENGTH,
  safeParseConnectionConfig,
  statesServerHost,
  MAX_RELAY_LOCATOR_URLS,
  readRelayUrlValue,
  safeParseConnectionConfigAwaitingAddress,
} from "@alcove/connection-settings/connection";
import { CONNECTION_BLOCK_NOTICE } from "@alcove/core/config/connectionGuidance";
import {
  MAX_FOLDER_NAME_LENGTH,
  isBareFolderName,
  lastPathSegment,
} from "@alcove/core/config/folderName";
import {
  encodeInvitation,
  INVITATION_ACCEPT_ROUTE_PATH,
  INVITATION_LIFETIME_SECONDS,
  MAX_INVITATION_LIFETIME_SECONDS,
  invitationExpires,
} from "@alcove/core/config/invitation";
import { termsStatingDeclaredPayloadSend } from "@alcove/linkage-terms/metadata";
import {
  hostForAuthority,
  provisionEndpointLabel,
  serverProvisionOf,
  withProvisionedServerAddress,
} from "@alcove/core/config/serverProvision";
import { sftpRelayUrlRefusal } from "@alcove/connection-settings/sftpRelayUrl";
import { DEFAULT_PEER_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import { assertTermsRunnable } from "@alcove/core/exchange";
import { assertDisclosedNamesCarriable } from "@alcove/core/payloadExchange";
import { computeCertificateFingerprint } from "@alcove/core/records/signingIdentity";
import { isBareSignalingHost } from "@alcove/core/rendezvous";
import { getLogger } from "@alcove/untrusted-text/logger";
import { operatorSuppliedText } from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderOperatorSuppliedText,
  redactAndSanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { isWebAppAddress } from "@alcove/core/webAppSignaling";
import type {
  ConnectionConfig,
  FileDropConnectionConfig,
  SFTPConnectionConfig,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/core/config/invitation";
import type { KeyStoreConfig } from "@alcove/core/config/keyStore";
import type {
  LinkageStrategy,
  LinkageTerms,
  Payload,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { ProvisionedServerAddress } from "@alcove/core/config/serverProvision";
import type { PreparedExchange } from "@alcove/core/exchange";

import {
  assertRunConfigWritesUnanchored,
  configPlaceholderFields,
  csvDelimiterForRun,
  loadConfigCompleteFileSyncConnection,
  loadConfigLinkageSource,
  loadConfigProvisionedSFTPConnection,
  loadConfigSigning,
  loadConfigWebRTCConnection,
  persistProvisionedServerAddress,
  persistStatedPayloadSend,
  PROVISIONED_SERVER_ADDRESS_WRITES,
  replacedPayloadSendWarning,
} from "../config";
import type {
  FileSyncConnectionAwaitingAddress,
  SFTPConnectionAwaitingAddress,
  WebRTCConnectionAwaitingAddress,
} from "../config";
import { invitedKeyContents } from "../keyFile";
import type { KeyStore } from "../keyStore";
import {
  addKeyStoreOptions,
  keyStoreFromFlags,
  withKeyStoreConfig,
  openEmptyKeyStore,
  refuseKeyStoreFlagsBesideKeptConfig,
} from "../keyStoreOptions";
import {
  assertPathsSavable,
  resolveConfigFilePath,
  resolveProvisionPaths,
} from "../config/configFilePaths";
import { loadConfigKeyStore } from "../config/loaders";
import { resolveIdentity, resolveInvitationIdentity } from "../partyIdentity";
import { loadCertificateModeIdentity } from "../certificateModeIdentity";
import {
  locateOwnSigningIdentity,
  signingWithLine,
  warnOfSigningIdentityLocation,
} from "../signingIdentityLocation";
import {
  createModeProvisionOf,
  createProvisionedServer,
} from "../serverProvision";
import { readConnectionCredentials } from "../util/atSignRefs";
import type { ResolvedConnectionCredentials } from "../util/atSignRefs";
import { DURATION_VALUE_HELP } from "../util/duration";
import { runOrExit } from "../util/exit";
import { openEventStream } from "../eventStream";
import {
  assertNoUnknownOptions,
  csvDelimiterFlag,
  durationFlagSeconds,
  MAX_TIMEOUT_SECONDS,
  singleValue,
} from "../util/flags";
import {
  declarePositionals,
  positionalsBeforeDoubleDash,
  refuseSurplusPositionals,
} from "../util/positionals";
import { configureLogging } from "../util/logging";
import { stdinAnswersPrompts } from "../util/prompt";
import { redactUrlCredentials } from "@alcove/connection-settings/urlComponents";
import {
  checkLinkageSatisfiability,
  COVER_REQUIRED_FIELD_TYPES,
  type LinkagePreflightMessaging,
} from "./linkagePreflight";
import {
  assertNoProvisionConflicts,
  provisionConfigAndStoredKey,
  provisionOfflineCommandFiles,
  type OfflineProvisioningCommand,
} from "./provision";
import {
  inviterConnectionFromURL,
  type InviterConnectionConfig,
  type InviterOwnRelay,
} from "../connectionFromUrl";
import { renderInvitationTermsDisclosure } from "../exchangeDisclosure";
import { consentSurfaceSink } from "../invitationDisplay";
import { linkageStrategyNote } from "../linkageStrategyNote";
import { resolveWebAppSignalingServer } from "../webAppSignaling";
import { withWebRTCPeerRole } from "../webrtcPeerRole";
import {
  brokerLocationFromConnection,
  DEFAULT_RENDEZVOUS_TIMEOUT_MS,
  WEBRTC_INVITATION_HOST_REFUSED,
} from "../connection/webrtc/weriftPeer";
import {
  addCommonBootstrapOptions,
  addCsvDelimiterOption,
  connectionOverridesFrom,
  addLinkageStrategyOption,
  parseCommonBootstrapArgs,
  warnConnectionPerPollShortInterval,
  warnLowPollingFrequency,
  warnOptionsOverridesIgnoredOffline,
  warnServerOverridesIgnoredOffline,
  warnUnsupportedFileSyncFlags,
  warnUnsupportedWebRTCServerFlags,
  type CommonBootstrapOptions,
} from "../optionDefinitions";
import { preflightOutputFolder } from "../resultFile";
import {
  buildDataSpec,
  connectionFromEndpoint,
  describeInputSource,
  endpointFromConnection,
  DEFAULT_ACCEPT_TIMEOUT_SECONDS,
  generateSharedSecret,
  loadInputRows,
  logOnlineBootstrapOutcome,
  looksLikeUrl,
  OWN_SPLIT_FOLDER_ARGUMENTS_TEMPLATE,
  parseLinkageStrategyFlag,
  prepareForOnlineExchange,
  runOnlineBootstrap,
  type ResolvedDataSpec,
} from "../onlineBootstrap";
import {
  assertBootstrapUrlPasswordStorable,
  BOOTSTRAP_CREDENTIAL_FLAGS,
  commandLineLiteralCredentials,
  warnIfCommandLineHoldsLiteralCredential,
} from "../literalCredentials";

// The invitation lifetime default and one-year ceiling are shared from
// @alcove/core (INVITATION_LIFETIME_SECONDS, MAX_INVITATION_LIFETIME_SECONDS) so
// the CLI and the web inviter cannot drift. The default lifetime is distinct from
// --accept-timeout, which bounds how long the inviter waits at the rendezvous,
// not how long the token stays valid; --expires-in overrides the default up to
// the ceiling (see the builder option).

const INVITE_OFFLINE_USAGE = "--identity IDENTITY [INPUT_FILE]";
const INVITE_ONLINE_USAGE =
  "--identity IDENTITY URL INPUT_FILE [OUTPUT_FOLDER]";
const INVITE_USAGE = [
  `${INVITE_OFFLINE_USAGE} (offline)`,
  `${INVITE_ONLINE_USAGE} (online)`,
];

export function builder(cmd: Argv): Argv {
  return addKeyStoreOptions(
    builderWithoutKeyStore(cmd),
    "keep the shared secret in Vault, not a key file, and write key_store " +
      "into the new configuration",
  );
}

function builderWithoutKeyStore(cmd: Argv): Argv {
  return addLinkageStrategyOption(
    addCommonBootstrapOptions(
      addCsvDelimiterOption(
        declarePositionals(
          cmd,
          {
            command: "invite",
            usage: INVITE_USAGE,
            optional: ["args"],
          },
          {
            // Capture all positionals into `args` (rather than relying on the
            // global `_`) and treat an unknown `-`-leading token as a positional,
            // so an input path is never misread as a flag. Scoped to this command
            // so the other commands' parsing is unaffected.
            "unknown-options-as-args": true,
          },
        ),
      )
        .positional("args", {
          type: "string",
          array: true,
          // Offline, INPUT_FILE is optional: linkage terms come from a pre-existing
          // config when one is present, and are inferred from INPUT_FILE otherwise.
          // Online still requires INPUT_FILE (the data to exchange).
          describe:
            "[INPUT_FILE] (offline), or URL INPUT_FILE [OUTPUT_FOLDER] (online)",
        })
        .usage(
          "Usage:\n" +
            "  $0 invite [options] [INPUT_FILE]                       (offline)\n" +
            "  $0 invite [options] URL INPUT_FILE [OUTPUT_FOLDER]     (online)\n\n" +
            "Offline: print an invitation to send your partner over a\n" +
            "channel you trust, and write the configuration and key file this\n" +
            "party keeps. Online: also connect, wait for the partner to\n" +
            "accept, and run the exchange. Offline, linkage terms are taken from a\n" +
            "pre-existing configuration file when present (the INPUT_FILE, if given,\n" +
            "is checked against it) and inferred from INPUT_FILE otherwise.\n\n" +
            "Online, URL is the web app's address (e.g. https://app.example.org/),\n" +
            "a ws:// or wss:// coordination server, or an sftp://, ssh://, or\n" +
            "file:// exchange directory.\n\n" +
            "INPUT_FILE may be `-` to read the CSV from stdin.",
        ),
    )
      .option("accept-timeout", {
        type: "string",
        describe:
          "online only: how long to wait for the partner to accept before " +
          `giving up (default: ${DEFAULT_ACCEPT_TIMEOUT_SECONDS}s, maximum: ` +
          `${MAX_TIMEOUT_SECONDS / 86_400}d). ` +
          DURATION_VALUE_HELP,
      })
      .option("expires-in", {
        type: "string",
        describe:
          "override the invitation lifetime (default: 1 hour, maximum: 365d). " +
          DURATION_VALUE_HELP,
      }),
    "invite",
  )
    .option("turn", {
      type: "string",
      describe:
        "online webrtc invitation only (an http://, https://, ws://, or " +
        "wss:// URL): a TURN relay url (turn: or turns:) " +
        "named in the invitation for your partner and saved as a " +
        "connection.turn entry. Each run signs in with a credential minted " +
        "from the shared secret, so the relay must accept those and the url " +
        "takes no username or credential. Separate several urls with commas, " +
        "or repeat the flag.",
    })
    .option("stun", {
      type: "string",
      describe:
        "online webrtc invitation only (an http://, https://, ws://, or " +
        "wss:// URL): a STUN server url (stun: or " +
        "stuns:) named in the invitation for your partner and saved in " +
        "connection.stun, in place of the built-in default. Separate several " +
        "urls with commas, or repeat the flag.",
    })
    .option("folder-name", {
      type: "string",
      describe:
        "invitation over a file:// URL or from a filedrop configuration " +
        "only: the name the invitation gives the shared folder (the inbound " +
        "folder of an inbound/outbound pair), in place of the last part of " +
        "its path. A single folder name, with no / or \\.",
    })
    .option("outbound-folder-name", {
      type: "string",
      describe:
        "invitation over a file:// URL with --outbound-path, or from a " +
        "filedrop configuration with inbound_path and outbound_path, only: " +
        "the name the invitation gives the outbound folder, in place of the " +
        "last part of its path.",
    })
    .option("sftp-relay", {
      type: "string",
      describe:
        "sftp invitation only: the wss:// url of the SFTP relay in front of " +
        "the server, which the invitation names so a partner using the web " +
        "app can reach the server (for example " +
        "wss://sftp-relay.example.org/sftp). Default: connection.sftp_relay " +
        "of the configuration; an online invitation saves it there. The " +
        "command itself connects over SSH and does not use it.",
    });
}

/**
 * Read `--sftp-relay` off parsed args: `undefined` when absent, a
 * {@link UsageError} naming the flag when repeated or refused by core's SFTP
 * relay url rule.
 *
 * @internal exported for testing
 */
export function sftpRelayFlag(argv: Arguments): string | undefined {
  const raw = singleValue(argv, "sftp-relay");
  if (raw === undefined) return undefined;
  const value = String(raw);
  const refusal = sftpRelayUrlRefusal(value, "--sftp-relay");
  if (refusal !== undefined) throw new UsageError(`${refusal.message}.`);
  return value;
}

/**
 * The invitation endpoint with `sftpRelay` named on it where both are sftp
 * and set; otherwise `endpoint` unchanged, with a notice when the flag was
 * given and the invitation names no sftp server.
 */
function withSftpRelay<T extends ConnectionEndpoint | undefined>(
  endpoint: T,
  sftpRelay: string | undefined,
  log: { info: (message: string) => void },
): T {
  if (sftpRelay === undefined) return endpoint;
  if (endpoint?.channel === "sftp")
    return { ...endpoint, relayUrl: sftpRelay } as T;
  log.info(
    "--sftp-relay applies only to an invitation that names an SFTP server: " +
      "one over an sftp:// or ssh:// URL, or an offline invitation from a " +
      "configuration whose sftp connection names its host, so it was ignored.",
  );
  return endpoint;
}

/**
 * The names an invitation gives a filedrop connection's folders in place of
 * the last part of each path, from `--folder-name` and
 * `--outbound-folder-name`.
 */
export interface InvitationFolderNames {
  folderName?: string;
  outboundFolderName?: string;
}

/**
 * Read `--folder-name` or `--outbound-folder-name` off parsed args, trimmed:
 * `undefined` when absent, a {@link UsageError} naming the flag when repeated
 * or not a single folder name.
 *
 * @internal exported for testing
 */
export function folderNameFlag(
  argv: Arguments,
  name: "folder-name" | "outbound-folder-name",
): string | undefined {
  const raw = singleValue(argv, name);
  if (raw === undefined) return undefined;
  const value = String(raw).trim();
  if (!isBareFolderName(value))
    throw new UsageError(
      `--${name} takes a single folder name, not a path. Give the folder's ` +
        "name alone, with no / or \\, at most " +
        `${MAX_FOLDER_NAME_LENGTH} characters.`,
    );
  return value;
}

/**
 * The folder name an invitation gives one filedrop directory: `chosen`, else
 * the last part of `dirPath`. A path whose last part is not a single folder
 * name (the filesystem root) is a {@link UsageError} naming `flag`.
 */
function invitationFolderName(
  dirPath: string,
  chosen: string | undefined,
  field: string,
  flag: string,
): string {
  if (chosen !== undefined) return chosen;
  const name = lastPathSegment(dirPath);
  if (!isBareFolderName(name) || /^[A-Za-z]:$/.test(name))
    throw new UsageError(
      `${field} has no folder name for the invitation to give your partner. ` +
        `Pass ${flag}=NAME with the name your partner knows the folder by.`,
    );
  return name;
}

/**
 * The connection fields, as dotted config paths, an sftp or filedrop
 * invitation endpoint is built from: the server's host, port, and directory or
 * directory pair, and each filedrop folder, whose last part names it.
 */
const INVITATION_ENDPOINT_FIELDS: ReadonlySet<string> = new Set([
  "connection.server.host",
  "connection.server.port",
  "connection.server.path",
  "connection.server.inbound_path",
  "connection.server.outbound_path",
  "connection.path",
  "connection.inbound_path",
  "connection.outbound_path",
]);

/**
 * Whether a raw sftp or filedrop connection block holds no placeholder in a
 * field its invitation endpoint is built from. A placeholder anywhere else,
 * such as the username or a credential, does not count: the endpoint never
 * names those fields. A block holding a placeholder that the connection schema
 * rejects is not complete either: it mints with no endpoint, where a block
 * holding none is validated and refused.
 */
function endpointFieldsComplete(block: Record<string, unknown>): boolean {
  const placeholders = configPlaceholderFields(block, ["connection"]);
  if (placeholders.some((field) => INVITATION_ENDPOINT_FIELDS.has(field)))
    return false;
  return (
    placeholders.length === 0 ||
    safeParseConnectionConfigAwaitingAddress(block).success
  );
}

/**
 * Where the operator set each folder of a filedrop connection, as a refusal
 * names it: the configuration's fields, or the URL and `--outbound-path`.
 */
interface FiledropFolderSources {
  path: string;
  inboundPath: string;
  outboundPath: string;
}

const CONFIG_FOLDER_SOURCES: FiledropFolderSources = {
  path: "connection.path",
  inboundPath: "connection.inbound_path",
  outboundPath: "connection.outbound_path",
};

const URL_FOLDER_SOURCES: FiledropFolderSources = {
  path: "the URL's path",
  inboundPath: "the URL's path",
  outboundPath: "--outbound-path",
};

/**
 * The invitation endpoint for a complete sftp or filedrop configuration. An
 * sftp endpoint names the server and its directory as the online path does. A
 * filedrop endpoint is {@link filedropInvitationEndpoint}'s.
 */
function offlineFileSyncEndpoint(
  connection: SFTPConnectionConfig | FileDropConnectionConfig,
  names: InvitationFolderNames,
): ConnectionEndpoint {
  return connection.channel === "sftp"
    ? endpointFromConnection(connection)
    : filedropInvitationEndpoint(connection, names, CONFIG_FOLDER_SOURCES);
}

/**
 * The invitation endpoint for a filedrop connection, offline or online: each
 * folder named by `names`, else by the last part of its path, never the path
 * itself, which is where this machine mounts the folder and which the
 * partner's machine does not share.
 */
function filedropInvitationEndpoint(
  connection: FileDropConnectionConfig,
  names: InvitationFolderNames,
  sources: FiledropFolderSources,
): ConnectionEndpoint {
  if (
    connection.inboundPath === undefined ||
    connection.outboundPath === undefined
  )
    return {
      channel: "filedrop",
      path: invitationFolderName(
        connection.path ?? "",
        names.folderName,
        sources.path,
        "--folder-name",
      ),
    };
  const inboundName = invitationFolderName(
    connection.inboundPath,
    names.folderName,
    sources.inboundPath,
    "--folder-name",
  );
  const outboundName = invitationFolderName(
    connection.outboundPath,
    names.outboundFolderName,
    sources.outboundPath,
    "--outbound-folder-name",
  );
  if (inboundName === outboundName)
    throw new UsageError(
      `the inbound and outbound folders would both be named "${inboundName}" ` +
        "in the invitation, and your partner could not tell them apart. Pass " +
        "--folder-name=NAME and --outbound-folder-name=NAME with two " +
        "different names.",
    );
  return {
    channel: "filedrop",
    inboundPath: inboundName,
    outboundPath: outboundName,
  };
}

/**
 * Report each folder-name flag this invitation did not use: both when it
 * names no filedrop endpoint, `--outbound-folder-name` when the endpoint names
 * one shared folder.
 */
function warnFolderNamesIgnored(
  names: InvitationFolderNames,
  endpoint: ConnectionEndpoint | undefined,
  log: { info: (message: string) => void },
): void {
  const filedrop = endpoint?.channel === "filedrop";
  if (names.folderName !== undefined && !filedrop)
    log.info(
      "--folder-name applies only to an invitation over a file:// URL, or " +
        "to an offline invitation from a configuration whose connection is a " +
        "filled-in filedrop block, so it was ignored.",
    );
  if (names.outboundFolderName === undefined) return;
  if (!filedrop)
    log.info(
      "--outbound-folder-name applies only to an invitation over a file:// " +
        "URL with --outbound-path, or to an offline invitation from a " +
        "configuration whose connection is a filled-in filedrop block with " +
        "inbound_path and outbound_path, so it was ignored.",
    );
  else if (endpoint.inboundPath === undefined)
    log.info(
      "--outbound-folder-name applies only to a filedrop invitation with an " +
        "inbound and an outbound folder, and this one names a single folder, " +
        "so it was ignored. Use --folder-name to name that folder.",
    );
}

/**
 * Read a repeatable relay url flag (`--turn` / `--stun`) off parsed args:
 * `undefined` when absent, else the urls every occurrence names in order, an
 * occurrence joining several with commas naming each, checked against the
 * connection block's own url grammar. A refusal names the flag, which
 * occurrence, and which url of it, never the value, which may hold a pasted
 * credential.
 *
 * @internal exported for testing
 */
export function relayUrlFlag(
  argv: Arguments,
  name: "turn" | "stun",
): string[] | undefined {
  const raw = argv[name];
  if (raw === undefined) return undefined;
  const values = (Array.isArray(raw) ? raw : [raw]).map(String);
  return values.flatMap((value, index) => {
    const { urls, refusals } = readRelayUrlValue(value, name);
    if (refusals.length > 0)
      throw new UsageError(
        `--${name}` +
          (values.length > 1 ? ` (occurrence ${index + 1})` : "") +
          `: ${refusals.join("; ")}`,
      );
    return urls;
  });
}

/**
 * The invitation endpoint for `connection`, refused as a {@link UsageError}
 * before the token exists when a webrtc host is not one every acceptor dials,
 * or when its relay names more urls, or a longer url, than an invitation
 * holds; the token schema would otherwise throw a raw ZodError. `relayFields`
 * names where the operator set each list: the flags online, the configuration
 * fields offline. The url itself is never echoed, since it may hold a pasted
 * credential.
 */
function invitationEndpoint(
  connection: Parameters<typeof endpointFromConnection>[0],
  relayFields: { turn: string; stun: string },
): ConnectionEndpoint {
  const endpoint = endpointFromConnection(connection);
  if (endpoint.channel === "webrtc" && !isBareSignalingHost(endpoint.host))
    throw new UsageError(WEBRTC_INVITATION_HOST_REFUSED);
  if (endpoint.channel !== "webrtc" || endpoint.relay === undefined)
    return endpoint;
  for (const name of ["turn", "stun"] as const) {
    const urls = endpoint.relay[name] ?? [];
    const field = relayFields[name];
    if (urls.length > MAX_RELAY_LOCATOR_URLS)
      throw new UsageError(
        `${field} names too many urls to hold in an invitation ` +
          `(${urls.length} > ${MAX_RELAY_LOCATOR_URLS}); name at most ` +
          `${MAX_RELAY_LOCATOR_URLS}.`,
      );
    for (const url of urls)
      if (url.length > MAX_RELAY_LOCATOR_URL_LENGTH)
        throw new UsageError(
          `a ${field} url is too long to hold in an invitation ` +
            `(${url.length} > ${MAX_RELAY_LOCATOR_URL_LENGTH} characters); ` +
            "shorten it.",
        );
  }
  return endpoint;
}

/** The names of the `--turn` / `--stun` flags an invocation gave. */
function relayFlagsGiven(
  ownRelay: InviterOwnRelay | undefined,
): Array<"turn" | "stun"> {
  return (["turn", "stun"] as const).filter(
    (name) => ownRelay?.[name] !== undefined,
  );
}

/**
 * The invitation endpoint an offline invite names for the webrtc connection
 * in its configuration: the coordination server and the relay from
 * `connection.turn` / `connection.stun`, through the same
 * {@link endpointFromConnection} the online path uses. The mount point is
 * resolved as this CLI dials it first, since a partner running another client
 * resolves an absent one to its own default; a shape the dial would refuse is
 * a usage error here, before the token exists.
 */
function offlineWebRTCEndpoint(
  connection: WebRTCConnectionConfig,
): ConnectionEndpoint {
  const { path } = brokerLocationFromConnection(connection.server, () => {});
  return invitationEndpoint(
    { ...connection, server: { ...connection.server, path } },
    { turn: "connection.turn", stun: "connection.stun" },
  );
}

/**
 * The connection with the server address a create-mode endpoint returned in
 * place of its own, refused when the result is not a connection the schema
 * accepts (an sftp `path` beside an `inbound_path`, say) or when a webrtc
 * connection is given a host-key fingerprint, which it has no SSH host key to
 * pin. A refusal names the endpoint, its reason, and the created server's
 * host, which nothing else records once the invite stops; never the returned
 * path, which may hold a token, or the returned fingerprint.
 */
function connectionAtProvisionedAddress(
  connection: SFTPConnectionAwaitingAddress | WebRTCConnectionAwaitingAddress,
  address: ProvisionedServerAddress,
): SFTPConnectionConfig | WebRTCConnectionConfig {
  const provision = serverProvisionOf(connection);
  const label =
    provision !== undefined
      ? provisionEndpointLabel(provision)
      : "the provisioning endpoint";
  const createdServerNote =
    `The endpoint created a server at ${hostForAuthority(address.host)}, which this ` +
    "configuration does not record; remove it through the endpoint's " +
    "operator if nothing else will use it.";
  if (
    connection.channel === "webrtc" &&
    address.hostKeyFingerprint !== undefined
  )
    throw new UsageError(
      `${label} answered with a host_key_fingerprint for a webrtc ` +
        "connection, which has no SSH host key to pin; have the endpoint " +
        `leave host_key_fingerprint out of its answer for this server. ${createdServerNote}`,
    );
  const result = safeParseConnectionConfig(
    withProvisionedServerAddress(connection, address),
  );
  if (!result.success) {
    throw new UsageError(
      `${label} returned a server address this configuration's ` +
        "connection block cannot use: " +
        result.error.issues.map((issue) => issue.message).join("; ") +
        `; change connection.server or the endpoint so the two agree. ${createdServerNote}`,
    );
  }
  if (result.data.channel === "filedrop")
    throw new InternalConsistencyError(
      "a provisioned connection parsed as a filedrop connection",
    );
  return result.data;
}

/**
 * The connection a configuration names when no create-mode endpoint was
 * called: its server states `host`, since only a create-mode block may leave
 * it out and such a block always calls the endpoint.
 */
function connectionStatingHost(
  connection: SFTPConnectionAwaitingAddress | WebRTCConnectionAwaitingAddress,
): SFTPConnectionConfig | WebRTCConnectionConfig {
  if (statesServerHost(connection)) return connection;
  throw new InternalConsistencyError(
    "a connection with no server host reached the invitation without a " +
      "create-mode provisioning call",
  );
}

/**
 * {@link connectionStatingHost} for a complete sftp or filedrop block: a
 * create-mode sftp block always calls the endpoint, so the block read here
 * states its `host`.
 */
function fileSyncConnectionStatingHost(
  connection: FileSyncConnectionAwaitingAddress,
): SFTPConnectionConfig | FileDropConnectionConfig {
  if (connection.channel === "filedrop") return connection;
  if (statesServerHost(connection) && connection.channel === "sftp")
    return connection;
  throw new InternalConsistencyError(
    "an sftp connection with no server host reached the invitation without " +
      "a create-mode provisioning call",
  );
}

/**
 * The line naming the folders a filedrop invitation gives the partner, and the
 * flag that names them otherwise.
 */
function filedropFolderNamesNotice(
  endpoint: Extract<ConnectionEndpoint, { channel: "filedrop" }>,
): string {
  const quoted = (name: string | undefined): string =>
    `"${redactAndSanitizeForDisplay(name ?? "")}"`;
  if (endpoint.inboundPath === undefined)
    return (
      `the invitation names the shared folder ${quoted(endpoint.path)}; ` +
      "your partner uses their own copy of it. " +
      "Pass --folder-name=NAME to give it another name."
    );
  return (
    `the invitation names the inbound folder ${quoted(endpoint.inboundPath)} ` +
    `and the outbound folder ${quoted(endpoint.outboundPath)}; your partner ` +
    "uses their own copies of them. Pass " +
    "--folder-name=NAME and --outbound-folder-name=NAME to give them other " +
    "names."
  );
}

/**
 * The warning for an invitation whose webrtc endpoint names a plaintext
 * (ws://) coordination server: an endpoint has no scheme field, so the
 * acceptor seeded from it dials TLS and would meet nobody.
 */
function plaintextEndpointWarning(remedy: string): string {
  return (
    "this invitation's connection endpoint names the coordination server " +
    "but not the plaintext (ws://) scheme, which an endpoint has no " +
    "field for; your partner's configuration will be seeded to dial it " +
    "over TLS (wss://). Have them set `secure: false` on the connection " +
    `block before running 'alcove exchange', or ${remedy}.`
  );
}

// --- Positional parsing ------------------------------------------------------

// The URLs an online invite takes: the transport URLs the other commands take,
// plus a web app's address, which only this command resolves.
function isInviteUrl(value: string): boolean {
  if (looksLikeUrl(value)) return true;
  try {
    return isWebAppAddress(new URL(value));
  } catch {
    return false;
  }
}

/**
 * Classify the positional arguments as an offline or online invitation. The
 * first positional is a server URL (online) when it parses as a supported
 * transport URL or a web app's `http:`/`https:` address; otherwise it is the
 * optional input file (offline).
 *
 * @internal exported for testing
 */
export function resolveInvitePositionals(
  positionals: Array<unknown>,
):
  | { mode: "offline"; input?: string }
  | { mode: "online"; url: URL; input: string; output?: string } {
  const arg0 =
    positionals[0] !== undefined ? String(positionals[0]) : undefined;

  if (arg0 !== undefined && isInviteUrl(arg0)) {
    const input =
      positionals[1] !== undefined ? String(positionals[1]) : undefined;
    if (input === undefined)
      throw new UsageError(
        "online invitation requires an input file; usage: alcove invite " +
          INVITE_ONLINE_USAGE,
      );
    refuseSurplusPositionals(positionals.length, 3, "invite", INVITE_USAGE);
    const output =
      positionals[2] !== undefined ? String(positionals[2]) : undefined;
    return { mode: "online", url: new URL(arg0), input, output };
  }

  refuseSurplusPositionals(positionals.length, 1, "invite", INVITE_USAGE);
  return { mode: "offline", input: arg0 };
}

/**
 * Mint-time wording for the shared linkage pre-flight
 * ({@link checkLinkageSatisfiability}): core grades the terms, this function
 * supplies the copy for {@link LinkagePreflightMessaging}. `configPath` names
 * the file the terms came from, composed raw -- the CLI's error boundary
 * escapes the rendered chain once.
 */
function mintPreflightMessaging(configPath: string): LinkagePreflightMessaging {
  return {
    source: "configuration",
    blockConsequence:
      "Generating an invitation would hand your partner terms that this " +
      "configuration's own exchange refuses to run, discovered only after " +
      "they had accepted them.",
    blockRemedy: `then generate the invitation again; these terms come from ${configPath}.`,
    termsStanding: "draft",
  };
}

/**
 * The same mint-time wording for terms derived from the input file's own
 * columns rather than read from a configuration: `inputPath` names that file,
 * which unlike `configPath` above may be the stdin sentinel `-`, so it is
 * named through {@link describeInputSource} rather than composed raw. Nobody
 * has authored a terms document here, so the keyless refusal leads with the
 * input-side remedy the shortfall refusal already gives.
 */
function inputMintPreflightMessaging(
  inputPath: string,
): LinkagePreflightMessaging {
  return {
    source: "input file",
    blockConsequence:
      "Generating an invitation would hand your partner terms that the " +
      "exchange it starts refuses to run, discovered only after they had " +
      "accepted them.",
    blockRemedy:
      "then generate the invitation again; these terms are derived from " +
      `${describeInputSource(inputPath)}.`,
    termsStanding: "draft",
    keylessRemedyLead: COVER_REQUIRED_FIELD_TYPES,
  };
}

// --- Validation (the no-commit phase) ----------------------------------------

/**
 * Everything an invitation needs that is fallible but free of the gating side
 * effects (printing the token, writing files, opening a connection): conflict
 * detection, URL validation (online), input reading, and minting+encoding the
 * invitation. The caller's commit step performs the side effects from this
 * bundle, so a failure here aborts before the live token reaches stdout or a
 * config is written. Diagnostics are logged here, before the token print.
 */
type InviteReady =
  | {
      mode: "online";
      url: URL;
      output?: string;
      connection: InviterConnectionConfig;
      /** The locator the invitation names, which the partner's accept template follows. */
      connectionEndpoint: ConnectionEndpoint;
      /** Values behind the connection's `@path` references; the connection keeps the references. */
      credentials: ResolvedConnectionCredentials;
      dataSpec: ResolvedDataSpec;
      prepared: PreparedExchange;
      invitation: string;
      expires: string;
      sharedSecret: string;
      keyStore?: KeyStore;
    }
  | {
      // Offline with no pre-existing config: terms are inferred from the input
      // file, and both the config and the key file are written.
      mode: "offline";
      dataSpec: ResolvedDataSpec;
      invitation: string;
      expires: string;
      sharedSecret: string;
      keyStore?: KeyStore;
    }
  | {
      // Offline sourcing terms from a pre-existing config: the config supplies
      // the linkage terms (and its operator-authored content persists unchanged
      // but for payload.send), so the key file is written. When an
      // input file was also supplied it has already been checked against the
      // config's linkage fields here.
      mode: "offlineFromConfig";
      configPath: string;
      linkageTerms: LinkageTerms;
      // The payload.send this mint stated from the config's metadata where the
      // config leaves it unset or names other columns, written into the reused
      // config so its later runs state what the partner mirrored. See
      // persistStatedPayloadSend.
      statedPayloadSend?: NonNullable<Payload["send"]>;
      // Whether statedPayloadSend replaces a payload.send the config held.
      payloadSendReplaced?: boolean;
      // The address a create-mode server.provision endpoint returned, written
      // into the reused config's connection.server with the key file.
      provisionedAddress?: ProvisionedServerAddress;
      invitation: string;
      expires: string;
      sharedSecret: string;
      // The opened, empty store the config's key_store names, which takes
      // the key in place of the key file.
      keyStore?: KeyStore;
    };

/**
 * Validate and prepare an invitation without committing any side effect. Throws
 * (for the shared {@link runOrExit} mapper) on any failure; mints `expires` and
 * the shared secret at encode time, so the lifetime clock starts when the
 * shared secret exists, not at process entry.
 *
 * `expiresInSeconds`, when given, overrides the default 1-hour lifetime and is
 * checked (rejecting a non-positive, fractional or over-ceiling value) before
 * any conflict gate, input read, or token mint.
 *
 * `linkageStrategy`, when given, applies only to terms this command authors
 * from the input (the online and infer-from-input paths); a pre-existing
 * configuration file is authoritative instead, and the selection is reported
 * as ignored. Selecting `single-pass` shows the disclosure-tradeoff note.
 *
 * `--identity` follows the same rule: the two paths that author terms require
 * it, while the config-as-source path takes the label from the config's own
 * `linkage_terms.identity` and warns the flag had no effect. Every path
 * requires an identity; an invitation names its inviter.
 *
 * @internal exported for testing
 */
export async function validateInvite(
  params: ValidateInviteParams,
): Promise<InviteReady> {
  const { resolved, options, ownRelay, log } = params;
  const lifetimeSeconds =
    params.expiresInSeconds ?? INVITATION_LIFETIME_SECONDS;

  // The input is read at most once per invocation. The three modes below are
  // mutually exclusive, and each reads the input through a single
  // loadInputRows call with allowStdin enabled. When the input is `-` that
  // stream is process.stdin, which is single-use, so this exclusivity is
  // critical: merging the modes such that two loadInputRows calls could both
  // run would read stdin twice and silently yield empty rows the second time.
  const folderNames = params.folderNames ?? {};
  if (resolved.mode === "online")
    return validateOnlineInvite(params, resolved, lifetimeSeconds);

  // Offline: the server-block overrides (--server-* and --outbound-path) and the
  // connection-options overrides (timeouts, --max-reconnect-attempts, the
  // file-sync toggles) cannot take effect (the connection block is written as a
  // placeholder to edit, not built from a URL), so say so rather than silently
  // drop a flag the operator chose to pass. Two diagnostics: the server block
  // and the connection.options block have distinct remedies.
  warnServerOverridesIgnoredOffline(options, log);
  warnOptionsOverridesIgnoredOffline(options, log);
  for (const name of relayFlagsGiven(ownRelay))
    log.info(
      `--${name} applies only to an online invitation over a webrtc URL ` +
        "(http://, https://, ws://, or wss://), so it was ignored. An " +
        "offline invitation names the " +
        `relay in connection.${name} of a webrtc configuration; set it there.`,
    );

  // Offline. Linkage terms come from a pre-existing config when one is present
  // at the config path, and are inferred from the input file otherwise.
  const configSource = loadConfigLinkageSource(options.configFile);
  if (configSource !== undefined)
    return validateInviteFromConfig(
      params,
      resolved,
      configSource,
      lifetimeSeconds,
    );
  warnFolderNamesIgnored(folderNames, undefined, log);
  withSftpRelay(undefined, params.sftpRelay, log);
  return validateInviteFromInput(params, resolved, lifetimeSeconds);
}

/** The parameters of {@link validateInvite}. */
interface ValidateInviteParams {
  resolved: ReturnType<typeof resolveInvitePositionals>;
  options: CommonBootstrapOptions;
  acceptTimeout: number;
  expiresInSeconds?: number;
  linkageStrategy?: LinkageStrategy;
  /** The field delimiter this run reads its input by and, on the online path,
   * writes its result with; recorded in the configuration this command writes
   * so the recurring exchange it governs needs no flag. */
  csvDelimiter?: string;
  /** The relay `--turn` / `--stun` name, applied on a webrtc URL (http://, https://, ws://, or wss://). */
  ownRelay?: InviterOwnRelay;
  /** The folder names `--folder-name` / `--outbound-folder-name` give, applied
   * on an invitation over a file:// URL or from a filedrop configuration. */
  folderNames?: InvitationFolderNames;
  /** The SFTP relay url `--sftp-relay` gives, named on an sftp invitation. */
  sftpRelay?: string;
  /** The `key_store` block the Vault flags name, for a new configuration. */
  keyStoreConfig?: KeyStoreConfig;
  log: ReturnType<typeof getLogger>;
}

type ResolvedInvite = ReturnType<typeof resolveInvitePositionals>;
type InputRows = Awaited<ReturnType<typeof loadInputRows>>;

/** {@link validateInvite} for an invitation that runs its own exchange at a server URL. */
async function validateOnlineInvite(
  params: ValidateInviteParams,
  resolved: Extract<ResolvedInvite, { mode: "online" }>,
  lifetimeSeconds: number,
): Promise<InviteReady> {
  const {
    options,
    acceptTimeout,
    linkageStrategy,
    csvDelimiter,
    ownRelay,
    log,
  } = params;
  const { url, input, output } = resolved;
  // This path authors its terms from the input file, so the label is the
  // operator's to supply; refuse before any probe, mint, or write.
  const identity = resolveIdentity(options.identity);
  // A non-positive accept-timeout is a pure usage error; reject it before any
  // filesystem probe or connection construction. The CLI handler already
  // rejects a non-positive or malformed value when it parses the flag
  // (durationFlagSeconds -> parseDurationFlag -> parseDuration), so this is
  // unreachable from the command line; it is kept as an independent guard
  // because validateInvite is exported and driven with a raw numeric
  // acceptTimeout that does not pass through that parse (invite.test.ts,
  // "validateInvite: a non-positive accept-timeout is rejected").
  if (acceptTimeout <= 0)
    throw new UsageError(
      `accept-timeout must be a positive duration; got ${acceptTimeout}s`,
    );
  // Detect a pre-existing config or key file before anything else so a
  // bootstrap never clobbers either partway through an exchange. Reusing a
  // pre-existing config as the linkage-terms source is a documented remaining
  // limitation (see docs/CLI.md "Online invitation").
  assertNoProvisionConflicts(
    { configPath: options.configFile, keyPath: options.keyFile },
    params.keyStoreConfig !== undefined ? ["config"] : undefined,
    "online-invite",
  );
  // Refuse an unusable output folder here, before the invitation is printed,
  // so no token goes out for an inviter that is about to exit.
  if (output !== undefined) preflightOutputFolder(output, log);
  // Validate the URL before the token is minted, so an unusable URL (e.g. one
  // with no host) fails before the caller can disclose the token. The role is
  // stamped here because this command is the inviting end; on a ws:/wss: URL
  // that is what makes the connection dialable, since a URL has no role field.
  //
  // --accept-timeout is not merged in: this connection is what the bootstrap
  // persists, and an accept-only wait written as the config's peer_timeout_ms
  // would silently become the budget of every later recurring run. It reaches
  // this run alone, through runOnlineBootstrap's runOnlyPeerTimeoutSeconds.
  const serverURL = isWebAppAddress(url)
    ? await resolveWebAppSignalingServer(url)
    : url;
  const urlConnection = withWebRTCPeerRole(
    inviterConnectionFromURL(
      serverURL,
      connectionOverridesFrom(options),
      ownRelay,
    ),
    "inviter",
  );
  // The saved configuration keeps --sftp-relay as connection.sftp_relay, as it
  // keeps --turn and --stun, so an invite from it later names the same relay.
  const connection =
    urlConnection.channel === "sftp" && params.sftpRelay !== undefined
      ? { ...urlConnection, sftpRelay: params.sftpRelay }
      : urlConnection;
  // The configuration saves these paths, so one it could not keep is refused
  // before the invitation is printed.
  assertPathsSavable(
    {
      connection,
      ...(params.keyStoreConfig !== undefined && {
        keyStore: params.keyStoreConfig,
      }),
    },
    options.configFile,
  );
  // Read before the invitation is printed: an unreadable file must not leave
  // a printed invitation behind.
  const credentials = readConnectionCredentials(connection);
  // The file-sync half of this connection's options, absent on webrtc (whose
  // options block is the shared timeouts alone). The diagnostics and the retain
  // declaration below all read file-sync facts, so each reads it through here
  // rather than off a connection that may have no such field.
  const fileSyncOptions =
    connection.channel === "webrtc" ? undefined : connection.options;
  // Only on this online path -- the offline path reports the override ignored
  // (see validateInvite). A no-op on webrtc, which polls nothing.
  warnLowPollingFrequency(connection.channel, options.pollingFrequencyMs, log);
  // Warn when a file-sync flag resolves to a channel that ignores it (a file://
  // URL is filedrop, which holds no session; a ws:// URL is webrtc, which has
  // no directory to poll or retain). applyConnectionOverrides drops each flag on
  // channels that cannot use it, so the raw flag is the only source of the
  // operator's intent; read it alongside the merged value a future persisted
  // source would set. --connection-per-poll on sftp is a no-op here --
  // warnConnectionPerPollShortInterval covers the short-interval case instead,
  // and the two never double-warn.
  warnUnsupportedFileSyncFlags(
    connection.channel,
    {
      locklessRendezvous: options.locklessRendezvous,
      retainFiles: options.retainFiles,
      pollingFrequencyMs: options.pollingFrequencyMs,
      connectionPerPoll:
        options.connectionPerPoll === true ||
        fileSyncOptions?.connectionPerPoll === true,
      peerId: options.peerId,
      timestampInFilename: options.timestampInFilename,
      writeWithoutRenaming: options.writeWithoutRenaming,
      ignoreFilesOlderThan: options.ignoreFilesOlderThan,
    },
    log,
  );
  // The server-block half of the same report: applyConnectionOverrides merges
  // that sub-group on sftp alone, so every --server-* flag typed at this
  // command's ws:/wss: URL is dropped, credentials included.
  warnUnsupportedWebRTCServerFlags(
    connection.channel,
    {
      serverPort: options.serverPort,
      serverUsername: options.serverUsername,
      serverPassword: options.serverPassword,
      serverPrivateKey: options.serverPrivateKey,
      serverPrivateKeyPassphrase: options.serverPrivateKeyPassphrase,
      serverKeyboardInteractive: options.serverKeyboardInteractive,
      serverHostKeyFingerprint: options.serverHostKeyFingerprint,
    },
    log,
    "url",
  );
  // A webrtc endpoint holds no scheme, so a plaintext coordination server is
  // one thing this invitation cannot convey: the acceptor seeded from it
  // resolves TLS and would meet nobody. Name it where the operator can still
  // act, beside the disclosure warning the dial itself raises.
  if (connection.channel === "webrtc" && connection.server.secure === false)
    log.warn(
      plaintextEndpointWarning(
        "invite over a wss:// coordination server or an https:// web app " +
          "address",
      ),
    );
  // The relay flags describe a webrtc connection's own relay; a file-sync
  // connection has none to name or save.
  if (connection.channel !== "webrtc")
    for (const name of relayFlagsGiven(ownRelay))
      log.info(
        `--${name} applies only to a webrtc URL (http://, https://, ` +
          "ws://, or wss://); this " +
          `${connection.channel} invitation names no relay and saves ` +
          "none, so it was ignored.",
      );
  // Warn when --connection-per-poll is paired with a short poll interval. Built
  // from the URL with no loaded config, so `connection` holds the effective
  // mode and interval (the CLI overrides applied when it was built).
  warnConnectionPerPollShortInterval(
    connection.channel,
    fileSyncOptions?.connectionPerPoll,
    fileSyncOptions?.pollIntervalMs,
    log,
  );

  // The credential-free locator the acceptor seeds its connection from, built
  // from the post-override `connection`, so a `--server-port` or
  // `--outbound-path` override is reflected. On webrtc it is all the acceptor
  // needs to reach this party's own coordination server; a filedrop folder is
  // named, never located, as on the offline path.
  const connectionEndpoint = withSftpRelay(
    connection.channel === "filedrop"
      ? filedropInvitationEndpoint(
          connection,
          params.folderNames ?? {},
          URL_FOLDER_SOURCES,
        )
      : invitationEndpoint(connection, { turn: "--turn", stun: "--stun" }),
    params.sftpRelay,
    log,
  );
  warnFolderNamesIgnored(params.folderNames ?? {}, connectionEndpoint, log);
  if (connectionEndpoint.channel === "filedrop")
    log.info(filedropFolderNamesNotice(connectionEndpoint));

  // --accept-timeout is this run's arrival budget unconditionally, since it
  // is always set (by the flag or its default), so a --peer-timeout typed
  // here does not bound this wait. This line prints before the partner has
  // accepted and the configuration exists, so it states only this run's wait;
  // persistedPeerBudgetNotice states the saved budget once it is written.
  if (options.peerTimeout !== undefined)
    log.info(
      "--peer-timeout does not bound this online invitation: " +
        `--accept-timeout (${acceptTimeout}s) is how long this run waits ` +
        "for your partner to accept.",
    );

  // An accept-timeout longer than the token's lifetime would keep waiting at
  // the rendezvous past the point the token can be honored. Compare against
  // the resolved lifetime so an --expires-in override is respected here too.
  if (acceptTimeout > lifetimeSeconds)
    log.info(
      `--accept-timeout (${acceptTimeout}s) exceeds the invitation ` +
        `lifetime (${lifetimeSeconds}s); the token will expire ` +
        "first and a later acceptance will be rejected.",
    );

  const rows = await loadInputRows(input, {
    allowStdin: true,
    csvDelimiter,
    runsExchange: true,
    allowMemoryShortfall: options.allowMemoryShortfall,
  });
  const dataSpec = authorTermsFromInput({
    identity,
    input,
    rows,
    linkageStrategy,
    csvDelimiter,
    log,
  });
  const keyStore =
    params.keyStoreConfig !== undefined
      ? await openEmptyKeyStore(params.keyStoreConfig)
      : undefined;

  const { invitation, expires, sharedSecret } = await mintInvitation(
    lifetimeSeconds,
    {
      linkageTerms: dataSpec.linkageTerms,
      connectionEndpoint,
      // Declare retain mode where this invite's own connection runs it, so the
      // acceptor is told before consenting that the exchange leaves a permanent
      // transcript. Read from the post-override connection, so `--retain-files`
      // is reflected; a declaration only, never applied on the accept side. A
      // webrtc run has no retain mode to declare, and the invitation schema
      // refuses the declaration beside a webrtc endpoint, so the two agree by
      // reading the file-sync options alone.
      ...(fileSyncOptions?.retainFiles === true
        ? { inviterRetainsFiles: true }
        : {}),
    },
  );
  // prepareForOnlineExchange can throw; run it here, before the token print in
  // the caller's commit step, so a failure never follows disclosure.
  const prepared = await prepareForOnlineExchange(dataSpec, identity, rows);

  return {
    mode: "online",
    url,
    output,
    connection,
    connectionEndpoint,
    credentials,
    dataSpec: withKeyStoreConfig(dataSpec, params.keyStoreConfig),
    prepared,
    invitation,
    expires,
    sharedSecret,
    ...(keyStore !== undefined && { keyStore }),
  };
}

/**
 * {@link validateInvite} for an offline invitation whose linkage terms come from
 * the configuration file already at the config path; only the key file is
 * written.
 */
async function validateInviteFromConfig(
  params: ValidateInviteParams,
  resolved: Extract<ResolvedInvite, { mode: "offline" }>,
  configSource: NonNullable<ReturnType<typeof loadConfigLinkageSource>>,
  lifetimeSeconds: number,
): Promise<InviteReady> {
  const { options, linkageStrategy, csvDelimiter, log } = params;
  const configTerms = configSource.linkageTerms;
  // The config is the authoritative terms source here, so --linkage-strategy
  // cannot silently override its linkage_strategy; name it as ignored (like the
  // offline server/options override warnings in validateInvite) and point at
  // the config field as the way to change it. The config's strategy is always
  // materialized (the schema default), so it can be stated plainly.
  if (linkageStrategy !== undefined)
    log.warn(
      `--linkage-strategy ${linkageStrategy} has no effect when the linkage ` +
        "terms come from an existing configuration file; the file's " +
        `linkage_strategy (${configTerms.linkageStrategy}) is used instead. ` +
        `Edit linkage_strategy in ${redactAndRenderOperatorSuppliedText(
          operatorSuppliedText(options.configFile),
        )} to change it.`,
    );
  // The identity is one of those terms, so it is governed by the same rule:
  // the config supplies the label this invitation is minted under, and a flag
  // typed here is reported rather than silently dropped. A configuration
  // holding none refuses instead -- an invitation names its inviter, and this
  // path cannot write the label anywhere the partnership's later runs would
  // read it. A blank flag value is nothing to report -- it is what a scripted
  // `--identity "$ORG"` sends with ORG unset, and the config supplies it
  // either way.
  const configIdentity = resolveInvitationIdentity(
    configTerms.identity,
    options.configFile,
  );
  const suppliedIdentity = options.identity?.trim();
  if (suppliedIdentity)
    log.warn(
      `--identity "${redactAndSanitizeForDisplay(suppliedIdentity)}" has no effect ` +
        "when the linkage terms come from an existing configuration file; " +
        "the file's linkage_terms.identity " +
        `("${redactAndSanitizeForDisplay(configIdentity)}") is used instead. ` +
        "Edit linkage_terms.identity in " +
        `${redactAndRenderOperatorSuppliedText(
          operatorSuppliedText(options.configFile),
        )} to change it.`,
    );
  // The delimiter this mint reads the input by: the flag for this run, else
  // the config's own, which is what the exchanges run from this file read
  // by. The config persists unchanged here, so a flag naming a different
  // delimiter is reported rather than written into it.
  const runCsvDelimiter = csvDelimiterForRun({
    configured: configSource.csvDelimiter,
    supplied: csvDelimiter,
    configPath: options.configFile,
    report: (message) => log.info(message),
  });
  // Config-as-source: the config supplies the linkage terms and persists
  // unchanged. The config read above is the mode discriminator, so it must run
  // first; the only conflict it can clobber here is an existing key file (the
  // config existing is expected), so gate just the key path -- the same
  // primitive accept uses when reusing a reconciled config -- before the input
  // is read or the token is minted, mirroring the online path's
  // conflicts-first order. Where the config names a key_store, its secret
  // takes the key and must hold none.
  const configKeyStore = loadConfigKeyStore(options.configFile);
  refuseKeyStoreFlagsBesideKeptConfig(
    params.keyStoreConfig,
    configKeyStore,
    options.configFile,
  );
  if (configKeyStore === undefined)
    assertNoProvisionConflicts(
      { configPath: options.configFile, keyPath: options.keyFile },
      ["key"],
    );
  assertInvitePathsAgree(options.configFile);
  const keyStore =
    configKeyStore !== undefined
      ? await openEmptyKeyStore(configKeyStore, "kept", options.configFile)
      : undefined;

  if (resolved.input !== undefined) {
    const rows = await loadInputRows(resolved.input, {
      allowStdin: true,
      csvDelimiter: runCsvDelimiter,
      allowMemoryShortfall: options.allowMemoryShortfall,
    });
    // The input only validated compatibility; the invitation's terms come from
    // the config, not the input. Say so ahead of the check below, so a user who
    // passed an input expecting it to define the terms reads the refusal it can
    // raise against the right source.
    log.info(
      `a configuration file at ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(options.configFile),
      )} is present; deriving ` +
        "the invitation's linkage terms from it and checking the input file " +
        "against those terms (the input does not redefine them). Pass " +
        "--config-file pointing at a new path to infer terms from the input " +
        "instead.",
    );
    // Reconcile the input against the config on the same verdict the run
    // boundary enforces, rather than on column coverage alone: an invitation
    // whose terms declare a key this input cannot produce -- or one whose own
    // cleaning drops every record -- is refused here, before it is minted,
    // instead of at an `alcove exchange` the partner has already accepted into.
    //
    // Pass the config's explicit standardization AND metadata so the columns
    // resolve to linkage fields exactly as the eventual exchange does: metadata
    // retypes columns for the type fallback, so without it a config that types a
    // column explicitly (or types an inferred one away) would be checked against
    // name inference and could mint an invitation the exchange cannot satisfy.
    checkLinkageSatisfiability(
      rows.columns,
      configTerms,
      mintPreflightMessaging(options.configFile),
      configSource.standardization,
      configSource.metadata,
    );
  } else {
    log.info(
      `a configuration file at ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(options.configFile),
      )} is present; deriving ` + "the invitation's linkage terms from it.",
    );
  }

  // Fail closed, before the token is minted, on terms this config's own
  // exchange would refuse, so the partner never accepts an invitation the
  // first run refuses.
  assertTermsRunnable(configTerms, configSource);
  const inviterSigningFingerprint = await configuredSigningFingerprint(
    options.configFile,
    configIdentity,
    log,
  );
  renderInvitationTermsDisclosure(
    consentSurfaceSink({ log, toPromptStream: false }),
    configTerms,
  );

  // State the send set only when the config declares an explicit metadata
  // block: without one the run infers metadata from the exchange input (which
  // this offline invite never reads), so the transmitted set is unknown at
  // mint and the acceptor fills its receive list at the first exchange.
  const mintTerms =
    configSource.metadata !== undefined
      ? termsStatingDeclaredPayloadSend(configTerms, configSource.metadata)
      : configTerms;

  // A webrtc config names the coordination server and relay this invitation's
  // exchange runs on, so the acceptor is seeded from them as the online path's
  // acceptor is. An sftp config with a create-mode provision block names the
  // server the call returns. Any other sftp or filedrop block names its
  // endpoint once no placeholder is left in a field the endpoint names.
  const configConnection =
    loadConfigWebRTCConnection(options.configFile) ??
    loadConfigProvisionedSFTPConnection(options.configFile);
  // The kept configuration takes the stated send list and the created
  // server's address once the server exists; a path of them the file reaches
  // through a YAML anchor is refused here, before anything is created.
  const statesPayloadSend =
    mintTerms !== configTerms && mintTerms.payload?.send !== undefined;
  assertRunConfigWritesUnanchored(
    options.configFile,
    [
      ...(statesPayloadSend ? [["linkage_terms", "payload", "send"]] : []),
      ...(configConnection !== undefined &&
      createModeProvisionOf(configConnection) !== undefined
        ? PROVISIONED_SERVER_ADDRESS_WRITES
        : []),
    ],
    "creating a server or an invitation",
  );
  // After every local refusal above and before the mint below, so a failed
  // call leaves no token printed and no key file written.
  const provisionedAddress =
    configConnection !== undefined
      ? await createProvisionedServer(configConnection, options.configFile, log)
      : undefined;
  const connection =
    configConnection === undefined
      ? undefined
      : provisionedAddress !== undefined
        ? connectionAtProvisionedAddress(configConnection, provisionedAddress)
        : connectionStatingHost(configConnection);
  const fileSyncConnection =
    connection?.channel !== "webrtc" && provisionedAddress === undefined
      ? loadConfigCompleteFileSyncConnection(
          options.configFile,
          endpointFieldsComplete,
        )
      : undefined;
  // An sftp endpoint names the configuration's connection.sftp_relay, which
  // --sftp-relay replaces for this invitation alone.
  const configEndpoint =
    connection?.channel === "webrtc"
      ? offlineWebRTCEndpoint(connection)
      : connection !== undefined && provisionedAddress !== undefined
        ? endpointFromConnection(connection)
        : fileSyncConnection !== undefined
          ? offlineFileSyncEndpoint(
              fileSyncConnectionStatingHost(fileSyncConnection),
              params.folderNames ?? {},
            )
          : undefined;
  const connectionEndpoint = withSftpRelay(
    configEndpoint,
    params.sftpRelay,
    log,
  );
  if (
    configEndpoint?.channel === "sftp" &&
    configEndpoint.relayUrl !== undefined &&
    params.sftpRelay !== undefined &&
    params.sftpRelay !== configEndpoint.relayUrl
  )
    log.info(
      "the invitation names the SFTP relay --sftp-relay gives, in place of " +
        "connection.sftp_relay in " +
        `${redactAndRenderOperatorSuppliedText(
          operatorSuppliedText(options.configFile),
        )}; this invite does not change that setting.`,
    );
  warnFolderNamesIgnored(params.folderNames ?? {}, connectionEndpoint, log);
  if (connectionEndpoint?.channel === "filedrop")
    log.info(filedropFolderNamesNotice(connectionEndpoint));
  const webrtcConnection =
    connection?.channel === "webrtc" ? connection : undefined;
  if (webrtcConnection?.server.secure === false)
    log.warn(
      plaintextEndpointWarning(
        "reach the coordination server over TLS by removing `secure: false`",
      ),
    );

  const { invitation, expires, sharedSecret } = await mintInvitation(
    lifetimeSeconds,
    {
      linkageTerms: mintTerms,
      ...(connectionEndpoint !== undefined ? { connectionEndpoint } : {}),
      // The config is the connection this invitation's exchange runs on, so its
      // retain mode is the one to declare. Taken as the single boolean the reader
      // lifts out; a config that does not turn retain mode on declares nothing.
      ...(configSource.retainsFiles ? { inviterRetainsFiles: true } : {}),
      ...(inviterSigningFingerprint !== undefined
        ? { inviterSigningFingerprint }
        : {}),
    },
  );
  if (inviterSigningFingerprint !== undefined)
    log.info(
      "the invitation includes your signing fingerprint " +
        `${inviterSigningFingerprint}; a partner who accepts it with ` +
        "'alcove accept' pins it, so their exchanges accept only your " +
        "current signing identity.",
    );

  return {
    mode: "offlineFromConfig",
    configPath: options.configFile,
    linkageTerms: mintTerms,
    ...(statesPayloadSend && mintTerms.payload?.send !== undefined
      ? {
          statedPayloadSend: mintTerms.payload.send,
          payloadSendReplaced: configTerms.payload?.send !== undefined,
        }
      : {}),
    ...(provisionedAddress !== undefined ? { provisionedAddress } : {}),
    invitation,
    expires,
    sharedSecret,
    ...(keyStore !== undefined && { keyStore }),
  };
}

/**
 * The fingerprint of the signing identity the config at `configPath` signs
 * with, for the invitation to state so the acceptor pins it at accept, or
 * `undefined` where the config does not sign: no `signing` block, or a mode
 * other than `certificate`. The identity is at `signing.identity_file`, else
 * at the default location, and `log` names the file.
 *
 * The file is loaded as `alcove exchange` loads it
 * ({@link loadCertificateModeIdentity}), so one the run would refuse --
 * missing, malformed, unreadable, or bound to a name other than
 * `termsIdentity` -- is refused before the invitation is minted.
 */
async function configuredSigningFingerprint(
  configPath: string,
  termsIdentity: string,
  log: { info: (message: string) => void; warn: (message: string) => void },
): Promise<string | undefined> {
  const signing = loadConfigSigning(configPath);
  if (signing?.mode !== "certificate") return undefined;
  const location = locateOwnSigningIdentity({
    configured:
      signing.identityFile === undefined
        ? undefined
        : resolveConfigFilePath(
            configPath,
            "signing.identity_file",
            signing.identityFile,
          ),
    configFile: configPath,
  });
  if (location.kind === "unavailable")
    throw new InternalConsistencyError(
      "internal error: an invitation with a configuration found no place " +
        "for its signing identity",
    );
  warnOfSigningIdentityLocation(location, log);
  const identity = await loadCertificateModeIdentity(
    location,
    termsIdentity,
    configPath,
    signing.identityFile,
  );
  log.info(signingWithLine(location));
  return computeCertificateFingerprint(identity.certificate);
}

/**
 * Warn, before the Vault key store is opened or any of the files is read, of
 * each path in the configuration `configFile` -- its signing identity file and
 * its create-mode `server.provision` auth -- that the configuration-folder
 * rule and the working-directory rule read as different files. The invitation
 * goes on and reads the file beside the configuration.
 */
function assertInvitePathsAgree(configFile: string): void {
  const signing = loadConfigSigning(configFile);
  if (signing?.mode === "certificate" && signing.identityFile !== undefined)
    resolveConfigFilePath(
      configFile,
      "signing.identity_file",
      signing.identityFile,
    );
  const connection =
    loadConfigWebRTCConnection(configFile) ??
    loadConfigProvisionedSFTPConnection(configFile);
  const provision =
    connection === undefined ? undefined : createModeProvisionOf(connection);
  if (provision !== undefined) resolveProvisionPaths(provision, configFile);
}

/**
 * {@link validateInvite} for an offline invitation with no configuration file
 * at the config path: the terms are inferred from the input file, and both the
 * configuration and the key file are written.
 */
async function validateInviteFromInput(
  params: ValidateInviteParams,
  resolved: Extract<ResolvedInvite, { mode: "offline" }>,
  lifetimeSeconds: number,
): Promise<InviteReady> {
  const { options, linkageStrategy, csvDelimiter, log } = params;
  // Nothing here holds a label, so it is the operator's to supply, refused
  // ahead of the input read and the token mint below.
  const identity = resolveIdentity(options.identity);
  if (resolved.input === undefined)
    throw new UsageError(
      "generating an invitation requires an input file or a pre-existing " +
        `configuration file; usage: alcove invite ${INVITE_OFFLINE_USAGE}`,
    );
  assertNoProvisionConflicts(
    { configPath: options.configFile, keyPath: options.keyFile },
    params.keyStoreConfig !== undefined ? ["config"] : undefined,
  );
  if (params.keyStoreConfig !== undefined)
    assertPathsSavable({ keyStore: params.keyStoreConfig }, options.configFile);
  const keyStore =
    params.keyStoreConfig !== undefined
      ? await openEmptyKeyStore(params.keyStoreConfig)
      : undefined;

  const rows = await loadInputRows(resolved.input, {
    allowStdin: true,
    csvDelimiter,
    allowMemoryShortfall: options.allowMemoryShortfall,
  });
  const dataSpec = authorTermsFromInput({
    identity,
    input: resolved.input,
    rows,
    linkageStrategy,
    csvDelimiter,
    log,
  });

  // No retain declaration on this path, by design: the config it writes is a
  // placeholder scaffold whose connection block the operator still has to fill in
  // and may set either way, so this mint has no fixed mode to declare. An
  // absent declaration states nothing, which is the accurate answer here.
  const { invitation, expires, sharedSecret } = await mintInvitation(
    lifetimeSeconds,
    { linkageTerms: dataSpec.linkageTerms },
  );

  return {
    mode: "offline",
    dataSpec: withKeyStoreConfig(dataSpec, params.keyStoreConfig),
    invitation,
    expires,
    sharedSecret,
    ...(keyStore !== undefined && { keyStore }),
  };
}

/**
 * The data spec an invitation authors from its input file's own columns, for
 * the online and the infer-from-input modes alike. The derived terms are
 * graded before the mint on the verdict prepareForExchange enforces at the run
 * boundary, so the refusal lands exactly where the run's would; `input` names
 * the file in that refusal. The returned terms state the payload the inferred
 * metadata sends, so the acceptor's mirrored payload.receive holds exactly
 * what preparePayload transmits.
 */
function authorTermsFromInput(params: {
  identity: string;
  input: string;
  rows: InputRows;
  linkageStrategy: LinkageStrategy | undefined;
  csvDelimiter: string | undefined;
  log: ReturnType<typeof getLogger>;
}): ResolvedDataSpec {
  const { identity, input, rows, linkageStrategy, csvDelimiter, log } = params;
  const builtDataSpec = buildDataSpec({ identity, rows, linkageStrategy });
  checkLinkageSatisfiability(
    rows.columns,
    builtDataSpec.linkageTerms,
    inputMintPreflightMessaging(input),
    builtDataSpec.standardization,
    builtDataSpec.metadata,
  );
  noteLinkageStrategySelection(
    linkageStrategy,
    builtDataSpec.linkageTerms,
    log,
  );
  // Before the mint, so an over-long disclosed name is refused by position
  // rather than as encodeInvitation's raw schema error.
  assertDisclosedNamesCarriable(
    builtDataSpec.metadata,
    builtDataSpec.linkageTerms.output,
  );
  return {
    ...builtDataSpec,
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    linkageTerms: termsStatingDeclaredPayloadSend(
      builtDataSpec.linkageTerms,
      builtDataSpec.metadata,
    ),
  };
}

/**
 * Encode the invitation for `token`, generating its shared secret and stamping
 * its expiry `lifetimeSeconds` from now, so the lifetime clock starts when the
 * shared secret exists.
 */
async function mintInvitation(
  lifetimeSeconds: number,
  token: Omit<InvitationToken, "version" | "sharedSecret" | "expires">,
): Promise<{ invitation: string; expires: string; sharedSecret: string }> {
  const { linkageTerms, ...declarations } = token;
  const expires = invitationExpires(lifetimeSeconds, Date.now());
  const sharedSecret = generateSharedSecret();
  const invitation = await encodeInvitation({
    version: "1",
    linkageTerms,
    sharedSecret,
    expires,
    ...declarations,
  });
  return { invitation, expires, sharedSecret };
}

const INVITE_PROVISIONING_COMMAND: OfflineProvisioningCommand = {
  writingFor: "this invitation",
  rerun: "generate the invitation again",
};

/**
 * {@link INVITE_PROVISIONING_COMMAND} for an invitation made after a
 * create-mode endpoint created a server at `address`: the failure names that
 * server, since another run calls the endpoint again.
 */
function inviteProvisioningCommandAfterCreate(
  address: ProvisionedServerAddress,
): OfflineProvisioningCommand {
  return {
    ...INVITE_PROVISIONING_COMMAND,
    afterRerun:
      `The provisioning endpoint already created a server at ${hostForAuthority(address.host)}, ` +
      "and generating the invitation again creates another.",
  };
}

// --- Handler -----------------------------------------------------------------

export async function handler(argv: Arguments): Promise<void> {
  let closeLogging: (() => void) | undefined;
  try {
    await runOrExit("invite", async () => {
      // Inside runOrExit, so an invalid option (e.g. an unrecognized
      // --log-level) takes the same error->exit path as everything else.
      const options = parseCommonBootstrapArgs(argv);
      const { log, writePlainLine, close } = configureLogging({
        logLevel: options.logLevel,
        logFile: options.logFile,
        name: "invite",
      });
      closeLogging = close;
      // accept-timeout is parsed to seconds here (not in validateInvite) so a
      // malformed or bare-integer value is a clean usage error (exit 64) before any
      // side effect; durationFlagSeconds also rejects a repeat (via singleValue)
      // before the array could reach validateInvite's numeric comparisons.
      const acceptTimeout =
        durationFlagSeconds(argv, "accept-timeout", MAX_TIMEOUT_SECONDS) ??
        DEFAULT_ACCEPT_TIMEOUT_SECONDS;
      const expiresInSeconds = durationFlagSeconds(
        argv,
        "expires-in",
        MAX_INVITATION_LIFETIME_SECONDS,
        "the maximum invitation lifetime",
      );
      // Validate the linkage-strategy enum here (not in validateInvite) so an
      // unknown value is a clean usage error (exit 64) before any side effect,
      // mirroring how accept-timeout is parsed above; singleValue rejects a
      // repeat first.
      const linkageStrategy = parseLinkageStrategyFlag(argv);
      const csvDelimiter = csvDelimiterFlag(argv);
      const ownRelay: InviterOwnRelay = {
        turn: relayUrlFlag(argv, "turn"),
        stun: relayUrlFlag(argv, "stun"),
      };
      const folderNames: InvitationFolderNames = {
        folderName: folderNameFlag(argv, "folder-name"),
        outboundFolderName: folderNameFlag(argv, "outbound-folder-name"),
      };
      const sftpRelay = sftpRelayFlag(argv);
      const keyStoreConfig = keyStoreFromFlags(argv);
      const positionals = (argv["args"] as Array<string> | undefined) ?? [];
      // This command sets unknown-options-as-args, so a mistyped `--flag` lands
      // in the positionals rather than being rejected by the top-level
      // strictOptions; reject it here, before any conflict gate, input read, or
      // token mint.
      assertNoUnknownOptions(positionalsBeforeDoubleDash(argv, positionals));
      const resolved = resolveInvitePositionals(positionals);
      // An online invitation runs an exchange, so its stream opens here, ahead
      // of the configuration load and every other refusal past the arguments.
      const openedEventStream =
        resolved.mode === "online"
          ? openEventStream(options.eventStream)
          : undefined;
      const url = resolved.mode === "online" ? resolved.url : undefined;
      assertBootstrapUrlPasswordStorable(argv, url);
      warnIfCommandLineHoldsLiteralCredential(
        commandLineLiteralCredentials(argv, url, BOOTSTRAP_CREDENTIAL_FLAGS),
        log,
      );
      const ready = await validateInvite({
        resolved,
        options,
        acceptTimeout,
        expiresInSeconds,
        linkageStrategy,
        csvDelimiter,
        ownRelay,
        folderNames,
        ...(sftpRelay !== undefined && { sftpRelay }),
        ...(keyStoreConfig !== undefined && { keyStoreConfig }),
        log,
      });

      if (ready.mode === "online") {
        const announceInvitation = (): void => {
          printInvitation(ready.invitation, {
            url: ready.url,
            channel: ready.connection.channel,
            endpoint: ready.connectionEndpoint,
          });
          // The validity contract goes before the wait is announced, and not at
          // exit: a SIGINT exits through the signal handler's process.exit
          // before any post-wait line could run.
          log.info(onlineWaitInvalidationNotice(acceptTimeout));
          log.info("waiting for the partner to accept...");
        };
        // The token is disclosed only after every check above. Over webrtc it
        // waits until the coordination server has accepted this party's
        // registration, so an invitation naming a server that does not answer
        // is never printed; a file-sync channel prints it before connecting.
        const announceOnRegistration = ready.connection.channel === "webrtc";
        if (!announceOnRegistration) announceInvitation();
        const { outcome, configWriteError } = await runOnlineBootstrap({
          connection: ready.connection,
          credentials: ready.credentials,
          dataSpec: ready.dataSpec,
          prepared: ready.prepared,
          sharedSecret: ready.sharedSecret,
          expires: ready.expires,
          keyPath: options.keyFile,
          ...(ready.keyStore !== undefined && { keyStore: ready.keyStore }),
          configPath: options.configFile,
          output: ready.output,
          csvDelimiter,
          verbosity: options.verbosity,
          loggerName: "invite",
          logFile: options.logFile,
          writeRecord: options.record,
          eventStream: openedEventStream,
          allowMemoryShortfall: options.allowMemoryShortfall,
          // The wait for the partner to arrive runs on --accept-timeout; the
          // configuration saved at acceptance does not, so an unattended
          // recurring run is never handed a budget sized for one operator
          // sitting at a terminal.
          runOnlyPeerTimeoutSeconds: acceptTimeout,
          provision: options.serverProvisionRead,
          interactive: stdinAnswersPrompts(resolved.input),
          writePlainLine,
          ...(announceOnRegistration
            ? { onSignalingRegistered: announceInvitation }
            : {}),
        });
        // The summary only; the exit code a failed persistence implies was set
        // where that persistence was lost, so nothing here can raise or lower it.
        logOnlineBootstrapOutcome(log, {
          outcome,
          configFile: options.configFile,
          keyFile: options.keyFile,
          ...(ready.keyStore !== undefined && { keyStore: ready.keyStore }),
          configWriteError,
        });
        // State the peer budget that configuration holds, only once it is
        // actually on disk: the accept timeout this run waited on is not it, and
        // an operator who never reads the file would otherwise have to infer
        // what a later recurring run is bounded by.
        if (outcome === "completed" && configWriteError === undefined)
          log.info(
            persistedPeerBudgetNotice(
              options.peerTimeout,
              acceptTimeout,
              ready.connection.channel,
            ),
          );
        return;
      }

      if (ready.mode === "offlineFromConfig") {
        // The config already exists and sourced the linkage terms; reuse it and
        // write only the key file (refusing to clobber an existing one), after
        // the records below. The operator-authored config content is otherwise
        // left untouched.
        const command =
          ready.provisionedAddress !== undefined
            ? inviteProvisioningCommandAfterCreate(ready.provisionedAddress)
            : INVITE_PROVISIONING_COMMAND;
        const reused = {
          reuse: (keptConfigPath: string) => {
            // Before the token print, so a failure never follows disclosure.
            if (ready.statedPayloadSend !== undefined) {
              if (ready.payloadSendReplaced === true)
                log.warn(
                  replacedPayloadSendWarning(keptConfigPath, "invitation"),
                );
              persistStatedPayloadSend(keptConfigPath, ready.statedPayloadSend);
            }
            // The server this invitation names is the one later runs of
            // this config connect to.
            if (ready.provisionedAddress !== undefined)
              persistProvisionedServerAddress(
                keptConfigPath,
                ready.provisionedAddress,
              );
          },
        };
        const keyData = await invitedKeyContents(
          ready.sharedSecret,
          ready.expires,
        );
        const keyStore = ready.keyStore;
        let keyLocation: string;
        if (keyStore !== undefined) {
          await provisionConfigAndStoredKey(
            command,
            reused,
            keyData,
            keyStore,
            ready.configPath,
          );
          keyLocation = keyStore.location;
        } else
          ({ keyPath: keyLocation } = provisionOfflineCommandFiles(
            command,
            reused,
            keyData,
            { configPath: ready.configPath, keyPath: options.keyFile },
          ));

        printInvitation(ready.invitation, undefined);
        log.info(
          `derived the invitation's linkage terms from ${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(ready.configPath),
          )} and ` +
            (keyStore !== undefined
              ? "saved the key in "
              : "wrote the key file to ") +
            `${redactAndRenderOperatorSuppliedText(
              operatorSuppliedText(keyLocation),
            )} (${invitationExpiryNotice(ready.expires, {
              expiresInGiven: expiresInSeconds !== undefined,
            })}).${keyStore === undefined ? " Keep the key file private." : ""}`,
        );
        log.info(offlineAbandonNotice(keyLocation, keyStore !== undefined));
        if (ready.provisionedAddress !== undefined)
          log.info(
            "wrote the address of the server the provisioning endpoint " +
              "created" +
              (ready.provisionedAddress.hostKeyFingerprint !== undefined
                ? " and its host-key fingerprint"
                : "") +
              " into connection.server in " +
              `${redactAndRenderOperatorSuppliedText(
                operatorSuppliedText(ready.configPath),
              )}; later runs of 'alcove exchange' connect to it without ` +
              "calling the endpoint.",
          );
        log.info(
          `ensure the connection block in ${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(ready.configPath),
          )} is filled in ` +
            `before running 'alcove exchange'. ${CONNECTION_BLOCK_NOTICE}`,
        );
        return;
      }

      const spec = specWithPlaceholderConnection(ready.dataSpec);
      const keyData = await invitedKeyContents(
        ready.sharedSecret,
        ready.expires,
      );
      const keyStore = ready.keyStore;
      const { configPath, keyPath } =
        keyStore !== undefined
          ? {
              configPath: await provisionConfigAndStoredKey(
                INVITE_PROVISIONING_COMMAND,
                { write: spec },
                keyData,
                keyStore,
                options.configFile,
              ),
              keyPath: keyStore.location,
            }
          : provisionOfflineCommandFiles(
              INVITE_PROVISIONING_COMMAND,
              { write: spec },
              keyData,
              { configPath: options.configFile, keyPath: options.keyFile },
            );

      printInvitation(ready.invitation, undefined);
      log.info(
        `wrote config to ${redactAndRenderOperatorSuppliedText(
          operatorSuppliedText(configPath),
        )} and ${keyStore !== undefined ? "the key to" : "key file to"} ` +
          `${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(keyPath),
          )} (${invitationExpiryNotice(ready.expires, {
            expiresInGiven: expiresInSeconds !== undefined,
          })}).${keyStore === undefined ? " Keep the key file private." : ""}`,
      );
      log.info(offlineAbandonNotice(keyPath, keyStore !== undefined));
      log.info(
        `fill in the connection block in ${redactAndRenderOperatorSuppliedText(
          operatorSuppliedText(configPath),
        )} before running ` + `'alcove exchange'. ${CONNECTION_BLOCK_NOTICE}`,
      );
    });
  } finally {
    closeLogging?.();
  }
}

// --- Helpers -----------------------------------------------------------------

function specWithPlaceholderConnection(
  dataSpec: ResolvedDataSpec,
): ExchangeSpec {
  const connection: ConnectionConfig = withWebRTCPeerRole(
    connectionFromEndpoint(undefined).connection,
    "inviter",
  );
  return { connection, ...dataSpec };
}

/**
 * Show the note for the authored terms' strategy at the point of selection
 * (`linkageStrategyNote`), when the operator's `--linkage-strategy` was
 * applied to them: the single-pass disclosure-tradeoff note only for a run
 * that is single-pass in fact. A no-op for `cascade` or an absent selection.
 * Called only from the two paths where the flag is actually applied (online
 * and infer-from-input) -- not the config-as-source path, where the flag is
 * reported as ignored and the note would misrepresent what was used.
 */
function noteLinkageStrategySelection(
  strategy: LinkageStrategy | undefined,
  terms: LinkageTerms,
  log: ReturnType<typeof getLogger>,
): void {
  if (strategy === undefined) return;
  const note = linkageStrategyNote(terms);
  if (note !== undefined) log.info(note);
}

/**
 * How long a later `alcove exchange` run from a configuration recording no
 * `peer_timeout_ms` waits for the partner to arrive, phrased for the channel
 * that run will use.
 *
 * Each figure is read from the constant the channel's own transport falls back
 * to: the file-sync pair from core's rendezvous budget, webrtc from the
 * rendezvous budget `webRtcDialFrom` leaves unset. These values differ by
 * transport, so quoting one transport's number on another channel would
 * misreport the wait. A channel with no default named here gets the reference
 * row instead.
 */
function absentPeerBudgetDefaults(
  channel: ConnectionConfig["channel"],
): string {
  switch (channel) {
    case "sftp":
    case "filedrop":
      return (
        "the file-sync transport's default wait for the partner " +
        `(${DEFAULT_PEER_TIMEOUT_MS / 1000}s)`
      );
    case "webrtc":
      return (
        "the webrtc transport's default wait for the partner: " +
        `${DEFAULT_RENDEZVOUS_TIMEOUT_MS / 1000}s to meet it at the rendezvous`
      );
    default:
      return (
        "that channel's own transport defaults (the peer_timeout_ms row of " +
        "https://github.com/georgetown-mdi/alcove/blob/main/docs/" +
        "EXCHANGE_REFERENCE.md)"
      );
  }
}

/**
 * The line reporting which arrival wait the configuration an online invite
 * just saved holds, logged once that configuration is on disk.
 *
 * `--accept-timeout` bounds the invite's own run and is not written: the two
 * timeouts bound different lifetimes -- one operator waiting at a rendezvous,
 * versus every later unattended `alcove exchange` -- so the configuration
 * instead records `--peer-timeout` when the operator set one, and nothing
 * otherwise. Absent a recorded value, those runs fall to the channel's own
 * defaults (see {@link absentPeerBudgetDefaults}). Either way, the value is
 * named here rather than left to be read out of the file.
 *
 * @internal exported for testing
 */
export function persistedPeerBudgetNotice(
  persistedPeerTimeoutSeconds: number | undefined,
  acceptTimeoutSeconds: number,
  channel: ConnectionConfig["channel"],
): string {
  if (persistedPeerTimeoutSeconds !== undefined)
    return (
      "the saved configuration records connection.options.peer_timeout_ms as " +
      `${persistedPeerTimeoutSeconds}s, from --peer-timeout: that is how long ` +
      "a later 'alcove exchange' waits for the partner to arrive. " +
      `--accept-timeout (${acceptTimeoutSeconds}s) bounded this run alone.`
    );
  return (
    "the saved configuration records no connection.options.peer_timeout_ms: " +
    `--accept-timeout (${acceptTimeoutSeconds}s) bounded this run alone, so a ` +
    `later 'alcove exchange' waits on ${absentPeerBudgetDefaults(channel)}. ` +
    "Pass --peer-timeout at invite time, or set " +
    "connection.options.peer_timeout_ms in that configuration, to give those " +
    "runs a wait of your own."
  );
}

/**
 * The notice logged once an online invitation has been printed and the inviter
 * begins waiting: it states the invitation's validity contract -- accepted only
 * while this command waits at the rendezvous. Cancelling (Ctrl-C), the
 * connection timing out, or reaching the accept-timeout all leave the rendezvous
 * and discard the one-time setup secret (held only in memory until a handshake
 * succeeds), so the invitation can no longer be accepted afterward. The
 * user-facing half of the early-revocation guarantee the inviter's exit already
 * enforces (see docs/CLI.md, "Online invitation").
 *
 * @internal exported for testing
 */
export function onlineWaitInvalidationNotice(
  acceptTimeoutSeconds: number,
): string {
  return (
    "This invitation can be accepted only while this command is waiting. If " +
    "you cancel it (Ctrl-C), the connection times out, or the accept-timeout " +
    `(${acceptTimeoutSeconds}s) is reached before your partner accepts, the ` +
    "invitation can no longer be accepted. Run 'alcove invite' again to " +
    "issue a fresh one."
  );
}

/**
 * The hint logged after an offline invitation is written, naming the
 * early-abandonment path. Unlike the online flow (whose pending secret lives
 * only in memory during the wait), the offline flow persists the pending
 * shared secret to the key file at `keyPath`; deleting that file invalidates
 * the invitation before its nominal `expires`, since the offline key exchange
 * cannot complete without it. Directs deleting only the key file, never the
 * configuration, so an existing recurring exchange stays undisturbed. The
 * offline counterpart to {@link onlineWaitInvalidationNotice} (see
 * docs/CLI.md, "Offline invitation").
 *
 * @internal exported for testing
 */
export function offlineAbandonNotice(
  keyPath: string,
  inKeyStore = false,
): string {
  if (inKeyStore)
    return (
      "To withdraw this invitation before it expires, delete the current " +
      `version of ${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(keyPath),
      )} in Vault; without it the invitation can no longer complete a ` +
      "handshake. Leave the configuration file in place."
    );
  return (
    "To withdraw this invitation before it expires, delete the key file " +
    `(${redactAndRenderOperatorSuppliedText(
      operatorSuppliedText(keyPath),
    )}); without it the invitation can no longer complete a ` +
    "handshake. Delete only the key file. Leaving any configuration file in " +
    "place keeps an existing recurring exchange undisturbed."
  );
}

/**
 * How the accept templates name the invitation: a placeholder for the file the
 * partner saves it in, never the invitation itself.
 *
 * Every template below is a diagnostic line, routed through the process-wide
 * log sink (`--log-file`, or re-emitted by anything that captures stderr);
 * interpolating the invitation into one would put the secret in that routing,
 * so the invitation itself is delivered only on the stdout line below. It
 * stands beside `<INPUT_FILE>`, a placeholder for the same reason of shape: the
 * template is a recipe to fill in, not a line to paste unchanged.
 *
 * {@link ../../test/unit/commands/invite.test.ts} holds the runtime check: the
 * invite command's diagnostic output must contain no substring of the
 * invitation it prints.
 */
const INVITATION_FILE_PLACEHOLDER = "<INVITATION FILE>";

/** The invitation argument the accept templates give: the `@`-file form, so a
 * partner who follows the template draws no command-line credential notice.
 * Double-quoted because PowerShell parses a bare `@name` as splatting. */
const INVITATION_FILE_ARGUMENT = `"@${INVITATION_FILE_PLACEHOLDER}"`;

/** The line telling the partner to save `what` (the invitation, or the link
 * holding it) in the file the template names. */
function invitationFileLine(what: "invitation" | "link"): string {
  return `after saving the ${what} printed above in ${INVITATION_FILE_PLACEHOLDER}`;
}

/** The identity placeholder the accept templates use. Accepting requires the
 * partner's own label -- Alcove stands in none -- so the template names the flag
 * where the partner meets the command, rather than leaving the refusal to teach
 * it. A placeholder for the same reason `<INPUT_FILE>` is: nobody but the partner
 * can choose the name their side is known by. Left unquoted like `<INPUT_FILE>`,
 * so a partner who pastes the template unreplaced gets a shell redirect error
 * instead of a run that accepts under the literal placeholder text; the partner
 * quotes their filled-in value themselves if it contains spaces. */
const IDENTITY_PLACEHOLDER = "--identity <YOUR NAME, YOUR ORGANIZATION>";

/**
 * The phrase stating when an offline invitation expires: the local time with
 * its zone, the UTC instant beside it, and the time left. Absent an
 * `--expires-in`, it names the flag, since the one-hour default is short for a
 * partner reached by email.
 *
 * @internal exported for testing
 */
export function invitationExpiryNotice(
  expires: string,
  options: { expiresInGiven: boolean; now?: Date; timeZone?: string },
): string {
  const instant = new Date(expires);
  const local = new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
    ...(options.timeZone !== undefined ? { timeZone: options.timeZone } : {}),
  }).format(instant);
  const remainingMinutes = Math.max(
    0,
    Math.round(
      (instant.getTime() - (options.now ?? new Date()).getTime()) / 60_000,
    ),
  );
  const notice =
    `the invitation expires ${local} (${expires}), ` +
    `in ${remainingPhrase(remainingMinutes)}`;
  return options.expiresInGiven
    ? notice
    : `${notice}; if your partner needs longer to accept, pass --expires-in (e.g. --expires-in 2d)`;
}

/** A whole number of minutes in the largest unit that states it exactly. */
function remainingPhrase(minutes: number): string {
  const unit = (count: number, name: string) =>
    `${count} ${name}${count === 1 ? "" : "s"}`;
  if (minutes >= 1440 && minutes % 1440 === 0)
    return unit(minutes / 1440, "day");
  if (minutes >= 60 && minutes % 60 === 0) return unit(minutes / 60, "hour");
  return unit(minutes, "minute");
}

/** What an online invitation's accept template is written from. */
interface OnlineInvitationTemplateSource {
  url: URL;
  channel: ConnectionConfig["channel"];
  /** The endpoint the invitation names; a split filedrop pair adds the
   * partner's `--outbound-path` to the template. */
  endpoint?: ConnectionEndpoint;
}

/**
 * Print the invitation string (to stdout, so it is captured even at a quiet log
 * level) with the usage instructions for the partner. An online file-sync
 * invitation's accept template names the folder or server the partner reaches
 * it at; an online webrtc invitation's does not, since there is no shared
 * server to type -- the invitation's own endpoint names the coordination
 * server, so accepting dials it in one command while this one waits.
 *
 * Invited through a web app's address, the partner may be a browser user, so
 * stdout holds the app's accept link with the invitation in its fragment,
 * which both the web app and `alcove accept` take.
 *
 * The templates name the invitation by {@link INVITATION_FILE_PLACEHOLDER}
 * rather than including it.
 */
function printInvitation(
  invitation: string,
  online: OnlineInvitationTemplateSource | undefined,
): void {
  const log = getLogger("invite");
  const webAppOrigin =
    online !== undefined && isWebAppAddress(online.url)
      ? online.url.origin
      : undefined;
  log.info(
    "Share this invitation with your partner over a trusted, out-of-band " +
      "channel:",
  );
  // The invitation is the primary artifact; emit it on stdout regardless of log
  // level so it is reliably captured for copy/paste.
  console.log(
    webAppOrigin !== undefined
      ? webAppAcceptLink(webAppOrigin, invitation)
      : invitation,
  );
  log.info(partnerAcceptInstructions(online));
}

/**
 * The instructions {@link printInvitation} logs after the invitation: the
 * `alcove accept` command the partner runs, for an offline invitation
 * (`online` undefined) or an online one at `online.url`.
 *
 * @internal exported for testing
 */
export function partnerAcceptInstructions(
  online: OnlineInvitationTemplateSource | undefined,
): string {
  const acceptCommand = (serverArgument?: string) =>
    `  alcove accept ${IDENTITY_PLACEHOLDER} ` +
    (serverArgument !== undefined ? `${serverArgument} ` : "") +
    `${INVITATION_FILE_ARGUMENT} <INPUT_FILE>`;
  if (online === undefined)
    return (
      `Your partner accepts with:\n${acceptCommand()}\n` +
      `${invitationFileLine("invitation")}.`
    );
  if (isWebAppAddress(online.url))
    return (
      "Send your partner the link printed above. In the web app they open " +
      "it; with the alcove command line they accept and run the exchange " +
      `with:\n${acceptCommand()}\nrun while this command is still waiting, ` +
      `${invitationFileLine("link")}.\n` +
      LINK_REWRITING_MAIL_NOTE
    );
  if (online.channel === "webrtc")
    return (
      "Your partner accepts and runs the exchange with:\n" +
      `${acceptCommand()}\nrun while this command is still waiting, ` +
      `${invitationFileLine("invitation")}. ` +
      BROWSER_PARTNER_PASTE_INSTRUCTION
    );
  return (
    "Your partner accepts and runs the exchange with:\n" +
    `${acceptCommand(partnerServerArgument(online.url, online.endpoint))}\n` +
    `${invitationFileLine("invitation")}.` +
    splitFolderLine(online.url, online.endpoint)
  );
}

/** The line after a printed link, for mail that rewrites links. */
const LINK_REWRITING_MAIL_NOTE =
  "Some email programs rewrite links. If yours does, send a file holding " +
  "the link above instead.";

/** How a partner who uses the web app accepts a bare invitation. */
const BROWSER_PARTNER_PASTE_INSTRUCTION =
  "A partner who uses the web app instead pastes the invitation under " +
  '"Have an invitation? Paste it here" on the app\'s start page, also ' +
  "while this command is still waiting.";

/**
 * The web app's accept link for `invitation`, at the app's `origin`. The
 * invitation rides in the fragment, which a browser never sends to the server.
 *
 * @internal exported for testing
 */
export function webAppAcceptLink(origin: string, invitation: string): string {
  return `${origin}${INVITATION_ACCEPT_ROUTE_PATH}#${invitation}`;
}

/** The folder placeholder an online file-drop accept template names: the
 * partner reaches the shared folder at a path of their own, never this
 * party's mount. */
const SHARED_FOLDER_PLACEHOLDER = "file://<YOUR PATH TO THE SHARED FOLDER>";

/**
 * The server argument an online file-sync accept template names: the shared
 * folder by placeholder, or the SFTP server with any credentials embedded in
 * the URL stripped -- the partner supplies their own, and a password must not
 * reach the terminal or logs. A split filedrop endpoint names only its folders,
 * so the partner gives a path for each: the folder they write to as
 * `--outbound-path`, the one they read from in the URL. The inviter's folder
 * names stay out of the command, which the partner pastes into a shell;
 * {@link splitFolderLine} names them beside it.
 */
function partnerServerArgument(
  url: URL,
  endpoint: ConnectionEndpoint | undefined,
): string {
  if (url.protocol !== "file:") return redactUrlCredentials(url);
  if (!isSplitFiledropEndpoint(endpoint)) return SHARED_FOLDER_PLACEHOLDER;
  return OWN_SPLIT_FOLDER_ARGUMENTS_TEMPLATE;
}

function isSplitFiledropEndpoint(
  endpoint: ConnectionEndpoint | undefined,
): endpoint is ConnectionEndpoint & {
  channel: "filedrop";
  inboundPath: string;
} {
  return endpoint?.channel === "filedrop" && endpoint.inboundPath !== undefined;
}

/**
 * The line, after the accept command, naming the two folders of a split
 * filedrop endpoint as the inviter calls them, or nothing for any other
 * invitation. The names are the inviter's text, so they appear here and never
 * in the command line.
 */
function splitFolderLine(
  url: URL,
  endpoint: ConnectionEndpoint | undefined,
): string {
  if (url.protocol !== "file:" || !isSplitFiledropEndpoint(endpoint)) return "";
  const named = (name: string | undefined): string =>
    `"${redactAndSanitizeForDisplay(name ?? "").replaceAll('"', '\\"')}"`;
  return (
    `\nThey write to the folder named ${named(endpoint.inboundPath)} and ` +
    `read from the folder named ${named(endpoint.outboundPath)}.`
  );
}

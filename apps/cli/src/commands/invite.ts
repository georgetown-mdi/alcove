import path from "node:path";

import type { Argv, Arguments } from "yargs";

import { endpointFromConnection } from "@alcove/exchange-file/endpointProducer";
import {
  MAX_RELAY_LOCATOR_URL_LENGTH,
  safeParseConnectionConfig,
  MAX_RELAY_LOCATOR_URLS,
  MAX_TIMEOUT_WHOLE_DAYS,
  readRelayUrlValue,
  relayUrlPortRefusal,
  generateSharedSecret,
} from "@alcove/connection-settings/connection";
import { CONNECTION_BLOCK_NOTICE } from "@alcove/exchange-file/connectionGuidance";
import {
  MAX_FOLDER_NAME_LENGTH,
  isBareFolderName,
  lastPathSegment,
} from "@alcove/exchange-file/folderName";
import {
  INVITATION_ACCEPT_ROUTE_PATH,
  INVITATION_LIFETIME_SECONDS,
  MAX_INVITATION_LIFETIME_SECONDS,
  invitationExpires,
} from "@alcove/exchange-file/invitation";
import { termsStatingDeclaredPayloadSend } from "@alcove/linkage-terms/metadata";
import { serverProvisionOf } from "@alcove/exchange-file/serverProvision";
import {
  SFTP_RELAY_URL_EXAMPLE,
  readEnteredSftpRelayUrl,
} from "@alcove/connection-settings/sftpRelayUrl";
import { DEFAULT_PEER_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import {
  assertInvitationTermsUsable,
  encodeUsableInvitation,
} from "@alcove/exchange-file/unusableInvitation";
import { assertTermsRunnable } from "@alcove/exchange/exchange";
import { assertDisclosedNamesCarriable } from "@alcove/exchange/payloadExchange";
import { computeCertificateFingerprint } from "@alcove/signing/signingIdentity";
import { formatWaitDuration } from "@alcove/failure-causes/failureCause";
import { isBareSignalingHost } from "@alcove/connection-settings/signalingServerAddress";
import { getLogger } from "@alcove/untrusted-text/logger";
import { localTimeText } from "@alcove/failure-causes/localTime";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { isWebAppAddress } from "@alcove/webrtc/webAppSignaling";
import type {
  ConnectionConfig,
  FileDropConnectionConfig,
  SFTPConnectionConfig,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/exchange-file/invitation";
import type { KeyStoreConfig } from "@alcove/exchange-file/keyStore";
import type { SigningConfig } from "@alcove/signing/signing";
import type {
  LinkageStrategy,
  LinkageTerms,
  Payload,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { PreparedExchange } from "@alcove/exchange/exchange";

import {
  assertRunConfigWritesUnanchored,
  configPlaceholderFields,
  csvDelimiterForRun,
  persistStatedPayloadSend,
  readInviteConfigSource,
  replacedPayloadSendWarning,
} from "../config";
import type { InviteConfigSource } from "../config";
import { invitedKeyContents } from "../keyFile";
import { refuseOwnTermsEveryRunRefuses } from "../refusedRuns";
import type { InvitationWaitEnd } from "../failureRemedy";
import type { KeyStore } from "../keyStore";
import { keyStoreWords, sentenceStart } from "../keyStoreWords";
import {
  addKeyStoreOptions,
  keyStoreFromFlags,
  withKeyStoreConfig,
  openEmptyKeyStore,
  refuseKeyStoreFlagsBesideKeptConfig,
} from "../keyStoreOptions";
import { resolveIdentity, resolveInvitationIdentity } from "../partyIdentity";
import { loadCertificateModeIdentity } from "../certificateModeIdentity";
import { readConnectionCredentials } from "../util/atSignRefs";
import type { ResolvedConnectionCredentials } from "../util/atSignRefs";
import { DURATION_VALUE_HELP } from "../util/duration";
import { runOrExit } from "../util/exit";
import { openEventStream } from "../eventStream";
import {
  assertNoUnknownOptions,
  csvDelimiterFlag,
  durationFlagSeconds,
  MAX_TIMEOUT_HELP,
  MAX_TIMEOUT_SECONDS,
  singleValue,
} from "../util/flags";
import {
  declarePositionals,
  positionalAt,
  positionalsBeforeDoubleDash,
  refuseSurplusPositionals,
} from "../util/positionals";
import { configureLogging } from "../util/logging";
import { stdinAnswersPrompts } from "../util/prompt";
import { redactUrlCredentials } from "@alcove/connection-settings/urlComponents";
import {
  configFileArgument,
  shownPath,
  shownWholePath,
} from "@alcove/party-files/commandLine";
import {
  assertPathsSavable,
  resolveConfigFilePath,
} from "@alcove/party-files/configFilePaths";
import {
  locateOwnSigningIdentity,
  signingWithLine,
  warnOfSigningIdentityLocation,
} from "@alcove/party-files/signingIdentityLocation";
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
  isUnreadableServerAddress,
  looksLikeUrl,
  unreadableServerAddressError,
  type InviterConnectionConfig,
  type InviterOwnRelay,
} from "../connectionFromUrl";
import { refuseMissingUrlFolders } from "../connection/missingFolders";
import { renderInvitationTermsDisclosure } from "../exchangeDisclosure";
import { consentSurfaceSink } from "../invitationDisplay";
import { saveInvitationFile } from "../invitationFile";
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
  addAllowBlankColumnOption,
  addCsvDelimiterOption,
  allowBlankColumnFlag,
  connectionOverridesFrom,
  addLinkageStrategyOption,
  parseCommonBootstrapArgs,
  warnConnectionPerPollShortInterval,
  warnLowPollingFrequency,
  warnOptionsOverridesIgnoredOffline,
  warnServerOverridesIgnoredOffline,
  warnUnsupportedFileSyncFlags,
  warnUnsupportedWebRTCServerFlags,
  warnUnusedConnectionFlags,
  type CommonBootstrapOptions,
} from "../optionDefinitions";
import {
  allowBlankColumnNoEffect,
  refuseAllowedColumnsNotInInput,
} from "../blankColumns";
import { preflightOutputFolder } from "../resultFile";
import {
  buildDataSpec,
  columnSettingsFor,
  parseLinkageStrategyFlag,
  prepareForOnlineExchange,
  type ResolvedDataSpec,
} from "../dataSpec";
import { describeInputSource, loadInputRows } from "../inputRows";
import {
  connectionFromEndpoint,
  OWN_SPLIT_FOLDER_ARGUMENTS_TEMPLATE,
} from "../invitationEndpoint";
import {
  logOnlineBootstrapOutcome,
  runOnlineBootstrap,
} from "../onlineBootstrap";
import {
  assertBootstrapUrlPasswordStorable,
  BOOTSTRAP_CREDENTIAL_FLAGS,
  commandLineLiteralCredentials,
  warnIfCommandLineHoldsLiteralCredential,
} from "../literalCredentials";

const INVITE_OFFLINE_FORM = "[INPUT_FILE]";
const INVITE_ONLINE_FORM = "URL INPUT_FILE [OUTPUT_FOLDER]";
const INVITE_OFFLINE_USAGE = `--identity IDENTITY ${INVITE_OFFLINE_FORM}`;
const INVITE_ONLINE_USAGE = `--identity IDENTITY ${INVITE_ONLINE_FORM}`;
const INVITE_USAGE = [
  `${INVITE_OFFLINE_USAGE} (offline)`,
  `${INVITE_ONLINE_USAGE} (online)`,
];

// The addresses an online webrtc invitation is made over.
const WEBRTC_INVITE_SCHEMES = "http://, https://, ws://, or wss://";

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
      addAllowBlankColumnOption(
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
        ),
      )
        .positional("args", {
          type: "string",
          array: true,
          // Offline, INPUT_FILE is optional: linkage terms come from a pre-existing
          // config when one is present, and are inferred from INPUT_FILE otherwise.
          // Online still requires INPUT_FILE (the data to exchange).
          describe: `${INVITE_OFFLINE_FORM} (offline), or ${INVITE_ONLINE_FORM} (online)`,
        })
        .usage(
          "Usage:\n" +
            `  $0 invite [options] ${INVITE_OFFLINE_USAGE.padEnd(36)}(offline)\n` +
            "  $0 invite [options] --identity IDENTITY URL INPUT_FILE\n" +
            `${"[OUTPUT_FOLDER]".padEnd(60)}(online)\n\n` +
            "Offline: make an invitation to send your partner over a\n" +
            "channel you trust, and write the configuration and key file this\n" +
            "party keeps. Online: also connect, wait for the partner to\n" +
            "accept, and run the exchange. At a terminal the invitation is saved\n" +
            "to a new file, invitation-<time>.txt, beside the configuration. It is\n" +
            "printed instead where the output goes to a file or a program, or\n" +
            "where URL is the web app's address, which makes it a link.\n\n" +
            "Offline, linkage terms are taken from a\n" +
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
          "giving up (default: until the invitation expires, " +
          `${MAX_TIMEOUT_HELP}). Without --expires-in, the invitation also ` +
          "expires after this long. " +
          DURATION_VALUE_HELP,
      })
      .option("expires-in", {
        type: "string",
        describe:
          "override the invitation lifetime (default: 1 hour, or an online " +
          "invitation's --accept-timeout, maximum: 365d). " +
          DURATION_VALUE_HELP,
      }),
    "invite",
  )
    .option("turn", {
      type: "string",
      describe:
        "a TURN relay url (turn: or turns:) named in the invitation for " +
        "your partner and saved in connection.turn. Each run signs in with a " +
        "credential made from the shared secret, so the relay must accept it " +
        "and the url takes no username or credential. Separate several urls " +
        "with commas, or repeat the flag. Only for an " +
        `online invitation over an ${WEBRTC_INVITE_SCHEMES} URL.`,
    })
    .option("stun", {
      type: "string",
      describe:
        "a STUN server url (stun: or stuns:) named in the invitation for " +
        "your partner and saved in connection.stun, in place of the built-in " +
        "default. Separate several urls with commas, or repeat the flag. " +
        "Only for an " +
        `online invitation over an ${WEBRTC_INVITE_SCHEMES} URL.`,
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
        `app can reach the server (for example ${SFTP_RELAY_URL_EXAMPLE}). ` +
        "Default: connection.sftp_relay " +
        "of the configuration; an online invitation saves it there. The " +
        "command itself connects over SSH and does not use it.",
    });
}

/**
 * Read `--sftp-relay` off parsed args, in the form an invitation names it:
 * `undefined` when absent, a {@link UsageError} naming the flag when repeated
 * or refused by the library's SFTP relay url rule.
 *
 * @internal exported for testing
 */
export function sftpRelayFlag(argv: Arguments): string | undefined {
  const raw = singleValue(argv, "sftp-relay");
  if (raw === undefined) return undefined;
  const { url, refusal } = readEnteredSftpRelayUrl(String(raw), "--sftp-relay");
  if (refusal !== undefined) throw new UsageError(`${refusal.message}.`);
  return url;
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
  return placeholders.length === 0 || safeParseConnectionConfig(block).success;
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
    const port = urls
      .map((url, position) =>
        relayUrlPortRefusal(url, name, urls.length > 1 ? position : undefined),
      )
      .find((refusal) => refusal !== undefined);
    if (port !== undefined)
      throw new UsageError(
        `--${name}` +
          (values.length > 1 ? ` (occurrence ${index + 1})` : "") +
          `: ${port}`,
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
 * What an invitation from the configuration at `configFile` prints where its
 * server's `provision` block has `mode: create`, whose endpoint nothing calls.
 * The step removes the block, since without the mode alone every run would
 * call that endpoint to start the server.
 */
function createModeNotice(configFile: string): string {
  return (
    "Alcove no longer makes a new server for an invitation, so `mode: create` " +
    `in ${shownPath(configFile)} has no effect: this configuration uses the server in ` +
    "connection.server. To take the setting out of the file, run:\n" +
    `  alcove config set${configFileArgument(configFile)} ` +
    "--unset connection.server.provision"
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
 * Finish the invitation endpoint `source` gives, `undefined` where it names
 * none: say which of `--sftp-relay` and the folder-name flags the invitation
 * does not use, and which folder names it gives.
 *
 * On an sftp endpoint from a configuration, `--sftp-relay` replaces the
 * file's `connection.sftp_relay` for this invitation alone. An endpoint from a
 * URL already names the flag's relay, which its connection holds.
 */
function finishInvitationEndpoint<T extends ConnectionEndpoint | undefined>(
  endpoint: T,
  source: "url" | "configuration" | "input file",
  { folderNames, sftpRelay, options, log }: ValidateModeParams,
): T {
  if (source === "input file")
    warnFolderNamesIgnored(folderNames, endpoint, log);
  let finished = endpoint;
  if (sftpRelay !== undefined && endpoint?.channel !== "sftp")
    log.info(
      "--sftp-relay applies only to an invitation that names an SFTP server: " +
        "one over an sftp:// or ssh:// URL, or an offline invitation from a " +
        "configuration whose sftp connection names its host, so it was ignored.",
    );
  else if (sftpRelay !== undefined && source === "configuration") {
    finished = { ...endpoint, relayUrl: sftpRelay } as T;
    if (
      endpoint?.channel === "sftp" &&
      endpoint.relayUrl !== undefined &&
      endpoint.relayUrl !== sftpRelay
    )
      log.info(
        "the invitation names the SFTP relay --sftp-relay gives, in place of " +
          "connection.sftp_relay in " +
          `${shownPath(options.configFile)}; this invite does not change that setting.`,
      );
  }
  if (source !== "input file")
    warnFolderNamesIgnored(folderNames, endpoint, log);
  if (endpoint?.channel === "filedrop")
    log.info(filedropFolderNamesNotice(endpoint));
  return finished;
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
  const arg0 = positionalAt(positionals, 0);

  if (arg0 !== undefined && isInviteUrl(arg0)) {
    const input = positionalAt(positionals, 1);
    if (input === undefined)
      throw new UsageError(
        "online invitation requires an input file; usage: alcove invite " +
          INVITE_ONLINE_USAGE,
      );
    refuseSurplusPositionals(positionals.length, 3, "invite", INVITE_USAGE);
    const output = positionalAt(positionals, 2);
    return { mode: "online", url: new URL(arg0), input, output };
  }

  // A command line with more than an input file was meant as an online one.
  if (positionals.length > 1 && isUnreadableServerAddress(arg0))
    throw unreadableServerAddressError();
  refuseSurplusPositionals(positionals.length, 1, "invite", INVITE_USAGE);
  return { mode: "offline", input: arg0 };
}

/**
 * Mint-time wording for the shared linkage pre-flight
 * ({@link checkLinkageSatisfiability}): it grades the terms, this function
 * supplies the copy for {@link LinkagePreflightMessaging}. `configPath` names
 * the file the terms came from, composed raw -- the CLI's error boundary
 * escapes the rendered chain once.
 */
function mintPreflightMessaging(configPath: string): LinkagePreflightMessaging {
  return {
    source: "configuration",
    configPath,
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
 * effects (giving out the token, writing files, opening a connection): conflict
 * detection, URL validation (online), input reading, and minting+encoding the
 * invitation. The caller's commit step performs the side effects from this
 * bundle, so a failure here aborts before the live token is given out or a
 * config is written. Diagnostics are logged here, before it is given out.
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
      /** Encodes the invitation, its lifetime starting at the call. */
      mintInvitation: () => Promise<MintedInvitation>;
      times: OnlineInvitationTimes;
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
      // Whether the config's connection block is one a run can read, with no
      // placeholder left in it.
      connectionFilledIn: boolean;
      invitation: string;
      expires: string;
      sharedSecret: string;
      // The opened, empty store the config's key_store names, which takes
      // the key in place of the key file.
      keyStore?: KeyStore;
    };

/** How long an online invitation lasts and how long this command waits on it. */
interface OnlineInvitationTimes {
  lifetimeSeconds: number;
  /** At most `lifetimeSeconds`. */
  waitSeconds: number;
  /** What sets `waitSeconds`. */
  waitEnd: InvitationWaitEnd;
}

/**
 * An online invitation's times from `--accept-timeout` and `--expires-in`: each
 * holds as given, and either one alone sets both. The wait is cut to the
 * lifetime and to {@link MAX_TIMEOUT_SECONDS}, the longest a timer holds.
 *
 * @internal exported for testing
 */
export function onlineInvitationTimes(
  acceptTimeoutSeconds: number | undefined,
  expiresInSeconds: number | undefined,
): OnlineInvitationTimes {
  const lifetimeSeconds =
    expiresInSeconds ?? acceptTimeoutSeconds ?? INVITATION_LIFETIME_SECONDS;
  if (
    acceptTimeoutSeconds !== undefined &&
    acceptTimeoutSeconds <= lifetimeSeconds
  )
    return {
      lifetimeSeconds,
      waitSeconds: acceptTimeoutSeconds,
      waitEnd: "accept-timeout",
    };
  if (lifetimeSeconds > MAX_TIMEOUT_SECONDS)
    return {
      lifetimeSeconds,
      waitSeconds: MAX_TIMEOUT_SECONDS,
      waitEnd: "longest-wait",
    };
  return {
    lifetimeSeconds,
    waitSeconds: lifetimeSeconds,
    waitEnd: expiresInSeconds === undefined ? "default-lifetime" : "expires-in",
  };
}

const LONGEST_WAIT = `about ${MAX_TIMEOUT_WHOLE_DAYS} days`;

/**
 * Validate and prepare an invitation without committing any side effect. Throws
 * (for the shared {@link runOrExit} mapper) on any failure. An offline
 * invitation's lifetime starts here, when its shared secret is minted; an
 * online one's when the caller mints it, once the server is up.
 *
 * `expiresInSeconds`, when given, overrides the default 1-hour lifetime, or the
 * one {@link onlineInvitationTimes} takes from `acceptTimeout`, and is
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
  given: ValidateInviteParams,
): Promise<InviteReady> {
  const params = { ...given, folderNames: given.folderNames ?? {} };
  const { resolved, options, ownRelay, log } = params;
  const lifetimeSeconds =
    params.expiresInSeconds ?? INVITATION_LIFETIME_SECONDS;

  // The input is read at most once per invocation. The three modes below are
  // mutually exclusive, and each reads the input through a single
  // loadInputRows call with allowStdin enabled. When the input is `-` that
  // stream is process.stdin, which is single-use, so this exclusivity is
  // critical: merging the modes such that two loadInputRows calls could both
  // run would read stdin twice and silently yield empty rows the second time.
  if (resolved.mode === "online") return validateOnlineInvite(params, resolved);

  // Offline: the connection block is written as a placeholder to edit, not
  // built from a URL, so the connection overrides cannot take effect; say so
  // rather than drop them silently. The two blocks have distinct remedies.
  warnServerOverridesIgnoredOffline(options, log);
  warnOptionsOverridesIgnoredOffline(options, log);
  for (const name of relayFlagsGiven(ownRelay))
    log.info(
      `--${name} applies only to an online invitation over a webrtc URL ` +
        `(${WEBRTC_INVITE_SCHEMES}), so it was ignored. An ` +
        "offline invitation names the " +
        `relay in connection.${name} of a webrtc configuration; set it there.`,
    );

  // Offline. Linkage terms come from a pre-existing config when one is present
  // at the config path, and are inferred from the input file otherwise.
  const configSource = readInviteConfigSource(options.configFile);
  if (configSource !== undefined)
    return validateInviteFromConfig(
      params,
      resolved,
      configSource,
      lifetimeSeconds,
    );
  finishInvitationEndpoint(undefined, "input file", params);
  return validateInviteFromInput(params, resolved, lifetimeSeconds);
}

/** The parameters of {@link validateInvite}. */
interface ValidateInviteParams {
  resolved: ReturnType<typeof resolveInvitePositionals>;
  options: CommonBootstrapOptions;
  /** `--accept-timeout`, in seconds; an offline invitation does not use it. */
  acceptTimeout?: number;
  expiresInSeconds?: number;
  linkageStrategy?: LinkageStrategy;
  /** The field delimiter this run reads its input by and, on the online path,
   * writes its result with; recorded in the configuration this command writes
   * so the recurring exchange it governs needs no flag. */
  csvDelimiter?: string;
  /** The columns `--allow-blank-column` names, recorded in the
   * configuration this command writes. */
  allowedBlankColumns?: string[];
  /** The relay `--turn` / `--stun` name, applied on a webrtc URL. */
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

/** {@link ValidateInviteParams} as each mode takes them. */
type ValidateModeParams = ValidateInviteParams & {
  folderNames: InvitationFolderNames;
};

type ResolvedInvite = ReturnType<typeof resolveInvitePositionals>;
type InputRows = Awaited<ReturnType<typeof loadInputRows>>;

/** {@link validateInvite} for an invitation that runs its own exchange at a server URL. */
async function validateOnlineInvite(
  params: ValidateModeParams,
  resolved: Extract<ResolvedInvite, { mode: "online" }>,
): Promise<InviteReady> {
  const {
    options,
    acceptTimeout,
    linkageStrategy,
    csvDelimiter,
    allowedBlankColumns,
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
  if (acceptTimeout !== undefined && acceptTimeout <= 0)
    throw new UsageError(
      `accept-timeout must be a positive duration; got ${acceptTimeout}s`,
    );
  const times = onlineInvitationTimes(acceptTimeout, params.expiresInSeconds);
  // Detect a pre-existing config or key file before anything else so a
  // bootstrap never clobbers either partway through an exchange. Reusing a
  // pre-existing config as the linkage-terms source is a documented remaining
  // limitation (see docs/CLI.md "Online invitation").
  assertNoProvisionConflicts(
    { configPath: options.configFile, keyPath: options.keyFile },
    params.keyStoreConfig !== undefined ? ["config"] : undefined,
    "online-invite",
  );
  // Refuse an unusable output folder here, before the invitation is given out,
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
  // this run alone, through runOnlineBootstrap's issueInvitation.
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
  // before the invitation is given out.
  assertPathsSavable(
    {
      connection,
      ...(params.keyStoreConfig !== undefined && {
        keyStore: params.keyStoreConfig,
      }),
    },
    options.configFile,
  );
  // Read before the invitation is given out: an unreadable file must not leave
  // an invitation behind.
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
  // applyConnectionOverrides drops each flag its channel cannot use, so the raw
  // flag is read beside the merged value. --connection-per-poll on sftp is
  // warnConnectionPerPollShortInterval's to report; the two never double-warn.
  warnUnsupportedFileSyncFlags(
    connection.channel,
    {
      ...options,
      connectionPerPoll:
        options.connectionPerPoll === true ||
        fileSyncOptions?.connectionPerPoll === true,
    },
    log,
  );
  // The server-block half of the same report: applyConnectionOverrides merges
  // that sub-group on sftp alone, so every --server-* flag typed at this
  // command's ws:/wss: URL is dropped, credentials included.
  warnUnsupportedWebRTCServerFlags(connection.channel, options, log, "url");
  warnUnusedConnectionFlags(connection, options, log);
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
        `--${name} applies only to a webrtc URL (${WEBRTC_INVITE_SCHEMES}); this ` +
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
  const connectionEndpoint = finishInvitationEndpoint(
    connection.channel === "filedrop"
      ? filedropInvitationEndpoint(
          connection,
          params.folderNames,
          URL_FOLDER_SOURCES,
        )
      : invitationEndpoint(connection, { turn: "--turn", stun: "--stun" }),
    "url",
    params,
  );

  // A --peer-timeout typed here does not bound this wait, whether or not
  // --accept-timeout is given. This line prints before the partner has
  // accepted and the configuration exists, so it states only this run's wait;
  // persistedPeerBudgetNotice states the saved budget once it is written.
  if (options.peerTimeout !== undefined)
    log.info(
      "--peer-timeout does not bound this online invitation: " +
        thisRunsWaitSentence(times),
    );

  if (acceptTimeout !== undefined && acceptTimeout > times.lifetimeSeconds)
    log.info(
      `--accept-timeout (${acceptTimeout}s) is longer than --expires-in ` +
        `(${times.lifetimeSeconds}s), so this command stops waiting when the ` +
        "invitation expires.",
    );

  const rows = await loadInputRows(input, {
    allowStdin: true,
    csvDelimiter,
    runsExchange: true,
  });
  const dataSpec = authorTermsFromInput({
    identity,
    input,
    rows,
    linkageStrategy,
    csvDelimiter,
    allowedBlankColumns,
    log,
  });
  const keyStore =
    params.keyStoreConfig !== undefined
      ? await openEmptyKeyStore(params.keyStoreConfig)
      : undefined;

  const sharedSecret = generateSharedSecret();
  const mintInvitation = (): Promise<MintedInvitation> =>
    encodeMintedInvitation(sharedSecret, times.lifetimeSeconds, {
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
    });
  // Refuses an invitation the partner could not use before the server is
  // started or connected to; the one disclosed is minted once it is up.
  await mintInvitation();
  // prepareForOnlineExchange can throw; run it here, before the disclosure in
  // the caller's commit step, so a failure never follows disclosure.
  const prepared = await prepareForOnlineExchange(
    dataSpec,
    identity,
    rows,
    "command-line",
  );
  await refuseMissingUrlFolders(connection, options.outboundPath);
  renderInvitationTermsDisclosure(
    consentSurfaceSink({ log, toPromptStream: false }),
    dataSpec.linkageTerms,
    "onlineInvitation",
  );

  return {
    mode: "online",
    url,
    output,
    connection,
    connectionEndpoint,
    credentials,
    dataSpec: withKeyStoreConfig(dataSpec, params.keyStoreConfig),
    prepared,
    mintInvitation,
    times,
    sharedSecret,
    ...(keyStore !== undefined && { keyStore }),
  };
}

const IGNORED_SETTING_IN_CONFIG_REMEDY =
  "Delete every such setting, and any params line left empty, from " +
  "linkage_terms in your alcove.yaml, then invite again. If your partner " +
  "has an alcove.yaml for this exchange, they delete the same there.";

/**
 * {@link validateInvite} for an offline invitation whose linkage terms come from
 * the configuration file already at the config path; only the key file is
 * written.
 */
async function validateInviteFromConfig(
  params: ValidateModeParams,
  resolved: Extract<ResolvedInvite, { mode: "offline" }>,
  configSource: InviteConfigSource,
  lifetimeSeconds: number,
): Promise<InviteReady> {
  const { options, linkageStrategy, csvDelimiter, allowedBlankColumns, log } =
    params;
  const linkageSource = configSource.linkageSource();
  const configTerms = linkageSource.linkageTerms;
  // Ahead of the key store, the first contact.
  refuseOwnTermsEveryRunRefuses(
    configTerms,
    options.configFile,
    true,
    "no invitation was made",
  );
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
        `Edit linkage_strategy in ${shownPath(options.configFile)} to change it.`,
    );
  if (allowedBlankColumns !== undefined)
    log.warn(allowBlankColumnNoEffect(shownPath(options.configFile)));
  // A config holding no identity refuses: this path cannot write the label
  // anywhere the partnership's later runs would read it.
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
        `${shownPath(options.configFile)} to change it.`,
    );
  // The delimiter this mint reads the input by: the flag for this run, else
  // the config's own, which is what the exchanges run from this file read
  // by. The config persists unchanged here, so a flag naming a different
  // delimiter is reported rather than written into it.
  const runCsvDelimiter = csvDelimiterForRun({
    configured: linkageSource.csvDelimiter,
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
  const configKeyStore = configSource.keyStore();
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
  assertInvitePathsAgree(configSource, options.configFile);
  // Read here so a block that fails the schema is refused before the key store
  // is contacted and the signing key is loaded.
  const connection = configSource.connection();
  const keyStore =
    configKeyStore !== undefined
      ? await openEmptyKeyStore(configKeyStore, {
          configFile: options.configFile,
          vaultFlagsGiven: params.keyStoreConfig !== undefined,
        })
      : undefined;

  if (resolved.input !== undefined) {
    const rows = await loadInputRows(resolved.input, {
      allowStdin: true,
      csvDelimiter: runCsvDelimiter,
    });
    // The input only validated compatibility; the invitation's terms come from
    // the config, not the input. Say so ahead of the check below, so a user who
    // passed an input expecting it to define the terms reads the refusal it can
    // raise against the right source.
    log.info(
      `a configuration file at ${shownPath(options.configFile)} is present; deriving ` +
        "the invitation's linkage terms from it and checking the input file " +
        "against those terms (the input does not redefine them). Pass " +
        "--config-file pointing at a new path to infer terms from the input " +
        "instead.",
    );
    // Before the mint, on the verdict the run boundary enforces: the columns
    // resolve to linkage fields as the exchange resolves them.
    const columnSettings = columnSettingsFor(
      { ...linkageSource, linkageTerms: configTerms },
      rows,
    );
    checkLinkageSatisfiability(
      rows.columns,
      configTerms,
      mintPreflightMessaging(options.configFile),
      columnSettings?.standardization,
      columnSettings?.metadata,
    );
  } else {
    log.info(
      `a configuration file at ${shownPath(options.configFile)} is present; deriving ` +
        "the invitation's linkage terms from it.",
    );
  }

  // Fail closed, before the token is minted, on terms this config's own
  // exchange would refuse, so the partner never accepts an invitation the
  // first run refuses, or that the partner's side would refuse on opening it.
  assertTermsRunnable(configTerms, linkageSource);
  assertInvitationTermsUsable(configTerms, IGNORED_SETTING_IN_CONFIG_REMEDY);
  const inviterSigningFingerprint = await configuredSigningFingerprint(
    configSource.signing(),
    options.configFile,
    configIdentity,
    log,
  );

  // State the send set only when the config declares an explicit metadata
  // block: without one the run infers metadata from the exchange input (which
  // this offline invite never reads), so the transmitted set is unknown at
  // mint and the acceptor fills its receive list at the first exchange.
  const mintTerms =
    linkageSource.metadata !== undefined
      ? termsStatingDeclaredPayloadSend(configTerms, linkageSource.metadata)
      : configTerms;
  renderInvitationTermsDisclosure(
    consentSurfaceSink({ log, toPromptStream: false }),
    mintTerms,
    "offlineInvitation",
  );

  // The kept configuration takes the stated send list; a path to it the file
  // reaches through a YAML anchor is refused here, before the mint.
  const statesPayloadSend =
    mintTerms !== configTerms && mintTerms.payload?.send !== undefined;
  assertRunConfigWritesUnanchored(
    options.configFile,
    statesPayloadSend ? [["linkage_terms", "payload", "send"]] : [],
    "creating an invitation",
  );
  // A webrtc config names the coordination server and relay this invitation's
  // exchange runs on, so the acceptor is seeded from them as the online path's
  // acceptor is. An sftp or filedrop block names its endpoint once no
  // placeholder is left in a field the endpoint names.
  const fileSyncConnection =
    connection?.channel !== "webrtc"
      ? configSource.completeFileSyncConnection(endpointFieldsComplete)
      : undefined;
  const configEndpoint =
    connection?.channel === "webrtc"
      ? offlineWebRTCEndpoint(connection)
      : fileSyncConnection !== undefined
        ? offlineFileSyncEndpoint(fileSyncConnection, params.folderNames)
        : undefined;
  const connectionEndpoint = finishInvitationEndpoint(
    configEndpoint,
    "configuration",
    params,
  );
  if (
    connection !== undefined &&
    serverProvisionOf(connection)?.mode === "create"
  )
    log.warn(createModeNotice(options.configFile));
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
      ...(linkageSource.retainsFiles ? { inviterRetainsFiles: true } : {}),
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
        "current signing key.",
    );

  return {
    mode: "offlineFromConfig",
    configPath: options.configFile,
    linkageTerms: mintTerms,
    connectionFilledIn: configSource.connectionFilledIn(),
    ...(statesPayloadSend && mintTerms.payload?.send !== undefined
      ? {
          statedPayloadSend: mintTerms.payload.send,
          payloadSendReplaced: configTerms.payload?.send !== undefined,
        }
      : {}),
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
  signing: SigningConfig | undefined,
  configPath: string,
  termsIdentity: string,
  log: { info: (message: string) => void; warn: (message: string) => void },
): Promise<string | undefined> {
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
        "for its signing key",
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
 * Warn, before the Vault key store is opened or the file is read, of a signing
 * identity file in the configuration `configFile` that the
 * configuration-folder rule and the working-directory rule read as different
 * files. The invitation goes on and reads the file beside the configuration.
 */
function assertInvitePathsAgree(
  configSource: InviteConfigSource,
  configFile: string,
): void {
  const signing = configSource.signing();
  if (signing?.mode === "certificate" && signing.identityFile !== undefined)
    resolveConfigFilePath(
      configFile,
      "signing.identity_file",
      signing.identityFile,
    );
}

/**
 * {@link validateInvite} for an offline invitation with no configuration file
 * at the config path: the terms are inferred from the input file, and both the
 * configuration and the key file are written.
 */
async function validateInviteFromInput(
  params: ValidateModeParams,
  resolved: Extract<ResolvedInvite, { mode: "offline" }>,
  lifetimeSeconds: number,
): Promise<InviteReady> {
  const { options, linkageStrategy, csvDelimiter, allowedBlankColumns, log } =
    params;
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
  });
  const dataSpec = authorTermsFromInput({
    identity,
    input: resolved.input,
    rows,
    linkageStrategy,
    csvDelimiter,
    allowedBlankColumns,
    log,
  });

  renderInvitationTermsDisclosure(
    consentSurfaceSink({ log, toPromptStream: false }),
    dataSpec.linkageTerms,
    "offlineInvitation",
  );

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
 *
 * A `linkageStrategy` the operator chose shows the note for the authored terms.
 * The config-as-source path, which ignores the flag, does not show it: the note
 * would misrepresent the strategy used.
 */
function authorTermsFromInput(params: {
  identity: string;
  input: string;
  rows: InputRows;
  linkageStrategy: LinkageStrategy | undefined;
  csvDelimiter: string | undefined;
  allowedBlankColumns: string[] | undefined;
  log: ReturnType<typeof getLogger>;
}): ResolvedDataSpec {
  const { identity, input, rows, linkageStrategy, log } = params;
  const { csvDelimiter, allowedBlankColumns } = params;
  refuseAllowedColumnsNotInInput(allowedBlankColumns, rows.columns);
  const builtDataSpec = buildDataSpec({ identity, rows, linkageStrategy });
  checkLinkageSatisfiability(
    rows.columns,
    builtDataSpec.linkageTerms,
    inputMintPreflightMessaging(input),
    builtDataSpec.standardization,
    builtDataSpec.metadata,
  );
  if (linkageStrategy !== undefined) {
    const note = linkageStrategyNote(builtDataSpec.linkageTerms);
    if (note !== undefined) log.info(note);
  }
  // Before the mint, so an over-long disclosed name is refused by position
  // rather than as the encoder's raw schema error.
  assertDisclosedNamesCarriable(
    builtDataSpec.metadata,
    builtDataSpec.linkageTerms.output,
  );
  return {
    ...builtDataSpec,
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    ...(allowedBlankColumns !== undefined ? { allowedBlankColumns } : {}),
    linkageTerms: termsStatingDeclaredPayloadSend(
      builtDataSpec.linkageTerms,
      builtDataSpec.metadata,
    ),
  };
}

interface MintedInvitation {
  invitation: string;
  expires: string;
}

/** Encode the invitation for `token`, its expiry `lifetimeSeconds` from now. */
async function encodeMintedInvitation(
  sharedSecret: string,
  lifetimeSeconds: number,
  token: Omit<InvitationToken, "version" | "sharedSecret" | "expires">,
): Promise<MintedInvitation> {
  const { linkageTerms, ...declarations } = token;
  const expires = invitationExpires(lifetimeSeconds, Date.now());
  const invitation = await encodeUsableInvitation({
    version: "1",
    linkageTerms,
    sharedSecret,
    expires,
    ...declarations,
  });
  return { invitation, expires };
}

/** {@link encodeMintedInvitation} with a shared secret generated for it. */
async function mintInvitation(
  lifetimeSeconds: number,
  token: Omit<InvitationToken, "version" | "sharedSecret" | "expires">,
): Promise<MintedInvitation & { sharedSecret: string }> {
  const sharedSecret = generateSharedSecret();
  return {
    ...(await encodeMintedInvitation(sharedSecret, lifetimeSeconds, token)),
    sharedSecret,
  };
}

const INVITE_PROVISIONING_COMMAND: OfflineProvisioningCommand = {
  writingFor: "this invitation",
  rerun: "generate the invitation again",
};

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
      const acceptTimeout = durationFlagSeconds(
        argv,
        "accept-timeout",
        MAX_TIMEOUT_SECONDS,
      );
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
      const allowedBlankColumns = allowBlankColumnFlag(argv);
      const ownRelay: InviterOwnRelay = {
        turn: relayUrlFlag(argv, "turn"),
        stun: relayUrlFlag(argv, "stun"),
      };
      const folderNames: InvitationFolderNames = {
        folderName: folderNameFlag(argv, "folder-name"),
        outboundFolderName: folderNameFlag(argv, "outbound-folder-name"),
      };
      const sftpRelay = sftpRelayFlag(argv);
      if (sftpRelay !== undefined && sftpRelay !== argv["sftp-relay"])
        log.info(
          `--sftp-relay was read as ${sanitizeForDisplay(sftpRelay)}, the same address.`,
        );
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
        ...(allowedBlankColumns !== undefined && { allowedBlankColumns }),
        ownRelay,
        folderNames,
        ...(sftpRelay !== undefined && { sftpRelay }),
        ...(keyStoreConfig !== undefined && { keyStoreConfig }),
        log,
      });

      if (ready.mode === "online") {
        const announceInvitation = ({
          invitation,
          expires,
        }: MintedInvitation): void => {
          giveInvitation(invitation, options.configFile, {
            url: ready.url,
            channel: ready.connection.channel,
            endpoint: ready.connectionEndpoint,
          });
          // The validity contract goes before the wait is announced, and not at
          // exit: a SIGINT exits through the signal handler's process.exit
          // before any post-wait line could run.
          log.info(onlineWaitInvalidationNotice(ready.times, expires));
          log.info("waiting for the partner to accept...");
        };
        // The token is disclosed only after every check above. Over webrtc it
        // waits until the coordination server has accepted this party's
        // registration, so an invitation naming a server that does not answer
        // is never given out. A file-sync channel gives it before connecting,
        // once the server is up where this run starts it.
        const announceOnRegistration = ready.connection.channel === "webrtc";
        let awaitingRegistration: MintedInvitation | undefined;
        const { outcome, configWriteError } = await runOnlineBootstrap({
          connection: ready.connection,
          credentials: ready.credentials,
          dataSpec: ready.dataSpec,
          prepared: ready.prepared,
          sharedSecret: ready.sharedSecret,
          expires: undefined,
          keyPath: options.keyFile,
          ...(ready.keyStore !== undefined && { keyStore: ready.keyStore }),
          configPath: options.configFile,
          output: ready.output,
          csvDelimiter,
          outboundPathFlag: options.outboundPath,
          verbosity: options.verbosity,
          loggerName: "invite",
          logFile: options.logFile,
          writeRecord: options.record,
          eventStream: openedEventStream,
          issueInvitation: async () => {
            const minted = await ready.mintInvitation();
            if (announceOnRegistration) awaitingRegistration = minted;
            else announceInvitation(minted);
            return {
              expires: minted.expires,
              waitSeconds: ready.times.waitSeconds,
              waitEnd: ready.times.waitEnd,
            };
          },
          provision: options.serverProvisionRead,
          interactive: stdinAnswersPrompts(resolved.input),
          writePlainLine,
          ...(announceOnRegistration
            ? {
                onSignalingRegistered: () => {
                  if (awaitingRegistration !== undefined)
                    announceInvitation(awaitingRegistration);
                },
              }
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
              ready.times,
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
        const reused = {
          reuse: (keptConfigPath: string) => {
            // Before the invitation is given out, so a failure never follows
            // disclosure.
            if (ready.statedPayloadSend !== undefined) {
              if (ready.payloadSendReplaced === true)
                log.warn(
                  replacedPayloadSendWarning(keptConfigPath, "invitation"),
                );
              persistStatedPayloadSend(keptConfigPath, ready.statedPayloadSend);
            }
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
            INVITE_PROVISIONING_COMMAND,
            reused,
            keyData,
            keyStore,
            ready.configPath,
          );
          keyLocation = keyStore.location;
        } else
          ({ keyPath: keyLocation } = provisionOfflineCommandFiles(
            INVITE_PROVISIONING_COMMAND,
            reused,
            keyData,
            { configPath: ready.configPath, keyPath: options.keyFile },
          ));

        giveInvitation(ready.invitation, ready.configPath, undefined);
        log.info(
          `derived the invitation's linkage terms from ${shownPath(ready.configPath)} and ` +
            (keyStore !== undefined
              ? "saved the key in "
              : "wrote the key file to ") +
            `${shownPath(keyLocation)} (${invitationExpiryNotice(
              ready.expires,
              {
                expiresInGiven: expiresInSeconds !== undefined,
              },
            )}).${keyStoreWords(keyStore?.kind).keepPrivate}`,
        );
        log.info(offlineAbandonNotice(keyLocation, keyStore !== undefined));
        if (!ready.connectionFilledIn)
          log.info(fillInConnectionBlockNotice(ready.configPath));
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

      giveInvitation(ready.invitation, configPath, undefined);
      log.info(
        `wrote config to ${shownPath(configPath)} and ${keyStore !== undefined ? "the key to" : "key file to"} ` +
          `${shownPath(keyPath)} (${invitationExpiryNotice(ready.expires, {
            expiresInGiven: expiresInSeconds !== undefined,
          })}).${keyStoreWords(keyStore?.kind).keepPrivate}`,
      );
      log.info(offlineAbandonNotice(keyPath, keyStore !== undefined));
      log.info(fillInConnectionBlockNotice(configPath));
    });
  } finally {
    closeLogging?.();
  }
}

// --- Helpers -----------------------------------------------------------------

function fillInConnectionBlockNotice(configPath: string): string {
  return (
    `fill in the connection block in ${shownPath(configPath)} before running ` +
    `'alcove exchange'. ${CONNECTION_BLOCK_NOTICE}`
  );
}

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
 * How long a later `alcove exchange` run from a configuration recording no
 * `peer_timeout_ms` waits for the partner to arrive, phrased for the channel
 * that run will use.
 *
 * Each figure is read from the constant the channel's own transport falls back
 * to: the file-sync pair from the library's rendezvous budget, webrtc from the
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

/** What bounds an online invite's own wait, on its `--peer-timeout` line. */
function thisRunsWaitSentence({
  waitSeconds,
  waitEnd,
}: OnlineInvitationTimes): string {
  switch (waitEnd) {
    case "accept-timeout":
      return (
        `--accept-timeout (${waitSeconds}s) is how long this run waits for ` +
        "your partner to accept."
      );
    case "expires-in":
      return (
        "this run waits for your partner to accept until the invitation " +
        `expires, which --expires-in (${waitSeconds}s) sets.`
      );
    case "default-lifetime":
      return (
        "this run waits for your partner to accept until the invitation " +
        "expires. Pass --accept-timeout to set that wait."
      );
    case "longest-wait":
      return (
        `this run waits ${LONGEST_WAIT} for your partner to accept, the ` +
        "longest it can wait."
      );
  }
}

/** The same bound, as the subject of a sentence. */
function thisRunsWaitBound({
  waitSeconds,
  waitEnd,
}: OnlineInvitationTimes): string {
  switch (waitEnd) {
    case "accept-timeout":
      return `--accept-timeout (${waitSeconds}s)`;
    case "expires-in":
    case "default-lifetime":
      return "the invitation's expiry";
    case "longest-wait":
      return `the longest this command can wait (${LONGEST_WAIT})`;
  }
}

/**
 * The line reporting which arrival wait the configuration an online invite
 * just saved holds, logged once that configuration is on disk.
 *
 * The wait on the invitation, which `--accept-timeout` or the expiry sets,
 * bounds the invite's own run and is not written: the two waits bound different
 * lifetimes -- one operator waiting at a rendezvous, versus every later
 * unattended `alcove exchange` -- so the configuration instead records
 * `--peer-timeout` when the operator set one, and nothing otherwise. Absent a
 * recorded value, those runs fall to the channel's own defaults (see
 * {@link absentPeerBudgetDefaults}). Either way, the value is named here rather
 * than left to be read out of the file.
 *
 * @internal exported for testing
 */
export function persistedPeerBudgetNotice(
  persistedPeerTimeoutSeconds: number | undefined,
  times: OnlineInvitationTimes,
  channel: ConnectionConfig["channel"],
): string {
  const thisRunsBound = thisRunsWaitBound(times);
  if (persistedPeerTimeoutSeconds !== undefined)
    return (
      "the saved configuration records connection.options.peer_timeout_ms as " +
      `${persistedPeerTimeoutSeconds * 1000} (${persistedPeerTimeoutSeconds}s), ` +
      "from --peer-timeout: that is how long " +
      "a later 'alcove exchange' waits for the partner to arrive. " +
      `${sentenceStart(thisRunsBound)} bounded this run alone.`
    );
  return (
    "the saved configuration records no connection.options.peer_timeout_ms: " +
    `${thisRunsBound} bounded this run alone, so a ` +
    `later 'alcove exchange' waits on ${absentPeerBudgetDefaults(channel)}. ` +
    "Pass --peer-timeout at invite time, or set " +
    "connection.options.peer_timeout_ms in that configuration, to give those " +
    "runs a wait of your own."
  );
}

/**
 * The notice logged once an online invitation is given out and the inviter
 * begins waiting: it states the invitation's validity contract -- accepted only
 * while this command waits at the rendezvous -- and, where that wait ends before
 * the expiry `expires` the partner is shown, tells the two apart. Cancelling
 * (Ctrl-C), the connection timing out, or the wait ending all leave the rendezvous
 * and discard the one-time setup secret (no key file holds it until a handshake
 * succeeds, though a saved invitation file keeps a copy), so the invitation can
 * no longer be accepted afterward. The
 * user-facing half of the early-revocation guarantee the inviter's exit already
 * enforces (see docs/CLI.md, "Online invitation").
 *
 * @internal exported for testing
 */
export function onlineWaitInvalidationNotice(
  { lifetimeSeconds, waitSeconds, waitEnd }: OnlineInvitationTimes,
  expires: string,
): string {
  if (waitSeconds === lifetimeSeconds)
    return (
      `Your partner can accept until ${localTimeText(expires)}, while this ` +
      "command waits. If this command stops first, run 'alcove invite' again " +
      "for a new invitation."
    );
  const wait =
    waitEnd === "longest-wait"
      ? `${LONGEST_WAIT}, the longest it can wait`
      : `${formatWaitDuration(waitSeconds * 1000)} (--accept-timeout)`;
  return (
    `Your partner can accept only while this command waits: up to ${wait}. ` +
    `The expiry they are shown, ${localTimeText(expires)}, does not extend ` +
    "that. If this command stops first, run 'alcove invite' again for a new " +
    "invitation."
  );
}

/** What deleting the inviter's key does, and what it leaves with a partner who
 * has accepted. */
const WITHDRAWN_INVITATION_EFFECT =
  "Nobody can then use the invitation with you. If your partner has already " +
  "accepted, ask them to delete their key too: it stays usable on their side " +
  "until the invitation expires.";

/**
 * The hint logged after an offline invitation is written, saying how to
 * withdraw it: delete the key at `keyPath`, a key file or, with `inKeyStore`,
 * a Vault secret, and keep the configuration. The offline counterpart to
 * {@link onlineWaitInvalidationNotice} (see docs/CLI.md, "Abandoning a pending
 * offline invitation").
 *
 * @internal exported for testing
 */
export function offlineAbandonNotice(
  keyPath: string,
  inKeyStore = false,
): string {
  const key = inKeyStore
    ? `the current version of ${shownPath(keyPath)}`
    : `the key file (${shownPath(keyPath)})`;
  return (
    `To withdraw this invitation before it expires, delete ${key} and leave ` +
    `the configuration file in place. ${WITHDRAWN_INVITATION_EFFECT}`
  );
}

/**
 * How the accept templates name a printed invitation: a placeholder for the
 * file the partner saves it in, never the invitation itself.
 *
 * Every template below is a diagnostic line, routed through the process-wide
 * log sink (`--log-file`, or re-emitted by anything that captures stderr);
 * interpolating the invitation into one would put the secret in that routing,
 * so the invitation itself goes only to stdout or to its own file. It stands
 * beside `<INPUT_FILE>`, a placeholder for the same reason of shape: the
 * template is a recipe to fill in, not a line to paste unchanged.
 *
 * {@link ../../test/unit/commands/invite.test.ts} holds the runtime check: the
 * invite command's diagnostic output must contain no substring of the
 * invitation it makes.
 */
const INVITATION_FILE_PLACEHOLDER = "<INVITATION FILE>";

/** The invitation argument the accept templates give for the invitation in
 * `file`: the `@`-file form, so a partner who follows the template draws no
 * command-line credential notice. Double-quoted because PowerShell parses a
 * bare `@name` as splatting. */
function invitationFileArgument(file: string): string {
  return `"@${file}"`;
}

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
  const local = localTimeText(expires, options.timeZone);
  const remainingMinutes = Math.max(
    0,
    Math.round(
      (Date.parse(expires) - (options.now ?? new Date()).getTime()) / 60_000,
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
 * Give the operator the invitation, with the usage instructions for the
 * partner. At a terminal it is saved to a file beside the configuration at
 * `configPath` ({@link saveInvitationFile}) and stdout names the file; it is
 * printed to stdout where stdout is not a terminal, where the save failed, or
 * where it is a web app link. Either goes to stdout so it is seen even at a
 * quiet log level.
 *
 * An online file-sync invitation's accept template names the folder or server
 * the partner reaches it at; an online webrtc invitation's does not, since
 * there is no shared server to type -- the invitation's own endpoint names the coordination
 * server, so accepting dials it in one command while this one waits.
 *
 * Invited through a web app's address, the partner may be a browser user, so
 * stdout holds the app's accept link with the invitation in its fragment,
 * which both the web app and `alcove accept` take.
 *
 * The templates name the saved file, or {@link INVITATION_FILE_PLACEHOLDER},
 * rather than including the invitation.
 */
function giveInvitation(
  invitation: string,
  configPath: string,
  online: OnlineInvitationTemplateSource | undefined,
): void {
  const log = getLogger("invite");
  const webAppOrigin =
    online !== undefined && isWebAppAddress(online.url)
      ? online.url.origin
      : undefined;
  if (webAppOrigin === undefined && process.stdout.isTTY === true) {
    const savedPath = saveInvitationFileOrWarn(configPath, invitation, log);
    if (savedPath !== undefined) {
      console.log(`Invitation saved to ${shownWholePath(savedPath)}`);
      log.info(SEND_INVITATION_FILE);
      log.info(partnerAcceptInstructions(online, path.basename(savedPath)));
      return;
    }
  }
  log.info(
    "Send this invitation to your partner over a channel you trust, such as " +
      "encrypted email:",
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

const SEND_INVITATION_FILE =
  "Send this file to your partner over a channel you trust, then delete it. " +
  "It holds a one-time secret: anyone who has it can take your partner's " +
  "place.";

/**
 * {@link saveInvitationFile} at the current time, or undefined, with a
 * warning, where the invitation could not be saved.
 */
function saveInvitationFileOrWarn(
  configPath: string,
  invitation: string,
  log: { warn: (message: string) => void },
): string | undefined {
  try {
    return saveInvitationFile(configPath, invitation, new Date());
  } catch (err) {
    log.warn(
      `The invitation was not saved to a file: ${sanitizeErrorForDisplay(err)}. ` +
        "Send your partner the invitation printed below instead.",
    );
    return undefined;
  }
}

/**
 * The instructions {@link giveInvitation} logs after the invitation: the
 * `alcove accept` command the partner runs, for an offline invitation
 * (`online` undefined) or an online one at `online.url`. `savedFile` is the
 * name of the file the invitation was saved to, absent where it was printed.
 *
 * @internal exported for testing
 */
export function partnerAcceptInstructions(
  online: OnlineInvitationTemplateSource | undefined,
  savedFile?: string,
): string {
  const acceptCommand = (serverArgument?: string) =>
    `  alcove accept ${IDENTITY_PLACEHOLDER} ` +
    (serverArgument !== undefined ? `${serverArgument} ` : "") +
    `${invitationFileArgument(savedFile ?? INVITATION_FILE_PLACEHOLDER)} <INPUT_FILE>`;
  const whereItIs =
    savedFile === undefined
      ? invitationFileLine("invitation")
      : "in the folder where they saved the file";
  if (online === undefined)
    return `Your partner accepts with:\n${acceptCommand()}\n${whereItIs}.`;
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
      `${whereItIs}. ` +
      (savedFile === undefined
        ? BROWSER_PARTNER_PASTE_INSTRUCTION
        : BROWSER_PARTNER_FILE_INSTRUCTION)
    );
  return (
    "Your partner accepts and runs the exchange with:\n" +
    `${acceptCommand(partnerServerArgument(online.url, online.endpoint))}\n` +
    `${whereItIs}.` +
    splitFolderLine(online.url, online.endpoint)
  );
}

/** The line after a printed link, for mail that rewrites links. */
const LINK_REWRITING_MAIL_NOTE =
  "Some email programs rewrite links. If yours does, send a file holding " +
  "the link above instead.";

/** How a partner who uses the web app accepts an invitation file. */
const BROWSER_PARTNER_FILE_INSTRUCTION =
  'A partner who uses the web app instead chooses "Open an invitation file" ' +
  "on the app's start page, also while this command is still waiting.";

/** How a partner who uses the web app accepts a bare invitation. */
const BROWSER_PARTNER_PASTE_INSTRUCTION =
  "A partner who uses the web app instead pastes the invitation under " +
  '"Have an invitation?" on the app\'s start page, also ' +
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

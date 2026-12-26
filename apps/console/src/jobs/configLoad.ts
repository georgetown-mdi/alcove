/**
 * Reading the command-line `alcove.yaml` the operator mounted into the
 * console's working directory, so the authoring forms start from the
 * configuration they already run rather than from an empty form.
 *
 * The file is read server-side and never handed to the browser whole. What the
 * response holds is an explicitly mapped projection of the settings the
 * authoring forms edit: the browser needs a host to show in a field, not the
 * `@path` whose value is a credential, and not the container path the console
 * keeps on this side of the API throughout
 * (docs/spec/SERVER_JOB_CONFIGURATION.md, What it discloses).
 *
 * The refusals, each naming any setting to fix as the FILE spells it
 * (core's `exchangeDocumentRefusal.ts`):
 *
 * - a document the shared exchange-file schema rejects, an unread key included
 *   (docs/spec/EXCHANGE_FILE.md, "What a consumer does with a setting it cannot
 *   honor");
 * - a `connection` on a channel outside {@link OPENED_CHANNELS};
 * - an `authentication` block holding a shared secret or an expiry, which
 *   belong in the key file rather than the document: a run of the opened
 *   configuration uses the `.alcove.key` beside it ({@link ./mountedKeyFile}).
 *
 * No opened configuration is composed into a job folder: the browser edits
 * its settings, the console writes the edits into the file
 * ({@link ./ownSettingsEdit}), and a run here runs that file in place. Of a
 * webrtc connection, only its coordination server's address, the TURN urls
 * its run relays through ({@link relayTurnUrls}) and its allowed relays are
 * disclosed; of an sftp one, the server fields {@link disclosedServer} names;
 * of a filedrop one, none of its folders.
 *
 * A credential file inside the working folder, or a credential written inline,
 * is a WARNING and not a refusal: the operator owns this mount and the choice
 * is their own, so the load proceeds and the response names the field
 * ({@link credentialFieldFindings}).
 *
 * Nothing the console cannot edit is dropped: an edit leaves every line it does
 * not name as it is. The response names the settings with no control on the
 * page ({@link settingsWithNoControl}).
 */

import fs from "node:fs";
import path from "node:path";

import { ZodError } from "zod";

import {
  NEWER_EXCHANGE_FILE_HINT,
  exchangeFileRefusedAsNewer,
  possiblyNewerSettingIssues,
  safeParseExchangeSpec,
} from "@alcove/core/config/exchangeSpec";
import {
  SensitiveYamlParseError,
  describeYamlSyntaxPosition,
  parseSensitiveYaml,
} from "@alcove/document-schema/sensitiveFile";
import {
  allowedValueSentences,
  namedFieldList,
  refusedDocumentFields,
  relayUrlRefusalSentences,
  spaceAfterColonSentences,
} from "@alcove/core/config/exchangeDocumentRefusal";
import { UsageError } from "@alcove/errors/errors";
import { normalizeFiledropPath } from "@alcove/core/connection/fileSyncConnection";
import { readConfigAsWritten } from "@alcove/party-files/configAsWritten";
import { selectRunRelay } from "@alcove/core/relayCredential";

import {
  CREDENTIAL_FILE_FIELDS,
  CREDENTIAL_FILE_FIELD_SPELLINGS,
  credentialFileReference,
} from "@alcove/printed-run-commands/connectionPathFields";
import {
  JOB_FILE_NAMES,
  isJobChannel,
  runsInPlace,
} from "@alcove/console-job-api/intentSchemas";
import { HANDOFF_SIGNING_IDENTITY_PLACEHOLDER } from "@alcove/printed-run-commands/handoffBindPaths";

import { readBoundedMountedFile } from "./boundedMountedFile";

import {
  consoleOwnedCredentialField,
  credentialReferencePath,
} from "./consoleOwnedFiles";
import {
  consoleSigningIdentityLocation,
  consoleSigningIdentityPaths,
  defaultSigningIdentity,
  signingIdentityDirectories,
} from "./signingIdentity";
import { jobPathPresent, resolveWorkdirFile } from "./workdir";
import {
  jobRendezvousLegs,
  rendezvousHoldsAnyDirectory,
  rendezvousHoldsDirectory,
} from "./jobRendezvous";
import { isPathWithin } from "./pathContainment";
import { settingsWithNoControl } from "./otherSettings";
import { sharedCodeRefusalDetail } from "./consoleRelayRewrite";
import { unreadableCredentialFields } from "./credentialReadability";

import type {
  DisclosedExchangeDocument,
  DisclosedFileSyncOptions,
  DisclosedSftpServer,
  InPlaceSigningIdentity,
  OpenedChannel,
} from "@alcove/console-job-api/disclosedConfiguration";
import type { ConfigAsWritten } from "@alcove/party-files/configAsWritten";
import type { CredentialFileField } from "@alcove/printed-run-commands/connectionPathFields";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { FileSyncOptions } from "@alcove/connection-settings/connection";
import type { RefusedSftpServer } from "@alcove/console-job-api/jobCreateRefusal";
import type { RendezvousLeg } from "./jobRendezvous";

/**
 * Upper bound, in bytes, on the configuration file this load will read, applied
 * before the bounded parse. The same cap the browser's own configuration import
 * takes ({@link ../psi/managed/managedCommandLineImport}): both are small
 * operator-held documents.
 */
export const MAX_CONFIGURATION_FILE_BYTES = 1_000_000;

/**
 * Raised when the mounted file is not a configuration the console can open. Its
 * message reaches the operator, so it states what the file holds and what to do
 * about it, naming FIELD NAMES only -- a setting's value can be a credential.
 */
export class ConfigurationLoadRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationLoadRefusedError";
  }
}

/** The message reaching the operator when an `alcove.yaml` sits in the mount
 * but the console could not open it as a file -- a permission, a non-regular
 * file, or a read error. Names neither the OS error nor the container path:
 * the operator can see both in their own mount. */
const UNREADABLE_CONFIGURATION_MESSAGE =
  "An alcove.yaml is in your working folder, but the console could not " +
  "read it. Check that it is a regular file with read permission, then " +
  "open it again.";

/** The message reaching the operator when an `alcove.yaml` sits in the mount
 * but exceeds {@link MAX_CONFIGURATION_FILE_BYTES}. */
const OVER_LARGE_CONFIGURATION_MESSAGE =
  "The alcove.yaml in your working folder is too large to be an " +
  "exchange configuration. Check that it is the file Alcove runs " +
  "under, then open it again.";

/** Why the console could not read an `alcove.yaml` as a file, with no next
 * step: the screen that shows it states its own. */
const UNREADABLE_CONFIGURATION_REASON =
  "it is not a regular file that the console has permission to read";

/** Why the console refused an `alcove.yaml` over
 * {@link MAX_CONFIGURATION_FILE_BYTES}, with no next step, as above. */
const OVER_LARGE_CONFIGURATION_REASON =
  `it is over ${MAX_CONFIGURATION_FILE_BYTES.toLocaleString("en-US")} bytes, ` +
  "too large to be an exchange configuration";

/** The channels the console opens a configuration on: an allowlist, so a channel
 * a later schema version adds is refused until it is named here. */
const OPENED_CHANNELS: ReadonlySet<string> = new Set<OpenedChannel>([
  "sftp",
  "filedrop",
  "webrtc",
]);

/** The body `GET /api/jobs/config` answers with. `present: false` is a console
 * whose mount holds no configuration, which is the ordinary first run rather
 * than a fault. */
export interface LoadedConfigurationResponse {
  configured: boolean;
  present: boolean;
  document?: DisclosedExchangeDocument;
  /** The settings the document states that the page has no control for
   * ({@link settingsWithNoControl}). */
  carriedThrough: Array<string>;
  /** The credential fields naming a file inside the working folder
   * ({@link CredentialFieldFindings}). */
  warnings: Array<string>;
  /** The credential fields whose value the file states inline. Absent where
   * there are none. */
  inlineCredentials?: Array<string>;
  /** The credential fields naming one of the console's own files, which the
   * run sends as written. Absent where there are none. */
  consoleOwnedCredentials?: Array<string>;
  /** The credential fields naming a file the run cannot read, which the
   * console asks for before the run. Absent where there are none. */
  unreadableCredentials?: Array<string>;
  /** The credential fields the operator supplied for the next run in place of
   * the file's unreadable ones. Absent where there are none. */
  suppliedCredentials?: Array<string>;
  /** The block's own settings are not sent ({@link namesRelayRegistrar}). */
  relayRegistrarNamed?: true;
  /** The identity file a configuration run in place signs with, as the
   * file spells it ({@link inPlaceSigningIdentityFile}). Absent where the file
   * names none, and for any other configuration. */
  inPlaceSigningIdentity?: InPlaceSigningIdentity;
  /** A shared folder the filedrop file names is or holds the working folder
   * ({@link sharedFolderHoldsWorkingFolder}). The folder's path is not sent. */
  sharedFolderHoldsWorkingFolder?: true;
  /** One of those folders is or holds the folder a key at the console's default
   * location is made in ({@link sharedFolderHoldsKeyFolder}). */
  sharedFolderHoldsKeyFolder?: true;
}

/**
 * The mounted file's bytes as a document, through the shared sensitive-parse
 * chokepoint (bounded parse; an error names the path, plus the line, column
 * and kind of a syntax error). A file that is not YAML is refused in the
 * console's own words, with the line, column and kind of error the chokepoint
 * reports, and this reaches the operator as the reason the load stopped.
 */
function parsedYaml(source: string): unknown {
  try {
    return parseSensitiveYaml(source, "mounted exchange configuration");
  } catch (error) {
    const position =
      error instanceof SensitiveYamlParseError && error.position !== undefined
        ? `: ${describeYamlSyntaxPosition(error.position)}`
        : "";
    throw new ConfigurationLoadRefusedError(
      `The alcove.yaml in your working folder could not be read as YAML${position}. ` +
        "Check the file for a formatting mistake, then open it again.",
    );
  }
}

/** The document the shared exchange-file schema reads out of the mounted file,
 * refused in the console's own words: the operator edits this file by hand, so
 * a setting it rejects is a line they can fix. What a newer Alcove may have
 * written is refused in the command line's words. The non-throwing parse is what
 * puts a file too deeply nested for the case conversion into the same refusal
 * as a schema violation rather than past this handler: its bound is reported at
 * the document root, which names no line to fix. */
function parsedDocument(raw: unknown): ExchangeSpec {
  const parsed = safeParseExchangeSpec(raw);
  if (parsed.success) return parsed.data;
  if (exchangeFileRefusedAsNewer(parsed.error))
    throw new ConfigurationLoadRefusedError(parsed.error.issues[0].message);
  const fields = refusedDocumentFields(parsed.error, raw);
  if (fields.length === 0)
    throw new ConfigurationLoadRefusedError(
      "The alcove.yaml in your working folder is not an Alcove exchange " +
        "configuration. Check the file, then open it again.",
    );
  const possiblyNewer = refusedDocumentFields(
    new ZodError(possiblyNewerSettingIssues(parsed.error.issues)),
    raw,
  );
  const toFix = fields.filter((field) => !possiblyNewer.includes(field));
  throw new ConfigurationLoadRefusedError(
    [
      "The alcove.yaml in your working folder is not a valid Alcove " +
        "configuration.",
      ...(toFix.length > 0
        ? [
            (toFix.length === 1 ? "Fix this setting" : "Fix these settings") +
              ` in the file, then open it again: ${namedFieldList(toFix)}.`,
          ]
        : []),
      ...spaceAfterColonSentences(parsed.error),
      ...allowedValueSentences(parsed.error),
      ...relayUrlRefusalSentences(parsed.error),
      ...(possiblyNewer.length > 0
        ? [
            "This console does not recognize " +
              (possiblyNewer.length === 1 ? "this setting" : "these settings") +
              `: ${namedFieldList(possiblyNewer)}${NEWER_EXCHANGE_FILE_HINT}. ` +
              "If it is not, correct it in the file, then open it again.",
          ]
        : []),
    ].join(" "),
  );
}

/** Refuse a channel outside {@link OPENED_CHANNELS}, naming it as the file
 * spells it and saying where the exchange runs instead. */
function openedChannel(document: ExchangeSpec): OpenedChannel {
  const { channel } = document.connection;
  if (!OPENED_CHANNELS.has(channel))
    throw new ConfigurationLoadRefusedError(
      `This configuration runs over ${channel}, which the console cannot ` +
        "open. Run it with Alcove on the command line instead.",
    );
  return channel;
}

/**
 * Refuse an `authentication` block holding the secret or its expiry. A run of
 * the opened configuration uses the `.alcove.key` beside it, whose secret the
 * CLI rotates at each run, so a secret in the document is a value the run
 * would neither use nor be able to keep. `token_max_age_days` is not
 * refused: the console's max-age control starts from it, and a run composes
 * what that control holds.
 */
function assertNoStatedSecret(document: ExchangeSpec): void {
  const authentication = document.authentication;
  if (authentication === undefined) return;
  const named = [
    ...(authentication.sharedSecret !== undefined ? ["shared_secret"] : []),
    ...(authentication.expires !== undefined ? ["expires"] : []),
  ];
  if (named.length === 0) return;
  throw new ConfigurationLoadRefusedError(
    "This configuration's authentication block states " +
      named.join(" and ") +
      ". The shared secret and its expiry belong in the .alcove.key file " +
      "beside the configuration, not in the configuration itself, so remove " +
      (named.length === 1 ? "that line" : "those lines") +
      " and open it again.",
  );
}

/**
 * What the load says of an sftp document's credential fields, each list named
 * as the file spells the fields and sorted. Names only, never a path or value.
 */
export interface CredentialFieldFindings {
  /** A `@path` naming a file inside the working folder, where the console
   * writes each run's files. */
  inWorkingFolder: Array<string>;
  /** A value written in the file itself, which is in that same folder. */
  inline: Array<string>;
  /** A `@path` naming one of the console's own files
   * ({@link consoleOwnedCredentialField}), whose contents the run sends as
   * the credential. */
  consoleOwned: Array<string>;
  /** A `@path` naming a file the run cannot read
   * ({@link unreadableCredentialFields}). */
  unreadable: Array<string>;
}

/**
 * The credential fields of an sftp document the load warns of
 * ({@link CredentialFieldFindings}). A `@path` is read as a run in place reads
 * it, from the working folder `dataRoot`, so a relative one names a file
 * there; it is compared lexically and through its links where it resolves.
 *
 * Each is a warning rather than a refusal: the credential line is the
 * operator's own, and the run uses it as written. One of the console's own
 * files is named apart so the browser can say what the run sends.
 */
export function credentialFieldFindings(
  document: ExchangeSpec,
  dataRoot: string,
  secretsDir?: string,
): CredentialFieldFindings {
  const findings: CredentialFieldFindings = {
    inWorkingFolder: [],
    inline: [],
    consoleOwned: [],
    unreadable: [],
  };
  const { connection } = document;
  if (connection.channel !== "sftp") return findings;
  const server = connection.server;
  const root = path.resolve(dataRoot);
  findings.unreadable = unreadableCredentialFields(
    documentServerCredentials(document),
    root,
  ).map((field) => CREDENTIAL_FILE_FIELD_SPELLINGS[field].yamlPath);
  const inside = (candidate: string): boolean => {
    if (isPathWithin(root, candidate, "at-or-under")) return true;
    try {
      return isPathWithin(
        fs.realpathSync(root),
        fs.realpathSync(candidate),
        "at-or-under",
      );
    } catch {
      return false;
    }
  };
  for (const field of CREDENTIAL_FILE_FIELDS) {
    const value = server[field];
    if (value === undefined) continue;
    const name = CREDENTIAL_FILE_FIELD_SPELLINGS[field].yamlPath;
    if (credentialFileReference(value) === undefined) {
      findings.inline.push(name);
      continue;
    }
    if (
      consoleOwnedCredentialField(
        { [field]: value },
        root,
        { folder: root, secrets: secretsDir },
        consoleSigningIdentityPaths(root),
      ) !== undefined
    ) {
      findings.consoleOwned.push(name);
      continue;
    }
    const filePath = credentialReferencePath(value, root);
    if (filePath !== undefined && inside(filePath))
      findings.inWorkingFolder.push(name);
  }
  findings.inWorkingFolder.sort();
  findings.inline.sort();
  findings.consoleOwned.sort();
  return findings;
}

function namesRelayRegistrar(document: ExchangeSpec): boolean {
  const { connection } = document;
  return (
    connection.channel === "webrtc" && connection.relayRegistrar !== undefined
  );
}

/**
 * The TURN urls a run of a webrtc document relays through, listed as the CLI
 * lists them ({@link selectRunRelay}): the document's own `turn` entries'
 * followed by an accepted invitation's. Empty where it names none. A url
 * holds no credential under the schema's `turn` url rule.
 */
export function relayTurnUrls(document: ExchangeSpec): Array<string> {
  const { connection } = document;
  if (connection.channel !== "webrtc") return [];
  return (selectRunRelay(connection).turn ?? []).map((server) => server.url);
}

/**
 * Whether the run mints a TURN credential for an entry of the document's own
 * `turn` list: the CLI mints one for an entry stating no credential. False
 * where the own entries state every credential themselves, or there are none,
 * whatever the invitation's relay names.
 */
function mintsOwnRelayCredential(document: ExchangeSpec): boolean {
  const { connection } = document;
  if (connection.channel !== "webrtc") return false;
  return (selectRunRelay(connection).turn ?? []).some(
    (server) => server.source === "own" && server.credential === undefined,
  );
}

/** A webrtc connection's coordination server as the `ws://` or `wss://`
 * address the CLI dials: TLS unless `secure: false`, an IPv6 host in
 * brackets, and the root path where the file states none. */
function signalingServerAddress(
  server: MountedWebrtcConnection["server"],
): string {
  const host =
    server.host.includes(":") && !server.host.startsWith("[")
      ? `[${server.host}]`
      : server.host;
  const port = server.port !== undefined ? `:${server.port}` : "";
  return `${server.secure === false ? "ws" : "wss"}://${host}${port}${server.path ?? "/"}`;
}

/** The connection form's own fields, read off an sftp connection. */
function disclosedServer(document: ExchangeSpec): DisclosedSftpServer {
  const { connection } = document;
  if (connection.channel !== "sftp")
    throw new Error("disclosedServer read a connection that is not sftp");
  const server = connection.server;
  return {
    host: server.host,
    ...(server.port !== undefined ? { port: server.port } : {}),
    ...(server.path !== undefined ? { path: server.path } : {}),
    ...(server.inboundPath !== undefined
      ? { inboundPath: server.inboundPath }
      : {}),
    ...(server.outboundPath !== undefined
      ? { outboundPath: server.outboundPath }
      : {}),
    ...(server.username !== undefined ? { username: server.username } : {}),
    ...(server.hostKeyFingerprint !== undefined
      ? { hostKeyFingerprint: server.hostKeyFingerprint }
      : {}),
    ...(server.keyboardInteractive !== undefined
      ? { keyboardInteractive: server.keyboardInteractive }
      : {}),
    ...(server.privateKey !== undefined
      ? { credentialMethod: "private_key" as const }
      : server.password !== undefined
        ? { credentialMethod: "password" as const }
        : {}),
  };
}

/**
 * The `options` block as the browser receives it, named field by field so a
 * field a later {@link FileSyncOptions} version adds reaches no browser until
 * this function states it.
 */
function disclosedOptions(options: FileSyncOptions): DisclosedFileSyncOptions {
  return {
    ...(options.peerTimeoutMs !== undefined
      ? { peerTimeoutMs: options.peerTimeoutMs }
      : {}),
    ...(options.inactivityTimeoutMs !== undefined
      ? { inactivityTimeoutMs: options.inactivityTimeoutMs }
      : {}),
    ...(options.serverConnectTimeoutMs !== undefined
      ? { serverConnectTimeoutMs: options.serverConnectTimeoutMs }
      : {}),
    ...(options.maxReconnectAttempts !== undefined
      ? { maxReconnectAttempts: options.maxReconnectAttempts }
      : {}),
    ...(options.pollIntervalMs !== undefined
      ? { pollIntervalMs: options.pollIntervalMs }
      : {}),
    ...(options.timestampInFilename !== undefined
      ? { timestampInFilename: options.timestampInFilename }
      : {}),
    ...(options.locklessRendezvous !== undefined
      ? { locklessRendezvous: options.locklessRendezvous }
      : {}),
    ...(options.peerId !== undefined ? { peerId: options.peerId } : {}),
    ...(options.retainFiles !== undefined
      ? { retainFiles: options.retainFiles }
      : {}),
    ...(options.connectionPerPoll !== undefined
      ? { connectionPerPoll: options.connectionPerPoll }
      : {}),
    ...(options.writeWithoutRenaming !== undefined
      ? { writeWithoutRenaming: options.writeWithoutRenaming }
      : {}),
    ...(options.ignoreFilesOlderThanMs !== undefined
      ? { ignoreFilesOlderThanMs: options.ignoreFilesOlderThanMs }
      : {}),
  };
}

/**
 * The parsed document as the browser receives it. An explicit mapping rather
 * than a strip of the parsed object: every disclosed field is written here by
 * name, so a credential, a container path, or a field a later schema version
 * adds reaches no browser until this function states it.
 */
export function disclosedDocument(
  document: ExchangeSpec,
): DisclosedExchangeDocument {
  const { connection } = document;
  const options: FileSyncOptions | undefined =
    connection.channel === "sftp" || connection.channel === "filedrop"
      ? connection.options
      : undefined;
  return {
    channel: openedChannel(document),
    ...(connection.channel === "sftp"
      ? { server: disclosedServer(document) }
      : {}),
    ...(connection.channel === "webrtc"
      ? { signalingServer: signalingServerAddress(connection.server) }
      : {}),
    ...(relayTurnUrls(document).length > 0
      ? { relayTurnUrls: relayTurnUrls(document) }
      : {}),
    ...(connection.channel === "webrtc" &&
    connection.allowedRelays !== undefined
      ? { allowedRelays: connection.allowedRelays }
      : {}),
    ...(mintsOwnRelayCredential(document)
      ? { relayCredentialMinted: true as const }
      : {}),
    ...(options !== undefined ? { options: disclosedOptions(options) } : {}),
    linkageTerms: document.linkageTerms,
    ...(document.metadata !== undefined ? { metadata: document.metadata } : {}),
    ...(document.standardization !== undefined
      ? { standardization: document.standardization }
      : {}),
    ...(document.expectedPartnerDeduplicate !== undefined
      ? { expectedPartnerDeduplicate: document.expectedPartnerDeduplicate }
      : {}),
    ...(document.includeOwnColumns !== undefined
      ? { includeOwnColumns: document.includeOwnColumns }
      : {}),
    ...(document.includeMatchingKey !== undefined
      ? { includeMatchingKey: document.includeMatchingKey }
      : {}),
    ...(document.csvDelimiter !== undefined
      ? { csvDelimiter: document.csvDelimiter }
      : {}),
    ...(document.retentionDisposition !== undefined
      ? { retentionDisposition: document.retentionDisposition }
      : {}),
    ...(document.signing !== undefined
      ? {
          signing: {
            mode: document.signing.mode,
            ...(document.signing.partnerFingerprint !== undefined
              ? { partnerFingerprint: document.signing.partnerFingerprint }
              : {}),
          },
        }
      : {}),
    ...(document.authentication?.tokenMaxAgeDays !== undefined
      ? { tokenMaxAgeDays: document.authentication.tokenMaxAgeDays }
      : {}),
  };
}

/**
 * Read one configuration document from its source text: the sensitive-parse
 * chokepoint, the shared schema, then the console's own refusals.
 *
 * @throws {ConfigurationLoadRefusedError} when the file is not a configuration
 *   the console can open.
 */
export function mountedConfigurationDocument(source: string): ExchangeSpec {
  return openedConfiguration(source);
}

/** The document {@link mountedConfigurationDocument} reads. */
function openedConfiguration(source: string): ExchangeSpec {
  const raw = parsedYaml(source);
  const document = parsedDocument(raw);
  openedChannel(document);
  assertNoStatedSecret(document);
  return document;
}

/**
 * The same read as a response body: the settings the authoring forms edit and
 * the ones the page has no control for. No credential warning: that
 * reads the working folder ({@link openMountedConfiguration}).
 *
 * @throws {ConfigurationLoadRefusedError} when the file is not a configuration
 *   the console can open.
 */
export function readMountedConfiguration(
  source: string,
): LoadedConfigurationResponse {
  return responseFor(openedConfiguration(source));
}

/** The response body stating an opened document. */
function responseFor(document: ExchangeSpec): LoadedConfigurationResponse {
  return {
    configured: true,
    present: true,
    document: disclosedDocument(document),
    carriedThrough: settingsWithNoControl(document),
    warnings: [],
    ...(namesRelayRegistrar(document)
      ? { relayRegistrarNamed: true as const }
      : {}),
  };
}

/**
 * The configuration the operator opened, as the server keeps it for the run
 * that follows: the bytes the open read, and the document they parse to where
 * the console conducts its channel (undefined on another, whose run the
 * browser withholds).
 */
export interface OpenedMountedConfiguration {
  source: string;
  document: ExchangeSpec | undefined;
}

/**
 * Open the configuration mounted at `<dataRoot>/alcove.yaml`: the response
 * body, and the configuration as opened, which a later save or run of it is
 * checked against. An absent file is
 * `present: false` and no error: a console whose operator has authored nothing
 * yet is the ordinary first run. A file that IS there but the load cannot open
 * -- unreadable, not a regular file, or over the size cap -- is refused ahead of
 * the parse instead of reported as absent, so the operator is told there is
 * something in the folder to fix rather than being pointed at authoring a
 * configuration that already exists.
 *
 * A configuration run in place states the identity file it signs with,
 * placed among the console's own identity locations under `dataRoot` and
 * `secretsDir` ({@link consoleSigningIdentityLocation}), and its credential
 * fields are named as {@link credentialFieldFindings} finds them.
 *
 * @throws {ConfigurationLoadRefusedError} when the file is not a configuration
 *   the console can open.
 */
export function openMountedConfiguration(
  dataRoot: string,
  secretsDir?: string,
): {
  response: LoadedConfigurationResponse;
  opened: OpenedMountedConfiguration | undefined;
} {
  const source = mountedConfigurationSource(dataRoot);
  if (source === null)
    return {
      response: {
        configured: true,
        present: false,
        carriedThrough: [],
        warnings: [],
      },
      opened: undefined,
    };
  const document = openedConfiguration(source);
  const identityFile = runsInPlaceHere(document)
    ? inPlaceSigningIdentityFile(document)
    : undefined;
  const consoleLocation =
    identityFile === undefined
      ? undefined
      : consoleSigningIdentityLocation(identityFile, { dataRoot, secretsDir });
  const credentials = credentialFieldFindings(document, dataRoot, secretsDir);
  return {
    response: {
      ...responseFor(document),
      warnings: credentials.inWorkingFolder,
      ...(credentials.inline.length > 0
        ? { inlineCredentials: credentials.inline }
        : {}),
      ...(credentials.consoleOwned.length > 0
        ? { consoleOwnedCredentials: credentials.consoleOwned }
        : {}),
      ...(credentials.unreadable.length > 0
        ? { unreadableCredentials: credentials.unreadable }
        : {}),
      ...(sharedFolderHoldsWorkingFolder(document, dataRoot)
        ? { sharedFolderHoldsWorkingFolder: true as const }
        : {}),
      ...(sharedFolderHoldsKeyFolder(document, dataRoot)
        ? { sharedFolderHoldsKeyFolder: true as const }
        : {}),
      ...(identityFile !== undefined
        ? {
            inPlaceSigningIdentity: {
              identityFile,
              ...(consoleLocation !== undefined ? { consoleLocation } : {}),
            },
          }
        : {}),
    },
    opened: {
      source,
      document: isJobChannel(document.connection.channel)
        ? document
        : undefined,
    },
  };
}

/**
 * {@link openMountedConfiguration}'s response body alone.
 *
 * @throws {ConfigurationLoadRefusedError} when the file is not a configuration
 *   the console can open.
 */
export function loadMountedConfiguration(
  dataRoot: string,
  secretsDir?: string,
): LoadedConfigurationResponse {
  return openMountedConfiguration(dataRoot, secretsDir).response;
}

/**
 * The mounted `alcove.yaml` as it is now, read through the sensitive-parse
 * chokepoint and the shared schema alone: the document the CLI would load
 * from it, whoever wrote it. Null where the mount holds no such file.
 *
 * @throws {ConfigurationLoadRefusedError} when a file is there and is not a
 *   configuration the schema reads.
 */
export function mountedExchangeDocument(
  dataRoot: string,
): { source: string; document: ExchangeSpec } | null {
  const source = mountedConfigurationSource(dataRoot);
  if (source === null) return null;
  return { source, document: parsedDocument(parsedYaml(source)) };
}

/**
 * The mounted `alcove.yaml` as it is now, read and validated by the code
 * `alcove config show` reads it with. Its refusal is the bare reason, that
 * code's own where the file was read, and the caller adds what to do. Null
 * where nothing is at the name.
 *
 * @throws {ConfigurationLoadRefusedError} when something is there and is not a
 *   configuration that code reads.
 */
export function mountedConfigurationAsWritten(
  dataRoot: string,
): ConfigAsWritten | null {
  const filePath = resolveWorkdirFile(dataRoot, JOB_FILE_NAMES.config);
  if (filePath === null) return null;
  const read = readBoundedMountedFile(filePath, MAX_CONFIGURATION_FILE_BYTES);
  if (read.outcome === "absent" && !jobPathPresent(filePath)) return null;
  if (read.outcome === "over-large")
    throw new ConfigurationLoadRefusedError(OVER_LARGE_CONFIGURATION_REASON);
  if (read.outcome !== "read")
    throw new ConfigurationLoadRefusedError(UNREADABLE_CONFIGURATION_REASON);
  try {
    return readConfigAsWritten(JOB_FILE_NAMES.config, { source: read.source });
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    throw new ConfigurationLoadRefusedError(sharedCodeRefusalDetail(error));
  }
}

/**
 * Whether the mounted configuration, read as UTF-8, is still the text
 * `openedSource`. A file removed or unreadable is not. A change among bytes
 * that are not UTF-8 is not noticed.
 */
export function mountedConfigurationUnchanged(
  dataRoot: string,
  openedSource: string,
): boolean {
  try {
    return mountedConfigurationSource(dataRoot) === openedSource;
  } catch (error) {
    if (error instanceof ConfigurationLoadRefusedError) return false;
    throw error;
  }
}

/**
 * The mounted configuration's bytes, or null where the mount holds no such file
 * at all.
 *
 * Read through {@link readBoundedMountedFile}: an open failure other than
 * `ENOENT` -- including a permission denied that a `stat` would have missed --
 * is the unreadable refusal, as is anything at the name that is not a regular
 * file.
 *
 * @throws {ConfigurationLoadRefusedError} when a file IS there and the console
 *   cannot read it -- unreadable, not a regular file, or over the size cap.
 */
function mountedConfigurationSource(dataRoot: string): string | null {
  const filePath = resolveWorkdirFile(dataRoot, JOB_FILE_NAMES.config);
  if (filePath === null) return null;
  const read = readBoundedMountedFile(filePath, MAX_CONFIGURATION_FILE_BYTES);
  switch (read.outcome) {
    case "read":
      return read.source;
    case "absent":
      return null;
    case "unreadable":
      throw new ConfigurationLoadRefusedError(UNREADABLE_CONFIGURATION_MESSAGE);
    case "over-large":
      throw new ConfigurationLoadRefusedError(OVER_LARGE_CONFIGURATION_MESSAGE);
  }
}

/** A webrtc configuration's connection. */
type MountedWebrtcConnection = Extract<
  ExchangeSpec["connection"],
  { channel: "webrtc" }
>;

/** Whether the console runs `document` in place ({@link runsInPlace}). */
export function runsInPlaceHere(document: ExchangeSpec): boolean {
  return runsInPlace(document.connection.channel);
}

/**
 * The `signing.identity_file` a document names, as the file spells it, in any
 * mode: a save turning the signed receipt on keeps it. Undefined where it names
 * none or the hand-off's placeholder, which names no file this console has.
 */
export function inPlaceSigningIdentityFile(
  document: ExchangeSpec,
): string | undefined {
  const identityFile = document.signing?.identityFile;
  return identityFile === HANDOFF_SIGNING_IDENTITY_PLACEHOLDER
    ? undefined
    : identityFile;
}

/**
 * The mounted configuration a run here runs in place over `channel`, read as
 * it is now: the bytes of the document, and the `signing.identity_file` it
 * names where it signs in `certificate` mode, as the file spells it,
 * whether it names a `key_store`, and the credential fields its sftp server
 * states, from the bytes the CLI child reads, a link followed, with the
 * server's identity ({@link sftpServerIdentity}) where it is an sftp file,
 * and the shared folders it names where it is a filedrop file
 * ({@link RunSharedFolders}). Undefined for any other mount -- no file, one
 * the console cannot open, or another channel.
 */
export function mountedInPlaceConfiguration(
  dataRoot: string,
  channel: "webrtc" | "sftp" | "filedrop",
):
  | {
      source: string;
      certificateIdentityFile?: string;
      namesKeyStore: boolean;
      serverCredentials: Partial<Record<CredentialFileField, string>>;
      serverIdentity?: string;
      server?: RefusedSftpServer;
      sharedFolders?: RunSharedFolders;
    }
  | undefined {
  let source: string | null;
  let document: ExchangeSpec;
  try {
    source = mountedConfigurationSource(dataRoot);
    if (source === null) return undefined;
    document = mountedConfigurationDocument(source);
  } catch (error) {
    if (error instanceof ConfigurationLoadRefusedError) return undefined;
    throw error;
  }
  if (document.connection.channel !== channel) return undefined;
  const { signing } = document;
  const namesKeyStore = document.keyStore !== undefined;
  const serverCredentials = documentServerCredentials(document);
  const server = sftpServerOf(document);
  const serverIdentity =
    server === undefined ? undefined : sftpServerIdentity(server);
  const sharedFolders = sharedFoldersOf(document);
  return {
    source,
    ...(signing?.mode === "certificate" && signing.identityFile !== undefined
      ? { certificateIdentityFile: signing.identityFile }
      : {}),
    namesKeyStore,
    serverCredentials,
    ...(serverIdentity !== undefined ? { serverIdentity } : {}),
    ...(server !== undefined ? { server } : {}),
    ...(sharedFolders !== undefined ? { sharedFolders } : {}),
  };
}

/**
 * The shared folders a filedrop run reads and writes, each with the leg it
 * is, and the two of its options the console's pre-run checks read: a file
 * run in place states them, and the console's own mounts are any other run's.
 */
export interface RunSharedFolders {
  legs: Array<[string, RendezvousLeg]>;
  retainFiles: boolean;
  peerId?: string;
}

/** {@link RunSharedFolders} of a filedrop document, each folder as
 * `alcove exchange` opens the path the file states
 * ({@link normalizeFiledropPath}); undefined for any other channel. */
function sharedFoldersOf(document: ExchangeSpec): RunSharedFolders | undefined {
  const { connection } = document;
  if (connection.channel !== "filedrop") return undefined;
  const written =
    connection.path !== undefined
      ? jobRendezvousLegs(connection.path, undefined)
      : jobRendezvousLegs(connection.inboundPath, connection.outboundPath);
  const legs = written.map(([dir, leg]): [string, RendezvousLeg] => [
    normalizeFiledropPath(dir),
    leg,
  ]);
  const peerId = connection.options?.peerId;
  return {
    legs,
    retainFiles: connection.options?.retainFiles === true,
    ...(peerId !== undefined ? { peerId } : {}),
  };
}

/**
 * Whether a shared folder a filedrop `document` names IS or HOLDS
 * `dataRoot`, the working folder, so the partner's sync reaches the input,
 * `.alcove.key`, and the results there. Judged as the console judges its own
 * mount ({@link rendezvousHoldsDirectory}): a hold that cannot be ruled out
 * counts, as the notice it raises only warns. False for any other channel.
 */
export function sharedFolderHoldsWorkingFolder(
  document: ExchangeSpec,
  dataRoot: string,
): boolean {
  const sharedFolders = sharedFoldersOf(document);
  if (sharedFolders === undefined) return false;
  return rendezvousHoldsDirectory(
    sharedFolders.legs.map(([dir]) => dir),
    dataRoot,
  ).holds;
}

/**
 * Whether a shared folder a filedrop `document` names IS or HOLDS the folder of
 * the console's default signing key ({@link defaultSigningIdentity}), or of the
 * file a link there names. A hold that cannot be ruled out counts, as in
 * {@link sharedFolderHoldsWorkingFolder}.
 */
function sharedFolderHoldsKeyFolder(
  document: ExchangeSpec,
  dataRoot: string,
): boolean {
  const sharedFolders = sharedFoldersOf(document);
  if (sharedFolders === undefined) return false;
  return rendezvousHoldsAnyDirectory(
    sharedFolders.legs.map(([dir]) => dir),
    signingIdentityDirectories(defaultSigningIdentity(dataRoot).path),
  ).holds;
}

/** The server an sftp document connects to, as its host, port, and username;
 * undefined for any other channel. */
function sftpServerOf(document: ExchangeSpec): RefusedSftpServer | undefined {
  const { connection } = document;
  if (connection.channel !== "sftp") return undefined;
  const { host, port, username } = connection.server;
  return {
    host,
    ...(port !== undefined ? { port } : {}),
    ...(username !== undefined ? { username } : {}),
  };
}

/** `server` as one comparable string of its host, port, and username. */
function sftpServerIdentity({
  host,
  port,
  username,
}: RefusedSftpServer): string {
  return JSON.stringify([host, port ?? null, username ?? null]);
}

/** The credential fields an sftp document's server block states; empty for
 * any other channel. */
function documentServerCredentials(
  document: ExchangeSpec,
): Partial<Record<CredentialFileField, string>> {
  const { connection } = document;
  const credentials: Partial<Record<CredentialFileField, string>> = {};
  if (connection.channel !== "sftp") return credentials;
  for (const field of CREDENTIAL_FILE_FIELDS) {
    const value = connection.server[field];
    if (value !== undefined) credentials[field] = value;
  }
  return credentials;
}

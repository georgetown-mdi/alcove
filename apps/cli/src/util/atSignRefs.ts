import fs from "node:fs";
import path from "node:path";

import type {
  ConnectionConfig,
  HttpAuth,
  ServerProvision,
  TurnProviderEntry,
} from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import {
  HOST_KEY_FINGERPRINT_REGEX,
  isTurnProviderEntry,
} from "@alcove/connection-settings/connection";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import {
  PROVISION_AUTH_SETTING_NAMES,
  SFTP_CREDENTIAL_SETTING_NAMES,
  providerOptionName,
} from "@alcove/party-files/configFilePaths";
import { expandTilde } from "@alcove/party-files/fileUtils";
import { errnoClause } from "@alcove/party-files/ownPathError";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

import { isMissing, missingFileMessage, somethingIsAt } from "./missingFile";
import { startsWithUrlScheme } from "./positionals";

/** The refusal of an `@path` reference whose file holds only whitespace. */
export class EmptyAtSignRefError extends UsageError {
  constructor(message: string) {
    super(message);
    this.name = "EmptyAtSignRefError";
  }
}

function emptyReference(message: MessageWithOperatorText): EmptyAtSignRefError {
  return keepOperatorSuppliedText(
    new EmptyAtSignRefError(message.text),
    message,
  );
}

/**
 * Each `@path` reference a configuration file writes, by setting, as the file
 * writes it, for a refusal to name in place of the absolute path read.
 */
export type ReferencesAsWritten = ReadonlyMap<string, string>;

/**
 * Where a relative reference is read from, as a sentence to follow a refusal
 * that cannot repeat the reference; nothing for an absolute one.
 */
function relativeStartSentence(
  typed: string,
  refPath: string,
): MessageWithOperatorText {
  if (path.isAbsolute(typed) || typed.startsWith("~"))
    return messageWithOperatorText``;
  const folder = !path.isAbsolute(refPath)
    ? process.cwd()
    : refPath.endsWith(typed)
      ? path.resolve(refPath.slice(0, refPath.length - typed.length))
      : undefined;
  return folder === undefined
    ? messageWithOperatorText``
    : messageWithOperatorText` A relative path starts at ${operatorSuppliedText(folder)}.`;
}

/**
 * Resolve a single `@path` reference to the referenced file's contents, trimmed.
 * A value not beginning with `@` is returned unchanged. The text after `@` is a
 * local path, so a leading `~` expands to the home directory (e.g.
 * `@~/secrets/id_rsa`).
 *
 * A missing, moved, or unreadable referenced file is a {@link UsageError} (CLI
 * exit 64) -- invalid caller configuration to fix, not a transport failure --
 * naming where the reference was given. The path itself is repeated only where
 * something is at it: where nothing is, the text after the `@` may be a
 * password that starts with one. This is the failure a saved
 * config's preserved `@path` produces when the file is gone at the next
 * exchange's config load, before any network activity (see docs/CLI.md
 * "Configuration"). An empty (or whitespace-only) referenced file is the same
 * class of error: an `@`-file names a file holding a credential or key, and an
 * empty one holds none.
 *
 * `setting` names the configuration setting, or the flag, the reference was
 * given at, for the refusal to name; a relative reference is opened against the
 * working directory, so one read from a configuration file is made absolute
 * first (`resolveConfigFilePaths`), and `asWritten` is the reference as the
 * file writes it.
 */
export function resolveAtSignRef(
  value: string,
  setting: string,
  asWritten?: string,
): string {
  if (!value.startsWith("@")) return value;
  const typed = (asWritten ?? value).slice(1);
  const refPath = expandTilde(value.slice(1));
  let content: string;
  try {
    content = fs.readFileSync(refPath, "utf8").trim();
  } catch (err) {
    if (somethingIsAt(refPath))
      throw operatorUsageError(
        messageWithOperatorText`The file ${operatorSuppliedText(typed)}, given for ${setting}, could not be read${errnoClause(err)}. Name a file you can read, then run again.`,
      );
    throw operatorUsageError(
      messageWithOperatorText`A value that starts with @ names a file, and ${
        isMissing(err)
          ? `there is no file at the path given for ${setting}`
          : `the one given for ${setting} could not be opened${errnoClause(err)}`
      }. Check that path, then run again.${relativeStartSentence(typed, refPath)}`,
    );
  }
  // Reject an empty result here rather than letting "" pass to a schema that
  // already accepted the non-empty @path string (resolution runs after
  // parse, so e.g. turn.credential's min(1) has validated the literal "@path",
  // not the file contents) and show up only later as an opaque network-layer
  // auth failure with no reference to the offending field.
  if (content === "")
    throw emptyReference(
      messageWithOperatorText`the @-file reference @${operatorSuppliedText(typed)} in ${setting} resolved to an empty file`,
    );
  return content;
}

// A bare invitation is base64url, which has no dot, and a link has a scheme
// and a `#`, so a name with an extension and neither of those is not one.
function cannotHoldInvitation(typed: string): boolean {
  return (
    /\.[A-Za-z0-9]{1,8}$/.test(typed) &&
    !typed.includes("#") &&
    !typed.includes("://") &&
    !startsWithUrlScheme(typed)
  );
}

/**
 * Read the INVITATION or UPDATE argument: the contents of the file it names
 * where it starts with `@`, trimmed, and otherwise the argument itself.
 *
 * @throws {EmptyAtSignRefError} for a file holding only whitespace, and
 *   {@link UsageError} for one that cannot be read. The path is repeated only
 *   where something is at it, or where it cannot be a pasted invitation.
 */
export function resolveAtSignArgument(value: string): string {
  if (!value.startsWith("@")) return value;
  const typed = value.slice(1);
  const refPath = expandTilde(typed);
  const file = operatorSuppliedText(typed);
  let content: string;
  try {
    content = fs.readFileSync(refPath, "utf8").trim();
  } catch (err) {
    const exists = somethingIsAt(refPath);
    const missing = !exists && isMissing(err);
    if (!exists && !cannotHoldInvitation(typed))
      throw new UsageError(
        (missing
          ? "There is no file at the path after the @."
          : `The file named after the @ could not be opened${errnoClause(err)}.`) +
          " Check the path, or leave out the @ if you gave the text itself, " +
          "then run again.",
      );
    if (!missing)
      throw operatorUsageError(
        messageWithOperatorText`The file ${file} could not be read${errnoClause(err)}. Name a file you can read, then run again.`,
      );
    throw operatorUsageError(missingFileMessage(typed));
  }
  if (content === "")
    throw emptyReference(
      messageWithOperatorText`The file ${file} is empty. Save the text your partner sent in it, then run again.`,
    );
  return content;
}

/**
 * Resolve `@path` references in the credential and opaque-options fields of a
 * parsed {@link ExchangeSpec}, returning a clone with those values read from
 * their referenced files. This is the load-time resolver the CLI applies to a
 * configuration file before connecting.
 *
 * Resolution is scoped to the fields the file-reference convention supports --
 * those documented "`@`-file recommended" in docs/EXCHANGE_REFERENCE.md, all of which
 * live under `connection`: the SFTP `server.password`, `server.privateKey`, and
 * `server.privateKeyPassphrase`, the HTTP-auth `bearer` / `password` on the
 * `server.provision` endpoint, each WebRTC
 * `turn[].credential`, a provider `turn` entry's `apiToken`, and the opaque
 * `providerOptions` map. Every other field
 * is left verbatim, so a free-text value with a literal leading `@` (`linkageTerms.identity`,
 * `retentionDisposition`, ...) passes through unread rather than exfiltrating
 * a local file into the self-attested exchange record. A local-path field such as
 * `signing.identityFile` is likewise left alone: its consumer opens that path, so
 * resolving it to the file's contents would corrupt it.
 *
 * A missing or unreadable referenced file is a {@link UsageError} (exit 64); the
 * caller runs this outside the schema-parse try/catch so the error propagates
 * naming the setting rather than being re-wrapped as an invalid-spec error. The
 * input is not mutated.
 *
 * An SFTP credential field in `replaced` is left unread: a `--server-*` flag
 * replaces it for this run, so a reference the run cannot read does not stop
 * it. So is the auth of a `server.provision` block, where `provisionUnread`
 * says the run does not read it.
 * `asWritten` holds each reference as the configuration file writes it, for a
 * refusal to name where something is at the path.
 */
export function resolveExchangeSpecRefs(
  spec: ExchangeSpec,
  replaced: ReadonlySet<SFTPCredentialField> = new Set(),
  provisionUnread = false,
  asWritten: ReferencesAsWritten = new Map(),
): ExchangeSpec {
  return {
    ...spec,
    connection: resolveConnectionAtSignRefs(
      spec.connection,
      replaced,
      provisionUnread,
      asWritten,
    ),
  };
}

/**
 * {@link resolveExchangeSpecRefs} leaving unread each SFTP credential and
 * provision auth setting in `unread`, the settings a run does not read.
 *
 * @throws {UsageError} (exit 64) for a reference it reads and cannot read.
 */
export function resolveExchangeSpecRefsReadBy(
  spec: ExchangeSpec,
  unread: ReadonlySet<string>,
  asWritten: ReferencesAsWritten = new Map(),
): ExchangeSpec {
  const fields = Object.keys(
    SFTP_CREDENTIAL_SETTING_NAMES,
  ) as SFTPCredentialField[];
  return resolveExchangeSpecRefs(
    spec,
    new Set(
      fields.filter((field) =>
        unread.has(SFTP_CREDENTIAL_SETTING_NAMES[field]),
      ),
    ),
    unread.has(PROVISION_AUTH_SETTING_NAMES.bearer),
    asWritten,
  );
}

function resolveConnectionAtSignRefs(
  connection: ConnectionConfig,
  replaced: ReadonlySet<SFTPCredentialField>,
  provisionUnread: boolean,
  asWritten: ReferencesAsWritten,
): ConnectionConfig {
  const resolved = structuredClone(connection);
  switch (resolved.channel) {
    case "sftp":
      for (const field of SFTP_CREDENTIAL_FIELDS)
        if (!replaced.has(field))
          resolved.server[field] = resolveOptionalAtSignRef(
            resolved.server[field],
            SFTP_CREDENTIAL_SETTING_NAMES[field],
            asWritten.get(SFTP_CREDENTIAL_SETTING_NAMES[field]),
          );
      // The fingerprint is non-secret but supports @-file for operators who
      // manage it alongside other server config in a read-only secrets mount.
      // Only the LOAD resolver handles it: nothing sets the fingerprint via a
      // CLI flag or connection URL, so readConnectionCredentials (the save/
      // flag resolver) correctly omits it -- dead code there would never run. A
      // single fingerprint or a list; each entry is resolved independently.
      resolved.server.hostKeyFingerprint = resolveHostKeyFingerprintRefs(
        resolved.server.hostKeyFingerprint,
        asWritten,
      );
      if (!provisionUnread)
        resolveHttpAuthAtSignRefs(
          resolved.server.provision?.auth,
          PROVISION_AUTH_SETTING_NAMES,
          asWritten,
        );
      resolveProviderOptionsAtSignRefs(resolved, asWritten);
      break;
    case "webrtc":
      // A WebRTC server has no password/privateKey -- only the provisioning
      // endpoint's HTTP auth, the TURN credentials, and providerOptions.
      if (!provisionUnread)
        resolveHttpAuthAtSignRefs(
          resolved.server.provision?.auth,
          PROVISION_AUTH_SETTING_NAMES,
          asWritten,
        );
      resolved.turn?.forEach((turn, index) => {
        const setting = `connection.turn[${index}]`;
        if (isTurnProviderEntry(turn))
          turn.apiToken = resolveTurnProviderToken(
            turn,
            `${setting}.api_token`,
            asWritten.get(`${setting}.api_token`),
          );
        else
          turn.credential = resolveOptionalAtSignRef(
            turn.credential,
            `${setting}.credential`,
            asWritten.get(`${setting}.credential`),
          );
      });
      resolveProviderOptionsAtSignRefs(resolved, asWritten);
      break;
    case "filedrop":
      // A filedrop connection has no credential or opaque-options fields.
      break;
  }
  return resolved;
}

// The characters an `Authorization` header value can hold that a provider's
// API token is made of: visible ASCII, no space.
const SENDABLE_API_TOKEN = /^[\x21-\x7E]+$/;

/**
 * The refusal of a provider `turn` entry's API token, once trimmed, holding a
 * character no request can send. `reference` is the `@`-file it was read
 * from, absent for a token written in the configuration. It contains no part of
 * the token.
 */
export function turnProviderTokenCharacterRefusal(
  provider: TurnProviderEntry["provider"],
  reference: string | undefined,
): string {
  const name = TURN_PROVIDER_NAMES[provider];
  const where =
    reference === undefined
      ? "the api_token written in the configuration"
      : `the API token read from ${reference}`;
  const into = reference === undefined ? "" : " into that file";
  return (
    `${where} holds a character an API token cannot contain. Copy the ` +
    `token from the ${name} dashboard again${into}, and run the command again.`
  );
}

// A token written in the configuration is accepted; the loader warns of it
// (`literalTurnProviderTokenWarning`).
function resolveTurnProviderToken(
  entry: TurnProviderEntry,
  setting: string,
  asWritten: string | undefined,
): string {
  const reference = entry.apiToken.startsWith("@") ? entry.apiToken : undefined;
  const token =
    reference === undefined
      ? entry.apiToken.trim()
      : resolveAtSignRef(reference, setting, asWritten);
  if (!SENDABLE_API_TOKEN.test(token))
    throw new UsageError(
      turnProviderTokenCharacterRefusal(
        entry.provider,
        reference === undefined ? undefined : (asWritten ?? reference),
      ),
    );
  return token;
}

/** {@link resolveAtSignRef} of `value`, which may be absent. */
export function resolveOptionalAtSignRef(
  value: string | undefined,
  setting: string,
  asWritten?: string,
): string | undefined {
  return value === undefined
    ? value
    : resolveAtSignRef(value, setting, asWritten);
}

/** The setting or flag each field of an HTTP-auth block was given at. */
export interface HttpAuthReferenceNames {
  bearer: string;
  password: string;
}

const HOST_KEY_FINGERPRINT_SETTING = "connection.server.host_key_fingerprint";

/**
 * Resolve `@path` references in a host-key fingerprint field -- a single
 * fingerprint or a non-empty list of them -- resolving each entry independently
 * and preserving the single-vs-list shape. `undefined` passes through unchanged.
 */
function resolveHostKeyFingerprintRefs(
  value: string | string[] | undefined,
  asWritten: ReferencesAsWritten,
): string | string[] | undefined {
  if (value === undefined) return value;
  if (Array.isArray(value))
    return value.map((entry, index) => {
      const setting = `${HOST_KEY_FINGERPRINT_SETTING}[${index}]`;
      return resolveHostKeyFingerprintRef(
        entry,
        setting,
        asWritten.get(setting),
      );
    });
  return resolveHostKeyFingerprintRef(
    value,
    HOST_KEY_FINGERPRINT_SETTING,
    asWritten.get(HOST_KEY_FINGERPRINT_SETTING),
  );
}

/**
 * Resolve one host-key fingerprint entry. A literal value passes through
 * unvalidated (the caller owns its format check: the config schema at parse, or
 * the flag parser's flag-named rejection); an @-file one is read and
 * re-validated against {@link HOST_KEY_FINGERPRINT_REGEX}, because the literal
 * `@path` could not match the SHA256: format so no earlier check saw the real
 * value. A malformed or missing secrets file fails here as a clear
 * {@link UsageError} (exit 64) naming the setting rather than later as a
 * confusing host-key "mismatch" at connect time. Shared by the config-load
 * resolver above and the `--server-host-key-fingerprint` flag parser
 * (`hostKeyFingerprintFlag` in optionDefinitions.ts), so the @-file read and
 * re-validation live once.
 */
export function resolveHostKeyFingerprintRef(
  ref: string,
  setting: string,
  asWritten?: string,
): string {
  if (!ref.startsWith("@")) return ref;
  const resolved = resolveAtSignRef(ref, setting, asWritten);
  if (!HOST_KEY_FINGERPRINT_REGEX.test(resolved))
    throw operatorUsageError(
      messageWithOperatorText`the @-file reference @${operatorSuppliedText((asWritten ?? ref).slice(1))} resolved to a value that is not a valid OpenSSH SHA256 host-key fingerprint (SHA256:<43 standard base64 chars>)`,
    );
  return resolved;
}

/**
 * A `server.provision` block with its auth `@path` references read, for a
 * command that sends the call from a connection block it did not load through
 * {@link resolveExchangeSpecRefs}, its auth given at `names`. The input is not
 * mutated.
 */
export function resolveServerProvisionAtSignRefs(
  provision: ServerProvision,
  names: HttpAuthReferenceNames,
): ServerProvision {
  const resolved = structuredClone(provision);
  resolveHttpAuthAtSignRefs(resolved.auth, names, new Map());
  return resolved;
}

/** Resolve the two `@`-eligible fields of an HTTP-auth block in place. */
function resolveHttpAuthAtSignRefs(
  auth: HttpAuth | undefined,
  names: HttpAuthReferenceNames,
  asWritten: ReferencesAsWritten,
): void {
  if (auth === undefined) return;
  auth.bearer = resolveOptionalAtSignRef(
    auth.bearer,
    names.bearer,
    asWritten.get(names.bearer),
  );
  auth.password = resolveOptionalAtSignRef(
    auth.password,
    names.password,
    asWritten.get(names.password),
  );
}

/**
 * Resolve `@path` refs inside the opaque `providerOptions` map in place. Its
 * values are passed verbatim to the transport library and the docs mark the whole
 * map `@`-file capable, so every contained string is `@`-eligible -- the one
 * place the recursive walk is still correct.
 */
function resolveProviderOptionsAtSignRefs(
  connection: { providerOptions?: Record<string, unknown> },
  asWritten: ReferencesAsWritten,
): void {
  if (connection.providerOptions !== undefined)
    connection.providerOptions = resolveProviderOptionRefs(
      connection.providerOptions,
      "connection.provider_options",
      asWritten,
    ) as Record<string, unknown>;
}

function resolveProviderOptionRefs(
  value: unknown,
  setting: string,
  asWritten: ReferencesAsWritten,
): unknown {
  if (typeof value === "string")
    return resolveAtSignRef(value, setting, asWritten.get(setting));
  if (Array.isArray(value))
    return value.map((entry, index) =>
      resolveProviderOptionRefs(entry, `${setting}[${index}]`, asWritten),
    );
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
        key,
        resolveProviderOptionRefs(
          entry,
          providerOptionName(setting, key),
          asWritten,
        ),
      ]),
    );
  return value;
}

/**
 * The SFTP `server` credential fields a CLI flag or connection URL can set, in
 * the order they are read. The passphrase decrypts an encrypted `privateKey`,
 * read live by the SFTP adapter (ssh2 `passphrase`).
 */
const SFTP_CREDENTIAL_FIELDS = [
  "password",
  "privateKey",
  "privateKeyPassphrase",
] as const;

export type SFTPCredentialField = (typeof SFTP_CREDENTIAL_FIELDS)[number];

/** Each credential field as a message names it. */
const SFTP_CREDENTIAL_LABELS: Record<SFTPCredentialField, string> = {
  password: "password",
  privateKey: "private key",
  privateKeyPassphrase: "private key passphrase",
};

/**
 * The values a connection's `@path` credential references resolve to, read
 * ahead of the connection they are applied to (see
 * {@link readConnectionCredentials}). A field is present exactly when the
 * connection read from had one, so applying the record never invents a
 * credential the connection did not set.
 */
export type ResolvedConnectionCredentials = {
  [field in SFTPCredentialField]?: string;
};

/**
 * Read the `@path` credential references on a connection without applying them,
 * so every local-file refusal is decided at this call: a missing, unreadable, or
 * empty referenced file is a {@link UsageError} (exit 64) raised here rather
 * than wherever the resolved connection is built. A caller connects with
 * {@link applyConnectionCredentials} over the result.
 *
 * The read is split from the application for a caller whose connection is
 * mutated in between -- `zero-setup`, where `establishHostKeyTrust` pins a
 * first-use host key onto the connection and the clone handed to the exchange
 * must hold that pin while the original keeps its `@path` for persistence.
 * Reading first is what keeps a run refused over its own credential file from
 * reaching the host-key probe's transport; cloning after the pin is what brings
 * the pin into the live connect.
 *
 * Only the SFTP `server.password` / `server.privateKey` /
 * `server.privateKeyPassphrase` fields are read: they are the sole credentials
 * a CLI flag (`--server-password` / `--server-private-key` /
 * `--server-private-key-passphrase`) or a connection URL can set on the
 * persistence paths (`--save`, `invite`/`accept`). The passphrase follows the
 * same @-file-in / @-path-at-rest handling as the key itself. Other
 * `@`-eligible fields (HTTP `bearer`, `turn.credential`, `providerOptions`,
 * ...) are reachable only from a hand-authored config, which
 * {@link resolveExchangeSpecRefs} resolves at load; a future credential flag
 * that persists must be added to {@link SFTP_CREDENTIAL_FIELDS}. A non-SFTP
 * connection has no such credential and yields an empty record.
 */
export function readConnectionCredentials(
  connection: ConnectionConfig,
): ResolvedConnectionCredentials {
  if (connection.channel !== "sftp") return {};
  const { server } = connection;
  const credentials: ResolvedConnectionCredentials = {};
  for (const field of SFTP_CREDENTIAL_FIELDS) {
    const value = server[field];
    if (value !== undefined)
      credentials[field] = resolveAtSignRef(
        value,
        `the SFTP ${SFTP_CREDENTIAL_LABELS[field]}`,
      );
  }
  return credentials;
}

/**
 * The value read for a credential field the connection sets. Its absence means
 * the record came from a different connection than the one being applied to, a
 * pairing no call site makes; failing loudly here beats connecting with the
 * literal `@path` string as the credential.
 */
function readValueFor(value: string | undefined, field: string): string {
  if (value === undefined)
    throw new InternalConsistencyError(
      `internal error: the connection credential ${field} was applied ` +
        `without having been read`,
    );
  return value;
}

/**
 * Return a clone of `connection` holding the credential values
 * {@link readConnectionCredentials} read from it. The input is NOT mutated, so
 * the caller connects with the clone while persisting the original -- whose
 * `@path` is still in place -- keeping the secret out of `alcove.yaml`. The
 * preserved `@path` is re-resolved (by {@link resolveExchangeSpecRefs}) at the
 * next exchange's config load.
 *
 * Pass the connection as it stands at the moment of the live connect: the clone
 * is taken here, so anything written onto the connection since the read -- a
 * first-use host-key pin above all -- reaches the exchange.
 *
 * A non-SFTP connection is returned as-is rather than cloned, which a caller
 * that then applies its own overrides to the result relies on.
 */
export function applyConnectionCredentials(
  connection: ConnectionConfig,
  credentials: ResolvedConnectionCredentials,
): ConnectionConfig {
  if (connection.channel !== "sftp") return connection;
  const resolved = structuredClone(connection);
  const { server } = resolved;
  for (const field of SFTP_CREDENTIAL_FIELDS)
    if (server[field] !== undefined)
      server[field] = readValueFor(
        credentials[field],
        SFTP_CREDENTIAL_LABELS[field],
      );
  return resolved;
}

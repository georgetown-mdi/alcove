import { anchoredPath } from "@alcove/cli-contract/config-paths";
import { PLACEHOLDER_SSH_USERNAME } from "@alcove/core/config/endpointProducer";
import {
  parseExchangeSpec,
  parseExchangeSpecAwaitingAddress,
} from "@alcove/core/config/exchangeSpec";
import {
  missingSftpUsername,
  unusableSettings,
  unusableSettingsError,
} from "@alcove/core/config/unusableSettings";
import {
  InternalConsistencyError,
  OperatorConfigError,
  UsageError,
} from "@alcove/errors/errors";
import { classifyFailure } from "@alcove/core/failureClass";
import { describeYamlSyntaxPosition } from "@alcove/document-schema/sensitiveFile";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { redactAndRenderOperatorSuppliedText } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type {
  ConnectionConfig,
  FileSyncOptions,
} from "@alcove/connection-settings/connection";
import type {
  ExchangeSpec,
  ExchangeSpecAwaitingAddress,
} from "@alcove/core/config/exchangeSpec";
import type { ExchangeDataSpec } from "@alcove/core/exchange";
import {
  pathsAsWritten,
  resolveConfigFilePaths,
  settingsUnreadBy,
} from "@alcove/party-files/configFilePaths";
import {
  describeConfigSchemaError,
  readConfigDocument,
  type ConfigDocumentFailure,
} from "@alcove/party-files/configDocument";
import { errnoClause } from "@alcove/party-files/configInPlaceEdit";

import { applyConnectionOverrides, assertNoConfigPlaceholder } from "../config";
import {
  folderSourcesFromConfiguration,
  type FolderSources,
} from "../connection/folderSources";
import {
  checkKeyFileExpiry,
  rotationInFlightNotice,
  type KeyFile,
} from "../keyFile";
import { fileKeyStore, type KeyStore } from "../keyStore";
import {
  keyStoreWords,
  VAULT_RE_INVITE_CLAUSE,
  type KeyStoreKind,
} from "../keyStoreWords";
import { configFileVaultKeyStore, type VaultKeyStore } from "../vaultKeyStore";
import {
  connectionOverridesFrom,
  warnConnectionPerPollShortInterval,
  warnLowPollingFrequency,
  warnUnsupportedFileSyncFlags,
  warnUnsupportedWebRTCServerFlags,
  type CommonBootstrapOptions,
} from "../optionDefinitions";
import { literalTurnProviderTokenWarning } from "../literalCredentials";
import type { AuthPersist, ProtocolConnectionConfig } from "../protocol";
import { resolveExchangeSpecRefsReadBy } from "../util/atSignRefs";

import { loadConfigKeyStore } from "./loaders";

// The recurring-exchange configuration loader: `alcove exchange` reads its
// configuration and key file through here, and so do `doctor` and
// `relay`, which load the same pair. It sits outside `config.ts`'s
// re-exports because it reads the flag warnings in optionDefinitions.ts, which
// imports `config.ts`.

/**
 * The options {@link loadConfig} reads: the config and key file paths and the
 * connection override flags, without the run-only ones.
 */
export type ExchangeConfigOptions = Omit<
  CommonBootstrapOptions,
  "logLevel" | "logFile" | "verbosity" | "eventStream" | "record"
>;

// The runtime-injected authentication fields: their values come only from
// `.alcove.key`, so an operator who sets them in the top-level `authentication`
// block of alcove.yaml is told so and the value is stripped. Each entry lists
// the user-input spellings (snake_case and camelCase) a field can appear as
// before `camelizeKeys` runs, the level of its line, and the line's text after
// the file and field. The stripped secret stays in the file on disk, so its
// line is a warning; an ignored expiry discloses nothing, so its line is info.
const INJECTED_AUTH_FIELDS: Record<
  string,
  {
    forms: string[];
    level: "warn" | "info";
    rest: (noun: string) => string;
  }
> = {
  sharedSecret: {
    forms: ["shared_secret", "sharedSecret"],
    level: "warn",
    rest: (noun) =>
      `is ignored; the shared secret comes from the ${noun}. Remove the ` +
      "line: a secret written here stays readable by anyone with a copy of " +
      "this file.",
  },
  expires: {
    forms: ["expires"],
    level: "info",
    rest: (noun) =>
      `is set and will be ignored; expiration is always loaded from the ${noun} ` +
      "(any @-file reference in this field was also not resolved)",
  },
};

const INJECTED_AUTH_FORMS: ReadonlySet<string> = new Set(
  Object.values(INJECTED_AUTH_FIELDS).flatMap(({ forms }) => forms),
);

/**
 * Report and strip the runtime-injected authentication fields
 * (`shared_secret`/`expires`) from a raw top-level `authentication` block, in
 * place. Their values come only from the key store of `keyStoreKind`, so a
 * value set in YAML is ignored; reporting rather than silently dropping lets
 * the operator see why their setting did nothing. Operator-policy fields (e.g. `token_max_age_days`) are NOT
 * touched -- they pass through to schema validation, which is the authority on
 * which policy fields are valid (and, being strict, rejects an unrecognized one).
 * Runs on the raw config before `parseExchangeSpec` (which applies `camelizeKeys`
 * then Zod), so it matches both the snake_case and camelCase spelling of each
 * injected field.
 *
 * @internal exported for testing
 */
export function warnAndStripInjectedAuthFields(
  rawAuth: Record<string, unknown>,
  configFile: string,
  log: ReturnType<typeof getLogger>,
  keyStoreKind: KeyStoreKind = "file",
): void {
  // Map every accepted spelling straight to its entry, so matching a key both
  // identifies it as injected and yields the message in one lookup (no second
  // indexed access that could interpolate `undefined` if the tables drifted).
  const { noun } = keyStoreWords(keyStoreKind);
  const formToLine = new Map<
    string,
    { level: "warn" | "info"; rest: string }
  >();
  for (const { forms, level, rest } of Object.values(INJECTED_AUTH_FIELDS))
    for (const form of forms) formToLine.set(form, { level, rest: rest(noun) });

  for (const key of Object.keys(rawAuth)) {
    const line = formToLine.get(key);
    // An operator-policy field (or an unrecognized one): leave it for the schema
    // to accept or strip, the same treatment any other config key gets.
    if (line === undefined) continue;
    const message = `${redactAndRenderOperatorSuppliedText(
      operatorSuppliedText(configFile),
    )}: authentication.${key} ${line.rest}`;
    if (line.level === "warn") log.warn(message);
    else log.info(message);
    delete rawAuth[key];
  }
}

/**
 * What {@link loadConfig} states ahead of and behind a store's location where
 * it holds no key.
 */
const MISSING_KEY: {
  readonly [K in KeyStoreKind]: {
    lead: string;
    tried: (location: string) => string;
    remedy: string;
  };
} = {
  file: {
    lead: "key file ",
    tried: (location) => anchoredPath(location),
    remedy:
      " does not exist. If your key file is elsewhere, name it with " +
      "--key-file; otherwise create one with 'alcove invite' (generate an " +
      "invitation) or 'alcove accept' (accept a partner's invitation).",
  },
  vault: {
    lead: "",
    tried: (location) => location,
    remedy:
      " holds no key. Store a key file's contents in it as its key_file " +
      "field, or run 'alcove exchange --invitation' once to write it there.",
  },
};

/** What {@link loadConfig} states behind an expired secret's location. */
const EXPIRED_SECRET_REMEDY: { readonly [K in KeyStoreKind]: string } = {
  file:
    " and cannot be used; no exchange was attempted. Both parties must " +
    "re-invite to establish a new shared secret: one party removes its " +
    "expired key file and runs 'alcove invite' (the offline form, with no " +
    "URL), and the other runs 'alcove accept INVITATION [INPUT_FILE]', " +
    "which replaces its key file in place. Each side's configuration is " +
    "reused; only the secret is replaced.",
  vault:
    " and cannot be used; no exchange was attempted. Both parties must " +
    `re-invite to establish a new shared secret: ${VAULT_RE_INVITE_CLAUSE}.`,
};

/** The refusal for a configuration that fails exchange-spec validation. */
function invalidExchangeSpecError(
  configFile: string,
  err: unknown,
): OperatorConfigError {
  const message = messageWithOperatorText`config file ${operatorSuppliedText(
    configFile,
  )} is not a valid exchange spec: ${describeConfigSchemaError(err)}`;
  return keepOperatorSuppliedText(
    new OperatorConfigError(message.text),
    message,
  );
}

/**
 * The refusal for a configuration {@link readConfigDocument} could not read or
 * parse: an {@link OperatorConfigError} (exit 64), since the file is the
 * operator's own and nothing has touched a transport. A missing file names the
 * command that writes one and keeps `code: "ENOENT"`.
 */
function configReadRefusal(
  configFile: string,
  failure: ConfigDocumentFailure,
): OperatorConfigError {
  switch (failure.reason) {
    case "missing": {
      const message = messageWithOperatorText`config file ${operatorSuppliedText(
        configFile,
      )} does not exist; to create one, run 'alcove invite --identity IDENTITY URL INPUT_FILE' first`;
      return Object.assign(
        keepOperatorSuppliedText(
          new OperatorConfigError(message.text),
          message,
        ),
        { code: "ENOENT" },
      );
    }
    case "unreadable": {
      const message = messageWithOperatorText`config file ${operatorSuppliedText(
        configFile,
      )} could not be read${errnoClause(failure.code)}`;
      return keepOperatorSuppliedText(
        new OperatorConfigError(message.text),
        message,
      );
    }
    case "unparseable": {
      const { position } = failure.error;
      const at =
        position === undefined
          ? ""
          : `: ${describeYamlSyntaxPosition(position)}`;
      const message = messageWithOperatorText`config file ${operatorSuppliedText(
        configFile,
      )} could not be parsed as YAML${at}`;
      return keepOperatorSuppliedText(
        new OperatorConfigError(message.text),
        message,
      );
    }
  }
}

/** The configuration and key file {@link loadConfig} reads, resolved. */
type LoadedExchangeConfig = {
  connection: ProtocolConnectionConfig;
  authentication: AuthPersist;
  /** `signing.identity_file` as the file writes it, for a refusal to name. */
  identityFileAsWritten?: string;
  /** What named each shared folder of a `filedrop` connection. */
  folderSources: FolderSources;
} & ExchangeDataSpec;

/** How {@link loadConfig} reads a configuration past its defaults. */
interface LoadConfigSettings {
  /**
   * The caller has already made {@link reportConnectionFlags} on the
   * connection this returns.
   */
  flagsReported?: boolean;
  /**
   * The settings the command does not read, in place of those
   * {@link settingsUnreadBy} names for a run.
   */
  unread?: ReadonlySet<string>;
}

/**
 * Read and validate the configuration `options` names and the key in
 * `keyStore`, the key file at `options.keyFile` unless the caller built the
 * store the configuration's `key_store` block names ({@link exchangeKeyStore}).
 * With `invitedKeyFile`, the key decoded from `--invitation` and not yet
 * written, that key stands in for the stored one and nothing is read from the
 * store. A configuration naming a `key_store` read through the key file is
 * an internal fault.
 *
 * @throws {UsageError} for any failure to load them (exit 64), since nothing
 *   here touches a transport: a failure raised as some other class is wrapped
 *   in one, keeping it as the `cause`. An `InternalConsistencyError` passes
 *   through unwrapped (exit 70).
 */
export function loadConfig(
  options: ExchangeConfigOptions,
  invitedKeyFile?: KeyFile,
  keyStore: KeyStore = fileKeyStore(options.keyFile),
  settings: LoadConfigSettings = {},
): LoadedExchangeConfig {
  try {
    return withStoredKey(
      readExchangeConfig(options, keyStore.kind, settings),
      invitedKeyFile,
      keyStore,
    );
  } catch (err) {
    throw configLoadFailure(err, options.configFile);
  }
}

/**
 * {@link loadConfig} over the store {@link exchangeKeyStore} names, opened
 * once every check the configuration alone decides has passed: its paths and
 * the `@path` references the command reads are checked before a Vault store
 * signs in. `beforeOpen` runs last, with the connection and the unopened
 * store, so a refusal it throws, or a line it writes naming the store, comes
 * before the sign-in.
 */
export async function loadConfigOpeningKeyStore(
  options: ExchangeConfigOptions,
  settings: LoadConfigSettings = {},
  beforeOpen?: (
    connection: ProtocolConnectionConfig,
    keyStore: KeyStore,
  ) => void,
): Promise<LoadedExchangeConfig> {
  const keyStore = exchangeKeyStore(options);
  let read: ReadExchangeConfig;
  try {
    read = readExchangeConfig(options, keyStore.kind, settings);
  } catch (err) {
    throw configLoadFailure(err, options.configFile);
  }
  beforeOpen?.(read.connection, keyStore);
  await keyStore.open();
  try {
    return withStoredKey(read, undefined, keyStore);
  } catch (err) {
    throw configLoadFailure(err, options.configFile);
  }
}

/** `err`, raised as {@link loadConfig} raises a failure to load `configFile`. */
function configLoadFailure(err: unknown, configFile: string): unknown {
  const failureClass = classifyFailure(err);
  if (failureClass === "usage-error" || failureClass === "internal-fault")
    return err;
  const message = messageWithOperatorText`config file ${operatorSuppliedText(
    configFile,
  )} could not be loaded`;
  return keepOperatorSuppliedText(
    new UsageError(message.text, { cause: err }),
    message,
  );
}

/**
 * The configuration at `configFile`, read and parsed to its spec by `parse`,
 * with `stripInjected` applied to a top-level `authentication` block before the
 * schema sees it, and the document as read, less what `stripInjected`
 * removed.
 */
function parseConfigSpec<S>(
  configFile: string,
  stripInjected: (rawAuth: Record<string, unknown>) => void,
  parse: (raw: unknown) => S,
): { document: unknown; spec: S } {
  const rawConfig = readConfigDocument(configFile, {
    whenMissing: "refuse",
    refusal: (failure) => configReadRefusal(configFile, failure),
  });
  const rawAuth = (rawConfig as Record<string, unknown>)?.["authentication"];
  if (typeof rawAuth === "object" && rawAuth !== null)
    stripInjected(rawAuth as Record<string, unknown>);
  try {
    return { document: rawConfig, spec: parse(rawConfig) };
  } catch (err) {
    // Well-formed YAML that fails schema validation is still invalid caller
    // configuration (exit 64), not a transport failure.
    throw invalidExchangeSpecError(configFile, err);
  }
}

/** What {@link readConfigAsWritten} returns. */
export interface ConfigAsWritten<S = ExchangeSpec> {
  /** The document as the file writes it, less {@link injectedAuth}. */
  document: unknown;
  spec: S;
  /**
   * The settings of the top-level `authentication` block a run ignores in
   * the file, the shared secret and its expiry, each once by its snake_case
   * key, in the order the file states them, with the value as written. A
   * run reads neither spelling, so a file stating both spellings of one
   * setting lists the first.
   */
  injectedAuth: Array<{ key: string; value: unknown }>;
}

/**
 * The configuration at `configFile` read and validated as {@link loadConfig}
 * reads it, without the key, the `@path` references, the placeholder refusal,
 * or the refusal of a setting no run can use, and refused as that refuses a
 * file that cannot be read, parsed, or validated.
 */
export function readConfigAsWritten(configFile: string): ConfigAsWritten {
  return readAsWritten(configFile, parseExchangeSpec);
}

/**
 * {@link readConfigAsWritten} for a command that lists the configuration and
 * runs nothing: a server whose create-mode `provision` block has not yet
 * supplied its `host` is read, as `alcove invite` reads it, in place of
 * refused.
 */
export function readConfigAsWrittenAwaitingAddress(
  configFile: string,
): ConfigAsWritten<ExchangeSpecAwaitingAddress> {
  return readAsWritten(configFile, parseExchangeSpecAwaitingAddress);
}

function readAsWritten<S>(
  configFile: string,
  parse: (raw: unknown) => S,
): ConfigAsWritten<S> {
  const injectedAuth: ConfigAsWritten["injectedAuth"] = [];
  try {
    const { document, spec } = parseConfigSpec(
      configFile,
      (rawAuth) => {
        for (const key of Object.keys(rawAuth)) {
          if (!INJECTED_AUTH_FORMS.has(key)) continue;
          const name = snakeizeKey(key);
          if (!injectedAuth.some((found) => found.key === name))
            injectedAuth.push({ key: name, value: rawAuth[key] });
          delete rawAuth[key];
        }
      },
      parse,
    );
    return { document, spec, injectedAuth };
  } catch (err) {
    throw configLoadFailure(err, configFile);
  }
}

/**
 * The one store a command reads and writes the shared secret through: the
 * Vault secret the `key_store` block of the configuration at
 * `options.configFile` names, else the key file at `options.keyFile`. A file
 * that cannot be read or parsed is refused as {@link loadConfig} refuses it.
 */
export function exchangeKeyStore(
  options: Pick<ExchangeConfigOptions, "configFile" | "keyFile">,
): KeyStore {
  return (
    configuredVaultKeyStore(options.configFile) ?? fileKeyStore(options.keyFile)
  );
}

/**
 * The Vault secret the `key_store` block of the configuration at
 * `configFile` names, unopened, or `undefined` where it names none. A file
 * that cannot be read or parsed is refused as {@link loadConfig} refuses it.
 */
export function configuredVaultKeyStore(
  configFile: string,
): VaultKeyStore | undefined {
  const config = loadConfigKeyStore(configFile, (failure) =>
    configReadRefusal(configFile, failure),
  );
  return config === undefined
    ? undefined
    : configFileVaultKeyStore(config, configFile);
}

/**
 * {@link exchangeKeyStore}, opened: a Vault store has signed in and read its
 * secret, so {@link loadConfig} can start from it and a later write is
 * checked against that read.
 */
export async function openExchangeKeyStore(
  options: Pick<ExchangeConfigOptions, "configFile" | "keyFile">,
): Promise<KeyStore> {
  const keyStore = exchangeKeyStore(options);
  await keyStore.open();
  return keyStore;
}

/**
 * Report the connection flags `connection`'s channel ignores and the polling
 * advisories for the values it runs with, as {@link loadConfig} does before
 * a run. A caller that reported them already passes `flagsReported` there.
 */
export function reportConnectionFlags(
  connection: ConnectionConfig,
  options: ExchangeConfigOptions,
  log: { info: (message: string) => void },
): void {
  // The channel here comes from the loaded config (post-override), checked
  // against the channel allowlist only after this report.
  //
  // connectionPerPoll is read from both the raw CLI flag and the merged config:
  // a persisted connection_per_poll: true in a filedrop config must draw the
  // ignored-warning too, which only the merged connection.options holds.
  // applyConnectionOverrides applies the CLI override only on sftp, so a CLI
  // --connection-per-poll against a filedrop config never reaches
  // connection.options -- only the raw flag states that intent. Either source
  // being on means the operator asked for a mode this channel ignores. The
  // other flags stay raw-CLI-only: they warn solely on a non-file-sync channel
  // (webrtc), whose SharedOptions cannot express them.
  warnUnsupportedFileSyncFlags(
    connection.channel,
    {
      ...options,
      // This call runs before the channel is narrowed to sftp/filedrop below, so
      // connection.options is typed SharedOptions | FileSyncOptions; read
      // connectionPerPoll through a FileSyncOptions cast (as the core webrtc
      // refines do), which yields undefined on a SharedOptions block that cannot
      // hold it.
      connectionPerPoll:
        options.connectionPerPoll === true ||
        (connection.options as FileSyncOptions | undefined)
          ?.connectionPerPoll === true,
    },
    log,
  );
  // The server-block half of the same report: applyConnectionOverrides merges
  // that sub-group on sftp alone, so every --server-* flag typed at a webrtc
  // config is dropped, credentials included -- and a credential typed at a
  // channel that discards it looks, from the terminal, exactly like one that was
  // used.
  warnUnsupportedWebRTCServerFlags(
    connection.channel,
    options,
    log,
    // The connection is the loaded configuration's own, so the remedies point at
    // its `connection.server` block rather than at a URL this command took none
    // of.
    "configuration",
  );
  warnLowPollingFrequency(connection.channel, options.pollingFrequencyMs, log);

  // Warn when connection-per-poll is paired with a short poll interval, so a
  // wasteful setting persisted in alcove.yaml is flagged, not only a CLI
  // --connection-per-poll. Read through a FileSyncOptions cast for the same
  // reason as the first call: the merged options are typed for every channel,
  // and a webrtc block cannot hold either field. A no-op off sftp (the mode is
  // SFTP-only).
  warnConnectionPerPollShortInterval(
    connection.channel,
    (connection.options as FileSyncOptions | undefined)?.connectionPerPoll,
    (connection.options as FileSyncOptions | undefined)?.pollIntervalMs,
    log,
  );
}

/**
 * Refuse a run's `connection` that still holds a placeholder. Takes the
 * connection with the overrides applied, so a flag that sets a field for this
 * run (`--server-username`) stands in for the placeholder in the file.
 */
export function assertNoConnectionPlaceholder(
  connection: ConnectionConfig,
  configFile: string,
): void {
  assertNoConfigPlaceholder({
    value: connection,
    path: ["connection"],
    configFile,
    messageFor: (field) =>
      field === "connection.server.username"
        ? `The SFTP username is still ${PLACEHOLDER_SSH_USERNAME}. ` +
          "Replace it with your account on the SFTP server."
        : undefined,
  });
}

/**
 * Refuse a run of `spec` whose configuration holds a setting no run can use,
 * but one the run does not read (`unread`) or a flag replaces: a flag stands
 * in for the file's value as it does for its placeholder.
 */
function refuseUnusableSettings(
  spec: ExchangeSpec,
  options: ExchangeConfigOptions,
  unread: ReadonlySet<string>,
): void {
  const replaced = new Set(unread);
  if (options.serverUsername !== undefined)
    replaced.add("connection.server.username");
  if (options.peerId !== undefined) replaced.add("connection.options.peer_id");
  const provisionReplaced = options.serverProvision !== undefined;
  const missing = missingSftpUsername(spec.connection);
  const unusable = [
    ...(missing === undefined ? [] : [missing]),
    ...unusableSettings(spec),
  ].filter(({ path }) => {
    const setting = path.map((key) => snakeizeKey(String(key))).join(".");
    return !(
      replaced.has(setting) ||
      (provisionReplaced && setting.startsWith("connection.server.provision."))
    );
  });
  if (unusable.length > 0)
    throw invalidExchangeSpecError(
      options.configFile,
      unusableSettingsError(unusable),
    );
}

/** What {@link readExchangeConfig} reads from the configuration alone. */
interface ReadExchangeConfig {
  connection: ProtocolConnectionConfig;
  specAuth: ExchangeSpec["authentication"];
  exchangeDataSpec: ExchangeDataSpec;
  identityFileAsWritten: string | undefined;
  folderSources: FolderSources;
}

function readExchangeConfig(
  options: ExchangeConfigOptions,
  keyStoreKind: KeyStoreKind,
  { flagsReported, unread: unreadGiven }: LoadConfigSettings,
): ReadExchangeConfig {
  const log = getLogger("exchange");

  // Warn about and strip the runtime-injected fields from the top-level
  // `authentication` block (their values come only from the key file). Operator-
  // policy fields under the same block are left for schema validation. Runs on
  // the raw config before parseExchangeSpec applies camelizeKeys + Zod.
  const parsedSpec = parseConfigSpec(
    options.configFile,
    (rawAuth) =>
      warnAndStripInjectedAuthFields(
        rawAuth,
        options.configFile,
        log,
        keyStoreKind,
      ),
    parseExchangeSpec,
  ).spec;
  const unread = unreadGiven ?? settingsUnreadBy(parsedSpec, options);
  refuseUnusableSettings(parsedSpec, options, unread);

  // Resolve @-file references in the supported credential/opaque fields after
  // schema validation: a missing or unreadable referenced file is a UsageError
  // naming the reference (exit 64), propagated unwrapped rather than relabeled as
  // an invalid exchange spec. The literal @path strings validate cleanly as plain
  // string values, so resolving after the parse loses no validation. Scoped to
  // the documented @-file fields under `connection`; a free-text field such as
  // linkageTerms.identity keeps a literal `@`.
  const typedTokenWarning = literalTurnProviderTokenWarning(
    options.configFile,
    parsedSpec.connection,
  );
  if (typedTokenWarning !== undefined) log.warn(typedTokenWarning);
  const resolvedSpec = resolveExchangeSpecRefsReadBy(
    resolveConfigFilePaths(parsedSpec, options.configFile, unread),
    unread,
    pathsAsWritten(parsedSpec),
  );
  const {
    connection: baseConn,
    authentication: specAuth,
    keyStore: keyStoreConfig,
    ...exchangeDataSpec
  } = resolvedSpec;
  if (keyStoreConfig !== undefined && keyStoreKind === "file")
    throw new InternalConsistencyError(
      "loadConfig: a configuration naming a key_store was read through the " +
        "key file; build its store with openExchangeKeyStore",
    );
  log.info(
    "loaded exchange spec from",
    redactAndRenderOperatorSuppliedText(
      operatorSuppliedText(options.configFile),
    ),
  );

  const connection = applyConnectionOverrides(
    baseConn,
    connectionOverridesFrom(options),
  );

  if (flagsReported !== true) reportConnectionFlags(connection, options, log);

  if (
    connection.channel !== "sftp" &&
    connection.channel !== "filedrop" &&
    connection.channel !== "webrtc"
  ) {
    // An unsupported channel in the config is invalid caller configuration
    // (exit 64), not a transport failure. It is an allowlist, so a channel added
    // to the config union is refused here until runProtocol learns to run it
    // (CONTRIBUTING.md, Transport branching). The `never` binding is what makes
    // that a check rather than a hope: it compiles only while the list above
    // covers every channel the union contains, so adding one to core without
    // adding it here fails the build rather than reaching an operator.
    const unsupported: never = connection;
    throw new UsageError(
      `the ${(unsupported as { channel: string }).channel} channel is not ` +
        `supported in the CLI`,
    );
  }

  assertNoConnectionPlaceholder(connection, options.configFile);

  // The channel guard above throws on any channel runProtocol cannot run, so
  // the discriminated union narrows `connection` to ProtocolConnectionConfig
  // here.
  return {
    connection,
    specAuth,
    exchangeDataSpec,
    identityFileAsWritten: parsedSpec.signing?.identityFile,
    folderSources:
      baseConn.channel === "filedrop"
        ? folderSourcesFromConfiguration(baseConn, options.outboundPath)
        : new Map(),
  };
}

/**
 * The configuration `read` with the key `keyStore` holds, or `invitedKeyFile`
 * in its place, refused where there is none or it has expired.
 */
function withStoredKey(
  read: ReadExchangeConfig,
  invitedKeyFile: KeyFile | undefined,
  keyStore: KeyStore,
): LoadedExchangeConfig {
  const log = getLogger("exchange");
  const { connection, specAuth, exchangeDataSpec, identityFileAsWritten } =
    read;
  let keyData: KeyFile | undefined;
  try {
    keyData = invitedKeyFile ?? keyStore.startingContents();
  } catch (err) {
    // A malformed existing key file is bad input the operator must fix or
    // re-provision (exit 64), the same classification saveKeyFile gives a
    // malformed token on write -- not a transport failure (69). loadKeyFile
    // already raises a complete, leak-safe UsageError for an invalid-JSON key
    // file; pass it through rather than re-wrapping (which would echo it twice).
    // A schema failure (a raw ZodError, naming the field not its value) or an
    // errno is reclassified here. A Vault store read its key in open().
    if (err instanceof UsageError || err instanceof InternalConsistencyError)
      throw err;
    const message = messageWithOperatorText`key file at ${operatorSuppliedText(
      keyStore.location,
    )} is malformed: ${err instanceof Error ? err.message : String(err)}`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  // A missing key file is a configuration problem (exit 64), consistent with
  // the missing-config case above.
  if (keyData === undefined) {
    const missing = MISSING_KEY[keyStore.kind];
    const message = messageWithOperatorText`${missing.lead}${operatorSuppliedText(
      missing.tried(keyStore.location),
    )}${missing.remedy}`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  // Hard stop on an already-expired token before any dataset prep, connection, or
  // PAKE handshake. The `expires` in the key file is authoritative regardless of
  // token_max_age_days -- it may be an invitation token's short lifetime or a
  // max-age stamp from a prior rotation. authenticateConnection enforces the same
  // condition pre-handshake, but reporting it here exits earlier and with a
  // re-invite-specific message. UsageError -> exit 64, like the malformed/missing
  // key-file cases above. (The threshold-dependent "expiring soon" advisory is
  // emitted later, in the handler, because it is conditional on the rotation
  // outcome.)
  if (checkKeyFileExpiry(keyData, Date.now()) === "expired") {
    // keyData.expires is necessarily set when the status is "expired", but
    // TypeScript does not narrow it across the call; the fallback keeps the
    // message a definite string rather than risk rendering "undefined".
    const expiredAt = keyData.expires ?? "(unknown)";
    const message = messageWithOperatorText`the shared secret in ${operatorSuppliedText(
      keyStore.location,
    )} expired at ${expiredAt}${EXPIRED_SECRET_REMEDY[keyStore.kind]}`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
  }
  if (keyData.rotationInFlightSince !== undefined)
    log.info(rotationInFlightNotice(keyStore, keyData.rotationInFlightSince));
  const authPersist: AuthPersist = {
    // Operator-policy fields parsed from the YAML `authentication` block (today,
    // token_max_age_days), passed through end to end -- protocol.ts reads
    // tokenMaxAgeDays here to stamp the rotated token's expiry. The injected
    // fields below come only from the key file and override any YAML value.
    ...specAuth,
    sharedSecret: keyData.sharedSecret,
    expires: keyData.expires,
    keyStore,
    ...(invitedKeyFile !== undefined && { keyFileWrittenThisRun: true }),
    ...(keyData.previousSharedSecret !== undefined && {
      previousSharedSecret: keyData.previousSharedSecret,
    }),
    ...(keyData.previousExpires !== undefined && {
      previousExpires: keyData.previousExpires,
    }),
    ...(keyData.rotationHistory !== undefined && {
      rotationHistory: keyData.rotationHistory,
    }),
    ...(keyData.rotationInFlightSince !== undefined && {
      rotationInFlightSince: keyData.rotationInFlightSince,
    }),
    ...(keyData.invitationVerifier !== undefined && {
      invitationVerifier: keyData.invitationVerifier,
    }),
  };
  return {
    connection,
    authentication: authPersist,
    ...exchangeDataSpec,
    ...(identityFileAsWritten !== undefined && { identityFileAsWritten }),
    folderSources: read.folderSources,
  };
}

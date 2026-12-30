import type { SFTPConnectionConfig } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import {
  configFileArgument,
  shellWord,
  shownPath,
} from "@alcove/party-files/commandLine";
import {
  pathsAsWritten,
  resolveConfigFilePaths,
} from "@alcove/party-files/configFilePaths";

import { applyConnectionOverrides } from "../config";
import type { RunnableConnectionConfig } from "../connectionFromUrl";
import type { KeptHostKeyPin } from "../failureRemedy";
import {
  connectionOverridesFrom,
  type CommonBootstrapOptions,
} from "../optionDefinitions";
import { namesKeptSftpServer } from "../reconcile";
import { startModeProvisionOf } from "../serverProvision";
import { resolveExchangeSpecRefsReadBy } from "../util/atSignRefs";

/**
 * `settings`, taken from the connection of the kept configuration `kept`, with
 * each `@path` reference in them read from the folder of `configFile`.
 *
 * @throws {UsageError} for a reference it cannot read.
 */
function readKeptSettings(
  kept: ExchangeSpec,
  settings: Pick<SFTPConnectionConfig, "server" | "providerOptions">,
  configFile: string,
): SFTPConnectionConfig {
  const carried: ExchangeSpec = {
    ...kept,
    signing: undefined,
    keyStore: undefined,
    connection: { channel: "sftp", ...settings },
  };
  const { connection } = resolveExchangeSpecRefsReadBy(
    resolveConfigFilePaths(carried, configFile),
    new Set(),
    pathsAsWritten(carried),
  );
  if (connection.channel !== "sftp")
    throw new InternalConsistencyError(
      "internal error: reading an sftp connection's references changed its " +
        "channel",
    );
  return connection;
}

/**
 * The connection an acceptance over the kept configuration `kept`, with no
 * key stored beside it, runs on: `urlConnection`, built from the URL alone,
 * with that configuration's `connection.options` where the two are on one
 * channel, and this command line's flags over both. Where the result names
 * the kept configuration's SFTP server ({@link namesKeptSftpServer}), it also
 * takes that server's `provider_options`, its host-key pin unless
 * `--server-host-key-fingerprint` sets the pin for this run, and its
 * start-mode `provision` block unless `--server-provision` sets one. A kept
 * `@path` reference is read from the configuration's folder, and only for a
 * setting taken here.
 *
 * @throws {UsageError} for a reference it reads and cannot read.
 */
export function connectionOverKeptServer(
  urlConnection: RunnableConnectionConfig,
  kept: ExchangeSpec,
  options: CommonBootstrapOptions,
): RunnableConnectionConfig {
  const connection = applyConnectionOverrides(
    kept.connection.channel === urlConnection.channel
      ? ({
          ...urlConnection,
          options: kept.connection.options,
        } as RunnableConnectionConfig)
      : urlConnection,
    connectionOverridesFrom(options),
  ) as RunnableConnectionConfig;
  if (
    connection.channel !== "sftp" ||
    kept.connection.channel !== "sftp" ||
    !namesKeptSftpServer(kept.connection, connection)
  )
    return connection;
  const { host, hostKeyFingerprint } = kept.connection.server;
  const resolved = readKeptSettings(
    kept,
    {
      server: {
        host,
        ...(connection.server.hostKeyFingerprint === undefined && {
          hostKeyFingerprint,
        }),
        ...(connection.server.provision === undefined && {
          provision: startModeProvisionOf(kept.connection),
        }),
      },
      providerOptions: kept.connection.providerOptions,
    },
    options.configFile,
  );
  const provision = connection.server.provision ?? resolved.server.provision;
  return {
    ...connection,
    server: {
      ...connection.server,
      hostKeyFingerprint:
        connection.server.hostKeyFingerprint ??
        resolved.server.hostKeyFingerprint,
      ...(provision !== undefined && { provision }),
    },
    ...(resolved.providerOptions !== undefined && {
      providerOptions: resolved.providerOptions,
    }),
  };
}

/**
 * Where {@link connectionOverKeptServer} took the pinned host key of
 * `connection` from, as the step for a changed key needs it: the kept
 * configuration `kept`, whose pin a first-use answer also goes into, or
 * `--server-host-key-fingerprint` over a key `kept` pins. `undefined` where
 * the configuration bears on neither.
 */
export function keptHostKeyPinOf(
  connection: RunnableConnectionConfig,
  kept: ExchangeSpec,
  options: CommonBootstrapOptions,
): KeptHostKeyPin | undefined {
  if (
    kept.connection.channel !== "sftp" ||
    !namesKeptSftpServer(kept.connection, connection)
  )
    return undefined;
  if (options.serverHostKeyFingerprint === undefined)
    return "from-configuration";
  return kept.connection.server.hostKeyFingerprint === undefined
    ? undefined
    : "replaced-by-option";
}

/**
 * What an acceptance running on `connection` prints where
 * `--server-host-key-fingerprint` gives a key the kept configuration `kept`
 * does not pin for that server, with the command that pins it. `undefined`
 * where the flag is not given, the configuration names another server or pins
 * no key, each key given is one it pins, or its pin cannot be read, since this
 * run does not use it.
 */
export function keptHostKeyDiffersLine(
  connection: RunnableConnectionConfig,
  kept: ExchangeSpec,
  options: CommonBootstrapOptions,
): string | undefined {
  const given = options.serverHostKeyFingerprint;
  if (
    given === undefined ||
    kept.connection.channel !== "sftp" ||
    kept.connection.server.hostKeyFingerprint === undefined ||
    !namesKeptSftpServer(kept.connection, connection)
  )
    return undefined;
  const { host, hostKeyFingerprint } = kept.connection.server;
  let pinned: string | string[] | undefined;
  try {
    pinned = readKeptSettings(
      kept,
      { server: { host, hostKeyFingerprint } },
      options.configFile,
    ).server.hostKeyFingerprint;
  } catch (err) {
    if (err instanceof UsageError) return undefined;
    throw err;
  }
  const pins = [pinned].flat();
  if ([given].flat().every((key) => pins.includes(key))) return undefined;
  const value = Array.isArray(given) ? `[${given.join(",")}]` : given;
  return (
    "--server-host-key-fingerprint gives a host key that differs from the " +
    `one in the configuration at ${shownPath(options.configFile)}. This run ` +
    "uses the flag's, and the file is unchanged: later runs check the key in " +
    "the file. To have them check the flag's, run this once this acceptance " +
    "finishes:\n" +
    `  alcove config set${configFileArgument(options.configFile)} ` +
    `connection.server.host_key_fingerprint=${shellWord(value)}`
  );
}

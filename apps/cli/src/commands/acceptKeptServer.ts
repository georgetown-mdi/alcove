import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import {
  pathsAsWritten,
  resolveConfigFilePaths,
} from "@alcove/party-files/configFilePaths";

import { applyConnectionOverrides } from "../config";
import type { RunnableConnectionConfig } from "../connectionFromUrl";
import {
  connectionOverridesFrom,
  type CommonBootstrapOptions,
} from "../optionDefinitions";
import { namesKeptSftpServer } from "../reconcile";
import { resolveExchangeSpecRefsReadBy } from "../util/atSignRefs";

/**
 * The connection an acceptance over the kept configuration `kept`, with no
 * key stored beside it, runs on: `urlConnection`, built from the URL alone,
 * with that configuration's `connection.options` where the two are on one
 * channel, and this command line's flags over both. Where the result names
 * the kept configuration's SFTP server ({@link namesKeptSftpServer}), it also
 * takes that server's `provider_options`, and its host-key pin unless
 * `--server-host-key-fingerprint` sets the pin for this run. A kept `@path`
 * reference is read from the configuration's folder, and only for a setting
 * taken here.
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
  const carried: ExchangeSpec = {
    ...kept,
    signing: undefined,
    keyStore: undefined,
    connection: {
      channel: "sftp",
      server: {
        host,
        ...(connection.server.hostKeyFingerprint === undefined && {
          hostKeyFingerprint,
        }),
      },
      providerOptions: kept.connection.providerOptions,
    },
  };
  const resolved = resolveExchangeSpecRefsReadBy(
    resolveConfigFilePaths(carried, options.configFile),
    new Set(),
    pathsAsWritten(carried),
  ).connection;
  if (resolved.channel !== "sftp") return connection;
  return {
    ...connection,
    server: {
      ...connection.server,
      hostKeyFingerprint:
        connection.server.hostKeyFingerprint ??
        resolved.server.hostKeyFingerprint,
    },
    ...(resolved.providerOptions !== undefined && {
      providerOptions: resolved.providerOptions,
    }),
  };
}

import { payloadReceiveFillsOnFirstRun } from "@alcove/linkage-terms/recurringTerms";
import { partnerPinIsPresent } from "@alcove/core/config/signing";
import { resolveExchangeInputs } from "@alcove/core/exchange";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { InvitationToken } from "@alcove/core/config/invitation";
import type { ExchangeDataSpec } from "@alcove/core/exchange";
import type { getLogger } from "@alcove/untrusted-text/logger";

import { announceRetainMode, applyConnectionOverrides } from "../config";
import {
  pathsAsWritten,
  resolveConfigFilePaths,
  settingsUnreadBy,
} from "../config/configFilePaths";
import { reportConnectionFlags } from "../config/exchangeConfig";
import { displayExchangeDisclosure } from "../exchangeDisclosure";
import { assertHostKeyTrustCanBeEstablished } from "../hostKeyTrust";
import type { ConsentSurfaceSink, KeptRunWrites } from "../invitationDisplay";
import { withInvitationRetainMode } from "../onlineBootstrap";
import {
  connectionOverridesFrom,
  type CommonBootstrapOptions,
} from "../optionDefinitions";
import { optionalIdentity } from "../partyIdentity";
import { WRITE_WITHOUT_RENAMING_NOTICE } from "../run/notices";
import {
  resolveExchangeSpecRefsReadBy,
  resolveOptionalAtSignRef,
} from "../util/atSignRefs";
import { stdinAnswersPrompts } from "../util/prompt";

import type { ExchangeArgs, InputRows } from "./exchange";

/**
 * The flags `alcove exchange` takes for its run alone, which `alcove accept`
 * applies to any run it makes.
 */
export interface ExchangeOnlyFlags {
  /** `--include-matching-key`, or `false` for its `--no-` form. */
  includeMatchingKey?: boolean;
  sweepExchangeFiles: boolean;
  forceRetainSweep: boolean;
}

/**
 * The exchange an acceptance over a kept configuration runs once it has
 * written the invitation into that configuration and its key: from the two,
 * as `alcove exchange` runs it, with this command line's flags.
 */
export interface KeptRun {
  /** The run's arguments, as `alcove exchange` parses this command line. */
  args: ExchangeArgs;
  /** `args.input`, read while the acceptance was checked. */
  rows: InputRows;
  /**
   * The connection the run uses: the kept configuration's, with the retain
   * mode the take writes and this command line's flags applied.
   */
  connection: ConnectionConfig;
  /** The kept configuration's data blocks, which the run reads. */
  dataSpec: ExchangeDataSpec;
  /** What the run writes into the configuration on its first contact. */
  writes: KeptRunWrites;
}

/**
 * The run a kept take makes, with each flag report and the host-key check
 * `alcove exchange` makes on that run's connection before any network
 * contact, so a refusal leaves the configuration and its key unwritten. The
 * paths are judged on the configuration as the take leaves it: with
 * `turnsSigningOn`, the take writes `signing.mode: certificate`, so the run
 * reads `signing.identity_file`.
 */
export function keptRunFor(params: {
  kept: ExchangeSpec;
  turnsSigningOn: boolean;
  token: InvitationToken;
  options: CommonBootstrapOptions;
  input: string;
  output: string | undefined;
  rows: InputRows;
  csvDelimiter: string | undefined;
  exchangeOnly: ExchangeOnlyFlags;
  log: ReturnType<typeof getLogger>;
}): KeptRun {
  const { token, options, rows, csvDelimiter, exchangeOnly, log } = params;
  const unread = new Set(settingsUnreadBy(params.kept, options));
  if (params.turnsSigningOn) unread.delete("signing.identity_file");
  const kept = resolveConfigFilePaths(params.kept, options.configFile, unread);
  // The run reads these references once the take is written; reading them
  // here stops the take, with nothing written, on one it cannot read.
  resolveExchangeSpecRefsReadBy(kept, unread, pathsAsWritten(params.kept));
  const webrtc = kept.connection.channel === "webrtc";
  const args: ExchangeArgs = {
    ...options,
    serverPassword: resolveOptionalAtSignRef(
      options.serverPassword,
      "--server-password",
    ),
    serverPrivateKey: resolveOptionalAtSignRef(
      options.serverPrivateKey,
      "--server-private-key",
    ),
    serverPrivateKeyPassphrase: resolveOptionalAtSignRef(
      options.serverPrivateKeyPassphrase,
      "--server-private-key-passphrase",
    ),
    serverProvision: options.serverProvisionRead,
    ...(webrtc && { outboundPath: undefined }),
    input: params.input,
    ...(params.output !== undefined && { output: params.output }),
    ...(csvDelimiter !== undefined && { csvDelimiter }),
    ...exchangeOnly,
  };
  const {
    connection: _connection,
    authentication: _authentication,
    keyStore: _keyStore,
    ...dataSpec
  } = kept;
  const connection = applyConnectionOverrides(
    withInvitationRetainMode(kept.connection, token),
    connectionOverridesFrom(args),
  );
  reportConnectionFlags(connection, args, log);
  if (webrtc && options.outboundPath !== undefined)
    log.info(
      "--outbound-path has no effect on the webrtc channel and will be " +
        "ignored; it is only supported on sftp and filedrop",
    );
  assertHostKeyTrustCanBeEstablished(connection, {
    mode: "write-now",
    configPath: options.configFile,
  });
  return {
    args,
    rows,
    connection,
    dataSpec,
    writes: {
      pinsPartner:
        kept.signing?.mode === "certificate" &&
        !partnerPinIsPresent(kept.signing.partnerFingerprint) &&
        token.inviterSigningFingerprint === undefined,
      fillsReceive: payloadReceiveFillsOnFirstRun(kept.linkageTerms),
    },
  };
}

/**
 * What `alcove exchange` prints before it connects on the kept run's
 * configuration and connection: the disclosure, the retain-mode notice and
 * the write-without-renaming notice, on the consent surface `emit` writes to
 * so they are read before the question rather than after it.
 */
export function displayKeptRunNotices(
  run: KeptRun,
  emit: ConsentSurfaceSink,
  log: ReturnType<typeof getLogger>,
): void {
  const { args, rows, connection, dataSpec } = run;
  if (
    connection.channel !== "sftp" &&
    connection.channel !== "filedrop" &&
    connection.channel !== "webrtc"
  )
    return;
  const flagIdentity = optionalIdentity(args.identity);
  const spec =
    flagIdentity !== undefined && dataSpec.linkageTerms !== undefined
      ? {
          ...dataSpec,
          linkageTerms: { ...dataSpec.linkageTerms, identity: flagIdentity },
        }
      : dataSpec;
  const resolved = resolveExchangeInputs(
    spec,
    flagIdentity ?? dataSpec.linkageTerms?.identity,
    rows.columns,
    rows.sanitizedColumnPositions,
  );
  displayExchangeDisclosure({
    metadata: resolved.metadata,
    inputColumns: rows.columns,
    linkageTerms: resolved.linkageTerms,
    standardization: spec.standardization,
    connection,
    logFile: args.logFile,
    log,
    unattended: !stdinAnswersPrompts(args.input),
  });
  announceRetainMode(connection, { info: emit });
  if (
    connection.channel !== "webrtc" &&
    connection.options?.writeWithoutRenaming === true
  )
    emit(WRITE_WITHOUT_RENAMING_NOTICE);
}

/** The connection flags set on `options`, as typed. */
export function connectionFlagsSet(options: CommonBootstrapOptions): string[] {
  const toggle = (value: boolean | undefined, flag: string): string[] =>
    value === undefined ? [] : [value ? `--${flag}` : `--no-${flag}`];
  const valued = (value: unknown, flag: string): string[] =>
    value === undefined ? [] : [`--${flag}`];
  return [
    ...valued(options.serverPort, "server-port"),
    ...valued(options.serverUsername, "server-username"),
    ...valued(options.serverPassword, "server-password"),
    ...valued(options.serverPrivateKey, "server-private-key"),
    ...valued(
      options.serverPrivateKeyPassphrase,
      "server-private-key-passphrase",
    ),
    ...toggle(options.serverKeyboardInteractive, "server-keyboard-interactive"),
    ...valued(options.serverHostKeyFingerprint, "server-host-key-fingerprint"),
    ...valued(options.serverProvision, "server-provision"),
    ...valued(options.outboundPath, "outbound-path"),
    ...valued(options.connectionTimeout, "connection-timeout"),
    ...valued(options.peerTimeout, "peer-timeout"),
    ...valued(options.inactivityTimeout, "inactivity-timeout"),
    ...valued(options.pollingFrequencyMs, "polling-frequency"),
    ...valued(options.maxReconnectAttempts, "max-reconnect-attempts"),
    ...toggle(options.locklessRendezvous, "lockless-rendezvous"),
    ...valued(options.peerId, "peer-id"),
    ...toggle(options.timestampInFilename, "timestamp-in-filename"),
    ...toggle(options.retainFiles, "retain-files"),
    ...valued(options.ignoreFilesOlderThan, "ignore-files-older-than"),
    ...toggle(options.connectionPerPoll, "connection-per-poll"),
    ...toggle(options.writeWithoutRenaming, "write-without-renaming"),
  ];
}

/** The exchange-only flags set, as typed. */
export function exchangeOnlyFlagsSet(flags: ExchangeOnlyFlags): string[] {
  return [
    ...(flags.includeMatchingKey === undefined
      ? []
      : [
          flags.includeMatchingKey
            ? "--include-matching-key"
            : "--no-include-matching-key",
        ]),
    ...(flags.sweepExchangeFiles ? ["--sweep-exchange-files"] : []),
    ...(flags.forceRetainSweep ? ["--force-retain-sweep"] : []),
  ];
}

/**
 * The line naming `flags` as having no effect on an acceptance that runs no
 * exchange, or `undefined` where there are none.
 */
export function noExchangeFlagsLine(
  flags: readonly string[],
): string | undefined {
  if (flags.length === 0) return undefined;
  return (
    `${flags.join(", ")} ${flags.length === 1 ? "has" : "have"} no effect ` +
    "on this acceptance, which runs no exchange."
  );
}

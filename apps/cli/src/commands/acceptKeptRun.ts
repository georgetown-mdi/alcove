import { payloadReceiveFillsOnFirstRun } from "@alcove/linkage-terms/recurringTerms";
import { partnerPinIsPresent } from "@alcove/signing/signing";
import { withInvitationRetainMode } from "@alcove/exchange-file/invitationFileHandling";
import {
  unusableSettings,
  unusableSettingsError,
} from "@alcove/exchange-file/unusableSettings";
import { resolveExchangeInputs } from "@alcove/exchange/exchange";
import {
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type {
  ExchangeDataSpec,
  PreparedExchange,
} from "@alcove/exchange/exchange";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { getLogger } from "@alcove/untrusted-text/logger";
import { invalidExchangeSpecError } from "@alcove/party-files/configAsWritten";
import { readConfigDocument } from "@alcove/party-files/configDocument";
import {
  pathsAsWritten,
  resolveConfigFilePaths,
  settingsUnreadBy,
} from "@alcove/party-files/configFilePaths";

import { loadCertificateModeIdentity } from "../certificateModeIdentity";
import {
  announceRetainMode,
  applyConnectionOverrides,
  assertNoConfigPlaceholder,
  assertPartnerFingerprintRecordable,
  assertRunConfigWritesUnanchored,
  exchangeRunConfigWrites,
} from "../config";
import {
  assertNoConnectionPlaceholder,
  reportConnectionFlags,
} from "../config/exchangeConfig";
import { relayCredentialForRun } from "../connection/webrtc/weriftPeer";
import { columnSettingsFor } from "../dataSpec";
import { displayExchangeDisclosure } from "../exchangeDisclosure";
import { assertHostKeyTrustCanBeEstablished } from "../hostKeyTrust";
import type { ConsentSurfaceSink, KeptRunWrites } from "../invitationDisplay";
import {
  connectionOverridesFrom,
  CONNECTION_FLAG_KEYS,
  CONNECTION_FLAGS,
  type CommonBootstrapOptions,
} from "../optionDefinitions";
import { optionalIdentity } from "../partyIdentity";
import { WRITE_WITHOUT_RENAMING_NOTICE } from "../run/notices";
import { webRtcDialFrom } from "../run/prepare";
import {
  resolveExchangeSpecRefsReadBy,
  resolveOptionalAtSignRef,
} from "../util/atSignRefs";
import { stdinAnswersPrompts } from "../util/prompt";
import { unsentListedColumns } from "../unsentColumns";

import { keptKeyNameCheck, type AcceptSigning } from "./acceptSigning";
import { certificateModeIdentityLocation } from "./exchange";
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
  /** What the run writes into the configuration. */
  writes: KeptRunWrites;
}

/** What {@link keptRunWritesInto} takes of a prepared run. */
type PreparedRun = Pick<
  PreparedExchange,
  "columnSettingsUsed" | "linkageTerms" | "metadata"
>;

/**
 * What a run from the kept configuration prepares its input by: every setting
 * but the connection and the key, as `alcove exchange` passes them on.
 */
function keptDataSpec(
  kept: ExchangeSpec,
): Omit<ExchangeSpec, "connection" | "authentication" | "keyStore"> {
  const {
    connection: _connection,
    authentication: _authentication,
    keyStore: _keyStore,
    ...dataSpec
  } = kept;
  return dataSpec;
}

/**
 * What an acceptance over `kept` prepares its run from: that file's settings,
 * as `alcove exchange` prepares from them, on the terms the acceptance
 * consents to, but with the file's own payload lists, since the acceptance
 * takes some lists only one side states and the run writes a list only into a
 * file stating none. With `turnsSigningOn` the acceptance rewrites the `signing`
 * block, so the one on file is left out; otherwise a mode `alcove exchange`
 * refuses is refused here too, before anything is written. A setting that
 * still holds a placeholder is refused as `alcove exchange` refuses it.
 */
export function keptPreparationSpec(
  kept: ExchangeSpec,
  params: {
    linkageTerms: LinkageTerms;
    turnsSigningOn: boolean;
    configFile: string;
  },
): ReturnType<typeof keptDataSpec> {
  const dataSpec = {
    ...keptDataSpec(kept),
    ...(params.turnsSigningOn && { signing: undefined }),
  };
  assertNoConfigPlaceholder({
    value: dataSpec,
    path: [],
    configFile: params.configFile,
  });
  const { payload: _payload, ...agreed } = params.linkageTerms;
  const { payload } = kept.linkageTerms;
  return {
    ...dataSpec,
    linkageTerms: { ...agreed, ...(payload !== undefined && { payload }) },
  };
}

/**
 * The refusals `alcove exchange` makes of the run's signing key and of the
 * configuration writes its first contact makes, in its order. A key the
 * acceptance makes is for `keptIdentity`, so there only `--identity` is left
 * to compare.
 *
 * @throws {UsageError} for each refusal.
 */
async function refuseRunSigningOrWrites(params: {
  /** The kept configuration, its paths resolved. */
  kept: ExchangeSpec;
  identityFileAsWritten: string | undefined;
  /** The run's connection, with this command line's flags applied. */
  connection: ConnectionConfig;
  /** What the acceptance turns signing on with, if it does. */
  signing: AcceptSigning | undefined;
  keptIdentity: string;
  flagIdentity: string | undefined;
  invitationStatesPin: boolean;
  configFile: string;
}): Promise<void> {
  const { kept, keptIdentity, flagIdentity, configFile } = params;
  // An invitation that states the pin has the acceptance write it.
  const adoptsPinInto = params.invitationStatesPin ? undefined : kept.signing;
  assertPartnerFingerprintRecordable(adoptsPinInto, configFile);
  assertRunConfigWritesUnanchored(
    configFile,
    exchangeRunConfigWrites({
      connection: params.connection,
      signing: adoptsPinInto,
      linkageTerms: kept.linkageTerms,
      acceptanceRecordWritten: false,
    }),
  );
  if (params.signing?.refuseOtherName !== undefined) {
    params.signing.refuseOtherName(flagIdentity);
    return;
  }
  if (params.signing !== undefined) {
    if (flagIdentity === undefined || flagIdentity === keptIdentity) return;
    const message = messageWithOperatorText`--identity names you "${flagIdentity}" for this run, but the signing key this acceptance signs with is for "${keptIdentity}", the linkage_terms.identity in ${operatorSuppliedText(
      configFile,
    )}, so your partner would refuse it and nothing was written. Run this command again without --identity.`;
    throw operatorUsageError(message);
  }
  const location = certificateModeIdentityLocation(kept.signing, configFile);
  if (location !== undefined)
    await loadCertificateModeIdentity(
      location,
      kept.linkageTerms.identity,
      configFile,
      params.identityFileAsWritten,
      keptKeyNameCheck({
        kept,
        keyPath: location.path,
        configPath: configFile,
        suppliedIdentity: flagIdentity,
      }),
      flagIdentity,
    );
}

/**
 * The run a kept take makes, with each flag report and the placeholder,
 * host-key, signing, and rendezvous checks `alcove exchange` makes before any
 * network contact, so a refusal leaves the configuration and its key
 * unwritten. The paths are judged on the configuration as the take leaves it:
 * with `signing`, the take writes `signing.mode: certificate`, so the run
 * reads `signing.identity_file`.
 */
export async function keptRunFor(params: {
  kept: ExchangeSpec;
  /** What the acceptance turns signing on with, if it does. */
  signing: AcceptSigning | undefined;
  /** This party's name in the terms the acceptance consents to. */
  identity: string;
  token: InvitationToken;
  options: CommonBootstrapOptions;
  input: string;
  output: string | undefined;
  rows: InputRows;
  csvDelimiter: string | undefined;
  exchangeOnly: ExchangeOnlyFlags;
  log: ReturnType<typeof getLogger>;
}): Promise<Omit<KeptRun, "writes">> {
  const { token, options, rows, csvDelimiter, exchangeOnly, log } = params;
  const unread = new Set(settingsUnreadBy(params.kept, options));
  if (params.signing !== undefined) unread.delete("signing.identity_file");
  const unusable = unusableSettings(params.kept, { unread });
  if (unusable.length > 0)
    throw invalidExchangeSpecError(
      options.configFile,
      unusableSettingsError(unusable),
    );
  const kept = resolveConfigFilePaths(params.kept, options.configFile, unread);
  // The run reads these references once the take is written; reading them
  // here stops the take, with nothing written, on one it cannot read.
  const resolved = resolveExchangeSpecRefsReadBy(
    kept,
    unread,
    pathsAsWritten(params.kept),
  );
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
  const dataSpec = keptDataSpec(kept);
  const connection = applyConnectionOverrides(
    withInvitationRetainMode(kept.connection, token),
    connectionOverridesFrom(args),
  );
  reportConnectionFlags(
    connection,
    args,
    log,
    readConfigDocument(options.configFile, { whenMissing: "absent" }),
  );
  if (webrtc && options.outboundPath !== undefined)
    log.info(
      "--outbound-path has no effect on the webrtc channel and will be " +
        "ignored; it is only supported on sftp and filedrop",
    );
  const dialed = applyConnectionOverrides(
    withInvitationRetainMode(resolved.connection, token),
    connectionOverridesFrom(args),
  );
  assertNoConnectionPlaceholder(dialed, options.configFile);
  assertHostKeyTrustCanBeEstablished(connection, {
    mode: "write-now",
    configPath: options.configFile,
  });
  await refuseRunSigningOrWrites({
    kept,
    identityFileAsWritten: params.kept.signing?.identityFile,
    connection,
    signing: params.signing,
    keptIdentity: params.identity,
    flagIdentity: optionalIdentity(options.identity),
    invitationStatesPin: token.inviterSigningFingerprint !== undefined,
    configFile: options.configFile,
  });
  // For its refusals of a connection that names no rendezvous.
  if (dialed.channel === "webrtc")
    webRtcDialFrom(
      dialed,
      token.sharedSecret,
      await relayCredentialForRun(dialed, token.sharedSecret, new Date()),
    );
  return {
    args,
    rows,
    connection,
    dataSpec,
  };
}

/** What a run over `kept` that accepts `token` and is prepared as `prepared`
 * writes into that file. Its columns and cleaning are as `saveRunColumns`
 * adds them, which adds none where the run does not send a listed column. */
export function keptRunWritesInto(
  kept: ExchangeSpec,
  token: InvitationToken,
  prepared: PreparedRun,
): KeptRunWrites {
  const used = prepared.columnSettingsUsed;
  const savesInto = (
    block: "metadata" | "standardization",
  ): "block" | "entries" | undefined => {
    if (
      used === undefined ||
      unsentListedColumns(prepared, prepared.metadata, used.columnNames)
        .length > 0
    )
      return undefined;
    if (kept[block] === undefined) return "block";
    return used.found[block].length > 0 ? "entries" : undefined;
  };
  return {
    pinsPartner:
      kept.signing?.mode === "certificate" &&
      !partnerPinIsPresent(kept.signing.partnerFingerprint) &&
      token.inviterSigningFingerprint === undefined,
    fillsReceive: payloadReceiveFillsOnFirstRun(kept.linkageTerms),
    learnsMatches: kept.linkageTerms.output.expectsOutput,
    findsColumns: (used?.found.standardization.length ?? 0) > 0,
    savesColumns: savesInto("metadata"),
    savesCleaning: savesInto("standardization"),
  };
}

/**
 * The retain-mode and write-without-renaming notices that apply to
 * `connection`, on the consent surface `emit` writes to so they are read
 * before the question rather than after it.
 */
export function displayFileSyncNotices(
  connection: ConnectionConfig,
  emit: ConsentSurfaceSink,
): void {
  announceRetainMode(connection, { info: emit });
  if (
    (connection.channel === "sftp" || connection.channel === "filedrop") &&
    connection.options?.writeWithoutRenaming === true
  )
    emit(WRITE_WITHOUT_RENAMING_NOTICE);
}

/**
 * What `alcove exchange` prints before it connects on the kept run's
 * configuration and connection: the disclosure, then
 * {@link displayFileSyncNotices}. The disclosure leaves out the columns the
 * configuration lists and does not send: the invitation states which ones the
 * partner requires, and the acceptance answers for those itself.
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
    undefined,
    columnSettingsFor(spec, rows),
  );
  displayExchangeDisclosure({
    metadata: resolved.metadata,
    inputColumns: rows.columns,
    linkageTerms: resolved.linkageTerms,
    standardization: resolved.standardization,
    connection,
    logFile: args.logFile,
    log,
    unattended: !stdinAnswersPrompts(args.input),
  });
  displayFileSyncNotices(connection, emit);
}

/** The connection flags set on `options`, as typed, the server port first. */
export function connectionFlagsSet(options: CommonBootstrapOptions): string[] {
  const portFirst = [
    "serverPort" as const,
    ...CONNECTION_FLAG_KEYS.filter((key) => key !== "serverPort"),
  ];
  return portFirst.flatMap((key) => {
    const value = options[key];
    if (value === undefined) return [];
    const { flag } = CONNECTION_FLAGS[key];
    // Only a toggle's value can be `false`.
    return [value === false ? flag.replace("--", "--no-") : flag];
  });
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

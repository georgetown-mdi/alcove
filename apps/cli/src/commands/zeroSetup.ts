import type { Argv, Arguments } from "yargs";
import fs from "node:fs";

import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import { prepareForExchange } from "@alcove/exchange/exchange";
import { assertDeduplicateImplemented } from "@alcove/linkage-terms/linkageTermsPolicy";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderWarning,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { LinkageStrategy } from "@alcove/linkage-terms/linkageTermsSchema";
import type { ColumnMetadata } from "@alcove/linkage-terms/metadata";
import type { StatedColumnSettings } from "@alcove/standardization/columnSettings";
import type {
  ExchangeBootstrapResult,
  PreparedExchange,
} from "@alcove/exchange/exchange";

import {
  announceRetainMode,
  assertRetainSweepGuard,
  saveConfig,
  DEFAULT_CONFIG_PATH,
} from "../config";
import {
  emitTo,
  openEventStream,
  reportPersistenceLoss,
  type EventStreamEmitter,
} from "../eventStream";
import { displayZeroSetupDisclosure } from "../exchangeDisclosure";
import { outcomeLineWriter } from "../exchangeOutcome";
import { quickExchangeColumnsToSave } from "../runColumns";
import { assertFirstRoundFits } from "../firstRoundFits";
import { withFirstRoundCountDisplay } from "../psiProgressDisplay";
import {
  assertBootstrapUrlPasswordStorable,
  BOOTSTRAP_CREDENTIAL_FLAGS,
  commandLineLiteralCredentials,
  warnIfCommandLineHoldsLiteralCredential,
} from "../literalCredentials";
import { NEW_KEY_FILE_HELP } from "../keyFile";
import { optionalIdentity } from "../partyIdentity";
import {
  payloadReceiveFillConfirmation,
  reportPayloadReceiveFill,
} from "../termsChange";
import {
  applyConnectionCredentials,
  readConnectionCredentials,
} from "../util/atSignRefs";
import {
  assertHostKeyTrustCanBeEstablished,
  establishHostKeyTrust,
  type HostKeyPersistence,
} from "../hostKeyTrust";
import {
  startModeProvisionAsRead,
  wakeServerThrough,
} from "../serverProvision";
import { markRemedyContext } from "../failureRemedy";
import { runOrExit } from "../util/exit";
import { csvDelimiterFlag, parseOrExit } from "../util/flags";
import { configureLogging } from "../util/logging";
import { preflightOutputFolder } from "../resultFile";
import { stdinAnswersPrompts } from "../util/prompt";
import {
  channelForScheme,
  channelFromURL,
  connectionFromURL,
} from "../connectionFromUrl";
import { folderSourcesFromUrl } from "../connection/folderSources";
import { refuseMissingUrlFolders } from "../connection/missingFolders";
import { isNetworkFolderPath } from "../networkFolder";
import {
  addCommonBootstrapOptions,
  addAllowBlankColumnOption,
  addCsvDelimiterOption,
  allowBlankColumnFlag,
  addLinkageStrategyOption,
  addSweepOptions,
  connectionOverridesFrom,
  parseCommonBootstrapArgs,
  warnConnectionPerPollShortInterval,
  warnLowPollingFrequency,
  warnUnsupportedFileSyncFlags,
  warnUnusedConnectionFlags,
  type CommonBootstrapOptions,
  type ConnectionOverrideOptions,
} from "../optionDefinitions";
import {
  parseLinkageStrategyFlag,
  withDeduplicate,
  withLinkageStrategy,
} from "../dataSpec";
import { loadInputRows } from "../inputRows";
import { runProtocol, type ProtocolConnectionConfig } from "../protocol";
import { emitPrepareRefusal, reportRunMemory } from "../run/prepare";
import {
  assertNoProvisionConflicts,
  provisionConfigAndKey,
  provisionLeftConfigOnDisk,
} from "./provision";
import {
  preparedWhereBlankAllowedIn,
  refuseAllowedColumnsNotInInput,
} from "../blankColumns";
import { warnOnValueConstraints } from "./valueConstraintWarnings";
import { BareInvocationError, unknownCommandMessage } from "../usageHints";
import { positionalAt, refuseSurplusPositionals } from "../util/positionals";
import { isWindowsDrivePath } from "@alcove/cli-contract/config-paths";
import { shownPath } from "@alcove/party-files/commandLine";
import { withOwnPathMarked } from "@alcove/party-files/ownPathError";
import { assertPathsSavable } from "@alcove/party-files/configFilePaths";
import {
  detectFileConflicts,
  FileExistsError,
} from "@alcove/party-files/fileUtils";

/**
 * The top-level usage text: the command form and the quick-exchange form,
 * whose options are the ones the top-level help lists.
 */
export const QUICK_EXCHANGE_USAGE =
  "Usage:\n" +
  "  $0 COMMAND [options]\n" +
  "  $0 [--save] [options] URL INPUT_FILE [OUTPUT_FOLDER]\n\n" +
  "Run 'alcove COMMAND --help' for a command's own options. Without a\n" +
  "command, alcove runs a quick exchange through the server or shared\n" +
  "folder at URL; the options below are the quick exchange's. A quick\n" +
  "exchange never sends a column whose name Alcove recognizes, such as\n" +
  "client_name, home_address, guardian_phone, ssn, id, or case_number. It\n" +
  "sends your partner every other column for each matched record. The\n" +
  "display before the run lists the columns sent and the ones held back.\n" +
  "To send one held back, rename it to a name Alcove does not recognize,\n" +
  "or set the exchange up from a configuration ('alcove init'). Each step\n" +
  "waits up to one poll interval (--polling-frequency), so even a small\n" +
  "practice run takes a minute or more.";

/**
 * The refusal of a quick exchange at a `ws://` or `wss://` URL: the parties
 * meet over WebRTC at ids derived from a shared secret, which an invitation
 * establishes and a quick exchange lacks.
 */
export const QUICK_EXCHANGE_WEBRTC_REFUSED =
  "a quick exchange does not run over WebRTC. To exchange over WebRTC, run " +
  "'alcove invite --identity NAME wss://SERVER INPUT_FILE'; your partner " +
  "runs 'alcove accept'.";

/** Added to the scheme refusal for an `http://` or `https://` address. */
const WEB_APP_INVITE_REMEDY =
  ". To invite a partner who uses the web app, run 'alcove invite " +
  "--identity NAME WEB_APP_ADDRESS INPUT_FILE'.";

/** Logged when a quick exchange starts. */
export const QUICK_EXCHANGE_TRUST_NOTICE =
  "This quick exchange has no shared secret, so anyone who administers the " +
  "server or shared folder can read the columns you send and could stand in " +
  "for your partner. For an exchange protected by a shared secret, set one " +
  "up with 'alcove invite' and 'alcove accept'.";

/**
 * Logged when a quick exchange runs beside a configuration or key file it
 * does not read, naming what it uses instead and the command that reads them.
 */
export function existingFilesIgnoredWarning(paths: readonly string[]): string {
  const noun = paths.length === 1 ? "file" : "files";
  return (
    `Not using the existing ${noun} ${paths.join(", ")}: this quick exchange ` +
    "takes its terms from the input file and sends every column whose name " +
    "Alcove does not recognize. To run with your saved configuration, use " +
    "'alcove exchange'."
  );
}

// channelFromURL is used by the handler's pre-connection flag-warning path (and
// by zeroSetup.test.ts); re-export it so both keep importing it from this module.
export { channelFromURL };

export function builder(cmd: Argv): Argv {
  const built = addLinkageStrategyOption(
    addSweepOptions(
      addCommonBootstrapOptions(
        addAllowBlankColumnOption(addCsvDelimiterOption(cmd))
          .epilog(
            "Quick exchange arguments:\n" +
              "  URL            server URL (sftp://, ssh://, or file://)\n" +
              "  INPUT_FILE     CSV to link; use `-` to read from stdin\n" +
              "  OUTPUT_FOLDER  folder for the result, record, and receipt, created\n" +
              "                 if missing; without it the result goes to stdout\n\n" +
              "Both parties run the quick exchange against the same server URL.\n" +
              "Linkage terms are inferred from each party's input file. No\n" +
              "configuration files are required or written unless --save is given.\n" +
              "A quick exchange never sends a column whose name Alcove\n" +
              "recognizes, such as client_name, home_address, guardian_phone,\n" +
              "ssn, id, or case_number. It sends your partner every other column\n" +
              "for each matched record. The display before the run lists the\n" +
              "columns sent and the ones held back. To send one held back, rename\n" +
              "it to a name Alcove does not recognize, or set the exchange up\n" +
              "from a configuration ('alcove init'), which also chooses the other\n" +
              "columns sent. Each step waits up to one poll interval\n" +
              "(--polling-frequency), so even a small practice run takes a\n" +
              "minute or more.\n" +
              "There is no shared secret, so anyone who administers the server or\n" +
              "shared folder can read the columns you send and could stand in for\n" +
              "your partner; set up a recurring exchange with 'alcove invite' and\n" +
              "'alcove accept' for one protected by a shared secret.",
          )
          .option("save", {
            type: "boolean",
            default: false,
            describe:
              "save exchange config and establish a shared secret for future " +
              "recurring exchanges",
          }),
        // The config/key files are written only under --save. The server-* /
        // peer-id defaults (URL-sourced) already fit zero-setup.
        {
          "config-file":
            "where to write alcove.yaml when --save is given (default: " +
            DEFAULT_CONFIG_PATH +
            ")",
          "key-file":
            "where to write the key file when --save is given (default: " +
            NEW_KEY_FILE_HELP +
            ")",
        },
      ),
    )
      .option("deduplicate", {
        type: "boolean",
        default: false,
        describe:
          "let several of your records match a single one of your partner's " +
          "(default: off, each of your records matches at most one). This is " +
          "your own side of the setting: your partner declares its own on its " +
          "own run, and neither side is read from the other. Setting it widens " +
          "what your partner discloses. More of its records can match than in " +
          "a one-to-one run of the same two files. Both parties setting it " +
          "runs a many-to-many match under either linkage strategy, where each " +
          "party's records may group the other's. " +
          "See https://github.com/georgetown-mdi/alcove/blob/main/docs/" +
          "EXCHANGE_REFERENCE.md (linkage_terms.deduplicate).",
      })
      // No short form, as on accept: skipping a confirmation takes an
      // explicit token.
      .option("consent-to-terms", {
        type: "boolean",
        default: false,
        describe:
          "consent in advance to receiving the columns your partner's terms " +
          "declare it sends you, so the run does not stop to ask at a " +
          "terminal. The run takes them, writes one line naming them, and " +
          "continues; review what your partner is expected to send before " +
          "using this option. It does not affect SSH host-key trust: an unpinned " +
          "server's key is still confirmed at a terminal first.",
      }),
    "quick exchange",
  );
  for (const [heading, keys] of ZERO_SETUP_OPTION_GROUPS)
    built.group([...keys], heading);
  return built;
}

/**
 * The quick exchange's options in the groups its help lists them under. Help
 * and version stay under yargs' own "Options:" heading.
 */
export const ZERO_SETUP_OPTION_GROUPS: ReadonlyArray<
  readonly [string, readonly string[]]
> = [
  [
    "Exchange:",
    [
      "identity",
      "save",
      "config-file",
      "key-file",
      "csv-delimiter",
      "allow-blank-column",
      "deduplicate",
      "linkage-strategy",
      "consent-to-terms",
      "record",
    ],
  ],
  [
    "SFTP server:",
    [
      "server-port",
      "server-username",
      "server-password",
      "server-private-key",
      "server-private-key-passphrase",
      "server-keyboard-interactive",
      "server-host-key-fingerprint",
      "server-provision",
      "server-provision-bearer",
      "server-provision-username",
      "server-provision-password",
    ],
  ],
  [
    "Waiting and retries:",
    [
      "connection-timeout",
      "peer-timeout",
      "inactivity-timeout",
      "polling-frequency",
      "max-reconnect-attempts",
      "connection-per-poll",
    ],
  ],
  [
    "Exchange directory (advanced):",
    [
      "lockless-rendezvous",
      "timestamp-in-filename",
      "retain-files",
      "ignore-files-older-than",
      "write-without-renaming",
      "outbound-path",
      "peer-id",
      "sweep-exchange-files",
      "force-retain-sweep",
    ],
  ],
  ["Logging and output:", ["log-level", "log-file", "verbose", "event-stream"]],
];

// The common bootstrap options plus the zero-setup-specific --save,
// and the CLI-only sweep controls. The connection-override subset handed to
// createConnection is CommonBootstrapOptions' server-*/tuning fields; the fields
// below are excluded from that path -- the sweep controls never reach the config
// schema, and --linkage-strategy shapes the linkage terms, not the connection.
interface ZeroSetupArgs extends CommonBootstrapOptions {
  save: boolean;
  // CLI-only sweep controls (see protocol.FileSyncRuntimeOptions).
  sweepExchangeFiles: boolean;
  forceRetainSweep: boolean;
  // The operator's --linkage-strategy selection, applied to the terms this
  // command authors from its input (see prepareDataset).
  linkageStrategy?: LinkageStrategy;
  // This party's own side of the matching cardinality, applied to those same
  // terms. Resolved to a definite boolean here: the terms schema makes the
  // field mandatory, and there is no config layer to merge an unset flag with.
  deduplicate: boolean;
  // Consent to the partner's declared payload columns, given in advance: the
  // run takes them instead of asking at a terminal.
  consentToTerms: boolean;
  // The field delimiter this run reads its input by and writes its result
  // with. There is no configuration to merge with here -- a zero-setup run
  // loads none -- so the flag alone decides it.
  csvDelimiter?: string;
  // The columns this party allows to be blank in every row.
  allowedBlankColumns?: string[];
}

function parseArgs(argv: Arguments): ZeroSetupArgs {
  // Parse the common options through the shared parser (the same singleValue
  // repeat-rejection and log-level validation invite/accept use), then layer the
  // zero-setup-specific handling on top. Unlike exchange, an `@path` credential
  // ref passes through verbatim (not resolved at parse time) and read only at
  // the live-use boundary (readConnectionCredentials in the handler), so a
  // persisted config keeps the `@path` rather than the resolved secret.
  const common = parseCommonBootstrapArgs(argv);
  return {
    ...common,
    save: (argv["save"] as boolean | undefined) ?? false,
    // CLI-only, never persisted: resolve to a definite boolean here since there
    // is no config layer to merge with (unlike the file-sync flags above).
    sweepExchangeFiles:
      (argv["sweep-exchange-files"] as boolean | undefined) ?? false,
    forceRetainSweep:
      (argv["force-retain-sweep"] as boolean | undefined) ?? false,
    // Validated to the enum here (inside parseArgs -> parseOrExit), so an unknown
    // value is a clean usage error (exit 64) before any side effect; singleValue
    // rejects a repeat first. Undefined when unset, leaving the cascade default.
    linkageStrategy: parseLinkageStrategyFlag(argv),
    deduplicate: (argv["deduplicate"] as boolean | undefined) ?? false,
    consentToTerms: argv["consent-to-terms"] === true,
    csvDelimiter: csvDelimiterFlag(argv),
    allowedBlankColumns: allowBlankColumnFlag(argv),
  };
}

function tryParseURL(raw: string, errorMsg: string): URL {
  try {
    return new URL(raw);
  } catch (cause) {
    throw new UsageError(errorMsg, { cause });
  }
}

/**
 * Resolves the positional CLI arguments to a server URL, input path, and
 * optional output path. Throws a {@link UsageError} on bad input, naming the
 * command a mistyped command name most likely stands for.
 * @internal exported for testing
 */
export function resolvePositionals(positionals: Array<unknown>): {
  server: URL;
  input: string;
  output: string | undefined;
} {
  if (positionals.length === 0) throw new BareInvocationError();
  const arg0 = String(positionals[0]);
  const arg1 = positionalAt(positionals, 1);
  const arg2 = positionalAt(positionals, 2);

  const isFile = fs.existsSync(arg0);
  if (!isFile) {
    const unknownCommand = unknownCommandMessage(arg0);
    if (unknownCommand !== undefined) throw new UsageError(unknownCommand);
  }

  if (arg1 === undefined) {
    // Single positional: might be a file (user forgot the subcommand) or a URL
    // with no input file.
    if (isFile) {
      throw new UsageError(
        "input file provided without a server URL; " +
          "did you mean 'alcove exchange INPUT_FILE'?",
      );
    }
    throw new UsageError(
      "input file not specified; usage: alcove URL INPUT_FILE [OUTPUT_FOLDER]",
    );
  }
  refuseSurplusPositionals(
    positionals.length,
    3,
    "",
    "[options] URL INPUT_FILE [OUTPUT_FOLDER]",
  );
  const windows = process.platform === "win32";
  if (isWindowsDrivePath(arg0) || (windows && isNetworkFolderPath(arg0)))
    throw new UsageError(
      "the first argument is a Windows path, not a server URL; name a " +
        "folder as a file:// URL, e.g. file:///C:/share/drop" +
        (windows ? " or file://server/share/drop" : ""),
    );

  const server = tryParseURL(
    arg0,
    // Do not interpolate the raw input: a malformed but credential-bearing URL
    // (e.g. a mistyped port on sftp://user:secret@host) reaches here, and the
    // message shows on the terminal and any --log-file. Unlike the redacted
    // file:// case below, the input failed to parse, so there is no URL to route
    // through redactUrlCredentials; drop it entirely. The usage hint stands in
    // for the offending value, which the operator just typed.
    "unable to parse server URL; usage: alcove URL INPUT_FILE [OUTPUT_FOLDER]",
  );
  // A ws:// or wss:// URL maps to a channel and is refused later with its own
  // reason, so this message names only the schemes a quick exchange runs over.
  if (channelForScheme(server.protocol) === undefined)
    throw new UsageError(
      `unsupported URL scheme: ${server.protocol}; a quick exchange takes ` +
        "sftp://, ssh://, or file://" +
        (server.protocol === "http:" || server.protocol === "https:"
          ? WEB_APP_INVITE_REMEDY
          : ""),
    );
  return { server, input: arg1, output: arg2 };
}

/**
 * Build the zero-setup connection from a server URL: a thin adapter over the
 * shared {@link connectionFromURL} domain builder, keeping the URL-to-config
 * mapping (percent-decoding, path guards, channel rejections) in one place
 * shared with invite/accept. Widens the builder's result back to
 * {@link ConnectionConfig}, which the handler casts to
 * {@link ProtocolConnectionConfig} at the runProtocol boundary.
 *
 * @internal exported for testing
 */
export function createConnection(
  server: URL,
  options: ConnectionOverrideOptions,
): ConnectionConfig {
  return connectionFromURL(server, connectionOverridesFrom(options));
}

async function prepareDataset(
  identity: string | undefined,
  input: string,
  linkageStrategy: LinkageStrategy | undefined,
  deduplicate: boolean,
  csvDelimiter: string | undefined,
  allowedBlankColumns: string[] | undefined,
): Promise<PreparedExchange> {
  const log = getLogger("alcove");

  const { rawRows, columns, sanitizedColumnPositions } = await loadInputRows(
    input,
    {
      allowStdin: true,
      csvDelimiter,
      runsExchange: true,
    },
  );
  refuseAllowedColumnsNotInInput(allowedBlankColumns, columns);
  // The prepare resolves the metadata from this read's own columns, so it takes
  // this read's changed positions with them: a header the removal emptied is
  // refused naming the removal rather than the header-row causes. The direct
  // mode declares every column, so the run raises no undeclared-columns notice.
  const prepared = preparedWhereBlankAllowedIn(
    "quick-exchange-command-line",
    () =>
      prepareForExchange(
        allowedBlankColumns !== undefined ? { allowedBlankColumns } : {},
        identity,
        rawRows,
        columns,
        sanitizedColumnPositions,
        "direct",
      ),
  );
  // Apply the operator's --linkage-strategy and --deduplicate onto the terms
  // prepareForExchange authored (a no-op for cascade and for the closed
  // default), so both ride into the exchange and the --save spec; neither
  // touches the standardization/dataset already built. Both reach the display
  // the handler shows before the run, which states each one's disclosure.
  prepared.linkageTerms = withDeduplicate(
    withLinkageStrategy(prepared.linkageTerms, linkageStrategy),
    deduplicate,
  );
  // Both selections land after prepareForExchange ran its own checks over the
  // inferred terms, so the pair they leave is put back through the one that
  // reads them together rather than left unasserted.
  assertDeduplicateImplemented(prepared.linkageTerms);
  warnOnValueConstraints(prepared, log);
  return prepared;
}

/**
 * Build the {@link ExchangeSpec} a `--save` zero-setup exchange persists: the
 * connection used, the inferred linkage terms, and `columns`, the blocks
 * {@link quickExchangeColumnsToSave} gives; without its `metadata`, the run's
 * own is saved. `saveConfig` writes it owner-read-only.
 *
 * `filledPayloadReceive` is the receive list this exchange filled from the
 * partner's declared send set at the terms exchange; it is recorded as the
 * saved terms' `payload.receive`, so a later recurring `alcove exchange` holds
 * the partner to it. Absent where the terms stated a list or the run filled
 * none.
 *
 * `csvDelimiter` is the delimiter this run read and wrote by, recorded so the
 * recurring `alcove exchange` the saved config governs needs no flag of its
 * own; absent when the run chose none. `allowedBlankColumns` is the columns
 * this run allowed to be blank, recorded for the same reason.
 *
 * A common ID column the run took as its row label is saved as inferred, with
 * `role: linkage`: each run chooses the label again, and terms that come to
 * match on the column then can. A column the run held back is saved with
 * `role: payload` and `is_payload: false`, so that setting `is_payload: true`
 * is enough to send it.
 *
 * @internal exported for testing
 */
export function buildSaveSpec(
  connection: ConnectionConfig,
  prepared: PreparedExchange,
  filledPayloadReceive?: string[],
  csvDelimiter?: string,
  allowedBlankColumns?: string[],
  columns: StatedColumnSettings = {},
): ExchangeSpec {
  const linkageTerms =
    filledPayloadReceive === undefined
      ? prepared.linkageTerms
      : {
          ...prepared.linkageTerms,
          payload: {
            ...prepared.linkageTerms.payload,
            receive: filledPayloadReceive.map((name) => ({ name })),
          },
        };
  return {
    connection,
    linkageTerms,
    metadata: (columns.metadata ?? prepared.metadata).map(savedColumn),
    ...(columns.standardization !== undefined && {
      standardization: columns.standardization,
    }),
    ...(csvDelimiter !== undefined ? { csvDelimiter } : {}),
    ...(allowedBlankColumns !== undefined ? { allowedBlankColumns } : {}),
  };
}

/** A column of the run as {@link buildSaveSpec} writes it. */
function savedColumn(column: ColumnMetadata): ColumnMetadata {
  if (column.type === "common_id" && column.role === "identifier")
    return { ...column, role: "linkage" };
  return column.role === "ignored"
    ? { ...column, role: "payload", isPayload: false }
    : column;
}

/**
 * Apply the `--save` bootstrap outcome after a successful zero-setup exchange:
 * persist config/key as appropriate and emit the matching notice. Performs no
 * network I/O -- only provisioning-layer writes and logging -- so it is unit
 * tested directly. Conflict detection already ran in the handler (via
 * {@link assertNoProvisionConflicts}); the both-saved path re-checks through
 * {@link provisionConfigAndKey}, the config-only path through {@link saveConfig}.
 *
 * The four cases mirror docs/SECURITY_DESIGN.md, "Bootstrapping a shared secret".
 *
 * A throw from here does not fail the run -- the exchange already completed, so
 * the handler reports it as a persistence loss and steers the operator to
 * `alcove invite` rather than a re-run, which would conduct a second exchange.
 *
 * @internal exported for testing
 */
export function finalizeBootstrap(params: {
  save: boolean;
  bootstrap: ExchangeBootstrapResult;
  spec: ExchangeSpec;
  configFile: string;
  keyFile: string;
  log: {
    info: (message: string) => void;
    warn: (message: string) => void;
  };
  /**
   * The payload.receive columns this run filled from the partner's declared
   * send set, when it filled one -- already folded into
   * `spec.linkageTerms.payload.receive` ({@link buildSaveSpec}'s matching
   * argument). Reported through {@link reportPayloadReceiveFill} only once
   * the write below that holds it lands, never before.
   */
  filledPayloadReceive?: string[];
  /**
   * Set on a run that takes the columns without asking: the command's
   * unfiltered writer (`ConfiguredLogging.writePlainLine`), passed to
   * {@link reportPayloadReceiveFill}.
   */
  unattendedFillNoticeWriter?: (line: string) => void;
  eventStream?: EventStreamEmitter;
}): void {
  const {
    save,
    bootstrap,
    spec,
    configFile,
    keyFile,
    log,
    filledPayloadReceive,
    unattendedFillNoticeWriter,
    eventStream,
  } = params;
  const savedConfigWarning = { log };
  const logPayloadReceiveFilledNotice = (recordedIn: string): void => {
    if (filledPayloadReceive !== undefined)
      reportPayloadReceiveFill({
        columns: filledPayloadReceive,
        recordedIn,
        unattendedWriter: unattendedFillNoticeWriter,
        eventStream,
        log,
      });
  };

  // Invariant guard: a shared secret is established only when both parties pass
  // --save, so a secret reaching here with save === false is an internal
  // contradiction (the secret frame is gated on this party's own intent in
  // runExchange). Fail loudly rather than silently discard a negotiated secret.
  if (!save && bootstrap.sharedSecret !== undefined)
    throw new InternalConsistencyError(
      "internal error: a shared secret was established but this party did not " +
        "opt to save; refusing to silently discard it",
    );

  const configAppearedLateRefusal = (paths: string): string =>
    `refusing to overwrite ${paths}, which appeared after the pre-flight ` +
    "check; the exchange itself completed, so move or remove that file (or " +
    "pass --config-file) and run 'alcove invite' to set up the recurring " +
    "exchange rather than re-running this one";

  if (save) {
    if (bootstrap.sharedSecret !== undefined) {
      // Both parties saved: the initiator generated the secret and the responder
      // received it, so both persist the same config and key.
      const { configPath, keyPath } = provisionConfigAndKey(
        { write: spec },
        { sharedSecret: bootstrap.sharedSecret },
        { configPath: configFile, keyPath: keyFile },
        { savedConfigWarning },
      );
      log.info(
        `established a shared secret with your partner; wrote config to ` +
          `${shownPath(configPath)} and key file to ${shownPath(keyPath)}. Keep the key file ` +
          `private. Run 'alcove exchange' for future exchanges with this ` +
          `partner.`,
      );
      logPayloadReceiveFilledNotice(configPath);
      return;
    }
    // We saved but the partner did not: there is no secret, so persist the
    // config alone (no key file) and steer the user to the invitation flow.
    // Re-check for a config conflict here since this branch writes through
    // saveConfig directly, not provisionConfigAndKey: a file that appeared at
    // the path during the network round-trip must abort rather than clobber the
    // user's configuration. Only configFile is re-checked -- this branch never
    // writes a key file, so gating keyFile here would reject a safe write.
    const conflicts = detectFileConflicts([configFile]);
    if (conflicts.length > 0)
      throw new UsageError(configAppearedLateRefusal(conflicts.join(", ")));
    try {
      saveConfig(configFile, spec, { exclusive: true, ...savedConfigWarning });
    } catch (err) {
      if (err instanceof FileExistsError)
        throw new UsageError(configAppearedLateRefusal(configFile));
      throw err;
    }
    log.info(
      `your partner did not also choose to save, so no shared secret was ` +
        `established. Wrote config to ${shownPath(configFile)} (no key file). To set up ` +
        `a recurring exchange, run 'alcove invite' and share the invitation ` +
        `with your partner.`,
    );
    logPayloadReceiveFilledNotice(configFile);
    return;
  }

  if (bootstrap.partnerSaveIntent) {
    // The partner wants a recurring exchange but we did not pass --save, so
    // nothing was saved on our end.
    log.info(
      "your partner is trying to establish a recurring exchange, but you did " +
        "not pass --save, so nothing was saved on your end. Wait for an " +
        "invitation from your partner ('alcove accept'), or coordinate to " +
        "re-run this exchange with --save on both sides.",
    );
    return;
  }

  log.info(
    "To establish a recurring exchange with this partner, run 'alcove " +
      "invite --identity IDENTITY URL INPUT_FILE' and share the invitation it " +
      "prints, or coordinate with your partner to re-run with --save.",
  );
}

/**
 * The persistence-loss notice a `--save` bootstrap that did not reach disk
 * reports on the machine-interface stream, naming the files this run was asked
 * to write (see {@link finalizeBootstrap} for the four cases). The CAUSE is
 * absent by design -- it goes to the human log beside the call, since the
 * emitter escapes its message exactly once and pre-rendered error text would
 * reach a supervisor double-escaped.
 *
 * `configLeftOnDisk` is the both-saved corner where the config was written, the
 * key file then failed, and the rollback of that config failed too
 * ({@link provisionLeftConfigOnDisk}): the notice names the config as written
 * and steers the operator past the conflict it would otherwise hit on the
 * `alcove invite` this notice advises.
 */
function unsavedBootstrapNotice(params: {
  save: boolean;
  sharedSecret: string | undefined;
  configLeftOnDisk: boolean;
  configFile: string;
  keyFile: string;
}): MessageWithOperatorText {
  if (!params.save)
    return messageWithOperatorText`the exchange completed and its results are written, but the post-exchange bootstrap step did not complete; this run was asked to save nothing, and the exchange must not be re-run`;
  const configFile = operatorSuppliedText(params.configFile);
  const keyFile = operatorSuppliedText(params.keyFile);
  if (params.configLeftOnDisk)
    return messageWithOperatorText`the exchange completed and its results are written, but the key file at ${keyFile} did not reach disk, so no recurring exchange is set up; the configuration at ${configFile} was written and could not be removed, so move or remove it, then run 'alcove invite' and share the invitation with your partner. Do not re-run this exchange`;
  const files =
    params.sharedSecret !== undefined
      ? messageWithOperatorText`the configuration at ${configFile} and the key file at ${keyFile}`
      : messageWithOperatorText`the configuration at ${configFile}`;
  return messageWithOperatorText`the exchange completed and its results are written, but ${files} did not reach disk, so no recurring exchange is set up; do not re-run this exchange. Run 'alcove invite' and share the invitation with your partner instead`;
}

export async function handler(argv: Arguments): Promise<void> {
  // parseArgs resolves the log level and reads every option, so it runs before
  // the logger exists. parseOrExit reports its usage errors -- a repeated
  // single-value flag or an unrecognized log-level -- on stderr and exits 64,
  // and lets any other (unexpected) failure propagate to the top-level handler.
  const parsed = parseOrExit(() => parseArgs(argv));
  // The positionals are checked ahead of every check that logs: a bare
  // `alcove` or a mistyped command name is not an exchange.
  const resolved = parseOrExit(() => resolvePositionals(argv._));
  const {
    logLevel,
    logFile,
    verbosity,
    sweepExchangeFiles,
    forceRetainSweep,
    eventStream,
    linkageStrategy,
    deduplicate,
    consentToTerms,
    csvDelimiter,
    allowedBlankColumns,
    ...options
  } = parsed;

  const {
    log,
    writePlainLine,
    close: closeLogging,
  } = parseOrExit(() =>
    configureLogging({ logLevel, logFile, name: "alcove" }),
  );

  try {
    await runOrExit(log, async () => {
      // The --save bootstrap persists from the onOutputComplete hook below and
      // reports what it loses on the machine-interface stream, so this command
      // opens the stream itself and hands runProtocol the emitter rather than
      // the flag, keeping both sources on the one stream that sends the run's
      // terminal event. Opened first, so every refusal after the argument
      // parse ends the stream with its terminal event.
      const eventStreamEmitter = openEventStream(eventStream);
      assertRetainSweepGuard(sweepExchangeFiles, forceRetainSweep);

      const { server, input, output } = resolved;
      if (options.save) assertBootstrapUrlPasswordStorable(argv, server);
      warnIfCommandLineHoldsLiteralCredential(
        commandLineLiteralCredentials(argv, server, BOOTSTRAP_CREDENTIAL_FLAGS),
        log,
      );

      // Warn before createConnection can throw so the user sees the flag issue even
      // if the channel is refused. The channel is derived from the URL here
      // (pre-connection); an unknown scheme is swallowed because createConnection
      // reports it below.
      let channel: ConnectionConfig["channel"] | undefined;
      try {
        channel = channelFromURL(server);
      } catch {
        // Unknown URL scheme; createConnection handles this.
      }
      // Refused before the ignored-flag warnings, file conflict check, and
      // dataset read, so nothing else is reported or done on the way to it.
      if (channel === "webrtc")
        throw new UsageError(QUICK_EXCHANGE_WEBRTC_REFUSED);
      if (channel !== undefined) {
        warnUnsupportedFileSyncFlags(channel, options, log);
        warnUnusedConnectionFlags(
          { channel, options: { retainFiles: options.retainFiles } },
          options,
          log,
        );
      }
      // Warn when the --polling-frequency override is set aggressively low (a
      // sub-second poll can trip an SFTP server's anti-flood protection); no-op when
      // the flag was not passed. Pass the resolved channel so this is silent on a
      // non-file-sync (or unresolved) channel, where the override is dropped and
      // warnUnsupportedFileSyncFlags above emits the ignored-flag warning instead.
      warnLowPollingFrequency(channel, options.pollingFrequencyMs, log);
      // Warn when --connection-per-poll is paired with a short poll interval. The
      // zero-setup connection is built from the URL with no loaded config, so the
      // CLI flag and override are the effective mode and interval here.
      warnConnectionPerPollShortInterval(
        channel,
        options.connectionPerPoll,
        options.pollingFrequencyMs,
        log,
      );

      // Detect a pre-existing config/key before any network activity. With --save
      // an existing target is an error, checked up front so it aborts before a
      // connection opens. Without --save, an existing config/key is ignored; warn
      // and point at the command that would use it (docs/CLI.md "Zero-setup
      // exchange").
      //
      // Both paths are reserved even though the partner-did-not-save branch writes
      // only the config: whether a key file is written depends on the partner's
      // intent, unknown until after the terms round-trip, and a key-file conflict
      // found post-exchange would find the secret already on the wire.
      if (options.save) {
        assertNoProvisionConflicts(
          { configPath: options.configFile, keyPath: options.keyFile },
          undefined,
          "quick-exchange-save",
        );
      } else {
        const existing = detectFileConflicts([
          options.configFile,
          options.keyFile,
        ]);
        if (existing.length > 0)
          log.warn(existingFilesIgnoredWarning(existing));
      }

      const connection: ConnectionConfig = createConnection(server, options);
      // The save below keeps these paths, so one the configuration could not
      // keep is refused before the exchange rather than lost after it.
      if (options.save) assertPathsSavable({ connection }, options.configFile);
      // The quick path asks nothing and requires nothing: `--identity` rides
      // into the terms when it names this party, and the terms have none when
      // it does not.
      const prepared = await prepareDataset(
        optionalIdentity(options.identity),
        input,
        linkageStrategy,
        deduplicate,
        csvDelimiter,
        allowedBlankColumns,
      );
      // Read the files any `@path` credential ref names, holding the values
      // aside rather than applying them: `connection` must keep the reference so
      // finalizeBootstrap's save persists it and not the secret. A missing,
      // unreadable, or empty referenced file is a UsageError (exit 64) decided
      // from this party's own filesystem, so it is settled here rather than
      // after the host-key step below has contacted the server.
      const credentials = readConnectionCredentials(connection);
      const provision = startModeProvisionAsRead(
        connection,
        options.serverProvisionRead,
      );
      let memoryBudgetReported = false;
      try {
        reportRunMemory({
          prepared,
          log,
          emit: emitTo(eventStreamEmitter),
        });
        memoryBudgetReported = true;
        // Decided from the input alone, so settled before the host-key step
        // too.
        await withFirstRoundCountDisplay(
          {
            verbosity,
            logFile,
            log,
            onOwnProgress: (shown) => eventStreamEmitter?.ownProgress(shown),
          },
          (report) => assertFirstRoundFits(prepared, report),
        );
        if (output !== undefined) preflightOutputFolder(output, log);
      } catch (err) {
        emitPrepareRefusal(eventStreamEmitter, prepared.rowCount, err);
        throw err;
      }
      await refuseMissingUrlFolders(connection, options.outboundPath);
      // Show what this run discloses and matches on, all of it inferred from
      // the input file above, before the host-key step below can contact the
      // server. Placed after every check that reads this party's own files, so
      // a run refused from its own input shows no account of an exchange it
      // does not conduct.
      displayZeroSetupDisclosure({
        prepared,
        connection: connection as ProtocolConnectionConfig,
        logFile,
        log,
        unattended: !stdinAnswersPrompts(input),
      });
      // Printed once the run has passed every check of its own inputs, so a
      // run refused for a usage fault does not carry it.
      log.warn(QUICK_EXCHANGE_TRUST_NOTICE);
      // Establish first-use SSH host-key trust on the ORIGINAL `connection`
      // (before the clone below), so the pin reaches both the live connect and,
      // under --save, the persisted config. A pinned connection is a no-op; an
      // unpinned one prompts on a TTY and fails closed otherwise -- persisted
      // under --save, one-off otherwise. Runs after dataset prep and the
      // credential read above: those can only fail from this party's own input,
      // so a refused run never opens a connection.
      const hostKeyPersistence: HostKeyPersistence = options.save
        ? { mode: "save-with-config", configPath: options.configFile }
        : { mode: "ephemeral" };
      // The last refusal decided from local inputs, ahead of the wake call and
      // the host-key probe, the run's first network contact.
      try {
        assertHostKeyTrustCanBeEstablished(connection, hostKeyPersistence);
        await wakeServerThrough(provision, connection, log);
        await establishHostKeyTrust(connection, {
          verbosity,
          loggerName: "alcove",
          persistence: hostKeyPersistence,
        });
      } catch (err: unknown) {
        throw markRemedyContext(err, { sftpSettings: "command-line" });
      }
      // The connection the exchange dials: the original cloned AFTER the host-key
      // step, so any just-confirmed pin rides along, with the credential values
      // read above applied to the clone alone.
      const liveConnection = applyConnectionCredentials(
        connection,
        credentials,
      );

      announceRetainMode(connection, log);

      let filledPayloadReceive: string[] | undefined;
      // --consent-to-terms answers the payload-columns question in advance, so
      // a terminal run takes the columns as a run without one does.
      const interactive = stdinAnswersPrompts(input) && !consentToTerms;
      const unattendedWriter = interactive ? undefined : writePlainLine;
      const writeOutcomeLine = outcomeLineWriter(log, writePlainLine);
      // auth: null is the explicit opt-out that tells runProtocol to proceed
      // without authentication and without a warning.
      await runProtocol({
        connection: liveConnection as unknown as ProtocolConnectionConfig,
        auth: null,
        prepared,
        output,
        csvDelimiter,
        verbosity,
        loggerName: "alcove",
        logFile,
        writeRecord: options.record,
        // Pass this party's --save intent into the in-band bootstrap; the
        // exchange advertises it and, when both saved, hands the established
        // secret to the hook below. Pass the raw boolean, never `options.save ||
        // undefined`: a non-saving party must still receive a defined bootstrap so
        // finalizeBootstrap can emit the "your partner wanted to save" notice --
        // collapsing false to undefined would silently swallow it. The wire is
        // unaffected either way (see exchangeTerms).
        saveIntent: options.save,
        // A saving party fills an unset receive list from the partner's
        // declared send set; the config the hook below writes records it. The
        // write itself happens later, in onOutputComplete once the whole
        // exchange has completed, so the fill notice is deferred to
        // finalizeBootstrap rather than logged here on the strength of this
        // in-memory record alone.
        recordPayloadReceiveFill: (columns) => {
          if (options.save) filledPayloadReceive = columns;
        },
        payloadReceiveFillNotice: (columns) => {
          if (!options.save)
            reportPayloadReceiveFill({
              columns,
              recordedIn: undefined,
              unattendedWriter,
              eventStream: eventStreamEmitter,
              log,
            });
        },
        // Without --save there is no configuration, so a yes records nothing.
        onPayloadReceiveFill: payloadReceiveFillConfirmation({
          configPath: options.save ? options.configFile : undefined,
          configSavedAfterExchange: options.save,
          interactive,
          log,
        }),
        memoryBudgetReported,
        writeOutcomeLine,
        fileSyncRuntime: {
          sweepExchangeFiles,
          forceRetainSweep,
          ...(connection.channel === "filedrop" && {
            folderSources: folderSourcesFromUrl(
              connection,
              options.outboundPath,
            ),
          }),
          eventStream: eventStreamEmitter,
          // The --save provisioning, run inside runProtocol's frame rather than
          // after it returns so that a loss is reported BEFORE the terminal event
          // -- the only ordering a supervisor that stops reading there observes.
          onOutputComplete: ({ bootstrap, result }) => {
            try {
              // The hook runs only on the fully-completed path, and this command
              // always passes a boolean --save intent, so an absent bootstrap
              // result is an internal contradiction rather than the interrupt it
              // marks on the returned result. Fail it into the report below
              // instead of skipping the save in silence.
              if (bootstrap === undefined)
                throw new InternalConsistencyError(
                  "internal error: the completed exchange returned no " +
                    "bootstrap result, though a --save intent was passed",
                );
              const { columns, lines } = options.save
                ? quickExchangeColumnsToSave(prepared, result, log)
                : { columns: {}, lines: [] };
              finalizeBootstrap({
                save: options.save,
                bootstrap,
                // The receive list this exchange filled rides the saved terms,
                // so a later `alcove exchange` on the saved config holds the
                // partner to it. Only persisted when this party actually saves
                // (finalizeBootstrap).
                spec: buildSaveSpec(
                  connection,
                  prepared,
                  filledPayloadReceive,
                  csvDelimiter,
                  allowedBlankColumns,
                  columns,
                ),
                configFile: options.configFile,
                keyFile: options.keyFile,
                log,
                filledPayloadReceive,
                unattendedFillNoticeWriter: unattendedWriter,
                eventStream: eventStreamEmitter,
              });
              for (const line of lines) writeOutcomeLine(line);
              return { persisted: true };
            } catch (err) {
              // The exchange already succeeded and wrote its output, so a failure
              // here cannot undo the linkage -- what is lost is the recurring-
              // exchange setup, not a transport failure to retry, since a retry
              // would conduct a second exchange and re-send this party's records.
              // The post-preflight config conflict takes the same report rather
              // than exit 64: there is nothing about the invocation to correct,
              // and 64 would invite that same re-run.
              const configLeftOnDisk = provisionLeftConfigOnDisk(err);
              const notice = unsavedBootstrapNotice({
                save: options.save,
                sharedSecret: bootstrap?.sharedSecret,
                configLeftOnDisk,
                configFile: options.configFile,
                keyFile: options.keyFile,
              });
              log.error(
                `${redactAndRenderWarning(notice)}: ${sanitizeErrorForDisplay(withOwnPathMarked(err))}`,
              );
              if (filledPayloadReceive !== undefined)
                reportPayloadReceiveFill({
                  columns: filledPayloadReceive,
                  recordedIn: configLeftOnDisk ? options.configFile : undefined,
                  unattendedWriter,
                  eventStream: eventStreamEmitter,
                  log,
                });
              reportPersistenceLoss(notice, eventStreamEmitter);
              return { persisted: false };
            }
          },
        },
      });
    });
  } finally {
    closeLogging();
  }
}

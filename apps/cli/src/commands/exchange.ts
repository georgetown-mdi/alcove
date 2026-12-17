import type { Argv, Arguments } from "yargs";

import {
  getLogger,
  matchingKeyUnavailableReason,
  OperatorConfigError,
  partnerPinConfirmed,
  prepareForExchange,
  resolveExchangeInputs,
  sanitizeErrorForDisplay,
  signingKeyHandleFromIdentity,
  UsageError,
} from "@alcove/core";
import type {
  ExchangeDataSpec,
  InvitationToken,
  MatchingKeyUnavailableReason,
  PreparedExchange,
} from "@alcove/core";

import { acceptedPinNotice } from "../acceptedTermsRecords";
import {
  announceRetainMode,
  assertNoConfigPlaceholder,
  assertPartnerFingerprintRecordable,
  assertRetainSweepGuard,
  assertRunConfigWritesUnanchored,
  csvDelimiterForRun,
  exchangeRunConfigWrites,
  persistAcceptedPartnerFingerprint,
  persistFilledPayloadReceive,
} from "../config";
import {
  invitationPartnerPin,
  invitationSeat,
  ownSigningFingerprint,
  refuseInvitationTermsMismatch,
  runsAcceptingSide,
  type InvitationSeat,
} from "../invitationProvisioning";
import {
  refuseLocalWriteFault,
  type OfflineProvisioningCommand,
} from "./provision";
import { loadConfig, openExchangeKeyStore } from "../config/exchangeConfig";
import { outcomeLineWriter } from "../exchangeOutcome";
import { expandTilde } from "../fileUtils";
import {
  assertHostKeyTrustCanBeEstablished,
  establishHostKeyTrust,
} from "../hostKeyTrust";
import {
  assertWakeCallFormable,
  wakeProvisionedServer,
} from "../serverProvision";
import {
  openEventStream,
  reportPersistenceLoss,
  type EventStreamEmitter,
} from "../eventStream";
import {
  relayRegistrarForRun,
  relayRegistrarLabel,
  relayRegistrationNotice,
} from "../relayRegistrar";
import {
  logRotatedRelayKey,
  registerRotatedRelayKey,
  retryPendingRelayRegistration,
  type RotatedRelayKeyResult,
} from "../relayKeyRotation";
import {
  loadKeyFile,
  checkKeyFileExpiry,
  invitationKeyRefusalAfterPin,
  InvitationKeyRefusalError,
  invitedKeySavedNotice,
  keyFileFromInvitation,
  storedInvitationKeyNotice,
  type KeyFile,
  type KeyFileExpiryStatus,
} from "../keyFile";
import { keyStoreWords } from "../keyStoreWords";
import { optionalIdentity } from "../partyIdentity";
import { loadCertificateModeIdentity } from "../certificateModeIdentity";
import { displayExchangeDisclosure } from "../exchangeDisclosure";
import {
  payloadReceiveFillConfirmation,
  reportPayloadReceiveFill,
  termsChangeHandler,
} from "../termsChange";
import { resolveOptionalAtSignRef } from "../util/atSignRefs";
import { runOrExit } from "../util/exit";
import { declarePositionals } from "../util/positionals";
import { csvDelimiterFlag, parseOrExit, singleValue } from "../util/flags";
import { configureLogging } from "../util/logging";
import { stdinAnswersPrompts } from "../util/prompt";
import { loadInputRows } from "../onlineBootstrap";
import {
  BOOTSTRAP_CREDENTIAL_FLAGS,
  commandLineLiteralCredentials,
  warnIfCommandLineHoldsLiteralCredential,
} from "../literalCredentials";
import {
  addCommonBootstrapOptions,
  addCsvDelimiterOption,
  addSweepOptions,
  INCLUDE_MATCHING_KEY_OPTION,
  EXCHANGE_CONFIG_FILE_DESCRIPTION,
  SHARED_KEY_FILE_DESCRIPTION,
  parseCommonBootstrapArgs,
  type CommonBootstrapOptions,
} from "../optionDefinitions";
import {
  checkLinkageSatisfiability,
  RUN_BLOCK_CONSEQUENCE,
} from "./linkagePreflight";
import { warnOnValueConstraints } from "./valueConstraintWarnings";
import {
  runProtocol,
  type AuthPersist,
  type ProtocolConnectionConfig,
  type SigningPersist,
} from "../protocol";
import { preflightRun } from "../run/prepare";
import type { SigningConfig } from "@alcove/core";

export function builder(cmd: Argv): Argv {
  return addSweepOptions(
    addCommonBootstrapOptions(
      addCsvDelimiterOption(
        declarePositionals(cmd, {
          command: "exchange",
          usage: "[options] INPUT_FILE [OUTPUT_FOLDER]",
          required: ["input"],
          optional: ["output"],
        }),
      )
        .usage(
          "Usage: $0 exchange [options] INPUT_FILE [OUTPUT_FOLDER]\n\n" +
            "Run a recurring exchange from alcove.yaml and the shared secret in\n" +
            "the key file, both written by invite, accept, or a quick exchange\n" +
            "run with --save. Each run replaces the secret the key file holds.",
        )
        .positional("input", {
          type: "string",
          describe: "CSV to link; use `-` to read from stdin",
          demandOption: true,
        })
        .positional("output", {
          type: "string",
          describe:
            "folder for the run's files, created if missing: a new " +
            "alcove-results-<time>.csv each run, beside the record, keys, and " +
            "receipt stamped with the same time. Without it the result goes " +
            "to stdout and the other files to the working directory",
        })
        .option("include-matching-key", INCLUDE_MATCHING_KEY_OPTION),
      // exchange reads a config and has no URL, so the config/key files are read
      // (not written) and the server-* / peer-id overrides apply to the config.
      {
        "config-file": EXCHANGE_CONFIG_FILE_DESCRIPTION,
        "key-file": SHARED_KEY_FILE_DESCRIPTION,
        "server-port":
          "server port; overrides connection.server.port in config",
        "server-username":
          "server username; overrides connection.server.username in config",
        "server-password":
          "server password; use @path to read from file; overrides " +
          "connection.server.password in config",
        "server-private-key":
          "SSH private key; use @path to read from file; overrides " +
          "connection.server.privateKey in config",
        "server-private-key-passphrase":
          "passphrase for an encrypted SSH private key; use @path to read from " +
          "file; overrides connection.server.privateKeyPassphrase in config",
        "server-keyboard-interactive":
          "answer the server's keyboard-interactive prompts with the password, " +
          "overriding connection.server.keyboard_interactive in config; requires " +
          "a password. Enable for a server that rejects the direct password " +
          "method but accepts the same password over keyboard-interactive",
        "server-host-key-fingerprint":
          "pre-pin the server's SSH host-key fingerprint (OpenSSH SHA256 " +
          "format; use @path to read from file), overriding " +
          "connection.server.host_key_fingerprint in config. Lets an " +
          "unattended run connect without the interactive trust prompt; a " +
          "server presenting a different key still fails closed",
        "peer-id":
          "identifier for this party; appears in filenames and logs. " +
          "%Y %m %d %H %M %S (UTC), %K (16 random hex characters) and %% " +
          "are filled in for each run. Overrides connection.options.peer_id " +
          "in config. Requires timestamp_in_filename: true. Both parties " +
          "must use distinct ids",
        "outbound-path":
          "set the outbound (self-written) directory, overriding " +
          "connection.outbound_path in the config; the config supplies the " +
          "inbound (peer-written) directory - its single path, or an " +
          "already-configured inbound_path. Requires retain mode; the two " +
          "directories must differ",
      },
    ),
  ).option("invitation", {
    type: "string",
    describe:
      "provision the key file from an invitation, the same one `alcove " +
      'accept` takes (use @path, as in `--invitation "@invitation.txt"`, to ' +
      "keep it out of shell history). For the party that composed the " +
      "exchange in the web app and downloaded a config that has no secret: " +
      "this completes local provisioning from the invitation and runs the " +
      "exchange in one command. The code is decoded and validated (checksum, " +
      "schema) before anything is written, and a malformed code fails with " +
      "nothing written; so does an expired one where no key is stored yet. " +
      "Where the key store already holds the key this invitation provided, " +
      "the run uses it rather than writing it again; any other stored key is " +
      "refused",
  });
}

// The common bootstrap options (config/key paths, identity, server-* overrides,
// timeouts, record, log-level, verbosity, the file-sync flags) plus the
// exchange-specific positionals and CLI-only sweep controls. record/logLevel/
// verbosity come from CommonBootstrapOptions.
export interface ExchangeArgs extends CommonBootstrapOptions {
  input: string;
  output?: string;
  // The field delimiter this run reads its input by and writes its result
  // with, from --csv-delimiter. Not among ExchangeConfigOptions, so it never
  // reaches loadConfig; the handler layers it over the configuration's own
  // csv_delimiter.
  csvDelimiter?: string;
  // CLI-only sweep controls (see protocol.FileSyncRuntimeOptions). Not among
  // ExchangeConfigOptions, so they never reach loadConfig / the config schema.
  sweepExchangeFiles: boolean;
  forceRetainSweep: boolean;
  // The invitation code the key file is decoded from. Not among
  // ExchangeConfigOptions, so it never reaches loadConfig; the handler decodes
  // it ahead of the config load and passes loadConfig the decoded key.
  invitation?: string;
  // Whether the result names the linkage key each pair matched on, or
  // undefined when neither --include-matching-key nor its --no- form is
  // given. Not among ExchangeConfigOptions: the handler layers it over the
  // configuration's own include_matching_key.
  includeMatchingKey?: boolean;
}

/** @internal exported for testing */
export function parseArgs(argv: Arguments): ExchangeArgs {
  // Graded ahead of every flag whose parse opens a file -- the @-file host-key
  // fingerprint parseCommonBootstrapArgs resolves, and the @-file credential
  // references below -- so a value either one refuses ends the run at usage
  // with no file read for a run that cannot start.
  const csvDelimiter = csvDelimiterFlag(argv);
  // Kept verbatim: unlike the server-* credential flags below, the invitation is
  // NOT @-resolved here. Its @-file form is read at decode time by
  // readInvitation (via keyFileFromInvitation), so the
  // code stays out of process argv even when supplied as `"@code.txt"`.
  const invitation = singleValue(argv, "invitation") as string | undefined;
  // Parse the common options through the shared parser (the same singleValue
  // repeat-rejection and log-level validation invite/accept use), then layer the
  // exchange-specific handling on top.
  const common = parseCommonBootstrapArgs(argv);
  return {
    ...common,
    // exchange resolves any @path credential ref here at parse time, unlike the
    // persistence commands (--save, invite/accept), which defer resolution to
    // preserve the reference in a saved config; exchange only reads a config, so
    // there is nothing to preserve.
    serverPassword: resolveOptionalAtSignRef(
      common.serverPassword,
      "--server-password",
    ),
    serverPrivateKey: resolveOptionalAtSignRef(
      common.serverPrivateKey,
      "--server-private-key",
    ),
    // Resolved here for the same reason as the sibling credentials above: the
    // override is layered on after resolveExchangeSpecRefs, so a @path passphrase
    // would otherwise reach the live connection unresolved.
    serverPrivateKeyPassphrase: resolveOptionalAtSignRef(
      common.serverPrivateKeyPassphrase,
      "--server-private-key-passphrase",
    ),
    serverProvision: common.serverProvisionRead,
    csvDelimiter,
    // exchange-specific positionals; not repeatable flags, so they stay plain.
    input: expandTilde(argv["input"] as string),
    output: expandTilde(argv["output"] as string | undefined),
    // CLI-only, never persisted: resolve to a definite boolean here since there
    // is no config layer to merge with (unlike the file-sync flags above).
    sweepExchangeFiles:
      (argv["sweep-exchange-files"] as boolean | undefined) ?? false,
    forceRetainSweep:
      (argv["force-retain-sweep"] as boolean | undefined) ?? false,
    invitation,
    includeMatchingKey: argv["include-matching-key"] as boolean | undefined,
  };
}

/**
 * Refuse `--include-matching-key` on terms that give this party no round to
 * name: a `single-pass` sender is handed the resolved table and counts no
 * rounds, and a count-only (`psi-c`) run or one whose own terms expect no
 * output writes no result. Refused for `single-pass` whichever role the run
 * resolves, since the role is decided at the terms exchange, after this check.
 *
 * @internal exported for testing
 */
export function assertMatchingKeyAvailable(
  includeMatchingKey: boolean,
  linkageTerms: ExchangeDataSpec["linkageTerms"],
): void {
  if (!includeMatchingKey || linkageTerms === undefined) return;
  const reason = matchingKeyUnavailableReason(linkageTerms);
  if (reason !== undefined)
    throw new UsageError(MATCHING_KEY_FLAG_REFUSALS[reason]);
}

// The configuration's include_matching_key is refused for the same reasons
// where the config is parsed (MATCHING_KEY_CONFIG_REFUSALS in core).
const MATCHING_KEY_FLAG_REFUSALS: Record<MatchingKeyUnavailableReason, string> =
  {
    "count-only":
      "--include-matching-key is set on a count-only (psi-c) exchange, which " +
      "writes no result file. Remove --include-matching-key.",
    "single-pass":
      "--include-matching-key is set on a single-pass exchange, where the " +
      "party that sends its records first is not told which key matched. " +
      "Remove --include-matching-key, or agree on the cascade linkage " +
      "strategy with your partner.",
    "no-output":
      "--include-matching-key is set, but by your linkage terms you receive " +
      "no result, so this exchange writes no result file for you. Remove " +
      "--include-matching-key.",
  };

/**
 * Divisor applied to `token_max_age_days` to derive the "expiring soon" warning
 * threshold (days remaining): the advisory fires once a token is within
 * `token_max_age_days / EXPIRY_WARN_THRESHOLD_DIVISOR` days of its expiry. Named
 * so the policy can be tuned in one place.
 */
export const EXPIRY_WARN_THRESHOLD_DIVISOR = 3;

/**
 * The "expiring soon" warning threshold in days for a given max-age policy, or
 * `undefined` when no policy is in force. Without a policy there is nothing to
 * measure "soon" against, so {@link checkKeyFileExpiry} never reports
 * "expiring-soon" and the advisory is suppressed.
 *
 * @internal exported for testing
 */
export function warnThresholdDaysForPolicy(
  tokenMaxAgeDays: number | undefined,
): number | undefined {
  if (tokenMaxAgeDays === undefined) return undefined;
  return tokenMaxAgeDays / EXPIRY_WARN_THRESHOLD_DIVISOR;
}

/**
 * Whether to emit the "token expiring soon" advisory, given the token's expiry
 * status at load time (`before`) and after the exchange attempt (`after`).
 *
 * Warn only when the token was expiring soon at load AND the exchange did not
 * refresh it: a successful rotation under a max-age policy stamps a fresh
 * `expires` farther out than the warning threshold, so `after` is "ok" and the
 * advisory would contradict the "retry without re-inviting" guidance; a failed or
 * absent rotation leaves the token unchanged (still "expiring-soon", or "expired"
 * if time elapsed), so the operator is told.
 *
 * @internal exported for testing
 */
export function shouldWarnTokenExpiring(
  before: KeyFileExpiryStatus,
  after: KeyFileExpiryStatus,
): boolean {
  return before === "expiring-soon" && after !== "ok";
}

/**
 * Build the token-expiry advisory message to emit after an exchange, or
 * `undefined` to stay silent. Call only when the exchange attempt has finished
 * (success or failure).
 *
 * `now` is the CURRENT time -- later than the load-time `now` that
 * produced `expiryBefore`, so the re-check reflects time that elapsed during the
 * exchange and can catch a token that lapsed mid-run; `warnThresholdDays` is the
 * same value used at load.
 *
 * Re-reads the (possibly rotated) key file to decide: a successful rotation under
 * a max-age policy stamped a fresh `expires` farther out, so the token is no
 * longer expiring soon and the advisory would mislead. The message reports the
 * on-disk expiry, not the value loaded before the exchange, and distinguishes a
 * token that merely nears expiry from one that has already lapsed (which is
 * directed straight to re-invitation). If the key file is absent on the re-read
 * (deleted between rotation and now), the post-exchange state cannot be
 * confirmed, so this stays silent rather than assert a cause. A genuine
 * read/parse failure (the file existed and validated at load but became
 * unreadable or corrupt during the exchange) is not swallowed here; it propagates
 * to the caller, which decides how to treat it. The advisory is best-effort, so
 * the handler logs such a failure at debug and continues rather than reporting it
 * as the exchange's outcome. The re-read suppresses the over-permissive-file
 * warning already emitted at load.
 *
 * @throws if the key file exists but cannot be read or parsed on the re-read; the
 *         sole caller (the exchange handler) catches this and logs it at debug.
 * @internal exported for testing
 */
export function tokenExpiringAdvisory(
  expiryBefore: KeyFileExpiryStatus,
  keyFilePath: string,
  now: number,
  warnThresholdDays: number | undefined,
  reload: () => KeyFile | undefined = () =>
    loadKeyFile(keyFilePath, { warnOnPermissive: false }),
): string | undefined {
  if (expiryBefore !== "expiring-soon") return undefined;
  // loadKeyFile returns undefined only for ENOENT (file gone); any other failure
  // (EACCES, malformed JSON) throws and is left to propagate to the caller rather
  // than being silently swallowed.
  const reloaded = reload();
  if (reloaded === undefined) return undefined;
  const expiryAfter = checkKeyFileExpiry(reloaded, now, { warnThresholdDays });
  if (!shouldWarnTokenExpiring(expiryBefore, expiryAfter)) return undefined;
  // shouldWarnTokenExpiring is true only when expiryAfter is "expiring-soon" or
  // "expired", both of which require `expires` to be set; the fallback keeps the
  // message a definite string for the type checker.
  const expiresShown = reloaded.expires ?? "(unknown)";
  if (expiryAfter === "expired")
    // The token lapsed during the exchange and was not refreshed. "Run before it
    // expires" would be wrong (it already has), so direct straight to re-invite,
    // matching the load-time hard-stop guidance.
    return (
      `the shared secret in ${keyFilePath} expired at ${expiresShown} during ` +
      "this exchange and was not refreshed. Ask your partner for a new " +
      "invitation, or create one with 'alcove invite' and have your " +
      "partner accept it."
    );
  return (
    `the shared secret in ${keyFilePath} is expiring soon (expires ` +
    `${expiresShown}) and was not refreshed by this exchange. Run a successful ` +
    "exchange before it expires; after that, you need a new invitation."
  );
}

/** The input file's rows as {@link loadInputRows} reads them. */
export type InputRows = Awaited<ReturnType<typeof loadInputRows>>;

/**
 * `logFile` is the operator's `--log-file`, so the log keeps a copy of the
 * disclosure display printed on the prompt stream. `inputRows` is `input`
 * already read, which is then not read again. With `disclosureShown` the
 * caller displayed the disclosure itself, so it is not displayed again.
 *
 * @internal exported for testing
 */
export async function prepareDataset(
  exchangeDataSpec: ExchangeDataSpec,
  identity: string | undefined,
  input: string,
  logFile: string | undefined,
  connection: ProtocolConnectionConfig,
  csvDelimiter?: string,
  allowMemoryShortfall = false,
  inputRows?: InputRows,
  disclosureShown = false,
): Promise<PreparedExchange> {
  const log = getLogger("exchange");

  const { rawRows, columns, sanitizedColumnPositions } =
    inputRows ??
    (await loadInputRows(input, {
      allowStdin: true,
      csvDelimiter,
      allowMemoryShortfall,
    }));

  // Resolve the metadata this run transmits, carrying the positions this read
  // removed direction characters from: a header the removal emptied is refused
  // here, naming the removal rather than the header-row causes, and ahead of the
  // linkage grading below, whose own resolution is handed a column list and so
  // states those causes. Resolved through the same resolveExchangeInputs call
  // prepareForExchange itself uses, so what is displayed below is what the run
  // would transmit.
  const resolved = resolveExchangeInputs(
    exchangeDataSpec,
    identity,
    columns,
    sanitizedColumnPositions,
  );

  // Pre-flight this run's CSV against the committed linkage terms before any
  // exchange work -- the same satisfiability gate accept applies, in
  // configuration-specific wording, ahead of the refusal prepareForExchange
  // raises from the same core verdict below. Guards a recurring run whose CSV
  // has drifted from the terms the configuration committed to. Gated on
  // explicit linkageTerms only; the config's standardization and metadata are
  // passed so the verdict matches what prepareForExchange grades.
  if (exchangeDataSpec.linkageTerms !== undefined)
    checkLinkageSatisfiability(
      columns,
      exchangeDataSpec.linkageTerms,
      {
        source: "configuration",
        blockConsequence: RUN_BLOCK_CONSEQUENCE,
        blockRemedy:
          "or re-establish the exchange with linkage terms the CSV satisfies.",
        termsStanding: "agreed",
      },
      exchangeDataSpec.standardization,
      exchangeDataSpec.metadata,
    );

  if (!disclosureShown)
    displayExchangeDisclosure({
      metadata: resolved.metadata,
      inputColumns: columns,
      linkageTerms: resolved.linkageTerms,
      standardization: exchangeDataSpec.standardization,
      connection,
      logFile,
      log,
      unattended: !stdinAnswersPrompts(input),
    });

  const prepared = prepareForExchange(
    exchangeDataSpec,
    identity,
    rawRows,
    columns,
    sanitizedColumnPositions,
  );
  warnOnValueConstraints(prepared, log);
  // The terms-side enforcement of an acceptance: the `deduplicate`
  // the invitation declared for the inviting party's own side, written by the
  // accept paths into the config this run loads. Restored so the partner's
  // presented value is held to it at the terms exchange, before any key or
  // payload moves (assertPresentedDeduplicateMatchesInvitation). No fallback and
  // no derivation: this party's own linkage_terms.deduplicate is its OWN side,
  // so reading the binding off it would refuse the legitimate differing pair.
  // An absent field -- an exchange authored from two parties' own documents --
  // binds nothing.
  if (exchangeDataSpec.expectedPartnerDeduplicate !== undefined)
    prepared.expectedPartnerDeduplicate =
      exchangeDataSpec.expectedPartnerDeduplicate;
  return prepared;
}

/**
 * What a `certificate`-mode config that names no signing identity is told,
 * before it connects.
 *
 * Fixed prose over this party's own config: names no partner-authored content
 * and no path of its own beyond the illustrative example, under a mount of the
 * identity's own -- the shape docs/DEPLOYMENT.md gives it, kept clear of the
 * read-write mount the rotating key file needs. Names both spellings the
 * operator writes the path in, and the mode that makes the run legal without
 * one.
 */
const SIGNING_IDENTITY_FILE_UNSET_REFUSAL =
  "this exchange signs receipts (signing.mode: certificate) but names no " +
  "signing identity. Set signing.identity_file to the path where the " +
  "identity lives - a mount of its own is the usual home, for example " +
  "/run/signing/alcove-signing-identity.json - and create the file there " +
  "with 'alcove fingerprint --identity-file " +
  "/run/signing/alcove-signing-identity.json'. The run reads it and writes " +
  "nothing to it, so a read-only mount is enough. If you lost the file a " +
  "partner pinned, they must trust your new fingerprint on their side, from " +
  "their refusal of it. Or set signing.mode to " +
  '"none" to run unsigned.';

/**
 * The identity file a `certificate`-mode signing block names, as written,
 * refusing the block that names none.
 *
 * @throws {OperatorConfigError} when `identityFile` is absent.
 */
export function namedSigningIdentityFile(
  identityFile: string | undefined,
): string {
  if (identityFile === undefined)
    throw new OperatorConfigError(SIGNING_IDENTITY_FILE_UNSET_REFUSAL);
  return identityFile;
}

/**
 * The tilde-expanded path a `certificate`-mode signing block names, refusing the
 * block that names none.
 *
 * @throws {OperatorConfigError} when `identityFile` is absent.
 */
function certificateModeIdentityPath(identityFile: string | undefined): string {
  return expandTilde(namedSigningIdentityFile(identityFile));
}

/**
 * Refuse a `certificate`-mode signing block that names no identity file, from
 * the parsed configuration alone -- no disk read, no prompt, no connection.
 *
 * The exchange handler runs this as a pre-flight, ahead of both the dataset
 * preparation and the first-use host-key step whose probe opens a transport to
 * the server and whose accepted pin is written into the operator's
 * `alcove.yaml`. A run this refuses could never have finished, so none of that
 * should have happened on its way to being told so.
 * {@link resolveSigningPersist} raises the same refusal where it loads the
 * identity, which is where a caller outside the handler meets it.
 *
 * A no-op for every other mode and for a config with no `signing` block: neither
 * signs, so neither needs an identity.
 *
 * @throws {OperatorConfigError} when `mode: certificate` is set and
 *   `signing.identity_file` names no path (exit 64).
 */
function assertSigningIdentityNamed(signing: SigningConfig | undefined): void {
  if (signing?.mode !== "certificate") return;
  certificateModeIdentityPath(signing.identityFile);
}

/**
 * Resolve the signed-receipt inputs from the exchange config's `signing` block,
 * loading this party's signing identity from disk. Resolves `null` (skip the
 * signing step, leaving the unsigned-record path unchanged) unless the block sets
 * `mode: certificate` -- the only mode this step supports; `none` and
 * `session-derived` are no-ops here. A `certificate`-mode block with no readable
 * identity file is a usage error (exit 64, via
 * {@link loadCertificateModeIdentity}), the same classification a malformed key
 * file gets: an operator who asked for signed
 * receipts but has no identity should be told, not silently given an unsigned
 * exchange.
 *
 * The identity-file path is the config's `signing.identity_file` (tilde-expanded
 * at use, as `alcove fingerprint` does) and nothing else: the signing identity
 * is a credential, so where it lives is the operator's custody decision and no
 * location is resolved on their behalf. A `certificate`-mode block that names
 * none is refused here as well, in the one wording
 * {@link assertSigningIdentityNamed} uses -- an {@link OperatorConfigError}
 * joining the pre-flight family that refuses an unnamed local party and a
 * first contact whose configuration cannot take the pin it would adopt, and
 * the same exit 64. The exchange handler raises it earlier
 * still, from the parsed configuration alone, so an operator never reaches this
 * point by way of a prompt or a connection the refusal makes pointless.
 *
 * The pinned partner fingerprint is passed through verbatim, and this resolver
 * states no rule about its absence: a block with no pin is a first
 * authenticated contact, which adopts the certificate the partner presents at
 * the terms exchange and records its fingerprint into `configPath` -- the
 * configuration file this exchange was given, and the only file that pin is
 * ever written into.
 *
 * `termsIdentity` is this run's `linkage_terms.identity` -- the identity the
 * partner verifies the loaded certificate against -- and a certificate bound to
 * anything else makes the run unfinishable, so it is refused here (see
 * {@link loadCertificateModeIdentity}). Pass it on every call: a load that
 * skipped the check would leave the divergence to the exchange layer's own
 * refusal at the terms exchange, which spares this party's data but not the
 * connection, the credentials it presents, or the terms it puts on the wire.
 *
 * `identityFileAsWritten` is the path as the configuration file writes it,
 * which a refusal names beside the absolute path read.
 *
 * @throws {UsageError} when `mode: certificate` is set but no signing identity
 *   exists at the named path, or the file is malformed/unreadable.
 * @throws {OperatorConfigError} when `mode: certificate` is set and
 *   `signing.identity_file` names no path, or the loaded certificate is bound to
 *   an identity other than `termsIdentity`.
 */
export async function resolveSigningPersist(
  signing: SigningConfig | undefined,
  termsIdentity: string | undefined,
  configPath: string,
  identityFileAsWritten?: string,
): Promise<SigningPersist | null> {
  if (signing === undefined || signing.mode !== "certificate") return null;
  const identityPath = certificateModeIdentityPath(signing.identityFile);
  const identity = await loadCertificateModeIdentity(
    identityPath,
    termsIdentity,
    identityFileAsWritten,
  );
  return {
    signer: await signingKeyHandleFromIdentity(identity),
    identityFilePath: identityPath,
    partnerFingerprint: signing.partnerFingerprint,
    partnerFingerprintConfirmed: partnerPinConfirmed(signing),
    configPath,
  };
}

const EXCHANGE_INVITATION_PROVISIONING_COMMAND: OfflineProvisioningCommand = {
  writingFor: "this run",
  rerun: "run the same command again",
};

export async function handler(argv: Arguments): Promise<void> {
  // parseArgs resolves the log level and reads every option, so it runs before
  // the logger exists. parseOrExit reports its usage errors -- a repeated
  // single-value flag or an unrecognized log-level -- on stderr and exits 64,
  // and lets any other (unexpected) failure propagate to the top-level handler.
  const parsed = parseOrExit(() => parseArgs(argv));
  const { logLevel, logFile, eventStream, invitation } = parsed;

  const {
    log,
    writePlainLine,
    close: closeLogging,
  } = parseOrExit(() =>
    configureLogging({ logLevel, logFile, name: "exchange" }),
  );

  try {
    await runOrExit(log, async () => {
      // Opened first, so every refusal after the argument parse -- the
      // configuration load among them -- ends the stream with its terminal
      // event (docs/spec/CLI_EVENTS.md, Terminal-event guarantees).
      const openedEventStream = openEventStream(eventStream);
      assertRetainSweepGuard(
        parsed.sweepExchangeFiles,
        parsed.forceRetainSweep,
      );
      warnIfCommandLineHoldsLiteralCredential(
        commandLineLiteralCredentials(
          argv,
          undefined,
          BOOTSTRAP_CREDENTIAL_FLAGS,
          { value: invitation, flag: "--invitation" },
        ),
        log,
      );
      await runExchangeFromConfiguration(parsed, {
        log,
        writePlainLine,
        eventStream: openedEventStream,
      });
    });
  } finally {
    closeLogging();
  }
}

/** What {@link runExchangeFromConfiguration} takes beyond the run's options. */
export interface ConfiguredExchangeContext {
  log: ReturnType<typeof getLogger>;
  writePlainLine: (line: string) => void;
  /** The machine-interface stream, opened by the caller. */
  eventStream: EventStreamEmitter | undefined;
  /** The name the run's own log lines go under; `exchange` where absent. */
  loggerName?: string;
  /** `args.input` already read, where the caller read it, so a `-` input is
   * not read twice. */
  inputRows?: InputRows;
  /** The caller has already reported a `--csv-delimiter` that differs from
   * the configuration's `csv_delimiter`, so this run does not repeat it. */
  csvDelimiterOverrideReported?: boolean;
  /** The caller has already reported the connection flags and shown the
   * retain-mode, disclosure and write-without-renaming notices for the
   * connection this run uses, so this run does not repeat them. */
  noticesShownBeforeRun?: boolean;
}

/**
 * Run the exchange the configuration and key `args` name, as `alcove
 * exchange` does, throwing its failure for the caller's boundary to report.
 */
export async function runExchangeFromConfiguration(
  args: ExchangeArgs,
  context: ConfiguredExchangeContext,
): Promise<void> {
  const {
    input,
    output,
    csvDelimiter: csvDelimiterArg,
    logLevel: _logLevel,
    logFile,
    verbosity,
    sweepExchangeFiles,
    forceRetainSweep,
    eventStream: _eventStream,
    allowMemoryShortfall,
    invitation,
    includeMatchingKey,
    ...options
  } = args;
  const { log, writePlainLine, eventStream: openedEventStream } = context;
  const loggerName = context.loggerName ?? "exchange";
  // The party that composed the exchange in the web app has a config with
  // no secret, so --invitation supplies it: the code is decoded here and the
  // run uses the decoded key from memory, written only once every local
  // refusal below has passed. A store already holding the key this
  // invitation provided runs as a run without --invitation does. A
  // configuration naming a key_store keeps the key there, and the key file
  // at --key-file is not read.
  const keyStore = await openExchangeKeyStore(options);
  let invitedKeyFile: KeyFile | undefined;
  let invitedToken: InvitationToken | undefined;
  if (invitation !== undefined) {
    const provisioning = await keyFileFromInvitation(invitation, keyStore);
    if (provisioning.kind === "write") {
      invitedKeyFile = provisioning.keyFile;
      invitedToken = provisioning.token;
    } else log.info(storedInvitationKeyNotice(keyStore));
  }

  const {
    connection,
    authentication: loadedAuthentication,
    identityFileAsWritten,
    ...exchangeDataSpec
  } = loadConfig(options, invitedKeyFile, keyStore, {
    flagsReported: context.noticesShownBeforeRun,
  });

  // The registration signs with authentication.sharedSecret, the secret
  // loaded before the run: the rotation rewrites the key file, not this object.
  const relayRegistrar = relayRegistrarForRun(connection);
  const authentication: AuthPersist =
    relayRegistrar === undefined
      ? loadedAuthentication
      : { ...loadedAuthentication, relayRegistrationFollows: true };
  const relayMaxAgeDays = authentication.tokenMaxAgeDays ?? null;
  let relayRegistrationAttempted = false;
  const registerRotatedKey = async (): Promise<boolean> => {
    if (relayRegistrar === undefined || relayRegistrationAttempted)
      return false;
    relayRegistrationAttempted = true;
    let result: RotatedRelayKeyResult;
    try {
      result = await registerRotatedRelayKey({
        registrar: relayRegistrar,
        preRotationSecret: authentication.sharedSecret,
        keyStore,
        maxAgeDays: relayMaxAgeDays,
      });
    } catch (err) {
      result = {
        kind: "failed",
        error: new Error(
          "the relay key derived from the rotated shared secret could not " +
            `be registered at ${relayRegistrarLabel(relayRegistrar)}; the ` +
            "next run retries the registration before it dials",
          { cause: err },
        ),
      };
    }
    return logRotatedRelayKey(result, relayRegistrar, log);
  };

  // The field delimiter this run reads and writes by: --csv-delimiter for
  // this one run, else the configuration's own csv_delimiter, else none --
  // which reads and writes commas. Both values came through the same
  // accepted-value rule, so neither can be a character the reader and the
  // writer would disagree on.
  const csvDelimiter = csvDelimiterForRun({
    configured: exchangeDataSpec.csvDelimiter,
    supplied: csvDelimiterArg,
    configPath: options.configFile,
    report: (message) => {
      if (context.csvDelimiterOverrideReported !== true) log.info(message);
    },
  });

  // A certificate-mode run naming no signing identity is unrunnable from the
  // parsed configuration alone, so it is refused here: ahead of the dataset
  // preparation, and ahead of the first-use host-key step that opens a probe
  // transport to the server and writes an accepted pin into alcove.yaml.
  // Neither should happen on the way to telling an operator the run could
  // never have finished.

  // Beside it, the first contact whose configuration file cannot take the pin
  // it would record: same inputs, same exit code.
  assertSigningIdentityNamed(exchangeDataSpec.signing);
  // Where the invitation states a signing fingerprint, this check and the
  // invitation's own checks run after the input is prepared and the signing
  // identity loaded, which tells whose fingerprint it is: still before the
  // first network contact and the key write.
  if (invitedToken?.inviterSigningFingerprint === undefined)
    assertPartnerFingerprintRecordable(
      exchangeDataSpec.signing,
      options.configFile,
    );
  // And a value this run may write into the configuration once it has
  // made contact, where the file reaches it through a YAML anchor, alias,
  // or merge key that the write would refuse.
  assertRunConfigWritesUnanchored(
    options.configFile,
    exchangeRunConfigWrites({
      connection,
      signing: exchangeDataSpec.signing,
      linkageTerms: exchangeDataSpec.linkageTerms,
      acceptanceRecordWritten: false,
    }),
  );
  // The configuration's include_matching_key was graded at its parse, so
  // only a flag that turns the column on is graded here.
  assertMatchingKeyAvailable(
    includeMatchingKey === true,
    exchangeDataSpec.linkageTerms,
  );

  // Token expiry advisory baseline: was the token expiring soon at load time?
  // This recheck uses a fresh clock just after loadConfig's hard stop, so in the
  // (sub-millisecond) gap a token can tip from "expiring-soon" to "expired". That
  // is handled, not guaranteed away: the advisory below is keyed on
  // "expiring-soon" and self-skips on "expired", and runProtocol's pre-handshake
  // assertSharedSecretReadyForHandshake aborts an expired token with the re-invite
  // message before any handshake. The threshold comes from the max-age policy;
  // without a policy it is undefined and the status is "ok" (never
  // "expiring-soon"). Re-evaluated after the exchange to decide whether to warn
  // (see shouldWarnTokenExpiring).
  const warnThresholdDays = warnThresholdDaysForPolicy(
    authentication.tokenMaxAgeDays,
  );
  const expiryBefore = checkKeyFileExpiry(
    {
      sharedSecret: authentication.sharedSecret,
      expires: authentication.expires,
    },
    Date.now(),
    { warnThresholdDays },
  );

  if (context.noticesShownBeforeRun !== true)
    announceRetainMode(connection, log);

  // termsIdentity is the identity this run PUTS IN THE AGREED TERMS, which is
  // what a partner verifies a signed receipt's certificate against. It comes
  // from --identity, else the loaded configuration's linkage_terms.identity,
  // and is absent when neither names this party: the terms then hold no
  // identity at all rather than a label the operator never chose. A blank flag
  // value is what a scripted `--identity "$ORG"` sends with ORG unset, so it
  // is treated as absent and leaves the configuration's own label standing.
  let termsIdentity: string | undefined;
  const flagIdentity = optionalIdentity(options.identity);
  if (flagIdentity !== undefined) {
    termsIdentity = flagIdentity;
    if (exchangeDataSpec.linkageTerms)
      exchangeDataSpec.linkageTerms = {
        ...exchangeDataSpec.linkageTerms,
        identity: flagIdentity,
      };
  } else {
    termsIdentity = exchangeDataSpec.linkageTerms?.identity;
  }
  assertNoConfigPlaceholder({
    value: exchangeDataSpec,
    path: [],
    configFile: options.configFile,
    remedyFor: (field) =>
      field === "linkage_terms.identity"
        ? "Replace it with your name, organization, and " +
          "contact, or pass --identity, before running the exchange."
        : undefined,
  });

  const prepared = await prepareDataset(
    exchangeDataSpec,
    termsIdentity,
    input,
    logFile,
    connection,
    csvDelimiter,
    allowMemoryShortfall === true,
    context.inputRows,
    context.noticesShownBeforeRun === true,
  );
  if (includeMatchingKey !== undefined)
    prepared.includeMatchingKey = includeMatchingKey;

  // Load the signing identity from the path the pre-flight above established
  // the config names, before any credential, terms, or data are sent: a path
  // holding no identity file fails here (exit 64) rather than after the
  // handshake, and an identity bound to something other than this run's terms
  // identity is refused while the run can still be stopped rather than after
  // it has sent this party's data toward receipts the partner rejects. `null`
  // when signing is not configured for certificate mode, which leaves the
  // exchange unsigned.
  let signing: SigningPersist | null = await resolveSigningPersist(
    exchangeDataSpec.signing,
    termsIdentity,
    options.configFile,
    identityFileAsWritten,
  );

  // The run that writes the key an invitation provides checks the invitation
  // against the configuration, and holds this run to the partner's
  // fingerprint it states from here, written beside the key.
  let invitationPin: string | undefined;
  let seat: InvitationSeat = "unknown";
  if (invitedToken !== undefined) {
    const ownFingerprint = await ownSigningFingerprint(signing?.signer);
    seat = invitationSeat(
      invitedToken.inviterSigningFingerprint,
      ownFingerprint,
      connection.channel === "webrtc" ? connection.role : undefined,
    );
    refuseInvitationTermsMismatch(
      invitedToken,
      exchangeDataSpec,
      seat,
      options.configFile,
    );
    invitationPin = invitationPartnerPin({
      token: invitedToken,
      seat,
      ownFingerprint,
      signing: exchangeDataSpec.signing,
      configPath: options.configFile,
      report: (notice) => log.warn(notice),
    });
    if (invitationPin !== undefined && signing !== null)
      signing = {
        ...signing,
        partnerFingerprint: invitationPin,
        partnerFingerprintConfirmed: false,
      };
  }
  if (signing !== null)
    signing = {
      ...signing,
      acceptingSide: runsAcceptingSide(
        {
          connection,
          expectedPartnerDeduplicate:
            exchangeDataSpec.expectedPartnerDeduplicate,
        },
        seat,
      ),
    };

  // The config is already on disk and exchange does not re-write it, so a
  // first-use host-key pin is written in place.
  const hostKeyPersistence = {
    mode: "write-now",
    configPath: options.configFile,
  } as const;

  // Every refusal above and here is decided from local inputs alone, so all
  // of them come before the wake call and the host-key probe, the run's
  // first network contact: runProtocol's own local checks (the shared
  // secret, the key-file path, the memory the round needs, the first
  // round's size, and the webrtc rendezvous), which runProtocol runs again,
  // then an unpinned SFTP host on a non-interactive run.
  const {
    signingWithoutRecordWarned,
    undeclaredColumnsWarned,
    memoryBudgetReported,
  } = await preflightRun({
    connection,
    auth: authentication,
    prepared,
    output,
    signing,
    writeRecord: options.record,
    verbosity,
    loggerName,
    logFile,
    eventStream: openedEventStream,
    allowMemoryShortfall,
  });
  assertHostKeyTrustCanBeEstablished(connection, hostKeyPersistence);

  // The wake call's own refusal is checked here, not where it is made, so a
  // run it refuses leaves no key file behind.
  if (invitedKeyFile !== undefined) {
    assertWakeCallFormable(connection);
    if (invitationPin !== undefined) {
      const pin = invitationPin;
      const refresh = refuseLocalWriteFault(
        EXCHANGE_INVITATION_PROVISIONING_COMMAND,
        {
          what: `your partner's signing fingerprint into ${options.configFile}`,
        },
        () => persistAcceptedPartnerFingerprint(options.configFile, pin),
      );
      const pinNotice = acceptedPinNotice(refresh, pin, options.configFile);
      if (pinNotice !== undefined) log.info(pinNotice);
    }
    try {
      await keyStore.saveInvited(invitedKeyFile);
    } catch (err) {
      if (
        invitationPin !== undefined &&
        err instanceof InvitationKeyRefusalError
      )
        throw invitationKeyRefusalAfterPin(err, options.configFile);
      throw err;
    }
    log.info(invitedKeySavedNotice(keyStore));
  }

  // A rotation an earlier run made that the relay registrar did not confirm
  // is retried here, after every local refusal and before the run's first
  // contact with the partner: a relay that holds a key this run cannot mint
  // under stops the run while the shared secret is still unchanged.
  if (relayRegistrar !== undefined) {
    const pendingSince = (await keyStore.load({ warnOnPermissive: false }))
      ?.relayRegistrationPendingSince;
    if (pendingSince !== undefined) {
      log.info(
        `the ${keyStoreWords(keyStore.kind).noun} records a relay key ` +
          `registration not confirmed since ${pendingSince}; confirming ` +
          `it with ${relayRegistrarLabel(relayRegistrar)} before dialing`,
      );
      const confirmed = await retryPendingRelayRegistration({
        registrar: relayRegistrar,
        keyStore,
        sharedSecret: authentication.sharedSecret,
        previousSharedSecret: authentication.previousSharedSecret,
        maxAgeDays: relayMaxAgeDays,
      });
      log.info(relayRegistrationNotice(relayRegistrar, confirmed));
    }
  }

  await wakeProvisionedServer(connection, log);

  // Establish SSH host-key trust: on an unpinned sftp config this prompts and
  // pins on first interactive use. It is a no-op for a pinned config or a
  // non-sftp channel, and its non-interactive refusal was made above.
  await establishHostKeyTrust(connection, {
    verbosity,
    loggerName,
    persistence: hostKeyPersistence,
  });

  const interactive = stdinAnswersPrompts(input);
  let exchangeError: unknown;
  try {
    await runProtocol({
      connection,
      auth: authentication,
      prepared,
      output,
      csvDelimiter,
      verbosity,
      loggerName,
      logFile,
      writeRecord: options.record,
      fileSyncRuntime: {
        sweepExchangeFiles,
        forceRetainSweep,
        writeWithoutRenamingNoticeShown: context.noticesShownBeforeRun,
        eventStream: openedEventStream,
        ...(relayRegistrar !== undefined && {
          onRemoteFollowUp: async () => {
            if (await registerRotatedKey())
              reportPersistenceLoss(
                "the relay registrar did not register the relay key " +
                  "derived from the rotated shared secret; the exchange " +
                  "and its results succeeded and must not be re-run, and " +
                  "the error logged beside this notice names the registrar " +
                  "and the next step",
                openedEventStream,
              );
          },
        }),
      },
      signing,
      recordPayloadReceiveFill: (columns) =>
        persistFilledPayloadReceive(options.configFile, columns),
      payloadReceiveFillNotice: (columns) =>
        reportPayloadReceiveFill({
          columns,
          recordedIn: options.configFile,
          unattendedWriter: interactive ? undefined : writePlainLine,
          eventStream: openedEventStream,
          log,
        }),
      onPayloadReceiveFill: payloadReceiveFillConfirmation({
        configPath: options.configFile,
        interactive,
        log,
      }),
      onTermsChange: termsChangeHandler({
        configPath: options.configFile,
        keyStore,
        interactive,
        log,
      }),
      signingWithoutRecordWarned,
      undeclaredColumnsWarned,
      allowMemoryShortfall,
      memoryBudgetReported,
      writeOutcomeLine: outcomeLineWriter(log, writePlainLine),
    });
  } catch (err) {
    // Capture rather than exit here so the expiry advisory below can run on the
    // failure path too (the criterion is "expiring soon AND rotation did not
    // refresh the token", which only a failed exchange leaves unsatisfied-by-
    // refresh). The exit follows the advisory.
    exchangeError = err;
  }

  // A run that failed after its key exchange rotated the shared secret still
  // registers the rotated key while the pre-rotation key is in memory; its
  // exit code stays the exchange's own.
  if (exchangeError !== undefined) await registerRotatedKey();

  // Emit the token-expiry advisory when the token was expiring soon at load and
  // the exchange did not refresh it (a successful rotation stamps a fresh,
  // farther-out expires, so the advisory would contradict runProtocol's "retry
  // without re-inviting" guidance). The decision and message are built by
  // tokenExpiringAdvisory, which re-reads the on-disk token.
  let advisory: string | undefined;
  try {
    const storedAfter =
      expiryBefore === "expiring-soon"
        ? await keyStore.load({ warnOnPermissive: false })
        : undefined;
    advisory = tokenExpiringAdvisory(
      expiryBefore,
      keyStore.location,
      Date.now(),
      warnThresholdDays,
      () => storedAfter,
    );
  } catch (err) {
    // The advisory is best-effort. A re-read failure here (the file became
    // unreadable or corrupt during the exchange; the load-time read had already
    // validated it) is non-fatal -- record it at debug rather than let it mask
    // the exchange's own outcome reported below.
    log.debug(
      `could not re-read the ${keyStoreWords(keyStore.kind).noun} for the token-expiry advisory:`,
      sanitizeErrorForDisplay(err),
    );
  }
  if (advisory !== undefined) log.warn(advisory);

  if (exchangeError !== undefined) throw exchangeError;
}

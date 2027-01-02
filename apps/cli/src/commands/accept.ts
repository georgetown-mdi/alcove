import logLibrary from "loglevel";
import type { Argv, Arguments } from "yargs";

import {
  compatibilityMessage,
  quoteTermsValueList,
} from "@alcove/linkage-terms/compatibilityMessage";
import {
  DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
  turnUrlIsAllowed,
  webSocketRelayUrlIsAllowed,
} from "@alcove/connection-settings/connection";
import { CONNECTION_BLOCK_NOTICE } from "@alcove/exchange-file/connectionGuidance";
import { listedSettings } from "@alcove/exchange-file/unusableInvitation";
import { parseUsableExchangeSpec } from "@alcove/exchange-file/unusableSettings";
import { MAX_NAME_LENGTH } from "@alcove/linkage-terms/linkageTermsSchema";
import {
  assertCountOnlyTransmitsNoColumn,
  disclosedColumnNames,
  inferMetadata,
  termsStatingPayloadSendForRequest,
  undeclaredColumnNames,
} from "@alcove/linkage-terms/metadata";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/failure-causes/failureCause";
import { defaultStepsForType } from "@alcove/standardization/builtInStandardization";
import { columnSettingsForInput } from "@alcove/standardization/columnSettings";
import { matchedFieldColumns } from "@alcove/standardization/standardization";
import {
  unusableTransformSteps,
  withoutIgnoredTransformSettings,
} from "@alcove/standardization/unusableSteps";
import { getLogger } from "@alcove/untrusted-text/logger";
import { localTimeText } from "@alcove/failure-causes/localTime";
import {
  messageWithOperatorText,
  operatorSuppliedText,
  operatorUsageError,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import type {
  InvitationRefusalReason,
  ReviewedKeptConfiguration,
} from "@alcove/cli-contract";
import type {
  ConnectionConfig,
  FileDropConnectionConfig,
  ServerProvision,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import type { ExchangeSpec } from "@alcove/exchange-file/exchangeSpec";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import {
  invitationRequiresRetainedFiles,
  withInvitationRetainMode,
  type EndpointDirectories,
} from "@alcove/exchange-file/invitationFileHandling";
import type { KeyStoreConfig } from "@alcove/exchange-file/keyStore";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type {
  ExchangeDataSpec,
  PreparedExchange,
} from "@alcove/exchange/exchange";
import { partnerSignsWhereYouDoNot } from "@alcove/consent/partnerSigns";
import { takeInjectedAuth } from "@alcove/party-files/configAsWritten";
import {
  detectFileConflicts,
  writeFileOwnerOnly,
} from "@alcove/party-files/fileUtils";
import {
  assertPathsSavable,
  settingsUnreadBy,
} from "@alcove/party-files/configFilePaths";
import { errnoClause } from "@alcove/party-files/ownPathError";
import { ownSetting, ownSettingEdit } from "@alcove/party-files/ownSettings";
import {
  persistOwnSettings,
  type SettingEdit,
} from "@alcove/party-files/settingsEdit";
import { shownPath } from "@alcove/party-files/commandLine";
import {
  FOLDER_KEYS,
  quotedFolderName,
  setFoldersCommand,
  type FolderKey,
} from "@alcove/party-files/sharedFolderSettings";

import {
  allowBlankColumnNoEffect,
  refuseAllowedColumnsNotInInput,
} from "../blankColumns";
import {
  acceptedSigningBlock,
  applyConnectionOverrides,
  assertPartnerFingerprintRecordable,
  assertRetainSweepGuard,
  assertRunConfigWritesUnanchored,
  csvDelimiterForRun,
  describeConfigSchemaError,
  exchangeRunConfigWrites,
  invitationRelayWrites,
  partnerPinReplacement,
  persistExpectedPartnerDeduplicate,
  persistAcceptedPartnerFingerprint,
  persistInvitationRelay,
  readConfigDocument,
  reconcileConflictError,
  type AcceptedPinRefresh,
  type InvitationRelayRefresh,
  type PartnerPinReplacement,
  type ReconcileDiff,
} from "../config";
import {
  acceptedPinNotice,
  writeAcceptedPin,
  diffKeptLinkageTerms,
  type AcceptedInvitationTerms,
} from "../acceptedTermsRecords";
import { KeyStoreWriteConflictError, type KeyStore } from "../keyStore";
import {
  addKeyStoreOptions,
  keyStoreFromFlags,
  openEmptyKeyStore,
  refuseKeyStoreFlagsBesideKeptConfig,
  withKeyStoreConfig,
} from "../keyStoreOptions";
import {
  ACCEPT_IDENTITY_QUESTION,
  askIdentityAtPrompt,
  IDENTITY_FLAG_HELP,
  identityFromFlagOrPrompt,
  isUnnamedSuppliedIdentity,
  resolveIdentity,
  resolveKeptConfigurationIdentity,
  suppliedTemplateLead,
} from "../partyIdentity";
import { displayOwnGrouping } from "../exchangeDisclosure";
import { checkDecodedInvitation } from "../invitationChecks";
import {
  invitationRelayChange,
  keptSettingDifferences,
  NEW_EXCHANGE_STEPS,
  openKeptKey,
  outputDifferencesTheRunRefuses,
  partnerDeduplicateDifferenceTheRunRefuses,
  refuseInvitationNotTakenInPlace,
  refuseUsedSecret,
  retainModeSettingsTaken,
  takenKeyContents,
  takenSecretExpires,
  termsDifferencesTheRunRefuses,
  termsTheRunWouldNotTakeError,
  writeKeptConfigurationTake,
  type KeptConfigurationTake,
  type KeptKey,
  type RetainModeSetting,
} from "../keptConfigurationTake";
import {
  invitationRefusedRuns,
  refusedRunsWarnings,
  reviewedRefusedRuns,
  type RefusedRuns,
} from "../refusedRuns";
import { assertNoConnectionPlaceholder } from "../config/exchangeConfig";
import {
  unusedConnectionSettings,
  warnUnusedAuthentication,
  warnUnusedSettings,
} from "../config/unusedSettings";
import {
  assertMatchingKeyAvailable,
  runExchangeFromConfiguration,
} from "./exchange";
import {
  connectionFlagsSet,
  displayFileSyncNotices,
  displayKeptRunNotices,
  exchangeOnlyFlagsSet,
  keptPreparationSpec,
  keptRunFor,
  keptRunWritesInto,
  noExchangeFlagsLine,
  type ExchangeOnlyFlags,
  type KeptRun,
} from "./acceptKeptRun";
import {
  connectionOverKeptServer,
  keptHostKeyDiffersLine,
  keptHostKeyPinOf,
} from "./acceptKeptServer";
import {
  acceptSigningIdentity,
  foundAcceptSigningIdentity,
  keptConfigurationSigning,
  partnerSigningUnknownLine,
  partnerSignsNote,
  refuseKeptSigningKey,
  signingKeyOffer,
  signingKeyOfferPrompt,
  type AcceptSigning,
  type KeptConfigurationSigning,
  type OfferedSigningKey,
} from "./acceptSigning";
import { invitedKeyContents, saveKeyFile, type KeyFile } from "../keyFile";
import { decodeAndValidateInvitation } from "../invitationDecode";
import {
  reviewedRunRelays,
  reviewInvitationOnly,
  type KeptConfigurationReviewer,
} from "../invitationReview";
import {
  consentSurfaceSink,
  displayInvitation,
  KEPT_SETTING_LABEL,
  renderDialedBroker,
  type ConsentSurfaceSink,
  type KeptRunWrites,
} from "../invitationDisplay";
import {
  readConnectionCredentials,
  type ResolvedConnectionCredentials,
} from "../util/atSignRefs";
import { runOrExit } from "../util/exit";
import { openEventStream } from "../eventStream";
import {
  assertNoUnknownOptions,
  csvDelimiterFlag,
  singleValue,
} from "../util/flags";
import {
  declarePositionals,
  positionalAt,
  positionalsBeforeDoubleDash,
  refuseSurplusPositionals,
} from "../util/positionals";
import { configureLogging } from "../util/logging";
import { promptConfirmOrClosed, writePromptLine } from "../util/prompt";
import {
  checkLinkageSatisfiability,
  columnSettingsLeft,
  RUN_BLOCK_CONSEQUENCE,
  type ColumnSettingsLeft,
  type LinkagePreflightMessaging,
} from "./linkagePreflight";
import { namingFileWithoutSentColumns } from "./missingSentColumns";
import {
  assertNoProvisionConflicts,
  assertReusedConfigPresent,
  namingSecret,
  provisionConfigAndStoredKey,
  provisionOfflineCommandFiles,
  refuseLocalWriteFault,
  type OfflineProvisioningCommand,
} from "./provision";
import {
  connectionFromURL,
  isUnreadableServerAddress,
  looksLikeUrl,
  unreadableServerAddressError,
  type RunnableConnectionConfig,
} from "../connectionFromUrl";
import { refuseMissingUrlFolders } from "../connection/missingFolders";
import type { KeptHostKeyPin } from "../failureRemedy";
import {
  dialedBrokerHostAndPort,
  type DialedBrokerHostAndPort,
} from "../connection/webrtc/brokerClient";
import { brokerLocationFromConnection } from "../connection/webrtc/weriftPeer";
import { withWebRTCPeerRole } from "../webrtcPeerRole";
import { diffConnectionAgainstTarget, namesKeptSftpServer } from "../reconcile";
import {
  assertWakeCallFormable,
  startModeProvisionOf,
} from "../serverProvision";
import {
  addCommonBootstrapOptions,
  addAllowBlankColumnOption,
  addCsvDelimiterOption,
  allowBlankColumnFlag,
  addSweepOptions,
  INCLUDE_MATCHING_KEY_OPTION,
  connectionFlagsGiven,
  connectionOverridesFrom,
  parseCommonBootstrapArgs,
  warnConnectionPerPollShortInterval,
  warnLowPollingFrequency,
  warnOptionsOverridesIgnoredOffline,
  warnServerOverridesIgnoredOffline,
  warnUnsupportedFileSyncFlags,
  warnUnusedConnectionFlags,
  type CommonBootstrapOptions,
} from "../optionDefinitions";
import {
  buildDataSpec,
  prepareForOnlineExchange,
  type ResolvedDataSpec,
} from "../dataSpec";
import { loadInputRows } from "../inputRows";
import {
  sendColumnsEdit,
  sendListedColumnsEdit,
  type ConfigurationColumns,
  type RunColumns,
  type SendColumnsEdit,
} from "../unsentColumns";
import {
  applyEndpointSplitDirectories,
  connectionFromEndpoint,
  endpointDirectoriesOf,
  endpointFoldersRefusal,
  endpointFoldersToCompare,
  isFiledropFolderName,
  retainModeFlagsOverridden,
  withEndpointSftpRelay,
  type EndpointSplitMerge,
} from "../invitationEndpoint";
import {
  logOnlineBootstrapOutcome,
  runOnlineBootstrap,
} from "../onlineBootstrap";
import { filedropFolders, preflightOutputFolder } from "../resultFile";
import type { SharedFolderConnection } from "../resultFile";
import {
  assertBootstrapUrlPasswordStorable,
  BOOTSTRAP_CREDENTIAL_FLAGS,
  commandLineLiteralCredentials,
  warnIfCommandLineHoldsLiteralCredential,
} from "../literalCredentials";

const ACCEPT_CONSENT_REMEDY =
  "Run it at a terminal to review the terms and answer, or pass " +
  "--consent-to-terms to consent to them in advance for an unattended run.";

/**
 * The refusal an acceptance gets when it can neither ask for consent to the
 * invitation's terms (no terminal on stdin) nor was given it in advance.
 */
export const ACCEPT_NEEDS_TERMINAL =
  "accept asks you to confirm the invitation's terms, and standard input is " +
  `not a terminal to ask at. ${ACCEPT_CONSENT_REMEDY}`;

/**
 * The refusal an acceptance gets when it has no terminal to ask at and was
 * given neither consent nor a name for this party: both flags at once, since
 * either alone leads straight to the other's refusal.
 */
export const ACCEPT_NEEDS_TERMINAL_OR_BOTH_FLAGS =
  "accept asks for your name and asks you to confirm the invitation's " +
  "terms, and standard input is not a terminal to ask at. Run it at a " +
  `terminal to answer both, or pass ${IDENTITY_FLAG_HELP} and ` +
  "--consent-to-terms to give your name and consent to the terms in " +
  "advance for an unattended run.";

/**
 * The notice that `--no-run` changed nothing, on an acceptance that writes its
 * files and runs no exchange without it.
 */
export const NO_RUN_NO_EFFECT =
  "--no-run has no effect on this acceptance: it writes the configuration " +
  "and the key and runs no exchange either way.";

/** The notice that an acceptance running no exchange has no result to write. */
const OUTPUT_FOLDER_UNUSED =
  "the OUTPUT_FOLDER positional has no effect on this acceptance: it " +
  "writes the configuration and the key and runs no exchange, so there " +
  "is no result to write. Pass the folder to 'alcove exchange' instead.";

const ACCEPT_OFFLINE_USAGE =
  "[--identity IDENTITY] INVITATION [INPUT_FILE] [OUTPUT_FOLDER]";
const ACCEPT_ONLINE_USAGE =
  "[--identity IDENTITY] URL INVITATION INPUT_FILE [OUTPUT_FOLDER]";
const ACCEPT_USAGE = [
  `${ACCEPT_OFFLINE_USAGE} (offline)`,
  `${ACCEPT_ONLINE_USAGE} (online)`,
];

export function builder(cmd: Argv): Argv {
  return addKeyStoreOptions(
    builderWithoutKeyStore(cmd),
    "keep the shared secret in Vault, not a key file, and write key_store " +
      "into the new configuration",
  );
}

function builderWithoutKeyStore(cmd: Argv): Argv {
  return addSweepOptions(
    addCommonBootstrapOptions(
      addAllowBlankColumnOption(
        addCsvDelimiterOption(
          declarePositionals(
            cmd,
            { command: "accept", usage: ACCEPT_USAGE, optional: ["args"] },
            {
              // Capture all positionals into `args` (rather than relying on the
              // global `_`) and treat an unknown `-`-leading token as a positional,
              // so an invitation string beginning with `-` (a valid base64url
              // character) is taken as the positional invitation, not a cluster of
              // option flags. Scoped to this command so the other commands' parsing
              // is unaffected.
              "unknown-options-as-args": true,
            },
          ),
        ),
      )
        .positional("args", {
          type: "string",
          array: true,
          describe:
            "INVITATION [INPUT_FILE] [OUTPUT_FOLDER] (offline), or URL INVITATION " +
            "INPUT_FILE [OUTPUT_FOLDER] (online)",
        })
        .usage(
          "Usage:\n" +
            "  $0 accept [options] [--identity IDENTITY] INVITATION [INPUT_FILE]\n" +
            "[OUTPUT_FOLDER]                                                    (offline)\n" +
            "  $0 accept [options] [--identity IDENTITY] URL INVITATION INPUT_FILE\n" +
            "[OUTPUT_FOLDER]                                                    (online)\n" +
            "  $0 accept --review-only INVITATION                             (review)\n\n" +
            "INVITATION is the invitation your partner sent, or an @path\n" +
            "reference to a file containing it. accept shows its terms, asks you\n" +
            "to confirm, and writes config and key files. It then runs the\n" +
            "exchange if it has an INPUT_FILE and a connection: a webrtc\n" +
            "coordination server the invitation names (offline) or your URL\n" +
            "(online). It stops instead under --no-run, or when the config does\n" +
            "not send a column the invitation requests or a common_id column's\n" +
            "type is not set, or nothing says which column each common_id field\n" +
            "reads: set it in the config, then run 'alcove exchange'.\n" +
            "If your partner signs receipts and you have no signing key, accept\n" +
            "offers at a terminal to make one. Without one it also stops: it\n" +
            "prints the commands that turn signed receipts on, making the key,\n" +
            "and run the exchange.",
        ),
      // --consent-to-terms records advance consent to this invitation's disclosed
      // terms, skipping the interactive prompt so accept can run unattended. It is
      // scoped to this one decision: it does not bypass SSH host-key verification
      // or any later prompt, each of which takes its own opt-in. No short form:
      // bypassing the checkpoint takes an explicit token, and accept's
      // `unknown-options-as-args` (which lets a `-`-leading invitation positional
      // through) would make a single-letter flag ambiguous besides.
    )
      .option("consent-to-terms", {
        type: "boolean",
        default: false,
        describe:
          "consent in advance to this invitation's disclosed terms, skipping the " +
          "interactive confirmation, so accept can run unattended or in a script. " +
          "This BYPASSES the one human checkpoint before the configuration and " +
          "linkage key are written from the partner-supplied invitation; on an " +
          "invitation carrying a webrtc endpoint, given an INPUT_FILE, that same " +
          "checkpoint is the last one before this command connects to the " +
          "coordination server the invitation names, or a kept " +
          "configuration's own, and runs the exchange " +
          "(unless --no-run is given), so the flag also authorizes " +
          "connecting and transmitting unattended. Review the terms before " +
          "using it; it does not affect SSH host-key verification. It also " +
          "frees standard input, so INPUT_FILE may be `-` to read the CSV from " +
          "stdin. Without it, accept refuses to run (exit 64) when standard " +
          "input is not a terminal.",
      })
      .option("deduplicate", {
        type: "boolean",
        describe:
          "let several of your records match a single one of your partner's " +
          "(default: off). This is your own side of the setting, written to " +
          "linkage_terms.deduplicate; setting it widens what your partner " +
          "discloses. See https://github.com/georgetown-mdi/alcove/blob/main/" +
          "docs/EXCHANGE_REFERENCE.md (linkage_terms.deduplicate).",
      })
      .option("folder-path", {
        type: "string",
        describe:
          "offline, on a shared-folder invitation: the absolute path of your " +
          "folder, written in place of the folder the invitation names. On an " +
          "invitation naming separate folders it is the folder you read from, " +
          "and --outbound-path the folder you write to",
      })
      .option("identity-file", {
        type: "string",
        describe:
          "your signing key file (not your name, which is --identity), " +
          "in place of the one 'alcove signing fingerprint' keeps for you. " +
          "Where the invitation states your partner's signing fingerprint, " +
          "the configuration signs receipts with it (signing.mode: " +
          "certificate, and signing.identity_file). The file must exist; " +
          "'alcove signing fingerprint --identity-file PATH' creates one",
      })
      .option("include-matching-key", INCLUDE_MATCHING_KEY_OPTION)
      .option("keep-url-folder", {
        type: "boolean",
        describe:
          "online: use the folder your URL names for both directions, in the " +
          "retain mode the invitation requires, and take no folder pair from " +
          "the invitation. Without it, a pair the invitation names on your " +
          "URL's server, or inside your URL's folder, replaces that folder, " +
          "and any other pair is refused. Not with --outbound-path",
      })
      .option("review-only", {
        type: "boolean",
        default: false,
        describe:
          "check the invitation as accept does and print its terms as one JSON " +
          "line on stdout, or the reason it is refused, then stop. Where a " +
          "configuration is at --config-file, it checks the invitation " +
          "against that configuration and its key as accept does, and the " +
          "line also states what accepting would write into them. It asks " +
          "nothing, writes no file but a --log-file, and connects to nothing " +
          "but a key store that configuration names. Takes the INVITATION " +
          "alone, and not with --consent-to-terms.",
      })
      .option("run", {
        type: "boolean",
        default: true,
        describe:
          "run the exchange when the acceptance has an INPUT_FILE and a " +
          "connection (a webrtc invitation, or a URL); use --no-run to write the " +
          "configuration and key file and stop without connecting. The " +
          "configuration's metadata block is the one inferred from INPUT_FILE, " +
          "listing each column the inviting party requests with is_payload: " +
          "false, since inference sends no column; set is_payload: true on " +
          "each you agreed to send before running 'alcove exchange' at the " +
          "agreed time.",
      }),
  );
}

// --- Positional parsing ------------------------------------------------------

/**
 * Classify the positional arguments as an offline or online acceptance. The
 * first positional is a server URL (online) when it parses as a supported
 * transport URL; otherwise it is the invitation string (offline). Because the
 * invitation is never matched as a URL, an invitation beginning with `-` (a
 * valid base64url leading character) is taken as the positional invitation, not
 * a flag -- the top-level parser is configured to push unknown `-`-leading
 * tokens into the positionals for this reason.
 *
 * Both forms end in an optional OUTPUT_FOLDER, the destination of the result an
 * acceptance that runs its own exchange writes (see {@link validateAccept}).
 * Offline it is honored only by an acceptance that runs one, which reports it
 * unused otherwise rather than dropping a positional the operator typed.
 *
 * A positional past the last one each form names is a usage error rather than a
 * silent drop, checked per form because the two differ in what the same position
 * means: the third is an OUTPUT_FOLDER offline and an INPUT_FILE online, so an
 * operator who reached for the wrong form is told so instead of having a file
 * they named ignored.
 *
 * @internal exported for testing
 */
export function resolveAcceptPositionals(positionals: Array<unknown>):
  | { mode: "offline"; invitation: string; input?: string; output?: string }
  | {
      mode: "online";
      url: URL;
      invitation: string;
      input: string;
      output?: string;
    } {
  const arg0 = positionalAt(positionals, 0);
  if (arg0 === undefined)
    throw new UsageError(
      `an invitation is required; usage: alcove accept ${ACCEPT_OFFLINE_USAGE}`,
    );

  if (looksLikeUrl(arg0)) {
    const invitation = positionalAt(positionals, 1);
    const input = positionalAt(positionals, 2);
    if (invitation === undefined || input === undefined)
      throw new UsageError(
        "online acceptance requires an invitation and an input file; usage: " +
          `alcove accept ${ACCEPT_ONLINE_USAGE}`,
      );
    refuseSurplusPositionals(positionals.length, 4, "accept", ACCEPT_USAGE);
    const output = positionalAt(positionals, 3);
    return { mode: "online", url: new URL(arg0), invitation, input, output };
  }

  if (isUnreadableServerAddress(arg0)) throw unreadableServerAddressError();
  refuseSurplusPositionals(positionals.length, 3, "accept", ACCEPT_USAGE);
  return {
    mode: "offline",
    invitation: arg0,
    input: positionalAt(positionals, 1),
    output: positionalAt(positionals, 2),
  };
}

const REVIEW_ONLY_USAGE = "--review-only INVITATION";

/**
 * The one positional `--review-only` takes, the invitation, refusing any
 * other positional, a URL in its place, and `--consent-to-terms`, which
 * consents to terms the mode only shows.
 *
 * @internal exported for testing
 */
export function reviewOnlyInvitation(
  positionals: Array<unknown>,
  consentToTerms: boolean,
): string {
  if (consentToTerms)
    throw new UsageError(
      "--review-only does not take --consent-to-terms. Drop one of the two.",
    );
  const invitation = positionalAt(positionals, 0);
  if (invitation === undefined || looksLikeUrl(invitation))
    throw new UsageError(
      `--review-only takes the invitation alone; usage: alcove accept ${REVIEW_ONLY_USAGE}`,
    );
  refuseSurplusPositionals(positionals.length, 1, "accept", REVIEW_ONLY_USAGE);
  return invitation;
}

/**
 * The `--review-only` checks over a configuration at `options.configFile`,
 * those {@link validateAccept} runs over a kept configuration and the key
 * stored for it before its prompt ({@link openKeptAcceptance}, {@link
 * checkAcceptance}, {@link reconcileAcceptConfig}, {@link
 * refuseKeptSigningKey}), and then what accepting `token` would write
 * ({@link keptConfigurationReviewOf}), and why every exchange from it would be
 * refused, if so. Undefined where no configuration is there. It writes
 * nothing. A refusal is told to `refused` once: under the reason {@link
 * checkDecodedInvitation} gives its own, else as `keptConfiguration`.
 */
async function reviewKeptConfiguration(params: {
  token: InvitationToken;
  options: CommonBootstrapOptions;
  /** `--identity-file`, checked and stated as the acceptance takes it. */
  identityFile: string | undefined;
  log: ReturnType<typeof getLogger>;
  refused: (reason: InvitationRefusalReason) => void;
}): ReturnType<KeptConfigurationReviewer> {
  const { token, options, identityFile, log, refused } = params;
  let told = false;
  const refuseOnce = (reason: InvitationRefusalReason): void => {
    if (told) return;
    told = true;
    refused(reason);
  };
  try {
    const kept = await openKeptAcceptance({
      token,
      options,
      comparesConnectionUrl: false,
      keyStoreConfig: undefined,
      log,
    });
    if (kept === undefined) return undefined;
    const { identity } = keptConfigurationIdentity({
      configured: kept.config.linkageTerms.identity,
      supplied: undefined,
      configPath: options.configFile,
    });
    const { accepted, signing, keptTake } = await checkAcceptance({
      token,
      kept,
      identity,
      options,
      log,
      ...(identityFile !== undefined && {
        identityFlag: { identityFile, runsSigned: false },
      }),
      emit: () => {},
      onRefusal: refuseOnce,
    });
    const refusedRuns = reconcileAcceptConfig({
      configPath: options.configFile,
      existing: kept.config,
      token,
      identity,
      myTerms: accepted.linkageTerms,
      ...(keptTake !== undefined && { takenInvitation: token }),
      log,
    });
    await refuseKeptSigningKey(
      kept.config,
      options.configFile,
      options.identity,
      signing,
    );
    return {
      keptConfiguration: keptConfigurationReviewOf({
        kept: kept.config,
        token,
        accepted,
        take: keptTake,
        signing,
      }),
      ...(refusedRuns !== undefined && {
        refusedRuns: reviewedRefusedRuns(refusedRuns),
      }),
    };
  } catch (error) {
    if (error instanceof UsageError) refuseOnce("keptConfiguration");
    throw error;
  }
}

/**
 * What accepting `token` would write into the configuration `kept`, as the
 * acceptance writes it: the secret, replacing the one `take` read where the
 * key holds one; the partner pin, the partner `deduplicate` record and
 * `invitation_relay` the kept configuration's records take; the retain mode
 * `take` turns on; the signing mode `signing` turns on; and the settings of
 * `kept` that govern every run whatever the invitation states.
 */
function keptConfigurationReviewOf(params: {
  kept: ExchangeSpec;
  token: InvitationToken;
  accepted: AcceptedInvitationTerms;
  take: KeptConfigurationTake | undefined;
  signing: AcceptSigning | undefined;
}): ReviewedKeptConfiguration {
  const { kept, token, accepted, take, signing } = params;
  const pinned = kept.signing?.partnerFingerprint;
  const pinReplacement = partnerPinReplacement(
    pinned,
    token.inviterSigningFingerprint,
  );
  const invitationRelay = invitationRelayChange(
    kept.connection,
    accepted.invitationRelay,
  );
  const allowedRelays =
    kept.connection.channel === "webrtc"
      ? kept.connection.allowedRelays
      : undefined;
  const relay =
    token.connectionEndpoint?.channel === "webrtc"
      ? token.connectionEndpoint.relay
      : undefined;
  const signingIdentity =
    signing?.savedIdentityFile ?? signing?.defaultIdentityFile;
  const secretExpires = take !== undefined ? take.next.expires : token.expires;
  return {
    secret: take !== undefined ? "replaced" : "stored",
    ...(secretExpires !== undefined && { secretExpires }),
    ...(pinReplacement !== undefined && {
      partnerPinReplaced: {
        pinned: pinReplacement.pinned,
        invitation: pinReplacement.invitation,
      },
    }),
    ...(pinned === undefined &&
      token.inviterSigningFingerprint !== undefined && {
        partnerPinWritten: token.inviterSigningFingerprint,
      }),
    ...(kept.expectedPartnerDeduplicate !==
      accepted.expectedPartnerDeduplicate && {
      recordsPartnerDeduplicate: accepted.expectedPartnerDeduplicate,
    }),
    ...(invitationRelay !== undefined && { invitationRelay }),
    ...(take?.retainModeSettings !== undefined && {
      retainModeSettings: [...take.retainModeSettings],
    }),
    keptSettings: keptSettingDifferences(
      kept.connection,
      token.connectionEndpoint,
    ).map(({ setting, invitation, kept: own }) => ({
      setting,
      invitation,
      kept: own,
    })),
    ...(allowedRelays !== undefined && {
      allowedRelays: [...allowedRelays],
      relayAllowances: [
        ...(relay?.turn ?? []).map((url) => ({
          kind: "turn" as const,
          url,
          allowed: turnUrlIsAllowed(url, allowedRelays),
        })),
        ...(relay?.websocket !== undefined
          ? [
              {
                kind: "websocket" as const,
                url: relay.websocket,
                allowed: webSocketRelayUrlIsAllowed(
                  relay.websocket,
                  allowedRelays,
                ),
              },
            ]
          : []),
      ],
    }),
    ...(kept.connection.channel === "webrtc" && {
      runRelays: reviewedRunRelays({
        ...kept.connection,
        invitationRelay: accepted.invitationRelay,
      }),
    }),
    ...(kept.metadata !== undefined && {
      columnsSent: disclosedColumnNames(kept.metadata),
    }),
    signing: {
      mode: kept.signing?.mode ?? "none",
      ...(kept.signing?.identityFile !== undefined && {
        identityFile: kept.signing.identityFile,
      }),
    },
    ...(signingIdentity !== undefined &&
      signing?.fingerprint !== undefined && {
        setsCertificateSigning: {
          identityFile: signingIdentity,
          fingerprint: signing.fingerprint,
        },
      }),
  };
}

// --- Validation (the no-commit phase) ----------------------------------------

/** The members of {@link AcceptReady} every mode states. */
interface AcceptReadyShared {
  token: InvitationToken;
  /** What this acceptance takes from the invitation it validated. */
  accepted: AcceptedInvitationTerms;
  /**
   * True when a pre-existing config was reconciled against the invitation (and,
   * online, the URL) and matched, so it is kept untouched and only the key file
   * is written. False when no config existed and a fresh one will be written.
   */
  reuseExistingConfig: boolean;
  /** The kept configuration's `signing.identity_file`, as it writes it. */
  keptIdentityFile?: string;
  /** The kept configuration's `linkage_terms`, as this command read them. */
  keptTerms?: LinkageTerms;
  /**
   * The kept configuration's `allowed_relays`, which governs every later run
   * and marks the invitation's TURN urls on the review; absent when unset.
   */
  allowedRelays?: ReadonlyArray<string>;
  /**
   * The kept configuration's `signing.partner_fingerprint` and the different
   * fingerprint the invitation states, which accepting writes over it;
   * absent where accepting leaves the pin as it is or writes the first one.
   */
  pinReplacement?: PartnerPinReplacement;
  /**
   * The invitation states the inviter's signing fingerprint and the
   * configuration this acceptance writes or keeps does not sign, so the
   * exchange is refused on both sides until this party signs too.
   */
  partnerSigns?: true;
  /** Beside `partnerSigns`: the kept configuration names a signing identity
   * file, so turning signing on needs no path. */
  keptNamesIdentityFile?: true;
  /** Beside `partnerSigns`: the signing key goes elsewhere than where this
   * acceptance would make it, so the step that turns signing on names a path
   * (see {@link CheckedAcceptance.signingKeyElsewhere}). */
  signingKeyElsewhere?: true;
  /** The partner's signing fingerprint accepting pins where the configuration
   * pins none, absent where the lines about {@link signing} or
   * {@link KeptConfigurationTake.setsPin} state it. */
  firstPin?: string;
  /** The signing identity this acceptance signs with: the one
   * `--identity-file` names, which it writes into the configuration, the one
   * found where no flag names one, or the one the operator took the offer to
   * make, whose key may not exist until `signsWith` is called. */
  signing?: AcceptSigning;
  /**
   * The opened, empty store the kept configuration's `key_store` or the
   * Vault flags name, which this acceptance saves its key in; absent, the
   * key file at --key-file.
   */
  keyStore?: KeyStore;
}

/**
 * An acceptance that runs the exchange on the connection its own URL and
 * flags built.
 */
interface OnlineAcceptReady extends AcceptReadyShared {
  mode: "online";
  url: URL;
  output?: string;
  connection: RunnableConnectionConfig;
  /**
   * The inbound and outbound directories the invitation's endpoint put on
   * `connection` in place of the URL's path, named on the consent surface
   * because the run uses them and the configuration keeps them.
   */
  endpointDirectories?: EndpointDirectories;
  dataSpec: ResolvedDataSpec;
  prepared: PreparedExchange;
  /** The values behind `connection`'s `@path` credential references. */
  credentials: ResolvedConnectionCredentials;
  /**
   * The identity the kept configuration's `signing.identity_file` names,
   * which the run signs with where the configuration signs and no
   * `--identity-file` identity applies.
   */
  keptSigning?: KeptConfigurationSigning;
  /** The kept configuration's `authentication.token_max_age_days`, which
   * sets when the key this run saves expires. */
  tokenMaxAgeDays?: number;
  /** Whether `connection` names the kept configuration's own SFTP server, so
   * a host key confirmed on first use is pinned there. */
  namesKeptServer: boolean;
  /** See {@link keptHostKeyPinOf}. */
  keptHostKeyPin?: KeptHostKeyPin;
  /**
   * The kept configuration's start-mode `server.provision` block, its auth
   * `@path` references read, where `connection` names that configuration's
   * SFTP server and no `--server-provision` replaces the block.
   */
  keptProvision?: ServerProvision;
  /** What the run writes into the kept configuration; absent where none is
   * kept. */
  keptRunWrites?: KeptRunWrites;
}

/**
 * An acceptance that runs the exchange on the connection the invitation's
 * own endpoint names, with no server URL of its own: the webrtc
 * rendezvous. It reaches {@link runOnlineBootstrap} exactly as the URL-driven
 * mode above does, so it writes the same configuration, key file, record,
 * and result -- what differs is only where the connection came from.
 */
interface EndpointRunAcceptReady extends AcceptReadyShared {
  mode: "endpointRun";
  output?: string;
  connection: WebRTCConnectionConfig;
  /**
   * The host and port the rendezvous will dial, resolved from the endpoint
   * by the same resolver the dial uses. Kept so the consent surface and
   * the confirmation question can name the coordination server this run
   * connects to, which on this path the operator never typed.
   */
  brokerAuthority: DialedBrokerHostAndPort;
  dataSpec: ResolvedDataSpec;
  prepared: PreparedExchange;
}

/**
 * An acceptance that writes its configuration and key file and stops:
 * the offline form, and the online form where a stop applies (see
 * {@link AcceptStop}).
 */
interface OfflineAcceptReady extends AcceptReadyShared {
  mode: "offline";
  connection: ConnectionConfig;
  seeded: boolean;
  /**
   * The connection was built from the acceptance's own URL and flags, so
   * it needs nothing more before a run.
   */
  connectionFromUrl: boolean;
  /**
   * This party's side of a connection seeded from the invitation was
   * given by its flags: an sftp username with a credential, or its own
   * shared folders.
   */
  ownSideFromFlags?: boolean;
  /**
   * The split directory pair the invitation's endpoint seeded into the
   * configuration this acceptance writes, named on the consent surface;
   * absent when it writes none or keeps an existing configuration.
   */
  endpointDirectories?: EndpointDirectories;
  dataSpec: ResolvedDataSpec;
  /**
   * The columns the invitation requests from this party that the
   * configuration the next exchange runs from does not send: the one
   * this acceptance writes, or the one it keeps. Empty where that
   * configuration holds no metadata to read it from.
   */
  unsentRequestedColumns: ReadonlyArray<string>;
  /** The columns that configuration sends beside the requested ones. */
  unrequestedSentColumns: ReadonlyArray<string>;
  /** The columns of the kept configuration; absent where none is kept. */
  keptColumns?: KeptColumns;
  /**
   * What the operator sets on the columns of the configuration this
   * acceptance writes before it can run; empty where nothing is missing.
   */
  columnSettingsToMake: ColumnSettingsLeft;
  /** Why an acceptance that had everything a run needs did not run. */
  stop?: AcceptStop;
  /** Why every exchange from the files this acceptance writes is refused,
   * which it warns of. */
  refusedRuns?: RefusedRuns;
  /**
   * What taking the invitation into the kept configuration writes, where
   * the key its runs read is already stored; absent otherwise.
   */
  keptConfigurationTake?: KeptConfigurationTake;
  /** The exchange run from the kept configuration once this acceptance
   * has written into it; absent where it stops. */
  keptRun?: KeptRun;
}

/**
 * Everything an acceptance needs that is fallible but free of the gating side
 * effects (the confirmation prompt, writing files, opening a connection):
 * decode + validate the invitation, detect conflicts, validate the URL and read
 * the input (online), and resolve the data spec and connection. The caller's
 * commit step performs the prompt and side effects from this bundle, so a
 * missing file, bad URL, or invalid invitation aborts before the user is asked
 * to confirm. Cleaning warnings are logged here so they precede the prompt.
 */
type AcceptReady =
  OnlineAcceptReady | EndpointRunAcceptReady | OfflineAcceptReady;

/**
 * What {@link validateOnlineAccept} and {@link validateOfflineAccept} read:
 * this acceptance's flags, and what {@link validateAccept} takes from the
 * invitation and the configuration at the path for either.
 */
interface AcceptValidation {
  options: CommonBootstrapOptions;
  log: ReturnType<typeof getLogger>;
  consentToTerms: boolean;
  run: boolean;
  /** The delimiter this acceptance reads its input by. */
  csvDelimiter: string | undefined;
  /** What `--allow-blank-column` names, for a new configuration; undefined
   * where one is kept, whose own setting governs. */
  allowedBlankColumns: string[] | undefined;
  folderPath: string | undefined;
  exchangeOnly: ExchangeOnlyFlags;
  keyStoreConfig: KeyStoreConfig | undefined;
  /** The configuration already at the path; undefined where none is. */
  keptConfig: ExchangeSpec | undefined;
  /** Undefined unless a configuration and the key its runs read are both
   * there already. */
  keptTake: KeptConfigurationTake | undefined;
  /** What `--identity` does over the kept configuration, by whether its
   * signing key was compared with it ({@link keptConfigurationIdentity}). */
  keptIdentityNotice: ((comparedKey: boolean) => string) | undefined;
  myIdentity: string;
  /** The columns the invitation requests from this party. */
  requestedColumns: ReadonlyArray<string>;
  shared: AcceptReadyShared;
}

/**
 * Why an acceptance that could run the exchange stops after writing its
 * files: the operator passed `--no-run`, or no input column has a type the
 * terms match on that the operator sets, or nothing says which column each
 * common ID field of the terms reads, or the configuration the run would
 * use does not send a column the invitation requests, so the inviting party
 * would refuse the run until the operator declares it, or the invitation's
 * inviter signs receipts and the configuration does not, so both parties
 * would refuse the run until this one signs too.
 */
type AcceptStop = "noRun" | "columnTypes" | "requestedColumns" | "partnerSigns";

/** The stop an acceptance that could run takes, if any. */
function acceptStop(
  run: boolean,
  columnSettingsToMake: ColumnSettingsLeft,
  unsentRequestedColumns: ReadonlyArray<string>,
  partnerSigns: boolean,
): AcceptStop | undefined {
  if (!run) return "noRun";
  if (columnSettingsToMake.types.length > 0) return "columnTypes";
  if (unsentRequestedColumns.length > 0) return "requestedColumns";
  return partnerSigns ? "partnerSigns" : undefined;
}

/**
 * The columns of `requestedColumns` that `metadata` does not send, by the
 * predicate a run transmits on, so a column the metadata already sends counts
 * as sent. None where there is no metadata to read.
 */
function requestedColumnsNotSent(
  requestedColumns: ReadonlyArray<string>,
  metadata: Metadata | undefined,
): Array<string> {
  if (metadata === undefined) return [];
  const sent = new Set(disclosedColumnNames(metadata));
  return requestedColumns.filter((name) => !sent.has(name));
}

/** The column blocks a kept configuration states, and the columns and cleaning
 * a run reads the input by, `undefined` where the acceptance was given none. */
type KeptColumns = Omit<ConfigurationColumns, "path"> & {
  run: RunColumns | undefined;
};

/** The columns `metadata` sends beside any of `requestedColumns`. */
function sentColumnsNotRequested(
  requestedColumns: ReadonlyArray<string>,
  metadata: Metadata | undefined,
): Array<string> {
  const requested = new Set(requestedColumns);
  return disclosedColumnNames(metadata ?? []).filter(
    (name) => !requested.has(name),
  );
}

/**
 * The data blocks a kept configuration declares, which govern what its
 * exchanges match on and send. Undefined where it declares neither, so the
 * acceptance infers both from its input.
 */
function keptDataBlocks(
  kept: ExchangeSpec | undefined,
): Pick<ExchangeSpec, "metadata" | "standardization"> | undefined {
  if (kept?.metadata === undefined && kept?.standardization === undefined)
    return undefined;
  return {
    ...(kept.metadata !== undefined ? { metadata: kept.metadata } : {}),
    ...(kept.standardization !== undefined
      ? { standardization: kept.standardization }
      : {}),
  };
}

/**
 * This party's data spec for an acceptance, for the URL-driven and offline
 * forms alike: the kept configuration's own data blocks where it declares
 * either, with the columns a run finds in `rows` beside them
 * ({@link columnSettingsForInput}), and its metadata resolved from `rows` as
 * `alcove exchange` resolves it where it declares none, else the spec
 * {@link buildDataSpec} infers from `rows` under the invitation's terms,
 * listing every requested column. An input is first graded against those terms
 * on the verdict the run boundary enforces, and a requested column it lacks is
 * refused.
 *
 * Where a new configuration's input lacks only what the operator sets on its
 * columns, `columnSettingsToMake` names it and nothing is refused. The metadata
 * then lists every column, so the one to type is there to edit. Where the type
 * says which column a field reads, no standardization is stated: one written
 * before the column has its type would leave that column uncleaned, where a run
 * given none infers it. Where it does not, the standardization is stated whole,
 * with an entry for each such field whose `input` is
 * {@link PLACEHOLDER_INPUT_COLUMN}, which no run reads as a column.
 */
function acceptedDataSpec(params: {
  myTerms: LinkageTerms;
  myIdentity: string;
  rows: Awaited<ReturnType<typeof loadInputRows>> | undefined;
  /** This acceptance keeps a configuration already at the path. */
  keepsConfiguration: boolean;
  configFile: string;
  keptBlocks: ReturnType<typeof keptDataBlocks>;
  requestedColumns: ReadonlyArray<string>;
  csvDelimiter: string | undefined;
  allowedBlankColumns: string[] | undefined;
}): {
  dataSpec: ResolvedDataSpec;
  columnSettingsToMake: ColumnSettingsLeft;
  keptColumns: KeptColumns | undefined;
} {
  const {
    myTerms,
    myIdentity,
    rows,
    keepsConfiguration,
    configFile,
    keptBlocks,
    requestedColumns,
    csvDelimiter,
    allowedBlankColumns,
  } = params;
  const keptRun =
    keptBlocks === undefined || rows === undefined
      ? undefined
      : columnSettingsForInput(myTerms, keptBlocks, rows.columns, rows.rawRows);
  const { metadata: keptMetadata, standardization: keptStandardization } =
    keptRun ?? keptBlocks ?? {};
  const kept =
    keptBlocks !== undefined
      ? {
          linkageTerms: myTerms,
          ...(keptMetadata !== undefined && { metadata: keptMetadata }),
          ...(keptStandardization !== undefined && {
            standardization: keptStandardization,
          }),
        }
      : undefined;
  // Without the requested columns buildDataSpec lists: a listed column has
  // `role: payload`, which no standardization can bind to a linkage field.
  if (kept !== undefined && kept.metadata === undefined && rows !== undefined)
    kept.metadata = inferMetadata(rows.columns, rows.sanitizedColumnPositions);
  const runMetadata =
    kept?.metadata ??
    (rows && inferMetadata(rows.columns, rows.sanitizedColumnPositions));
  const keptColumns: KeptColumns | undefined = keepsConfiguration
    ? {
        metadataBlock: keptBlocks?.metadata,
        standardizationBlock: keptBlocks?.standardization,
        run:
          rows === undefined || runMetadata === undefined
            ? undefined
            : {
                metadata: runMetadata,
                standardization: keptRun?.standardization,
                undeclaredColumns: undeclaredColumnNames(
                  rows.columns,
                  runMetadata,
                ),
              },
      }
    : undefined;
  const columnSettingsToMake: ColumnSettingsLeft =
    rows !== undefined && !keepsConfiguration
      ? columnSettingsLeft(rows.columns, myTerms)
      : { types: [], fields: [] };
  if (rows !== undefined) {
    if (columnSettingsToMake.types.length === 0)
      checkLinkageSatisfiability(
        rows.columns,
        myTerms,
        keepsConfiguration
          ? { ...INVITATION_PREFLIGHT_MESSAGING, configPath: configFile }
          : FIRST_ACCEPT_PREFLIGHT_MESSAGING,
        kept?.standardization,
        kept?.metadata,
      );
    refuseRequestedColumnsTheInputLacks(requestedColumns, rows.columns);
    refuseAllowedColumnsNotInInput(allowedBlankColumns, rows.columns);
  }
  const inputSettings = {
    ...(csvDelimiter !== undefined && { csvDelimiter }),
    ...(allowedBlankColumns !== undefined && { allowedBlankColumns }),
  };
  if (rows !== undefined && columnSettingsToMake.types.length > 0) {
    const { linkageTerms, metadata, standardization } = buildDataSpec({
      terms: myTerms,
      identity: myIdentity,
      rows,
      // A configuration naming a longer column does not load.
      listColumns: rows.columns.filter(
        (name) => name.length <= MAX_NAME_LENGTH,
      ),
    });
    return {
      dataSpec: {
        linkageTerms,
        metadata,
        ...(columnSettingsToMake.fields.length > 0
          ? {
              standardization: [
                ...standardization,
                ...columnSettingsToMake.fields.map((output) => ({
                  output,
                  input: PLACEHOLDER_INPUT_COLUMN,
                  steps: defaultStepsForType("common_id"),
                })),
              ],
            }
          : {}),
        ...inputSettings,
      },
      columnSettingsToMake,
      keptColumns,
    };
  }
  return {
    dataSpec: {
      ...(kept ??
        buildDataSpec({
          terms: myTerms,
          identity: myIdentity,
          rows,
          listColumns: requestedColumns,
        })),
      ...inputSettings,
    },
    columnSettingsToMake,
    keptColumns,
  };
}

/**
 * The endpoint-seeded connection with `--peer-timeout`, `--inactivity-timeout`
 * and `--server-provision` applied, for the acceptance that runs the exchange
 * itself. The peer timeout bounds the partner's arrival at the rendezvous and
 * the inactivity timeout the partner's silence after it; the channel opening
 * keeps its own budget (see `webRtcDialFrom`).
 *
 * The same object becomes the run's connection and the one the bootstrap
 * writes, so the live dial and the saved `connection.options` hold the same
 * two waits and a later unattended `alcove exchange` inherits them; nothing
 * else is recorded.
 * An absent flag applies no override and leaves the transport on its own
 * defaults.
 *
 * The cast restores the narrowing {@link applyConnectionOverrides} widens to
 * `ConnectionConfig`; the override changes no channel.
 */
function withRunTimeouts(
  connection: WebRTCConnectionConfig,
  timeouts: { peerTimeout?: number; inactivityTimeout?: number },
  provision: ServerProvision | undefined,
): WebRTCConnectionConfig {
  return applyConnectionOverrides(connection, {
    server: { provision },
    options: {
      peerTimeout: timeouts.peerTimeout,
      inactivityTimeout: timeouts.inactivityTimeout,
    },
  }) as WebRTCConnectionConfig;
}

/** The sign-in flags an offline acceptance places on an sftp server, each
 * unset, so the ignored-flags notice leaves them out. */
const SIGN_IN_FLAGS_UNSET = {
  serverUsername: undefined,
  serverPassword: undefined,
  serverPrivateKey: undefined,
  serverPrivateKeyPassphrase: undefined,
  serverKeyboardInteractive: undefined,
  serverHostKeyFingerprint: undefined,
} as const;

/**
 * The line an online acceptance prints where its URL's folder serves both
 * directions in place of the invitation's pair, naming that pair as the
 * invitation states it, escaped.
 */
function urlFolderForBothLine(directories: EndpointDirectories): string {
  const readFrom = redactAndSanitizeForDisplay(directories.inboundPath);
  const writeTo = redactAndSanitizeForDisplay(directories.outboundPath);
  return (
    `the invitation names a folder for you to read from, "${readFrom}", ` +
    `and one for you to write to, "${writeTo}"; this acceptance uses the ` +
    "folder your URL names for both. To use separate folders, name your " +
    `path to "${readFrom}" in the URL and pass --retain-files ` +
    `--outbound-path=<YOUR PATH TO "${writeTo}">.`
  );
}

/**
 * The refusal of an online acceptance where the invitation names a folder pair
 * its URL does not adopt, and neither `--outbound-path` nor `--keep-url-folder`
 * says which folders to use: one folder for both directions cannot meet a
 * partner who reads from one and writes to the other. The pair is the
 * invitation's own text, composed raw for the display sink to escape.
 */
function unadoptedPairRefusal(directories: EndpointDirectories): UsageError {
  const { inboundPath: readFrom, outboundPath: writeTo } = directories;
  return new UsageError(
    `the invitation names a folder for you to read from, "${readFrom}", ` +
      `and one for you to write to, "${writeTo}"; one folder for both ` +
      "cannot meet your partner's. Run again naming your path to " +
      `"${readFrom}" in the URL, with --retain-files ` +
      `--outbound-path=<YOUR PATH TO "${writeTo}">.`,
  );
}

/**
 * The refusal of an online acceptance that names its own folder pair with
 * `--outbound-path` against an invitation naming one folder and no retain
 * mode: a pair runs only in retain mode, so the first run would stop where the
 * two sides' retain modes differ. `folder` is the invitation's own text, or
 * undefined for an SFTP invitation naming no directory.
 */
function ownPairAgainstOneFolderRefusal(
  folder: string | undefined,
): UsageError {
  const named =
    folder === undefined ? "one folder" : `one folder, "${folder}",`;
  return new UsageError(
    "--outbound-path needs retain mode on both sides, and this invitation " +
      `names ${named} for both directions without it. Run again without ` +
      "--outbound-path and --retain-files, naming your path to " +
      // eslint-disable-next-line no-restricted-syntax -- the invitation's folder, partner-chosen, keeps the display escape
      `${folder === undefined ? "that folder" : `"${folder}"`} in the URL, ` +
      "or ask your partner for an invitation that keeps its exchange files.",
  );
}

const INVITATION_KEEPS_FILES =
  "the invitation keeps its exchange files, so retain_files, " +
  "lockless_rendezvous, and timestamp_in_filename are on.";

/**
 * The line naming each `--no-` retain-mode flag the operator passed that the
 * invitation's retain mode turns back on; undefined where there is none.
 */
function retainModeOverrideLine(flags: readonly string[]): string | undefined {
  if (flags.length === 0) return undefined;
  return (
    `${new Intl.ListFormat("en", { type: "conjunction" }).format(flags)} ` +
    `${flags.length === 1 ? "has" : "have"} no effect on this acceptance: ` +
    INVITATION_KEEPS_FILES
  );
}

/**
 * The line an offline acceptance prints for `--retain-files`, which writes
 * nothing there: the configuration's retain mode comes from the invitation,
 * or from the kept configuration where one is kept.
 */
function offlineRetainFilesLine(params: {
  keptConfigurationReused: boolean;
  channel: ConnectionConfig["channel"];
  invitationKeepsFiles: boolean;
}): string {
  const opening = "--retain-files has no effect on this acceptance: ";
  if (params.channel === "webrtc")
    return `${opening}a webrtc exchange has no exchange files to keep.`;
  if (params.keptConfigurationReused)
    return (
      `${opening}it keeps your existing configuration, so that file's ` +
      "connection.options.retain_files governs. To change it, run " +
      "'alcove config set connection.options.retain_files=true' or edit " +
      "the file."
    );
  if (params.invitationKeepsFiles) return `${opening}${INVITATION_KEEPS_FILES}`;
  return (
    `${opening}the invitation does not keep its exchange files, and both ` +
    "parties must run the same retain mode, so the configuration is " +
    "written without it. Ask your partner for an invitation that keeps its " +
    "exchange files."
  );
}

const FOLDER_PATH_NO_EFFECT =
  "--folder-path has no effect on this acceptance: it places your folder " +
  "only on a new configuration written from a shared-folder invitation, " +
  "without a URL. On the online form your URL names the folder.";

const KEEP_URL_FOLDER_NO_EFFECT =
  "--keep-url-folder has no effect on this acceptance: it applies only to " +
  "the online form, where your URL names the folder.";

const KEEP_URL_FOLDER_WITH_OUTBOUND_PATH =
  "--keep-url-folder and --outbound-path cannot be used together: " +
  "--keep-url-folder uses your URL's folder for both directions, and " +
  "--outbound-path names a separate folder to write to. Pass one of them.";

/**
 * The sftp connection seeded from the invitation's endpoint with the sign-in
 * flags placed on its server: the username, each credential as given (an
 * `@path` reference stays one), keyboard-interactive, and the host-key
 * fingerprints. Host, port, and folders stay the endpoint's.
 */
function withSignInFlags(
  connection: ConnectionConfig,
  options: CommonBootstrapOptions,
): ConnectionConfig {
  return applyConnectionOverrides(connection, {
    server: {
      username: options.serverUsername,
      password: options.serverPassword,
      privateKey: options.serverPrivateKey,
      privateKeyPassphrase: options.serverPrivateKeyPassphrase,
      keyboardInteractive: options.serverKeyboardInteractive,
      hostKeyFingerprint: options.serverHostKeyFingerprint,
    },
  });
}

/**
 * The filedrop connection seeded from the invitation's endpoint with this
 * party's folders in place of the ones it names: `folderPath` for a shared
 * folder, or `folderPath` to read from and `outboundPath` to write to for a
 * separate pair. Unchanged where neither is given.
 *
 * @throws {UsageError} when the flags do not match the invitation's folders,
 *   or a path is not absolute.
 */
function withOwnFolders(
  connection: FileDropConnectionConfig,
  folderPath: string | undefined,
  outboundPath: string | undefined,
): FileDropConnectionConfig {
  if (folderPath === undefined && outboundPath === undefined) return connection;
  for (const [flag, value] of [
    ["--folder-path", folderPath],
    ["--outbound-path", outboundPath],
  ] as const)
    if (value !== undefined && isFiledropFolderName(value))
      throw new UsageError(
        `${flag} takes the absolute path of your folder, such as ` +
          "/mnt/shares/exchange or C:\\shares\\exchange.",
      );
  if (connection.path !== undefined) {
    if (outboundPath !== undefined || folderPath === undefined)
      throw new UsageError(
        "this invitation names one shared folder, so --outbound-path does " +
          "not apply. Give the path of your copy of that folder with " +
          "--folder-path alone.",
      );
    return { ...connection, path: folderPath };
  }
  if (folderPath === undefined || outboundPath === undefined)
    throw new UsageError(
      "this invitation names a folder you read from and a folder you write " +
        "to. Give both: --folder-path for the folder you read from and " +
        "--outbound-path for the folder you write to.",
    );
  return { ...connection, inboundPath: folderPath, outboundPath };
}

/**
 * The channel of the exchange an acceptance is for, and every folder it knows
 * by path to be shared: the kept configuration's, the URL's, those the flags
 * name, and the invitation's own.
 */
function acceptSharedFolders(params: {
  token: InvitationToken;
  keptConnection: ConnectionConfig | undefined;
  online: EndpointSplitMerge | undefined;
  flagFolders: ReadonlyArray<string | undefined>;
}): SharedFolderConnection {
  const { keptConnection, online } = params;
  const endpoint = params.token.connectionEndpoint;
  const { channel } =
    keptConnection ??
    online?.connection ??
    connectionFromEndpoint(endpoint).connection;
  return {
    channel,
    alsoShared: [
      ...filedropFolders(keptConnection),
      // A pair the URL takes from the invitation is compared below, as
      // endpointFoldersToCompare leaves it.
      ...(online?.endpointDirectories === undefined
        ? filedropFolders(online?.connection)
        : []),
      ...params.flagFolders.filter((folder) => folder !== undefined),
      ...endpointFoldersToCompare(endpoint),
    ],
  };
}

/**
 * The connection an online acceptance uses: the one its URL and flags build,
 * validated before the input file is read, with a split pair the invitation's
 * endpoint names grafted on where neither `--outbound-path` nor
 * `--keep-url-folder` (`keepUrlFolder`) overrides it. Host, port, and
 * credentials stay the URL's. A pair the URL does not adopt is refused unless
 * one of the two is given, and `--outbound-path` is refused against an
 * invitation naming one folder without retain mode.
 *
 * A filedrop pair taken from the invitation is checked on this computer under
 * the run's connect deadline ({@link endpointFoldersRefusal}). An acceptance
 * that runs the exchange is refused; one under `--no-run` contacts nothing and
 * leaves the folders to `alcove exchange`, so it is warned and continues.
 *
 * With `keptTake`, the exchange runs on the kept configuration's connection
 * with the flags applied there, so the connection built here is only what
 * that configuration is compared against: the URL's alone, with the
 * invitation's pair. With `keptConfig` and no `keptTake`, the exchange runs on
 * the connection built here with that configuration's settings for the server
 * ({@link connectionOverKeptServer}), unless `run` is false: `--no-run` uses
 * none of them, so none is read.
 */
async function onlineAcceptConnection(params: {
  url: URL;
  options: CommonBootstrapOptions;
  token: InvitationToken;
  run: boolean;
  consentToTerms: boolean;
  keepUrlFolder: boolean;
  keptTake: boolean;
  keptConfig: ExchangeSpec | undefined;
  log: ReturnType<typeof getLogger>;
}): Promise<EndpointSplitMerge> {
  const {
    url,
    options,
    token,
    run,
    consentToTerms,
    keepUrlFolder,
    keptTake,
    keptConfig,
    log,
  } = params;
  const urlConnection = keptTake
    ? connectionFromURL(url, {})
    : run && keptConfig !== undefined
      ? connectionOverKeptServer(
          connectionFromURL(url, {}),
          keptConfig,
          options,
        )
      : connectionFromURL(url, connectionOverridesFrom(options));
  const endpoint = token.connectionEndpoint;
  if (
    !keptTake &&
    options.outboundPath !== undefined &&
    endpoint !== undefined &&
    endpoint.channel !== "webrtc" &&
    !invitationRequiresRetainedFiles(token)
  )
    throw ownPairAgainstOneFolderRefusal(endpoint.path);
  const split =
    keptTake || options.outboundPath === undefined
      ? applyEndpointSplitDirectories(urlConnection, endpoint, keepUrlFolder)
      : { connection: urlConnection };
  if (split.endpointPairNotAdopted !== undefined) {
    if (!keepUrlFolder)
      throw unadoptedPairRefusal(split.endpointPairNotAdopted);
    log.info(urlFolderForBothLine(split.endpointPairNotAdopted));
  }
  const overridden = keptTake
    ? undefined
    : retainModeOverrideLine(
        retainModeFlagsOverridden(split.connection, token, options),
      );
  if (overridden !== undefined) log.warn(overridden);
  const seeded: EndpointSplitMerge = {
    ...split,
    connection: withEndpointSftpRelay(
      withInvitationRetainMode(split.connection, token),
      token.connectionEndpoint,
    ),
  };
  const { connection, endpointDirectories } = seeded;
  if (connection.channel !== "filedrop" || endpointDirectories === undefined)
    return seeded;
  const refusal = await endpointFoldersRefusal(
    endpointDirectories,
    connection.options?.serverConnectTimeoutMs ??
      DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
    run,
  );
  if (refusal !== undefined) {
    if (run) throw refusal;
    consentSurfaceSink({
      log,
      toPromptStream: !consentToTerms,
      level: "warn",
    })(sanitizeErrorForDisplay(refusal));
  }
  return seeded;
}

/**
 * Validate and prepare an acceptance without committing any side effect. Throws
 * (for the shared {@link runOrExit} mapper) on any failure; runs the invitation
 * decode before the connection/input work so the `decode -> myTerms ->
 * buildDataSpec` dependency stays ordered.
 *
 * The one question it can ask is `askIdentity`, and only where the caller
 * supplied it: the label is an input to everything below it -- the derived
 * terms, the data spec, the satisfiability check, the prepared exchange -- so it
 * cannot be collected later, at the confirmation prompt, without validating the
 * acceptance twice. It is asked after the invitation has decoded and validated,
 * after the key-file conflict gate, and after the URL's connection and the
 * invitation's folders ({@link onlineAcceptConnection}), or with no URL the
 * folder flags ({@link withOwnFolders}), are checked, so nobody types a name
 * for an acceptance that was never going to proceed.
 * An acceptance that keeps a configuration already at the path neither asks
 * nor reads the flag: its label is that file's own (see
 * {@link keptConfigurationIdentity}).
 *
 * @internal exported for testing
 */
export async function validateAccept(params: {
  resolved: ReturnType<typeof resolveAcceptPositionals>;
  options: CommonBootstrapOptions;
  log: ReturnType<typeof getLogger>;
  /**
   * The operator passed `--consent-to-terms`, so the confirmation prompt is
   * skipped. Because the prompt is what otherwise owns the single-use stdin, this
   * also frees stdin to hold the input CSV, so a `-` input is allowed
   * (`allowStdin`); without it `-` stays rejected, as the prompt would starve.
   * Defaults to false so a caller that omits it keeps the prompt-and-reject-`-`
   * behavior.
   */
  consentToTerms?: boolean;
  /**
   * Ask the operator for this party's identity, where `options.identity` has
   * none and this acceptance is going to write the configuration that remembers
   * the answer. Omitted for a run with no terminal to ask at, and for one whose
   * stdin the input CSV holds -- both of which then take the standing
   * no-identity refusal rather than blocking on a read no one answers.
   */
  askIdentity?: () => Promise<string>;
  /**
   * Ask the operator whether to turn signed receipts on, making the signing
   * key `offered`, where the invitation's inviter signs, this party does
   * not, and no key is found. Asked once the invitation's terms have passed
   * their checks, and not where `identityFile` names the key or the key may
   * not be written, which is said instead. Omitted where nobody can answer,
   * which signs only with a key already there.
   */
  askToSign?: (offered: OfferedSigningKey) => Promise<boolean>;
  /**
   * The field delimiter this run reads its input by and, where the acceptance
   * runs the exchange itself, writes its result with. Recorded in the
   * configuration this acceptance writes so the recurring exchange it governs
   * needs no flag of its own; absent, an acceptance that keeps a configuration
   * already at the path reads by that file's own (see
   * {@link csvDelimiterForRun}).
   */
  csvDelimiter?: string;
  /** The columns `--allow-blank-column` names, recorded in a new
   * configuration. A kept configuration's own setting governs instead. */
  allowedBlankColumns?: string[];
  /**
   * False when the operator passed `--no-run`: an acceptance that has
   * everything a run needs writes its configuration and key file and stops
   * instead of connecting. Defaults to true.
   */
  run?: boolean;
  /** `--deduplicate`: this party's own side of the cardinality, `false` where
   * absent. A kept configuration's own value governs instead. */
  ownDeduplicate?: boolean;
  /** `--folder-path`: this party's path to the folder a shared-folder
   * invitation names, placed by an offline acceptance. */
  folderPath?: string;
  /** `--keep-url-folder`: an online acceptance uses its URL's folder for both
   * directions and takes no folder pair from the invitation. */
  keepUrlFolder?: boolean;
  /** The flags `alcove exchange` takes for its run alone, applied to any run
   * this acceptance makes. */
  exchangeOnly?: ExchangeOnlyFlags;
  /** The `key_store` block the Vault flags name, for a new configuration. */
  keyStoreConfig?: KeyStoreConfig;
  /** `--identity-file`: this party's signing identity file, as given. */
  identityFile?: string;
}): Promise<AcceptReady> {
  const {
    resolved,
    options,
    log,
    consentToTerms = false,
    askIdentity,
    askToSign,
    csvDelimiter: csvDelimiterArg,
    allowedBlankColumns,
    run = true,
    ownDeduplicate,
    folderPath,
    keepUrlFolder = false,
    exchangeOnly = { sweepExchangeFiles: false, forceRetainSweep: false },
    keyStoreConfig,
    identityFile,
  } = params;
  if (keepUrlFolder && options.outboundPath !== undefined)
    throw new UsageError(KEEP_URL_FOLDER_WITH_OUTBOUND_PATH);
  if (keepUrlFolder && resolved.mode !== "online")
    log.info(KEEP_URL_FOLDER_NO_EFFECT);

  // Validate (checksum, schema, expiry) first, so the user is never prompted for
  // an invalid invitation. A key file with no configuration beside it is a
  // hard conflict on accept (docs/CLI.md "Existing files"): a stale token must
  // never be silently reused. A pre-existing config, by contrast, is
  // reconciled against the invitation below (reconcileAcceptConfig), and the
  // key stored beside it is taken into rather than aborting.
  const token = await decodeAndValidateInvitation(resolved.invitation);
  const runsOnline = resolved.mode === "online" && run;
  const keyFileConflicts = {
    configPath: options.configFile,
    keyPath: options.keyFile,
  };
  const configAtPath = detectFileConflicts([options.configFile]).length > 0;
  if (!runsOnline && !configAtPath && keyStoreConfig === undefined)
    assertNoProvisionConflicts(keyFileConflicts, ["key"]);

  // A configuration already at the path either aborts the acceptance below or
  // is kept and reused (consent record refreshed in place, docs/CLI.md under
  // Existing files, but never linkage_terms.identity -- see the "handler:
  // accept-reuse leaves the kept configuration's identity untouched" test), so
  // the label this party runs under is that file's own and nothing is asked
  // here.
  const kept = await openKeptAcceptance({
    token,
    options,
    comparesConnectionUrl: resolved.mode === "online",
    keyStoreConfig,
    log,
  });
  const keptConfig = kept?.config;
  // An acceptance over a kept configuration naming a key_store that holds no
  // key, or writing a new configuration with the key_store the Vault flags
  // name, saves the secret there, whether it runs or stops, and the key file
  // at --key-file is neither read nor written.
  const keptKeyStore =
    kept !== undefined
      ? kept.key === undefined && kept.config.keyStore !== undefined
        ? kept.store
        : undefined
      : keyStoreConfig !== undefined
        ? await openEmptyKeyStore(keyStoreConfig)
        : undefined;
  if (keptKeyStore === undefined && kept?.key === undefined)
    assertNoProvisionConflicts(keyFileConflicts, ["key"]);
  const pinReplacement = partnerPinReplacement(
    keptConfig?.signing?.partnerFingerprint,
    token.inviterSigningFingerprint,
  );
  // Ahead of the identity and signing questions, which neither the connection
  // nor the folder flags depend on, so a refusal asks the operator nothing.
  const online =
    resolved.mode === "online"
      ? {
          ...resolved,
          ...(await onlineAcceptConnection({
            url: resolved.url,
            options,
            token,
            run,
            consentToTerms,
            keepUrlFolder,
            keptTake: kept?.key !== undefined,
            keptConfig,
            log,
          })),
        }
      : undefined;
  if (online === undefined && keptConfig === undefined) {
    const { connection, seeded } = connectionFromEndpoint(
      token.connectionEndpoint,
    );
    if (seeded && connection.channel === "filedrop")
      withOwnFolders(connection, folderPath, options.outboundPath);
  }
  const keptIdentity =
    keptConfig !== undefined
      ? keptConfigurationIdentity({
          configured: keptConfig.linkageTerms.identity,
          supplied: options.identity,
          configPath: options.configFile,
        })
      : undefined;
  const myIdentity =
    keptIdentity?.identity ??
    resolveIdentity(
      await identityFromFlagOrPrompt(options.identity, askIdentity),
    );
  const { accepted, signing, signingKeyElsewhere, csvDelimiter, keptTake } =
    await checkAcceptance({
      token,
      kept,
      identity: myIdentity,
      options,
      log,
      ...(askToSign !== undefined && {
        signingOffer: {
          ask: askToSign,
          shared: acceptSharedFolders({
            token,
            keptConnection: keptConfig?.connection,
            online,
            flagFolders: [folderPath, options.outboundPath],
          }),
        },
      }),
      ...(identityFile !== undefined && {
        identityFlag: {
          identityFile,
          runsSigned:
            run &&
            keptConfig?.signing?.mode === "certificate" &&
            (resolved.mode === "online" ||
              (keptConfig.connection.channel === "webrtc" &&
                resolved.input !== undefined)),
        },
      }),
      suppliedCsvDelimiter: csvDelimiterArg,
      ownDeduplicate: keptConfig === undefined && ownDeduplicate === true,
      emit: consentSurfaceSink({ log, toPromptStream: !consentToTerms }),
    });
  const partnerSigns =
    signing === undefined &&
    partnerSignsWhereYouDoNot(
      token.inviterSigningFingerprint,
      keptConfig?.signing?.mode,
    );
  if (
    keptConfig !== undefined &&
    ownDeduplicate !== undefined &&
    ownDeduplicate !== keptConfig.linkageTerms.deduplicate
  )
    log.warn(
      `--deduplicate has no effect on this acceptance: it keeps the ` +
        `configuration at ${shownPath(options.configFile)}, ` +
        "whose linkage_terms.deduplicate governs. Change it there.",
    );
  if (keptConfig !== undefined && allowedBlankColumns !== undefined)
    log.warn(allowBlankColumnNoEffect(shownPath(options.configFile)));
  // The columns the inviting party requests from this party: its own
  // `payload.receive`, mirrored. Every configuration written from an input
  // file lists each of them, unsent where inference does not send it, so
  // sending one is the operator's own edit, and an acceptance that would run
  // with one unsent stops instead, since the inviting party refuses that run.
  const requestedColumns =
    accepted.linkageTerms.payload?.send?.map(({ name }) => name) ?? [];
  const validation: AcceptValidation = {
    options,
    log,
    consentToTerms,
    run,
    csvDelimiter,
    allowedBlankColumns:
      keptConfig === undefined ? allowedBlankColumns : undefined,
    folderPath,
    exchangeOnly,
    keyStoreConfig,
    keptConfig,
    keptTake,
    keptIdentityNotice: keptIdentity?.notice,
    myIdentity,
    requestedColumns,
    // A configuration at the path is either kept or refused by the form's own
    // reconciliation.
    shared: {
      token,
      accepted,
      reuseExistingConfig: keptConfig !== undefined,
      ...(keptConfig !== undefined && { keptTerms: keptConfig.linkageTerms }),
      ...(keptConfig?.signing?.identityFile !== undefined && {
        keptIdentityFile: keptConfig.signing.identityFile,
      }),
      ...(keptKeyStore !== undefined && { keyStore: keptKeyStore }),
      ...(keptConfig?.connection.channel === "webrtc" &&
        keptConfig.connection.allowedRelays !== undefined && {
          allowedRelays: keptConfig.connection.allowedRelays,
        }),
      ...(pinReplacement !== undefined && { pinReplacement }),
      ...(signing !== undefined && { signing }),
      ...(signing === undefined &&
        keptTake === undefined &&
        keptConfig?.signing?.partnerFingerprint === undefined &&
        token.inviterSigningFingerprint !== undefined && {
          firstPin: token.inviterSigningFingerprint,
        }),
      ...(partnerSigns && {
        partnerSigns,
        ...(signingKeyElsewhere && { signingKeyElsewhere }),
        ...(keptConfig?.signing?.identityFile !== undefined && {
          keptNamesIdentityFile: true,
        }),
      }),
    },
  };
  return online !== undefined
    ? validateOnlineAccept(validation, online)
    : validateOfflineAccept(validation, resolved);
}

/** The configuration already at the path, which an acceptance keeps. */
interface KeptAcceptance {
  config: ExchangeSpec;
  /** The opened store the configuration's runs read their key from. */
  store: KeyStore;
  /** The key stored there; undefined where there is none yet. */
  key: KeptKey | undefined;
}

/**
 * The configuration already at `options.configFile` and the key stored for
 * it, opened and checked against `token` as far as neither this party's name
 * nor an online acceptance's URL is needed. Undefined where no configuration
 * is there. {@link checkAcceptance} makes the checks that follow. Both are
 * shared by {@link validateAccept} and {@link reviewKeptConfiguration}, so an
 * invitation failing two checks is refused for the same one on either.
 *
 * @throws {UsageError} for a configuration or key that cannot be read, Vault
 *   flags the configuration does not take, a secret already used, or an
 *   invitation that is not taken in place.
 */
async function openKeptAcceptance(params: {
  token: InvitationToken;
  options: CommonBootstrapOptions;
  /** Whether the configuration is compared against a connection URL too. */
  comparesConnectionUrl: boolean;
  /** The `key_store` block the Vault flags name, if any. */
  keyStoreConfig: KeyStoreConfig | undefined;
  log: ReturnType<typeof getLogger>;
}): Promise<KeptAcceptance | undefined> {
  const { token, options, comparesConnectionUrl, keyStoreConfig, log } = params;
  const { configFile: configPath, keyFile: keyPath } = options;
  const config = readExistingAcceptConfig(
    configPath,
    reconciliationSources(comparesConnectionUrl),
    options,
    log,
  );
  if (config === undefined) return undefined;
  // The same-path guard alone, ahead of reading a key at a path the
  // configuration may share.
  assertNoProvisionConflicts({ configPath, keyPath }, []);
  refuseKeyStoreFlagsBesideKeptConfig(
    keyStoreConfig,
    config.keyStore,
    configPath,
  );
  const { store, current } = await openKeptKey(config, configPath, keyPath);
  if (current === undefined) return { config, store, key: undefined };
  const key: KeptKey = { store, current };
  await refuseUsedSecret(key, token.sharedSecret, configPath);
  refuseInvitationNotTakenInPlace(token, config, configPath, store);
  return { config, store, key };
}

/** What {@link checkAcceptance} takes from an invitation it passes. */
interface CheckedAcceptance {
  accepted: AcceptedInvitationTerms;
  /** The signing identity this acceptance signs with, if any. */
  signing: AcceptSigning | undefined;
  /** The signing key goes elsewhere than where this acceptance would make
   * it: it may not be written there, or the operator answered no to an offer
   * with a line about a shared folder. */
  signingKeyElsewhere?: true;
  /** The delimiter this acceptance reads its input by. */
  csvDelimiter: string | undefined;
  /** What taking the invitation into the kept configuration and its stored
   * key writes; undefined where there is no such key. */
  keptTake: KeptConfigurationTake | undefined;
}

/**
 * The checks of an acceptance made under the name `identity`, over the
 * configuration `kept` where there is one ({@link openKeptAcceptance}), in
 * this order: the signing identity, then the invitation's own terms, then
 * what a take of it writes. `signingOffer` is made after them. `emit` shows
 * what the signing lines state.
 *
 * @throws {UsageError} for a signing identity or terms refused, telling
 *   `onRefusal` the reason of the terms' refusal alone.
 */
async function checkAcceptance(params: {
  token: InvitationToken;
  kept: KeptAcceptance | undefined;
  identity: string;
  options: CommonBootstrapOptions;
  log: ReturnType<typeof getLogger>;
  /** `--identity-file`, and whether this acceptance runs signed with the kept
   * configuration's identity (see {@link acceptSigningIdentity}). */
  identityFlag?: { identityFile: string; runsSigned: boolean };
  /** Where a signing key can be offered: the question (see
   * {@link validateAccept}), and what is known to be shared. */
  signingOffer?: {
    ask: (offered: OfferedSigningKey) => Promise<boolean>;
    shared: SharedFolderConnection;
  };
  suppliedCsvDelimiter?: string | undefined;
  ownDeduplicate?: boolean;
  emit: ConsentSurfaceSink;
  onRefusal?: (reason: InvitationRefusalReason) => void;
}): Promise<CheckedAcceptance> {
  const {
    token,
    kept,
    identity,
    options,
    log,
    identityFlag,
    signingOffer,
    emit,
  } = params;
  const { configFile: configPath } = options;
  const keptSettings = kept?.config.signing;
  const signingParams = {
    inviterSigningFingerprint: token.inviterSigningFingerprint,
    keptIdentityFile: keptSettings?.identityFile,
    keptSigningMode: keptSettings?.mode,
    keptConfiguration: kept !== undefined,
    termsIdentity: identity,
    suppliedIdentity: options.identity,
    configPath,
    emit,
    log,
  };
  let signing =
    identityFlag !== undefined
      ? await acceptSigningIdentity({ ...signingParams, ...identityFlag })
      : await foundAcceptSigningIdentity({
          ...signingParams,
          atTerminal: signingOffer !== undefined,
        });
  if (
    token.inviterSigningFingerprint === undefined &&
    keptSettings?.mode === "certificate"
  )
    emit(partnerSigningUnknownLine(configPath));
  // A kept file reads this acceptance's input where the command line names no
  // delimiter, and a flag naming a different one is reported: that file, not
  // this acceptance, runs every later exchange. The report goes on the logger
  // rather than the consent surface -- the delimiter is a local file-format
  // choice, not a term this acceptance agrees to.
  const csvDelimiter = csvDelimiterForRun({
    configured: kept?.config.csvDelimiter,
    supplied: params.suppliedCsvDelimiter,
    configPath,
    report: (message) => log.info(message),
  });
  // Adopt the invitation's agreed linkage fields/keys/algorithm, but record this
  // party's own identity (the invitation's identity is the inviter's) and mirror
  // the output direction rather than copying it: validateCompatibility compares
  // output as a mirror, so a verbatim copy only happens to agree in the symmetric
  // both-receive case and would abort any one-sided exchange. The shared helper
  // also backs the web acceptor (see deriveAcceptedLinkageTerms).
  const derived = checkDecodedInvitation(token, {
    identity,
    ownDeduplicate: params.ownDeduplicate ?? false,
    ...(params.onRefusal !== undefined && { onRefusal: params.onRefusal }),
  });
  const accepted =
    kept === undefined ? derived : withKeptDeduplicate(derived, kept.config);
  const keptTake =
    kept?.key !== undefined
      ? await keptConfigurationTakeFor({
          kept: kept.config,
          keptKey: kept.key,
          token,
          accepted,
        })
      : undefined;
  const { inviterSigningFingerprint } = token;
  let signingKeyElsewhere: true | undefined;
  if (
    signingOffer !== undefined &&
    identityFlag === undefined &&
    signing === undefined &&
    inviterSigningFingerprint !== undefined &&
    keptSettings?.mode !== "certificate"
  ) {
    const offer = signingKeyOffer({
      ...signingParams,
      inviterSigningFingerprint,
      shared: signingOffer.shared,
    });
    if (offer.notOffered !== undefined) {
      for (const line of offer.notOffered) emit(line);
      signingKeyElsewhere = true;
    } else if (await signingOffer.ask(offer.key)) {
      emit(offer.line);
      signing = offer.signing;
    } else if (offer.key.sharedFolderLine !== undefined) {
      signingKeyElsewhere = true;
    }
  }
  return {
    accepted,
    signing,
    ...(signingKeyElsewhere && { signingKeyElsewhere }),
    csvDelimiter,
    keptTake,
  };
}

/**
 * The checks `alcove exchange` makes on the flags it takes for its run
 * alone, on the run they apply to.
 */
function checkExchangeOnly(
  exchangeOnly: ExchangeOnlyFlags,
  linkageTerms: ExchangeDataSpec["linkageTerms"],
): void {
  assertRetainSweepGuard(
    exchangeOnly.sweepExchangeFiles,
    exchangeOnly.forceRetainSweep,
  );
  assertMatchingKeyAvailable(
    exchangeOnly.includeMatchingKey === true,
    linkageTerms,
  );
}

/** Name the run flags given to an acceptance that makes no run. */
function reportNoExchange(
  validation: AcceptValidation,
  connectionFlags: readonly string[],
): void {
  const line = noExchangeFlagsLine([
    ...connectionFlags,
    ...exchangeOnlyFlagsSet(validation.exchangeOnly),
  ]);
  if (line !== undefined) validation.log.info(line);
}

/**
 * Refuse a path a new configuration could not keep, before anything is
 * written or sent: it saves the paths the flags name.
 */
function refuseUnsavablePaths(
  validation: AcceptValidation,
  connection: ConnectionConfig,
): void {
  const { options, keyStoreConfig, shared } = validation;
  if (!shared.reuseExistingConfig)
    assertPathsSavable(
      {
        connection,
        ...(keyStoreConfig !== undefined && { keyStore: keyStoreConfig }),
      },
      options.configFile,
    );
}

/**
 * Show the notice that `--identity` has no effect, or, where the kept signing
 * key was compared with it (`comparedKey`), no other effect. A kept run applies
 * the flag as `alcove exchange` does, so the notice goes only on an acceptance
 * that runs none from the kept configuration. It takes the sink the terms
 * display takes, so it reaches the terminal the y/N is asked on wherever the
 * operator routed the log.
 */
function reportKeptIdentity(
  validation: AcceptValidation,
  comparedKey: boolean,
): void {
  if (validation.keptIdentityNotice !== undefined)
    consentSurfaceSink({
      log: validation.log,
      toPromptStream: !validation.consentToTerms,
      level: "warn",
    })(validation.keptIdentityNotice(comparedKey));
}

/**
 * The rest of {@link validateAccept} for an acceptance given a URL, whose
 * connection {@link onlineAcceptConnection} built: it runs the exchange on
 * that connection, or from the kept configuration and its key where both are
 * there, or stops after writing its files (see {@link AcceptStop}).
 */
async function validateOnlineAccept(
  validation: AcceptValidation,
  online: Extract<
    ReturnType<typeof resolveAcceptPositionals>,
    { mode: "online" }
  > &
    EndpointSplitMerge,
): Promise<AcceptReady> {
  const {
    options,
    log,
    consentToTerms,
    run,
    csvDelimiter,
    allowedBlankColumns,
    folderPath,
    exchangeOnly,
    keptConfig,
    keptTake,
    myIdentity,
    requestedColumns,
    shared,
  } = validation;
  const { token, accepted, signing, reuseExistingConfig } = shared;
  const myTerms = accepted.linkageTerms;
  const partnerSigns = shared.partnerSigns === true;
  const {
    url,
    input,
    output,
    connection: seededConnection,
    endpointDirectories,
  } = online;
  const connection = withWebRTCPeerRole(seededConnection, "acceptor");
  if (folderPath !== undefined) log.info(FOLDER_PATH_NO_EFFECT);
  // A kept take reports its flags against the connection its run uses
  // ({@link keptRunFor}).
  if (keptTake === undefined) {
    // Only on this online path -- the offline path reports --polling-frequency
    // ignored (see below). connectionFromURL has already rejected a webrtc URL,
    // so `connection` is a file-sync channel here and the channel gate always
    // passes.
    warnLowPollingFrequency(
      connection.channel,
      options.pollingFrequencyMs,
      log,
    );
    // Read the raw flag too: connectionFromURL applies it to sftp alone.
    warnUnsupportedFileSyncFlags(
      connection.channel,
      {
        ...options,
        connectionPerPoll:
          options.connectionPerPoll === true ||
          connection.options?.connectionPerPoll === true,
      },
      log,
    );
    warnUnusedConnectionFlags(connection, options, log);
    // A kept SFTP server's provider options are read without loadConfig.
    warnUnusedSettings(unusedConnectionSettings(connection), log);
    // Warn when --connection-per-poll is paired with a short poll interval. Built
    // from the URL (endpoint-seeded), so `connection` has the effective mode
    // and interval; a no-op off sftp (the mode is SFTP-only).
    warnConnectionPerPollShortInterval(
      connection.channel,
      connection.options?.connectionPerPoll,
      connection.options?.pollIntervalMs,
      log,
    );
  }
  // Reconcile a pre-existing config against the invitation AND the connection
  // the exchange will actually use (the built `connection`, now possibly
  // endpoint-influenced) before the input is read and before any network
  // activity, so a location disagreement aborts with a diff and no acceptance
  // is ever sent to the inviter. A take runs on the kept connection instead,
  // so a difference the comparison only warns of does not reach its run.
  const refusedRuns = reconcileAcceptConfig({
    configPath: options.configFile,
    existing: keptConfig,
    token,
    identity: myIdentity,
    myTerms,
    target: connection,
    ...(keptTake !== undefined && { takenInvitation: token }),
    log,
  });
  refuseUnsavablePaths(validation, connection);
  // accept reads its y/N confirmation from stdin (promptConfirmOrClosed), so
  // it cannot also take the CSV there -- unless `--consent-to-terms` skips
  // that prompt, which frees stdin for the CSV. Gate `-` on it: rejected when
  // the prompt would run, allowed when it is bypassed (see the consentToTerms
  // doc above).
  const rows = await loadInputRows(input, {
    allowStdin: consentToTerms,
    csvDelimiter,
    runsExchange: run && !partnerSigns,
  });
  const { dataSpec, columnSettingsToMake, keptColumns } = acceptedDataSpec({
    myTerms,
    myIdentity,
    rows,
    keepsConfiguration: reuseExistingConfig,
    configFile: options.configFile,
    keptBlocks: keptDataBlocks(keptConfig),
    requestedColumns,
    csvDelimiter,
    allowedBlankColumns,
  });
  const unsentRequestedColumns = requestedColumnsNotSent(
    requestedColumns,
    dataSpec.metadata,
  );
  const unrequestedSentColumns = sentColumnsNotRequested(
    requestedColumns,
    dataSpec.metadata,
  );
  const stop = acceptStop(
    run,
    columnSettingsToMake,
    unsentRequestedColumns,
    partnerSigns,
  );
  // Fail closed on a count-only invitation this party's own columns would
  // transmit a column under: the algorithm has no payload in either
  // direction, so the marked columns are not dropped to bring the run into
  // the count-only shape. This is the one count-only shape rule no
  // linkage-terms document holds -- the other four are refused as the
  // invitation is decoded, and again by deriveAcceptedLinkageTerms above.
  // Ahead of the prepare below, whose algorithm gate would report only that
  // no count-only run path exists, and ahead of the consent surface, which
  // states the same fact with no account of what to change.
  assertCountOnlyTransmitsNoColumn(myTerms.algorithm, dataSpec.metadata);
  // The connection's `@path` credentials, read once for a stop and a run
  // alike, so an unreadable one is refused before the terms are displayed
  // and is never written into a configuration. A run hands the values to
  // its bootstrap, which then reads nothing again.
  const credentials = readConnectionCredentials(connection);
  // A stop writes the connection the URL and flags built, as the run's
  // handshake would have, and contacts nothing.
  if (stop !== undefined) {
    const comparedKey =
      keptConfig !== undefined &&
      (await refuseKeptSigningKey(
        keptConfig,
        options.configFile,
        options.identity,
        signing,
      ));
    if (output !== undefined) log.info(OUTPUT_FOLDER_UNUSED);
    reportKeptIdentity(validation, comparedKey);
    // A kept take writes no connection, so the flags reach nothing.
    reportNoExchange(
      validation,
      keptTake !== undefined ? connectionFlagsSet(options) : [],
    );
    return {
      ...shared,
      mode: "offline",
      connection,
      seeded: false,
      connectionFromUrl: true,
      ...(endpointDirectories !== undefined ? { endpointDirectories } : {}),
      dataSpec,
      unsentRequestedColumns,
      unrequestedSentColumns,
      ...(keptColumns !== undefined && { keptColumns }),
      columnSettingsToMake,
      stop,
      ...(refusedRuns !== undefined && { refusedRuns }),
      keptConfigurationTake: keptTake,
    };
  }
  // Only ahead of a run: files written without one can still take a terms
  // update before their first.
  if (refusedRuns !== undefined) throw refusedRuns.refusal;
  // A kept take makes this check on its own run's connection (keptRunFor).
  if (keptConfig !== undefined && keptTake === undefined) {
    assertNoConnectionPlaceholder(connection, options.configFile);
    // A --server-provision block still holds its `@path` references here.
    if (options.serverProvision === undefined)
      assertWakeCallFormable(connection);
    const hostKeyLine = keptHostKeyDiffersLine(connection, keptConfig, options);
    if (hostKeyLine !== undefined) log.info(hostKeyLine);
  }
  const keptSpec =
    keptConfig === undefined
      ? undefined
      : keptPreparationSpec(keptConfig, {
          linkageTerms: myTerms,
          turnsSigningOn: signing !== undefined,
          configFile: options.configFile,
        });
  const prepared = namingFileWithoutSentColumns(
    { input, columns: rows.columns, configFile: options.configFile },
    () =>
      prepareForOnlineExchange(
        keptSpec ?? dataSpec,
        myIdentity,
        rows,
        keptSpec === undefined ? "accept-command-line" : "configuration",
      ),
  );
  // The invitation's own folders were checked as they were taken
  // ({@link onlineAcceptConnection}).
  if (keptTake === undefined && endpointDirectories === undefined)
    await refuseMissingUrlFolders(connection, options.outboundPath);
  // A key already stored beside the kept configuration is taken in place,
  // and the exchange then runs from the two as `alcove exchange` runs it,
  // on the configuration's own connection, and whose key save replaces a
  // stored key rather than creating a new one. That run prepares again from
  // the configuration it loads; the preparation above only refuses an
  // input before the consent prompt.
  if (keptTake !== undefined && keptConfig !== undefined) {
    const keptRun = await keptRunFor({
      kept: keptConfig,
      signing,
      identity: myIdentity,
      token,
      options,
      input,
      output,
      rows,
      csvDelimiter,
      exchangeOnly,
      log,
    });
    checkExchangeOnly(exchangeOnly, keptRun.dataSpec.linkageTerms);
    return {
      ...shared,
      mode: "offline",
      connection,
      seeded: false,
      connectionFromUrl: true,
      // The run writes to the --outbound-path directory, not the pair.
      ...(endpointDirectories !== undefined &&
      options.outboundPath === undefined
        ? { endpointDirectories }
        : {}),
      dataSpec,
      unsentRequestedColumns,
      unrequestedSentColumns,
      columnSettingsToMake,
      keptConfigurationTake: keptTake,
      keptRun: {
        ...keptRun,
        writes: keptRunWritesInto(keptConfig, token, prepared),
      },
    };
  }
  // This run states the kept configuration's name, whatever --identity gives.
  signing?.refuseOtherName?.(undefined);
  const keptSigning =
    signing === undefined
      ? await keptConfigurationSigning({
          kept: keptConfig?.signing,
          partnerFingerprint:
            token.inviterSigningFingerprint ??
            keptConfig?.signing?.partnerFingerprint,
          termsIdentity: myIdentity,
          configPath: options.configFile,
          log,
        })
      : undefined;

  // Bind the inviting party's own side of the cardinality to what this
  // acceptance consented to: the invitation declared it, the consent surface
  // stated it, and nothing in the agreed terms compares the two sides -- so a
  // partner presenting a different value at the terms exchange is refused
  // before any key or payload moves (see
  // assertPresentedDeduplicateMatchesInvitation).
  prepared.expectedPartnerDeduplicate = accepted.expectedPartnerDeduplicate;
  checkExchangeOnly(exchangeOnly, dataSpec.linkageTerms);
  if (exchangeOnly.includeMatchingKey !== undefined)
    prepared.includeMatchingKey = exchangeOnly.includeMatchingKey;
  reportKeptIdentity(validation, false);
  const namesKeptServer =
    keptConfig !== undefined &&
    namesKeptSftpServer(keptConfig.connection, connection);
  const keptHostKeyPin =
    keptConfig && keptHostKeyPinOf(connection, keptConfig, options);
  return {
    ...shared,
    mode: "online",
    url,
    output,
    connection,
    ...(endpointDirectories !== undefined ? { endpointDirectories } : {}),
    dataSpec:
      keptSpec === undefined
        ? dataSpec
        : { ...dataSpec, linkageTerms: keptSpec.linkageTerms },
    prepared,
    credentials,
    ...(keptSigning !== undefined && { keptSigning }),
    ...(keptConfig?.authentication?.tokenMaxAgeDays !== undefined && {
      tokenMaxAgeDays: keptConfig.authentication.tokenMaxAgeDays,
    }),
    namesKeptServer,
    ...(keptHostKeyPin !== undefined && { keptHostKeyPin }),
    ...(namesKeptServer &&
      options.serverProvision === undefined && {
        keptProvision: startModeProvisionOf(connection),
      }),
    ...(keptConfig !== undefined && {
      keptRunWrites: keptRunWritesInto(keptConfig, token, prepared),
    }),
  };
}

/**
 * The rest of {@link validateAccept} for an acceptance given no URL: it runs
 * the exchange through the coordination server a webrtc invitation names, or
 * from the kept webrtc configuration, or writes its files for a later
 * `alcove exchange`.
 */
async function validateOfflineAccept(
  validation: AcceptValidation,
  resolved: { input?: string; output?: string },
): Promise<AcceptReady> {
  const {
    options,
    log,
    consentToTerms,
    run,
    csvDelimiter,
    allowedBlankColumns,
    folderPath,
    exchangeOnly,
    keptConfig,
    keptTake,
    myIdentity,
    requestedColumns,
    shared,
  } = validation;
  const { token, accepted, signing, reuseExistingConfig } = shared;
  const myTerms = accepted.linkageTerms;
  const partnerSigns = shared.partnerSigns === true;
  // Offline: the connection block is seeded from the invitation endpoint or a
  // placeholder, not built from a URL. A new configuration seeded with an sftp
  // server takes the sign-in flags, and one seeded with shared folders takes
  // this party's folder paths; every other server-block override is reported
  // ignored rather than silently dropped. Ahead of the config reconciliation
  // and the input read below, either of which aborts, so the operator reads
  // the diagnostic even when the acceptance then fails, except over a kept
  // webrtc configuration, whose run applies them as `alcove exchange` does
  // and is known only below.
  // --server-provision takes effect on the acceptance that runs the exchange,
  // so it is reported below, once runsExchange is known.
  const { connection: endpointSeededConnection, seeded } =
    connectionFromEndpoint(token.connectionEndpoint);
  const seededConnection = withInvitationRetainMode(
    endpointSeededConnection,
    token,
  );
  const placesOwnSettings = seeded && keptConfig === undefined;
  const overridden =
    keptConfig === undefined
      ? retainModeOverrideLine(
          retainModeFlagsOverridden(endpointSeededConnection, token, options),
        )
      : undefined;
  if (overridden !== undefined) log.warn(overridden);
  const takesSignIn = placesOwnSettings && seededConnection.channel === "sftp";
  const takesFolders =
    placesOwnSettings && seededConnection.channel === "filedrop";
  const mayRunKept = keptConfig?.connection.channel === "webrtc";
  const reportServerOverrides = (): void =>
    warnServerOverridesIgnoredOffline(
      {
        ...options,
        serverProvision: undefined,
        ...(takesSignIn ? SIGN_IN_FLAGS_UNSET : {}),
        ...(takesFolders ? { outboundPath: undefined } : {}),
      },
      log,
    );
  if (!mayRunKept) reportServerOverrides();
  if (folderPath !== undefined && !takesFolders)
    log.info(FOLDER_PATH_NO_EFFECT);
  const endpointConnection = takesSignIn
    ? withSignInFlags(seededConnection, options)
    : takesFolders && seededConnection.channel === "filedrop"
      ? withOwnFolders(seededConnection, folderPath, options.outboundPath)
      : seededConnection;
  const refusedRuns = reconcileAcceptConfig({
    configPath: options.configFile,
    existing: keptConfig,
    token,
    identity: myIdentity,
    myTerms,
    ...(keptTake !== undefined && { takenInvitation: token }),
    log,
  });
  const endpointRoleConnection = withWebRTCPeerRole(
    endpointConnection,
    "acceptor",
  );
  // `-` is gated on `--consent-to-terms` here exactly as on the online path
  // above: stdin serves the confirmation prompt unless the flag skips it, freeing
  // it for the CSV.
  const rows =
    resolved.input !== undefined
      ? await loadInputRows(resolved.input, {
          allowStdin: consentToTerms,
          csvDelimiter,
          runsExchange:
            run &&
            !partnerSigns &&
            endpointRoleConnection.channel === "webrtc" &&
            (!reuseExistingConfig || mayRunKept),
        })
      : undefined;
  const { dataSpec, columnSettingsToMake, keptColumns } = acceptedDataSpec({
    myTerms,
    myIdentity,
    rows,
    keepsConfiguration: reuseExistingConfig,
    configFile: options.configFile,
    keptBlocks: keptDataBlocks(keptConfig),
    requestedColumns,
    csvDelimiter,
    allowedBlankColumns,
  });
  // A run from a kept configuration with no metadata block sends no column.
  const unsentRequestedColumns = requestedColumnsNotSent(
    requestedColumns,
    dataSpec.metadata ?? (reuseExistingConfig ? [] : undefined),
  );
  const unrequestedSentColumns = sentColumnsNotRequested(
    requestedColumns,
    dataSpec.metadata,
  );
  const stop = acceptStop(
    run,
    columnSettingsToMake,
    unsentRequestedColumns,
    partnerSigns,
  );
  // A kept configuration's run reads that file, which may dial elsewhere.
  const endpointCanRunExchange =
    endpointRoleConnection.channel === "webrtc" &&
    !reuseExistingConfig &&
    rows !== undefined;
  const keptCanRunExchange =
    reuseExistingConfig &&
    endpointRoleConnection.channel === "webrtc" &&
    keptConfig?.connection.channel === "webrtc" &&
    rows !== undefined;
  if (!run && !endpointCanRunExchange && !keptCanRunExchange)
    log.info(NO_RUN_NO_EFFECT);
  const runnableConnection =
    endpointCanRunExchange && stop === undefined
      ? withRunTimeouts(
          endpointRoleConnection,
          {
            peerTimeout: options.peerTimeout,
            inactivityTimeout: options.inactivityTimeout,
          },
          options.serverProvision,
        )
      : undefined;
  const keptRun =
    keptCanRunExchange &&
    stop === undefined &&
    keptConfig !== undefined &&
    rows !== undefined &&
    resolved.input !== undefined
      ? await keptRunFor({
          kept: keptConfig,
          signing,
          identity: myIdentity,
          token,
          options,
          input: resolved.input,
          output: resolved.output,
          rows,
          csvDelimiter,
          exchangeOnly,
          log,
        })
      : undefined;
  let comparedKey = false;
  if (keptRun !== undefined)
    checkExchangeOnly(exchangeOnly, keptRun.dataSpec.linkageTerms);
  else {
    if (keptConfig !== undefined)
      comparedKey = await refuseKeptSigningKey(
        keptConfig,
        options.configFile,
        options.identity,
        signing,
      );
    if (mayRunKept) reportServerOverrides();
  }
  const runsExchange =
    runnableConnection !== undefined || keptRun !== undefined;
  if (runsExchange && refusedRuns !== undefined) throw refusedRuns.refusal;
  if (!runsExchange)
    warnServerOverridesIgnoredOffline(
      { serverProvision: options.serverProvision },
      log,
    );
  const connection = runnableConnection ?? endpointRoleConnection;
  refuseUnsavablePaths(validation, connection);
  // The connection-options overrides (timeouts, --max-reconnect-attempts, the
  // file-sync toggles) are dropped the same way as the server block, except
  // --peer-timeout and --inactivity-timeout on the acceptance that runs the
  // exchange, applied above -- so this warning waits until runsExchange is
  // known. A separate diagnostic from the server block's because the two
  // remedies differ. A kept run reported its own flags in keptRunFor.
  if (keptRun === undefined)
    warnOptionsOverridesIgnoredOffline(
      {
        ...options,
        retainFiles: undefined,
        ...(runsExchange
          ? { peerTimeout: undefined, inactivityTimeout: undefined }
          : {}),
      },
      log,
    );
  if (options.retainFiles === true && keptRun === undefined)
    log.info(
      offlineRetainFilesLine({
        keptConfigurationReused:
          reuseExistingConfig && keptTake?.retainModeSettings === undefined,
        channel: connection.channel,
        invitationKeepsFiles: invitationRequiresRetainedFiles(token),
      }),
    );
  // Name the reason a webrtc acceptance over a kept configuration stops short
  // of a run, so an operator who expected one reads why rather than a silent
  // exit 0 with no result.
  if (
    connection.channel === "webrtc" &&
    reuseExistingConfig &&
    !keptCanRunExchange &&
    keptTake === undefined
  )
    log.info(
      "this acceptance keeps the existing configuration, so it " +
        (shared.keyStore !== undefined
          ? "saves the key in that configuration's key store"
          : "writes the key file") +
        " and stops: the exchange is governed by that configuration's own " +
        "connection block rather than by the invitation's endpoint. Run " +
        "'alcove exchange' with your input file once this command finishes.",
    );
  // The result destination belongs to a run; an acceptance that writes only a
  // configuration and key file has none to send there, so report the positional
  // rather than drop it silently.
  if (resolved.output !== undefined && !runsExchange)
    log.info(OUTPUT_FOLDER_UNUSED);
  // The offline half of the count-only metadata refusal above. A no-op when this
  // acceptance was given no input file, which leaves this party's transmitted set
  // unresolved rather than empty.
  assertCountOnlyTransmitsNoColumn(myTerms.algorithm, dataSpec.metadata);
  // The run from the kept configuration prepares again from the
  // configuration it loads; this preparation refuses an input or a setting
  // before the consent prompt, and settles what the prompt says the run writes.
  const runFromKept: KeptRun | undefined =
    keptRun !== undefined && keptConfig !== undefined
      ? {
          ...keptRun,
          writes: keptRunWritesInto(
            keptConfig,
            token,
            namingFileWithoutSentColumns(
              {
                input: keptRun.args.input,
                columns: keptRun.rows.columns,
                configFile: options.configFile,
              },
              () =>
                prepareForOnlineExchange(
                  keptPreparationSpec(keptConfig, {
                    linkageTerms: myTerms,
                    turnsSigningOn: signing !== undefined,
                    configFile: options.configFile,
                  }),
                  myIdentity,
                  keptRun.rows,
                  "configuration",
                ),
            ),
          ),
        }
      : undefined;

  if (runnableConnection !== undefined && rows !== undefined) {
    const prepared = await prepareForOnlineExchange(
      dataSpec,
      myIdentity,
      rows,
      "accept-command-line",
    );
    // The same binding the URL-driven mode sets on its prepared exchange, for
    // the same single run: the cardinality side the invitation declared for
    // its own party.
    prepared.expectedPartnerDeduplicate = accepted.expectedPartnerDeduplicate;
    checkExchangeOnly(exchangeOnly, dataSpec.linkageTerms);
    if (exchangeOnly.includeMatchingKey !== undefined)
      prepared.includeMatchingKey = exchangeOnly.includeMatchingKey;
    return {
      ...shared,
      mode: "endpointRun",
      output: resolved.output,
      connection: runnableConnection,
      // What the socket will actually dial, not the endpoint's own text: the URL
      // parser normalizes a host on its way to the wire, so naming the partner's
      // spelling on the consent surface could name a server this run never
      // contacts (see dialedBrokerHostAndPort). The notice of an unencrypted
      // connection is left to the dial.
      brokerAuthority: dialedBrokerHostAndPort(
        brokerLocationFromConnection(runnableConnection.server, () => {}),
      ),
      dataSpec,
      prepared,
    };
  }

  const ownFolders = takesFolders && folderPath !== undefined;
  const ownSignIn =
    takesSignIn &&
    options.serverUsername !== undefined &&
    (options.serverPassword !== undefined ||
      options.serverPrivateKey !== undefined ||
      options.serverKeyboardInteractive === true);
  // Where this party's flags replaced the folders, the block holds the
  // operator's own paths rather than the invitation's.
  const endpointDirectories =
    reuseExistingConfig || ownFolders
      ? undefined
      : endpointDirectoriesOf(connection);
  if (keptRun === undefined) {
    reportKeptIdentity(validation, comparedKey);
    reportNoExchange(validation, []);
  }
  return {
    ...shared,
    mode: "offline",
    connection,
    seeded,
    connectionFromUrl: false,
    ...(ownFolders || ownSignIn ? { ownSideFromFlags: true } : {}),
    ...(endpointDirectories !== undefined ? { endpointDirectories } : {}),
    dataSpec,
    unsentRequestedColumns,
    unrequestedSentColumns,
    ...(keptColumns !== undefined && { keptColumns }),
    columnSettingsToMake,
    ...((endpointCanRunExchange || keptCanRunExchange) && stop !== undefined
      ? { stop }
      : {}),
    ...(refusedRuns !== undefined && { refusedRuns }),
    keptConfigurationTake: keptTake,
    ...(runFromKept !== undefined ? { keptRun: runFromKept } : {}),
  };
}

/**
 * What taking `token` into the kept configuration `kept` and its stored key
 * writes: the key {@link takenKeyContents} builds, and each record the
 * confirmation names before it is written.
 */
async function keptConfigurationTakeFor(params: {
  kept: ExchangeSpec;
  keptKey: KeptKey;
  token: InvitationToken;
  accepted: AcceptedInvitationTerms;
}): Promise<KeptConfigurationTake> {
  const { kept, keptKey, token, accepted } = params;
  const now = Date.now();
  const expires = takenSecretExpires(
    token.expires,
    kept.authentication?.tokenMaxAgeDays,
    now,
  );
  const relayChange = invitationRelayChange(
    kept.connection,
    accepted.invitationRelay,
  );
  const retainModeSettings = retainModeSettingsTaken(
    kept.connection,
    invitationRequiresRetainedFiles(token),
  );
  return {
    kept: keptKey,
    next: await takenKeyContents({
      current: keptKey.current,
      sharedSecret: token.sharedSecret,
      expires,
      now,
    }),
    keptSettings: keptSettingDifferences(
      kept.connection,
      token.connectionEndpoint,
    ),
    ...(kept.expectedPartnerDeduplicate === undefined && {
      recordsPartnerDeduplicate: accepted.expectedPartnerDeduplicate,
    }),
    ...(kept.signing?.partnerFingerprint === undefined &&
      accepted.inviterSigningFingerprint !== undefined && {
        setsPin: accepted.inviterSigningFingerprint,
      }),
    ...(relayChange !== undefined && { relayChange }),
    ...(retainModeSettings.length > 0 && { retainModeSettings }),
  };
}

/**
 * This party's label for an acceptance that keeps the configuration already at
 * the path: that file's own `linkage_terms.identity`. A `--identity` given
 * alongside it does not rename the party and is reported so, because the kept
 * file governs every exchange under the partnership -- under `signing.mode:
 * certificate` its label is what a receipt is verified against -- so renaming
 * the party is an edit of that file, not a flag (docs/CLI.md, under Existing
 * files). The one thing the flag does is name whom the kept signing key is
 * checked for ({@link refuseKeptSigningKey}), and the notice says so where the
 * key was.
 *
 * The kept file's `linkage_terms.identity` itself is never rewritten (see the
 * "handler: accept-reuse leaves the kept configuration's identity untouched"
 * test), only its consent record.
 *
 * Unlike `alcove invite`, which warns on any non-blank `--identity`, this
 * warns only where the flag differs from the stored label -- a flag naming
 * that label already describes what the run does. A blank flag (a scripted
 * `--identity "$ORG"` with `ORG` unset) names nothing and is silent on both
 * commands.
 *
 * The notice belongs on the consent surface's own sink, not the logger: it is
 * part of what the operator answers for, so it must reach the terminal the
 * y/N is asked on even where `--log-file` or a level above `warn` would
 * otherwise route it away (docs/CLI.md, under acceptance). A run from the
 * kept configuration applies the flag as `alcove exchange` does, and takes
 * no notice.
 */
function keptConfigurationIdentity(params: {
  configured: string | undefined;
  supplied: string | undefined;
  configPath: string;
}): { identity: string; notice?: (comparedKey: boolean) => string } {
  const { configured, supplied, configPath } = params;
  const identity = resolveKeptConfigurationIdentity(configured, configPath);
  const stated = supplied?.trim();
  if (stated === undefined || stated === "" || stated === identity)
    return { identity };
  const flag = `--identity "${redactAndSanitizeForDisplay(stated)}"`;
  const label = `("${redactAndSanitizeForDisplay(identity)}")`;
  const edit =
    "Edit linkage_terms.identity in " +
    `${shownPath(configPath)} to change it.`;
  return {
    identity,
    notice: (comparedKey) =>
      comparedKey
        ? `${flag} is used here only to check your signing key. The existing ` +
          `configuration file keeps its own linkage_terms.identity ${label}, ` +
          "which names you in the terms this acceptance agrees to, and in " +
          `every exchange you run from the file without --identity. ${edit}`
        : `${flag} has no effect on an acceptance that keeps the existing ` +
          `configuration file; that file's linkage_terms.identity ${label} ` +
          "names you in the terms this acceptance agrees to, and in every " +
          `exchange the file governs. ${edit}`,
  };
}

/**
 * What a pre-existing configuration is compared against, woven into every
 * message about it so the online case ("the invitation and the connection URL")
 * and the offline one ("the invitation") each read right.
 */
function reconciliationSources(comparesConnectionUrl: boolean): {
  against: string;
  retryWith: string;
} {
  return comparesConnectionUrl
    ? {
        against: "the invitation and the connection URL",
        retryWith: "the same URL and invitation",
      }
    : { against: "the invitation", retryWith: "the same invitation" };
}

/** What both {@link readExistingAcceptConfig} refusals state ahead of the path. */
const EXISTING_CONFIG_PREAMBLE = "a configuration file already exists at ";

/**
 * What both {@link readExistingAcceptConfig} refusals state behind what they
 * could not do with the file, ahead of the sources to retry with.
 */
const RECONCILE_RETRY_REMEDY =
  " Fix or remove it, or pass --config-file to write elsewhere, then retry " +
  "with";

/**
 * The configuration already at `configPath`, parsed, or `undefined` where no
 * file is there. Throws a {@link UsageError} naming the path and what to do
 * about it when a file is there but cannot be read as an exchange spec.
 *
 * Called once per acceptance, by {@link openKeptAcceptance}, whose result goes
 * to everything that needs it: the label the run proceeds under and the terms
 * {@link reconcileAcceptConfig} compares then act on one read of one file.
 *
 * Read through {@link readConfigDocument}, then validated: on a read or parse
 * failure this reports the path and reconciliation guidance, never the
 * parser's message. A failure from parseUsableExchangeSpec (Zod) names field
 * paths and issue kinds, not the offending values, so its message is safe to
 * show. A value one of `flags` replaces is not refused, nor an absent sftp
 * `username`, which only a run needs ({@link keptRunFor}). A shared secret or
 * expiry in the file is not read, and `log` is warned of it as a run warns.
 *
 * @internal exported for testing
 */
export function readExistingAcceptConfig(
  configPath: string,
  sources: { against: string; retryWith: string },
  flags: Parameters<typeof settingsUnreadBy>[1] = {},
  log?: { warn: (message: string) => void },
): ExchangeSpec | undefined {
  if (detectFileConflicts([configPath]).length === 0) return undefined;
  const { against, retryWith } = sources;
  const parsed = readConfigDocument(configPath, {
    whenMissing: "refuse",
    refusal: (failure) => {
      const what =
        failure.reason === "unparseable"
          ? "is not valid YAML"
          : `could not be read${errnoClause(
              failure.reason === "missing" ? { code: "ENOENT" } : failure,
            )}`;
      const message = messageWithOperatorText`${EXISTING_CONFIG_PREAMBLE}${operatorSuppliedText(
        configPath,
      )} but ${what}, so it cannot be compared against ${against}.${RECONCILE_RETRY_REMEDY} ${retryWith}.`;
      return operatorUsageError(message);
    },
  });
  const ignored = takeInjectedAuth(parsed);
  try {
    const spec = parseUsableExchangeSpec(parsed, (loaded) => ({
      unread: settingsUnreadBy(loaded, flags),
      usernameMayBeAbsent: true,
    }));
    if (log !== undefined)
      warnUnusedAuthentication(ignored, spec.keyStore, log);
    return spec;
  } catch (err) {
    const message = messageWithOperatorText`${EXISTING_CONFIG_PREAMBLE}${operatorSuppliedText(
      configPath,
    )} but could not be parsed to compare against ${against}: ${describeConfigSchemaError(
      err,
    )}.${RECONCILE_RETRY_REMEDY} ${retryWith}.`;
    throw operatorUsageError(message);
  }
}

// The end of the log line an acceptance that keeps its configuration writes,
// stating what became of `connection.invitation_relay`, and of the retain
// mode where a take of a shared-folder or SFTP configuration set it.
function keptConfigurationRelayNote(
  refresh: InvitationRelayRefresh,
  invitationNamesRelay: boolean,
  retainModeSet = false,
): string {
  if (refresh === "notWebrtc" && retainModeSet)
    return (
      "the linkage settings, and the connection settings but for its " +
      "retain mode, are unchanged." +
      (invitationNamesRelay
        ? " Its connection is not webrtc, so it does not use the relay " +
          "this invitation names."
        : "")
    );
  switch (refresh) {
    case "set":
      return (
        "its linkage settings and your own connection settings are " +
        "unchanged, and its invitation_relay is set to the relay this " +
        "invitation names."
      );
    case "removed":
      return (
        "its linkage settings and your own connection settings are " +
        "unchanged, and its invitation_relay is removed, since this " +
        "invitation names no relay."
      );
    case "absent":
      return "the connection and linkage settings are unchanged.";
    case "notWebrtc":
      return invitationNamesRelay
        ? "the connection and linkage settings are unchanged. Its " +
            "connection is not webrtc, so it does not use the relay this " +
            "invitation names."
        : "the connection and linkage settings are unchanged.";
  }
}

/**
 * The log of a take written into a kept configuration and its key: the
 * secret replaced and its expiry, what became of `invitation_relay`
 * (`relayNote`), and each setting the configuration kept where the
 * invitation names another.
 */
function logKeptConfigurationTakeOutcome(params: {
  log: ReturnType<typeof getLogger>;
  take: KeptConfigurationTake;
  configPath: string;
  relayNote: string;
  /** The acceptance runs the exchange next, so no next step is named. */
  runsNext: boolean;
}): void {
  const { log, take, configPath, relayNote, runsNext } = params;
  const expiry =
    take.next.expires === undefined
      ? "which does not expire"
      : `which expires ${redactAndSanitizeForDisplay(localTimeText(take.next.expires))}`;
  log.info(
    "took this invitation into the configuration at " +
      `${shownPath(configPath)}: ` +
      "replaced the shared secret in " +
      `${shownPath(take.kept.store.location)} ` +
      `with the invitation's, ${expiry}; ${relayNote}`,
  );
  if (take.keptSettings.length > 0)
    log.info(
      "the configuration keeps its own " +
        new Intl.ListFormat("en", { type: "conjunction" }).format(
          take.keptSettings.map(({ setting }) => KEPT_SETTING_LABEL[setting]),
        ) +
        ", which this invitation names differently.",
    );
  if (take.retainModeSettings !== undefined)
    log.info(
      "set " +
        new Intl.ListFormat("en", { type: "conjunction" }).format(
          take.retainModeSettings.map(
            (setting) => `connection.options.${setting}`,
          ),
        ) +
        " to true, as this invitation requires.",
    );
  if (runsNext) return;
  log.info(
    take.next.expires === undefined
      ? "Run 'alcove exchange' to use the new secret."
      : "Run 'alcove exchange' before the new secret expires.",
  );
}

/**
 * `accepted` with this party's own side of the cardinality as the kept
 * configuration states it, which governs every run from that file.
 * {@link reconcileAcceptConfig} refuses a value the terms cannot hold.
 */
function withKeptDeduplicate(
  accepted: AcceptedInvitationTerms,
  kept: ExchangeSpec,
): AcceptedInvitationTerms {
  return {
    ...accepted,
    linkageTerms: {
      ...accepted.linkageTerms,
      deduplicate: kept.linkageTerms.deduplicate,
    },
  };
}

/** What a take in place refused on a terms difference tells the operator. */
const KEPT_TERMS_DIFFER_REMEDY = `This invitation is not taken into it or its key. ${NEW_EXCHANGE_STEPS}`;

/**
 * What a kept configuration refused on its `linkage_terms.output` tells the
 * operator. A take names the new-exchange steps first, as for any other terms
 * difference.
 */
function keptOutputRemedy(takesInvitation: boolean, retryWith: string): string {
  const why =
    "They do not agree on who gets the result, so every exchange from this " +
    "file would be refused.";
  const edit =
    "change each setting below in the file to the value required, then " +
    `retry with ${retryWith}.`;
  return takesInvitation
    ? `${why} ${KEPT_TERMS_DIFFER_REMEDY} To take it into this file ` +
        `instead, ${edit}`
    : `${why} To fix it, ${edit} To leave the file as it is, pass ` +
        "--config-file to write elsewhere.";
}

/**
 * The step settings Alcove ignores in `existing`'s linkage terms, each named
 * with its linkage key, where deleting them leaves no difference from
 * `accepted`; otherwise none.
 */
function ignoredSettingsAloneDiffer(
  existing: ExchangeSpec,
  accepted: LinkageTerms,
): string[] {
  const named = unusableTransformSteps(existing.linkageTerms, {
    nameIgnoredSettings: true,
  })
    .filter(({ ignoredSetting }) => ignoredSetting)
    .map(({ name }) => name);
  if (named.length === 0) return [];
  const left = diffKeptLinkageTerms({
    existing: {
      ...existing,
      linkageTerms: withoutIgnoredTransformSettings(existing.linkageTerms),
    },
    accepted,
    log: { info: () => {} },
  });
  return left.length === 0 ? named : [];
}

/** The step comes first, since a long list is cut at its end. */
function ignoredSettingRemedy(named: string[], retryWith: string): string {
  return (
    "Delete every setting Alcove does not have, and any params line left " +
    "empty, from linkage_terms in this file, then retry with " +
    `${retryWith}. The file holds ${listedSettings(named)}`
  );
}

/**
 * Reconcile a pre-existing configuration file against an acceptance, which
 * keeps it where it agrees with the invitation (and, online, the URL).
 *
 * @returns why every exchange after accepting would be refused, over the
 *   configuration's `linkage_terms.output`, or an invitation under which
 *   neither party expects output or whose legal agreement has expired: the
 *   caller refuses to run on it, and warns of it where it only writes files.
 * @throws {UsageError} before the prompt and any network activity, when the
 *   configuration disagrees, showing what to resolve, or when its own
 *   `linkage_terms.deduplicate` is one the invitation's terms cannot hold.
 */
function reconcileAcceptConfig(params: {
  configPath: string;
  /**
   * The configuration already at `configPath` as {@link openKeptAcceptance} read
   * it, or `undefined` where none is there. Passed in rather than read here so
   * the label this acceptance runs under and the terms compared below come from
   * one read of one file.
   */
  existing: ExchangeSpec | undefined;
  token: InvitationToken;
  /** This party's label, which `myTerms` states. */
  identity: string;
  myTerms: LinkageTerms;
  target?: RunnableConnectionConfig;
  /**
   * The invitation, where this acceptance takes it into the kept
   * configuration and its stored key: a terms difference then refuses the
   * take, with the new-exchange steps as its remedy, and so does any the
   * configuration's runs would meet as a terms change.
   */
  takenInvitation?: InvitationToken;
  log: ReturnType<typeof getLogger>;
}): RefusedRuns | undefined {
  const { configPath, existing, myTerms, target, takenInvitation, log } =
    params;
  const underInvitation = invitationRefusedRuns(
    myTerms,
    params.token.linkageTerms,
    existing === undefined ? undefined : configPath,
  );
  if (existing === undefined) return underInvitation;
  // A `target` connection is present only online, which is what decides the
  // source(s) every message here names.
  const { against, retryWith } = reconciliationSources(target !== undefined);

  const conflicts = diffKeptLinkageTerms({
    existing,
    accepted: myTerms,
    log,
  });

  const conn: { conflicts: ReconcileDiff[]; warnings: string[] } =
    target !== undefined
      ? diffConnectionAgainstTarget(existing.connection, target, configPath)
      : { conflicts: [], warnings: [] };

  const outputDifferences = outputDifferencesTheRunRefuses(
    existing.linkageTerms,
    params.token.linkageTerms,
    myTerms.output,
  );
  const listed = [
    ...conflicts,
    ...outputDifferences,
    ...(takenInvitation === undefined
      ? []
      : partnerDeduplicateDifferenceTheRunRefuses(
          existing,
          takenInvitation.linkageTerms,
        )),
  ];
  const ignored =
    conn.conflicts.length === 0 &&
    conflicts.length > 0 &&
    listed.length === conflicts.length
      ? ignoredSettingsAloneDiffer(existing, myTerms)
      : [];
  // The invitation's own refusal goes first: the other remedies are edits to
  // the file, which do not change it.
  if (conflicts.length + conn.conflicts.length > 0)
    throw (
      underInvitation?.refusal ??
      reconcileConflictError({
        configPath,
        against,
        retryWith,
        diffs: [...listed, ...conn.conflicts],
        ...(ignored.length > 0
          ? { remedy: ignoredSettingRemedy(ignored, retryWith) }
          : takenInvitation !== undefined && conn.conflicts.length === 0
            ? {
                remedy: conflicts.some(({ step }) => step !== undefined)
                  ? `${KEPT_TERMS_DIFFER_REMEDY} To take it into this file ` +
                    `instead, resolve the differences below, then retry with ` +
                    `${retryWith}.`
                  : KEPT_TERMS_DIFFER_REMEDY,
              }
            : {}),
      })
    );
  // After the comparisons above, which name the difference where there is one,
  // and before the output's: a file with deduplicate on cannot take the
  // expects_output: false that refusal may ask for.
  checkDecodedInvitation(params.token, {
    identity: params.identity,
    ownDeduplicate: existing.linkageTerms.deduplicate,
  });
  const outputRefusal =
    outputDifferences.length === 0
      ? undefined
      : reconcileConflictError({
          configPath,
          against: reconciliationSources(false).against,
          retryWith,
          diffs: listed,
          remedy: keptOutputRemedy(takenInvitation !== undefined, retryWith),
        });
  const refusal = underInvitation?.refusal ?? outputRefusal;
  if (takenInvitation !== undefined) {
    const others = termsDifferencesTheRunRefuses(
      termsStatingPayloadSendForRequest(
        { ...existing.linkageTerms, output: myTerms.output },
        existing.metadata,
        takenInvitation.linkageTerms.payload?.receive,
      ),
      takenInvitation.linkageTerms,
      existing.expectedPartnerDeduplicate,
    ).filter(
      (difference) => !underInvitation?.invitationReasons.includes(difference),
    );
    if (others.length > 0)
      throw refusal ?? termsTheRunWouldNotTakeError(others, configPath);
  }

  // A connection field that is "how you reach the same drop" (protocol, port,
  // credentials) may differ without aborting: it applies to this exchange only,
  // and the saved config is left unchanged by design -- this never clobbers the
  // user's stored connection block. Report the divergence so the user can
  // update the config themselves if they meant it to persist. A take runs
  // from the configuration as `alcove exchange` does, so there the URL's
  // differences do not apply and the connection flags apply to that run.
  if (conn.warnings.length > 0)
    log.info(
      `the connection details you specified differ from the saved ` +
        `configuration at ${shownPath(configPath)}; ` +
        (takenInvitation !== undefined
          ? "the exchange runs on the saved connection instead, with your " +
            "connection flags applied for this run, and the saved config " +
            "is left unchanged:\n"
          : "they apply to this exchange only and the saved config is left " +
            "unchanged:\n") +
        conn.warnings.map((w) => `  - ${w}`).join("\n"),
    );

  const refusedRuns =
    refusal === undefined
      ? undefined
      : {
          invitationReasons: underInvitation?.invitationReasons ?? [],
          // Under an invitation that gives neither party a result, the
          // values it requires are not ones to change to.
          settings:
            myTerms.output.expectsOutput || myTerms.output.shareWithPartner
              ? outputDifferences
              : [],
          refusal,
        };
  if (outputDifferences.length > 0) return refusedRuns;

  log.info(
    conn.warnings.length === 0
      ? `the existing configuration at ${shownPath(configPath)} matches ${against}; ` +
          "it will be reused with its connection and linkage settings unchanged."
      : `the existing configuration at ${shownPath(configPath)} will be reused with its ` +
          "connection and linkage settings unchanged; " +
          (takenInvitation !== undefined
            ? "the exchange runs on its own connection."
            : "the connection differences above apply to this exchange only."),
  );
  return refusedRuns;
}

// --- Linkage preflight -------------------------------------------------------

// Accept adopts only the inviter's linkage terms and infers its standardization
// and metadata from its own CSV (default type-based pipelines, which never remap a
// column onto a field whose type is absent), so it passes neither override to the
// shared check and relies on name inference -- which matches the acceptor's
// exchange-time satisfiability exactly. The override arguments exist for the
// exchange path, whose committed config can hold a remap or an explicit type,
// and for an acceptance that keeps a configuration declaring those blocks.
const INVITATION_PREFLIGHT_MESSAGING: LinkagePreflightMessaging = {
  source: "invitation",
  blockConsequence: RUN_BLOCK_CONSEQUENCE,
  blockRemedy:
    "or ask your partner for an invitation with different linkage terms.",
  termsStanding: "agreed",
};

/** {@link INVITATION_PREFLIGHT_MESSAGING} where no configuration is kept. */
const FIRST_ACCEPT_PREFLIGHT_MESSAGING: LinkagePreflightMessaging = {
  ...INVITATION_PREFLIGHT_MESSAGING,
  noConfigurationRemedy: `then accept again, ${INVITATION_PREFLIGHT_MESSAGING.blockRemedy}`,
};

/**
 * Refuse, before the terms are displayed, an acceptance whose input file lacks
 * a column the inviting party requests: the configuration it writes cannot
 * list that column to send, and the inviting party's terms exchange refuses a run
 * stating a send set without it. The names are the partner's, so each is
 * delimited ({@link quoteTermsValueList}) and the message is a
 * {@link UsageError}, not an `OperatorConfigError`, whose category promises
 * text of the operator's own.
 */
function refuseRequestedColumnsTheInputLacks(
  requestedColumns: ReadonlyArray<string>,
  inputColumns: ReadonlyArray<string>,
): void {
  const held = new Set(inputColumns);
  const missing = requestedColumns.filter((name) => !held.has(name));
  if (missing.length === 0) return;
  const shown = quoteTermsValueList(missing);
  throw new UsageError(
    missing.length > 1
      ? compatibilityMessage`the invitation requests columns your input file does not have ([${shown}]), and your partner's exchange refuses a run that does not send them. Add them to your input file and accept again, or ask your partner for an invitation that does not request them.`
      : compatibilityMessage`the invitation requests a column your input file does not have ([${shown}]), and your partner's exchange refuses a run that does not send it. Add it to your input file and accept again, or ask your partner for an invitation that does not request it.`,
  );
}

/** The next step an acceptance that wrote a runnable configuration states. */
const RUN_EXCHANGE_NEXT =
  "Run 'alcove exchange' with your input file to conduct the exchange.";

/** The `input` of a standardization entry whose column the operator names. */
const PLACEHOLDER_INPUT_COLUMN = "REPLACE_WITH_YOUR_COLUMN";

/** The folders a filedrop connection names by name alone, with each name. */
function foldersNotSet(
  connection: ConnectionConfig,
): Array<{ key: FolderKey; name: string }> {
  if (connection.channel !== "filedrop") return [];
  return FOLDER_KEYS.flatMap((key) => {
    const name = connection[key];
    return name !== undefined && isFiledropFolderName(name)
      ? [{ key, name }]
      : [];
  });
}

/**
 * The next step of an acceptance that wrote `folders` without their paths to
 * `configPath`. A name is the partner's, escaped here at the log sink, and is
 * no part of the command.
 */
function foldersNotSetNote(
  configPath: string,
  folders: ReadonlyArray<{ key: FolderKey; name: string }>,
): string {
  const one = folders.length === 1;
  const named = folders.map(({ key, name }) => {
    const shown = sanitizeForDisplay(quotedFolderName(name), {
      maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
    });
    return key === "path"
      ? `it ${shown}`
      : `the one you ${key === "inboundPath" ? "read from" : "write to"} ${shown}`;
  });
  return (
    `wrote config to ${shownPath(configPath)}. ` +
    `Your shared ${one ? "folder is" : "folders are"} not set yet: the ` +
    `invitation names ${named.join(" and ")}, without ` +
    `${one ? "its path" : "their paths"}. Before running 'alcove exchange', ` +
    `run this with the full path of your own folder in place of ${one ? "" : "each "}PATH:\n` +
    `  ${setFoldersCommand(
      configPath,
      folders.map(({ key }) => key),
    )}`
  );
}

/**
 * The next step of an acceptance whose terms match on a column type no input
 * column has, or on common ID fields nothing gives a column: set each in the
 * configuration written, then `alcove exchange`. A field's name is the
 * partner's, escaped here at the log sink, one per line.
 * Where that is what stopped an acceptance that would have run, it says so
 * first.
 */
function columnTypesNote(params: {
  columnSettingsToMake: ColumnSettingsLeft;
  configPath: string;
  stoppedForThem: boolean;
}): string {
  const types = params.columnSettingsToMake.types.join(" or ");
  const stopped = params.stoppedForThem
    ? "this acceptance did not run the exchange: "
    : "";
  const { fields } = params.columnSettingsToMake;
  if (fields.length > 0)
    return (
      `${stopped}nothing states which column of your input file each of these ` +
      `${types} fields of the invitation reads:\n` +
      fields
        .map((name) => `  - ${redactAndSanitizeForDisplay(name)}\n`)
        .join("") +
      `In ${shownPath(params.configPath)}, find each field's entry in the ` +
      "standardization block by its output, and set its input to the name of " +
      `your column. In the metadata block, set type: ${types} and role: ` +
      "linkage on each of those columns. Then run 'alcove exchange' with " +
      "your input file."
    );
  return (
    `${stopped}the invitation's terms match on a column of type ${types}, and no column ` +
    "of your input file has that type. In the metadata block of " +
    `${shownPath(params.configPath)}, set type: ${types} and role: linkage on ` +
    "the column to match on, then run 'alcove exchange' with your input file."
  );
}

/**
 * The next step of an acceptance whose configuration -- the one it wrote, or
 * the one it kept -- does not send a column the inviting party requests: name
 * each such column and the edit that sends it, and each column it sends that
 * the inviting party does not request and the edit that stops it, then `alcove
 * exchange`. Where that is what stopped an acceptance that would have run, it
 * says so first. Each name is escaped here at the log sink, since the partner
 * chose the requested ones, and is on a line of its own so a name holding a
 * separator stays one. `keptColumns` are a kept configuration's.
 */
function requestedColumnsNote(params: {
  unsentRequestedColumns: ReadonlyArray<string>;
  unrequestedSentColumns: ReadonlyArray<string>;
  configPath: string;
  stoppedForThem: boolean;
  keptColumns: KeptColumns | undefined;
}): string {
  const { unrequestedSentColumns, configPath, stoppedForThem } = params;
  const { unsentRequestedColumns, keptColumns } = params;
  const listed = (names: ReadonlyArray<string>): string =>
    names.map((name) => `  - ${redactAndSanitizeForDisplay(name)}\n`).join("");
  const configuration =
    (keptColumns !== undefined
      ? "the existing configuration at "
      : "the configuration written to ") + shownPath(configPath);
  const { edit, lines, runStated } = editForRequestedColumns(
    unsentRequestedColumns,
    keptColumns,
    configPath,
  );
  return (
    (stoppedForThem
      ? "this acceptance did not run the exchange: your partner's run " +
        "refuses an exchange that does not send the columns it requests " +
        `from you, and ${configuration} does not send these:\n`
      : `the invitation requests columns from you that ${configuration} ` +
        "does not send:\n") +
    listed(unsentRequestedColumns) +
    edit +
    (unrequestedSentColumns.length > 0
      ? ". Your partner's run also refuses a column it does not request, and " +
        `that configuration sends these:\n${listed(unrequestedSentColumns)}` +
        "Set is_payload: false on each of these"
      : "") +
    (!runStated
      ? ", then run 'alcove exchange' with your input file at the agreed time."
      : unrequestedSentColumns.length > 0
        ? " before you run it again."
        : ".") +
    (lines === undefined ? "" : `\n${lines.text}`)
  );
}

/** How {@link requestedColumnsNote}'s configuration comes to send `names`. A
 * kept one takes {@link sendColumnsEdit}'s step, which can write a file. With
 * no input read, the step for a column its `metadata` block does not list is
 * the next run, which writes the lines: `runStated` is whether `edit` says so. */
function editForRequestedColumns(
  names: ReadonlyArray<string>,
  keptColumns: KeptColumns | undefined,
  configPath: string,
): SendColumnsEdit & { runStated: boolean } {
  if (keptColumns === undefined)
    return {
      edit:
        "They are listed in its metadata block with is_payload: false. Set " +
        "is_payload: true on each one you agreed to send",
      lines: undefined,
      runStated: false,
    };
  const { run, ...blocks } = keptColumns;
  const kept = { path: configPath, ...blocks };
  const agreed = `If you agreed to send ${names.length === 1 ? "it" : "them"}, `;
  if (run !== undefined) {
    const { edit, lines } = sendColumnsEdit(
      names,
      run,
      kept,
      writeFileOwnerOnly,
    );
    return { edit: agreed + edit, lines, runStated: false };
  }
  const { unlisted, edit } = sendListedColumnsEdit(names, kept);
  if (unlisted.length === 0)
    return { edit: agreed + edit, lines: undefined, runStated: false };
  return {
    edit:
      `${agreed}${edit === "" ? "" : `${edit}, and `}run 'alcove exchange' ` +
      "with your input file. Before it connects, that run writes the lines " +
      `to add${edit === "" ? "" : " for the others"}, then goes on without ` +
      "waiting: stop it, add the lines, and run it again. Your partner's run " +
      "refuses an exchange that does not send the columns it requests",
    lines: undefined,
    runStated: true,
  };
}

const ACCEPT_PROVISIONING_COMMAND: OfflineProvisioningCommand = {
  writingFor: "this acceptance",
  rerun: "accept the invitation again",
};

// --- Handler -----------------------------------------------------------------

/**
 * Whether the operator answers yes to `question`, asked before anything is
 * written.
 *
 * @throws {UsageError} where standard input ends unanswered.
 */
async function confirmAtPrompt(question: string): Promise<boolean> {
  const answer = await promptConfirmOrClosed(question);
  if (answer === "closed")
    throw new UsageError(
      "standard input ended at the question above, so it was not " +
        "answered and no files were written. " +
        ACCEPT_CONSENT_REMEDY,
    );
  return answer === "yes";
}

export async function handler(argv: Arguments): Promise<void> {
  let closeLogging: (() => void) | undefined;
  try {
    await runOrExit("accept", async () => {
      // Inside runOrExit, so an invalid option (e.g. an unrecognized
      // --log-level) takes the same error->exit path as everything else.
      const options = parseCommonBootstrapArgs(argv);
      const { log, writePlainLine, close } = configureLogging({
        logLevel: options.logLevel,
        logFile: options.logFile,
        name: "accept",
      });
      closeLogging = close;
      const positionals = (argv["args"] as Array<string> | undefined) ?? [];
      // This command sets unknown-options-as-args (so a `-`-leading invitation
      // survives as a positional), which also lets a mistyped `--flag` reach the
      // positionals rather than the top-level strictOptions; reject it here,
      // before the invitation decode, any connection, or any file write.
      assertNoUnknownOptions(positionalsBeforeDoubleDash(argv, positionals));
      const identityFile =
        argv["identity-file"] !== undefined
          ? (singleValue(argv, "identity-file") as string)
          : undefined;
      if (argv["review-only"] === true) {
        const invitation = reviewOnlyInvitation(
          positionals,
          argv["consent-to-terms"] === true,
        );
        warnIfCommandLineHoldsLiteralCredential(
          commandLineLiteralCredentials(
            argv,
            undefined,
            BOOTSTRAP_CREDENTIAL_FLAGS,
            { value: invitation },
          ),
          log,
        );
        await reviewInvitationOnly(
          invitation,
          (line) => process.stdout.write(`${line}\n`),
          (token, refused) =>
            reviewKeptConfiguration({
              token,
              options,
              identityFile,
              log,
              refused,
            }),
        );
        return;
      }
      const resolved = resolveAcceptPositionals(positionals);
      // No event stream opens here: whether this acceptance runs an exchange
      // is known only once the invitation decodes, the input is read, and the
      // operator consents, so the stream opens at that decision below and an
      // acceptance that stops writes nothing to fd 3. The exception is the
      // pre-contact memory check's refusal, raised only for an acceptance
      // that would run.
      const url = resolved.mode === "online" ? resolved.url : undefined;
      assertBootstrapUrlPasswordStorable(argv, url);
      warnIfCommandLineHoldsLiteralCredential(
        commandLineLiteralCredentials(argv, url, BOOTSTRAP_CREDENTIAL_FLAGS, {
          value: resolved.invitation,
        }),
        log,
      );
      // --consent-to-terms records advance consent to the invitation's terms and
      // bypasses the confirmation prompt for unattended runs. Read as `=== true`
      // so an absent flag (a hand-built argv in tests, or a parse that did not set
      // it) is a definite false rather than undefined. A boolean option may be
      // repeated, so it is read directly, not via singleValue.
      const consentToTerms = argv["consent-to-terms"] === true;
      // Refused, not read as a decline, so an unattended acceptance fails visibly.
      if (!consentToTerms && process.stdin.isTTY !== true) {
        // A configuration already at the path names this party, so only an
        // acceptance writing a new one lacks a name without --identity.
        const unnamed =
          isUnnamedSuppliedIdentity(options.identity) &&
          detectFileConflicts([options.configFile]).length === 0;
        throw new UsageError(
          unnamed
            ? suppliedTemplateLead(options.identity) +
                ACCEPT_NEEDS_TERMINAL_OR_BOTH_FLAGS
            : ACCEPT_NEEDS_TERMINAL,
        );
      }
      const csvDelimiter = csvDelimiterFlag(argv);
      const allowedBlankColumns = allowBlankColumnFlag(argv);
      const keyStoreConfig = keyStoreFromFlags(argv);
      const exchangeOnly: ExchangeOnlyFlags = {
        includeMatchingKey: argv["include-matching-key"] as boolean | undefined,
        sweepExchangeFiles: argv["sweep-exchange-files"] === true,
        forceRetainSweep: argv["force-retain-sweep"] === true,
      };
      // All validation runs before the prompt: the user is never asked to confirm
      // an invitation, URL, or input file that has not validated, and the prompt
      // itself runs inside runOrExit so a stdin error exits cleanly rather than
      // crashing. consentToTerms also lets a `-` input read the CSV from stdin
      // (the prompt that otherwise owns stdin is skipped).
      const ready = await validateAccept({
        resolved,
        options,
        consentToTerms,
        csvDelimiter,
        ...(allowedBlankColumns !== undefined && { allowedBlankColumns }),
        ...(keyStoreConfig !== undefined && { keyStoreConfig }),
        // A hand-built argv without the key is the default, a run.
        run: argv["run"] !== false,
        ...(typeof argv["deduplicate"] === "boolean"
          ? { ownDeduplicate: argv["deduplicate"] }
          : {}),
        ...(argv["folder-path"] !== undefined
          ? { folderPath: singleValue(argv, "folder-path") as string }
          : {}),
        keepUrlFolder: argv["keep-url-folder"] === true,
        ...(identityFile !== undefined && { identityFile }),
        exchangeOnly,
        log,
        // The identity question is asked exactly where the consent question is:
        // at a terminal, and only where --consent-to-terms has not declared the
        // run unattended. That is the same resolution the `-` CSV takes rather
        // than a rule of its own -- with the consent prompt running, stdin is
        // this session's; with it skipped, stdin may be the CSV and nothing
        // here may read it. Both questions then belong to one interactive
        // session, this one asking who the operator is before the terms they
        // answer for are shown.
        ...(process.stdin.isTTY === true && !consentToTerms
          ? {
              askIdentity: () => askIdentityAtPrompt(ACCEPT_IDENTITY_QUESTION),
              askToSign: (offered: OfferedSigningKey) => {
                const { lines, question } = signingKeyOfferPrompt(offered);
                for (const line of lines) writePromptLine(line);
                return confirmAtPrompt(question);
              },
            }
          : {}),
      }).catch((error: unknown) => {
        // Only an acceptance that runs an exchange raises either, and the
        // exit boundary writes the terminal event to the opened stream.
        const kind = failureCauseOf(error)?.kind;
        if (kind === "memory-shortfall" || kind === "matching-column-blank")
          openEventStream(options.eventStream);
        throw error;
      });
      // The acceptor's own outbound-send set: the columns this party will disclose
      // to the partner for matched records, derived from its own resolved metadata
      // via the same isDisclosedToPartner predicate preparePayload transmits on, so
      // the prompt cannot overstate what leaves this machine.
      //
      // A running acceptance reads it off the PREPARED exchange -- the very object
      // this invocation transmits from -- rather than off the written spec, so the
      // set shown is the set sent. The offline path has no prepared exchange to
      // read: it writes a configuration and stops, so an acceptance given no input
      // file holds no metadata to read the set off, and the display
      // forward-references it.
      const ownMetadata =
        ready.mode === "offline"
          ? ready.dataSpec.metadata
          : ready.prepared.metadata;
      const ownOutboundSend =
        ownMetadata !== undefined
          ? disclosedColumnNames(ownMetadata)
          : undefined;
      const ownColumnByField =
        ownMetadata !== undefined && resolved.input !== undefined
          ? matchedFieldColumns(
              ownMetadata,
              ready.token.linkageTerms,
              ready.dataSpec.standardization?.filter(
                ({ input }) => input !== PLACEHOLDER_INPUT_COLUMN,
              ),
            )
          : undefined;
      // The coordination server this acceptance will dial itself, stated above
      // the terms and again in the question: on this path confirming is what
      // connects and transmits, and the locator is the invitation's rather than
      // anything the operator typed. The endpointRun path alone -- the
      // URL-driven mode's server is the URL the operator gave it, and an
      // acceptance that writes a configuration and stops dials nothing.
      const runsExchangeThrough =
        ready.mode === "endpointRun" ? ready.brokerAuthority : undefined;
      const keptRun = ready.mode === "offline" ? ready.keptRun : undefined;
      const keptRunWrites =
        ready.mode === "online" ? ready.keptRunWrites : keptRun?.writes;
      const endpointDirectories =
        ready.mode !== "endpointRun" && ready.endpointDirectories !== undefined
          ? {
              directories: ready.endpointDirectories,
              runsExchange: ready.mode === "online" || keptRun !== undefined,
              keptRun: keptRun !== undefined,
              replacesUrlPath:
                ready.mode === "online" || ready.connectionFromUrl,
            }
          : undefined;
      // Rendered through a sink that knows whether the prompt below will run: when
      // it will, the terms reach the terminal it asks on even when the operator
      // routed diagnostics to a --log-file or above info, so consent is never asked
      // for terms this run did not show. --consent-to-terms asks nothing, so its
      // surface stays plain diagnostic output on the routing the operator chose.
      const consentSurface = consentSurfaceSink({
        log,
        toPromptStream: !consentToTerms,
      });
      const keptConfigurationTake =
        ready.mode === "offline" ? ready.keptConfigurationTake : undefined;
      const configPathOnSurface = shownPath(options.configFile);
      const ownTerms = ready.accepted.linkageTerms;
      displayInvitation({
        token: ready.token,
        ownOutboundSend,
        emit: consentSurface,
        promptFollows: !consentToTerms,
        runsExchangeThrough,
        endpointDirectories,
        allowedRelays: ready.allowedRelays,
        pinReplacement: ready.pinReplacement,
        partnerSigns: ready.partnerSigns === true,
        signingKeyElsewhere: ready.signingKeyElsewhere === true,
        ...(ready.firstPin !== undefined && { firstPin: ready.firstPin }),
        ...(ownColumnByField !== undefined && { ownColumnByField }),
        ownSideGrouped: ownTerms.deduplicate,
        ...(keptConfigurationTake !== undefined
          ? {
              keptConfigurationTake: {
                take: keptConfigurationTake,
                configPath: configPathOnSurface,
                keyLocation: shownPath(
                  keptConfigurationTake.kept.store.location,
                ),
                ...(ready.signing?.savedIdentityFile !== undefined && {
                  signingIdentityFile: shownPath(
                    ready.signing.savedIdentityFile,
                  ),
                }),
                ...(ready.signing?.defaultIdentityFile !== undefined && {
                  signingIdentityDefault: shownPath(
                    ready.signing.defaultIdentityFile,
                  ),
                }),
                signingIdentityMade: ready.signing?.makesKey === true,
                runsExchange: keptRun !== undefined,
                ...(keptRun !== undefined && { runWrites: keptRun.writes }),
              },
            }
          : keptRunWrites !== undefined
            ? {
                keptRunWrites: {
                  configPath: configPathOnSurface,
                  writes: keptRunWrites,
                },
              }
            : {}),
        beforeRepeatedFacts: () => {
          if (keptRun !== undefined) {
            displayKeptRunNotices(keptRun, consentSurface, log);
            return;
          }
          if (ownTerms.deduplicate)
            displayOwnGrouping(consentSurface, ownTerms);
          if (ready.mode === "online" && ready.reuseExistingConfig)
            displayFileSyncNotices(ready.connection, consentSurface);
        },
      });
      const refusedRunsLines =
        ready.mode === "offline" && ready.refusedRuns !== undefined
          ? refusedRunsWarnings(ready.refusedRuns, options.configFile)
          : [];
      // Ahead of the question too, which may replace a working secret.
      if (!consentToTerms)
        for (const line of refusedRunsLines) consentSurface(line);
      // With --consent-to-terms, skip the prompt and proceed on the recorded
      // advance consent. Log the bypass so an unattended run's own log shows the
      // human checkpoint was satisfied ahead of time, not silently absent.
      let confirmed: boolean;
      if (consentToTerms) {
        log.info(
          "--consent-to-terms given: proceeding on advance consent without the " +
            "confirmation prompt.",
        );
        confirmed = true;
      } else {
        // The question names what answering yes does. Where this acceptance runs
        // the exchange through the invitation's coordination server it also
        // states that server, escaped at this sink as it is at the display's:
        // the terms run past a screen, so the locator stated above them has
        // scrolled away by the time the question arrives, and this is the line
        // that has not.
        confirmed = await confirmAtPrompt(
          runsExchangeThrough !== undefined
            ? "Accept this invitation and run the exchange now, through " +
                `${renderDialedBroker(runsExchangeThrough)}?`
            : ready.mode === "online"
              ? endpointDirectories !== undefined
                ? "Accept this invitation and run the exchange now, in the " +
                  "directories named above?"
                : "Accept this invitation and run the exchange now?"
              : keptConfigurationTake !== undefined
                ? keptRun !== undefined
                  ? "Accept this invitation, replace your stored shared " +
                    "secret, and run the exchange now?"
                  : "Accept this invitation and replace your stored shared secret?"
                : keptRun !== undefined
                  ? "Accept this invitation and run the exchange now?"
                  : "Accept this invitation and write configuration?",
        );
      }
      if (!confirmed) {
        // The answer goes back through the surface's own sink rather than the
        // logger: it is what became of the question, so it belongs on the terminal
        // that asked whatever the operator set --log-level to. That is also what
        // tells a decline from an acceptance at a level showing neither's log
        // lines -- an acceptance goes on to write files and run, a decline says
        // this and stops, and both exit 0.
        consentSurface("invitation declined; no files were written");
        return;
      }

      const run: AcceptCommandRun = {
        options,
        log,
        writePlainLine,
        consentToTerms,
        keyStoreConfig,
        exchangeOnly,
      };
      if (ready.mode !== "offline") await runAcceptedExchange(ready, run);
      else if (ready.keptConfigurationTake !== undefined)
        await takeIntoKeptConfiguration(
          ready,
          ready.keptConfigurationTake,
          run,
        );
      else await writeAcceptedFiles(ready, run);
      for (const line of refusedRunsLines) log.warn(line);
    });
  } finally {
    closeLogging?.();
  }
}

/** The command line and the output an accepted invitation is carried out with. */
interface AcceptCommandRun {
  options: CommonBootstrapOptions;
  log: ReturnType<typeof getLogger>;
  writePlainLine: (line: string) => void;
  consentToTerms: boolean;
  keyStoreConfig: KeyStoreConfig | undefined;
  exchangeOnly: ExchangeOnlyFlags;
}

/**
 * The edits `signing` makes to the kept configuration at `configPath`,
 * through `alcove config set`'s own write; none where this acceptance turns
 * no signing on.
 */
function signingEdits(
  signing: AcceptSigning | undefined,
  configPath: string,
): SettingEdit[] {
  if (signing === undefined) return [];
  return [
    ...(signing.identityFile === undefined || signing.keptByConfiguration
      ? []
      : [
          ownSettingEdit(configPath, {
            setting: ownSetting("signing.identity_file"),
            label: "--identity-file",
            value: signing.identityFile,
          }),
        ]),
    ownSettingEdit(configPath, {
      setting: ownSetting("signing.mode"),
      label: "signing.mode",
      value: "certificate",
    }),
  ];
}

/** The key paths {@link writeSigning} writes. */
function signingWrites(
  signing: AcceptSigning | undefined,
  configPath: string,
): Array<readonly string[]> {
  return signingEdits(signing, configPath).map(({ keyPath }) => keyPath);
}

function writeSigning(
  signing: AcceptSigning | undefined,
  configPath: string,
): void {
  if (signing !== undefined)
    persistOwnSettings(configPath, () => signingEdits(signing, configPath));
}

/**
 * Run the exchange an acceptance was validated for, in either running mode.
 * What differs between the two is where the connection came from -- the
 * acceptance's own URL, or the invitation's webrtc endpoint -- and
 * {@link validateAccept} decided that; the configuration, key file, record,
 * result, and every consent record are written identically.
 */
async function runAcceptedExchange(
  ready: OnlineAcceptReady | EndpointRunAcceptReady,
  run: AcceptCommandRun,
): Promise<void> {
  const {
    options,
    log,
    writePlainLine,
    consentToTerms,
    keyStoreConfig,
    exchangeOnly,
  } = run;
  const { signing } = ready;
  const { inviterSigningFingerprint } = ready.accepted;
  // Opened at the decision to run, ahead of every step that can fail
  // from here, so each such failure ends the stream with its terminal
  // event.
  const eventStream = openEventStream(options.eventStream);
  const keptSigning = ready.mode === "online" ? ready.keptSigning : undefined;
  const namesKeptServer = ready.mode === "online" && ready.namesKeptServer;
  // Where the invitation states no fingerprint, a run signing from the
  // kept configuration records the pin its first contact adopts unless
  // the file has one, so it takes the checks `alcove exchange` makes
  // before contact.
  const adoptsPinInto =
    inviterSigningFingerprint === undefined ? keptSigning?.settings : undefined;
  if (ready.reuseExistingConfig) {
    assertPartnerFingerprintRecordable(adoptsPinInto, options.configFile);
    // The run writes a kept configuration here and after it has made
    // contact; a value it writes that the file reaches through a YAML
    // anchor, alias, or merge key is refused before the first write.
    assertRunConfigWritesUnanchored(options.configFile, [
      ...(inviterSigningFingerprint !== undefined
        ? [["signing", "partner_fingerprint"]]
        : []),
      ...signingWrites(signing, options.configFile),
      ...exchangeRunConfigWrites({
        connection: ready.connection,
        signing: adoptsPinInto,
        linkageTerms: ready.dataSpec.linkageTerms,
        acceptanceRecordWritten: true,
        hostKeyPinWritten: namesKeptServer,
      }),
    ]);
  }
  // Ahead of the first write; the run's own check of the folder comes after
  // the pin, the signing settings and any new signing key are written.
  if (ready.output !== undefined) preflightOutputFolder(ready.output, log);
  const signsWith = await signing?.signsWith();
  // A kept configuration takes the pin here, before the run contacts
  // anything, as the offline acceptance's does: the run touches a kept
  // configuration only after the terms exchange saved the rotated key,
  // so a run stopped before then would leave the pin unwritten.
  if (ready.reuseExistingConfig && inviterSigningFingerprint !== undefined) {
    writeAcceptedPin(
      ACCEPT_PROVISIONING_COMMAND,
      options.configFile,
      inviterSigningFingerprint,
      log,
    );
  }
  if (ready.reuseExistingConfig && signing !== undefined)
    refuseLocalWriteFault(
      ACCEPT_PROVISIONING_COMMAND,
      { what: "your signing settings into the configuration" },
      () => writeSigning(signing, options.configFile),
    );
  const keptKeyStore = ready.keyStore;
  const acceptorSigning =
    signsWith !== undefined
      ? {
          persist: signsWith,
          ...(signing?.identityFile !== undefined && {
            identityFile: signing.identityFile,
          }),
        }
      : keptSigning?.run;
  const { outcome, configWriteError } = await runOnlineBootstrap({
    connection: ready.connection,
    dataSpec: ready.reuseExistingConfig
      ? ready.dataSpec
      : withKeyStoreConfig(ready.dataSpec, keyStoreConfig),
    prepared: ready.prepared,
    sharedSecret: ready.token.sharedSecret,
    // Pass the invitation's expiry through unchanged; authenticateConnection
    // re-checks it before the key exchange, and the terms exchange before
    // each side's store.
    expires: ready.token.expires,
    ...(ready.mode === "online" && {
      tokenMaxAgeDays: ready.tokenMaxAgeDays,
    }),
    keyPath: options.keyFile,
    configPath: options.configFile,
    output: ready.output,
    // The delimiter the acceptance settled on: the flag's, or a kept
    // configuration's where the command line named none.
    csvDelimiter: ready.dataSpec.csvDelimiter,
    sweepExchangeFiles: exchangeOnly.sweepExchangeFiles,
    forceRetainSweep: exchangeOnly.forceRetainSweep,
    outboundPathFlag: options.outboundPath,
    // The inviter may have waited since it made the invitation. An age the
    // operator set still applies.
    meetYoungestPartnerHello:
      ready.connection.channel !== "webrtc" &&
      ready.connection.options?.ignoreFilesOlderThanMs === undefined,
    verbosity: options.verbosity,
    loggerName: "accept",
    logFile: options.logFile,
    writeRecord: options.record,
    eventStream,
    reuseExistingConfig: ready.reuseExistingConfig,
    keptIdentityFile: ready.keptIdentityFile,
    keptTerms: ready.keptTerms,
    settingOptions: connectionFlagsGiven(options),
    namesKeptServer,
    keptHostKeyPin: ready.mode === "online" ? ready.keptHostKeyPin : undefined,
    writeWithoutRenamingNoticeShown:
      ready.mode === "online" && ready.reuseExistingConfig,
    provision:
      options.serverProvisionRead ??
      (ready.mode === "online" ? ready.keptProvision : undefined),
    ...(ready.mode === "online" ? { credentials: ready.credentials } : {}),
    ...(keptKeyStore !== undefined ? { keyStore: keptKeyStore } : {}),
    // Asked where the acceptance was: at a terminal, and not under
    // --consent-to-terms, which declares the run unattended.
    interactive: process.stdin.isTTY === true && !consentToTerms,
    writePlainLine,
    // Record the invitation's declared cardinality side in the acceptance
    // hook's first write, and refresh it in place under reuse, so a later
    // `alcove exchange` from this configuration refuses a partner
    // presenting a value this acceptance did not consent to. The
    // in-memory binding set on `prepared` covers only this single run.
    expectedPartnerDeduplicate: ready.accepted.expectedPartnerDeduplicate,
    ...(inviterSigningFingerprint !== undefined
      ? { inviterSigningFingerprint }
      : {}),
    ...(acceptorSigning !== undefined && { acceptorSigning }),
  });
  // The summary only; the exit code a failed persistence implies was set
  // where that persistence was lost, so nothing here can raise or lower it.
  logOnlineBootstrapOutcome(log, {
    outcome,
    configFile: options.configFile,
    keyFile: options.keyFile,
    ...(keptKeyStore !== undefined ? { keyStore: keptKeyStore } : {}),
    configWriteError,
    reuseExistingConfig: ready.reuseExistingConfig,
  });
}

/** What {@link writeKeptConfigurationRecords} did to the relay and the pin. */
interface KeptRecordsRefresh {
  relay: InvitationRelayRefresh;
  pin: AcceptedPinRefresh;
}

/**
 * Refuse, with nothing written, a value {@link writeKeptConfigurationRecords}
 * writes that the file at `keptConfigPath` reaches through a YAML anchor,
 * alias, or merge key.
 */
function assertKeptRecordsUnanchored(
  ready: OfflineAcceptReady,
  keptConfigPath: string,
  retainModeSettings: ReadonlyArray<RetainModeSetting> = [],
): void {
  const { signing } = ready;
  const { invitationRelay, inviterSigningFingerprint } = ready.accepted;
  assertRunConfigWritesUnanchored(
    keptConfigPath,
    [
      ["expected_partner_deduplicate"],
      ...invitationRelayWrites(keptConfigPath, invitationRelay),
      ...(inviterSigningFingerprint !== undefined
        ? [["signing", "partner_fingerprint"]]
        : []),
      ...signingWrites(signing, keptConfigPath),
      ...retainModeSettings.map((setting) => [
        "connection",
        "options",
        setting,
      ]),
    ],
    "writing the configuration or the key file",
  );
}

/**
 * Write what this acceptance records into the kept configuration at
 * `keptConfigPath`, leaving the rest of the user's config untouched. Each
 * caller writes the key after these, so a failure here leaves none behind.
 */
function writeKeptConfigurationRecords(
  ready: OfflineAcceptReady,
  keptConfigPath: string,
  retainModeSettings: ReadonlyArray<RetainModeSetting> = [],
): KeptRecordsRefresh {
  const { signing } = ready;
  const { invitationRelay, inviterSigningFingerprint } = ready.accepted;
  // Each write below is its own, so a path one of them would refuse
  // is refused here, before the first leaves the file changed.
  assertKeptRecordsUnanchored(ready, keptConfigPath, retainModeSettings);
  // The operator has just re-consented to THIS invitation's terms (the
  // prompt above, or --consent-to-terms, gates every write here), so
  // the machine-managed consent record is rewritten while the
  // connection and linkage blocks are kept: a prior value would
  // false-abort the next recurring exchange or bind it to terms nobody
  // consented to.
  persistExpectedPartnerDeduplicate(
    keptConfigPath,
    ready.accepted.expectedPartnerDeduplicate,
  );
  // The relay the terms review just showed is the one the kept
  // configuration's runs use: `invitation_relay` is refreshed from
  // this invitation, and the operator's own `turn`/`stun` are left
  // alone.
  const relay = persistInvitationRelay(keptConfigPath, invitationRelay);
  // A new invitation is how a pin changes, so the fingerprint it
  // states replaces the one on file; a token stating none leaves it.
  const pin =
    inviterSigningFingerprint !== undefined
      ? persistAcceptedPartnerFingerprint(
          keptConfigPath,
          inviterSigningFingerprint,
        )
      : "unchanged";
  writeSigning(signing, keptConfigPath);
  // Retain mode is bilateral, so an inviter keeping the exchange files
  // has the configuration's runs keep them too, as a new
  // configuration written from this invitation would.
  if (retainModeSettings.length > 0)
    persistOwnSettings(keptConfigPath, () =>
      retainModeSettings.map((setting) => ({
        keyPath: ["connection", "options", setting],
        label: `connection.options.${setting}`,
        value: true,
      })),
    );

  return { relay, pin };
}

/**
 * Take an accepted invitation into the kept configuration and the key stored
 * for it, then run the exchange from the two where the acceptance runs one.
 */
async function takeIntoKeptConfiguration(
  ready: OfflineAcceptReady,
  take: KeptConfigurationTake,
  run: AcceptCommandRun,
): Promise<void> {
  const { options, log, writePlainLine } = run;
  const { keptRun } = ready;
  const { invitationRelay, inviterSigningFingerprint } = ready.accepted;
  // Opened at the decision to run, as {@link runAcceptedExchange} opens it.
  const keptRunEventStream =
    keptRun !== undefined ? openEventStream(options.eventStream) : undefined;
  // Ahead of the writes, so a key that cannot be made leaves them unmade.
  assertKeptRecordsUnanchored(
    ready,
    options.configFile,
    take.retainModeSettings,
  );
  if (keptRun?.args.output !== undefined)
    preflightOutputFolder(keptRun.args.output, log);
  await ready.signing?.signsWith();
  // Widened by the assertion: the write callback assigns it, which
  // control-flow narrowing does not follow.
  let refresh = undefined as KeptRecordsRefresh | undefined;
  await writeKeptConfigurationTake({
    configPath: options.configFile,
    take,
    writeRecords: () =>
      refuseLocalWriteFault(
        ACCEPT_PROVISIONING_COMMAND,
        { what: "the configuration" },
        () => {
          refresh = writeKeptConfigurationRecords(
            ready,
            options.configFile,
            take.retainModeSettings,
          );
        },
      ),
    saveKey: async (store, next) => {
      if (store.kind === "file")
        refuseLocalWriteFault(
          ACCEPT_PROVISIONING_COMMAND,
          { what: "the key file" },
          () => saveKeyFile(store.location, next),
        );
      else await store.save(next);
    },
    onRestoreFailure: (err) =>
      log.warn(
        "could not write the configuration at " +
          `${shownPath(options.configFile)} ` +
          `back as it was (${sanitizeErrorForDisplay(err)}), so it may ` +
          "hold records of this invitation while its key holds the " +
          "secret it replaced. Accept the invitation again to finish " +
          "taking it in, before running 'alcove exchange'.",
      ),
  });
  if (refresh === undefined)
    throw new InternalConsistencyError(
      "internal error: the kept configuration's records were not refreshed",
    );
  logKeptConfigurationTakeOutcome({
    log,
    take,
    configPath: options.configFile,
    relayNote: keptConfigurationRelayNote(
      refresh.relay,
      invitationRelay !== undefined,
      take.retainModeSettings !== undefined,
    ),
    runsNext: keptRun !== undefined,
  });
  const takePinNotice =
    inviterSigningFingerprint !== undefined
      ? acceptedPinNotice(
          refresh.pin,
          inviterSigningFingerprint,
          options.configFile,
        )
      : undefined;
  if (takePinNotice !== undefined) log.info(takePinNotice);
  if (
    ready.unsentRequestedColumns.length > 0 &&
    log.getLevel() <= logLibrary.levels.INFO
  )
    log.info(
      requestedColumnsNote({
        unsentRequestedColumns: ready.unsentRequestedColumns,
        unrequestedSentColumns: ready.unrequestedSentColumns,
        configPath: options.configFile,
        stoppedForThem: ready.stop === "requestedColumns",
        keptColumns: ready.keptColumns,
      }),
    );
  if (ready.partnerSigns === true)
    log.info(
      partnerSignsNote({
        configPath: options.configFile,
        keyPath:
          take.kept.store.kind === "file"
            ? take.kept.store.location
            : undefined,
        stoppedForThem: ready.stop === "partnerSigns",
        keptConfiguration: true,
        namesIdentityFile: ready.keptNamesIdentityFile === true,
        keyElsewhere: ready.signingKeyElsewhere === true,
      }),
    );
  if (keptRun !== undefined)
    await runFromKeptConfiguration({
      options,
      run: keptRun,
      keyLocation: take.kept.store.location,
      log,
      writePlainLine,
      eventStream: keptRunEventStream,
    });
}

/**
 * Write an accepted invitation's configuration, or its records into the kept
 * one, and then its key where none is stored yet, and run the exchange from
 * the kept configuration where the acceptance runs one.
 */
async function writeAcceptedFiles(
  ready: OfflineAcceptReady,
  run: AcceptCommandRun,
): Promise<void> {
  const { options, log, writePlainLine, keyStoreConfig } = run;
  const { keptRun, signing } = ready;
  const { invitationRelay, inviterSigningFingerprint } = ready.accepted;
  // Opened at the decision to run, as {@link runAcceptedExchange} opens it.
  const keptRunEventStream =
    keptRun !== undefined ? openEventStream(options.eventStream) : undefined;
  if (ready.reuseExistingConfig) {
    assertReusedConfigPresent(options.configFile);
    assertKeptRecordsUnanchored(ready, options.configFile);
  }
  if (keptRun?.args.output !== undefined)
    preflightOutputFolder(keptRun.args.output, log);
  // Ahead of the writes, so a key that cannot be made leaves them unmade.
  await signing?.signsWith();
  const spec: ExchangeSpec = {
    connection: ready.connection,
    ...withKeyStoreConfig(ready.dataSpec, keyStoreConfig),
    // Persist the invitation's declared cardinality side so the later
    // `alcove exchange` holds the partner's presented value to it
    // (assertPresentedDeduplicateMatchesInvitation): offline accept's
    // enforcement happens at a separate invocation, so a declaration held
    // only in memory would bind nothing. The invitation's
    // linkage terms hold the INVITER's own side; this party's own value is
    // the mirror's false and is in `linkageTerms` in the spread above.
    expectedPartnerDeduplicate: ready.accepted.expectedPartnerDeduplicate,
    ...(inviterSigningFingerprint !== undefined
      ? {
          signing: acceptedSigningBlock(inviterSigningFingerprint, signing),
        }
      : {}),
  };
  // Widened by the assertion: the write callback assigns it, which
  // control-flow narrowing does not follow.
  let refresh = undefined as KeptRecordsRefresh | undefined;
  const reuse = (keptConfigPath: string): void => {
    refresh = writeKeptConfigurationRecords(ready, keptConfigPath);
  };
  // The expiry as the invitation states it, not shortened by a kept
  // token_max_age_days: the inviter's key is good until then.
  const acceptedKey: KeyFile = await invitedKeyContents(
    ready.token.sharedSecret,
    ready.token.expires,
  );
  const keyStore = ready.keyStore;
  let configPath: string;
  let keyLocation: string;
  if (keyStore !== undefined && !ready.reuseExistingConfig) {
    configPath = await provisionConfigAndStoredKey(
      ACCEPT_PROVISIONING_COMMAND,
      { write: spec },
      acceptedKey,
      keyStore,
      options.configFile,
    );
    keyLocation = keyStore.location;
  } else if (keyStore !== undefined) {
    configPath = options.configFile;
    assertReusedConfigPresent(configPath);
    // The records first and the key last, as for the key file, so a
    // failed record write leaves the store empty and this command can be
    // run again.
    refuseLocalWriteFault(
      ACCEPT_PROVISIONING_COMMAND,
      { what: "the configuration" },
      () => reuse(configPath),
    );
    await saveAcceptedKeyInStore(keyStore, acceptedKey);
    keyLocation = keyStore.location;
  } else {
    ({ configPath, keyPath: keyLocation } = provisionOfflineCommandFiles(
      ACCEPT_PROVISIONING_COMMAND,
      ready.reuseExistingConfig ? { reuse } : { write: spec },
      acceptedKey,
      { configPath: options.configFile, keyPath: options.keyFile },
    ));
  }

  if (ready.reuseExistingConfig) {
    if (refresh === undefined)
      throw new InternalConsistencyError(
        "internal error: the kept configuration's records were not refreshed",
      );
    log.info(
      `reused the existing configuration at ${shownPath(configPath)}; ` +
        (ready.refusedRuns === undefined
          ? "it already matches the invitation, so "
          : "") +
        keptConfigurationRelayNote(
          refresh.relay,
          invitationRelay !== undefined,
        ),
    );
  } else if (ready.seeded && ready.connection.channel === "webrtc")
    // A webrtc connection block is complete as seeded: the endpoint is the
    // whole locator and the channel authenticates from the shared secret, so
    // there is no credential for the operator to add before running it.
    log.info(
      `wrote config to ${shownPath(configPath)}, seeding the connection block from the ` +
        "invitation's endpoint; it needs no credentials of your own." +
        (ready.unsentRequestedColumns.length === 0 &&
        ready.columnSettingsToMake.types.length === 0
          ? ` ${RUN_EXCHANGE_NEXT}`
          : ""),
    );
  else if (ready.connectionFromUrl)
    log.info(
      `wrote config to ${shownPath(configPath)}, with the connection from the URL and your connection flags.` +
        (ready.unsentRequestedColumns.length === 0 &&
        ready.columnSettingsToMake.types.length === 0
          ? ` ${RUN_EXCHANGE_NEXT}`
          : ""),
    );
  else if (ready.ownSideFromFlags === true)
    log.info(
      `wrote config to ${shownPath(configPath)}, with the connection from the invitation's endpoint and your ` +
        "connection flags; review it before running 'alcove exchange'.",
    );
  else if (ready.seeded && foldersNotSet(ready.connection).length > 0)
    log.info(foldersNotSetNote(configPath, foldersNotSet(ready.connection)));
  else if (ready.seeded)
    log.info(
      `wrote config to ${shownPath(configPath)}, seeding the connection block from the ` +
        "invitation's endpoint; review it and add your own credentials " +
        `before running 'alcove exchange'. ${CONNECTION_BLOCK_NOTICE}`,
    );
  else
    log.info(
      `wrote config to ${shownPath(configPath)}; fill in the connection block before ` +
        `running 'alcove exchange'. ${CONNECTION_BLOCK_NOTICE}`,
    );
  if (ready.columnSettingsToMake.types.length > 0)
    log.info(
      columnTypesNote({
        columnSettingsToMake: ready.columnSettingsToMake,
        configPath,
        stoppedForThem: ready.stop === "columnTypes",
      }),
    );
  if (
    ready.unsentRequestedColumns.length > 0 &&
    log.getLevel() <= logLibrary.levels.INFO
  )
    log.info(
      requestedColumnsNote({
        unsentRequestedColumns: ready.unsentRequestedColumns,
        unrequestedSentColumns: ready.unrequestedSentColumns,
        configPath,
        stoppedForThem: ready.stop === "requestedColumns",
        keptColumns: ready.keptColumns,
      }),
    );
  if (ready.partnerSigns === true)
    log.info(
      partnerSignsNote({
        configPath,
        keyPath: keyStore !== undefined ? undefined : keyLocation,
        stoppedForThem: ready.stop === "partnerSigns",
        keptConfiguration: ready.reuseExistingConfig,
        namesIdentityFile: ready.keptNamesIdentityFile === true,
        keyElsewhere: ready.signingKeyElsewhere === true,
      }),
    );
  const pinNotice =
    inviterSigningFingerprint !== undefined
      ? acceptedPinNotice(
          refresh?.pin ?? "set",
          inviterSigningFingerprint,
          configPath,
        )
      : undefined;
  if (pinNotice !== undefined) log.info(pinNotice);
  log.info(
    keyStore !== undefined
      ? `saved the shared secret in ${shownPath(keyLocation)}.`
      : `wrote key file to ${shownPath(keyLocation)}. Keep it private.`,
  );
  if (keptRun !== undefined)
    await runFromKeptConfiguration({
      options,
      run: keptRun,
      keyLocation,
      log,
      writePlainLine,
      eventStream: keptRunEventStream,
    });
}

/**
 * Save `key` in `store`, the empty store a kept configuration's `key_store`
 * names, with the exclusive write `alcove exchange --invitation` makes, which
 * refuses a key stored there since the acceptance read the store.
 *
 * @throws {UsageError} for a key stored since.
 */
async function saveAcceptedKeyInStore(
  store: KeyStore,
  key: KeyFile,
): Promise<void> {
  try {
    await store.save(key, { exclusive: true });
  } catch (saveError) {
    const err = namingSecret(saveError, store.location);
    if (!(err instanceof KeyStoreWriteConflictError)) throw err;
    const message = messageWithOperatorText`${operatorSuppliedText(
      store.location,
    )} already holds a key, stored after this acceptance read it, so the invitation's secret was not saved there. Make sure no exchange is running from this configuration, then accept the invitation again.`;
    throw operatorUsageError(message);
  }
}

/**
 * Run the exchange from the kept configuration this acceptance has just
 * written into, as `alcove exchange` runs it on the same command line's
 * flags. The flag reports and the notices the consent surface already showed
 * are not repeated. A failure is reported with what the acceptance wrote and
 * the command that runs the exchange from it, then propagates with its own
 * exit code.
 */
async function runFromKeptConfiguration(params: {
  options: CommonBootstrapOptions;
  run: KeptRun;
  /** Where the key the run reads is stored, as the store names it. */
  keyLocation: string;
  log: ReturnType<typeof getLogger>;
  writePlainLine: (line: string) => void;
  eventStream: ReturnType<typeof openEventStream>;
}): Promise<void> {
  const { options, run, keyLocation, log } = params;
  try {
    await runExchangeFromConfiguration(run.args, {
      log,
      writePlainLine: params.writePlainLine,
      eventStream: params.eventStream,
      loggerName: "accept",
      inputRows: run.rows,
      noticesShownBeforeRun: true,
    });
  } catch (err) {
    log.error(
      "this acceptance wrote the invitation into the configuration at " +
        `${shownPath(options.configFile)} ` +
        "and the key in " +
        `${shownPath(keyLocation)} ` +
        "before the exchange began. To run the exchange again, use 'alcove " +
        "exchange' with your input file, not 'alcove accept'.",
    );
    throw err;
  }
}

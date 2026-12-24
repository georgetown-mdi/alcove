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
import { CONNECTION_BLOCK_NOTICE } from "@alcove/core/config/connectionGuidance";
import { parseExchangeSpec } from "@alcove/core/config/exchangeSpec";
import {
  MAX_NAME_LENGTH,
  reasonTermsCannotStateIdentity,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  assertCountOnlyTransmitsNoColumn,
  disclosedColumnNames,
  inferMetadata,
} from "@alcove/linkage-terms/metadata";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import { failureCauseOf } from "@alcove/core/failureCause";
import {
  certificateAuthorizesIdentity,
  computeCertificateFingerprint,
  signingKeyHandleFromIdentity,
} from "@alcove/core/records/signingIdentity";
import { matchedFieldColumns } from "@alcove/core/standardization";
import { getLogger } from "@alcove/untrusted-text/logger";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndRenderOperatorSuppliedText,
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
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
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { InvitationToken } from "@alcove/core/config/invitation";
import type { KeyStoreConfig } from "@alcove/core/config/keyStore";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { SemanticType } from "@alcove/linkage-terms/semanticType";
import type { SigningConfig } from "@alcove/core/config/signing";
import type { ExchangeDataSpec, PreparedExchange } from "@alcove/core/exchange";
import type { SigningIdentity } from "@alcove/core/records/signingIdentity";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";

import {
  acceptedSigningBlock,
  applyConnectionOverrides,
  assertPartnerFingerprintRecordable,
  assertRetainSweepGuard,
  assertRunConfigWritesUnanchored,
  csvDelimiterForRun,
  describeConfigSchemaError,
  errnoClause,
  exchangeRunConfigWrites,
  invitationRelayWrites,
  partnerPinReplacement,
  partnerSignsWhereYouDoNot,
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
  diffKeptLinkageTerms,
  type AcceptedInvitationTerms,
} from "../acceptedTermsRecords";
import { loadExistingCertificateModeIdentity } from "../certificateModeIdentity";
import {
  locateOwnSigningIdentity,
  namedIdentityFile,
  resolveNamedFile,
  signingIdentitySourceWords,
  warnOfSigningIdentityLocation,
} from "../signingIdentityLocation";
import type { SigningIdentityLocation } from "../signingIdentityLocation";
import { detectFileConflicts, expandTilde } from "../fileUtils";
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
  refuseInvitationNotTakenInPlace,
  refuseTermsTheRunWouldNotTake,
  refuseUsedSecret,
  retainModeSettingsTaken,
  takenKeyContents,
  takenSecretExpires,
  writeKeptConfigurationTake,
  type KeptConfigurationTake,
  type KeptKey,
  type RetainModeSetting,
} from "../keptConfigurationTake";
import {
  assertPathsSavable,
  pathsNameOneFile,
  pathToWriteInConfigFile,
  resolveConfigFilePath,
} from "../config/configFilePaths";
import { persistOwnSettings } from "../config/settingsEdit";
import {
  assertMatchingKeyAvailable,
  runExchangeFromConfiguration,
} from "./exchange";
import {
  connectionFlagsSet,
  displayKeptRunNotices,
  exchangeOnlyFlagsSet,
  keptPreparationSpec,
  keptRunFor,
  noExchangeFlagsLine,
  type ExchangeOnlyFlags,
  type KeptRun,
} from "./acceptKeptRun";
import {
  defaultKeyFileFor,
  invitedKeyContents,
  saveKeyFile,
  type KeyFile,
} from "../keyFile";
import type { SigningPersist } from "../protocol";
import { signingIdentityEdits } from "./configSet";
import { decodeAndValidateInvitation } from "../invitationDecode";
import { reviewInvitationOnly } from "../invitationReview";
import {
  consentSurfaceSink,
  displayInvitation,
  KEPT_SETTING_LABEL,
  renderDialedBroker,
  type ConsentSurfaceSink,
} from "../invitationDisplay";
import {
  readConnectionCredentials,
  type ResolvedConnectionCredentials,
} from "../util/atSignRefs";
import {
  configFileArgument,
  shownCommandArgument,
  shownPath,
} from "../util/commandLine";
import { runOrExit, withCommandsToCopy } from "../util/exit";
import { openEventStream } from "../eventStream";
import {
  assertNoUnknownOptions,
  csvDelimiterFlag,
  singleValue,
} from "../util/flags";
import {
  declarePositionals,
  positionalsBeforeDoubleDash,
  refuseSurplusPositionals,
} from "../util/positionals";
import { configureLogging } from "../util/logging";
import { promptConfirmOrClosed } from "../util/prompt";
import {
  checkLinkageSatisfiability,
  columnTypesLeftToDeclare,
  RUN_BLOCK_CONSEQUENCE,
  warnColumnsTheInvitationWillNotAccept,
  type LinkagePreflightMessaging,
} from "./linkagePreflight";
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
  type RunnableConnectionConfig,
} from "../connectionFromUrl";
import type { DialedBrokerHostAndPort } from "../connection/webrtc/brokerClient";
import { withWebRTCPeerRole } from "../webrtcPeerRole";
import { diffConnectionAgainstTarget } from "../reconcile";
import {
  addCommonBootstrapOptions,
  addCsvDelimiterOption,
  addSweepOptions,
  INCLUDE_MATCHING_KEY_OPTION,
  connectionOverridesFrom,
  parseCommonBootstrapArgs,
  warnConnectionPerPollShortInterval,
  warnLowPollingFrequency,
  warnOptionsOverridesIgnoredOffline,
  warnServerOverridesIgnoredOffline,
  warnUnsupportedFileSyncFlags,
  type CommonBootstrapOptions,
} from "../optionDefinitions";
import {
  applyEndpointSplitDirectories,
  buildDataSpec,
  connectionFromEndpoint,
  endpointDirectoriesOf,
  endpointFoldersRefusal,
  invitationRequiresRetainedFiles,
  isFiledropFolderName,
  loadInputRows,
  logOnlineBootstrapOutcome,
  looksLikeUrl,
  prepareForOnlineExchange,
  retainModeFlagsOverridden,
  runOnlineBootstrap,
  withEndpointSftpRelay,
  withInvitationRetainMode,
  type EndpointDirectories,
  type EndpointSplitMerge,
  type ResolvedDataSpec,
} from "../onlineBootstrap";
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
            "  $0 accept [options] INVITATION [INPUT_FILE] [OUTPUT_FOLDER]    (offline)\n" +
            "  $0 accept [options] URL INVITATION INPUT_FILE [OUTPUT_FOLDER]  (online)\n" +
            "  $0 accept --review-only INVITATION                             (review)\n\n" +
            "INVITATION is the invitation your partner sent, or an @path\n" +
            "reference to a file containing it. accept shows its terms, asks you\n" +
            "to confirm, and writes config and key files. It then runs the\n" +
            "exchange if it has an INPUT_FILE and a connection: a webrtc\n" +
            "coordination server the invitation names (offline) or your URL\n" +
            "(online). It stops instead under --no-run, or when the config does\n" +
            "not send a column the invitation requests or a common_id column's\n" +
            "type is not set: set it in the config, then run 'alcove exchange'.\n" +
            "It also stops when your partner signs receipts and you have no\n" +
            "signing identity: it prints the commands that make one and run the\n" +
            "exchange.",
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
          "your signing identity file (not your name, which is --identity), " +
          "in place of the one 'alcove identity fingerprint' keeps for you. " +
          "Where the invitation states your partner's signing fingerprint, " +
          "the configuration signs receipts with it: signing.mode: " +
          "certificate and signing.identity_file, as 'alcove config set " +
          "--identity-file' writes them. The file must exist; 'alcove " +
          "identity fingerprint --identity-file PATH' creates one",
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
  const arg0 =
    positionals[0] !== undefined ? String(positionals[0]) : undefined;
  if (arg0 === undefined)
    throw new UsageError(
      `an invitation is required; usage: alcove accept ${ACCEPT_OFFLINE_USAGE}`,
    );

  if (looksLikeUrl(arg0)) {
    const invitation =
      positionals[1] !== undefined ? String(positionals[1]) : undefined;
    const input =
      positionals[2] !== undefined ? String(positionals[2]) : undefined;
    if (invitation === undefined || input === undefined)
      throw new UsageError(
        "online acceptance requires an invitation and an input file; usage: " +
          `alcove accept ${ACCEPT_ONLINE_USAGE}`,
      );
    refuseSurplusPositionals(positionals.length, 4, "accept", ACCEPT_USAGE);
    const output =
      positionals[3] !== undefined ? String(positionals[3]) : undefined;
    return { mode: "online", url: new URL(arg0), invitation, input, output };
  }

  refuseSurplusPositionals(positionals.length, 3, "accept", ACCEPT_USAGE);
  return {
    mode: "offline",
    invitation: arg0,
    input: positionals[1] !== undefined ? String(positionals[1]) : undefined,
    output: positionals[2] !== undefined ? String(positionals[2]) : undefined,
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
  const invitation =
    positionals[0] !== undefined ? String(positionals[0]) : undefined;
  if (invitation === undefined || looksLikeUrl(invitation))
    throw new UsageError(
      `--review-only takes the invitation alone; usage: alcove accept ${REVIEW_ONLY_USAGE}`,
    );
  refuseSurplusPositionals(positionals.length, 1, "accept", REVIEW_ONLY_USAGE);
  return invitation;
}

/**
 * The `--review-only` checks over a configuration at `options.configFile`:
 * those {@link validateAccept} runs over a kept configuration and the key
 * stored for it before its prompt, in its order, and then what accepting
 * `token` would write ({@link keptConfigurationReviewOf}). Undefined where no
 * configuration is there. It writes nothing; a refusal of the configuration
 * or its key is told to `refused` as `keptConfiguration`.
 */
async function reviewKeptConfiguration(params: {
  token: InvitationToken;
  options: CommonBootstrapOptions;
  log: ReturnType<typeof getLogger>;
  refused: (reason: InvitationRefusalReason) => void;
}): Promise<ReviewedKeptConfiguration | undefined> {
  const { token, options, log, refused } = params;
  const { configFile: configPath, keyFile: keyPath } = options;
  const keptRefusal = async <T>(step: () => T | Promise<T>): Promise<T> => {
    try {
      return await step();
    } catch (error) {
      if (error instanceof UsageError) refused("keptConfiguration");
      throw error;
    }
  };
  const kept = await keptRefusal(() =>
    readExistingAcceptConfig(configPath, reconciliationSources(false)),
  );
  if (kept === undefined) return undefined;
  const keptStore = await keptRefusal(() => {
    assertNoProvisionConflicts({ configPath, keyPath }, []);
    return openKeptKey(kept, configPath, keyPath);
  });
  const keptKey: KeptKey | undefined =
    keptStore.current !== undefined
      ? { store: keptStore.store, current: keptStore.current }
      : undefined;
  if (keptKey !== undefined)
    await keptRefusal(async () => {
      await refuseUsedSecret(keptKey, token.sharedSecret, configPath);
      refuseInvitationNotTakenInPlace(token, kept, configPath, keptKey.store);
    });
  const identity = await keptRefusal(
    () =>
      keptConfigurationIdentity({
        configured: kept.linkageTerms.identity,
        supplied: undefined,
        configPath,
      }).identity,
  );
  const { accepted } = checkDecodedInvitation(token, {
    identity,
    checksEndpointBroker: false,
    onRefusal: refused,
  });
  const signing = await keptRefusal(async () => {
    reconcileAcceptConfig({
      configPath,
      existing: kept,
      token,
      identity,
      myTerms: accepted.linkageTerms,
      ...(keptKey !== undefined ? { takenInvitation: token } : {}),
      log,
    });
    return foundAcceptSigningIdentity({
      inviterSigningFingerprint: token.inviterSigningFingerprint,
      keptIdentityFile: kept.signing?.identityFile,
      keptSigningMode: kept.signing?.mode,
      keptConfiguration: true,
      keptPartnerPredecessor: kept.signing?.partnerPredecessor,
      termsIdentity: identity,
      configPath,
      emit: () => {},
      log,
    });
  });
  const take =
    keptKey !== undefined
      ? await keptConfigurationTakeFor({ kept, keptKey, token, accepted })
      : undefined;
  return keptConfigurationReviewOf({ kept, token, accepted, take, signing });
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
  return {
    secret: take !== undefined ? "replaced" : "stored",
    ...(take?.next.expires !== undefined && {
      secretExpires: take.next.expires,
    }),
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
    ...(kept.metadata !== undefined && {
      columnsSent: disclosedColumnNames(kept.metadata),
    }),
    signing: {
      mode: kept.signing?.mode ?? "none",
      ...(kept.signing?.identityFile !== undefined && {
        identityFile: kept.signing.identityFile,
      }),
    },
    ...(signingIdentity !== undefined && {
      setsCertificateSigning: { identityFile: signingIdentity },
    }),
  };
}

// --- Validation (the no-commit phase) ----------------------------------------

/**
 * Everything an acceptance needs that is fallible but free of the gating side
 * effects (the confirmation prompt, writing files, opening a connection):
 * decode + validate the invitation, detect conflicts, validate the URL and read
 * the input (online), and resolve the data spec and connection. The caller's
 * commit step performs the prompt and side effects from this bundle, so a
 * missing file, bad URL, or invalid invitation aborts before the user is asked
 * to confirm. Cleaning warnings are logged here so they precede the prompt.
 */
type AcceptReady = {
  /** What this acceptance takes from the invitation it validated. */
  accepted: AcceptedInvitationTerms;
  /**
   * True when a pre-existing config was reconciled against the invitation (and,
   * online, the URL) and matched, so it is kept untouched and only the key file
   * is written. False when no config existed and a fresh one will be written.
   */
  reuseExistingConfig: boolean;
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
  /** The signing identity this acceptance signs with: the one
   * `--identity-file` names, which it writes into the configuration, or the
   * one found where no flag names one. */
  signing?: AcceptSigning;
} & (
  | {
      mode: "online";
      url: URL;
      output?: string;
      token: InvitationToken;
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
       * The opened, empty store the kept configuration's `key_store` or the
       * Vault flags name, which the run saves its key in; absent, the key
       * file at --key-file.
       */
      keyStore?: KeyStore;
      /**
       * The identity the kept configuration's `signing.identity_file` names,
       * which the run signs with where the configuration signs and no
       * `--identity-file` identity applies.
       */
      keptSigning?: KeptConfigurationSigning;
      /** The kept configuration's `authentication.token_max_age_days`, which
       * sets when the key this run saves expires. */
      tokenMaxAgeDays?: number;
    }
  | {
      /**
       * An acceptance that runs the exchange on the connection the invitation's
       * own endpoint names, with no server URL of its own: the webrtc
       * rendezvous. It reaches {@link runOnlineBootstrap} exactly as the URL-driven
       * mode above does, so it writes the same configuration, key file, record,
       * and result -- what differs is only where the connection came from.
       */
      mode: "endpointRun";
      output?: string;
      token: InvitationToken;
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
      /**
       * The opened, empty store the Vault flags name, which the run saves its
       * key in; absent, the key file at --key-file.
       */
      keyStore?: KeyStore;
    }
  | {
      /**
       * An acceptance that writes its configuration and key file and stops:
       * the offline form, and the online form where a stop applies (see
       * {@link AcceptStop}).
       */
      mode: "offline";
      token: InvitationToken;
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
      /**
       * The types the operator sets on a column of the configuration this
       * acceptance writes before it can run; empty where none is missing.
       */
      columnTypesToSet: ReadonlyArray<SemanticType>;
      /** Why an acceptance that had everything a run needs did not run. */
      stop?: AcceptStop;
      /**
       * What taking the invitation into the kept configuration writes, where
       * the key its runs read is already stored; absent otherwise.
       */
      keptConfigurationTake?: KeptConfigurationTake;
      /** The exchange run from the kept configuration once this acceptance
       * has written into it; absent where it stops. */
      keptRun?: KeptRun;
      /**
       * The opened, empty store the kept configuration's `key_store` or the
       * Vault flags name, which this acceptance saves the invitation's
       * secret in; absent, the key file at --key-file.
       */
      keyStore?: KeyStore;
    }
);

/**
 * What an online acceptance's run signs with, and the identity file a fresh
 * configuration it writes names ({@link runOnlineBootstrap}).
 */
interface AcceptorSigning {
  persist: SigningPersist;
  /** Absent where the identity is at the default location, which the
   * configuration does not name. */
  identityFile?: string;
}

/**
 * What a run over a kept signing configuration signs with, and that
 * configuration's `signing` block, which the checks ahead of the run's
 * configuration writes read as `alcove exchange` reads it.
 */
interface KeptConfigurationSigning {
  run: AcceptorSigning;
  settings: SigningConfig;
}

/** This party's signing identity, checked. */
interface AcceptSigning {
  /**
   * The path as given, which the writers take and rebase to the
   * configuration's folder, or the kept configuration's own path where it
   * names the same file; absent where no flag or setting names the file.
   */
  identityFile?: string;
  /**
   * The value `signing.identity_file` holds once written: {@link
   * identityFile} as the configuration's writers save it, or the kept
   * configuration's own path; absent where none is written.
   */
  savedIdentityFile?: string;
  /** The file signed with, where no flag or setting names it. */
  defaultIdentityFile?: string;
  /** The kept configuration names the file already, and keeps its path. */
  keptByConfiguration: boolean;
  /** What a run this acceptance makes signs with. */
  persist: SigningPersist;
}

/**
 * Why an acceptance that could run the exchange stops after writing its
 * files: the operator passed `--no-run`, or no input column has a type the
 * terms match on that the operator sets, or the configuration the run would
 * use does not send a column the invitation requests, so the inviting party
 * would refuse the run until the operator declares it, or the invitation's
 * inviter signs receipts and the configuration does not, so both parties
 * would refuse the run until this one signs too.
 */
type AcceptStop = "noRun" | "columnTypes" | "requestedColumns" | "partnerSigns";

/** The stop an acceptance that could run takes, if any. */
function acceptStop(
  run: boolean,
  columnTypesToSet: ReadonlyArray<SemanticType>,
  unsentRequestedColumns: ReadonlyArray<string>,
  partnerSigns: boolean,
): AcceptStop | undefined {
  if (!run) return "noRun";
  if (columnTypesToSet.length > 0) return "columnTypes";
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
 * either, its metadata resolved from `rows` as `alcove exchange` resolves it
 * where it declares none, else the spec {@link buildDataSpec} infers from
 * `rows` under the invitation's terms, listing every requested column. An
 * input is first graded against those terms on the verdict the run boundary
 * enforces, and a requested column it lacks is refused.
 *
 * Where a new configuration's input lacks only a column type the operator
 * sets, `columnTypesToSet` names it and nothing is refused. The metadata then
 * lists every column, so the one to type is there to edit, and no
 * standardization is stated: one written before the column has its type would
 * leave that column uncleaned, where a run given none infers it.
 */
function acceptedDataSpec(params: {
  myTerms: LinkageTerms;
  myIdentity: string;
  rows: Awaited<ReturnType<typeof loadInputRows>> | undefined;
  /** This acceptance keeps a configuration already at the path. */
  keepsConfiguration: boolean;
  keptBlocks: ReturnType<typeof keptDataBlocks>;
  requestedColumns: ReadonlyArray<string>;
  csvDelimiter: string | undefined;
}): {
  dataSpec: ResolvedDataSpec;
  columnTypesToSet: ReadonlyArray<SemanticType>;
} {
  const {
    myTerms,
    myIdentity,
    rows,
    keepsConfiguration,
    keptBlocks,
    requestedColumns,
    csvDelimiter,
  } = params;
  const kept =
    keptBlocks !== undefined
      ? { linkageTerms: myTerms, ...keptBlocks }
      : undefined;
  // Without the requested columns buildDataSpec lists: a listed column has
  // `role: payload`, which no standardization can bind to a linkage field.
  if (kept !== undefined && kept.metadata === undefined && rows !== undefined)
    kept.metadata = inferMetadata(rows.columns, rows.sanitizedColumnPositions);
  const columnTypesToSet =
    rows !== undefined && !keepsConfiguration
      ? columnTypesLeftToDeclare(rows.columns, myTerms)
      : [];
  if (rows !== undefined) {
    if (columnTypesToSet.length === 0)
      checkLinkageSatisfiability(
        rows.columns,
        myTerms,
        keepsConfiguration
          ? INVITATION_PREFLIGHT_MESSAGING
          : FIRST_ACCEPT_PREFLIGHT_MESSAGING,
        kept?.standardization,
        kept?.metadata,
      );
    refuseRequestedColumnsTheInputLacks(requestedColumns, rows.columns);
  }
  const delimiter = csvDelimiter !== undefined ? { csvDelimiter } : {};
  if (rows !== undefined && columnTypesToSet.length > 0) {
    const { linkageTerms, metadata } = buildDataSpec({
      terms: myTerms,
      identity: myIdentity,
      rows,
      // A configuration naming a longer column does not load.
      listColumns: rows.columns.filter(
        (name) => name.length <= MAX_NAME_LENGTH,
      ),
    });
    return {
      dataSpec: { linkageTerms, metadata, ...delimiter },
      columnTypesToSet,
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
      ...delimiter,
    },
    columnTypesToSet,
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
      "'alcove config set --retain-files' or edit the file."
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
 * invitation's pair.
 */
async function onlineAcceptConnection(params: {
  url: URL;
  options: CommonBootstrapOptions;
  token: InvitationToken;
  run: boolean;
  consentToTerms: boolean;
  keepUrlFolder: boolean;
  keptTake: boolean;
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
    log,
  } = params;
  const urlConnection = connectionFromURL(
    url,
    keptTake ? {} : connectionOverridesFrom(options),
  );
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
 * after the key-file conflict gate, and, online, after the URL's connection
 * and the invitation's folders are checked ({@link onlineAcceptConnection}),
 * so nobody types a name for an acceptance that was never going to proceed.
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
   * The field delimiter this run reads its input by and, where the acceptance
   * runs the exchange itself, writes its result with. Recorded in the
   * configuration this acceptance writes so the recurring exchange it governs
   * needs no flag of its own; absent, an acceptance that keeps a configuration
   * already at the path reads by that file's own (see
   * {@link csvDelimiterForRun}).
   */
  csvDelimiter?: string;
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
    csvDelimiter: csvDelimiterArg,
    run = true,
    ownDeduplicate,
    folderPath,
    keepUrlFolder = false,
    exchangeOnly = { sweepExchangeFiles: false, forceRetainSweep: false },
    keyStoreConfig,
    identityFile,
  } = params;
  // The checks `alcove exchange` makes on these flags, on the run they apply
  // to, and the line naming them on an acceptance that makes none.
  const checkExchangeOnly = (
    linkageTerms: ExchangeDataSpec["linkageTerms"],
  ): void => {
    assertRetainSweepGuard(
      exchangeOnly.sweepExchangeFiles,
      exchangeOnly.forceRetainSweep,
    );
    assertMatchingKeyAvailable(
      exchangeOnly.includeMatchingKey === true,
      linkageTerms,
    );
  };
  const reportNoExchange = (connectionFlags: readonly string[]): void => {
    const line = noExchangeFlagsLine([
      ...connectionFlags,
      ...exchangeOnlyFlagsSet(exchangeOnly),
    ]);
    if (line !== undefined) log.info(line);
  };

  // A new configuration saves the paths the flags name, so one it could not
  // keep is refused before anything is written or sent.
  const refuseUnsavablePaths = (
    reuseExistingConfig: boolean,
    connection: ConnectionConfig,
  ): void => {
    if (!reuseExistingConfig)
      assertPathsSavable(
        {
          connection,
          ...(keyStoreConfig !== undefined && { keyStore: keyStoreConfig }),
        },
        options.configFile,
      );
  };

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
  // here. The parsed spec is threaded into reconcileAcceptConfig below rather
  // than read a second time.
  const keptConfig = readExistingAcceptConfig(
    options.configFile,
    reconciliationSources(resolved.mode === "online"),
  );
  // The same-path guard alone, ahead of reading a key at a path the
  // configuration may share.
  if (keptConfig !== undefined) {
    assertNoProvisionConflicts(keyFileConflicts, []);
    refuseKeyStoreFlagsBesideKeptConfig(
      keyStoreConfig,
      keptConfig.keyStore,
      options.configFile,
    );
  }
  const keptStore =
    keptConfig !== undefined
      ? await openKeptKey(keptConfig, options.configFile, options.keyFile)
      : undefined;
  const keptKey: KeptKey | undefined =
    keptStore?.current !== undefined
      ? { store: keptStore.store, current: keptStore.current }
      : undefined;
  // An acceptance over a kept configuration naming a key_store that holds no
  // key, or writing a new configuration with the key_store the Vault flags
  // name, saves the secret there, whether it runs or stops, and the key file
  // at --key-file is neither read nor written.
  const keptKeyStore =
    keptKey === undefined && keptConfig?.keyStore !== undefined
      ? keptStore?.store
      : keptConfig === undefined && keyStoreConfig !== undefined
        ? await openEmptyKeyStore(keyStoreConfig)
        : undefined;
  const keptKeyStoreField =
    keptKeyStore !== undefined ? { keyStore: keptKeyStore } : {};
  if (keptKeyStore === undefined && keptKey === undefined)
    assertNoProvisionConflicts(keyFileConflicts, ["key"]);
  if (keptConfig !== undefined && keptKey !== undefined) {
    await refuseUsedSecret(keptKey, token.sharedSecret, options.configFile);
    refuseInvitationNotTakenInPlace(
      token,
      keptConfig,
      options.configFile,
      keptKey.store,
    );
  }
  const keptAllowedRelays =
    keptConfig?.connection.channel === "webrtc" &&
    keptConfig.connection.allowedRelays !== undefined
      ? { allowedRelays: keptConfig.connection.allowedRelays }
      : {};
  const pinReplacement = partnerPinReplacement(
    keptConfig?.signing?.partnerFingerprint,
    token.inviterSigningFingerprint,
  );
  const keptPinReplacement =
    pinReplacement !== undefined ? { pinReplacement } : {};
  const takesKept = keptConfig !== undefined && keptKey !== undefined;
  // Ahead of the identity question, which neither the connection nor the
  // invitation's folders depend on, so a refusal asks the operator nothing.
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
            keptTake: takesKept,
            log,
          })),
        }
      : undefined;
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
  const signing =
    identityFile !== undefined
      ? await acceptSigningIdentity({
          identityFile,
          inviterSigningFingerprint: token.inviterSigningFingerprint,
          keptIdentityFile: keptConfig?.signing?.identityFile,
          keptSigningMode: keptConfig?.signing?.mode,
          keptConfiguration: keptConfig !== undefined,
          keptPartnerPredecessor: keptConfig?.signing?.partnerPredecessor,
          runsSigned:
            run &&
            keptConfig?.signing?.mode === "certificate" &&
            (resolved.mode === "online" ||
              (keptConfig.connection.channel === "webrtc" &&
                resolved.input !== undefined)),
          termsIdentity: myIdentity,
          configPath: options.configFile,
          emit: consentSurfaceSink({ log, toPromptStream: !consentToTerms }),
          log,
        })
      : await foundAcceptSigningIdentity({
          inviterSigningFingerprint: token.inviterSigningFingerprint,
          keptIdentityFile: keptConfig?.signing?.identityFile,
          keptSigningMode: keptConfig?.signing?.mode,
          keptConfiguration: keptConfig !== undefined,
          keptPartnerPredecessor: keptConfig?.signing?.partnerPredecessor,
          termsIdentity: myIdentity,
          configPath: options.configFile,
          emit: consentSurfaceSink({ log, toPromptStream: !consentToTerms }),
          log,
        });
  if (
    token.inviterSigningFingerprint === undefined &&
    keptConfig?.signing?.mode === "certificate"
  )
    consentSurfaceSink({ log, toPromptStream: !consentToTerms })(
      partnerSigningUnknownLine(options.configFile),
    );
  const signingField = signing !== undefined ? { signing } : {};
  const partnerSigns =
    signing === undefined &&
    partnerSignsWhereYouDoNot(
      token.inviterSigningFingerprint,
      keptConfig?.signing?.mode,
    );
  const partnerSignsFact = partnerSigns
    ? {
        partnerSigns: true as const,
        ...(keptConfig?.signing?.identityFile !== undefined && {
          keptNamesIdentityFile: true as const,
        }),
      }
    : {};
  // A kept run applies --identity as `alcove exchange` does, so the notice
  // goes only on an acceptance that runs none from the kept configuration.
  // The same sink resolution the terms display takes: acceptance prompts
  // exactly where `--consent-to-terms` did not declare the run unattended, so
  // the notice reaches the terminal the y/N is asked on wherever the operator
  // routed the log.
  const reportKeptIdentity = (): void => {
    if (keptIdentity?.notice !== undefined)
      consentSurfaceSink({
        log,
        toPromptStream: !consentToTerms,
        level: "warn",
      })(keptIdentity.notice);
  };
  // A kept file reads this acceptance's input where the command line names no
  // delimiter, and a flag naming a different one is reported: that file, not
  // this acceptance, runs every later exchange. The report goes on the logger
  // rather than the consent surface -- the delimiter is a local file-format
  // choice, not a term this acceptance agrees to.
  const csvDelimiter = csvDelimiterForRun({
    configured: keptConfig?.csvDelimiter,
    supplied: csvDelimiterArg,
    configPath: options.configFile,
    report: (message) => log.info(message),
  });
  // Adopt the invitation's agreed linkage fields/keys/algorithm, but record this
  // party's own identity (the invitation's identity is the inviter's) and MIRROR
  // the output direction rather than copying it: validateCompatibility compares
  // output as a mirror, so a verbatim copy only happens to agree in the symmetric
  // both-receive case and would abort any one-sided exchange. The shared core
  // helper also backs the web acceptor (see deriveAcceptedLinkageTerms).
  // `accept --review-only` runs the same checks, so the two refuse the same
  // invitations. A kept configuration exempts the broker check, since its own
  // connection block governs the exchange; reconcileAcceptConfig below either
  // keeps it or refuses.
  const { accepted: derived, brokerAuthority } = checkDecodedInvitation(token, {
    identity: myIdentity,
    ownDeduplicate: keptConfig === undefined && ownDeduplicate === true,
    checksEndpointBroker:
      resolved.mode !== "online" && keptConfig === undefined,
  });
  const accepted =
    keptConfig === undefined
      ? derived
      : withKeptDeduplicate(derived, keptConfig);
  const myTerms: LinkageTerms = accepted.linkageTerms;
  const takenInvitation =
    keptKey !== undefined ? { takenInvitation: token } : {};
  const keptTake =
    keptConfig !== undefined && keptKey !== undefined
      ? await keptConfigurationTakeFor({
          kept: keptConfig,
          keptKey,
          token,
          accepted,
        })
      : undefined;
  const keptConfigurationTake =
    keptTake !== undefined ? { keptConfigurationTake: keptTake } : {};
  if (
    keptConfig !== undefined &&
    ownDeduplicate !== undefined &&
    ownDeduplicate !== (keptConfig.linkageTerms.deduplicate ?? false)
  )
    log.warn(
      `--deduplicate has no effect on this acceptance: it keeps the ` +
        `configuration at ${redactAndRenderOperatorSuppliedText(operatorSuppliedText(options.configFile))}, ` +
        "whose linkage_terms.deduplicate governs. Change it there.",
    );
  // The columns the inviting party requests from this party: its own
  // `payload.receive`, mirrored. Every configuration written from an input
  // file lists each of them, unsent where inference does not send it, so
  // sending one is the operator's own edit, and an acceptance that would run
  // with one unsent stops instead, since the inviting party refuses that run.
  const requestedColumns = myTerms.payload?.send?.map(({ name }) => name) ?? [];
  // A kept configuration's own data blocks are what every exchange under it
  // sends, so on both forms they are what this acceptance shows as sent,
  // what its run sends, and what its stop reads.
  // A configuration at the path is either kept or refused below.
  const keptBlocks = keptDataBlocks(keptConfig);

  if (online !== undefined) {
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
    if (!takesKept) {
      // Only on this online path -- the offline path reports --polling-frequency
      // ignored (see below). connectionFromURL has already rejected a webrtc URL,
      // so `connection` is a file-sync channel here and the channel gate always
      // passes.
      warnLowPollingFrequency(
        connection.channel,
        options.pollingFrequencyMs,
        log,
      );
      // Warn when --connection-per-poll resolves to a channel that ignores it (a
      // file:// URL is filedrop, which holds no session). connectionFromURL applies
      // the override only on sftp, so on filedrop the raw flag is the only signal
      // of the operator's intent; read it too, not just the merged value that a
      // future persisted source would set. A no-op on sftp (the mode's own channel),
      // where warnConnectionPerPollShortInterval covers the short-interval case
      // instead -- the two are channel-exclusive and never double-warn.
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
    const { reuse: reuseExistingConfig } = reconcileAcceptConfig({
      configPath: options.configFile,
      existing: keptConfig,
      token,
      identity: myIdentity,
      myTerms,
      target: connection,
      ...takenInvitation,
      log,
    });
    refuseUnsavablePaths(reuseExistingConfig, connection);
    // accept reads its y/N confirmation from stdin (promptConfirmOrClosed), so
    // it cannot also take the CSV there -- unless `--consent-to-terms` skips
    // that prompt, which frees stdin for the CSV. Gate `-` on it: rejected when
    // the prompt would run, allowed when it is bypassed (see the consentToTerms
    // doc above).
    const rows = await loadInputRows(input, {
      allowStdin: consentToTerms,
      csvDelimiter,
      runsExchange: run && !partnerSigns,
      allowMemoryShortfall: options.allowMemoryShortfall,
    });
    const { dataSpec, columnTypesToSet } = acceptedDataSpec({
      myTerms,
      myIdentity,
      rows,
      keepsConfiguration: keptConfig !== undefined,
      keptBlocks,
      requestedColumns,
      csvDelimiter,
    });
    const unsentRequestedColumns = requestedColumnsNotSent(
      requestedColumns,
      dataSpec.metadata,
    );
    const stop = acceptStop(
      run,
      columnTypesToSet,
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
    warnColumnsTheInvitationWillNotAccept({
      metadata: dataSpec.metadata,
      columnNames: rows.columns,
      terms: myTerms,
      mode: stop === undefined ? "online" : "offline",
      log,
    });
    // The connection's `@path` credentials, read once for a stop and a run
    // alike, so an unreadable one is refused before the terms are displayed
    // and is never written into a configuration. A run hands the values to
    // its bootstrap, which then reads nothing again.
    const credentials = readConnectionCredentials(connection);
    // A stop writes the connection the URL and flags built, as the run's
    // handshake would have, and contacts nothing.
    if (stop !== undefined) {
      if (output !== undefined) log.info(OUTPUT_FOLDER_UNUSED);
      reportKeptIdentity();
      // A kept take writes no connection, so the flags reach nothing.
      reportNoExchange(takesKept ? connectionFlagsSet(options) : []);
      return {
        mode: "offline",
        token,
        accepted,
        connection,
        seeded: false,
        connectionFromUrl: true,
        ...(endpointDirectories !== undefined ? { endpointDirectories } : {}),
        dataSpec,
        unsentRequestedColumns,
        columnTypesToSet,
        stop,
        reuseExistingConfig,
        ...keptKeyStoreField,
        ...keptAllowedRelays,
        ...keptPinReplacement,
        ...signingField,
        ...partnerSignsFact,
        ...keptConfigurationTake,
      };
    }
    const prepared = await prepareForOnlineExchange(
      keptConfig === undefined
        ? dataSpec
        : keptPreparationSpec(keptConfig, {
            linkageTerms: myTerms,
            turnsSigningOn: signing !== undefined,
            configFile: options.configFile,
          }),
      myIdentity,
      rows,
    );
    // A key already stored beside the kept configuration is taken in place,
    // and the exchange then runs from the two as `alcove exchange` runs it,
    // on the configuration's own connection, and whose key save replaces a
    // stored key rather than creating a new one. That run prepares again from
    // the configuration it loads; the preparation above only refuses an
    // input before the consent prompt.
    if (keptTake !== undefined && keptConfig !== undefined) {
      const keptRun = keptRunFor({
        kept: keptConfig,
        turnsSigningOn: signing !== undefined,
        token,
        options,
        input,
        output,
        rows,
        csvDelimiter,
        exchangeOnly,
        log,
      });
      checkExchangeOnly(keptRun.dataSpec.linkageTerms);
      return {
        mode: "offline",
        token,
        accepted,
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
        columnTypesToSet,
        reuseExistingConfig,
        ...keptAllowedRelays,
        ...keptPinReplacement,
        ...signingField,
        ...keptConfigurationTake,
        keptRun,
      };
    }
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
    checkExchangeOnly(dataSpec.linkageTerms);
    if (exchangeOnly.includeMatchingKey !== undefined)
      prepared.includeMatchingKey = exchangeOnly.includeMatchingKey;
    reportKeptIdentity();
    return {
      mode: "online",
      url,
      output,
      token,
      accepted,
      connection,
      ...(endpointDirectories !== undefined ? { endpointDirectories } : {}),
      dataSpec,
      prepared,
      credentials,
      reuseExistingConfig,
      ...keptKeyStoreField,
      ...keptAllowedRelays,
      ...keptPinReplacement,
      ...signingField,
      ...(keptSigning !== undefined && { keptSigning }),
      ...(keptConfig?.authentication?.tokenMaxAgeDays !== undefined && {
        tokenMaxAgeDays: keptConfig.authentication.tokenMaxAgeDays,
      }),
    };
  }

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
  const { reuse: reuseExistingConfig } = reconcileAcceptConfig({
    configPath: options.configFile,
    existing: keptConfig,
    token,
    identity: myIdentity,
    myTerms,
    ...takenInvitation,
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
          allowMemoryShortfall: options.allowMemoryShortfall,
        })
      : undefined;
  const { dataSpec, columnTypesToSet } = acceptedDataSpec({
    myTerms,
    myIdentity,
    rows,
    keepsConfiguration: keptConfig !== undefined,
    keptBlocks,
    requestedColumns,
    csvDelimiter,
  });
  const unsentRequestedColumns = requestedColumnsNotSent(
    requestedColumns,
    dataSpec.metadata,
  );
  const stop = acceptStop(
    run,
    columnTypesToSet,
    unsentRequestedColumns,
    partnerSigns,
  );
  // The connection this acceptance can run the exchange on itself, rather than
  // writing a configuration for a later `alcove exchange`: only a webrtc
  // connection is self-contained (the invitation's endpoint is the coordination
  // server, the role is stamped above, and the shared secret is the token's).
  // The other channels are not runnable here: their connection block is a
  // locator whose credentials the operator still supplies by hand.
  //
  // A kept configuration, not this acceptance, governs the exchange:
  // `alcove exchange` resolves that file's own connection block (its `@path`
  // references, `server.key`, `secure`) and dials what it says, which may
  // differ from the endpoint-built connection here. So over a kept webrtc
  // configuration the exchange runs from that file once this acceptance has
  // written into it and the key its runs read: the key file, or the
  // key_store's secret.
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
  const keptRun: KeptRun | undefined =
    keptCanRunExchange &&
    stop === undefined &&
    keptConfig !== undefined &&
    rows !== undefined &&
    resolved.input !== undefined
      ? keptRunFor({
          kept: keptConfig,
          turnsSigningOn: signing !== undefined,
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
  if (keptRun !== undefined) checkExchangeOnly(keptRun.dataSpec.linkageTerms);
  else if (mayRunKept) reportServerOverrides();
  const runsExchange =
    runnableConnection !== undefined || keptRun !== undefined;
  if (!runsExchange)
    warnServerOverridesIgnoredOffline(
      { serverProvision: options.serverProvision },
      log,
    );
  const connection = runnableConnection ?? endpointRoleConnection;
  refuseUnsavablePaths(reuseExistingConfig, connection);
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
        (keptKeyStore !== undefined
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
  warnColumnsTheInvitationWillNotAccept({
    metadata: dataSpec.metadata,
    columnNames: rows?.columns,
    terms: myTerms,
    // What the acceptance does after the warning is what the mode selects, and
    // every run, from the endpoint or the kept configuration, reaches
    // prepareForOnlineExchange below -- the same prepareForExchange that
    // enforces the refusal -- so it stops before the terms are displayed,
    // exactly as the URL-driven mode does.
    mode: runsExchange ? "online" : "offline",
    log,
  });
  // The run from the kept configuration prepares again from the
  // configuration it loads; this preparation only refuses an input or a
  // setting before the consent prompt.
  if (keptRun !== undefined && keptConfig !== undefined)
    prepareForOnlineExchange(
      keptPreparationSpec(keptConfig, {
        linkageTerms: myTerms,
        turnsSigningOn: signing !== undefined,
        configFile: options.configFile,
      }),
      myIdentity,
      keptRun.rows,
    );

  if (
    runnableConnection !== undefined &&
    rows !== undefined &&
    brokerAuthority !== undefined
  ) {
    const prepared = await prepareForOnlineExchange(dataSpec, myIdentity, rows);
    // The same binding the URL-driven mode sets on its prepared exchange, for
    // the same single run: the cardinality side the invitation declared for
    // its own party.
    prepared.expectedPartnerDeduplicate = accepted.expectedPartnerDeduplicate;
    checkExchangeOnly(dataSpec.linkageTerms);
    if (exchangeOnly.includeMatchingKey !== undefined)
      prepared.includeMatchingKey = exchangeOnly.includeMatchingKey;
    return {
      mode: "endpointRun",
      output: resolved.output,
      token,
      accepted,
      connection: runnableConnection,
      // What the socket will actually dial, not the endpoint's own text: the URL
      // parser normalizes a host on its way to the wire, so naming the partner's
      // spelling on the consent surface could name a server this run never
      // contacts (see dialedBrokerHostAndPort). It runs the same authority parse
      // the dial does, so a locator that fails it fails identically at the dial,
      // here before the terms are displayed.
      brokerAuthority,
      dataSpec,
      prepared,
      reuseExistingConfig,
      ...keptKeyStoreField,
      ...keptAllowedRelays,
      ...keptPinReplacement,
      ...signingField,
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
    reportKeptIdentity();
    reportNoExchange([]);
  }
  return {
    mode: "offline",
    token,
    accepted,
    connection,
    seeded,
    connectionFromUrl: false,
    ...(ownFolders || ownSignIn ? { ownSideFromFlags: true } : {}),
    ...(endpointDirectories !== undefined ? { endpointDirectories } : {}),
    dataSpec,
    unsentRequestedColumns,
    columnTypesToSet,
    ...((endpointCanRunExchange || keptCanRunExchange) && stop !== undefined
      ? { stop }
      : {}),
    reuseExistingConfig,
    ...keptKeyStoreField,
    ...keptAllowedRelays,
    ...keptPinReplacement,
    ...signingField,
    ...partnerSignsFact,
    ...keptConfigurationTake,
    ...(keptRun !== undefined ? { keptRun } : {}),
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
 * alongside it has no effect and is reported as such, because the kept file
 * governs every exchange under the partnership -- under `signing.mode:
 * certificate` its label is what a receipt is verified against -- so renaming
 * the party is an edit of that file, not a flag (docs/CLI.md, under Existing
 * files).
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
}): { identity: string; notice?: string } {
  const { configured, supplied, configPath } = params;
  const identity = resolveKeptConfigurationIdentity(configured, configPath);
  const stated = supplied?.trim();
  if (stated === undefined || stated === "" || stated === identity)
    return { identity };
  return {
    identity,
    notice:
      `--identity "${redactAndSanitizeForDisplay(stated)}" has no effect on an ` +
      "acceptance that keeps the existing configuration file; that file's " +
      "linkage_terms.identity " +
      `("${redactAndSanitizeForDisplay(identity)}") names you in the ` +
      "terms this acceptance agrees to, and in every exchange the file " +
      "governs. Edit linkage_terms.identity in " +
      `${redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(configPath),
      )} to change it.`,
  };
}

/**
 * Where an acceptance's signing identity file is named: `--identity-file`,
 * `signing.identity_file` in the configuration it keeps, or no flag or setting,
 * the default location.
 */
type IdentityFileNamedBy = "flag" | "keptConfiguration" | "default";

/** The setting a refusal names as the source of an identity file's path. */
function identityFileSetting(namedBy: IdentityFileNamedBy): string {
  return namedBy === "keptConfiguration"
    ? "signing.identity_file"
    : "--identity-file";
}

/**
 * The words naming where an identity file's path came from: the path the
 * flag names, the path the setting in the configuration at `configPath`
 * names, or the default location.
 */
function identityFileOrigin(
  namedBy: IdentityFileNamedBy,
  configPath: string,
): MessageWithOperatorText {
  if (namedBy === "flag")
    return messageWithOperatorText`the path --identity-file names`;
  if (namedBy === "default")
    return messageWithOperatorText`the default location for your signing identity`;
  return messageWithOperatorText`the path signing.identity_file in ${operatorSuppliedText(
    configPath,
  )} names`;
}

/**
 * The refusal of a signing identity file bound to a name other than the one
 * this acceptance's terms carry for you, with the remedy an acceptance has: no
 * configuration yet to edit unless one is kept, and `--identity` to state the
 * name, or an identity created for it.
 */
function acceptWrongNameRefusal(params: {
  identityFile: string;
  /** The file `identityFile` resolves to, where it is not the file it names. */
  resolvedFile?: string;
  namedBy: IdentityFileNamedBy;
  boundName: string;
  termsIdentity: string;
  keptConfiguration: boolean;
  configPath: string;
}): UsageError {
  const { identityFile, namedBy, boundName, termsIdentity, configPath } =
    params;
  const file = namedIdentityFile(identityFile, params.resolvedFile);
  const create = `create an identity for "${termsIdentity}" at another path with the command below, with PATH replaced by that path, and name that path in ${identityFileSetting(namedBy)}`;
  const origin = identityFileOrigin(namedBy, configPath);
  const stateName = params.keptConfiguration
    ? messageWithOperatorText`set linkage_terms.identity in ${operatorSuppliedText(
        configPath,
      )} to that name`
    : "give --identity that name";
  const unstatable = reasonTermsCannotStateIdentity(boundName);
  const message =
    unstatable === undefined
      ? messageWithOperatorText`the signing identity file ${file}, ${origin}, is bound to the name "${boundName}", but your name in these terms is "${termsIdentity}", so your partner would refuse its certificate and nothing was written. If "${boundName}" is your name in these terms, ${stateName} and run this command again; otherwise ${create}.`
      : messageWithOperatorText`the signing identity file ${file}, ${origin}, is bound to a name linkage terms cannot hold (${unstatable}), so your partner would refuse its certificate and nothing was written. To proceed, ${create}.`;
  return withCommandsToCopy(
    keepOperatorSuppliedText(new UsageError(message.text), message),
    [
      "alcove identity fingerprint --identity-file PATH --identity " +
        shownCommandArgument(termsIdentity),
    ],
  );
}

/**
 * The line an acceptance shows where the configuration it keeps signs and the
 * invitation states no fingerprint, which an inviter that does not sign and one
 * that had not yet made its signing identity both leave out: a run with a
 * partner that does not sign stops at the terms exchange.
 */
function partnerSigningUnknownLine(configPath: string): string {
  return (
    "the invitation does not say whether your partner signs receipts, and " +
    `your configuration at ${shownPath(configPath)} does (signing.mode: ` +
    "certificate). If your partner does not sign, the exchange stops before " +
    "any of your data is sent. Check with your partner whether they sign " +
    'receipts for this exchange, or set signing.mode to "none" in that ' +
    "configuration to run without a receipt."
  );
}

/**
 * The signing identity `--identity-file` names, checked before anything is
 * written, or undefined where the flag does not apply, which is reported:
 * the invitation states no signing fingerprint for the partner, or the kept
 * configuration names another identity file, which it keeps, as `alcove
 * config set --identity-file` keeps it.
 *
 * The file is loaded as `alcove invite` loads a configuration's
 * ({@link loadExistingCertificateModeIdentity}), so one that is malformed,
 * unreadable, or bound to a name other than `termsIdentity` is refused. A
 * missing one is refused too, naming the `alcove identity fingerprint` command
 * that creates it.
 *
 * @throws {UsageError} for a missing, malformed, unreadable, or wrongly named
 *   file.
 */
async function acceptSigningIdentity(params: {
  identityFile: string;
  inviterSigningFingerprint: string | undefined;
  keptIdentityFile: string | undefined;
  keptSigningMode: SigningConfig["mode"] | undefined;
  /** The acceptance keeps a configuration already at `configPath`. */
  keptConfiguration: boolean;
  /** The kept configuration's `signing.partner_predecessor`, which the run
   * reads only to word a refusal. */
  keptPartnerPredecessor: SigningConfig["partnerPredecessor"];
  /** The acceptance runs the exchange signed with the kept configuration's
   * identity unless it stops later: one without `--no-run`, over a kept
   * configuration that signs, on the URL form or with an input over a kept
   * webrtc configuration. */
  runsSigned: boolean;
  termsIdentity: string;
  configPath: string;
  emit: ConsentSurfaceSink;
  log: ReturnType<typeof getLogger>;
}): Promise<AcceptSigning | undefined> {
  const {
    identityFile,
    inviterSigningFingerprint,
    keptIdentityFile,
    keptSigningMode,
    termsIdentity,
    configPath,
    log,
  } = params;
  if (
    inviterSigningFingerprint === undefined &&
    keptSigningMode === "certificate"
  ) {
    log.info(
      "--identity-file has no effect on this acceptance: the invitation " +
        "does not state your partner's signing fingerprint, and the existing " +
        `configuration at ${shownPath(configPath)} signs receipts` +
        (keptIdentityFile === undefined
          ? " (signing.mode: certificate), which it keeps."
          : ` with the signing identity file ${shownPath(keptIdentityFile)}, which it keeps.`),
    );
    return undefined;
  }
  if (inviterSigningFingerprint === undefined) {
    const identityArgument =
      keptIdentityFile === undefined
        ? ` --identity-file=${shownCommandArgument(identityFile)}`
        : "";
    log.info(
      "--identity-file has no effect on this acceptance: the invitation " +
        "does not state your partner's signing fingerprint, so the " +
        "acceptance does not turn signing on. If you and your partner agree " +
        "to sign receipts, run this once it finishes" +
        (keptIdentityFile === undefined
          ? ":\n"
          : `, to sign with the identity file ${shownPath(keptIdentityFile)}, ` +
            "which the existing configuration names:\n") +
        `  alcove config set${configFileArgument(configPath)}${identityArgument} ` +
        "signing.mode=certificate",
    );
    return undefined;
  }
  if (
    keptIdentityFile !== undefined &&
    !pathsNameOneFile(keptIdentityFile, configPath, identityFile)
  ) {
    const switchCommand =
      `  alcove config set${configFileArgument(configPath)} ` +
      `--identity-file=${shownCommandArgument(identityFile)}`;
    const keeps =
      "--identity-file has no effect on this acceptance: the existing " +
      `configuration at ${shownPath(configPath)} names another signing ` +
      `identity file, ${shownPath(keptIdentityFile)}, which it keeps.`;
    log.warn(
      params.runsSigned
        ? `${keeps} If this acceptance runs the exchange, it signs with ` +
            `${shownPath(keptIdentityFile)}, and your partner pins that ` +
            "identity. To sign with the identity --identity-file names " +
            "after that, run the command below once this acceptance " +
            "finishes; your partner then refuses your signed exchanges " +
            "until they check your new fingerprint with you and trust it on " +
            "their side with alcove config set --partner-fingerprint:\n" +
            switchCommand
        : `${keeps} To sign with the identity --identity-file names ` +
            `instead, run this once it finishes:\n${switchCommand}`,
    );
    return undefined;
  }
  // Ahead of the file read: a path the configuration could not keep is
  // refused before anything is opened.
  const savedIdentityFile =
    keptIdentityFile ??
    pathToWriteInConfigFile(configPath, "--identity-file", identityFile)
      .written;
  const identityPath = resolveNamedFile(expandTilde(identityFile));
  const identity = await loadAcceptSigningIdentity({
    identityPath,
    shownFile: identityFile,
    asWritten: undefined,
    namedBy: "flag",
    termsIdentity,
    keptConfiguration: params.keptConfiguration,
    configPath,
  });
  const fingerprint = await computeCertificateFingerprint(identity.certificate);
  // Where the kept configuration already names this file, its spelling is the
  // one written, since the write keeps a stated value as it is.
  const writtenIdentityFile = keptIdentityFile ?? identityFile;
  params.emit(
    "signing: accepting sets signing.mode to certificate and " +
      `signing.identity_file to ${shownPath(savedIdentityFile)} in ` +
      `${shownPath(configPath)}, so your exchanges sign receipts with that ` +
      `identity, fingerprint ${fingerprint}. It also pins your partner's ` +
      "signing fingerprint, " +
      `${redactAndSanitizeForDisplay(inviterSigningFingerprint)}, from the ` +
      "invitation.",
  );
  return {
    identityFile: writtenIdentityFile,
    savedIdentityFile,
    keptByConfiguration: keptIdentityFile !== undefined,
    persist: {
      signer: await signingKeyHandleFromIdentity(identity),
      identityFilePath: identityPath,
      partnerFingerprint: inviterSigningFingerprint,
      ...(params.keptPartnerPredecessor !== undefined && {
        partnerPredecessor: params.keptPartnerPredecessor,
      }),
      configPath,
    },
  };
}

/**
 * The signing identity an acceptance with no `--identity-file` signs with,
 * where the invitation states the partner's signing fingerprint and the kept
 * configuration, if any, does not sign yet: the file the kept
 * configuration's `signing.identity_file` names, else the one at the default
 * location. Undefined where the invitation states no fingerprint, the kept
 * configuration signs already, or no file is there, so the acceptance stops
 * with the commands that make one ({@link partnerSignsNote}). Nothing is
 * written for a default location's path.
 *
 * @throws {UsageError} for a malformed, unreadable, or wrongly named file.
 */
async function foundAcceptSigningIdentity(params: {
  inviterSigningFingerprint: string | undefined;
  keptIdentityFile: string | undefined;
  keptSigningMode: SigningConfig["mode"] | undefined;
  keptConfiguration: boolean;
  keptPartnerPredecessor: SigningConfig["partnerPredecessor"];
  termsIdentity: string;
  configPath: string;
  emit: ConsentSurfaceSink;
  log: ReturnType<typeof getLogger>;
}): Promise<AcceptSigning | undefined> {
  const { inviterSigningFingerprint, keptIdentityFile, configPath } = params;
  if (
    inviterSigningFingerprint === undefined ||
    params.keptSigningMode === "certificate"
  )
    return undefined;
  const location = acceptIdentityLocation(keptIdentityFile, configPath);
  const namedBy =
    keptIdentityFile === undefined ? "default" : "keptConfiguration";
  const identity = await loadExistingCertificateModeIdentity(
    location.path,
    params.termsIdentity,
    keptIdentityFile,
    (certificate) => {
      if (certificateAuthorizesIdentity(certificate, params.termsIdentity))
        return;
      throw acceptWrongNameRefusal({
        identityFile: location.path,
        namedBy,
        boundName: certificate.identity,
        termsIdentity: params.termsIdentity,
        keptConfiguration: params.keptConfiguration,
        configPath,
      });
    },
  );
  if (identity === undefined) return undefined;
  warnOfSigningIdentityLocation(location, params.log);
  const fingerprint = await computeCertificateFingerprint(identity.certificate);
  params.emit(
    "signing: accepting sets signing.mode to certificate in " +
      `${shownPath(configPath)}, so your exchanges sign receipts with the ` +
      `signing identity at ${shownPath(location.path)} ` +
      `(${signingIdentitySourceWords(location.source)}), fingerprint ` +
      `${fingerprint}. It also pins your partner's signing fingerprint, ` +
      `${redactAndSanitizeForDisplay(inviterSigningFingerprint)}, from the ` +
      "invitation.",
  );
  return {
    ...(keptIdentityFile !== undefined
      ? { identityFile: keptIdentityFile, savedIdentityFile: keptIdentityFile }
      : { defaultIdentityFile: location.path }),
    keptByConfiguration: keptIdentityFile !== undefined,
    persist: {
      signer: await signingKeyHandleFromIdentity(identity),
      identityFilePath: location.path,
      partnerFingerprint: inviterSigningFingerprint,
      ...(params.keptPartnerPredecessor !== undefined && {
        partnerPredecessor: params.keptPartnerPredecessor,
      }),
      configPath,
    },
  };
}

/**
 * Where an acceptance's own signing identity is when no `--identity-file`
 * names it: `written`, the kept configuration's `signing.identity_file`,
 * resolved against the configuration's folder, else the default location
 * beside the configuration at `configPath`.
 */
function acceptIdentityLocation(
  written: string | undefined,
  configPath: string,
): SigningIdentityLocation {
  const location = locateOwnSigningIdentity({
    configured:
      written === undefined
        ? undefined
        : resolveConfigFilePath(configPath, "signing.identity_file", written),
    configFile: configPath,
  });
  if (location.kind === "unavailable")
    throw new InternalConsistencyError(
      "internal error: an acceptance with a configuration path found no " +
        "place for its signing identity",
    );
  return location;
}

/**
 * This party's signing identity at `identityPath`, loaded as `alcove invite`
 * loads a configuration's ({@link loadExistingCertificateModeIdentity}): a
 * file that is malformed, unreadable, or bound to a name other than
 * `termsIdentity` is refused, and so is a missing one, naming the `alcove
 * identity fingerprint` command that creates it. The refusals name `shownFile`
 * and where its path came from (`namedBy`).
 *
 * @throws {UsageError} for a missing, malformed, unreadable, or wrongly named
 *   file.
 */
async function loadAcceptSigningIdentity(params: {
  identityPath: string;
  shownFile: string;
  /** The path as the configuration file writes it, where it came from one. */
  asWritten: string | undefined;
  namedBy: IdentityFileNamedBy;
  termsIdentity: string;
  /** The acceptance keeps a configuration already at `configPath`. */
  keptConfiguration: boolean;
  configPath: string;
}): Promise<SigningIdentity> {
  const { shownFile, namedBy, termsIdentity, configPath } = params;
  const identity = await loadExistingCertificateModeIdentity(
    params.identityPath,
    termsIdentity,
    params.asWritten,
    (certificate) => {
      if (certificateAuthorizesIdentity(certificate, termsIdentity)) return;
      throw acceptWrongNameRefusal({
        identityFile: shownFile,
        resolvedFile: params.identityPath,
        namedBy,
        boundName: certificate.identity,
        termsIdentity,
        keptConfiguration: params.keptConfiguration,
        configPath,
      });
    },
  );
  if (identity !== undefined) return identity;
  const message = messageWithOperatorText`no signing identity file is at ${namedIdentityFile(
    shownFile,
    params.identityPath,
  )}, ${identityFileOrigin(namedBy, configPath)}, so nothing was written. Create one there with the command below, then run this command again.`;
  throw withCommandsToCopy(
    keepOperatorSuppliedText(new UsageError(message.text), message),
    [
      namedBy === "flag"
        ? `alcove identity fingerprint --identity-file=${shownCommandArgument(
            shownFile,
          )} --identity ${shownCommandArgument(termsIdentity)}`
        : `alcove identity fingerprint${configFileArgument(configPath)}`,
    ],
  );
}

/**
 * What a run over the kept configuration signs with, beside the block it
 * reads, where no `--identity-file` identity applies: under `signing.mode:
 * certificate`, the identity its `signing.identity_file` names, resolved
 * against the configuration's folder as `alcove exchange` resolves it, else
 * the one at the default location, checked as {@link acceptSigningIdentity}
 * checks the flag's. Undefined under any other mode, where the run does not
 * sign.
 *
 * @throws {UsageError} for a missing, malformed, unreadable, or wrongly named
 *   file.
 */
async function keptConfigurationSigning(params: {
  kept: SigningConfig | undefined;
  /** The partner fingerprint the run holds the partner to, if any. */
  partnerFingerprint: string | undefined;
  termsIdentity: string;
  configPath: string;
  log: { warn: (message: string) => void };
}): Promise<KeptConfigurationSigning | undefined> {
  const { kept, termsIdentity, configPath } = params;
  if (kept?.mode !== "certificate") return undefined;
  const written = kept.identityFile;
  const location = acceptIdentityLocation(written, configPath);
  warnOfSigningIdentityLocation(location, params.log);
  const identity = await loadAcceptSigningIdentity({
    identityPath: location.path,
    shownFile: location.path,
    asWritten: written,
    namedBy: written === undefined ? "default" : "keptConfiguration",
    termsIdentity,
    keptConfiguration: true,
    configPath,
  });
  return {
    run: {
      ...(written !== undefined && { identityFile: written }),
      persist: {
        signer: await signingKeyHandleFromIdentity(identity),
        identityFilePath: location.path,
        ...(params.partnerFingerprint !== undefined && {
          partnerFingerprint: params.partnerFingerprint,
        }),
        ...(kept.partnerPredecessor !== undefined && {
          partnerPredecessor: kept.partnerPredecessor,
        }),
        configPath,
      },
    },
    settings: kept,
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
 * Called once per acceptance, by {@link validateAccept}, which threads the
 * result to everything that needs it: the label the run proceeds under and the
 * terms {@link reconcileAcceptConfig} compares then act on one read of one file.
 *
 * Read through {@link readConfigDocument}, then validated: on a read or parse
 * failure this reports the path and reconciliation guidance, never the
 * parser's message. A schema failure from parseExchangeSpec (Zod) names field
 * paths and issue kinds, not the offending values, so its message is safe to
 * show.
 *
 * @internal exported for testing
 */
export function readExistingAcceptConfig(
  configPath: string,
  sources: { against: string; retryWith: string },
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
              failure.reason === "missing" ? "ENOENT" : failure.code,
            )}`;
      const message = messageWithOperatorText`${EXISTING_CONFIG_PREAMBLE}${operatorSuppliedText(
        configPath,
      )} but ${what}, so it cannot be compared against ${against}.${RECONCILE_RETRY_REMEDY} ${retryWith}.`;
      return keepOperatorSuppliedText(new UsageError(message.text), message);
    },
  });
  try {
    return parseExchangeSpec(parsed);
  } catch (err) {
    const message = messageWithOperatorText`${EXISTING_CONFIG_PREAMBLE}${operatorSuppliedText(
      configPath,
    )} but could not be parsed to compare against ${against}: ${describeConfigSchemaError(
      err,
    )}.${RECONCILE_RETRY_REMEDY} ${retryWith}.`;
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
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
      : `which expires ${redactAndSanitizeForDisplay(take.next.expires)}`;
  log.info(
    "took this invitation into the configuration at " +
      `${redactAndRenderOperatorSuppliedText(operatorSuppliedText(configPath))}: ` +
      "replaced the shared secret in " +
      `${redactAndRenderOperatorSuppliedText(operatorSuppliedText(take.kept.store.location))} ` +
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
 * Reconcile a pre-existing configuration file against an acceptance. Returns
 * `false` when no config was at `configPath` (a fresh one will be written);
 * `true` when one was and it agrees with the invitation (and, online, the URL),
 * so it is kept and only the key file is written. Throws a {@link UsageError} --
 * before the prompt and before any network activity -- when it disagrees,
 * showing the user exactly what to resolve, or when its own
 * `linkage_terms.deduplicate` is one the invitation's terms cannot hold.
 */
function reconcileAcceptConfig(params: {
  configPath: string;
  /**
   * The configuration already at `configPath` as {@link validateAccept} read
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
}): { reuse: boolean } {
  const { configPath, existing, myTerms, target, takenInvitation, log } =
    params;
  if (existing === undefined) return { reuse: false };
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

  const all: ReconcileDiff[] = [...conflicts, ...conn.conflicts];
  if (all.length > 0)
    throw reconcileConflictError({
      configPath,
      against,
      retryWith,
      diffs: all,
      ...(takenInvitation !== undefined && conn.conflicts.length === 0
        ? { remedy: KEPT_TERMS_DIFFER_REMEDY }
        : {}),
    });
  if (takenInvitation !== undefined)
    refuseTermsTheRunWouldNotTake(takenInvitation, existing, configPath);
  // After the comparisons above, which name the difference where there is one.
  checkDecodedInvitation(params.token, {
    identity: params.identity,
    ownDeduplicate: existing.linkageTerms.deduplicate,
    checksEndpointBroker: false,
  });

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
        `configuration at ${redactAndRenderOperatorSuppliedText(
          operatorSuppliedText(configPath),
        )}; ` +
        (takenInvitation !== undefined
          ? "the exchange runs on the saved connection instead, with your " +
            "connection flags applied for this run, and the saved config " +
            "is left unchanged:\n"
          : "they apply to this exchange only and the saved config is left " +
            "unchanged:\n") +
        conn.warnings.map((w) => `  - ${w}`).join("\n"),
    );

  log.info(
    conn.warnings.length === 0
      ? `the existing configuration at ${redactAndRenderOperatorSuppliedText(
          operatorSuppliedText(configPath),
        )} matches ${against}; ` +
          "it will be reused with its connection and linkage settings unchanged."
      : `the existing configuration at ${redactAndRenderOperatorSuppliedText(
          operatorSuppliedText(configPath),
        )} will be reused with its ` +
          "connection and linkage settings unchanged; " +
          (takenInvitation !== undefined
            ? "the exchange runs on its own connection."
            : "the connection differences above apply to this exchange only."),
  );
  return { reuse: true };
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

/** Whether a filedrop connection names any of its folders by name alone. */
function holdsFiledropFolderName(connection: ConnectionConfig): boolean {
  return (
    connection.channel === "filedrop" &&
    [connection.path, connection.inboundPath, connection.outboundPath].some(
      (folder) => folder !== undefined && isFiledropFolderName(folder),
    )
  );
}

/**
 * The next step of an acceptance whose terms match on a column type no input
 * column has: set it in the configuration written, then `alcove exchange`.
 * Where that is what stopped an acceptance that would have run, it says so
 * first.
 */
function columnTypesNote(params: {
  columnTypesToSet: ReadonlyArray<SemanticType>;
  configPath: string;
  stoppedForThem: boolean;
}): string {
  const types = params.columnTypesToSet.join(" or ");
  return (
    (params.stoppedForThem
      ? "this acceptance did not run the exchange: "
      : "") +
    `the invitation's terms match on a column of type ${types}, and no column ` +
    "of your input file has that type. In the metadata block of " +
    `${shownPath(params.configPath)}, set type: ${types} and role: linkage on ` +
    "the column to match on, then run 'alcove exchange' with your input file."
  );
}

/**
 * The next step of an acceptance whose configuration -- the one it wrote, or
 * the one it kept -- does not send a column the inviting party requests: name
 * each such column and the edit that sends it, then `alcove exchange`. Where
 * that is what stopped an acceptance that would have run, it says so first.
 * Each name is the partner's, escaped here at the log sink, one per line so a
 * name holding a separator stays one.
 */
function requestedColumnsNote(params: {
  unsentRequestedColumns: ReadonlyArray<string>;
  configPath: string;
  stoppedForThem: boolean;
  keptConfiguration: boolean;
}): string {
  const { unsentRequestedColumns, configPath, stoppedForThem } = params;
  const configuration =
    (params.keptConfiguration
      ? "the existing configuration at "
      : "the configuration written to ") +
    redactAndRenderOperatorSuppliedText(operatorSuppliedText(configPath));
  const edit = params.keptConfiguration
    ? "In its metadata block, set is_payload: true on each one you agreed " +
      "to send, with a role other than ignored, adding an entry with role: " +
      "payload for one it does not list"
    : "They are listed in its metadata block with is_payload: false. Set " +
      "is_payload: true on each one you agreed to send";
  return (
    (stoppedForThem
      ? "this acceptance did not run the exchange: your partner's run " +
        "refuses an exchange that does not send the columns it requests " +
        `from you, and ${configuration} does not send these:\n`
      : `the invitation requests columns from you that ${configuration} ` +
        "does not send:\n") +
    unsentRequestedColumns
      .map((name) => `  - ${redactAndSanitizeForDisplay(name)}\n`)
      .join("") +
    `${edit}, then run 'alcove exchange' with your input file at the agreed ` +
    "time."
  );
}

/**
 * The next step of an acceptance whose configuration -- the one it wrote, or
 * the one it kept -- does not sign where the invitation's inviter does: the
 * exchange is refused on both sides until this party signs, so the commands
 * that make a signing identity, turn signing on, and run the exchange, one
 * per line to copy. `keyPath` is the key file the exchange reads, undefined
 * where the key is in a key store. Where that is what stopped an acceptance
 * that would have run, it says so first.
 */
function partnerSignsNote(params: {
  configPath: string;
  keyPath: string | undefined;
  stoppedForThem: boolean;
  keptConfiguration: boolean;
  /** The configuration names a signing identity file already. */
  namesIdentityFile: boolean;
}): string {
  const configuration =
    (params.keptConfiguration
      ? "the existing configuration at "
      : "the configuration written to ") + shownPath(params.configPath);
  const configFile = configFileArgument(params.configPath);
  const keyFile =
    params.keyPath === undefined ||
    params.keyPath === defaultKeyFileFor(params.configPath)
      ? ""
      : ` --key-file ${shownCommandArgument(params.keyPath)}`;
  return (
    (params.stoppedForThem
      ? "this acceptance did not run the exchange: "
      : "") +
    "your partner signs receipts and the exchange is refused until you sign " +
    `too, but no signing identity of yours was found, so ${configuration} ` +
    "does not sign. " +
    (params.namesIdentityFile
      ? "To create the signing identity file it names and sign, run:\n"
      : "To create a signing identity and sign, run:\n") +
    `  alcove identity fingerprint${configFile}\n` +
    `  alcove config set${configFile} signing.mode=certificate\n` +
    `  alcove exchange${configFile}${keyFile} INPUT_FILE`
  );
}

const ACCEPT_PROVISIONING_COMMAND: OfflineProvisioningCommand = {
  writingFor: "this acceptance",
  rerun: "accept the invitation again",
};

// --- Handler -----------------------------------------------------------------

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
            reviewKeptConfiguration({ token, options, log, refused }),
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
        ...(argv["identity-file"] !== undefined && {
          identityFile: singleValue(argv, "identity-file") as string,
        }),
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
            }
          : {}),
      }).catch((error: unknown) => {
        // The exit boundary writes the terminal event to the opened stream.
        if (failureCauseOf(error)?.kind === "memory-shortfall")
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
              ready.dataSpec.standardization,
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
      const configPathOnSurface = redactAndRenderOperatorSuppliedText(
        operatorSuppliedText(options.configFile),
      );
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
        ...(ownColumnByField !== undefined && { ownColumnByField }),
        ownSideGrouped: ownTerms.deduplicate,
        ...(keptConfigurationTake !== undefined
          ? {
              keptConfigurationTake: {
                take: keptConfigurationTake,
                configPath: configPathOnSurface,
                keyLocation: redactAndRenderOperatorSuppliedText(
                  operatorSuppliedText(
                    keptConfigurationTake.kept.store.location,
                  ),
                ),
                ...(ready.signing?.savedIdentityFile !== undefined && {
                  signingIdentityFile: redactAndRenderOperatorSuppliedText(
                    operatorSuppliedText(ready.signing.savedIdentityFile),
                  ),
                }),
                ...(ready.signing?.defaultIdentityFile !== undefined && {
                  signingIdentityDefault: redactAndRenderOperatorSuppliedText(
                    operatorSuppliedText(ready.signing.defaultIdentityFile),
                  ),
                }),
                runsExchange: keptRun !== undefined,
                ...(keptRun !== undefined && { runWrites: keptRun.writes }),
              },
            }
          : keptRun !== undefined
            ? {
                keptRunWrites: {
                  configPath: configPathOnSurface,
                  writes: keptRun.writes,
                },
              }
            : {}),
        beforeRepeatedFacts: () => {
          if (keptRun !== undefined)
            displayKeptRunNotices(keptRun, consentSurface, log);
          else if (ownTerms.deduplicate)
            displayOwnGrouping(consentSurface, ownTerms);
        },
      });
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
        const answer = await promptConfirmOrClosed(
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
        if (answer === "closed")
          throw new UsageError(
            "standard input ended at the question above, so it was not " +
              "answered and no files were written. " +
              ACCEPT_CONSENT_REMEDY,
          );
        confirmed = answer === "yes";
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

      // The two running modes reach one bootstrap: what differs between them is
      // where the connection came from -- the acceptance's own URL, or the
      // invitation's webrtc endpoint -- and that decision was made in
      // validateAccept. Everything from here (the config, key file, record,
      // result, and every consent record below) is written identically.
      const inviterSigningFingerprint =
        ready.accepted.inviterSigningFingerprint;
      const signing = ready.signing;
      // What --identity-file writes into a kept configuration, through
      // `alcove config set`'s own write.
      const signingEdits = (keptConfigPath: string) =>
        signing !== undefined
          ? signingIdentityEdits(
              keptConfigPath,
              signing.keptByConfiguration ? undefined : signing.identityFile,
            )
          : [];
      const signingWrites = signingEdits(options.configFile).map(
        ({ keyPath }) => keyPath,
      );
      const writeSigning = (keptConfigPath: string): void => {
        if (signing !== undefined)
          persistOwnSettings(keptConfigPath, () =>
            signingEdits(keptConfigPath),
          );
      };
      if (ready.mode === "online" || ready.mode === "endpointRun") {
        // Opened at the decision to run, ahead of every step that can fail
        // from here, so each such failure ends the stream with its terminal
        // event.
        const eventStream = openEventStream(options.eventStream);
        const keptSigning =
          ready.mode === "online" ? ready.keptSigning : undefined;
        // Where the invitation states no fingerprint, a run signing from the
        // kept configuration records the pin its first contact adopts unless
        // the file has one, so it takes the checks `alcove exchange` makes
        // before contact.
        const adoptsPinInto =
          inviterSigningFingerprint === undefined
            ? keptSigning?.settings
            : undefined;
        if (ready.reuseExistingConfig) {
          assertPartnerFingerprintRecordable(adoptsPinInto, options.configFile);
          // The run writes a kept configuration here and after it has made
          // contact; a value it writes that the file reaches through a YAML
          // anchor, alias, or merge key is refused before the first write.
          assertRunConfigWritesUnanchored(options.configFile, [
            ...(inviterSigningFingerprint !== undefined
              ? [["signing", "partner_fingerprint"]]
              : []),
            ...signingWrites,
            ...exchangeRunConfigWrites({
              connection: ready.connection,
              signing: adoptsPinInto,
              linkageTerms: ready.dataSpec.linkageTerms,
              acceptanceRecordWritten: true,
            }),
          ]);
        }
        // A kept configuration takes the pin here, before the run contacts
        // anything, as the offline acceptance's does: the run touches a kept
        // configuration only after the terms exchange saved the rotated key,
        // so a run stopped before then would leave the pin unwritten.
        if (
          ready.reuseExistingConfig &&
          inviterSigningFingerprint !== undefined
        ) {
          const keptPinRefresh = refuseLocalWriteFault(
            ACCEPT_PROVISIONING_COMMAND,
            {
              what: `your partner's signing fingerprint into ${redactAndRenderOperatorSuppliedText(operatorSuppliedText(options.configFile))}`,
            },
            () =>
              persistAcceptedPartnerFingerprint(
                options.configFile,
                inviterSigningFingerprint,
              ),
          );
          const keptPinNotice = acceptedPinNotice(
            keptPinRefresh,
            inviterSigningFingerprint,
            options.configFile,
          );
          if (keptPinNotice !== undefined) log.info(keptPinNotice);
        }
        if (ready.reuseExistingConfig && signing !== undefined)
          refuseLocalWriteFault(
            ACCEPT_PROVISIONING_COMMAND,
            {
              what: `your signing settings into ${shownPath(options.configFile)}`,
            },
            () => writeSigning(options.configFile),
          );
        const keptKeyStore = ready.keyStore;
        const acceptorSigning = signing ?? keptSigning?.run;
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
          verbosity: options.verbosity,
          loggerName: "accept",
          logFile: options.logFile,
          writeRecord: options.record,
          eventStream,
          allowMemoryShortfall: options.allowMemoryShortfall,
          reuseExistingConfig: ready.reuseExistingConfig,
          provision: options.serverProvisionRead,
          ...(ready.mode === "online"
            ? { credentials: ready.credentials }
            : {}),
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
        return;
      }

      // Opened at the decision to run, as on the two running modes above.
      const keptRunEventStream =
        keptRun !== undefined
          ? openEventStream(options.eventStream)
          : undefined;
      const spec: ExchangeSpec = {
        connection: ready.connection,
        ...withKeyStoreConfig(ready.dataSpec, keyStoreConfig),
        // Persist the invitation's declared cardinality side so the later
        // `alcove exchange` holds the partner's presented value to it
        // (assertPresentedDeduplicateMatchesInvitation): offline accept's
        // enforcement happens at a separate invocation, so a declaration held
        // only in memory would bind nothing. The invitation's
        // linkage terms hold the INVITER's own side; this party's own value is
        // the mirror's false and rides `linkageTerms` in the spread above.
        expectedPartnerDeduplicate: ready.accepted.expectedPartnerDeduplicate,
        ...(inviterSigningFingerprint !== undefined
          ? {
              signing: acceptedSigningBlock(inviterSigningFingerprint, signing),
            }
          : {}),
      };
      const invitationRelay = ready.accepted.invitationRelay;
      // Widened by the assertion: the refresh callback assigns it, which
      // control-flow narrowing does not follow.
      let relayRefresh = undefined as InvitationRelayRefresh | undefined;
      let pinRefresh: AcceptedPinRefresh =
        inviterSigningFingerprint !== undefined ? "set" : "unchanged";
      // When reusing a pre-existing config, only the key file is written, after
      // the records below, leaving the rest of the user's config untouched.
      const reusedConfig = {
        reuse: (
          keptConfigPath: string,
          retainModeSettings: ReadonlyArray<RetainModeSetting> = [],
        ): void => {
          // Each write below is its own, so a path one of them would refuse
          // is refused here, before the first leaves the file changed.
          assertRunConfigWritesUnanchored(
            keptConfigPath,
            [
              ["expected_partner_deduplicate"],
              ...invitationRelayWrites(keptConfigPath, invitationRelay),
              ...(inviterSigningFingerprint !== undefined
                ? [["signing", "partner_fingerprint"]]
                : []),
              ...signingWrites,
              ...retainModeSettings.map((setting) => [
                "connection",
                "options",
                setting,
              ]),
            ],
            "writing the configuration or the key file",
          );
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
          relayRefresh = persistInvitationRelay(
            keptConfigPath,
            invitationRelay,
          );
          // A new invitation is how a pin changes, so the fingerprint it
          // states replaces the one on file; a token stating none leaves it.
          if (inviterSigningFingerprint !== undefined)
            pinRefresh = persistAcceptedPartnerFingerprint(
              keptConfigPath,
              inviterSigningFingerprint,
            );
          writeSigning(keptConfigPath);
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
        },
      };
      if (keptConfigurationTake !== undefined) {
        await writeKeptConfigurationTake({
          configPath: options.configFile,
          take: keptConfigurationTake,
          writeRecords: () =>
            refuseLocalWriteFault(
              ACCEPT_PROVISIONING_COMMAND,
              { what: "the configuration" },
              () =>
                reusedConfig.reuse(
                  options.configFile,
                  keptConfigurationTake.retainModeSettings,
                ),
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
                `${redactAndRenderOperatorSuppliedText(operatorSuppliedText(options.configFile))} ` +
                `back as it was (${sanitizeErrorForDisplay(err)}), so it may ` +
                "hold records of this invitation while its key holds the " +
                "secret it replaced. Accept the invitation again to finish " +
                "taking it in, before running 'alcove exchange'.",
            ),
        });
        if (relayRefresh === undefined)
          throw new InternalConsistencyError(
            "internal error: the kept configuration's records were not refreshed",
          );
        logKeptConfigurationTakeOutcome({
          log,
          take: keptConfigurationTake,
          configPath: options.configFile,
          relayNote: keptConfigurationRelayNote(
            relayRefresh,
            invitationRelay !== undefined,
            keptConfigurationTake.retainModeSettings !== undefined,
          ),
          runsNext: keptRun !== undefined,
        });
        const takePinNotice =
          inviterSigningFingerprint !== undefined
            ? acceptedPinNotice(
                pinRefresh,
                inviterSigningFingerprint,
                options.configFile,
              )
            : undefined;
        if (takePinNotice !== undefined) log.info(takePinNotice);
        if (ready.unsentRequestedColumns.length > 0)
          log.info(
            requestedColumnsNote({
              unsentRequestedColumns: ready.unsentRequestedColumns,
              configPath: options.configFile,
              stoppedForThem: ready.stop === "requestedColumns",
              keptConfiguration: true,
            }),
          );
        if (ready.partnerSigns === true)
          log.info(
            partnerSignsNote({
              configPath: options.configFile,
              keyPath:
                keptConfigurationTake.kept.store.kind === "file"
                  ? keptConfigurationTake.kept.store.location
                  : undefined,
              stoppedForThem: ready.stop === "partnerSigns",
              keptConfiguration: true,
              namesIdentityFile: ready.keptNamesIdentityFile === true,
            }),
          );
        if (keptRun !== undefined)
          await runFromKeptConfiguration({
            options,
            run: keptRun,
            keyLocation: keptConfigurationTake.kept.store.location,
            log,
            writePlainLine,
            eventStream: keptRunEventStream,
          });
        return;
      }
      // The acceptor's key holds the invitation token without an expiry; the
      // inviter's copy has the expiry. The token rotates on first exchange.
      const acceptedKey: KeyFile = await invitedKeyContents(
        ready.token.sharedSecret,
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
          () => reusedConfig.reuse(configPath),
        );
        await saveAcceptedKeyInStore(keyStore, acceptedKey);
        keyLocation = keyStore.location;
      } else {
        ({ configPath, keyPath: keyLocation } = provisionOfflineCommandFiles(
          ACCEPT_PROVISIONING_COMMAND,
          ready.reuseExistingConfig ? reusedConfig : { write: spec },
          acceptedKey,
          { configPath: options.configFile, keyPath: options.keyFile },
        ));
      }

      if (ready.reuseExistingConfig) {
        if (relayRefresh === undefined)
          throw new InternalConsistencyError(
            "internal error: the kept configuration's records were not refreshed",
          );
        log.info(
          `reused the existing configuration at ${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(configPath),
          )}; it already matches the invitation, so ` +
            keptConfigurationRelayNote(
              relayRefresh,
              invitationRelay !== undefined,
            ),
        );
      } else if (ready.seeded && ready.connection.channel === "webrtc")
        // A webrtc connection block is complete as seeded: the endpoint is the
        // whole locator and the channel authenticates from the shared secret, so
        // there is no credential for the operator to add before running it.
        log.info(
          `wrote config to ${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(configPath),
          )}, seeding the connection block from the ` +
            "invitation's endpoint; it needs no credentials of your own." +
            (ready.unsentRequestedColumns.length === 0 &&
            ready.columnTypesToSet.length === 0
              ? ` ${RUN_EXCHANGE_NEXT}`
              : ""),
        );
      else if (ready.connectionFromUrl)
        log.info(
          `wrote config to ${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(configPath),
          )}, with the connection from the URL and your connection flags.` +
            (ready.unsentRequestedColumns.length === 0 &&
            ready.columnTypesToSet.length === 0
              ? ` ${RUN_EXCHANGE_NEXT}`
              : ""),
        );
      else if (ready.ownSideFromFlags === true)
        log.info(
          `wrote config to ${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(configPath),
          )}, with the connection from the invitation's endpoint and your ` +
            "connection flags; review it before running 'alcove exchange'.",
        );
      else if (ready.seeded && holdsFiledropFolderName(ready.connection))
        log.info(
          `wrote config to ${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(configPath),
          )}, seeding the connection block from the invitation's endpoint, ` +
            "which names each folder without its path; set each path in the " +
            "connection block to the absolute path of your own folder of " +
            "that name before running 'alcove exchange'.",
        );
      else if (ready.seeded)
        log.info(
          `wrote config to ${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(configPath),
          )}, seeding the connection block from the ` +
            "invitation's endpoint; review it and add your own credentials " +
            `before running 'alcove exchange'. ${CONNECTION_BLOCK_NOTICE}`,
        );
      else
        log.info(
          `wrote config to ${redactAndRenderOperatorSuppliedText(
            operatorSuppliedText(configPath),
          )}; fill in the connection block before ` +
            `running 'alcove exchange'. ${CONNECTION_BLOCK_NOTICE}`,
        );
      if (ready.columnTypesToSet.length > 0)
        log.info(
          columnTypesNote({
            columnTypesToSet: ready.columnTypesToSet,
            configPath,
            stoppedForThem: ready.stop === "columnTypes",
          }),
        );
      if (ready.unsentRequestedColumns.length > 0)
        log.info(
          requestedColumnsNote({
            unsentRequestedColumns: ready.unsentRequestedColumns,
            configPath,
            stoppedForThem: ready.stop === "requestedColumns",
            keptConfiguration: ready.reuseExistingConfig,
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
          }),
        );
      const pinNotice =
        inviterSigningFingerprint !== undefined
          ? acceptedPinNotice(pinRefresh, inviterSigningFingerprint, configPath)
          : undefined;
      if (pinNotice !== undefined) log.info(pinNotice);
      log.info(
        keyStore !== undefined
          ? `saved the shared secret in ${redactAndRenderOperatorSuppliedText(
              operatorSuppliedText(keyLocation),
            )}.`
          : `wrote key file to ${redactAndRenderOperatorSuppliedText(
              operatorSuppliedText(keyLocation),
            )}. Keep it private.`,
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
    });
  } finally {
    closeLogging?.();
  }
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
    throw keepOperatorSuppliedText(new UsageError(message.text), message);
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
      csvDelimiterOverrideReported: true,
      noticesShownBeforeRun: true,
    });
  } catch (err) {
    log.error(
      "this acceptance wrote the invitation into the configuration at " +
        `${redactAndRenderOperatorSuppliedText(operatorSuppliedText(options.configFile))} ` +
        "and the key in " +
        `${redactAndRenderOperatorSuppliedText(operatorSuppliedText(keyLocation))} ` +
        "before the exchange began. To run the exchange again, use 'alcove " +
        "exchange' with your input file, not 'alcove accept'.",
    );
    throw err;
  }
}

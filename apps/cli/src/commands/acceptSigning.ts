// What `alcove accept` signs receipts with: the identity `--identity-file`
// names, the one found where no flag names one, and the one a kept
// configuration names, with the lines and refusals about each.

import { reasonTermsCannotStateIdentity } from "@alcove/linkage-terms/linkageTermsSchema";
import { InternalConsistencyError, UsageError } from "@alcove/errors/errors";
import {
  certificateAuthorizesIdentity,
  computeCertificateFingerprint,
} from "@alcove/core/records/signingIdentity";
import {
  existingSigningKeyAdvice,
  PARTNER_SIGNS,
} from "@alcove/core/consent/partnerSigns";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import {
  redactAndSanitizeForDisplay,
  sanitizeErrorForDisplay,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { ExchangeSpec } from "@alcove/core/config/exchangeSpec";
import type { SigningConfig } from "@alcove/core/config/signing";
import type {
  CertificateBody,
  SigningIdentity,
} from "@alcove/core/records/signingIdentity";
import type { getLogger } from "@alcove/untrusted-text/logger";
import type { MessageWithOperatorText } from "@alcove/untrusted-text/operatorSuppliedText";
import {
  pathsNameOneFile,
  pathToWriteInConfigFile,
  resolveConfigFilePath,
} from "@alcove/party-files/configFilePaths";
import { expandTilde } from "@alcove/party-files/fileUtils";
import {
  locateOwnSigningIdentity,
  namedIdentityFile,
  resolveNamedFile,
  signingIdentitySourceWords,
  warnOfSigningIdentityLocation,
} from "@alcove/party-files/signingIdentityLocation";
import type { SigningIdentityLocation } from "@alcove/party-files/signingIdentityLocation";
import {
  configFileArgument,
  shownCommandArgument,
  shownPath,
} from "@alcove/party-files/commandLine";
import {
  commandsToCopyBeneath,
  withCommandsToCopy,
} from "@alcove/errors/commandsToCopy";

import {
  loadExistingCertificateModeIdentity,
  suppliedNameCheck,
  type NameCheck,
} from "../certificateModeIdentity";
import type { ConsentSurfaceSink } from "../invitationDisplay";
import { defaultKeyFileFor } from "../keyFile";
import {
  optionalIdentity,
  resolveKeptConfigurationIdentity,
} from "../partyIdentity";
import { signingPersistFor, type SigningPersist } from "../protocol";
import { sharedFolderHolding } from "../resultFile";
import type { SharedFolderConnection } from "../resultFile";
import {
  identityPathRefusal,
  keyFolderToCheck,
  reportSigningKey,
  signingKeyForReceipts,
  signingKeyPlaceNow,
  signingKeyWriteRefusal,
  type KeyWriteRefusalFor,
} from "../signingKey";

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
export interface KeptConfigurationSigning {
  run: AcceptorSigning;
  settings: SigningConfig;
}

/** The signing identity an acceptance signs with: one already checked, or one
 * made once the invitation is accepted. */
export interface AcceptSigning {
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
  /** The fingerprint of the key; absent where accepting makes it. */
  fingerprint?: string;
  /** Accepting makes the key where there is none. */
  makesKey?: true;
  /**
   * Refuse a key for a name other than `suppliedIdentity`, or without it the
   * kept configuration's. Present for a key not yet compared: one there
   * already, over a kept configuration, with `--identity` given, since only
   * the caller knows whether the flag applies ({@link refuseKeptSigningKey}).
   */
  refuseOtherName?: (suppliedIdentity: string | undefined) => void;
  /**
   * What a run this acceptance makes signs with. Called once, after the
   * invitation is accepted and before the configuration is written, since it
   * makes the key where there is none.
   */
  signsWith: () => Promise<SigningPersist>;
}

/** The signing key an acceptance asks whether to make. */
export interface OfferedSigningKey {
  /** Where the key is made. */
  keyPath: string;
  /** Said beside the question where that place is, or may be, inside the
   * shared folder. */
  sharedFolderLine?: string;
}

/** Signed receipts an acceptance can turn on by making the signing key, or,
 * where the key may not be written, the lines saying so. */
export type SigningKeyOffer =
  | {
      notOffered?: undefined;
      key: OfferedSigningKey;
      /** The line saying what accepting does once the offer is taken. */
      line: string;
      signing: AcceptSigning;
    }
  | { notOffered: readonly string[] };

/**
 * Where an acceptance's signing identity file is named: `--identity-file`,
 * `signing.identity_file` in the configuration it keeps, or no flag or setting,
 * the default location: `keptDefault` for a kept configuration that signs
 * already, `default` otherwise.
 */
type IdentityFileNamedBy =
  "flag" | "keptConfiguration" | "keptDefault" | "default";

/** The flag or setting that takes another path for the identity file. For the
 * default location of a configuration that signs already it is the setting,
 * since `--identity-file` applies there only where the invitation states a
 * fingerprint. */
function identityFileSetting(
  namedBy: IdentityFileNamedBy,
): "--identity-file" | "signing.identity_file" {
  return namedBy === "keptConfiguration" || namedBy === "keptDefault"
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
  if (namedBy === "default" || namedBy === "keptDefault")
    return messageWithOperatorText`the default location for your signing key`;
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
  const create = `create a signing key for "${termsIdentity}" at another path with the command below, with PATH replaced by that path, and name that path in ${identityFileSetting(namedBy)}${namedBy === "keptConfiguration" ? ", and in --identity-file if you give it" : ""}`;
  const origin = identityFileOrigin(namedBy, configPath);
  const stateName = params.keptConfiguration
    ? messageWithOperatorText`set linkage_terms.identity in ${operatorSuppliedText(
        configPath,
      )} to that name`
    : "give --identity that name";
  const unstatable = reasonTermsCannotStateIdentity(boundName);
  const message =
    unstatable === undefined
      ? messageWithOperatorText`the signing key file ${file}, ${origin}, is bound to the name "${boundName}", but your name in these terms is "${termsIdentity}", so your partner would refuse it and nothing was written. If "${boundName}" is your name in these terms, ${stateName} and run this command again; otherwise ${create}.`
      : messageWithOperatorText`the signing key file ${file}, ${origin}, is bound to a name linkage terms cannot hold (${unstatable}), so your partner would refuse it and nothing was written. To proceed, ${create}.`;
  return withCommandsToCopy(
    keepOperatorSuppliedText(new UsageError(message.text), message),
    [
      "alcove signing fingerprint --identity-file PATH --identity " +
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
export function partnerSigningUnknownLine(configPath: string): string {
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
 * configuration names another identity file, which it keeps.
 *
 * The file is loaded as `alcove invite` loads a configuration's
 * ({@link loadExistingCertificateModeIdentity}), so one that is malformed,
 * unreadable, or bound to a name other than `termsIdentity` is refused; over a
 * kept configuration and with `--identity` given, the name is left to {@link
 * AcceptSigning.refuseOtherName}. A missing one is refused too, naming the
 * `alcove signing fingerprint` command that creates it.
 *
 * @throws {UsageError} for a missing, malformed, unreadable, or wrongly named
 *   file.
 */
export async function acceptSigningIdentity(params: {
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
  /** `--identity`, as given. */
  suppliedIdentity: string | undefined;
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
          : ` with the signing key file ${shownPath(keptIdentityFile)}, which it keeps.`),
    );
    return undefined;
  }
  if (inviterSigningFingerprint === undefined) {
    const identityArgument =
      keptIdentityFile === undefined
        ? ` signing.identity_file=${shownCommandArgument(identityFile)}`
        : "";
    log.info(
      "--identity-file has no effect on this acceptance: the invitation " +
        "does not state your partner's signing fingerprint, so the " +
        "acceptance does not turn signing on. If you and your partner agree " +
        "to sign receipts, run this once it finishes" +
        (keptIdentityFile === undefined
          ? ":\n"
          : `, to sign with the signing key file ${shownPath(keptIdentityFile)}, ` +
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
      `signing.identity_file=${shownCommandArgument(identityFile)}`;
    const keeps =
      "--identity-file has no effect on this acceptance: the existing " +
      `configuration at ${shownPath(configPath)} names another signing ` +
      `key file, ${shownPath(keptIdentityFile)}, which it keeps.`;
    log.warn(
      params.runsSigned
        ? `${keeps} If this acceptance runs the exchange, it signs with ` +
            `${shownPath(keptIdentityFile)}, and your partner pins that ` +
            "key. To sign with the key --identity-file names " +
            "after that, run the command below once this acceptance " +
            "finishes; your partner then refuses your signed exchanges " +
            "until they check your new fingerprint with you and trust it on " +
            "their side with 'alcove config set " +
            "signing.partner_fingerprint=FINGERPRINT':\n" +
            switchCommand
        : `${keeps} To sign with the key --identity-file names ` +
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
  const file: AcceptIdentityFile = {
    identityPath,
    shownFile: identityFile,
    asWritten: undefined,
    namedBy: keptIdentityFile === undefined ? "flag" : "keptConfiguration",
    termsIdentity,
    keptConfiguration: params.keptConfiguration,
    configPath,
    nameLeftToCaller: nameLeftToCaller(params),
  };
  const identity = await loadAcceptSigningIdentity({
    ...file,
    whenMissing: "refuse",
  });
  const fingerprint = await computeCertificateFingerprint(identity.certificate);
  // Where the kept configuration already names this file, its spelling is the
  // one written, since the write keeps a stated value as it is.
  const writtenIdentityFile = keptIdentityFile ?? identityFile;
  params.emit(
    "signing: accepting sets signing.mode to certificate and " +
      `signing.identity_file to ${shownPath(savedIdentityFile)} in ` +
      `${shownPath(configPath)}, so your exchanges sign receipts with that ` +
      `key, fingerprint ${fingerprint}. It also pins your partner's ` +
      "signing fingerprint, " +
      `${redactAndSanitizeForDisplay(inviterSigningFingerprint)}, from the ` +
      "invitation.",
  );
  const persist = await signingPersistFor({
    identity,
    identityFilePath: identityPath,
    partnerFingerprint: inviterSigningFingerprint,
    partnerPredecessor: params.keptPartnerPredecessor,
    configPath,
  });
  return {
    identityFile: writtenIdentityFile,
    savedIdentityFile,
    keptByConfiguration: keptIdentityFile !== undefined,
    fingerprint,
    ...otherNameRefusal(file, identity),
    signsWith: async () => persist,
  };
}

/** What {@link foundAcceptSigningIdentity} and {@link signingKeyOffer} read. */
interface UnflaggedSigningParams {
  inviterSigningFingerprint: string | undefined;
  keptIdentityFile: string | undefined;
  keptSigningMode: SigningConfig["mode"] | undefined;
  keptConfiguration: boolean;
  keptPartnerPredecessor: SigningConfig["partnerPredecessor"];
  termsIdentity: string;
  configPath: string;
  log: ReturnType<typeof getLogger>;
}

/**
 * The signing identity an acceptance with no `--identity-file` signs with,
 * where the invitation states the partner's signing fingerprint and the kept
 * configuration, if any, does not sign yet: the file the kept
 * configuration's `signing.identity_file` names, else the one at the default
 * location. Undefined where the invitation states no fingerprint, the kept
 * configuration signs already, or no file is there. Nothing is written for a
 * default location's path. `atTerminal` also states that the partner signs.
 * The key's name is judged as {@link acceptSigningIdentity} judges it.
 *
 * @throws {UsageError} for a malformed, unreadable, or wrongly named file.
 */
export async function foundAcceptSigningIdentity(
  params: UnflaggedSigningParams & {
    /** `--identity`, as given. */
    suppliedIdentity: string | undefined;
    atTerminal: boolean;
    emit: ConsentSurfaceSink;
  },
): Promise<AcceptSigning | undefined> {
  const { inviterSigningFingerprint, configPath } = params;
  if (
    inviterSigningFingerprint === undefined ||
    params.keptSigningMode === "certificate"
  )
    return undefined;
  const { location, file: found, written } = unflaggedIdentityFile(params);
  const file = { ...found, nameLeftToCaller: nameLeftToCaller(params) };
  const identity = await loadAcceptSigningIdentity({
    ...file,
    whenMissing: "findNone",
  });
  if (identity === undefined) return undefined;
  warnOfSigningIdentityLocation(location, params.log);
  const fingerprint = await computeCertificateFingerprint(identity.certificate);
  if (params.atTerminal) params.emit(PARTNER_SIGNS);
  params.emit(
    "signing: accepting sets signing.mode to certificate in " +
      `${shownPath(configPath)}, so your exchanges sign receipts with the ` +
      `signing key at ${shownPath(location.path)} ` +
      `(${signingIdentitySourceWords(location.source)}), fingerprint ` +
      `${fingerprint}. It also pins your partner's signing fingerprint, ` +
      `${redactAndSanitizeForDisplay(inviterSigningFingerprint)}, from the ` +
      "invitation.",
  );
  const persist = await signingPersistFor({
    identity,
    identityFilePath: location.path,
    partnerFingerprint: inviterSigningFingerprint,
    partnerPredecessor: params.keptPartnerPredecessor,
    configPath,
  });
  return {
    ...written,
    fingerprint,
    ...otherNameRefusal(file, identity),
    signsWith: async () => persist,
  };
}

/**
 * The check {@link signingKeyForReceipts} makes before it writes a key, naming
 * a step this acceptance takes: a new configuration has no file to set
 * `signing.identity_file` in, and `--identity-file` takes only a key already
 * made.
 */
function acceptKeyWriteRefusal(
  keptConfiguration: boolean,
  termsIdentity: string,
): KeyWriteRefusalFor {
  return (location, connection) => {
    const refusalNaming = (namedWith: string): UsageError | undefined =>
      signingKeyWriteRefusal(location, connection, namedWith);
    if (keptConfiguration) return refusalNaming("signing.identity_file");
    const refusal = refusalNaming(
      "--identity-file, once the command below, with PATH replaced by that " +
        "path, has made the key there",
    );
    return (
      refusal &&
      withCommandsToCopy(refusal, [
        "alcove signing fingerprint --identity-file PATH --identity " +
          shownCommandArgument(termsIdentity),
      ])
    );
  };
}

/**
 * The line beside an offer to make a key at `location`: that it is inside a
 * folder of `shared`, or the configuration's folder to check
 * ({@link keyFolderToCheck}); undefined where neither applies. The shared
 * folder is not written out: a kept configuration can hold the path an earlier
 * invitation wrote.
 */
function sharedFolderLine(
  shared: SharedFolderConnection,
  location: SigningIdentityLocation,
): string | undefined {
  const folder = keyFolderToCheck(location, shared);
  if (folder !== undefined)
    return (
      `The key goes in ${shownPath(folder)}. If that is the folder you share ` +
      "with your partner, answer no: your partner could read the key and " +
      "sign as you."
    );
  if (sharedFolderHolding(shared, location.path) === undefined)
    return undefined;
  return (
    "That place is inside the shared folder, so anyone who can read that " +
    "folder, your partner included, could read your signing key and sign as " +
    "you. To make the key elsewhere, answer no, then set " +
    "signing.identity_file to a path outside the folder."
  );
}

/**
 * What an acceptance for which {@link foundAcceptSigningIdentity} found no
 * file can offer: the key made at the same location once the invitation is
 * accepted. A key found there in the meantime is the one that signs, and a
 * location with another path by then is refused. Where the key may not or
 * cannot be written there, no offer, and why.
 */
export function signingKeyOffer(
  params: UnflaggedSigningParams & {
    inviterSigningFingerprint: string;
    /** The channel and every folder this acceptance knows to be shared. */
    shared: SharedFolderConnection;
  },
): SigningKeyOffer {
  const { inviterSigningFingerprint, keptIdentityFile, configPath, log } =
    params;
  const { shared } = params;
  const { location, file, written } = unflaggedIdentityFile(params);
  const writeRefusal = acceptKeyWriteRefusal(
    params.keptConfiguration,
    params.termsIdentity,
  );
  const refusal =
    writeRefusal(location, shared) ?? identityPathRefusal(location.path);
  if (refusal !== undefined) {
    const commands = commandsToCopyBeneath(refusal);
    return {
      notOffered: [
        PARTNER_SIGNS,
        `Signed receipts are not offered: ${sanitizeErrorForDisplay(refusal)}`,
        ...(commands !== undefined ? [commands] : []),
      ],
    };
  }
  const line = sharedFolderLine(shared, location);
  const askedAbout = signingKeyPlaceNow(location);
  return {
    key: {
      keyPath: location.path,
      ...(line !== undefined && { sharedFolderLine: line }),
    },
    line:
      "signing: accepting makes your signing key at " +
      `${shownPath(location.path)} ` +
      `(${signingIdentitySourceWords(location.source)}) if none is there, ` +
      `and sets signing.mode to certificate in ${shownPath(configPath)}, so ` +
      "your exchanges sign receipts with that key. It also pins your " +
      "partner's signing fingerprint, " +
      `${redactAndSanitizeForDisplay(inviterSigningFingerprint)}, from the ` +
      "invitation.",
    signing: {
      ...written,
      makesKey: true,
      signsWith: async () => {
        const key = await signingKeyForReceipts(
          configPath,
          {
            connection: shared,
            linkageTerms: { identity: params.termsIdentity },
            signing: { identityFile: keptIdentityFile },
          },
          log,
          writeRefusal,
          askedAbout,
        );
        const identityPath = key.location.path;
        const persist = await signingPersistFor({
          identity: await loadAcceptSigningIdentity({
            ...file,
            identityPath,
            shownFile: identityPath,
            whenMissing: "refuse",
          }),
          identityFilePath: identityPath,
          partnerFingerprint: inviterSigningFingerprint,
          partnerPredecessor: params.keptPartnerPredecessor,
          configPath,
        });
        reportSigningKey(key, log);
        return persist;
      },
    },
  };
}

/** What `alcove accept` asks at a terminal about making a key: the lines ahead
 * of the question, and the question. */
export function signingKeyOfferPrompt({
  keyPath,
  sharedFolderLine,
}: OfferedSigningKey): {
  lines: string[];
  question: string;
} {
  return {
    lines: [
      PARTNER_SIGNS,
      `You have no signing key at ${shownPath(keyPath)}. ` +
        existingSigningKeyAdvice("copy it there and answer yes to use it"),
      ...(sharedFolderLine !== undefined ? [sharedFolderLine] : []),
    ],
    question:
      "Turn on signed receipts, making your signing key when you accept?",
  };
}

/** The signing identity file of an acceptance with no `--identity-file`, and
 * what the configuration records of it. */
function unflaggedIdentityFile(params: UnflaggedSigningParams): {
  location: SigningIdentityLocation;
  file: AcceptIdentityFile;
  written: Omit<AcceptSigning, "signsWith">;
} {
  const { keptIdentityFile, configPath } = params;
  const location = acceptIdentityLocation(keptIdentityFile, configPath);
  return {
    location,
    file: {
      identityPath: location.path,
      shownFile: location.path,
      asWritten: keptIdentityFile,
      namedBy: keptIdentityFile === undefined ? "default" : "keptConfiguration",
      termsIdentity: params.termsIdentity,
      keptConfiguration: params.keptConfiguration,
      configPath,
    },
    written: {
      ...(keptIdentityFile !== undefined
        ? {
            identityFile: keptIdentityFile,
            savedIdentityFile: keptIdentityFile,
          }
        : { defaultIdentityFile: location.path }),
      keptByConfiguration: keptIdentityFile !== undefined,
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
        "place for its signing key",
    );
  return location;
}

/** What {@link loadAcceptSigningIdentity} reads. */
interface AcceptIdentityFile {
  identityPath: string;
  shownFile: string;
  /** The path as the configuration file writes it, where it came from one. */
  asWritten: string | undefined;
  namedBy: IdentityFileNamedBy;
  termsIdentity: string;
  /** The acceptance keeps a configuration already at `configPath`. */
  keptConfiguration: boolean;
  configPath: string;
  /** The name is not compared here, but by {@link otherNameRefusal}. */
  nameLeftToCaller?: boolean;
}

/** Whether a key's name is compared only once the acceptance knows if
 * `--identity` applies ({@link AcceptSigning.refuseOtherName}). */
function nameLeftToCaller(params: {
  keptConfiguration: boolean;
  suppliedIdentity: string | undefined;
}): boolean {
  return (
    params.keptConfiguration &&
    optionalIdentity(params.suppliedIdentity) !== undefined
  );
}

/** Refuse `certificate`, read from `file`, for a name other than
 * `termsIdentity`. */
function refuseWrongName(
  file: AcceptIdentityFile,
  certificate: CertificateBody,
): void {
  if (certificateAuthorizesIdentity(certificate, file.termsIdentity)) return;
  throw acceptWrongNameRefusal({
    identityFile: file.shownFile,
    resolvedFile: file.identityPath,
    namedBy: file.namedBy,
    boundName: certificate.identity,
    termsIdentity: file.termsIdentity,
    keptConfiguration: file.keptConfiguration,
    configPath: file.configPath,
  });
}

/** The check of a certificate read from `file` against `suppliedIdentity`, or
 * without it `termsIdentity`. Only a key the configuration names is replaced
 * in place: other exchanges may sign with any other. */
function nameCheckFor(
  file: AcceptIdentityFile,
  suppliedIdentity: string | undefined,
): NameCheck {
  return (
    suppliedNameCheck(
      optionalIdentity(suppliedIdentity),
      file.termsIdentity,
      file.configPath,
      file.namedBy === "keptConfiguration"
        ? undefined
        : identityFileSetting(file.namedBy),
    ) ?? ((certificate) => refuseWrongName(file, certificate))
  );
}

/** {@link AcceptSigning.refuseOtherName} for the key `identity` read from
 * `file`, where its name is left to the caller. */
function otherNameRefusal(
  file: AcceptIdentityFile,
  { certificate }: SigningIdentity,
): Pick<AcceptSigning, "refuseOtherName"> {
  if (file.nameLeftToCaller !== true) return {};
  return {
    refuseOtherName: (suppliedIdentity) =>
      nameCheckFor(file, suppliedIdentity)(certificate, undefined),
  };
}

/**
 * The check of the key at `keyPath` that `kept`, a configuration that signs,
 * reads, against `suppliedIdentity`, or without it `linkage_terms.identity`.
 */
export function keptKeyNameCheck(params: {
  kept: ExchangeSpec;
  keyPath: string;
  configPath: string;
  suppliedIdentity: string | undefined;
}): NameCheck {
  const { kept, keyPath, configPath, suppliedIdentity } = params;
  const written = kept.signing?.identityFile;
  return nameCheckFor(
    {
      identityPath: keyPath,
      shownFile: keyPath,
      asWritten: written,
      namedBy: written === undefined ? "keptDefault" : "keptConfiguration",
      termsIdentity: resolveKeptConfigurationIdentity(
        kept.linkageTerms.identity,
        configPath,
      ),
      keptConfiguration: true,
      configPath,
    },
    suppliedIdentity,
  );
}

/**
 * This party's signing identity at `identityPath`, loaded as `alcove invite`
 * loads a configuration's ({@link loadExistingCertificateModeIdentity}): a
 * file that is malformed, unreadable, or, unless `nameLeftToCaller`, bound to a
 * name other than `termsIdentity` is refused. Where no file is there,
 * `whenMissing` decides: `refuse`, naming the `alcove signing fingerprint`
 * command that creates one, or `findNone`, undefined. The refusals name
 * `shownFile` and where its path came from (`namedBy`).
 *
 * @throws {UsageError} for each refusal above.
 */
async function loadAcceptSigningIdentity(
  params: AcceptIdentityFile & { whenMissing: "refuse" },
): Promise<SigningIdentity>;
async function loadAcceptSigningIdentity(
  params: AcceptIdentityFile & { whenMissing: "findNone" },
): Promise<SigningIdentity | undefined>;
async function loadAcceptSigningIdentity(
  params: AcceptIdentityFile & { whenMissing: "refuse" | "findNone" },
): Promise<SigningIdentity | undefined> {
  const { shownFile, namedBy, termsIdentity, configPath } = params;
  const identity = await loadExistingCertificateModeIdentity(
    params.identityPath,
    termsIdentity,
    params.asWritten,
    (certificate) => {
      if (params.nameLeftToCaller !== true)
        refuseWrongName(params, certificate);
    },
  );
  if (identity !== undefined || params.whenMissing === "findNone")
    return identity;
  const message = messageWithOperatorText`no signing key file is at ${namedIdentityFile(
    shownFile,
    params.identityPath,
  )}, ${identityFileOrigin(namedBy, configPath)}, so nothing was written. Create one there with the command below, then run this command again.`;
  throw withCommandsToCopy(
    keepOperatorSuppliedText(new UsageError(message.text), message),
    [
      namedBy === "flag"
        ? `alcove signing fingerprint --identity-file=${shownCommandArgument(
            shownFile,
          )} --identity ${shownCommandArgument(termsIdentity)}`
        : `alcove signing fingerprint${configFileArgument(configPath)}`,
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
export async function keptConfigurationSigning(params: {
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
    namedBy: written === undefined ? "keptDefault" : "keptConfiguration",
    termsIdentity,
    keptConfiguration: true,
    configPath,
    whenMissing: "refuse",
  });
  return {
    run: {
      ...(written !== undefined && { identityFile: written }),
      persist: await signingPersistFor({
        identity,
        identityFilePath: location.path,
        partnerFingerprint: params.partnerFingerprint,
        partnerPredecessor: kept.partnerPredecessor,
        configPath,
      }),
    },
    settings: kept,
  };
}

/**
 * Refuse an acceptance that runs no exchange over a kept configuration whose
 * runs `alcove exchange` would refuse for their signing key: one for a name
 * other than `suppliedIdentity`, the `--identity` given, or without it
 * `linkage_terms.identity`, or a file that does not load. The key is that of
 * `signing`, where the acceptance writes one, else the configuration's. A key
 * that is not there is left to the run, since it can still be put there.
 * Resolves to whether a key was there to compare.
 *
 * @throws {UsageError} for each refusal.
 */
export async function refuseKeptSigningKey(
  kept: ExchangeSpec,
  configPath: string,
  suppliedIdentity: string | undefined,
  signing: AcceptSigning | undefined,
): Promise<boolean> {
  if (signing !== undefined) {
    signing.refuseOtherName?.(suppliedIdentity);
    return signing.refuseOtherName !== undefined;
  }
  if (kept.signing?.mode !== "certificate") return false;
  const { identityFile } = kept.signing;
  const keyPath = acceptIdentityLocation(identityFile, configPath).path;
  const identity = await loadExistingCertificateModeIdentity(
    keyPath,
    kept.linkageTerms.identity,
    identityFile,
    keptKeyNameCheck({ kept, keyPath, configPath, suppliedIdentity }),
  );
  return identity !== undefined;
}

/**
 * The next step of an acceptance whose configuration -- the one it wrote, or
 * the one it kept -- does not sign where the invitation's inviter does: the
 * exchange is refused on both sides until this party signs, so the command
 * that turns signed receipts on, making the signing key, and the one that
 * runs the exchange, one per line to copy. `keyPath` is the key file the
 * exchange reads, undefined where the key is in a key store. Where that is
 * what stopped an acceptance that would have run, it says so first.
 */
export function partnerSignsNote(params: {
  configPath: string;
  keyPath: string | undefined;
  stoppedForThem: boolean;
  keptConfiguration: boolean;
  /** The configuration names a signing identity file already. */
  namesIdentityFile: boolean;
  /** The key goes elsewhere than where the acceptance would make it, so the
   * command names a path. */
  keyElsewhere: boolean;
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
      : ` --key-file=${shownCommandArgument(params.keyPath)}`;
  return (
    (params.stoppedForThem
      ? "this acceptance did not run the exchange: "
      : "") +
    "your partner signs receipts and the exchange is refused until you sign " +
    `too, but no signing key of yours was found, so ${configuration} ` +
    "does not sign. " +
    (params.keyElsewhere
      ? "To turn signed receipts on, making your signing key in another " +
        "place, replace PATH with that place and run:\n"
      : params.namesIdentityFile
        ? "To turn signed receipts on, making the signing key it names, run:\n"
        : "To turn signed receipts on, making your signing key, run:\n") +
    `  alcove config set${configFile}` +
    (params.keyElsewhere ? " signing.identity_file=PATH" : "") +
    " signing.mode=certificate\n" +
    `  alcove exchange${configFile}${keyFile} INPUT_FILE`
  );
}

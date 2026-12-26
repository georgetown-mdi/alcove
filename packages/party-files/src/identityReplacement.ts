import { computeCertificateFingerprint } from "@alcove/core/records/signingIdentity";
import type {
  CertificateBody,
  OwnCertificateFingerprints,
} from "@alcove/core/records/signingIdentity";

import { configFileArgument } from "./commandLine.ts";
import { pathsNameOneFile, resolveConfigFilePath } from "./configFilePaths.ts";
import {
  CONFIG_SET_WORDS,
  unloadedIdentityReason,
  type EditWords,
  type UnloadedIdentity,
} from "./editWords.ts";
import { expandTilde } from "./fileUtils.ts";
import {
  loadOwnCertificateFingerprints,
  loadSigningIdentityFile,
} from "./signingIdentityFile.ts";
import {
  locateOwnSigningIdentity,
  namedIdentityFile,
  resolveNamedFile,
  signingIdentitySourceWords,
} from "./signingIdentityLocation.ts";

// What a change of a party's own settings checks and says where it replaces or
// removes the signing identity file a configuration states: a partner pins the
// fingerprint of the identity there, so a different one breaks their pin.

const IDENTITY_FILE_SETTING = "signing.identity_file";

/** What reading a signing identity file found. */
export type IdentityRead =
  | { kind: "found"; fingerprints: OwnCertificateFingerprints }
  | UnloadedIdentity;

async function settle(
  load: () => Promise<OwnCertificateFingerprints | undefined>,
): Promise<IdentityRead> {
  try {
    const fingerprints = await load();
    return fingerprints === undefined
      ? { kind: "missing" }
      : { kind: "found", fingerprints };
  } catch (error) {
    return { kind: "refused", error };
  }
}

/** What reading a signing identity file given on the command line found. */
export type GivenIdentityRead =
  | UnloadedIdentity
  | {
      kind: "found";
      fingerprints: OwnCertificateFingerprints;
      certificate: CertificateBody;
    };

/**
 * The identity at `given`, a path on the command line, loaded as a run that
 * signs with it loads it, its private keys included.
 */
export async function readGivenIdentity(
  given: string,
): Promise<GivenIdentityRead> {
  try {
    const loaded = await loadSigningIdentityFile(
      resolveNamedFile(expandTilde(given)),
    );
    if (loaded === undefined) return { kind: "missing" };
    const { certificate, succession } = loaded.identity;
    return {
      kind: "found",
      fingerprints: {
        certificate: await computeCertificateFingerprint(certificate),
        ...(succession !== undefined && {
          predecessor: await computeCertificateFingerprint(
            succession.certificate,
          ),
        }),
      },
      certificate,
    };
  } catch (error) {
    return { kind: "refused", error };
  }
}

/**
 * Refuse the identity file `given` in place of `stated`, the signing identity
 * file the configuration file `configPath` states, where no identity loaded
 * from `given` (`read`), with the refusal of `words`.
 */
export function refuseUnloadedReplacement(params: {
  configPath: string;
  stated: string | undefined;
  given: string;
  read: IdentityRead;
  words?: EditWords;
}): void {
  const { configPath, stated, given, read, words = CONFIG_SET_WORDS } = params;
  if (
    read.kind === "found" ||
    stated === undefined ||
    pathsNameOneFile(stated, configPath, given)
  )
    return;
  throw words.unloadedIdentity({
    named: namedIdentityFile(given, resolveNamedFile(expandTilde(given))),
    given,
    configPath,
    read,
  });
}

/**
 * Whether a partner who pinned `before` takes `after` as the same identity:
 * the same certificate, or one whose succession statement the certificate
 * `before` signed.
 */
function sameIdentity(
  before: OwnCertificateFingerprints,
  after: OwnCertificateFingerprints,
): boolean {
  return (
    after.certificate === before.certificate ||
    after.predecessor === before.certificate
  );
}

/**
 * What the operator is told once `signing.identity_file` in the
 * configuration file `configPath` changed from `before`, as the file wrote
 * it, to `after`, as given, or was removed where `after` is undefined, so a
 * signed exchange uses the identity at the default location. `afterRead` is
 * the identity at `after` where it was read already. Undefined where the two
 * hold the same identity ({@link sameIdentity}).
 */
export async function identityFileChangeNotice(params: {
  configPath: string;
  before: string;
  after: string | undefined;
  afterRead: IdentityRead | undefined;
  words?: EditWords;
}): Promise<string | undefined> {
  const { configPath, before, after, words = CONFIG_SET_WORDS } = params;
  const { shownPath, signingIdentity } = words;
  const beforeRead = await settle(() =>
    loadOwnCertificateFingerprints(
      resolveNamedFile(
        resolveConfigFilePath(configPath, IDENTITY_FILE_SETTING, before),
      ),
      before,
    ),
  );
  let now: string;
  let afterRead: IdentityRead;
  let nowUnusable: string | undefined;
  if (after !== undefined) {
    now = `${IDENTITY_FILE_SETTING} now names ${shownPath(after)}`;
    afterRead = params.afterRead ?? (await readGivenIdentity(after));
  } else {
    const location = locateOwnSigningIdentity({ configFile: configPath });
    if (location.kind === "unavailable") {
      now = `${IDENTITY_FILE_SETTING} is removed`;
      nowUnusable =
        `${now}, and there is no default location for a ${signingIdentity.full}, ` +
        "so a signed exchange cannot run until you name a signing key file " +
        `with 'alcove config set${configFileArgument(configPath)} ` +
        "signing.identity_file=PATH'.";
      afterRead = { kind: "missing" };
    } else {
      now =
        `the configuration names no ${signingIdentity.full} file, so a signed ` +
        `exchange uses the ${signingIdentity.short} at ${shownPath(location.path)} ` +
        `(${signingIdentitySourceWords(location.source)})`;
      afterRead = await settle(() =>
        loadOwnCertificateFingerprints(location.path),
      );
    }
  }
  const pinned =
    beforeRead.kind === "found"
      ? beforeRead.fingerprints.certificate
      : `the fingerprint of the ${signingIdentity.short} it named before`;
  const consequence =
    `A partner who pinned ${pinned} refuses your signed exchanges until ` +
    `they check your new fingerprint with you and ${words.partnerTrusts}.`;
  if (beforeRead.kind === "found" && afterRead.kind === "found") {
    if (sameIdentity(beforeRead.fingerprints, afterRead.fingerprints))
      return undefined;
    return (
      `${now}, a different ${signingIdentity.full} from the one at ` +
      `${shownPath(before)}: its fingerprint is ` +
      `${afterRead.fingerprints.certificate}, not ` +
      `${beforeRead.fingerprints.certificate}. ${consequence}`
    );
  }
  const nowFound =
    nowUnusable ??
    (afterRead.kind === "found"
      ? `${now}, fingerprint ${afterRead.fingerprints.certificate}.`
      : afterRead.kind === "missing"
        ? `${now}, where there is no ${signingIdentity.full} yet.`
        : `${now}, where the ${signingIdentity.full} ${unloadedIdentityReason(afterRead).reason}.`);
  const beforeLost =
    beforeRead.kind === "found"
      ? ""
      : ` The ${signingIdentity.short} it named before, at ${shownPath(before)}, ` +
        `${unloadedIdentityReason(beforeRead).reason}, so the two cannot be shown to be the ` +
        `same ${signingIdentity.short}.`;
  return `${nowFound}${beforeLost} ${consequence}`;
}

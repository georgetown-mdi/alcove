import { computeCertificateFingerprint } from "@alcove/core/records/signingIdentity";
import type { CertificateBody } from "@alcove/core/records/signingIdentity";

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
  loadSigningCertificate,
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
  { kind: "found"; fingerprint: string } | UnloadedIdentity;

async function settle(
  load: () => Promise<CertificateBody | undefined>,
): Promise<IdentityRead> {
  try {
    const certificate = await load();
    return certificate === undefined
      ? { kind: "missing" }
      : {
          kind: "found",
          fingerprint: await computeCertificateFingerprint(certificate),
        };
  } catch (error) {
    return { kind: "refused", error };
  }
}

/** What reading a signing identity file given on the command line found. */
export type GivenIdentityRead =
  | UnloadedIdentity
  | {
      kind: "found";
      fingerprint: string;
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
    const { certificate } = loaded.identity;
    return {
      kind: "found",
      fingerprint: await computeCertificateFingerprint(certificate),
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
 * What the operator is told once `signing.identity_file` in the
 * configuration file `configPath` changed from `before`, as the file wrote
 * it, to `after`, as given, or was removed where `after` is undefined, so a
 * signed exchange uses the identity at the default location. `afterRead` is
 * the identity at `after` where it was read already. Undefined where the two
 * hold the same certificate.
 */
export async function identityFileChangeNotice(params: {
  configPath: string;
  before: string;
  after: string | undefined;
  afterRead: IdentityRead | undefined;
  words?: EditWords;
}): Promise<string | undefined> {
  const { configPath, before, after, words = CONFIG_SET_WORDS } = params;
  const { shownPath } = words;
  const beforeRead = await settle(() =>
    loadSigningCertificate(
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
        `${now}, and there is no default location for a signing key, ` +
        "so a signed exchange cannot run until you name a signing key file " +
        `with 'alcove config set${configFileArgument(configPath)} ` +
        "signing.identity_file=PATH'.";
      afterRead = { kind: "missing" };
    } else {
      now =
        `the configuration names no signing key file, so a signed ` +
        `exchange uses the key at ${shownPath(location.path)} ` +
        `(${signingIdentitySourceWords(location.source)})`;
      afterRead = await settle(() => loadSigningCertificate(location.path));
    }
  }
  const pinned =
    beforeRead.kind === "found"
      ? beforeRead.fingerprint
      : "the fingerprint of the key it named before";
  const consequence =
    `A partner who pinned ${pinned} refuses your signed exchanges until ` +
    `they check your new fingerprint with you and ${words.partnerTrusts}.`;
  if (beforeRead.kind === "found" && afterRead.kind === "found") {
    if (beforeRead.fingerprint === afterRead.fingerprint) return undefined;
    return (
      `${now}, a different signing key from the one at ` +
      `${shownPath(before)}: its fingerprint is ` +
      `${afterRead.fingerprint}, not ${beforeRead.fingerprint}. ${consequence}`
    );
  }
  const nowFound =
    nowUnusable ??
    (afterRead.kind === "found"
      ? `${now}, fingerprint ${afterRead.fingerprint}.`
      : afterRead.kind === "missing"
        ? `${now}, where there is no signing key yet.`
        : `${now}, where the signing key ${unloadedIdentityReason(afterRead).reason}.`);
  const beforeLost =
    beforeRead.kind === "found"
      ? ""
      : ` The key it named before, at ${shownPath(before)}, ` +
        `${unloadedIdentityReason(beforeRead).reason}, so the two cannot be shown to be the ` +
        "same key.";
  return `${nowFound}${beforeLost} ${consequence}`;
}

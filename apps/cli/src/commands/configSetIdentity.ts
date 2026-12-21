import {
  computeCertificateFingerprint,
  keepOperatorSuppliedText,
  messageWithOperatorText,
  operatorSuppliedText,
  sanitizeErrorForDisplay,
  UsageError,
} from "@alcove/core";
import type { OwnCertificateFingerprints } from "@alcove/core";

import {
  pathsNameOneFile,
  resolveConfigFilePath,
} from "../config/configFilePaths";
import { expandTilde } from "../fileUtils";
import {
  loadOwnCertificateFingerprints,
  loadSigningIdentityFile,
} from "../signingIdentityFile";
import {
  locateOwnSigningIdentity,
  signingIdentitySourceWords,
} from "../signingIdentityLocation";
import {
  configFileArgument,
  shownCommandArgument,
  shownPath,
} from "../util/commandLine";
import { withCommandsToCopy } from "../util/exit";

// What `alcove config set` checks and says where it replaces or removes the
// signing identity file a configuration states: a partner pins the
// fingerprint of the identity there, so a different one breaks their pin.

const IDENTITY_FILE_SETTING = "signing.identity_file";

/** What reading a signing identity file found. */
export type IdentityRead =
  | { kind: "found"; fingerprints: OwnCertificateFingerprints }
  | { kind: "missing" }
  | { kind: "refused"; error: unknown };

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

/**
 * The identity at `given`, a path on the command line, loaded as a run that
 * signs with it loads it, its private keys included.
 */
export function readGivenIdentity(given: string): Promise<IdentityRead> {
  return settle(async () => {
    const loaded = await loadSigningIdentityFile(expandTilde(given));
    if (loaded === undefined) return undefined;
    const { certificate, succession } = loaded.identity;
    return {
      certificate: await computeCertificateFingerprint(certificate),
      ...(succession !== undefined && {
        predecessor: await computeCertificateFingerprint(
          succession.certificate,
        ),
      }),
    };
  });
}

/**
 * Refuse `--identity-file given` in place of `stated`, the signing identity
 * file the configuration file `configPath` states, where no identity loaded
 * from `given` (`read`): with the load's own refusal, or for a missing file,
 * the command that makes one there.
 */
export function refuseUnloadedReplacement(params: {
  configPath: string;
  stated: string | undefined;
  given: string;
  read: IdentityRead;
}): void {
  const { configPath, stated, given, read } = params;
  if (
    read.kind === "found" ||
    stated === undefined ||
    pathsNameOneFile(stated, configPath, given)
  )
    return;
  if (read.kind === "refused") throw read.error;
  const message = messageWithOperatorText`no signing identity file is at ${operatorSuppliedText(
    given,
  )}, the path --identity-file names, so nothing was written. Create one there with the command below, then run this command again.`;
  throw withCommandsToCopy(
    keepOperatorSuppliedText(new UsageError(message.text), message),
    [
      `alcove identity fingerprint --identity-file ${shownCommandArgument(
        given,
      )}${configFileArgument(configPath)}`,
    ],
  );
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

function unreadReason(read: IdentityRead): string {
  return read.kind === "refused"
    ? `could not be read (${sanitizeErrorForDisplay(read.error)})`
    : "is not there";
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
}): Promise<string | undefined> {
  const { configPath, before, after } = params;
  const beforeRead = await settle(() =>
    loadOwnCertificateFingerprints(
      resolveConfigFilePath(configPath, IDENTITY_FILE_SETTING, before),
      before,
    ),
  );
  let now: string;
  let afterRead: IdentityRead;
  if (after !== undefined) {
    now = `${IDENTITY_FILE_SETTING} now names ${shownPath(after)}`;
    afterRead = params.afterRead ?? (await readGivenIdentity(after));
  } else {
    const location = locateOwnSigningIdentity({ configFile: configPath });
    if (location.kind === "unavailable") {
      now =
        "the configuration names no signing identity file, and no default " +
        "location can hold one";
      afterRead = { kind: "missing" };
    } else {
      now =
        "the configuration names no signing identity file, so a signed " +
        `exchange uses the identity at ${shownPath(location.path)} ` +
        `(${signingIdentitySourceWords(location.source)})`;
      afterRead = await settle(() =>
        loadOwnCertificateFingerprints(location.path),
      );
    }
  }
  const pinned =
    beforeRead.kind === "found"
      ? beforeRead.fingerprints.certificate
      : "the fingerprint of the identity it named before";
  const consequence =
    `A partner who pinned ${pinned} refuses your signed exchanges until ` +
    "they accept a new invitation you create with alcove invite.";
  if (beforeRead.kind === "found" && afterRead.kind === "found") {
    if (sameIdentity(beforeRead.fingerprints, afterRead.fingerprints))
      return undefined;
    return (
      `${now}, a different signing identity from the one at ` +
      `${shownPath(before)}: its fingerprint is ` +
      `${afterRead.fingerprints.certificate}, not ` +
      `${beforeRead.fingerprints.certificate}. ${consequence}`
    );
  }
  const nowFound =
    afterRead.kind === "found"
      ? `${now}, fingerprint ${afterRead.fingerprints.certificate}.`
      : afterRead.kind === "missing"
        ? `${now}, where there is no signing identity yet.`
        : `${now}, where the signing identity ${unreadReason(afterRead)}.`;
  const beforeLost =
    beforeRead.kind === "found"
      ? ""
      : ` The identity it named before, at ${shownPath(before)}, ` +
        `${unreadReason(beforeRead)}, so the two cannot be shown to be the ` +
        "same identity.";
  return `${nowFound}${beforeLost} ${consequence}`;
}

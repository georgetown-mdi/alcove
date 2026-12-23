import { UsageError } from "@alcove/errors/errors";
import { computeCertificateFingerprint } from "@alcove/core/records/signingIdentity";
import {
  keepOperatorSuppliedText,
  messageWithOperatorText,
} from "@alcove/untrusted-text/operatorSuppliedText";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type {
  CertificateBody,
  OwnCertificateFingerprints,
} from "@alcove/core/records/signingIdentity";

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
  namedIdentityFile,
  resolveNamedFile,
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

/** What reading the signing identity file `--identity-file` names found. */
export type GivenIdentityRead =
  | Exclude<IdentityRead, { kind: "found" }>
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
  const message = messageWithOperatorText`no signing identity file is at ${namedIdentityFile(
    given,
    resolveNamedFile(expandTilde(given)),
  )}, the path --identity-file names, so nothing was written. Create one there with the command below, then run this command again.`;
  throw withCommandsToCopy(
    keepOperatorSuppliedText(new UsageError(message.text), message),
    [
      `alcove identity fingerprint --identity-file=${shownCommandArgument(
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
        `${now}, and there is no default location for a signing identity, ` +
        "so a signed exchange cannot run until you name an identity file " +
        `with alcove config set${configFileArgument(configPath)} ` +
        "--identity-file PATH.";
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
    "they check your new fingerprint with you and trust it on their side " +
    "with alcove config set --partner-fingerprint, or accept a new " +
    "invitation you create with alcove invite.";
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
    nowUnusable ??
    (afterRead.kind === "found"
      ? `${now}, fingerprint ${afterRead.fingerprints.certificate}.`
      : afterRead.kind === "missing"
        ? `${now}, where there is no signing identity yet.`
        : `${now}, where the signing identity ${unreadReason(afterRead)}.`);
  const beforeLost =
    beforeRead.kind === "found"
      ? ""
      : ` The identity it named before, at ${shownPath(before)}, ` +
        `${unreadReason(beforeRead)}, so the two cannot be shown to be the ` +
        "same identity.";
  return `${nowFound}${beforeLost} ${consequence}`;
}

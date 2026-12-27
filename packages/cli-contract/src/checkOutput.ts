// The line `alcove check --json` prints on stdout. Contract:
// docs/spec/CLI_STDOUT_LINES.md#the-configuration-check-line.

/** The `version` of the line `alcove check --json` prints. */
export const CHECK_OUTPUT_VERSION = 1;

/**
 * What a problem's remedy asks of the operator: change a setting of the
 * configuration (`changeSetting`), run a command (`runCommand`), ask the
 * partner (`askPartner`), mount a folder where this process can reach it
 * (`mountFolder`), give the user this process runs as access to a file or
 * folder (`grantAccess`), give the account that runs the exchange its own
 * sign-in to a network share (`signInToShare`), run the newer version of
 * Alcove that wrote a file (`updateAlcove`), open outbound access from this host to a host and port
 * (`openOutboundAccess`), make the signing identity under a name the
 * operator gives (`nameIdentity`), make a new shared secret with the
 * partner through an invitation (`newInvitation`), correct this computer's
 * clock (`fixClock`), run the check again later (`runAgainLater`), check the
 * network path to a relay (`checkNetworkPath`), ask a relay's operator
 * (`askRelayOperator`), or add the certificate authority of a network that
 * intercepts TLS to those Node.js trusts
 * (`trustCertificateAuthority`).
 */
export const CHECK_REMEDY_KINDS = [
  "changeSetting",
  "runCommand",
  "askPartner",
  "mountFolder",
  "grantAccess",
  "signInToShare",
  "updateAlcove",
  "openOutboundAccess",
  "nameIdentity",
  "newInvitation",
  "fixClock",
  "runAgainLater",
  "checkNetworkPath",
  "askRelayOperator",
  "trustCertificateAuthority",
] as const;

/** One of {@link CHECK_REMEDY_KINDS}. */
export type CheckRemedyKind = (typeof CHECK_REMEDY_KINDS)[number];

/** The transport an {@link CheckRemedy} of `openOutboundAccess` names. */
export type CheckOutboundProtocol = "tcp" | "udp";

/**
 * A problem's remedy, one of {@link CHECK_REMEDY_KINDS} with its parameters:
 * the `setting` to change, as the configuration file spells it; the `command`
 * to run, as its words, the first `alcove`; the `setting` whose value came from
 * the partner's invitation or names the same relay as it; the `folder` to
 * mount, as an absolute path, and where the image has a fixed mount point to
 * offer in its place, that `mountPoint`; the `path` of the
 * file or folder to give this process access to; the `path` of the network
 * folder the account may have no sign-in to; nothing for the newer
 * version of Alcove, for the name, for a new invitation, for the clock, for
 * running the check again, for the network path, for the relay's operator,
 * or for the certificate authority to trust; or the `host`, `port` and
 * `protocol` to open outbound access to.
 */
export type CheckRemedy =
  | { kind: "changeSetting"; setting: string }
  | { kind: "runCommand"; command: string[] }
  | { kind: "askPartner"; setting: string }
  | { kind: "mountFolder"; folder: string; mountPoint?: string }
  | { kind: "grantAccess"; path: string }
  | { kind: "signInToShare"; path: string }
  | { kind: "updateAlcove" }
  | {
      kind: "openOutboundAccess";
      host: string;
      port: number;
      protocol: CheckOutboundProtocol;
    }
  | { kind: "nameIdentity" }
  | { kind: "newInvitation" }
  | { kind: "fixClock" }
  | { kind: "runAgainLater" }
  | { kind: "checkNetworkPath" }
  | { kind: "askRelayOperator" }
  | { kind: "trustCertificateAuthority" };

/**
 * Why a setting cannot be used as written, at a path: nothing is at the file
 * it names (`fileMissing`), something other than a file is (`notAFile`), or
 * this process cannot read it (`fileUnreadable`); nothing is at the folder it
 * names (`folderMissing`), something other than a folder is (`notAFolder`),
 * or this process could not read and write in it (`folderUnreachable`). Or
 * the signing identity file does not load: it is not an identity this version
 * reads (`identityMalformed`), a newer version of Alcove wrote it
 * (`identityFormatNewer`), it is an older format this version no longer reads
 * (`identityFormatOlder`), its ML-DSA-87 key cannot sign here
 * (`identityKeyUnsupported`), or its certificate is bound to a name other than
 * `linkage_terms.identity` (`identityNameDiffers`). Or the key file does not
 * hold a key this version reads (`keyMalformed`), a newer version of Alcove
 * wrote it (`keyFormatNewer`), its shared secret has expired
 * (`keyExpired`), or it is a mount point of its own (`keyFileMounted`).
 */
export const CHECK_PATH_CAUSE_KINDS = [
  "fileMissing",
  "notAFile",
  "fileUnreadable",
  "folderMissing",
  "notAFolder",
  "folderUnreachable",
  "identityMalformed",
  "identityFormatNewer",
  "identityFormatOlder",
  "identityKeyUnsupported",
  "identityNameDiffers",
  "keyMalformed",
  "keyFormatNewer",
  "keyExpired",
  "keyFileMounted",
] as const;

/** One of {@link CHECK_PATH_CAUSE_KINDS}. */
export type CheckPathCauseKind = (typeof CHECK_PATH_CAUSE_KINDS)[number];

/**
 * Why a relay a run uses would not carry it, as `alcove check --relay` asked
 * it: nothing reached it (`relayNotReached`), a TURN relay gave no relay
 * address and named no cause (`relayNoAddress`), it refused the credential or
 * proof a run presents (`relayRefused`), its TLS certificate did not verify on
 * this host (`relayCertificateNotVerified`), or it answered as no Alcove
 * WebSocket relay does (`relayUnexpectedAnswer`).
 */
export const CHECK_RELAY_CAUSE_KINDS = [
  "relayNotReached",
  "relayNoAddress",
  "relayRefused",
  "relayCertificateNotVerified",
  "relayUnexpectedAnswer",
] as const;

/** One of {@link CHECK_RELAY_CAUSE_KINDS}. */
export type CheckRelayCauseKind = (typeof CHECK_RELAY_CAUSE_KINDS)[number];

/**
 * Why a run refuses what the configuration itself states: a `webrtc`
 * connection has no `role` (`connectionRoleMissing`), a setting holds a value
 * no run can use (`settingUnusable`), or the linkage terms are ones every
 * exchange is refused under (`termsRefused`).
 */
export const CHECK_CONFIGURATION_CAUSE_KINDS = [
  "connectionRoleMissing",
  "settingUnusable",
  "termsRefused",
] as const;

/**
 * Every cause kind: {@link CHECK_PATH_CAUSE_KINDS}, then
 * {@link CHECK_CONFIGURATION_CAUSE_KINDS}, then
 * {@link CHECK_RELAY_CAUSE_KINDS}, then `relaysNotAsked`, where
 * `alcove relay check` refuses the configuration, so no relay was asked.
 */
export const CHECK_CAUSE_KINDS = [
  ...CHECK_PATH_CAUSE_KINDS,
  ...CHECK_CONFIGURATION_CAUSE_KINDS,
  ...CHECK_RELAY_CAUSE_KINDS,
  "relaysNotAsked",
] as const;

/** One of {@link CHECK_CAUSE_KINDS}. */
export type CheckCauseKind = (typeof CHECK_CAUSE_KINDS)[number];

/**
 * A problem's cause: one of {@link CHECK_PATH_CAUSE_KINDS} with the absolute
 * `path` of the file or folder this process checked, or one of
 * {@link CHECK_RELAY_CAUSE_KINDS} with the `url` of the relay or registrar it
 * asked, and in `partnerRunsRelay` whether the partner's invitation names that
 * url, so the partner is the one to ask where the remedy asks anyone. Or no
 * relay was asked (`relaysNotAsked`) or the connection has no `role`
 * (`connectionRoleMissing`), with no member beside its kind. Or a setting's
 * value is one no run can use (`settingUnusable`), or every exchange is refused
 * under the terms (`termsRefused`), with the `reason` a run states.
 */
export type CheckCause =
  | { kind: CheckPathCauseKind; path: string }
  | { kind: CheckRelayCauseKind; url: string; partnerRunsRelay: boolean }
  | { kind: "connectionRoleMissing" }
  | { kind: "settingUnusable"; reason: string }
  | { kind: "termsRefused"; reason: string }
  | { kind: "relaysNotAsked" };

/**
 * One problem the check found: the `setting` it is in, as the configuration
 * file spells it, its `cause`, and its `remedy`.
 */
export interface CheckProblem {
  setting: string;
  cause: CheckCause;
  remedy: CheckRemedy;
}

/**
 * A note an earlier run left beside the key file, where that run may have sent
 * its payload and no exchange record of it was saved: the absolute `path` of
 * the note, and in `startedAt` when that run was about to send, a UTC
 * datetime, absent where the note no longer states it.
 */
export interface CheckUnfinishedRun {
  path: string;
  startedAt?: string;
}

/**
 * What the checked configuration asks for of signed receipts: its
 * `signing.mode`, `none` where it states none, and the `signing.identity_file`
 * it names, as it writes it, absent where it names none.
 */
export interface CheckSigning {
  mode: "none" | "certificate";
  identityFile?: string;
}

/**
 * A setting the configuration writes that a run does not use: the `setting`, as
 * the configuration file spells it, and in `message` the line a run warns with,
 * which says what the run does instead.
 */
export interface CheckWarning {
  setting: string;
  message: string;
}

/**
 * The object `alcove check --json` prints as one JSON line. `signing` is absent
 * from a line an earlier version printed. `unfinishedRun` is present only where
 * such a note is there, and `warnings` only where there is one; neither is a
 * problem.
 */
export interface CheckOutput {
  version: typeof CHECK_OUTPUT_VERSION;
  problems: CheckProblem[];
  signing?: CheckSigning;
  unfinishedRun?: CheckUnfinishedRun;
  warnings?: CheckWarning[];
}

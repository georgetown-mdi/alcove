/**
 * The job intent: the body a client submits to create a job, its Zod schemas,
 * and the label and note rules the browser guards and the server validators
 * share. No Node import, so a browser guard can import it without bundling
 * {@link apps/console/src/jobs/intentConfig.ts} or
 * {@link apps/console/src/jobs/intentArgv.ts}. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "The job-create intent".
 */

import { z } from "zod";

import {
  AllowedRelaySchema,
  HOST_KEY_FINGERPRINT_REGEX,
  IGNORE_FILES_OLDER_THAN_INFINITE,
  MAX_TIMEOUT_SECONDS,
  MAX_TIMEOUT_WHOLE_DAYS,
  SHARED_SECRET_REGEX,
  relayLocatorSchema,
  safeParseFileSyncOptions,
  tokenMaxAgeDaysSchema,
} from "@alcove/connection-settings/connection";
import {
  LinkageTermsSchema,
  MAX_NAME_LENGTH,
  MAX_TEXT_LENGTH,
  MAX_TRANSFORM_PATTERN_LENGTH,
} from "@alcove/linkage-terms/linkageTermsSchema";
import {
  MetadataSchema,
  OwnColumnSelectionSchema,
} from "@alcove/linkage-terms/metadata";
import {
  PEER_ID_RANDOM_HEX_LENGTH,
  expandPeerIdTemplate,
  parsePeerIdTemplate,
} from "@alcove/connection-settings/peerIdTemplate";
import {
  SftpPortSchema,
  isBareSftpHost,
} from "@alcove/connection-settings/sftpUrl";
import {
  csvDelimiterRefusal,
  isCsvDelimiterChoice,
  normalizeCsvDelimiter,
} from "@alcove/csv/csvDelimiter";
import { MAX_CSV_FILE_BYTES } from "@alcove/csv/file";
import { MAX_INVITATION_LIFETIME_SECONDS } from "@alcove/exchange-file/invitation";
import { MAX_SIGNALING_SERVER_URL_LENGTH } from "@alcove/webrtc/signalingDiscovery";
import { StandardizationSchema } from "@alcove/linkage-terms/standardizationSchema";
import { holdsPrivateKeyMaterial } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";

import { INVITATION_REFERENCE_PATTERN } from "./invitationFile.ts";
import { isAdmissibleInputName } from "./workInputName.ts";
import { jobOpenedRelayEditSchema } from "./signalingServer.ts";

import type {
  Metadata,
  OwnColumnSelection,
} from "@alcove/linkage-terms/metadata";
import type { JobOpenedRelayEdit } from "./signalingServer.ts";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { OpenedSftpServerChange } from "./sftpConnection.ts";
import type { OtherSettingValues } from "./otherSettings.ts";
import type { PeerIdFieldSource } from "@alcove/connection-settings/peerIdTemplate";
import type { RelayLocator } from "@alcove/connection-settings/connection";
import type { SigningConfig } from "@alcove/signing/signing";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

/** Upper bound on a zero-setup `identity` label, the CLI's `--identity` value. */
export const MAX_IDENTITY_LENGTH = 1024;

/**
 * The control characters an `identity` label may not contain: C0, DEL and C1,
 * with no tab, LF or CR exception, since the label is one argv token bound
 * into a certificate the partner displays. Equal to @alcove/linkage-terms's
 * `TEXT_CONTROL_CHAR_PATTERN` (test/identityLabelParity.test.ts).
 * Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "The zero-setup intent".
 */
export const IDENTITY_CONTROL_CHAR_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f]/;

/** The refusal for a control character in a label. It names the field and
 * the shape, never the submitted text. */
export const IDENTITY_CONTROL_CHAR_MESSAGE =
  "identity must not contain control characters";

/**
 * The bidirectional embedding, override and isolate characters (U+202A-U+202E,
 * U+2066-U+2069) an `identity` label may not contain; the implicit marks LRM,
 * RLM and ALM stay admitted. Equal to the library's `BIDI_CONTROL_PATTERN`
 * (test/identityLabelParity.test.ts). Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "The zero-setup intent".
 */
export const IDENTITY_DIRECTION_CHAR_PATTERN = /[\u202a-\u202e\u2066-\u2069]/u;

/** The refusal for a text-direction character in a label, separate from the
 * control-character refusal since the two refuse different characters. */
export const IDENTITY_DIRECTION_CHAR_MESSAGE =
  "identity must not contain text-direction characters";

/**
 * The refusal for a label holding private key material, @alcove/linkage-terms's third rule on a
 * terms `identity` (`PRIVATE_KEY_IDENTITY_MESSAGE`): a certificate bound to
 * such a label could not be named by any terms document. It never echoes the
 * submitted text.
 */
export const IDENTITY_PRIVATE_KEY_MESSAGE =
  "identity must not contain private key material";

/** Upper bound on a `peer_id`, the prefix of every file name this party writes
 * into the shared folder. */
export const MAX_PEER_ID_LENGTH = 64;

/**
 * A console-authored `peer_id`: one label of ASCII letters, digits, spaces, `-`
 * and `_`, starting and ending with a letter or digit. Stricter than the
 * library, since the value becomes a file name component in a server-owned
 * directory. Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "The exchange
 * intent".
 */
export const PEER_ID_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9 _-]*[A-Za-z0-9])?$/;

/** Whether `value` is an admissible `peer_id`. */
export function isAdmissiblePeerId(value: string): boolean {
  return value.length <= MAX_PEER_ID_LENGTH && PEER_ID_PATTERN.test(value);
}

/** The refusal both the console guard and the intent schema report for a
 * `peer_id` that fails {@link isAdmissiblePeerId}. */
export const PEER_ID_SHAPE_MESSAGE =
  "The party name must be a single label of ASCII letters (A-Z, a-z), digits, " +
  "spaces, '-', or '_', beginning and ending with a letter or digit. Write an " +
  "accented or non-Latin name in ASCII instead.";

// Every field fills in digits or hex of a fixed width, so one expansion has
// the shape and length of all of them.
const SAMPLE_FIELD_SOURCE: PeerIdFieldSource = {
  nowMs: () => 0,
  randomHex: () => "0".repeat(PEER_ID_RANDOM_HEX_LENGTH),
};

/**
 * Whether `value` is a `peer_id` holding fields (the `peer_id` grammar)
 * whose expansions are all admissible party names ({@link isAdmissiblePeerId}).
 * The console's name control takes no fields: a value with fields reaches a
 * console run only from a mounted configuration, and an exchange intent admits
 * it there. Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "The exchange
 * intent".
 */
export function isAdmissiblePeerIdTemplate(value: string): boolean {
  if (!value.includes("%")) return false;
  const parsed = parsePeerIdTemplate(value);
  if (!parsed.ok || parsed.parts.every((part) => "literal" in part))
    return false;
  return isAdmissiblePeerId(
    expandPeerIdTemplate(parsed.parts, SAMPLE_FIELD_SOURCE),
  );
}

/** The refusal the console guard reports for a mounted configuration's
 * `peer_id` holding fields that fails {@link isAdmissiblePeerIdTemplate}. */
export const PEER_ID_TEMPLATE_SHAPE_MESSAGE =
  "peer_id in the configuration file holds fields. With them filled in it " +
  "must be a single label of at most 64 ASCII letters (A-Z, a-z), digits, " +
  "spaces, '-', or '_', beginning and ending with a letter or digit, and " +
  "its fields must be ones Alcove fills in. Change peer_id in the file, or " +
  "run this configuration with Alcove on the command line.";

/** The control characters a retention note may not contain: C0, DEL and C1,
 * except the tab, LF and CR a multi-line note may hold. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "The exchange intent". */
export const NOTE_CONTROL_CHAR_PATTERN =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/;

/**
 * The tuning settings a client may set on a job: numeric, boolean and
 * bounded-label `FileSyncOptions`, never a path, host, credential or
 * command. `connectionPerPoll` is sftp-only.
 * Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "The exchange intent".
 */
export interface JobExchangeOptions {
  pollIntervalMs?: number;
  peerTimeoutMs?: number;
  inactivityTimeoutMs?: number;
  serverConnectTimeoutMs?: number;
  maxReconnectAttempts?: number;
  timestampInFilename?: boolean;
  locklessRendezvous?: boolean;
  peerId?: string;
  retainFiles?: boolean;
  connectionPerPoll?: boolean;
  writeWithoutRenaming?: boolean;
  ignoreFilesOlderThanMs?: number | typeof IGNORE_FILES_OLDER_THAN_INFINITE;
}

/**
 * Re-raise @alcove/connection-settings's file-sync option issues on this parse, so its
 * cross-field rules apply here in its wording: `peer_id` needs
 * `timestamp_in_filename` and may not be `temp`, and `retain_files` needs
 * `timestamp_in_filename` and `lockless_rendezvous`.
 */
function checkAgainstFileSyncOptions(
  options: JobExchangeOptions,
  ctx: z.RefinementCtx,
): void {
  const validation = safeParseFileSyncOptions(options);
  if (validation.success) return;
  for (const issue of validation.error.issues)
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: issue.message,
      path: issue.path,
    });
}

// No poll-interval floor beyond the schema's positive integer, matching the CLI: a
// sub-second interval is warned about, not refused.
const jobExchangeOptionsFields = {
  pollIntervalMs: z.number().int().positive().optional(),
  peerTimeoutMs: z.number().int().positive().optional(),
  inactivityTimeoutMs: z.number().int().positive().optional(),
  serverConnectTimeoutMs: z.number().int().positive().optional(),
  maxReconnectAttempts: z.number().int().min(0).optional(),
  timestampInFilename: z.boolean().optional(),
  locklessRendezvous: z.boolean().optional(),
  peerId: z
    .string()
    .refine(isAdmissiblePeerId, { message: PEER_ID_SHAPE_MESSAGE })
    .optional(),
  retainFiles: z.boolean().optional(),
  writeWithoutRenaming: z.boolean().optional(),
  ignoreFilesOlderThanMs: z
    .union([
      z.number().int().positive(),
      z.literal(IGNORE_FILES_OLDER_THAN_INFINITE),
    ])
    .optional(),
};

// A configured run's peer_id may also hold fields, from a mounted
// configuration; a zero-setup run's comes from the console's own name control,
// which takes none.
const configuredOnlyOptionsFields = {
  peerId: z
    .string()
    .refine(
      (value) => isAdmissiblePeerId(value) || isAdmissiblePeerIdTemplate(value),
      { message: PEER_ID_SHAPE_MESSAGE },
    )
    .optional(),
};

const jobExchangeOptionsSchema: z.ZodType<JobExchangeOptions> = z
  .object({
    ...jobExchangeOptionsFields,
    ...configuredOnlyOptionsFields,
  })
  .strict()
  .superRefine(checkAgainstFileSyncOptions);

// `connectionPerPoll` dials a real SFTP session, so only the sftp arms admit it.
const jobSftpExchangeOptionsSchema: z.ZodType<JobExchangeOptions> = z
  .object({
    ...jobExchangeOptionsFields,
    ...configuredOnlyOptionsFields,
    connectionPerPoll: z.boolean().optional(),
  })
  .strict()
  .superRefine(checkAgainstFileSyncOptions);

// A webrtc run polls no folder and holds no file-sync session, so only the
// timeouts and reconnect bound every channel shares apply.
const jobWebrtcExchangeOptionsSchema: z.ZodType<JobExchangeOptions> = z
  .object({
    peerTimeoutMs: jobExchangeOptionsFields.peerTimeoutMs,
    inactivityTimeoutMs: jobExchangeOptionsFields.inactivityTimeoutMs,
    serverConnectTimeoutMs: jobExchangeOptionsFields.serverConnectTimeoutMs,
    maxReconnectAttempts: jobExchangeOptionsFields.maxReconnectAttempts,
  })
  .strict();

/**
 * A zero-setup duration passed as a CLI duration flag: a whole number of
 * seconds at most {@link MAX_TIMEOUT_SECONDS}, refused rather than rounded,
 * since the CLI exits 64 on a value its flag refuses. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "The zero-setup intent".
 */
function wholeSecondFlagMs(field: string) {
  return z
    .number()
    .int()
    .positive()
    .max(
      MAX_TIMEOUT_SECONDS * 1000,
      `${field} must not exceed about ${MAX_TIMEOUT_WHOLE_DAYS} days on ` +
        "a quick exchange: the duration flag that passes it to the run " +
        "refuses a longer value",
    )
    .refine((ms) => ms % 1000 === 0, {
      message:
        `${field} must be a whole number of seconds on a quick ` +
        "exchange: it is passed to the run as a duration flag, whose value " +
        "takes a second-or-coarser unit",
    })
    .optional();
}

// Only what `zeroSetupOptionsArgv` (apps/console/src/jobs/intentArgv.ts) can
// pass: a zero-setup run composes no document, so the strict parse refuses a
// field with no flag.
const jobZeroSetupOptionsFields = {
  ...jobExchangeOptionsFields,
  peerTimeoutMs: wholeSecondFlagMs("peerTimeoutMs"),
  inactivityTimeoutMs: wholeSecondFlagMs("inactivityTimeoutMs"),
  serverConnectTimeoutMs: wholeSecondFlagMs("serverConnectTimeoutMs"),
  ignoreFilesOlderThanMs: z
    .union([
      wholeSecondFlagMs("ignoreFilesOlderThanMs").unwrap(),
      z.literal(IGNORE_FILES_OLDER_THAN_INFINITE),
    ])
    .optional(),
};

const jobZeroSetupOptionsSchema: z.ZodType<JobExchangeOptions> = z
  .object(jobZeroSetupOptionsFields)
  .strict()
  .superRefine(checkAgainstFileSyncOptions);

const jobZeroSetupSftpOptionsSchema: z.ZodType<JobExchangeOptions> = z
  .object({
    ...jobZeroSetupOptionsFields,
    connectionPerPoll: z.boolean().optional(),
  })
  .strict()
  .superRefine(checkAgainstFileSyncOptions);

/**
 * A file in the operator-mounted work-input directory, the alternative to
 * inline `inputCsv`: `name` is one path segment ({@link isAdmissibleInputName}),
 * and the CLI reads the file in place.
 */
export interface JobInputFileReference {
  name: string;
}

/**
 * Where this party's signing identity file is: a file in the secrets mount, as
 * path segments the server resolves there, or (`configuration`) the file the
 * working folder's `alcove.yaml` names. `identityFile` is that file's
 * `signing.identity_file` as the page showed it, which the server compares with
 * the setting and never opens. Absent means the default, created on demand; a
 * location is read, never created. Contract: docs/spec/SERVER_JOB_HANDOFF.md,
 * "Where the identity is: the console's option".
 */
export type JobSigningIdentityLocation =
  | { mount: "secrets"; subPath: Array<string> }
  | { mount: "configuration"; identityFile: string };

/** Resolving a location in the secrets mount re-checks each segment's shape and
 * confines it by realpath. */
export const jobSigningIdentityLocationSchema: z.ZodType<JobSigningIdentityLocation> =
  z.discriminatedUnion("mount", [
    z.strictObject({
      mount: z.literal("secrets"),
      subPath: z.array(z.string().min(1)).min(1),
    }),
    z.strictObject({
      mount: z.literal("configuration"),
      identityFile: z.string().min(1),
    }),
  ]);

/**
 * Whose shared folders a shared-folder exchange uses: the console's own
 * (`console`); the ones the working folder's `alcove.yaml` names, for that file
 * run in place (`configuration`); or both, for an invitation or acceptance over
 * a kept one (`keptConfiguration`).
 */
export type JobSharedFolders =
  "console" | "configuration" | "keptConfiguration";

export const jobSharedFoldersSchema: z.ZodType<JobSharedFolders> = z.enum([
  "console",
  "configuration",
  "keptConfiguration",
]);

/**
 * The receipt-signing choice a request states: the mode, plus an identity
 * location admitted only under `certificate`. No partner fingerprint is
 * representable here. `identity_file` is not representable either; the server
 * supplies it ({@link composedSigning}).
 * Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "The exchange intent".
 */
export interface JobSigningChoice {
  mode: SigningConfig["mode"];
  identityLocation?: JobSigningIdentityLocation;
}

const jobSigningChoiceSchema: z.ZodType<JobSigningChoice> = z
  .object({
    mode: z.enum(["none", "certificate"]),
    identityLocation: jobSigningIdentityLocationSchema.optional(),
  })
  .strict()
  // A run that signs nothing loads no identity, so a location is refused.
  .refine(
    (signing) =>
      signing.mode === "certificate" || signing.identityLocation === undefined,
    {
      message:
        "identityLocation is only admissible with signing mode 'certificate'",
      path: ["identityLocation"],
    },
  );

/**
 * The `signing` block a validated intent composes: only `certificate` composes
 * one, and it holds no partner fingerprint. `identityFile` is the block's
 * `identity_file`, supplied by the caller: the console's own path. Throws when
 * a certificate intent has none. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Composed CLI configuration".
 */
export function composedSigning(
  intent: JobExchangeIntent,
  identityFile: string | undefined,
): SigningConfig | undefined {
  if (intent.signing?.mode !== "certificate") return undefined;
  if (identityFile === undefined)
    throw new Error(
      "certificate-mode signing reached config composition with no identity " +
        "path resolved",
    );
  return {
    mode: "certificate",
    identityFile,
  };
}

/** Which side of the partnership the submitting party runs. */
export type JobExchangeSide = "inviter" | "acceptor";

/**
 * The fields shared by every {@link JobExchangeIntent} arm. No field becomes a
 * path, host, credential reference or argv string: `sharedSecret` is only
 * compared, `inputCsv` is written to a fixed-name file, and the rest are
 * bounded data, enums or booleans. Field contracts: docs/spec/SERVER_JOB_CONFIGURATION.md,
 * "The exchange intent".
 */
export interface JobExchangeIntentBase {
  /** Optional on the wire: a body with no `mode` is an exchange intent
   * ({@link jobCreateIntentSchema}). */
  mode?: "exchange";
  linkageTerms: LinkageTerms;
  /** The secret of the invitation the run is of, which the console compares
   * with the one its mint left in the working folder and writes nowhere.
   * Absent exactly when `mountedConfigurationOpened` is true: that run uses
   * the key file beside the opened configuration, which the browser never
   * receives. */
  sharedSecret?: string;
  inputCsv?: string;
  inputFile?: JobInputFileReference;
  metadata?: Metadata;
  standardization?: Standardization;
  /** Which of this party's own columns its result file includes (the library's
   * `include_own_columns`). Local: nothing of it reaches the partner. */
  includeOwnColumns?: OwnColumnSelection;
  /** Whether this party's result file ends with the `matched_on_key` column
   * (the library's `include_matching_key`). Local: nothing of it reaches the
   * partner. The composed config's parse refuses `true` beside terms that do
   * not admit it. */
  includeMatchingKey?: boolean;
  /** The columns of this party's input that may be blank in every row though
   * the keys match on them (the library's `allowed_blank_columns`). Local:
   * nothing of it reaches the partner. */
  allowedBlankColumns?: Array<string>;
  /** The delimiter this party's own input is read and result written with
   * (the library's `csv_delimiter`), graded by {@link jobCsvDelimiterSchema}.
   * Absent means commas. */
  csvDelimiter?: string;
  /** Which side of the partnership the run is; on webrtc, its `role`. */
  side: JobExchangeSide;
  /**
   * Whether this run is of the configuration opened off the mount: it runs
   * the mounted file itself with the `.alcove.key` beside it
   * ({@link runsInPlace}).
   */
  mountedConfigurationOpened?: boolean;
  options?: JobExchangeOptions;
  eventStream?: boolean;
  diagnosticRun?: boolean;
  sweepExchangeFiles?: boolean;
  signing?: JobSigningChoice;
  retentionDisposition?: string;
  /** Days the rotated secret stays usable (the connection's
   * `authentication.token_max_age_days`). Absent means no expiry. */
  tokenMaxAgeDays?: number;
}

/** A filedrop exchange intent: no host or credential. A run of an invitation
 * the console created uses the shared folder its mint wrote, and a run of the
 * opened configuration runs that file in place over the folders it names
 * ({@link runsInPlace}). */
export interface JobFiledropExchangeIntent extends JobExchangeIntentBase {
  channel: "filedrop";
}

/** An sftp exchange intent: no connection material. A run of an invitation
 * the console created runs the connection its mint wrote, and a run of the
 * opened configuration runs that file in place ({@link runsInPlace}). */
export interface JobSftpExchangeIntent extends JobExchangeIntentBase {
  channel: "sftp";
}

/**
 * A webrtc exchange intent: the coordination server is the one the operator
 * authored on the server. A run of an opened configuration runs that file in place
 * ({@link runsInPlace}), with the role and server it states.
 */
export interface JobWebrtcExchangeIntent extends JobExchangeIntentBase {
  channel: "webrtc";
  /**
   * The coordination server an inviter's invitation names, which the mint
   * refuses unless it is the one the console holds, so the run dials the
   * server the partner was sent to. Compared only: nothing in it is composed.
   * Optional in the schema so a create naming none is refused with a reason
   * rather than as a malformed body.
   */
  signalingServer?: JobSignalingServerEndpoint;
  /**
   * The relays the run may use, composed as the connection's
   * `allowed_relays`, each entry normalized by the schema's rule. Absent restricts
   * nothing. Refused beside `mountedConfigurationOpened: true`, whose file
   * states its own.
   */
  allowedRelays?: Array<string>;
}

/**
 * An acceptance: the reference of an invitation the console holds, whose
 * text the console's server hands `alcove accept` to write the working
 * folder's `alcove.yaml` and `.alcove.key` from, and this party's choices.
 * The terms and secret are the invitation's, read by the CLI rather than
 * stated here. Contract: docs/spec/SERVER_JOB_SUBPROCESS.md, "Accept
 * invocation".
 */
interface JobAcceptanceIntentBase extends Omit<
  JobExchangeIntentBase,
  | "linkageTerms"
  | "sharedSecret"
  | "inputCsv"
  | "inputFile"
  | "mountedConfigurationOpened"
  | "side"
> {
  side: "acceptor";
  /** The reference a review answered for the invitation the console holds
   * (docs/spec/SERVER_JOB_CONFIGURATION.md, "An invitation the console
   * holds"). */
  invitationReference: string;
  /** This party's label in the agreed terms, `alcove accept --identity`;
   * absent, the CLI takes `linkage_terms.identity` from an `alcove.yaml`
   * kept in the working folder, and refuses where there is none. */
  identity?: string;
  /** Whether several of this party's records may match one of the
   * partner's; absent keeps the `false` `alcove accept` writes. */
  deduplicate?: boolean;
  inputFile: JobInputFileReference;
  linkageTerms?: undefined;
  sharedSecret?: undefined;
  inputCsv?: undefined;
  mountedConfigurationOpened?: undefined;
}

/** A webrtc acceptance: the coordination server and relay are the
 * invitation's, held against the ones the console holds. */
export interface JobWebrtcAcceptanceIntent extends JobAcceptanceIntentBase {
  channel: "webrtc";
  allowedRelays?: Array<string>;
  signalingServer?: undefined;
}

/** An sftp acceptance: the connection is the operator-authored one,
 * whatever server the invitation names. */
export interface JobSftpAcceptanceIntent extends JobAcceptanceIntentBase {
  channel: "sftp";
}

/** A filedrop acceptance: the shared folders are the console's mounts. */
export interface JobFiledropAcceptanceIntent extends JobAcceptanceIntentBase {
  channel: "filedrop";
}

/** An acceptance on any channel ({@link isAcceptanceIntent}). */
export type JobAcceptanceIntent =
  | JobWebrtcAcceptanceIntent
  | JobSftpAcceptanceIntent
  | JobFiledropAcceptanceIntent;

/**
 * The body of `POST /api/jobs/invitation` for a webrtc inviter: the settings
 * of its run, which the console composes into the working folder's `alcove.yaml`
 * before `alcove invite` mints over it, and the invitation's lifetime. No
 * secret: the CLI generates it. Contract: docs/spec/SERVER_JOB_SUBPROCESS.md,
 * "Invite invocation".
 */
export type JobWebrtcInvitationRequest =
  InvitationRequestOf<JobWebrtcExchangeIntent>;

/** An inviter's run settings as a mint states them: the exchange intent with
 * no secret, no inline input and no opened configuration, and a lifetime. */
type InvitationRequestOf<TIntent extends JobExchangeIntentBase> = Omit<
  TIntent,
  | "mode"
  | "linkageTerms"
  | "sharedSecret"
  | "inputCsv"
  | "inputFile"
  | "mountedConfigurationOpened"
  | "side"
> & {
  side: "inviter";
  inputFile: JobInputFileReference;
  /** Absent where the page holds an `alcove.yaml` in the working folder to
   * state the terms; the console refuses a mint that has to compose one
   * without them. */
  linkageTerms?: LinkageTerms;
  /** Seconds until the invitation expires, passed as `--expires-in`. */
  lifetimeSeconds: number;
};

/** The body of `POST /api/jobs/invitation` for an sftp inviter: the console
 * composes the connection it holds. */
export type JobSftpInvitationRequest =
  InvitationRequestOf<JobSftpExchangeIntent>;

/** The body of `POST /api/jobs/invitation` for a filedrop inviter: the
 * console composes its mounted shared folder. */
export type JobFiledropInvitationRequest =
  InvitationRequestOf<JobFiledropExchangeIntent>;

/** The body of `POST /api/jobs/invitation`, discriminated on `channel`.
 * Contract: docs/spec/SERVER_JOB_SUBPROCESS.md, "Invite invocation". */
export type JobInvitationRequest =
  | JobWebrtcInvitationRequest
  | JobSftpInvitationRequest
  | JobFiledropInvitationRequest;

/** A coordination server as an invitation names it, with no scheme. */
export interface JobSignalingServerEndpoint {
  host: string;
  /** Absent for the scheme's default port. */
  port?: number;
  /** The server's mount, ending in `/`. */
  path: string;
  /** The relay an accepted invitation names; an inviter's run names none. */
  relay?: RelayLocator;
}

/**
 * The intent a client submits to create an exchange job, discriminated on
 * `channel`: the only route from the client into a CLI invocation, and closed
 * to injection by construction. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "The job-create intent".
 */
export type JobExchangeIntent =
  | JobFiledropExchangeIntent
  | JobSftpExchangeIntent
  | JobWebrtcExchangeIntent
  | JobAcceptanceIntent;

/**
 * The CLI's `--linkage-strategy` value: `cascade` (the default, one PSI round
 * per key) or `single-pass` (every key in one exchange, disclosing the
 * per-key value structure to the receiver).
 */
export type JobZeroSetupLinkageStrategy = "cascade" | "single-pass";

/**
 * The fields shared by every {@link JobZeroSetupIntent} arm: no shared secret,
 * linkage terms, metadata or standardization, since the CLI infers the terms
 * from each party's input. `deduplicate` is this party's own side, unlike the
 * `expected_partner_deduplicate` of an `alcove.yaml`. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "The zero-setup intent".
 */
interface JobZeroSetupIntentBase {
  mode: "zeroSetup";
  inputCsv?: string;
  inputFile?: JobInputFileReference;
  options?: JobExchangeOptions;
  eventStream?: boolean;
  diagnosticRun?: boolean;
  sweepExchangeFiles?: boolean;
  linkageStrategy?: JobZeroSetupLinkageStrategy;
  deduplicate?: boolean;
  identity?: string;
  csvDelimiter?: string;
  /** The `--allow-blank-column` flags, one per column. */
  allowedBlankColumns?: Array<string>;
}

/** A filedrop zero-setup intent: the server builds the `file://` locator from
 * the configured shared folder. */
export interface JobZeroSetupFiledropIntent extends JobZeroSetupIntentBase {
  channel: "filedrop";
}

/** An sftp zero-setup intent: the connection comes from the authored entry on
 * the server (`zeroSetupSftpArgv` in `apps/console/src/jobs/intentArgv.ts`). */
export interface JobZeroSetupSftpIntent extends JobZeroSetupIntentBase {
  channel: "sftp";
}

/** The intent a client submits to create a zero-setup job, discriminated on
 * `channel` and closed to injection as the exchange intent is. */
export type JobZeroSetupIntent =
  JobZeroSetupFiledropIntent | JobZeroSetupSftpIntent;

/** The union the create route accepts, discriminated on `mode`, then `channel`. */
export type JobCreateIntent = JobExchangeIntent | JobZeroSetupIntent;

/**
 * The channels whose opened configuration's own settings the console saves
 * by editing it in place (`POST /api/jobs/config`). An opened
 * configuration on either runs in place ({@link runsInPlace}).
 */
export type JobChannel = Extract<
  JobCreateIntent["channel"],
  "sftp" | "filedrop"
>;

/** The {@link JobChannel} values, as the configuration file spells them. */
const JOB_CHANNELS: ReadonlySet<string> = new Set<JobChannel>([
  "sftp",
  "filedrop",
]);

/** Whether `channel` is a {@link JobChannel}; an allowlist, so a channel the
 * schema adds later is not run until named here. */
export function isJobChannel(channel: string): channel is JobChannel {
  return JOB_CHANNELS.has(channel);
}

/** The channels an opened configuration runs in place over. */
const IN_PLACE_CHANNELS: ReadonlySet<string> = new Set([
  "webrtc",
  "sftp",
  "filedrop",
] satisfies Array<JobCreateIntent["channel"]>);

/**
 * Whether an opened configuration on `channel` runs in place: over the
 * working folder's own `alcove.yaml` and `.alcove.key`, as `alcove exchange`
 * runs there, after the console saves the operator's edits into that file.
 * An allowlist, as {@link isJobChannel} is.
 */
export function runsInPlace(
  channel: string,
): channel is "webrtc" | "sftp" | "filedrop" {
  return IN_PLACE_CHANNELS.has(channel);
}

/**
 * Upper bound in UTF-16 code units on `inputCsv`, equal to the browser intake's
 * byte limit ({@link MAX_CSV_FILE_BYTES}) so a CSV that passed the intake is
 * never refused here. The body byte cap is the memory bound. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Size caps".
 */
export const MAX_INPUT_CSV_LENGTH = MAX_CSV_FILE_BYTES;

/** Upper bound on the number of `metadata` columns. */
export const MAX_METADATA_COLUMNS = 4096;

/** Upper bound on the length of a `metadata` column `description`. */
export const MAX_METADATA_DESCRIPTION_LENGTH = 4096;

/** Upper bound on the number of `standardization` transformations. */
export const MAX_STANDARDIZATION_TRANSFORMATIONS = 4096;

/** Upper bound on the number of `steps` in one `standardization` transformation. */
export const MAX_STANDARDIZATION_STEPS = 256;

/** Upper bound in code units on a `csvDelimiter`, applied before the library
 * resolves it: room for `detect`, the longest word it accepts, and the
 * whitespace the resolution trims. */
export const MAX_CSV_DELIMITER_LENGTH = 32;

// A standardization step's `params` is left uncapped; the body byte cap
// (MAX_JOB_BODY_BYTES) bounds it.
const boundedMetadataSchema = MetadataSchema.refine(
  (columns) => columns.length <= MAX_METADATA_COLUMNS,
  { message: "metadata must not exceed the column cap" },
).refine(
  (columns) =>
    columns.every(
      (column) =>
        (column.description?.length ?? 0) <= MAX_METADATA_DESCRIPTION_LENGTH,
    ),
  { message: "a metadata column description exceeds the length cap" },
);

/**
 * The standardization functions whose named param is compiled to a regex
 * (`compileLinearRegex`): the only params the pattern cap applies to. A
 * plain-string param is never compiled, and `parse_date`'s format is bounded
 * by `isStepValid` in the coverage accumulator before any compile.
 */
const REGEX_SOURCE_PARAM_BY_FUNCTION: Record<string, string> = {
  replace_regex: "pattern",
  extract_regex: "pattern",
  filter_regex: "pattern",
  split_on: "delimiter",
};

/**
 * Whether every compiled regex source in `transformation` is within
 * {@link MAX_TRANSFORM_PATTERN_LENGTH}, which bounds the RE2JS compile cost on
 * the console's event loop. The editor reads it to tell whether an unavailable
 * coverage sweep is the input header's doing.
 */
export function stepPatternsWithinCap(
  transformation: Standardization[number],
): boolean {
  for (const step of transformation.steps ?? []) {
    if (!Object.hasOwn(REGEX_SOURCE_PARAM_BY_FUNCTION, step.function)) continue;
    const value = step.params?.[REGEX_SOURCE_PARAM_BY_FUNCTION[step.function]];
    if (
      typeof value === "string" &&
      value.length > MAX_TRANSFORM_PATTERN_LENGTH
    )
      return false;
  }
  return true;
}

const boundedStandardizationSchema = StandardizationSchema.refine(
  (transformations) =>
    transformations.length <= MAX_STANDARDIZATION_TRANSFORMATIONS,
  { message: "standardization must not exceed the transformation cap" },
)
  .refine(
    (transformations) =>
      transformations.every(
        (transformation) =>
          (transformation.steps?.length ?? 0) <= MAX_STANDARDIZATION_STEPS,
      ),
    { message: "a standardization transformation exceeds the step cap" },
  )
  .refine(
    (transformations) =>
      transformations.every(
        (transformation) =>
          transformation.output.length <= MAX_NAME_LENGTH &&
          transformation.input.length <= MAX_NAME_LENGTH,
      ),
    { message: "a standardization output or input exceeds the length cap" },
  );

/** A {@link JobInputFileReference}. The job manager refuses a name that
 * resolves to no regular file at create time. */
export const jobInputFileReferenceSchema: z.ZodType<JobInputFileReference> = z
  .object({
    name: z.string().refine(isAdmissibleInputName, {
      message: "inputFile.name must be a single admissible path segment",
    }),
  })
  .strict();

/**
 * A party's own CSV delimiter: bounded at {@link MAX_CSV_DELIMITER_LENGTH},
 * resolved by {@link normalizeCsvDelimiter}, then graded by
 * {@link isCsvDelimiterChoice}, so this boundary and the command line accept
 * the same values. The parsed value is the resolved character. The refusal
 * names the field and never echoes the value. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "The exchange intent".
 */
export const jobCsvDelimiterSchema: z.ZodType<string> = z
  .string()
  .check(maxCodeUnits(MAX_CSV_DELIMITER_LENGTH))
  .transform(normalizeCsvDelimiter)
  .superRefine((value, ctx) => {
    if (isCsvDelimiterChoice(value)) return;
    ctx.addIssue({
      code: "custom",
      message: `csvDelimiter must state a delimiter Alcove accepts: ${csvDelimiterRefusal(value)}`,
    });
  });

/**
 * The per-run controls on every arm of both modes: booleans that each select a
 * fixed CLI flag. `--force-retain-sweep` is not representable. Contract:
 * docs/spec/SERVER_JOB_SUBPROCESS.md, "The per-run controls".
 */
const jobRunControlFields = {
  diagnosticRun: z.boolean().optional(),
  sweepExchangeFiles: z.boolean().optional(),
};

/** An `--identity` value: free text under the label rules above, with no
 * control or text-direction character, or private key material. */
const jobIdentityLabelSchema = z
  .string()
  .min(1)
  .check(maxCodeUnits(MAX_IDENTITY_LENGTH))
  .refine((label) => !IDENTITY_CONTROL_CHAR_PATTERN.test(label), {
    message: IDENTITY_CONTROL_CHAR_MESSAGE,
  })
  .refine((label) => !IDENTITY_DIRECTION_CHAR_PATTERN.test(label), {
    message: IDENTITY_DIRECTION_CHAR_MESSAGE,
  })
  .refine((label) => !holdsPrivateKeyMaterial(label), {
    message: IDENTITY_PRIVATE_KEY_MESSAGE,
  });

const allowedBlankColumnsSchema = z
  .array(z.string().min(1).check(maxCodeUnits(MAX_NAME_LENGTH)))
  .refine((columns) => columns.length <= MAX_METADATA_COLUMNS, {
    message: "allowedBlankColumns must not exceed the column cap",
  });

const jobExchangeIntentCommonFields = {
  ...jobRunControlFields,
  linkageTerms: LinkageTermsSchema,
  sharedSecret: z
    .string()
    .regex(
      SHARED_SECRET_REGEX,
      "sharedSecret must be a base64url-encoded 32-byte value (43 base64url characters)",
    )
    .optional(),
  inputCsv: z
    .string()
    .min(1)
    .check(maxCodeUnits(MAX_INPUT_CSV_LENGTH))
    .optional(),
  inputFile: jobInputFileReferenceSchema.optional(),
  metadata: boundedMetadataSchema.optional(),
  standardization: boundedStandardizationSchema.optional(),
  includeOwnColumns: OwnColumnSelectionSchema.optional(),
  includeMatchingKey: z.boolean().optional(),
  allowedBlankColumns: allowedBlankColumnsSchema.optional(),
  csvDelimiter: jobCsvDelimiterSchema.optional(),
  side: z.enum(["inviter", "acceptor"]),
  mountedConfigurationOpened: z.boolean().optional(),
  eventStream: z.boolean().optional(),
  signing: jobSigningChoiceSchema.optional(),
  retentionDisposition: z
    .string()
    .min(1)
    .check(maxCodeUnits(MAX_TEXT_LENGTH))
    .refine((note) => !NOTE_CONTROL_CHAR_PATTERN.test(note), {
      message: "retentionDisposition must not contain control characters",
    })
    .optional(),
  tokenMaxAgeDays: tokenMaxAgeDaysSchema.optional(),
};

// Not annotated z.ZodType: z.discriminatedUnion requires concrete ZodObject
// members, so the type is checked on the unions below. The `mode` literal lets each arm
// join the create route's mode-discriminated union.
const jobFiledropExchangeIntentSchema = z
  .object({
    mode: z.literal("exchange"),
    channel: z.literal("filedrop"),
    ...jobExchangeIntentCommonFields,
    options: jobExchangeOptionsSchema.optional(),
  })
  .strict();

const jobSftpExchangeIntentSchema = z
  .object({
    mode: z.literal("exchange"),
    channel: z.literal("sftp"),
    ...jobExchangeIntentCommonFields,
    options: jobSftpExchangeOptionsSchema.optional(),
  })
  .strict();

/** An accepted invitation's relay: its TURN and STUN url lists, its
 * WebSocket relay url with its exchange id, and its registrar under the
 * relay locator rule, and nothing else. */
export const jobInvitationRelaySchema: z.ZodType<RelayLocator> =
  relayLocatorSchema(
    (keys) =>
      `the invitation's relay has no ${keys.length === 1 ? "key" : "keys"} ` +
      `${keys.join(", ")}; it holds only turn and stun url lists, a ` +
      "websocket url with its exchange id, and a registrar url",
  );

const jobSignalingServerEndpointSchema: z.ZodType<JobSignalingServerEndpoint> =
  z.strictObject({
    host: z
      .string()
      .min(1)
      .check(maxCodeUnits(MAX_SIGNALING_SERVER_URL_LENGTH)),
    port: z.number().int().min(1).max(65535).optional(),
    path: z.string().check(maxCodeUnits(MAX_SIGNALING_SERVER_URL_LENGTH)),
    relay: jobInvitationRelaySchema.optional(),
  });

const jobWebrtcExchangeIntentSchema = z
  .object({
    mode: z.literal("exchange"),
    channel: z.literal("webrtc"),
    ...jobExchangeIntentCommonFields,
    signalingServer: jobSignalingServerEndpointSchema.optional(),
    allowedRelays: z.array(AllowedRelaySchema).optional(),
    options: jobWebrtcExchangeOptionsSchema.optional(),
  })
  .strict();

/** The reference of an invitation the console holds. */
const jobInvitationReferenceSchema = z
  .string()
  .regex(
    INVITATION_REFERENCE_PATTERN,
    "invitationReference must be the reference a review answered",
  );

/** The fields an exchange-intent arm drops as an acceptance
 * ({@link JobAcceptanceIntent}). */
const ACCEPTANCE_OMITTED = {
  linkageTerms: true,
  sharedSecret: true,
  inputCsv: true,
  mountedConfigurationOpened: true,
} as const;

/** The fields an exchange-intent arm gains as an acceptance. */
const acceptanceFields = {
  side: z.literal("acceptor"),
  invitationReference: jobInvitationReferenceSchema,
  identity: jobIdentityLabelSchema.optional(),
  deduplicate: z.boolean().optional(),
  inputFile: jobInputFileReferenceSchema,
};

const jobWebrtcAcceptanceIntentSchema = jobWebrtcExchangeIntentSchema
  .omit({ ...ACCEPTANCE_OMITTED, signalingServer: true })
  .extend(acceptanceFields)
  .strict();

const jobSftpAcceptanceIntentSchema = jobSftpExchangeIntentSchema
  .omit(ACCEPTANCE_OMITTED)
  .extend(acceptanceFields)
  .strict();

const jobFiledropAcceptanceIntentSchema = jobFiledropExchangeIntentSchema
  .omit(ACCEPTANCE_OMITTED)
  .extend(acceptanceFields)
  .strict();

/**
 * A channel's arm: an acceptance where the body states an
 * `invitationReference`, a
 * run otherwise, each parsed by its own strict schema so a refusal names that
 * schema's fields. A pipe, since a discriminated union takes one member per
 * `channel`.
 */
function runOrAcceptanceSchema<
  TRun extends z.ZodType,
  TAcceptance extends z.ZodType,
>(channel: "filedrop" | "sftp" | "webrtc", run: TRun, acceptance: TAcceptance) {
  return z
    .looseObject({ mode: z.literal("exchange"), channel: z.literal(channel) })
    .pipe(
      z.transform((value, ctx): z.output<TRun> | z.output<TAcceptance> => {
        const parsed = (
          "invitationReference" in value ? acceptance : run
        ).safeParse(value);
        if (parsed.success) return parsed.data;
        for (const issue of parsed.error.issues)
          ctx.issues.push({ ...issue, input: undefined });
        return z.NEVER;
      }),
    );
}

const jobExchangeChannelUnion = z.discriminatedUnion("channel", [
  runOrAcceptanceSchema(
    "filedrop",
    jobFiledropExchangeIntentSchema,
    jobFiledropAcceptanceIntentSchema,
  ),
  runOrAcceptanceSchema(
    "sftp",
    jobSftpExchangeIntentSchema,
    jobSftpAcceptanceIntentSchema,
  ),
  runOrAcceptanceSchema(
    "webrtc",
    jobWebrtcExchangeIntentSchema,
    jobWebrtcAcceptanceIntentSchema,
  ),
]);

/** Whether exactly one of `inputCsv` and `inputFile` is present. */
function hasExactlyOneInputSource(intent: {
  inputCsv?: unknown;
  inputFile?: unknown;
}): boolean {
  return (intent.inputCsv !== undefined) !== (intent.inputFile !== undefined);
}

/** Whether exactly one of `sharedSecret` and `mountedConfigurationOpened: true`
 * is present; the latter run reads the key file beside the opened
 * configuration. An acceptance states neither, and its arm refuses both: its
 * secret is the invitation's. */
function hasExactlyOneSecretSource(intent: {
  sharedSecret?: unknown;
  mountedConfigurationOpened?: unknown;
  invitationReference?: unknown;
}): boolean {
  if (intent.invitationReference !== undefined) return true;
  return (
    (intent.sharedSecret !== undefined) !==
    (intent.mountedConfigurationOpened === true)
  );
}

/** The {@link hasExactlyOneSecretSource} refusal, shared by both union levels. */
const SECRET_SOURCE_ISSUE = {
  message:
    "exactly one of sharedSecret, invitationReference, or " +
    "mountedConfigurationOpened: " +
    "true must be set: a run of the opened configuration uses the key file " +
    "beside it",
  path: ["sharedSecret"],
};

/** Whether an acceptor's intent is an acceptance or a run of the opened
 * configuration: the file any other acceptor run would use is the one
 * `alcove accept` writes, which only an acceptance runs. */
function acceptorRunsAcceptedConfiguration(intent: {
  side?: string;
  invitationReference?: unknown;
  mountedConfigurationOpened?: unknown;
}): boolean {
  return (
    intent.side !== "acceptor" ||
    intent.invitationReference !== undefined ||
    intent.mountedConfigurationOpened === true
  );
}

/** The {@link acceptorRunsAcceptedConfiguration} refusal, shared by both
 * union levels. */
const ACCEPTOR_RUN_ISSUE = {
  message:
    "an acceptor states its invitation, or runs the opened configuration " +
    "with mountedConfigurationOpened: true",
  path: ["invitationReference"],
};

/** Whether `intent` is an acceptance, which states its invitation. */
export function isAcceptanceIntent(
  intent: JobCreateIntent,
): intent is JobAcceptanceIntent {
  return intent.mode !== "zeroSetup" && "invitationReference" in intent;
}

/** Whether a run of the opened configuration names no `allowedRelays`: it
 * runs that file, whose `connection.allowed_relays` decides. */
function opensNoAllowedRelaysOverConfiguration(intent: object): boolean {
  return (
    !("mountedConfigurationOpened" in intent) ||
    intent.mountedConfigurationOpened !== true ||
    !("allowedRelays" in intent) ||
    intent.allowedRelays === undefined
  );
}

/** The {@link opensNoAllowedRelaysOverConfiguration} refusal, shared by both
 * union levels. */
const OPENED_CONFIGURATION_ALLOWED_RELAYS_ISSUE = {
  message:
    "allowedRelays must not be set with mountedConfigurationOpened: true: a " +
    "run of the opened configuration uses the connection.allowed_relays it " +
    "states",
  path: ["allowedRelays"],
};

/** Default a plain object's missing `mode` to `"exchange"`: the exchange client
 * (`serverJobExchangeDriver`) sends none, and a zero-setup body names itself. */
function withDefaultExchangeMode(raw: unknown): unknown {
  if (
    raw !== null &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    !("mode" in raw)
  )
    return { ...(raw as Record<string, unknown>), mode: "exchange" };
  return raw;
}

/**
 * Whether a certificate-mode intent's terms name this party; a blank identity
 * counts as absent. Applied at both union levels: a refine cannot sit on a
 * discriminated-union arm, and the signing block alone does not include the
 * terms. Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "The exchange
 * intent".
 */
function certificateModeNamesThisParty(intent: {
  signing?: { mode: string };
  linkageTerms?: LinkageTerms;
  identity?: string;
}): boolean {
  if (intent.signing?.mode !== "certificate") return true;
  return (intent.linkageTerms?.identity ?? intent.identity ?? "").trim() !== "";
}

/** The {@link certificateModeNamesThisParty} refusal, shared by both union levels. */
const UNNAMED_CERTIFICATE_PARTY_ISSUE = {
  message:
    "linkageTerms.identity is required with signing mode 'certificate': a " +
    "certificate is trusted by the identity its holder used in the agreed " +
    "terms, so an exchange that names no party cannot sign a receipt, and is " +
    "refused before it runs",
  path: ["linkageTerms", "identity"],
};

/**
 * Zod schema for a {@link JobExchangeIntent}. Every arm is strict, so an
 * unmodeled field fails the parse, and union-level refines require one input
 * source, one secret source, an acceptor's invitation or opened
 * configuration, no allowed relays beside an opened configuration, and a
 * named party under certificate signing.
 * Contract: docs/spec/SERVER_JOB_CONFIGURATION.md, "The exchange intent".
 */
export const jobExchangeIntentSchema: z.ZodType<JobExchangeIntent> = z
  .preprocess(withDefaultExchangeMode, jobExchangeChannelUnion)
  .refine(hasExactlyOneInputSource, {
    message: "exactly one of inputCsv or inputFile must be set",
  })
  .refine(hasExactlyOneSecretSource, SECRET_SOURCE_ISSUE)
  .refine(acceptorRunsAcceptedConfiguration, ACCEPTOR_RUN_ISSUE)
  .refine(
    opensNoAllowedRelaysOverConfiguration,
    OPENED_CONFIGURATION_ALLOWED_RELAYS_ISSUE,
  )
  // Matches the library's pre-exchange `assertCertificateModeNamesLocalParty`,
  // so the job is refused before this party's payload crosses.
  .refine(certificateModeNamesThisParty, UNNAMED_CERTIFICATE_PARTY_ISSUE);

/** The fields an exchange-intent arm drops as a mint's body
 * ({@link JobInvitationRequest}). */
const INVITATION_REQUEST_OMITTED = {
  mode: true,
  linkageTerms: true,
  sharedSecret: true,
  inputCsv: true,
  mountedConfigurationOpened: true,
} as const;

/** The fields an exchange-intent arm gains as a mint's body. */
const invitationRequestFields = {
  side: z.literal("inviter"),
  inputFile: jobInputFileReferenceSchema,
  linkageTerms: jobExchangeIntentCommonFields.linkageTerms.optional(),
  lifetimeSeconds: z.number().int().min(1).max(MAX_INVITATION_LIFETIME_SECONDS),
};

/**
 * Zod schema for a {@link JobInvitationRequest}: each channel's arm with no
 * secret source and no inline input, an inviter's, and a lifetime within
 * the library's bound.
 */
export const jobInvitationRequestSchema: z.ZodType<JobInvitationRequest> = z
  .discriminatedUnion("channel", [
    jobWebrtcExchangeIntentSchema
      .omit(INVITATION_REQUEST_OMITTED)
      .extend(invitationRequestFields)
      .strict(),
    jobSftpExchangeIntentSchema
      .omit(INVITATION_REQUEST_OMITTED)
      .extend(invitationRequestFields)
      .strict(),
    jobFiledropExchangeIntentSchema
      .omit(INVITATION_REQUEST_OMITTED)
      .extend(invitationRequestFields)
      .strict(),
  ])
  .refine(certificateModeNamesThisParty, UNNAMED_CERTIFICATE_PARTY_ISSUE);

const jobZeroSetupIntentCommonFields = {
  ...jobRunControlFields,
  inputCsv: z
    .string()
    .min(1)
    .check(maxCodeUnits(MAX_INPUT_CSV_LENGTH))
    .optional(),
  inputFile: jobInputFileReferenceSchema.optional(),
  eventStream: z.boolean().optional(),
  linkageStrategy: z.enum(["cascade", "single-pass"]).optional(),
  deduplicate: z.boolean().optional(),
  identity: jobIdentityLabelSchema
    .regex(/^[^-]/, "identity must not begin with '-'")
    .optional(),
  csvDelimiter: jobCsvDelimiterSchema.optional(),
  allowedBlankColumns: allowedBlankColumnsSchema
    .refine((columns) => columns.every((name) => !name.includes("\0")), {
      message: "a command line cannot hold a column name with a NUL character",
    })
    .optional(),
};

// Not annotated z.ZodType, as the exchange arms are not.
const jobZeroSetupFiledropIntentSchema = z
  .object({
    mode: z.literal("zeroSetup"),
    channel: z.literal("filedrop"),
    ...jobZeroSetupIntentCommonFields,
    options: jobZeroSetupOptionsSchema.optional(),
  })
  .strict();

const jobZeroSetupSftpIntentSchema = z
  .object({
    mode: z.literal("zeroSetup"),
    channel: z.literal("sftp"),
    ...jobZeroSetupIntentCommonFields,
    options: jobZeroSetupSftpOptionsSchema.optional(),
  })
  .strict();

const jobZeroSetupChannelUnion = z.discriminatedUnion("channel", [
  jobZeroSetupFiledropIntentSchema,
  jobZeroSetupSftpIntentSchema,
]);

/** Zod schema for a {@link JobZeroSetupIntent}: `mode: "zeroSetup"` is
 * required, both arms are strict, and exactly one input source is set. */
export const jobZeroSetupIntentSchema: z.ZodType<JobZeroSetupIntent> =
  jobZeroSetupChannelUnion.refine(hasExactlyOneInputSource, {
    message: "exactly one of inputCsv or inputFile must be set",
  });

/**
 * The schema `POST /api/jobs` parses, discriminated on `mode` (absent means
 * `exchange`), then `channel`. The per-mode refines do not run on this union,
 * so its own refines repeat the cross-field rules. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "The job-create intent".
 */
export const jobCreateIntentSchema: z.ZodType<JobCreateIntent> = z
  .preprocess(
    withDefaultExchangeMode,
    z.discriminatedUnion("mode", [
      jobExchangeChannelUnion,
      jobZeroSetupChannelUnion,
    ]),
  )
  .refine(hasExactlyOneInputSource, {
    message: "exactly one of inputCsv or inputFile must be set",
  })
  .refine(
    (intent) => intent.mode !== "exchange" || hasExactlyOneSecretSource(intent),
    SECRET_SOURCE_ISSUE,
  )
  .refine(
    (intent) =>
      intent.mode !== "exchange" || acceptorRunsAcceptedConfiguration(intent),
    ACCEPTOR_RUN_ISSUE,
  )
  .refine(
    (intent) =>
      intent.mode !== "exchange" ||
      opensNoAllowedRelaysOverConfiguration(intent),
    OPENED_CONFIGURATION_ALLOWED_RELAYS_ISSUE,
  )
  .refine(
    (intent) =>
      intent.mode !== "exchange" || certificateModeNamesThisParty(intent),
    UNNAMED_CERTIFICATE_PARTY_ISSUE,
  );

const otherSettingValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
  z.null(),
]);

/** The settings no card edits that a save changes. The edit judges each name
 * and value (`otherSettingRequests` in `apps/console/src/jobs`). `z.record`
 * would drop a `__proto__` name unjudged, and state the submitted name in the
 * path of an issue. */
const otherSettingValuesSchema = z.custom<OtherSettingValues>(
  (given) =>
    typeof given === "object" &&
    given !== null &&
    !Array.isArray(given) &&
    Object.values(given).every(
      (value) => otherSettingValueSchema.safeParse(value).success,
    ),
  "each setting takes text, a number, true or false, a list of texts, or null",
);

const TERMS_BLOCKS_NEED_TERMS_ISSUE = {
  message: "metadata and standardization are only admissible with linkageTerms",
  path: ["linkageTerms"],
};

function termsBlocksNeedLinkageTerms(save: {
  linkageTerms?: LinkageTerms;
  metadata?: Metadata;
  standardization?: Standardization;
}): boolean {
  return (
    save.linkageTerms !== undefined ||
    (save.metadata === undefined && save.standardization === undefined)
  );
}

/**
 * The settings the console's steps edit, written into an opened webrtc
 * configuration by an edit in place (`PUT /api/jobs/config`). Every other
 * setting comes from the mounted file. The terms blocks are present only
 * where the save is made to send them to the partner; an absent `metadata` or
 * `standardization` beside `linkageTerms` removes the file's, and neither is
 * admissible without it. Contract: docs/spec/SERVER_JOB_CONFIGURATION.md,
 * "Saving an opened configuration back".
 */
export interface JobConfigurationHandBack {
  linkageTerms?: LinkageTerms;
  metadata?: Metadata;
  standardization?: Standardization;
  includeOwnColumns?: OwnColumnSelection;
  includeMatchingKey?: boolean;
  allowedBlankColumns?: Array<string>;
  csvDelimiter?: string;
  /** A file naming an identity path or a partner pin keeps it; the location
   * is the one written into a file that names no identity. */
  signing: JobSigningChoice;
  retentionDisposition?: string;
  otherSettings?: OtherSettingValues;
  relay?: JobOpenedRelayEdit;
}

/** Zod schema for a {@link JobConfigurationHandBack}: strict, and each field
 * bounded as on the job intent. */
export const jobConfigurationHandBackSchema: z.ZodType<JobConfigurationHandBack> =
  z
    .strictObject({
      linkageTerms: jobExchangeIntentCommonFields.linkageTerms.optional(),
      metadata: jobExchangeIntentCommonFields.metadata,
      standardization: jobExchangeIntentCommonFields.standardization,
      includeOwnColumns: jobExchangeIntentCommonFields.includeOwnColumns,
      includeMatchingKey: jobExchangeIntentCommonFields.includeMatchingKey,
      allowedBlankColumns: jobExchangeIntentCommonFields.allowedBlankColumns,
      csvDelimiter: jobExchangeIntentCommonFields.csvDelimiter,
      signing: jobSigningChoiceSchema,
      retentionDisposition: jobExchangeIntentCommonFields.retentionDisposition,
      otherSettings: otherSettingValuesSchema.optional(),
      relay: jobOpenedRelayEditSchema.optional(),
    })
    .refine(certificateModeNamesThisParty, UNNAMED_CERTIFICATE_PARTY_ISSUE)
    .refine(termsBlocksNeedLinkageTerms, TERMS_BLOCKS_NEED_TERMS_ISSUE);

/**
 * This party's own settings the console's steps changed on an opened sftp or
 * filedrop configuration, written into it by an edit in place (`POST
 * /api/jobs/config`). A field is present only where the steps changed it
 * since the open or the last save: a value writes it, `null` removes it so its
 * default applies, and an absent field is left as the file states it. No field
 * names a credential, the shared secret, the terms, a path, the partner pin,
 * or a next-run-only option. Contract: docs/spec/SERVER_JOB_CONFIGURATION.md,
 * "Saving settings to an opened configuration".
 */
export interface JobConfigurationSettings {
  pollIntervalMs?: number | null;
  peerTimeoutMs?: number | null;
  inactivityTimeoutMs?: number | null;
  serverConnectTimeoutMs?: number | null;
  maxReconnectAttempts?: number | null;
  retainFiles?: boolean | null;
  timestampInFilename?: boolean | null;
  locklessRendezvous?: boolean | null;
  peerId?: string | null;
  writeWithoutRenaming?: boolean | null;
  connectionPerPoll?: boolean | null;
  ignoreFilesOlderThanMs?:
    number | typeof IGNORE_FILES_OLDER_THAN_INFINITE | null;
  csvDelimiter?: string | null;
  includeMatchingKey?: boolean | null;
  allowedBlankColumns?: Array<string> | null;
  includeOwnColumns?: OwnColumnSelection | null;
  retentionDisposition?: string | null;
  tokenMaxAgeDays?: number | null;
  signingMode?: SigningConfig["mode"] | null;
}

/**
 * The body of a save of an opened sftp or filedrop configuration (`POST
 * /api/jobs/config`): the own settings the steps changed
 * ({@link JobConfigurationSettings}), and the terms blocks where the steps
 * changed the terms, which the save writes as the webrtc hand-back does. An
 * absent `metadata` or `standardization` beside `linkageTerms` removes the
 * file's; neither is admissible without it. `server` is the change to an sftp
 * file's connection. `identityLocation` is where the
 * identity a signed run in place signs with is kept, written only into an
 * sftp file naming no identity file. `otherSettings` are the settings no card
 * edits. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "Saving settings to an opened
 * configuration".
 */
export interface JobConfigurationSettingsSave extends JobConfigurationSettings {
  linkageTerms?: LinkageTerms;
  metadata?: Metadata;
  standardization?: Standardization;
  server?: OpenedSftpServerChange;
  identityLocation?: JobSigningIdentityLocation;
  otherSettings?: OtherSettingValues;
}

const hostKeyFingerprintSchema = z
  .string()
  .regex(
    HOST_KEY_FINGERPRINT_REGEX,
    "must be an OpenSSH SHA256 host-key fingerprint",
  );

const authoredCredentialTypeSchema = z.enum(["password", "private_key"]);

const credentialFormSchemas = [
  z.strictObject({ kind: z.literal("ref"), ref: z.string().min(1) }),
  z.strictObject({
    kind: z.literal("mountRef"),
    mount: z.enum(["secrets", "folder"]),
    subPath: z.array(z.string().min(1)).min(1),
  }),
  z.strictObject({ kind: z.literal("raw"), value: z.string().min(1) }),
] as const;

/** Zod schema for {@link OpenedSftpServerChange}. */
const openedSftpServerChangeSchema: z.ZodType<OpenedSftpServerChange> =
  z.strictObject({
    host: z
      .string()
      .min(1)
      .refine(
        isBareSftpHost,
        "must be a bare server address, without a scheme, a path, an @, or whitespace",
      )
      .optional(),
    port: SftpPortSchema.nullable().optional(),
    username: z.string().min(1).optional(),
    path: z.string().min(1).nullable().optional(),
    inboundPath: z.string().min(1).nullable().optional(),
    outboundPath: z.string().min(1).nullable().optional(),
    hostKeyFingerprint: z
      .union([
        hostKeyFingerprintSchema,
        z.array(hostKeyFingerprintSchema).min(1),
      ])
      .optional(),
    keyboardInteractive: z.boolean().nullable().optional(),
    credential: z
      .discriminatedUnion("kind", [
        credentialFormSchemas[0].extend({
          credType: authoredCredentialTypeSchema,
        }),
        credentialFormSchemas[1].extend({
          credType: authoredCredentialTypeSchema,
        }),
        credentialFormSchemas[2].extend({
          credType: authoredCredentialTypeSchema,
        }),
      ])
      .optional(),
    privateKeyPassphrase: z
      .discriminatedUnion("kind", credentialFormSchemas)
      .optional(),
  });

const jobConfigurationSettingsFields = {
  pollIntervalMs: jobExchangeOptionsFields.pollIntervalMs.nullable(),
  peerTimeoutMs: jobExchangeOptionsFields.peerTimeoutMs.nullable(),
  inactivityTimeoutMs: jobExchangeOptionsFields.inactivityTimeoutMs.nullable(),
  serverConnectTimeoutMs:
    jobExchangeOptionsFields.serverConnectTimeoutMs.nullable(),
  maxReconnectAttempts:
    jobExchangeOptionsFields.maxReconnectAttempts.nullable(),
  retainFiles: jobExchangeOptionsFields.retainFiles.nullable(),
  timestampInFilename: jobExchangeOptionsFields.timestampInFilename.nullable(),
  locklessRendezvous: jobExchangeOptionsFields.locklessRendezvous.nullable(),
  peerId: configuredOnlyOptionsFields.peerId.nullable(),
  writeWithoutRenaming:
    jobExchangeOptionsFields.writeWithoutRenaming.nullable(),
  connectionPerPoll: z.boolean().optional().nullable(),
  ignoreFilesOlderThanMs:
    jobExchangeOptionsFields.ignoreFilesOlderThanMs.nullable(),
  csvDelimiter: jobExchangeIntentCommonFields.csvDelimiter.nullable(),
  includeMatchingKey:
    jobExchangeIntentCommonFields.includeMatchingKey.nullable(),
  allowedBlankColumns:
    jobExchangeIntentCommonFields.allowedBlankColumns.nullable(),
  includeOwnColumns: jobExchangeIntentCommonFields.includeOwnColumns.nullable(),
  retentionDisposition:
    jobExchangeIntentCommonFields.retentionDisposition.nullable(),
  tokenMaxAgeDays: jobExchangeIntentCommonFields.tokenMaxAgeDays.nullable(),
  signingMode: z.enum(["none", "certificate"]).optional().nullable(),
};

/** Zod schema for {@link JobConfigurationSettings}: strict, each value bounded
 * as on the job intent. The edit checks the resulting file as a whole. */
export const jobConfigurationSettingsSchema: z.ZodType<JobConfigurationSettings> =
  z.strictObject(jobConfigurationSettingsFields);

/** Zod schema for {@link JobConfigurationSettingsSave}: the settings schema
 * with the terms blocks, each bounded as on the job intent. */
export const jobConfigurationSettingsSaveSchema: z.ZodType<JobConfigurationSettingsSave> =
  z
    .strictObject({
      ...jobConfigurationSettingsFields,
      linkageTerms: jobExchangeIntentCommonFields.linkageTerms.optional(),
      metadata: jobExchangeIntentCommonFields.metadata,
      standardization: jobExchangeIntentCommonFields.standardization,
      server: openedSftpServerChangeSchema.optional(),
      identityLocation: jobSigningIdentityLocationSchema.optional(),
      otherSettings: otherSettingValuesSchema.optional(),
    })
    .refine(termsBlocksNeedLinkageTerms, TERMS_BLOCKS_NEED_TERMS_ISSUE);

/** The signing identity file's name in the mounted data root. The leading dot
 * keeps it out of the input picker ({@link isAdmissibleInputName}). */
export const SIGNING_IDENTITY_FILE_NAME = ".alcove-signing-identity.json";

/** The proposal a run refused on a partner terms change writes beside the
 * working folder's `alcove.yaml` (`termsProposalPath` in `apps/cli/src/termsChange.ts`). */
export const TERMS_PROPOSAL_FILE_NAME = "alcove.proposed-terms";

/** The copy of `alcove.yaml` that earlier console builds left beside it. It
 * can hold inline credentials, so it is never listed as an input. */
export const PREVIOUS_CONFIGURATION_FILE_NAME = "alcove.yaml.previous";

/** The `reason` of a save refused because the mounted `alcove.yaml` is not
 * the file the console opened or last saved (`PUT` or `POST
 * /api/jobs/config`). */
export const CONFIGURATION_CHANGED_SAVE_REFUSAL = "configuration-changed";

/** What that refusal says: the file changed, as a run that records a partner's
 * fingerprint changes it, or the console restarted since, so the steps may no
 * longer hold what the file does. */
export const CONFIGURATION_CHANGED_SINCE_OPENED_MESSAGE =
  "The alcove.yaml in your working folder changed since you opened it, or " +
  'the console restarted, so your changes were not saved. Choose "Go back to ' +
  'editing": that replaces the settings on these steps with what the file ' +
  "holds.";

/**
 * The fixed, server-chosen file names of an exchange, so a client string never
 * becomes a file path: `config` and `key` in the data root, `input` and `log`
 * in the job's workdir. The CLI names a run's own artifacts by the run's
 * stamp ({@link ./runArtifactNames}). Contract: docs/spec/SERVER_JOB_SUBPROCESS.md,
 * "Workdir layout".
 */
export const JOB_FILE_NAMES = {
  /** The exchange's configuration. */
  config: "alcove.yaml",
  /** The CLI key file holding the shared secret. */
  key: ".alcove.key",
  /** The client's input CSV content. */
  input: "input.csv",
  /** The CLI's diagnostic log (`--log-file`), written only on a diagnostic
   * run. It can contain partner identity and linkage keys, so it is served only
   * through the job's log endpoint. */
  log: "run.log",
} as const;

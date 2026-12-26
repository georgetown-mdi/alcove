import { z } from "zod";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import {
  InvitationLinkageTermsSchema,
  PARAMS_WIDTH_BOUND,
} from "@alcove/linkage-terms/linkageTermsSchema";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { camelizeKeys } from "@alcove/document-schema/camelizeKeys";
import { redactAndFitUnescaped } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { DEFAULT_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";
import { holdsControlOrZeroWidthChar } from "@alcove/untrusted-text/nameControls";
import {
  SHARED_SECRET_REGEX,
  relayLocatorSchema,
} from "@alcove/connection-settings/connection";
import type { RelayLocator } from "@alcove/connection-settings/connection";
import { FINGERPRINT_REGEX } from "./signing.ts";
import {
  directoryFormsAreExclusive,
  fileSyncDirectories,
  filedropNamesDirectory,
  splitDirectoriesAreWhole,
  splitDirectoriesDiffer,
  type FileSyncDirectories,
} from "@alcove/connection-settings/fileSyncDirectories";
import { DialPortSchema } from "@alcove/connection-settings/dialPort";
import { parseBoundedJson } from "@alcove/untrusted-text/boundedJson";
import { fromBase64Url, toBase64Url } from "@alcove/crypto-primitives/crypto";
import { UsageError } from "@alcove/errors/errors";
import { sftpRelayUrlSchema } from "@alcove/connection-settings/sftpRelayUrl";
import {
  declaredFormatVersion,
  droppedMemberIssues,
  EACH_ELEMENT,
  FORMAT_VERSION_TEXT,
  FormatInfoBlockSchema,
  formatVersionBelowNeededIssues,
  formatVersionNeeded,
  newerFormatMemberErrorMap,
  newerFormatVersionMessage,
  withoutOldDefaults,
  type FormatInfoBlock,
  type FormatVersionPolicy,
} from "@alcove/document-schema/formatVersion";

// --- Connection endpoint -----------------------------------------------------

/**
 * A WebRTC signaling locator: where the acceptor reaches the PeerJS
 * peer-coordination server, and optionally the inviting party's relay. Has no
 * PeerJS API key, relay credential, or other secret.
 */
export interface WebRTCEndpoint {
  channel: "webrtc";
  /** Non-empty hostname. The schema enforces the constraint the type cannot. */
  host: string;
  /** Reachable port, 1-65535 (integer). Enforced by the schema, not the type. */
  port?: number;
  /** URL path for WebRTC signaling; non-empty when present. */
  path?: string;
  /**
   * The inviter's relay, its TURN and STUN urls, its WebSocket relay's url
   * with the exchange id that relay holds the key under, and the registrar a
   * run enrolls at without a token, listed beside the acceptor's own
   * (`WebRTCConnectionConfig.invitationRelay`).
   */
  relay?: RelayLocator;
}

/** An SFTP locator: the host (and optional port and remote path) to reach. */
export interface SFTPEndpoint {
  channel: "sftp";
  /** Non-empty hostname. The schema enforces the constraint the type cannot. */
  host: string;
  /** Reachable port, 1-65535 (integer). Enforced by the schema, not the type. */
  port?: number;
  /** Remote working directory (shared mode); non-empty when present. */
  path?: string;
  /**
   * Peer-written directory as the inviter sees it; the acceptor swaps the pair
   * (`connectionFromEndpoint`, apps/cli). Set together with
   * {@link outboundPath}, mutually exclusive with {@link path}.
   */
  inboundPath?: string;
  /** Self-written directory; the companion to {@link inboundPath}. */
  outboundPath?: string;
  /**
   * The `wss://` url of the SFTP relay in front of the server, which a
   * browser party dials to reach it unless it sets its own
   * (docs/spec/INVITATION_TOKEN.md#the-sftp-relay-url). The CLI and the
   * console connect over TCP and do not read it.
   */
  relayUrl?: string;
}

/** A file-drop locator: the shared directory both parties rendezvous in. */
export interface FileDropEndpoint {
  channel: "filedrop";
  /**
   * The inviter's shared directory, which the acceptor may remap to its own
   * mount. Exactly one of this and the split pair is present.
   */
  path?: string;
  /**
   * Peer-written directory as the inviter sees it; see
   * {@link SFTPEndpoint.inboundPath}.
   */
  inboundPath?: string;
  /** Self-written directory; the companion to {@link inboundPath}. */
  outboundPath?: string;
}

/**
 * A connection locator an invitation may include, discriminated by `channel`.
 * {@link ConnectionEndpointSchema} rejects any field outside the per-channel
 * allowlist (docs/SECURITY_DESIGN.md#invitation-contents-and-confidentiality).
 */
export type ConnectionEndpoint =
  WebRTCEndpoint | SFTPEndpoint | FileDropEndpoint;

// Fits one rejected key name, of any length the invitation admits, to one
// value's display budget.
const fittedEndpointKeyName = (name: string): string =>
  redactAndFitUnescaped(name, DEFAULT_MAX_DISPLAY_LENGTH);

// Rejects any field outside a channel's locator allowlist rather than
// stripping it, leading with the allowlist so a benign field is not called a
// credential.
const endpointKeyError: z.core.$ZodErrorMap = (issue) => {
  if (issue.code === "unrecognized_keys") {
    // Key names are partner-controlled and composed raw; the display sink
    // escapes them (CONTRIBUTING.md, Operator-facing escaping).
    return (
      "a connection endpoint may hold only a credential-free locator (channel " +
      "plus host/port/path and, on webrtc, a relay of turn and stun urls, " +
      "a websocket url with its exchange id, and a registrar url, on sftp, " +
      "its SFTP relay's wss url, or " +
      "an inbound_path/outbound_path pair for a split " +
      "file-sync directory), so that no password, private key, or host-key " +
      "fingerprint is sent in an invitation. Remove unexpected " +
      "field(s): " +
      issue.keys.map(fittedEndpointKeyName).join(", ")
    );
  }
  // undefined keeps Zod's default message for every other failure.
  return undefined;
};

// The inviter's relay: TURN and STUN urls, a WebSocket relay url with its
// exchange id, and a registrar url only. Any other key, a credential included,
// is refused rather than stripped.
const InvitationRelayLocatorSchema = relayLocatorSchema(
  (keys) =>
    "a connection endpoint's relay may hold only turn and stun url lists, " +
    "a websocket url with its exchange id, and a registrar url; " +
    "a relay credential is derived by each party from the shared secret and " +
    "is never part of an invitation. Remove unexpected field(s): " +
    keys.map(fittedEndpointKeyName).join(", "),
);

/**
 * The relay locator an inviter names in its invitation, from its own relay's
 * TURN and STUN urls and its WebSocket relay's url, with the exchange id that
 * relay holds the key under beside the url only, or `undefined` when it has
 * none. Takes urls and that id alone, so no credential can reach the result.
 */
export function relayLocatorFromOwnRelay(
  ownRelay:
    | {
        turn?: ReadonlyArray<string>;
        stun?: ReadonlyArray<string>;
        websocket?: string;
        websocketExchangeId?: string;
      }
    | undefined,
): RelayLocator | undefined {
  const turn = ownRelay?.turn ?? [];
  const stun = ownRelay?.stun ?? [];
  const websocket = ownRelay?.websocket;
  if (turn.length === 0 && stun.length === 0 && websocket === undefined)
    return undefined;
  const websocketExchangeId =
    websocket !== undefined ? ownRelay?.websocketExchangeId : undefined;
  return {
    ...(turn.length > 0 ? { turn: [...turn] } : {}),
    ...(stun.length > 0 ? { stun: [...stun] } : {}),
    ...(websocket !== undefined ? { websocket } : {}),
    ...(websocketExchangeId !== undefined ? { websocketExchangeId } : {}),
  };
}

/**
 * Upper bound on a partner-controlled endpoint `host`, webrtc and sftp alike,
 * above a 253-character FQDN. Length only, so an IPv6 literal, an internal name
 * or a punycode IDN is not refused.
 */
export const MAX_ENDPOINT_HOST_LENGTH = 256;

/**
 * Upper bound on a partner-controlled endpoint `path`, anchored to POSIX
 * `PATH_MAX`. Defense in depth beside {@link MAX_ENCODED_INVITATION_LENGTH}.
 * @internal
 */
export const MAX_ENDPOINT_PATH_LENGTH = 4096;

// No z.ZodType<T> annotation on these members: z.discriminatedUnion needs a
// concrete ZodObject. ConnectionEndpointSchema is annotated instead.
/**
 * The credential-free WebRTC locator schema, strict, so any field outside
 * `channel`/`host`/`port`/`path`/`relay` is rejected. Exported as the shape
 * `connectionFromLocator` (exchangeFile.ts) composes a webrtc connection from.
 */
export const WebRTCEndpointSchema = z.strictObject(
  {
    channel: z.literal("webrtc"),
    host: z.string().min(1).check(maxCodeUnits(MAX_ENDPOINT_HOST_LENGTH)),
    // Stricter than the connection block's webrtc server port, which admits 0.
    port: DialPortSchema.optional(),
    path: z
      .string()
      .min(1)
      .check(maxCodeUnits(MAX_ENDPOINT_PATH_LENGTH))
      .optional(),
    relay: InvitationRelayLocatorSchema.optional(),
  },
  { error: endpointKeyError },
);

const SFTPEndpointSchema = z.strictObject(
  {
    channel: z.literal("sftp"),
    host: z.string().min(1).check(maxCodeUnits(MAX_ENDPOINT_HOST_LENGTH)),
    port: DialPortSchema.optional(),
    path: z
      .string()
      .min(1)
      .check(maxCodeUnits(MAX_ENDPOINT_PATH_LENGTH))
      .optional(),
    // The inviter's split pair, which the acceptor swaps. The refines below
    // enforce both-or-neither, exclusion with `path` and distinctness;
    // connection.ts checks absoluteness on the acceptor's remapped config.
    inboundPath: z
      .string()
      .min(1)
      .check(maxCodeUnits(MAX_ENDPOINT_PATH_LENGTH))
      .optional(),
    outboundPath: z
      .string()
      .min(1)
      .check(maxCodeUnits(MAX_ENDPOINT_PATH_LENGTH))
      .optional(),
    relayUrl: sftpRelayUrlSchema("relayUrl").optional(),
    // No identity field: the acceptor configures its SSH identity in its own
    // connection block.
  },
  { error: endpointKeyError },
);

// Paths are checked non-empty, not absolute: the acceptor remaps the inviter's
// mount path, and connection.ts checks absoluteness on its final config. The
// refines below require exactly one directory form.
const FileDropEndpointSchema = z.strictObject(
  {
    channel: z.literal("filedrop"),
    path: z
      .string()
      .min(1)
      .check(maxCodeUnits(MAX_ENDPOINT_PATH_LENGTH))
      .optional(),
    inboundPath: z
      .string()
      .min(1)
      .check(maxCodeUnits(MAX_ENDPOINT_PATH_LENGTH))
      .optional(),
    outboundPath: z
      .string()
      .min(1)
      .check(maxCodeUnits(MAX_ENDPOINT_PATH_LENGTH))
      .optional(),
  },
  { error: endpointKeyError },
);

function endpointDirectories(
  endpoint: ConnectionEndpoint,
): FileSyncDirectories | undefined {
  return fileSyncDirectories(endpoint.channel, endpoint);
}

/**
 * Whether every connection built from an endpoint runs in retain mode: true for
 * a file-sync endpoint with the split pair, which {@link ConnectionConfigSchema}
 * refuses without `retain_files`. The accept path's retain seeding and the
 * consent summary both read this, whatever
 * {@link InvitationToken.inviterRetainsFiles} declares.
 */
export function endpointRequiresRetainedFiles(
  endpoint: ConnectionEndpoint | undefined,
): boolean {
  if (endpoint === undefined) return false;
  // The pair is whole or absent (the refine below), so the inbound half decides.
  return endpointDirectories(endpoint)?.inboundPath !== undefined;
}

/**
 * The refusal of a connection endpoint holding a control, text-direction or
 * zero-width character. A fixed literal: the issue `path` locates the field.
 * @internal
 */
export const ENDPOINT_TEXT_MESSAGE =
  "a connection endpoint value must not contain a control, text-direction, " +
  "or zero-width character";

/**
 * The path of each text value in `endpoint`, the relay's urls included, that
 * holds a control, text-direction or zero-width character, which
 * {@link decodeInvitation} and {@link encodeInvitation} refuse
 * (docs/spec/INVITATION_TOKEN.md#characters-an-endpoint-may-not-hold).
 */
export function endpointTextRefusalPaths(
  endpoint: ConnectionEndpoint,
): Array<Array<string>> {
  const pathsIn = (
    value: unknown,
    path: Array<string>,
  ): Array<Array<string>> =>
    typeof value === "string"
      ? holdsControlOrZeroWidthChar(value)
        ? [path]
        : []
      : typeof value === "object" && value !== null
        ? Object.entries(value).flatMap(([key, member]) =>
            pathsIn(member, [...path, key]),
          )
        : [];
  return pathsIn(endpoint, []);
}

// The directory rules of connection.ts, in this site's own order and wording
// (fileSyncDirectories.ts). Distinctness survives the acceptor's swap, so it is
// checked here at decode.
const ConnectionEndpointSchema: z.ZodType<ConnectionEndpoint> = z
  .discriminatedUnion("channel", [
    WebRTCEndpointSchema,
    SFTPEndpointSchema,
    FileDropEndpointSchema,
  ])
  .superRefine((endpoint, ctx) => {
    for (const path of endpointTextRefusalPaths(endpoint))
      ctx.addIssue({ code: "custom", path, message: ENDPOINT_TEXT_MESSAGE });
  })
  // A lone half cannot be swapped into a pair.
  .refine(
    (endpoint) => splitDirectoriesAreWhole(endpointDirectories(endpoint)),
    {
      message:
        "inbound_path and outbound_path must be set together; a split " +
        "directory endpoint needs both halves",
    },
  )
  .refine((endpoint) => splitDirectoriesDiffer(endpointDirectories(endpoint)), {
    message:
      "inbound_path and outbound_path on a connection endpoint must differ",
  })
  .refine(
    (endpoint) => directoryFormsAreExclusive(endpointDirectories(endpoint)),
    {
      message:
        "set either a single path or the inbound_path/outbound_path pair on a " +
        "connection endpoint, not both",
    },
  )
  .refine(
    (endpoint) =>
      filedropNamesDirectory(endpoint.channel, endpointDirectories(endpoint)),
    {
      message:
        "a filedrop endpoint requires a directory: set path, or both " +
        "inbound_path and outbound_path",
    },
  );

// --- Token -------------------------------------------------------------------

/**
 * The invitation token passed from inviter to acceptor out of band: linkage
 * terms, the short-lived shared secret, and an optional locator-only
 * {@link ConnectionEndpoint}. Confidential, since the secret authenticates its
 * holder (docs/SECURITY_DESIGN.md#invitation-contents-and-confidentiality).
 */
export interface InvitationToken {
  /**
   * Token format version, a decimal string. {@link encodeInvitation} writes
   * the lowest version the token's content needs, whatever this states;
   * {@link decodeInvitation} refuses one above {@link INVITATION_VERSION_POLICY}'s.
   */
  version: string;
  /** Notes about the token that no reader acts on. */
  about?: FormatInfoBlock;
  linkageTerms: LinkageTerms;
  /**
   * Short-lived setup secret, rotated to a persistent shared secret on first
   * successful exchange.
   */
  sharedSecret: string;
  /** ISO 8601 datetime after which this token is rejected at accept time. */
  expires?: string;
  /** Optional locator-only connection endpoint. */
  connectionEndpoint?: ConnectionEndpoint;
  /**
   * The inviter's declaration that its exchange runs in retain mode, shown to
   * the acceptor before it consents
   * (docs/spec/FILE_SYNC_MODES.md#retain-mode-declaration-on-the-token). The
   * CLI's accept writes `true` into the configuration it writes; no run reads
   * it, and a mismatch fails at the hello. Absence means nothing declared. The
   * schemas refuse it where the endpoint contradicts it.
   */
  inviterRetainsFiles?: boolean;
  /**
   * The fingerprint of the inviter's signing certificate, in the form
   * `signing.partner_fingerprint` takes. The acceptor pins it at accept, so
   * its first run refuses any other certificate. Absent where the inviter
   * signs with no identity it can name, and the acceptor then pins at first
   * contact (docs/spec/INVITATION_TOKEN.md#the-inviters-signing-fingerprint).
   */
  inviterSigningFingerprint?: string;
}

// Each member of a token's or terms update's `linkageTerms` that
// InvitationLinkageTermsSchema dropped, refused as one a newer Alcove wrote.
// Runs on a successful parse of `rawTerms` only.
function droppedLinkageTermsIssues(
  fileName: string,
  remedy: string,
  rawTerms: unknown,
  parsedTerms: LinkageTerms,
): Array<z.core.$ZodIssue> {
  return droppedMemberIssues(
    fileName,
    remedy,
    ["linkageTerms"],
    rawTerms,
    camelizeKeys(rawTerms, PARAMS_WIDTH_BOUND),
    parsedTerms,
  );
}

// A token's or terms update's body as the file states it, before any schema
// default, with its `linkageTerms` folded to camelCase as
// InvitationLinkageTermsSchema folds them: what the version-needed check
// reads. Runs on a successful parse of `body` only.
function statedBody(body: unknown): Record<string, unknown> {
  const fields = body as Record<string, unknown>;
  return {
    ...fields,
    linkageTerms: camelizeKeys(fields["linkageTerms"], PARAMS_WIDTH_BOUND),
  };
}

/**
 * What a token or terms update whose body parsed is still refused for, in
 * order: each member of its `linkageTerms` the parse dropped, as one a newer
 * Alcove wrote, then a field needing a version above the one `version`
 * declares. Empty where neither applies. `raw` is the body as decoded, before
 * the parse that produced `parsed`.
 *
 * @internal not a stable public API.
 */
export function parsedBodyRefusals(
  fileName: string,
  remedy: string,
  raw: unknown,
  parsed: { version: string; linkageTerms: LinkageTerms },
  policy: FormatVersionPolicy,
): Array<z.core.$ZodIssue> {
  return [
    ...droppedLinkageTermsIssues(
      fileName,
      remedy,
      (raw as Record<string, unknown>)["linkageTerms"],
      parsed.linkageTerms,
    ),
    ...formatVersionBelowNeededIssues(
      fileName,
      "version",
      statedBody(raw),
      Number(parsed.version),
      policy,
    ),
  ];
}

/**
 * The format version table of the invitation token
 * (docs/spec/INVITATION_TOKEN.md#version-policy). An older reader takes no
 * value for the absence of the SFTP relay url or the inviter's signing
 * fingerprint, so a token naming either is written at that field's version and
 * every other token at version 1. Version 4 is the `common_id` type in the
 * terms, which every earlier build refuses; a token stating it under an
 * earlier version is read too.
 */
export const INVITATION_VERSION_POLICY: FormatVersionPolicy = Object.freeze({
  current: 4,
  features: Object.freeze([
    Object.freeze({
      path: Object.freeze(["connectionEndpoint", "relayUrl"]),
      name: "connectionEndpoint.relayUrl",
      version: 2,
    }),
    Object.freeze({
      path: Object.freeze(["inviterSigningFingerprint"]),
      name: "inviterSigningFingerprint",
      version: 3,
    }),
    Object.freeze({
      path: Object.freeze([
        "linkageTerms",
        "linkageFields",
        EACH_ELEMENT,
        "type",
      ]),
      name: "linkageTerms.linkageFields[].type: common_id",
      version: 4,
      value: "common_id",
      readUnderEarlierVersions: true,
    }),
  ]),
});

const INVITATION_FILE_NAME = "The invitation";

/** What to do with an invitation a newer Alcove made. */
export const INVITATION_NEWER_REMEDY =
  "Update Alcove, then open the invitation again.";

/** The `params` of the issue {@link decodeInvitation} raises for a token on a
 * format version newer than the policy's. */
const NEWER_VERSION_PARAMS = Object.freeze({ newerFormatVersion: true });

/**
 * Whether `error` is {@link decodeInvitation}'s refusal of a token on a format
 * version newer than this build reads, whose remedy is updating Alcove
 * ({@link INVITATION_NEWER_REMEDY}) rather than asking for a new invitation.
 */
export function isNewerInvitationVersionError(
  error: unknown,
): error is z.ZodError {
  if (!(error instanceof z.ZodError) || error.issues.length !== 1) return false;
  const [issue] = error.issues;
  return (
    issue?.code === "custom" &&
    issue.params?.["newerFormatVersion"] ===
      NEWER_VERSION_PARAMS.newerFormatVersion
  );
}

// Strict: a member outside this shape is one a newer Alcove wrote, and is
// refused by name rather than dropped. `about` is the one block skipped.
const InvitationTokenBodySchema = z.strictObject(
  {
    version: z.string().regex(FORMAT_VERSION_TEXT),
    about: FormatInfoBlockSchema.optional(),
    // Camelizes transform.params before validating (InvitationLinkageTermsSchema).
    linkageTerms: InvitationLinkageTermsSchema,
    sharedSecret: z
      .string()
      .regex(
        SHARED_SECRET_REGEX,
        "invitation sharedSecret must be a base64url-encoded 32-byte value " +
          "(43 base64url characters; final character must be in " +
          "[AEIMQUYcgkosw048])",
      ),
    expires: z.iso.datetime().optional(),
    connectionEndpoint: ConnectionEndpointSchema.optional(),
    // No default: absence means nothing declared.
    inviterRetainsFiles: z.boolean().optional(),
    inviterSigningFingerprint: z
      .string()
      .regex(
        FINGERPRINT_REGEX,
        "invitation inviterSigningFingerprint must be an unpadded base64url " +
          "SHA-256 digest (43 characters)",
      )
      .optional(),
  },
  {
    error: newerFormatMemberErrorMap(
      INVITATION_FILE_NAME,
      INVITATION_NEWER_REMEDY,
    ),
  },
);

const InvitationTokenSchema: z.ZodType<InvitationToken> =
  InvitationTokenBodySchema
    // A webrtc endpoint has no retain mode, so a retain declaration beside it
    // states a mode no run could be in. A token with no endpoint is
    // unconstrained.
    .refine(
      (token) =>
        token.connectionEndpoint?.channel !== "webrtc" ||
        token.inviterRetainsFiles !== true,
      {
        message:
          "inviterRetainsFiles is not valid for a webrtc connection endpoint; " +
          "retain mode is a file-sync setting the webrtc channel does not have",
        path: ["inviterRetainsFiles"],
      },
    )
    // A split endpoint requires retain mode (endpointRequiresRetainedFiles), so
    // an explicit `false` beside it is refused the same way. An omitted field
    // declares nothing.
    .refine(
      (token) =>
        !endpointRequiresRetainedFiles(token.connectionEndpoint) ||
        token.inviterRetainsFiles !== false,
      {
        message:
          "inviterRetainsFiles cannot be false for a connection endpoint with " +
          "the inbound_path/outbound_path pair; a split directory " +
          "requires retain mode of every connection built from it",
        path: ["inviterRetainsFiles"],
      },
    );

/**
 * {@link InvitationTokenSchema} plus a rule binding a mint only: a split
 * endpoint must declare `inviterRetainsFiles: true`, so an artifact composed
 * from the declaration states the retention. Decode still accepts an omitted
 * declaration, since every read path derives retention from the endpoint's
 * shape.
 */
const MintedInvitationTokenSchema: z.ZodType<InvitationToken> =
  InvitationTokenSchema.refine(
    (token) =>
      !endpointRequiresRetainedFiles(token.connectionEndpoint) ||
      token.inviterRetainsFiles === true,
    {
      message:
        "inviterRetainsFiles must be true on an invitation whose connection " +
        "endpoint has the inbound_path/outbound_path pair, because a split " +
        "directory keeps every exchange file",
      path: ["inviterRetainsFiles"],
    },
  );

// --- Lifetime policy ---------------------------------------------------------

/**
 * The web app's accept route: `<app origin>` + this path + `#` + the encoded
 * invitation. The token is in the fragment, so it never reaches the server.
 */
export const INVITATION_ACCEPT_ROUTE_PATH = "/accept";

/**
 * Default invitation lifetime in seconds: one hour
 * (docs/SECURITY_DESIGN.md#recurring-exchange-authentication). Both inviters
 * read this value.
 */
export const INVITATION_LIFETIME_SECONDS = 60 * 60;

/**
 * Upper bound on an invitation lifetime in seconds: one year. Each inviter
 * refuses an over-ceiling lifetime before minting; {@link encodeInvitation}
 * checks only that `expires` is in the future.
 */
export const MAX_INVITATION_LIFETIME_SECONDS = 365 * 24 * 60 * 60;

/**
 * Refuse an invitation lifetime that is not a finite, positive number of
 * seconds within {@link MAX_INVITATION_LIFETIME_SECONDS}. An inviter calls it
 * before anything is minted; {@link invitationExpires} applies it again at the
 * mint.
 *
 * @throws {RangeError} naming which bound `lifetimeSeconds` breaks.
 */
export function assertInvitationLifetimeSeconds(lifetimeSeconds: number): void {
  if (!Number.isFinite(lifetimeSeconds) || lifetimeSeconds <= 0)
    throw new RangeError(
      "invitation lifetimeSeconds must be a finite, positive number of seconds",
    );
  if (lifetimeSeconds > MAX_INVITATION_LIFETIME_SECONDS)
    throw new RangeError(
      "invitation lifetimeSeconds must not exceed " +
        `${MAX_INVITATION_LIFETIME_SECONDS} seconds (one year)`,
    );
}

/**
 * An invitation's `expires`: `now` plus `lifetimeSeconds`, as an ISO 8601 UTC
 * instant. The caller passes the moment the shared secret is minted, so the
 * lifetime runs from when the secret exists.
 *
 * @throws {RangeError} if `lifetimeSeconds` fails
 *   {@link assertInvitationLifetimeSeconds}.
 */
export function invitationExpires(
  lifetimeSeconds: number,
  now: number,
): string {
  assertInvitationLifetimeSeconds(lifetimeSeconds);
  return new Date(now + lifetimeSeconds * 1000).toISOString();
}

// --- Encode / Decode ---------------------------------------------------------

// 4 bytes always encodes to exactly 6 unpadded base64url characters (3 bytes ->
// 4 chars, 1 byte -> 2 chars)
const CHECKSUM_CHARS = 6;

/**
 * Upper bound on an encoded invitation, checked by {@link decodeInvitation}
 * before any other work. The checksum is no barrier to a crafted payload, so
 * this cap bounds every untrusted field at decode; the per-field bounds are
 * defense in depth. {@link encodeInvitation} applies the same cap.
 */
export const MAX_ENCODED_INVITATION_LENGTH = 64 * 1024;

/**
 * Bound on a raw pasted invitation, checked before
 * {@link stripInvitationWhitespace} does any work: twice the encoded bound
 * leaves room for hard-wrap whitespace.
 */
export const MAX_RAW_INVITATION_LENGTH = 2 * MAX_ENCODED_INVITATION_LENGTH;

/**
 * Serialize an {@link InvitationToken} as base64url plus a 4-byte truncated
 * SHA-256 checksum, which detects transcription errors only. Every Alcove
 * invitation is emitted here, validated against the stricter
 * {@link MintedInvitationTokenSchema}, at the lowest format version its
 * content needs: a field holding the value an older reader assumes for its
 * absence is left out, and `version` states the version the rest needs.
 *
 * @param policy the token's version table; this build's by default.
 * @throws {UsageError} if `expires` is not in the future, or the encoded token
 *   exceeds {@link MAX_ENCODED_INVITATION_LENGTH} (a long exclude list can).
 * @throws {ZodError} if the token fails {@link MintedInvitationTokenSchema}.
 * @throws {NestingDepthExceededError|NodeCountExceededError} from the
 *   camelCase pre-pass, reachable only through a type-bypassed `token`.
 */
export async function encodeInvitation(
  token: InvitationToken,
  policy: FormatVersionPolicy = INVITATION_VERSION_POLICY,
): Promise<string> {
  // Only the schema's own members are serialized, so a type-bypassed extra
  // field never reaches the wire.
  const lowest = withoutOldDefaults(
    Object.fromEntries(
      Object.entries(token).filter(([name]) =>
        Object.hasOwn(InvitationTokenBodySchema.shape, name),
      ),
    ),
    policy,
  );
  const validated = MintedInvitationTokenSchema.parse({
    ...lowest,
    version: String(formatVersionNeeded(lowest, policy).version),
  });
  if (
    validated.expires !== undefined &&
    new Date(validated.expires) <= new Date()
  ) {
    throw new UsageError("invitation expires must be in the future");
  }
  const bytes = new TextEncoder().encode(JSON.stringify(validated));
  const body = toBase64Url(bytes);
  const hashBuf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const checksum = toBase64Url(new Uint8Array(hashBuf).slice(0, 4));
  const encoded = body + checksum;
  // In-bounds fields can still exceed the decode cap in aggregate; refuse on
  // the inviter's side rather than at the partner's decode.
  if (encoded.length > MAX_ENCODED_INVITATION_LENGTH) {
    throw new UsageError(
      `the invitation is ${encoded.length} characters encoded, over the ` +
        `maximum of ${MAX_ENCODED_INVITATION_LENGTH}, so the partner could ` +
        "not read it; shorten the linkage terms, for example the exclude " +
        "list of a linkage field, and create the invitation again",
    );
  }
  return encoded;
}

/**
 * Remove every ECMAScript `\s` character, interior included, from a pasted
 * invitation, so a token wrapped by an email or chat client decodes. The full
 * class matches what `String.prototype.trim` strips ahead of it. An input over
 * {@link MAX_RAW_INVITATION_LENGTH} is returned unchanged, for the decode
 * boundary to refuse. Never throws.
 */
export function stripInvitationWhitespace(input: string): string {
  if (input.length > MAX_RAW_INVITATION_LENGTH) {
    return input;
  }
  return input.replace(/\s+/g, "");
}

/**
 * Why {@link readInvitationText} found no invitation in a text: it is blank
 * (`empty`), longer than {@link MAX_RAW_INVITATION_LENGTH} (`tooLong`), holds
 * no accept link and is not a bare invitation standing alone (`noLink`),
 * holds an accept link with nothing after its `#` (`cutOffLink`), or holds two
 * different accept links (`differentLinks`).
 */
export type InvitationTextRefusal =
  "empty" | "tooLong" | "noLink" | "cutOffLink" | "differentLinks";

/**
 * What {@link readInvitationText} found: the `invitation`, with
 * `linkOrigin`, the text of the link before its `/accept#`, where it was read
 * from an accept link; or the `refusal`.
 */
export type InvitationTextReading =
  | { kind: "invitation"; invitation: string; linkOrigin?: string }
  | { kind: "refused"; refusal: InvitationTextRefusal };

// `/accept`, with the whitespace a hard wrap can leave between its characters.
// What follows it is an optional query and the `#`, found by `markerEnd`.
const ACCEPT_ROUTE = new RegExp(
  [...INVITATION_ACCEPT_ROUTE_PATH].join("\\s*"),
  "g",
);
const QUERY_START = /\s*\?/y;
const HASH_AFTER_WHITESPACE = /\s*#/y;
const QUERY_STOP = /[\s#]/g;
const BARE_INVITATION = /^[A-Za-z0-9_-]+$/;
const INVITATION_RUN_OR_WHITESPACE = /([A-Za-z0-9_-]+)|(\s+)/y;
const LINE_BREAK = /\r\n|[\n\r\u2028\u2029]/g;
const LINK_SCHEME = /https?:\/\//gi;
const NOT_WHITESPACE = /\S/;

// Where the run of query characters (any but whitespace and `#`) that
// `from` falls in ends, and what follows it. Markers are tried in text order,
// so the runs scanned are disjoint and a run shared by many markers is
// scanned once: the work stays in proportion to the text's length.
type QueryRun = { from: number; stop: number; markerEnd: number };

function queryRunMarkerEnd(text: string, from: number, run: QueryRun): number {
  if (from < run.from || from > run.stop) {
    QUERY_STOP.lastIndex = from;
    run.from = from;
    run.stop = QUERY_STOP.exec(text)?.index ?? text.length;
    HASH_AFTER_WHITESPACE.lastIndex = run.stop;
    run.markerEnd = HASH_AFTER_WHITESPACE.test(text)
      ? HASH_AFTER_WHITESPACE.lastIndex
      : -1;
  }
  return run.markerEnd;
}

// The index just past the `#` of the marker whose `/accept` ends at
// `routeEnd`, or -1 where no `#` follows it. A query between them is a `?`
// and any run of characters but whitespace and `#`. The query holds no
// whitespace, so a wrapped query is a link changed in transit.
function markerEnd(text: string, routeEnd: number, run: QueryRun): number {
  QUERY_START.lastIndex = routeEnd;
  if (QUERY_START.test(text))
    return queryRunMarkerEnd(text, QUERY_START.lastIndex, run);
  HASH_AFTER_WHITESPACE.lastIndex = routeEnd;
  return HASH_AFTER_WHITESPACE.test(text)
    ? HASH_AFTER_WHITESPACE.lastIndex
    : -1;
}

// The invitation after an accept link's marker at `start`: its characters up
// to the first blank line or character an invitation cannot hold, with the
// whitespace between them removed. `end` is where the reading stopped.
function invitationAfterMarker(
  text: string,
  start: number,
): { invitation: string; end: number } {
  const parts: Array<string> = [];
  INVITATION_RUN_OR_WHITESPACE.lastIndex = start;
  let end = start;
  for (
    let match = INVITATION_RUN_OR_WHITESPACE.exec(text);
    match !== null;
    match = INVITATION_RUN_OR_WHITESPACE.exec(text)
  ) {
    const [whole, run, whitespace] = match;
    if ((whitespace?.match(LINE_BREAK)?.length ?? 0) >= 2) break;
    if (run !== undefined) parts.push(run);
    end += whole.length;
  }
  return { invitation: parts.join(""), end };
}

// The text of the link before the marker at `marker`: the characters back to
// the nearest whitespace or `floor`, from their last `http://` or `https://`.
function linkOriginBefore(text: string, marker: number, floor: number): string {
  let start = marker;
  while (start > floor && NOT_WHITESPACE.test(text[start - 1] ?? "")) start--;
  const run = text.slice(start, marker);
  const schemes = [...run.matchAll(LINK_SCHEME)];
  return run.slice(schemes.at(-1)?.index ?? 0);
}

/**
 * Read the invitation in `text`, a paste or a file's contents. An accept link
 * is found by its `/accept#` anywhere in the text, with a query of any length
 * allowed between the `/accept` and the `#` and ignored, and its invitation is
 * the invitation characters after that, up to the first blank line or the
 * first character an invitation cannot hold; the whitespace a hard wrap
 * leaves in the marker or the invitation is ignored. The same link appearing
 * more than once is read once. A text with no link is read as a bare
 * invitation only when nothing but the invitation and whitespace is in it.
 * Nothing is decoded. Never throws.
 */
export function readInvitationText(text: string): InvitationTextReading {
  if (text.length > MAX_RAW_INVITATION_LENGTH)
    return { kind: "refused", refusal: "tooLong" };
  const links = new Map<string, { invitation: string; linkOrigin: string }>();
  let floor = 0;
  const run: QueryRun = { from: 0, stop: -1, markerEnd: -1 };
  ACCEPT_ROUTE.lastIndex = 0;
  for (
    let route = ACCEPT_ROUTE.exec(text);
    route !== null;
    route = ACCEPT_ROUTE.exec(text)
  ) {
    const start = markerEnd(text, route.index + route[0].length, run);
    if (start < 0) continue;
    const linkOrigin = linkOriginBefore(text, route.index, floor);
    const { invitation, end } = invitationAfterMarker(text, start);
    links.set(`${linkOrigin}#${invitation}`, { invitation, linkOrigin });
    floor = ACCEPT_ROUTE.lastIndex = end;
  }
  if (links.size > 1) return { kind: "refused", refusal: "differentLinks" };
  const [link] = links.values();
  if (link !== undefined)
    return link.invitation === ""
      ? { kind: "refused", refusal: "cutOffLink" }
      : { kind: "invitation", ...link };
  const bare = text.replace(/\s+/g, "");
  if (bare === "") return { kind: "refused", refusal: "empty" };
  return BARE_INVITATION.test(bare)
    ? { kind: "invitation", invitation: bare }
    : { kind: "refused", refusal: "noLink" };
}

/**
 * Why {@link decodeInvitation} could not read a string before schema
 * validation: a transcription fault (`tooShort`, `notBase64Url`,
 * `checksumMismatch`), or an intact string this build does not read (`tooLong`,
 * `notJson`).
 */
export type InvitationDecodeFailure =
  "tooLong" | "tooShort" | "notBase64Url" | "checksumMismatch" | "notJson";

/**
 * The error {@link decodeInvitation} throws for an {@link InvitationDecodeFailure},
 * so a surface can choose its remedy from `failure` rather than the message text.
 */
export class InvitationDecodeError extends Error {
  readonly failure: InvitationDecodeFailure;
  constructor(failure: InvitationDecodeFailure, message: string) {
    super(message);
    this.name = "InvitationDecodeError";
    this.failure = failure;
  }
}

const TRANSCRIPTION_FAILURES: ReadonlySet<InvitationDecodeFailure> = new Set([
  "tooShort",
  "notBase64Url",
  "checksumMismatch",
]);

/**
 * Whether `error` is {@link decodeInvitation}'s refusal of a string cut or
 * changed in transit (`tooShort`, `notBase64Url`, `checksumMismatch`), which
 * a fresh copy of the same invitation may decode.
 */
export function isInvitationTranscriptionFault(
  error: unknown,
): error is InvitationDecodeError {
  return (
    error instanceof InvitationDecodeError &&
    TRANSCRIPTION_FAILURES.has(error.failure)
  );
}

/**
 * Decode an invitation from {@link encodeInvitation}, verifying the checksum
 * and the schema. Does not check expiry ({@link isInvitationExpired}).
 *
 * A token a newer Alcove made is refused naming what this build does not
 * read: a `version` above the policy's, or a member outside the schema
 * anywhere but the `about` block, which is skipped.
 *
 * @param policy the token's version table; this build's by default.
 * @throws {InvitationDecodeError} if the string is too long (checked first),
 *   too short, not base64url, fails the checksum, or is not JSON.
 * @throws {ZodError} on schema validation failure, a newer version or
 *   member, or a version below what the token's fields need.
 * @throws {NestingDepthExceededError|NodeCountExceededError} from the
 *   camelCase pre-pass; both are `UsageError` subclasses.
 * @throws {KeyFoldCollisionError} if two keys of one object fold to one name.
 */
export async function decodeInvitation(
  encoded: string,
  policy: FormatVersionPolicy = INVITATION_VERSION_POLICY,
): Promise<InvitationToken> {
  return decodeInvitationUnder(InvitationTokenSchema, encoded, policy);
}

async function decodeInvitationUnder(
  schema: z.ZodType<InvitationToken>,
  encoded: string,
  policy: FormatVersionPolicy,
): Promise<InvitationToken> {
  // The checksum gates nothing, so this cap is the size bound.
  if (encoded.length > MAX_ENCODED_INVITATION_LENGTH) {
    throw new InvitationDecodeError(
      "tooLong",
      "the invitation exceeds the maximum length of " +
        `${MAX_ENCODED_INVITATION_LENGTH} characters`,
    );
  }
  if (encoded.length <= CHECKSUM_CHARS) {
    throw new InvitationDecodeError("tooShort", "the invitation is too short");
  }
  const body = encoded.slice(0, -CHECKSUM_CHARS);
  const receivedChecksum = encoded.slice(-CHECKSUM_CHARS);

  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(body);
  } catch {
    // A fixed message, so nothing derived from the partner's body reaches a
    // display.
    throw new InvitationDecodeError(
      "notBase64Url",
      "the invitation contains characters an invitation cannot hold",
    );
  }
  const hashBuf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const expectedChecksum = toBase64Url(new Uint8Array(hashBuf).slice(0, 4));

  if (receivedChecksum !== expectedChecksum) {
    throw new InvitationDecodeError(
      "checksumMismatch",
      "invitation checksum mismatch",
    );
  }

  let raw: unknown;
  try {
    // Bounds the structure before parsing and fatal-decodes the UTF-8.
    raw = parseBoundedJson(bytes);
  } catch {
    throw new InvitationDecodeError(
      "notJson",
      "invitation payload is not valid JSON",
    );
  }
  // The token's version is a string; a number is left to the schema refusal.
  const stated =
    typeof raw === "object" && raw !== null
      ? (raw as Record<string, unknown>)["version"]
      : undefined;
  const declared =
    typeof stated === "string" ? declaredFormatVersion(stated) : undefined;
  if (declared !== undefined && declared > policy.current)
    throw new z.ZodError([
      {
        code: "custom",
        path: ["version"],
        params: NEWER_VERSION_PARAMS,
        message: newerFormatVersionMessage(
          INVITATION_FILE_NAME,
          declared,
          policy.current,
          INVITATION_NEWER_REMEDY,
        ),
      },
    ]);
  const token = schema.parse(raw);
  const refused = parsedBodyRefusals(
    INVITATION_FILE_NAME,
    INVITATION_NEWER_REMEDY,
    raw,
    token,
    policy,
  );
  if (refused.length > 0) throw new z.ZodError(refused);
  return token;
}

/**
 * The verdict for an instant {@link hasExpiryInstantPassed} cannot read. The
 * safe direction depends on what the bound governs, so the caller states it.
 */
type UnparseableExpiryVerdict = "fail-closed" | "fail-open";

/**
 * Whether `expires` is present and at or before `now`; a bound equal to `now`
 * has passed. The comparison every acceptor and managed-exchange screen uses.
 * `onUnparseable` has no default, since `NaN <= x` is false: the call site
 * decides, for an unreadable `now` as well.
 */
export function hasExpiryInstantPassed(
  expires: string | undefined,
  now: Date,
  { onUnparseable }: { onUnparseable: UnparseableExpiryVerdict },
): boolean {
  if (expires === undefined) return false;
  const expiresMs = new Date(expires).getTime();
  const nowMs = now.getTime();
  if (Number.isNaN(expiresMs) || Number.isNaN(nowMs))
    return onUnparseable === "fail-closed";
  return expiresMs <= nowMs;
}

/**
 * Whether an invitation is rejected on expiry at `now`, failing closed: an
 * `expires` equal to `now` or unparseable is expired. Decode already refuses a
 * non-ISO `expires`; this does not rely on it. Shared by the CLI and web
 * acceptors.
 */
export function isInvitationExpired(
  expires: string | undefined,
  now: Date = new Date(),
): boolean {
  return hasExpiryInstantPassed(expires, now, { onUnparseable: "fail-closed" });
}

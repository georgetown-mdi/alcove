import { z } from "zod";
import { safeParseCamelized } from "@alcove/document-schema/safeParseCamelized";
import { randomBytes, toBase64Url } from "@alcove/crypto-primitives/crypto";
import {
  directoryFormsAreExclusive,
  fileSyncDirectories,
  filedropNamesDirectory,
  namesSplitDirectories,
  splitDirectoriesAreWhole,
  splitDirectoriesDiffer,
  type FileSyncDirectories,
} from "./fileSyncDirectories.ts";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import { boundedArray } from "@alcove/document-schema/boundedArray";
import { MAX_TIMER_MS } from "./promise.ts";
import { TURN_PROVIDERS } from "./turnProviders.ts";
import { DialPortSchema } from "./dialPort.ts";
import { SftpPortSchema } from "./sftpUrl.ts";
import { sftpRelayUrlSchema } from "./sftpRelayUrl.ts";
import {
  fixedPeerId,
  parsePeerIdTemplate,
  peerIdTemplateBytes,
} from "./peerIdTemplate.ts";
import { isRelayRegistrarExchangeId } from "@alcove/relay-protocol/relayRegistrarProof";

// --- HTTP service authentication ---------------------------------------------

/**
 * Authentication credentials for an HTTP service (`server.provision`).
 * Exactly one method may be specified; `username` and `password` must appear
 * together.
 */
export interface HttpAuth {
  /** Bearer token; @-file recommended. */
  bearer?: string;
  /** Username for HTTP Basic authentication. */
  username?: string;
  /** Password for HTTP Basic authentication; @-file recommended. */
  password?: string;
}

const HttpAuthSchema: z.ZodType<HttpAuth> = z
  .object({
    bearer: z.string().optional(),
    username: z.string().optional(),
    password: z.string().optional(),
  })
  .refine((a) => (a.username !== undefined) === (a.password !== undefined), {
    message: "username and password must appear together",
  })
  .refine(
    (a) => [a.bearer, a.username].filter((v) => v !== undefined).length <= 1,
    { message: "at most one authentication method may be specified" },
  );

// --- Server provisioning -----------------------------------------------------

/**
 * An HTTPS endpoint that wakes the primary server before a run connects to it.
 * Strict, unlike the sibling server fields: it holds a credential and sends a
 * request before connecting, so a misspelled key is refused rather than read as
 * absent. See docs/EXCHANGE_REFERENCE.md, "On-demand server provisioning".
 */
export interface ServerProvision {
  /**
   * `start` (the default) wakes a server at the fixed address `server` states,
   * on every `alcove exchange`; `create` has `alcove invite` make a new server
   * and write the address the endpoint returns into `server`.
   */
  mode?: ServerProvisionMode;
  /** Hostname of the provisioning API. */
  host: string;
  /** Defaults to 443 when unset. */
  port?: number;
  /** Request path; defaults to `/`. */
  path?: string;
  auth?: HttpAuth;
}

/** The values `server.provision.mode` takes. */
export const SERVER_PROVISION_MODES = ["start", "create"] as const;

/** How a `server.provision` endpoint is used; see {@link ServerProvision.mode}. */
export type ServerProvisionMode = (typeof SERVER_PROVISION_MODES)[number];

const ServerProvisionSchema: z.ZodType<ServerProvision> = z.strictObject({
  mode: z
    .enum(SERVER_PROVISION_MODES, {
      error: (issue) =>
        `unknown mode ${JSON.stringify(issue.input)}; use start (wake a ` +
        "server at a fixed address) or create (make a new server when " +
        "inviting)",
    })
    .optional(),
  host: z.string().min(1),
  port: DialPortSchema.optional(),
  path: z.string().optional(),
  auth: HttpAuthSchema.optional(),
});

/**
 * A server block as a configuration may state it: `host` may be left out when
 * a create-mode `provision` block will supply it at `alcove invite`.
 */
export type ServerAwaitingAddress<S extends { host: string }> = Omit<
  S,
  "host"
> & { host?: string };

function statesCreateModeProvision(server: object): boolean {
  const provision: unknown = (server as { provision?: unknown }).provision;
  return (
    typeof provision === "object" &&
    provision !== null &&
    (provision as { mode?: unknown }).mode === "create"
  );
}

/**
 * The `host` requirement of a server block, applied as a check so that a
 * create-mode block may leave `host` out; any other block missing it gets the
 * issue a required field raises. Runs beside the fields' own issues, as a
 * missing required field's does, and stops the block's later checks.
 */
function serverHostRequirement<S extends { host?: string }>(
  server: S,
  ctx: z.core.$RefinementCtx<S>,
): void {
  if (server.host !== undefined || statesCreateModeProvision(server)) return;
  ctx.addIssue({
    code: "invalid_type",
    expected: "string",
    input: undefined,
    path: ["host"],
    continue: false,
  });
}

const SERVER_HOST_REQUIREMENT_WHEN = {
  when: (payload: z.core.ParsePayload) =>
    typeof payload.value === "object" &&
    payload.value !== null &&
    !Array.isArray(payload.value),
};

// --- Servers -----------------------------------------------------------------

/** PeerJS peer-coordination server for a WebRTC exchange. */
interface WebRTCServer {
  host: string;
  port?: number;
  /** URL path for WebRTC signaling. */
  path?: string;
  username?: string;
  /** PeerJS API key for private servers; omit for public PeerJS servers. */
  key?: string;
  /**
   * Whether the signaling socket uses TLS (`wss:`) rather than plain `ws:`.
   * Defaults to `true` when unset. Signaling sends the derived rendezvous ids
   * and both parties' candidate addresses, so set this to `false` only for a
   * broker reached with no network in between (a loopback or test broker),
   * never by leaving it unset. A browser peer has no equivalent field: it takes
   * the scheme from the page it was served over.
   */
  secure?: boolean;
  provision?: ServerProvision;
}

const WebRTCServerSchema: z.ZodType<ServerAwaitingAddress<WebRTCServer>> = z
  .object({
    host: z.string().min(1).optional(),
    port: z.int().min(0).max(65535).optional(),
    path: z.string().optional(),
    username: z.string().optional(),
    key: z.string().optional(),
    secure: z.boolean().optional(),
    provision: ServerProvisionSchema.optional(),
  })
  .superRefine(serverHostRequirement, SERVER_HOST_REQUIREMENT_WHEN);

/**
 * Regex matching a valid SSH host-key fingerprint in OpenSSH SHA256 format: the
 * `SHA256:` prefix followed by 43 unpadded standard base64 characters (alphabet
 * `[A-Za-z0-9+/]`, not base64url `[A-Za-z0-9_-]`). The final character encodes
 * the last 4 of 256 data bits plus 2 zero padding bits, so it is limited to a
 * 16-value set. A bare base64url value -- the shape of a signing
 * `partner_fingerprint` -- is detected separately to name the confusion.
 */
export const HOST_KEY_FINGERPRINT_REGEX =
  /^SHA256:[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]$/;

/**
 * SFTP host for an SFTP exchange. At most one primary authentication method
 * (`password` or `privateKey`) may be specified. `privateKeyPassphrase` is a
 * companion to `privateKey` and is invalid without it.
 */
interface SFTPServer {
  host: string;
  port?: number;
  /** Remote working directory (shared mode). */
  path?: string;
  /**
   * Inbound (peer-written) remote directory for a split-directory exchange:
   * this party reads the peer's files here and writes its own to
   * {@link outboundPath}. Set together with `outboundPath`; mutually exclusive
   * with `path`, and requires retain mode. Follows the same per-path rules as
   * `path` (absolute, relative, or unset are all permitted for SFTP), except
   * that both halves of the pair must be set.
   */
  inboundPath?: string;
  /**
   * Outbound (self-written) remote directory for a split-directory exchange;
   * the companion to {@link inboundPath}. Must differ from it.
   */
  outboundPath?: string;
  username?: string;
  /** Password authentication; @-file recommended. */
  password?: string;
  /** Path to SSH private key; @-file recommended. */
  privateKey?: string;
  /**
   * Passphrase for an encrypted private key; only valid with `privateKey`.
   */
  privateKeyPassphrase?: string;
  /**
   * Answers the server's `keyboard-interactive` prompts with the configured
   * `password`, in addition to the direct `password` method. Only valid with
   * `password`; boolean, default `false`. Use for a server that accepts
   * `keyboard-interactive` but not direct `password` auth. Every prompt gets
   * the same stored password, so it cannot satisfy a multi-prompt or
   * one-time-code challenge. See docs/EXCHANGE_REFERENCE.md.
   */
  keyboardInteractive?: boolean;
  /**
   * Expected server host-key fingerprint(s), OpenSSH SHA256 format (`SHA256:<43
   * base64 chars>`): a fingerprint or non-empty list. When set, every SFTP
   * connection on the CLI `sftp` channel requires the server's key to match one
   * of them or aborts. A list supports zero-downtime rotation: stage the new
   * key alongside the old, then drop the old entry after cutover. Each entry is
   * validated to canonical form; @-file supported per entry.
   */
  hostKeyFingerprint?: string | string[];
  provision?: ServerProvision;
}

// Shape of a signing partner_fingerprint (base64url, 43 chars, no prefix) --
// detected to name the confusion when an operator pastes one into
// host_key_fingerprint instead of an OpenSSH SHA256 fingerprint.
const SIGNING_FINGERPRINT_SHAPE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

const SFTPServerSchema: z.ZodType<ServerAwaitingAddress<SFTPServer>> = z
  .object({
    host: z.string().min(1).optional(),
    port: SftpPortSchema.optional(),
    path: z.string().optional(),
    inboundPath: z.string().min(1).optional(),
    outboundPath: z.string().min(1).optional(),
    username: z.string().optional(),
    password: z.string().optional(),
    privateKey: z.string().optional(),
    privateKeyPassphrase: z.string().optional(),
    keyboardInteractive: z.boolean().optional(),
    // Kept in the schema (not stripped by z.object()) so that a config that
    // supplies either field gets a clear rejection refine below rather than
    // silent discard. The transform at the end drops both before the output
    // reaches the SFTPServer interface type.
    certificate: z.string().optional(),
    // A single fingerprint or a non-empty list (zero-downtime rotation): the
    // base type stays loose (string or string[]) so the superRefine below can
    // emit the canonical-format and signing-confusion messages per entry and
    // reject an empty list with an actionable message, rather than Zod's generic
    // union/array errors.
    hostKeyFingerprint: z.union([z.string(), z.array(z.string())]).optional(),
    knownHosts: z.string().optional(),
    provision: ServerProvisionSchema.optional(),
  })
  .superRefine(serverHostRequirement, SERVER_HOST_REQUIREMENT_WHEN)
  .refine(
    (s) =>
      [s.password, s.privateKey].filter((v) => v !== undefined).length <= 1,
    {
      message:
        "at most one primary authentication method may be specified " +
        "(password or privateKey)",
    },
  )
  .refine(
    (s) =>
      !(s.privateKeyPassphrase !== undefined && s.privateKey === undefined),
    {
      message: "privateKeyPassphrase is only valid with privateKey",
      path: ["privateKeyPassphrase"],
    },
  )
  // keyboard_interactive answers the server's prompts with `password`, so it is
  // meaningless without one. Requiring password also makes it mutually exclusive
  // with privateKey by construction (the at-most-one-primary refine above already
  // forbids password+privateKey together), so no separate key check is needed.
  .refine(
    (s) => !(s.keyboardInteractive === true && s.password === undefined),
    {
      message:
        "keyboard_interactive requires password; it answers the server's " +
        "keyboard-interactive prompts with that password and has no effect " +
        "without one",
      path: ["keyboardInteractive"],
    },
  )
  .refine((s) => s.certificate === undefined, {
    message:
      "certificate is not yet supported; remove it from the config. " +
      "SSH client-auth certificates are a planned feature and will be " +
      "accepted in a future release",
    path: ["certificate"],
  })
  .refine((s) => s.knownHosts === undefined, {
    message:
      "known_hosts is not yet implemented; use host_key_fingerprint to " +
      "pin the server's SSH host-key fingerprint instead",
    path: ["knownHosts"],
  })
  .superRefine((s, ctx) => {
    const fp = s.hostKeyFingerprint;
    if (fp === undefined) return;
    const list = Array.isArray(fp) ? fp : [fp];
    // An empty list pins no key and would refuse every connection -- a config
    // mistake better caught at parse than left as a silent no-pin posture at
    // connect time.
    if (list.length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          "host_key_fingerprint must list at least one fingerprint; an empty " +
          "list pins no key and would refuse every connection",
        path: ["hostKeyFingerprint"],
      });
      return;
    }
    list.forEach((entry, i) => {
      // Point a list entry's issue at its index so the operator can locate the
      // bad one; a scalar's issue stays on the field.
      const path: (string | number)[] = Array.isArray(fp)
        ? ["hostKeyFingerprint", i]
        : ["hostKeyFingerprint"];
      // A literal `@path` is an @-file reference resolved after parse (see
      // resolveConnectionAtSignRefs): the `@path` cannot match the SHA256:
      // format, so it is exempt here and the resolved file contents are
      // format-checked at resolution instead. The sibling @-file fields
      // (password, privateKey) have no format refine, so they pass parse the
      // same way.
      if (entry.startsWith("@")) return;
      if (SIGNING_FINGERPRINT_SHAPE.test(entry)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "host_key_fingerprint looks like a signing partner_fingerprint " +
            "(43 base64url characters, no prefix); SSH host-key fingerprints " +
            "use standard base64 (+ and / not _ and -) with a SHA256: prefix, " +
            "e.g. SHA256:abc...xyz",
          path,
        });
      } else if (!HOST_KEY_FINGERPRINT_REGEX.test(entry)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "host_key_fingerprint must be in OpenSSH SHA256 format: the " +
            "SHA256: prefix followed by 43 unpadded standard base64 characters",
          path,
        });
      }
    });
  })
  .transform(
    // Strip the detected-but-rejected fields so the output matches the
    // SFTPServer type, which does not declare them. The refines above ensure
    // neither field is set when the transform runs, since only a valid parse
    // reaches it.
    ({ certificate: _cert, knownHosts: _kh, ...rest }) => rest,
  );

// --- Authentication ----------------------------------------------------------

/**
 * Regex that a shared secret must match: 43 base64url characters encoding exactly
 * 32 bytes. The final character encodes 4 data bits and 2 zero padding bits
 * (256 bits / 6 = 42 full characters + 4 remaining data bits), constraining it
 * to the 16-character set `[AEIMQUYcgkosw048]`.
 */
export const SHARED_SECRET_REGEX = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/**
 * Generates a fresh shared secret: 32 cryptographically random bytes
 * (`crypto.getRandomValues`) encoded as base64url, matching
 * {@link SHARED_SECRET_REGEX}. The single definition of secret generation,
 * shared by the CLI and web inviters. It is the 256-bit short-lived setup
 * secret the P-256 key exchange consumes, and in the web flow the seed for
 * the derived peer id, rotated to a persistent secret at the first terms
 * exchange.
 */
export function generateSharedSecret(): string {
  return toBase64Url(randomBytes(32));
}

const sharedSecretSchema = z
  .string()
  .regex(
    SHARED_SECRET_REGEX,
    "sharedSecret must be a base64url-encoded 32-byte value (43 base64url " +
      "characters; final character must be in [AEIMQUYcgkosw048])",
  )
  .optional();

/**
 * Shared secret for mutual authentication via the P-256 key exchange, stored
 * with expiration in `.alcove.key`, injected at runtime -- never in
 * `alcove.yaml` (the top-level `authentication` block on
 * {@link ExchangeSpec}). `sharedSecret` is optional: a config parsed alone may
 * lack one. Before calling {@link authenticateConnection}, populate it with a
 * value matching {@link SHARED_SECRET_REGEX} -- enforced there at runtime, not
 * by this type.
 */
export interface Authentication {
  /**
   * Shared secret; loaded from `.alcove.key` at runtime and injected into the
   * `authentication` block, never written to `alcove.yaml`. Must be a
   * base64url-encoded 32-byte value (43 characters from `[A-Za-z0-9_-]`, final
   * character in `[AEIMQUYcgkosw048]`). Invitation secrets and persistent
   * (rotation) secrets share this format, differing only in the accompanying
   * {@link expires}.
   */
  sharedSecret?: string;
  /**
   * Expiration for this token (ISO 8601 datetime), or absent for a persistent
   * token with no maximum age. The exchange aborts before the key exchange, and
   * again after it (catching a lapse during the round-trip), once the current
   * time passes this value. Written by two sources -- an invitation's bounded
   * lifetime (default 1 hour) or a {@link tokenMaxAgeDays} stamp on a rotated
   * token -- which the parse does not distinguish: both mean the same expiry and
   * recover the same way (re-invite).
   */
  expires?: string;
  /**
   * Operator policy: maximum age, in days, to stamp onto a rotated token. A
   * successful exchange records `expires` = rotation time + `tokenMaxAgeDays`
   * days into `.alcove.key`, so a dormant partnership cannot hold a valid
   * token indefinitely; omitted means no expiry (the default). Unlike
   * `sharedSecret`/`expires`, this is operator-authored in `alcove.yaml`. A
   * positive integer bounded by {@link MAX_TOKEN_MAX_AGE_DAYS}, computed at
   * rotation time (in the CLI), not at parse time.
   */
  tokenMaxAgeDays?: number;
}

/**
 * Upper bound on {@link Authentication.tokenMaxAgeDays} (~100 years). Not a
 * policy statement -- realistic max-age is far smaller (the sibling invitation
 * lifetime caps at 1 year) -- but a sanity ceiling: it keeps `now +
 * tokenMaxAgeDays` days within the representable `Date` range (a 4-digit ISO
 * year), so an overflowing value cannot reach the rotation write path and throw
 * there, after the partner has already completed the handshake.
 */
export const MAX_TOKEN_MAX_AGE_DAYS = 36500;

/** The canonical `tokenMaxAgeDays` validator (a positive integer bounded by
 * {@link MAX_TOKEN_MAX_AGE_DAYS}), shared by the managed record, its
 * export/import artifact, and the console's job intent so none re-declares a
 * laxer copy. */
export const tokenMaxAgeDaysSchema = z
  .int()
  .positive()
  .max(MAX_TOKEN_MAX_AGE_DAYS);

/**
 * Schema for the top-level `authentication` block, embedded by
 * {@link ExchangeSpecSchema} as a sibling of `signing`. The injected fields
 * (`sharedSecret`/`expires`) come from `.alcove.key` and are warn-and-stripped
 * if set in YAML by the CLI loader, which strips them before this schema runs.
 * `strictObject`, unlike the sibling spec blocks: a misspelled
 * `tokenMaxAgeDays` -- a security control -- must reject at parse, not silently
 * drop and disable itself.
 */
export const AuthenticationSchema: z.ZodType<Authentication> = z.strictObject({
  sharedSecret: sharedSecretSchema,
  expires: z.iso.datetime().optional(),
  tokenMaxAgeDays: tokenMaxAgeDaysSchema.optional(),
});

// --- TURN and ICE (WebRTC only) ----------------------------------------------

/**
 * A TURN server used when a direct peer-to-peer connection cannot be
 * established. `username` and `credential` are set together or both left
 * out: an entry with neither is presented a credential minted from the
 * exchange's current shared secret on each run (docs/spec/RELAY_CREDENTIALS.md, "Relay
 * credential derivation").
 */
interface TurnServer {
  /**
   * TURN server URI: `turn:` or `turns:` followed by a host, with `transport`
   * either unset or `tcp`, and `udp` permitted on a `turn:` url.
   */
  url: string;
  username?: string;
  /** TURN credential; @-file recommended. */
  credential?: string;
  /**
   * `password` (default) | `hmac-sha1` for time-limited shared-secret
   * credentials. Describes a static `credential`, so it requires one.
   */
  credentialType?: "password" | "hmac-sha1";
}

/**
 * A `turn` entry whose servers and credential each run mints from a relay
 * provider's API under the operator's own account
 * (docs/spec/RELAY_CREDENTIALS.md, "Provider-minted credentials"). It names
 * no url, username or credential: those come from the provider's answer.
 */
export interface TurnProviderEntry {
  provider: (typeof TURN_PROVIDERS)[number];
  /** The provider's TURN key id, named in the minting request's path. */
  keyId: string;
  /** The TURN key's API token, sent as the minting request's bearer; @-file. */
  apiToken: string;
}

/** One `connection.turn` entry: a TURN server, or a provider to mint one from. */
export type TurnEntry = TurnServer | TurnProviderEntry;

/** Whether a `turn` entry names a provider rather than a server. */
export function isTurnProviderEntry(
  entry: TurnEntry,
): entry is TurnProviderEntry {
  return "provider" in entry && entry.provider !== undefined;
}

/** The `turn` entries that name a TURN server, in their listed order. */
export function turnServerEntries(
  turn: ReadonlyArray<TurnEntry> | undefined,
): TurnServer[] {
  return (turn ?? []).filter(
    (entry): entry is TurnServer => !isTurnProviderEntry(entry),
  );
}

// A TURN or STUN URI names its host directly after the scheme. An entry with
// no host -- `turn:` left by an empty environment substitution, say -- reaches
// the ICE layer as a server it cannot resolve and is dropped there: a turn
// list then names no relay, and a stun list replaces the built-in default with
// nothing. Both are refused here instead. Each pattern is
// applied to the trimmed value, and the trimmed value is what the connection
// holds, so the padding a quoted entry can carry decides nothing: a padded
// `turn:relay.example.org:3478` names its host, and a padded `turn:` none.
// Neither admits a user before the host (`turn:user@host`), a path, or a
// fragment: a TURN credential goes in the entry's own fields, RFC 7064/7065
// define no path or fragment, and a url an invitation holds names only where
// the relay is. A host holds no comma: a list entry joining several urls with
// commas is split before either pattern applies (splitRelayUrlValue).
const TURN_URL_PATTERN = /^turns?:[^\s:,?@/#][^\s,?@/#]*(?:\?[^\s#]*)?$/;
const STUN_URI_PATTERN = /^stuns?:[^\s:,?@/#][^\s,?@/#]*(?:\?[^\s#]*)?$/;

const SCHEME_PREFIX = /^([a-z][a-z0-9+.-]*):/i;
const RELAY_SCHEME_PREFIX = /^(?:stuns?|turns?):/i;
const USER_BEFORE_HOST = /^[a-z]+:[^?]*@/i;
const PATH_AFTER_HOST = /^[a-z]+:[^\s/?#@]+\//i;

type RelayUrlIssue = {
  input?: unknown;
  path?: ReadonlyArray<PropertyKey> | undefined;
};

function ordinal(position: number): string {
  const lastTwo = position % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${position}th`;
  switch (position % 10) {
    case 1:
      return `${position}st`;
    case 2:
      return `${position}nd`;
    case 3:
      return `${position}rd`;
    default:
      return `${position}th`;
  }
}

// How a relay url refusal names the url: by kind, and by position when the
// url sits in a list (a stun entry, or a turn entry's `url`). A refusal prints
// no character of the url itself: a user, path, query, or fragment may hold a
// credential, and a malformed url marks no reliable end to its host.
function relayUrlEntry(kind: "turn" | "stun", issue: RelayUrlIssue): string {
  const path = issue.path ?? [];
  const last = path.at(-1);
  const index =
    typeof last === "number"
      ? last
      : last === "url" && typeof path.at(-2) === "number"
        ? (path.at(-2) as number)
        : undefined;
  return index === undefined
    ? `the ${kind} url`
    : `the ${ordinal(index + 1)} ${kind} url`;
}

function userBeforeHostRefusal(kind: "turn" | "stun"): string {
  return kind === "turn"
    ? "names a user before its host; put the credential in the entry's " +
        "username and credential fields, or leave it out of a relay an " +
        "invitation names"
    : "names a user before its host; a stun server takes no credential, so " +
        "leave it out";
}

function urlGrammarMessage(
  kind: "turn" | "stun",
  example: string,
): (issue: RelayUrlIssue) => string {
  const schemes = `${kind}: or ${kind}s:`;
  const noPathOrFragment = `a ${kind} url takes no path or fragment, for example ${example}`;
  return (issue) => {
    const entry = relayUrlEntry(kind, issue);
    const url = typeof issue.input === "string" ? issue.input : "";
    const scheme = SCHEME_PREFIX.exec(url)?.[1];
    const ours =
      scheme !== undefined &&
      (scheme.toLowerCase() === kind || scheme.toLowerCase() === `${kind}s`);
    const refusal = !ours
      ? `must begin with ${schemes}, for example ${example}`
      : USER_BEFORE_HOST.test(url)
        ? userBeforeHostRefusal(kind)
        : url.includes("#")
          ? `has a fragment; ${noPathOrFragment}`
          : PATH_AFTER_HOST.test(url)
            ? `has a path after its host; ${noPathOrFragment}`
            : /^[^?]*,/.test(url)
              ? `holds a comma; list each ${kind} url as its own entry`
              : scheme !== scheme.toLowerCase()
                ? `must write its scheme in lowercase, ${schemes}`
                : `must name a host after ${schemes}, for example ${example}`;
    return `${entry} ${refusal}`;
  };
}

// werift refuses a turn url whose `transport` parameter holds anything but
// lowercase `tcp` or `udp`, and refuses `udp` on a `turns:` url, continuing
// silently without that entry, so the run gathers no relay candidate from it.
// Every occurrence is held to the rule, so a url repeating the parameter is
// refused unless each value qualifies, rather than resting on werift reading
// the first. Measured in
// apps/cli/test/integration/webrtc/webrtcTurnUrlTransport.test.ts.
function turnUrlTransportIsSupported(url: string): boolean {
  const overTls = url.startsWith("turns:");
  return turnUrlTransports(url).every(
    (value) => value === "tcp" || (value === "udp" && !overTls),
  );
}

// The value of every `transport` parameter of a TURN url, in order, an empty
// string where the parameter has no value; none where the url sets none.
function turnUrlTransports(url: string): string[] {
  const queryStart = url.indexOf("?");
  if (queryStart === -1) return [];
  const values: string[] = [];
  for (const parameter of url.slice(queryStart + 1).split("&")) {
    const separator = parameter.indexOf("=");
    const name = separator === -1 ? parameter : parameter.slice(0, separator);
    if (name !== "transport") continue;
    values.push(separator === -1 ? "" : parameter.slice(separator + 1));
  }
  return values;
}

// A TURN uri defines one query parameter, `transport` (RFC 7065), and a STUN
// uri none (RFC 7064), so any other is refused rather than passed on, where a
// pasted credential could reach an invitation. The refusal names no part of
// the query, and a url holding an `@` is told it names a user before its
// host, since a password can hold a `?` the grammar reads as a query.
function hasRefusedQueryParameter(
  url: string,
  allowed: ReadonlyArray<string>,
): boolean {
  const queryStart = url.indexOf("?");
  if (queryStart === -1) return false;
  const query = url.slice(queryStart + 1).split("#")[0] ?? "";
  return query.split("&").some((parameter) => {
    const separator = parameter.indexOf("=");
    const name = separator === -1 ? parameter : parameter.slice(0, separator);
    return !allowed.includes(name);
  });
}

function queryParameterRefinement(
  kind: "turn" | "stun",
  allowed: ReadonlyArray<string>,
  refusal: string,
): [(url: string) => boolean, { error: (issue: RelayUrlIssue) => string }] {
  return [
    (url) => !hasRefusedQueryParameter(url, allowed),
    {
      error: (issue) => {
        const url = typeof issue.input === "string" ? issue.input : "";
        return `${relayUrlEntry(kind, issue)} ${url.includes("@") ? userBeforeHostRefusal(kind) : refusal}`;
      },
    },
  ];
}

/**
 * The url grammar of a `turn` entry: a `turn:` or `turns:` url naming a host,
 * with a `transport` the ICE layer keeps and no other query parameter. Parses
 * to the trimmed url. Shared by the connection block's `turn` entries and the
 * relay locator an invitation may name, so both accept the same urls.
 */
export const TurnUrlSchema = z
  .string()
  .trim()
  .regex(TURN_URL_PATTERN, {
    error: urlGrammarMessage(
      "turn",
      "turns:relay.example.org:443?transport=tcp",
    ),
  })
  .refine(turnUrlTransportIsSupported, {
    error: (issue) =>
      `${relayUrlEntry("turn", issue)} may leave transport unset or set it ` +
      "to lowercase tcp, and a turn: url may also set it to udp, for " +
      "example turns:relay.example.org:443?transport=tcp",
  })
  .refine(
    ...queryParameterRefinement(
      "turn",
      ["transport"],
      "may set no query parameter other than transport; a credential goes " +
        "in the entry's username and credential fields",
    ),
  );

/**
 * The grammar of a `stun` entry: a `stun:` or `stuns:` url naming a host,
 * with no query string. Parses to the trimmed url. Shared like
 * {@link TurnUrlSchema}.
 */
export const StunUrlSchema = z
  .string()
  .trim()
  .regex(STUN_URI_PATTERN, {
    error: urlGrammarMessage("stun", "stun:stun.example.org:3478"),
  })
  .refine(
    ...queryParameterRefinement(
      "stun",
      [],
      "may set no query parameter; a stun url takes no query string, for " +
        "example stun:stun.example.org:3478",
    ),
  );

// A part after a comma names its own scheme when it begins with a relay
// scheme, or with any other scheme not followed by a port: `b.org:3478` is a
// host and port, and `http://b.org` a url of the wrong scheme.
function namesOwnScheme(part: string): boolean {
  if (RELAY_SCHEME_PREFIX.test(part)) return true;
  const scheme = SCHEME_PREFIX.exec(part);
  return scheme !== null && !/^\d/.test(part.slice(scheme[0].length));
}

/**
 * The urls one `turn` or `stun` value names. A value joining several with
 * commas (`stun:a.org:3478,b.org`) names each, trimmed, with the first one's
 * scheme put before each that names none (`stun:a.org:3478`, `stun:b.org`).
 * An empty part, as a trailing comma leaves, is kept as an empty string, which
 * {@link readRelayUrlValue} refuses. A value holding an `@` is not split: it
 * names a user before its host, which is refused whole, and a credential may
 * hold a comma. Nor is a value in which a part naming no scheme follows a part
 * holding a `?`: a comma after a query is part of the query
 * (`turn:a.org?transport=udp,tcp`), not a separator, and such a value is read
 * as one url.
 */
export function splitRelayUrlValue(value: string): string[] {
  if (!value.includes(",") || value.includes("@")) return [value];
  const parts = value.split(",").map((part) => part.trim());
  const named = parts.filter((part) => part !== "");
  const firstIndex = parts.findIndex((part) => part !== "");
  const first = parts[firstIndex];
  if (first === undefined) return [value];
  const inQuery = named.some(
    (part, index) =>
      index > 0 &&
      (named[index - 1] ?? "").includes("?") &&
      !namesOwnScheme(part),
  );
  if (inQuery) return [value];
  const scheme = namesOwnScheme(first)
    ? SCHEME_PREFIX.exec(first)?.[0]
    : undefined;
  return parts.map((part, index) =>
    part === "" ||
    index === firstIndex ||
    scheme === undefined ||
    namesOwnScheme(part)
      ? part
      : `${scheme}${part}`,
  );
}

const turnServerSchema = (url: z.ZodType<string>) =>
  z
    .object({
      provider: z.undefined().optional(),
      url,
      username: z.string().min(1).optional(),
      credential: z.string().min(1).optional(),
      credentialType: z.enum(["password", "hmac-sha1"]).optional(),
    })
    .refine(
      (server) =>
        (server.username === undefined) === (server.credential === undefined),
      {
        error:
          "a turn entry sets username and credential together, or neither to " +
          "have its credential minted from the exchange's shared secret on " +
          "each run",
      },
    )
    .refine(
      (server) =>
        server.credentialType === undefined || server.credential !== undefined,
      {
        error:
          "a turn entry sets credential_type only with a credential; remove it " +
          "from an entry whose credential is minted from the shared secret",
      },
    );

const TurnServerSchema = turnServerSchema(TurnUrlSchema);

// The keys a server entry sets that a provider entry takes from the provider's
// answer instead, as the configuration file spells them.
const TURN_SERVER_ONLY_KEYS: Readonly<Record<string, string>> = {
  url: "url",
  username: "username",
  credential: "credential",
  credentialType: "credential_type",
};

function turnProviderEntryKeysMessage(keys: ReadonlyArray<string>): string {
  const serverKeys = keys.filter((key) => key in TURN_SERVER_ONLY_KEYS);
  if (serverKeys.length > 0)
    return (
      "a turn entry that names a provider takes its url and credential from " +
      "the provider on each run, so it sets no url, username, credential or " +
      "credential_type; remove " +
      serverKeys.map((key) => TURN_SERVER_ONLY_KEYS[key]).join(", ")
    );
  return (
    `a turn entry that names a provider has no ${keys.length === 1 ? "key" : "keys"} ` +
    `${keys.join(", ")}; it holds only provider, key_id and api_token`
  );
}

// A key id is named in the minting request's path, so it is held to
// characters a path segment needs no escaping for.
const TURN_PROVIDER_KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** A provider `turn` entry's `key_id`: the provider's TURN key id. */
export const TurnProviderKeyIdSchema = z
  .string()
  .regex(TURN_PROVIDER_KEY_ID_PATTERN, {
    error:
      "a turn entry's key_id is the provider's TURN key id: 1 to 128 " +
      "letters, digits, hyphens or underscores",
  });

const TurnProviderEntrySchema = z.strictObject(
  {
    provider: z.enum(TURN_PROVIDERS),
    keyId: TurnProviderKeyIdSchema,
    apiToken: z.string().min(1),
  },
  {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? turnProviderEntryKeysMessage(issue.keys)
        : undefined,
  },
);

const turnEntrySchema = (
  server: ReturnType<typeof turnServerSchema>,
): z.ZodType<TurnEntry> =>
  z.discriminatedUnion("provider", [server, TurnProviderEntrySchema], {
    error: (issue) =>
      issue.code === "invalid_union"
        ? `a turn entry's provider is one of ${TURN_PROVIDERS.join(", ")}`
        : undefined,
  });

const TurnEntrySchema = turnEntrySchema(TurnServerSchema);

// A turn entry of a list kept as stored (RelayUrlRead "keep"): every rule
// but the url's grammar.
const KeptTurnEntrySchema = turnEntrySchema(turnServerSchema(z.string()));

// --- Relay url lists ---------------------------------------------------------

/** One `turn` or `stun` value as {@link readRelayUrlValue} reads it. */
export interface RelayUrlValue {
  /** Each valid url it names, trimmed, in order. */
  urls: string[];
  /** Why each url it names that is not valid is refused, naming the url by
   * its position and never by its text. */
  refusals: string[];
  /** Whether it joins several urls with commas. */
  joined: boolean;
}

const RELAY_URL_SCHEMAS = { turn: TurnUrlSchema, stun: StunUrlSchema };

// A url schema parsed on its own names the url `the turn url` or `the stun
// url` (relayUrlEntry with no path), which `subject` replaces.
function withSubject(
  message: string,
  kind: "turn" | "stun",
  subject: string,
): string {
  const alone = `the ${kind} url`;
  return message.startsWith(alone)
    ? `${subject}${message.slice(alone.length)}`
    : `${subject}: ${message}`;
}

/**
 * Read one `turn` or `stun` value: each url {@link splitRelayUrlValue} finds
 * in it, checked under {@link TurnUrlSchema} or {@link StunUrlSchema}, with an
 * empty part refused. `where` names the value in a refusal: its index in a
 * list, or words for it. A value with any refusal is refused whole, wherever
 * it is read.
 */
export function readRelayUrlValue(
  value: string,
  kind: "turn" | "stun",
  where: number | string = "this value",
): RelayUrlValue {
  const parts = splitRelayUrlValue(value);
  const joined = parts.length > 1;
  const entry =
    typeof where === "number" ? `the ${ordinal(where + 1)} entry` : where;
  const urls: string[] = [];
  const refusals: string[] = [];
  parts.forEach((part, index) => {
    const subject = joined
      ? `the ${ordinal(index + 1)} ${kind} url in ${entry}`
      : typeof where === "number"
        ? `the ${ordinal(where + 1)} ${kind} url`
        : `the ${kind} url`;
    if (joined && part === "") {
      refusals.push(`${subject} is empty; remove the extra comma`);
      return;
    }
    const result = RELAY_URL_SCHEMAS[kind].safeParse(part);
    if (result.success) {
      urls.push(result.data);
      return;
    }
    for (const issue of result.error.issues)
      refusals.push(withSubject(issue.message, kind, subject));
  });
  return { urls, refusals, joined };
}

// The `params` every relay url refusal's issue holds, so a reader that shows
// setting names only can tell it from an issue whose message may hold a value.
const RELAY_URL_REFUSAL_PARAMS = { relayUrlRefusal: true } as const;

/**
 * Whether a Zod issue is a refusal of one url of a `turn` or `stun` value, as
 * {@link readRelayUrlValue} or a list's limit words it. Its message names the
 * url by its position and states the fix, and holds no character of the
 * value, so a reader that shows no other issue message may show it.
 */
export function isRelayUrlRefusalIssue(issue: z.core.$ZodIssue): boolean {
  return (
    issue.code === "custom" &&
    (issue.params as { relayUrlRefusal?: unknown } | undefined)
      ?.relayUrlRefusal === true
  );
}

/**
 * A `turn` or `stun` url list: each entry read by {@link readRelayUrlValue},
 * parsed to the urls the entries name, in order. An entry with a url that is
 * not valid is refused, naming that url by its position. With `limit`, a list
 * naming more urls than that after the split is refused, naming the first url
 * past it by its position and its entry's.
 */
export function relayUrlListSchema(
  kind: "turn" | "stun",
  limit?: number,
): z.ZodType<string[], string[]> {
  return z.array(z.string()).transform((values, ctx) => {
    const urls: string[] = [];
    let pastLimit = false;
    values.forEach((value, index) => {
      const entry = readRelayUrlValue(value, kind, index);
      for (const message of entry.refusals)
        ctx.addIssue({
          code: "custom",
          message,
          path: [index],
          input: value,
          params: RELAY_URL_REFUSAL_PARAMS,
        });
      if (entry.refusals.length > 0) return;
      urls.push(...entry.urls);
      if (limit === undefined || pastLimit || urls.length <= limit) return;
      pastLimit = true;
      ctx.addIssue({
        code: "custom",
        message:
          `the ${ordinal(limit + 1)} ${kind} url, in the ` +
          `${ordinal(index + 1)} entry, is more than the ${limit} the list ` +
          "may hold; remove a url from the list",
        path: [index],
        input: value,
        params: RELAY_URL_REFUSAL_PARAMS,
      });
    });
    return urls;
  });
}

// How a schema reads a relay url list holding a url it refuses: "refuse" for
// every value a person or a partner gives, and "keep" for an exchange file a
// web record has already stored, which keeps such a list exactly as stored,
// unsplit, so the record still loads and its reader holds its runs.
type RelayUrlRead = "refuse" | "keep";

function keptRelayUrlListSchema(
  kind: "turn" | "stun",
  limit?: number,
): z.ZodType<string[], string[]> {
  const strict = relayUrlListSchema(kind, limit);
  return z.array(z.string()).transform((values) => {
    const read = strict.safeParse(values);
    return read.success ? read.data : values;
  });
}

// A `turn` entry naming its own server, with a url to read, as the file holds
// it: an entry naming a provider sets no url.
function serverEntryUrl(entry: unknown): string | undefined {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry))
    return undefined;
  const { provider, url } = entry as { provider?: unknown; url?: unknown };
  return provider === undefined && typeof url === "string" ? url : undefined;
}

// The connection block's `turn` list: an entry whose url joins several with
// commas becomes an entry for each, with the entry's username, credential and
// credential_type. A refusal from the entry schema is
// given the entry's position. Under "keep", a list refused for its urls alone
// is kept as stored, each entry read under every rule but its url's grammar.
function turnEntryListSchema(
  read: RelayUrlRead = "refuse",
): z.ZodType<TurnEntry[]> {
  if (read === "keep") {
    const strict = turnEntryListSchema();
    return z.array(z.unknown()).transform((entries, ctx) => {
      const result = strict.safeParse(entries);
      if (result.success) return result.data;
      const urlsOnly = result.error.issues.every(isRelayUrlRefusalIssue);
      const kept = z.array(KeptTurnEntrySchema).safeParse(entries);
      if (urlsOnly && kept.success) return kept.data;
      const issues =
        urlsOnly && !kept.success ? kept.error.issues : result.error.issues;
      for (const issue of issues)
        ctx.addIssue({ ...issue } as z.core.$ZodRawIssue);
      return z.NEVER;
    });
  }
  const split = z.array(z.unknown()).transform((entries, ctx): unknown[] => {
    const kept: TurnEntry[] = [];
    entries.forEach((entry, index) => {
      const refuse = (issues: ReadonlyArray<z.core.$ZodIssue>) => {
        for (const issue of issues)
          ctx.addIssue({
            ...issue,
            path: [index, ...issue.path],
            message:
              issue.path[0] === "url"
                ? withSubject(
                    issue.message,
                    "turn",
                    `the ${ordinal(index + 1)} turn url`,
                  )
                : issue.message,
          } as z.core.$ZodRawIssue);
      };
      const url = serverEntryUrl(entry);
      const value =
        url === undefined ? undefined : readRelayUrlValue(url, "turn", index);
      if (value !== undefined && value.refusals.length > 0) {
        for (const message of value.refusals)
          ctx.addIssue({
            code: "custom",
            message,
            path: [index, "url"],
            input: url,
            params: RELAY_URL_REFUSAL_PARAMS,
          });
        return;
      }
      if (value === undefined || !value.joined) {
        const result = TurnEntrySchema.safeParse(entry);
        if (result.success) kept.push(result.data);
        else refuse(result.error.issues);
        return;
      }
      const result = TurnEntrySchema.safeParse({
        ...(entry as object),
        url: value.urls[0],
      });
      if (!result.success) refuse(result.error.issues);
      else if (isTurnProviderEntry(result.data)) kept.push(result.data);
      else {
        const server = result.data;
        kept.push(...value.urls.map((each) => ({ ...server, url: each })));
      }
    });
    return kept;
  });
  // The entries read again under the entry schema, so a walk of this schema
  // (check-init-template-coverage.mjs) finds the entry's keys.
  return split.pipe(z.array(TurnEntrySchema));
}

/**
 * For each entry the connection block's `turn` list reads to, the index of
 * the entry of `written`, the list as the file holds it, it was read from: an
 * entry whose url joins several with commas reads to one entry for each url
 * it names, in order. A caller reads it
 * after the document parses, so every entry of `written` reads to at least one.
 */
export function turnEntryWrittenIndexes(written: readonly unknown[]): number[] {
  const indexes: number[] = [];
  written.forEach((entry, index) => {
    const url = serverEntryUrl(entry);
    const value =
      url === undefined ? undefined : readRelayUrlValue(url, "turn", index);
    const count = value === undefined || !value.joined ? 1 : value.urls.length;
    for (let each = 0; each < count; each += 1) indexes.push(index);
  });
  return indexes;
}

// --- Options -----------------------------------------------------------------

/**
 * The config key the operator sets {@link SharedOptions.inactivityTimeoutMs}
 * by, as written in the configuration file.
 */
export const INACTIVITY_TIMEOUT_KEY = "inactivity_timeout_ms";

/**
 * The config key the operator sets {@link FileSyncOptions.writeWithoutRenaming}
 * by, as written in the configuration file.
 */
export const WRITE_WITHOUT_RENAMING_KEY = "write_without_renaming";

/**
 * The config key the operator sets
 * {@link FileSyncOptions.ignoreFilesOlderThanMs} by, as written in the
 * configuration file.
 */
export const IGNORE_FILES_OLDER_THAN_KEY = "ignore_files_older_than_ms";

/**
 * The {@link FileSyncOptions.ignoreFilesOlderThanMs} value that never ignores
 * an unanswered partner hello.
 */
export const IGNORE_FILES_OLDER_THAN_INFINITE = "infinite";

/**
 * Channel-agnostic tuning parameters shared by all connection types.
 */
interface SharedOptions {
  /**
   * Milliseconds to wait for the partner to arrive at the rendezvous before
   * giving up. Unset, each transport applies its own default: 3600000 on the
   * file-sync channels, 600000 on `webrtc`. It bounds arrival only; a present
   * partner's silence is {@link inactivityTimeoutMs}. The effective limit is the
   * minimum of this and the remaining shared-secret lifetime. A zero would end
   * the rendezvous before the partner could reach it, so it is a positive
   * integer of at most {@link MAX_TIMEOUT_SECONDS} seconds.
   */
  peerTimeoutMs?: number;
  /**
   * Milliseconds a partner present past the rendezvous may send nothing, and a
   * single transport operation may go unanswered, before the exchange fails.
   * Unset, 3600000, and on `sftp` and `filedrop` a wait on the partner through
   * the PSI phase is `partnerStepWaitMs`, set from the two record counts; a
   * value set here is used as given. On `webrtc`, through the PSI phase a
   * partner that has sent
   * a still-working frame is also held to `PARTNER_SILENCE_BOUND_MS`, which
   * this setting does not change. Armed
   * afresh for each wait, so it bounds silence rather than the exchange's
   * duration. Must be a positive integer: a zero would fire
   * every wait at once and disable the liveness control. At most
   * {@link MAX_TIMEOUT_SECONDS} seconds.
   */
  inactivityTimeoutMs?: number;
  /**
   * Milliseconds to wait per connection attempt to the primary exchange server;
   * default 30000. Must be a positive integer: zero is not a meaningful "no
   * timeout" here -- on `filedrop` it times out the local-FS connect probe
   * immediately against a healthy mount, and on `sftp` it disables ssh2's
   * connect-establishment timeout (which arms only when positive). For a
   * retrying channel (`sftp`, `filedrop`) this applies per attempt, not to the
   * total, and retry delays are not counted against it. Unset, each connect
   * site applies {@link DEFAULT_SERVER_CONNECT_TIMEOUT_MS}.
   */
  serverConnectTimeoutMs?: number;
  /** Maximum reconnect attempts before giving up; default: 3. */
  maxReconnectAttempts?: number;
}

/**
 * Default per-attempt connect timeout (30000 ms), applied at the SFTP and
 * filedrop connect sites when {@link SharedOptions.serverConnectTimeoutMs} is
 * unset, so the documented 30000 ms deadline holds rather than `sftp` falling
 * back to ssh2's shorter (~20s) `readyTimeout`.
 */
export const DEFAULT_SERVER_CONNECT_TIMEOUT_MS = 30000;

/**
 * The `webrtc` transport's arrival wait when
 * {@link SharedOptions.peerTimeoutMs} is unset.
 */
export const DEFAULT_WEBRTC_PEER_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * Default number of reconnect attempts after a transient connection failure when
 * the connection options do not set `maxReconnectAttempts`. Exported for the same
 * reason as {@link DEFAULT_SERVER_CONNECT_TIMEOUT_MS}; bounded above by
 * {@link MAX_RECONNECT_ATTEMPTS}.
 */
export const DEFAULT_MAX_RECONNECT_ATTEMPTS = 3;

/**
 * Sanity ceiling, in seconds, for a coordination timeout an operator states:
 * seven days. Each capped flag (`--connection-timeout`, `--peer-timeout`,
 * `--accept-timeout`) rejects an over-ceiling value with a flag-named usage
 * error before any side effect. A usability cap, not a security control: the
 * accept window is independently bounded by the invitation token's own
 * lifetime. Defined here, like {@link MAX_RECONNECT_ATTEMPTS}, because both
 * the CLI's duration-flag parser and the console's authoring surface must agree
 * on it.
 */
export const MAX_TIMEOUT_SECONDS = 7 * 24 * 60 * 60;

/**
 * Upper bound on {@link SharedOptions.maxReconnectAttempts}: 604800 attempts --
 * the connect-retry loop's 1-second inter-attempt delay times
 * {@link MAX_TIMEOUT_SECONDS} (604800 s), so the count cannot outlast that same
 * ~7-day wall clock against a fast-refusing endpoint (ECONNREFUSED on sftp,
 * EACCES on filedrop). Bounds only that fast-fail case: a
 * slow-but-answering endpoint is already held per-attempt by
 * `serverConnectTimeoutMs`. Defined here because both the schema's `.max()`
 * and the CLI's `nonNegativeIntFlag` parse guard must agree on it. An
 * over-ceiling value is rejected as a `UsageError` (exit 64) from either
 * `alcove.yaml` or `--max-reconnect-attempts`.
 */
export const MAX_RECONNECT_ATTEMPTS = 7 * 24 * 60 * 60;

/**
 * Schema for a configured timer duration in milliseconds: a positive whole
 * number no greater than `maxMs`, which defaults to and may not exceed
 * {@link MAX_TIMER_MS}, so the value cannot arm a timer the runtime would clamp
 * to 1 ms.
 */
function timerMs(maxMs: number = MAX_TIMER_MS): z.ZodInt {
  if (maxMs > MAX_TIMER_MS)
    throw new RangeError(
      `timer ceiling ${String(maxMs)} ms exceeds ${String(MAX_TIMER_MS)} ms`,
    );
  return z.int().positive().max(maxMs);
}

const sharedOptionsFields = {
  peerTimeoutMs: timerMs(MAX_TIMEOUT_SECONDS * 1000).optional(),
  inactivityTimeoutMs: timerMs(MAX_TIMEOUT_SECONDS * 1000).optional(),
  // No schema default, so a config written back from a parse states the field
  // only where its author did.
  serverConnectTimeoutMs: timerMs().optional(),
  // nonnegative, not positive: zero is meaningful here -- "connect once, do not
  // reconnect" -- so it stays valid. Capped by MAX_RECONNECT_ATTEMPTS: the
  // connect-retry loop paces at a fixed 1s floor, so an unbounded count is a
  // wall-clock self-DoS. The CLI boundary (nonNegativeIntFlag) applies the same
  // ceiling, so the parse guard and this re-validation agree.
  maxReconnectAttempts: z
    .int()
    .nonnegative()
    .max(MAX_RECONNECT_ATTEMPTS)
    .optional(),
};

const SharedOptionsSchema: z.ZodType<SharedOptions> =
  z.object(sharedOptionsFields);

/** Tuning parameters shared by file-based channels (`sftp` and `filedrop`). */
export interface FileSyncOptions extends SharedOptions {
  /**
   * Milliseconds between checks for the partner's uploaded file. Must be a
   * positive integer: `0` is not "as fast as possible" but a `setTimeout(0)`
   * hot poll that busy-loops directory listings (a self-inflicted flood), so
   * the schema rejects it. When unset, the connection applies the channel's
   * default, `defaultPollingFrequencyMs` in `waitDefaults.ts`: 5000 on
   * `sftp`, 250 on `filedrop`.
   */
  pollIntervalMs?: number;
  /**
   * When `true`, each outgoing message filename also encodes a UTC timestamp
   * and a per-session sequence number, so filename-based logging can capture
   * when a file was written even in sync-mediated environments where the sync
   * tool stamps files with the transfer time rather than the original creation
   * time; default: `false`. With it unset, message filenames have only the
   * declared byte count (`<id>-<byteCount>.json`).
   */
  timestampInFilename?: boolean;
  /**
   * When `true`, the rendezvous handshake uses an ack-handshake barrier instead
   * of the atomic-exclusive-create lock-file race. Both parties must set this
   * identically: it is advertised in the hello payload, and a mismatch fails
   * fast at rendezvous with a usage error naming each side's setting, rather
   * than stalling until the peer timeout.
   *
   * Intended for sync-mediated transports (e.g. a cloud-sync service
   * reconciling two local directories) where `createExclusive` lacks atomicity
   * or deletion has high propagation latency; delete still works eventually via
   * `safeDelete`, but arrival order cannot be determined from an atomic
   * exclusive-create. Not for a transport that cannot delete at all: handshake
   * files must be removable at `close()` or they accumulate and block future
   * sessions. Default `false`.
   */
  locklessRendezvous?: boolean;
  /**
   * A stable, human-readable identifier for this party on the file-sync
   * transport. Appears in every filename this party writes (hello, message,
   * ack) and in server-side logs and transcripts. Requires
   * `timestampInFilename: true`: a reused stable id across sessions could
   * otherwise collide with a leftover file from a crashed prior session,
   * causing phantom message detection via `hasOutstandingMessage`. Unset
   * generates a UUID at construction time.
   *
   * The two parties must use distinct ids, and neither may be the other's id
   * extended by `-` (`"site"` and `"site-2"` are rejected:
   * `"site-2".startsWith("site-")` breaks prefix routing). Spaces and `-` are
   * otherwise permitted; `"temp"` is reserved. Filesystem-unsafe characters
   * (`/` and NUL everywhere; `<>:"\|?*` on Windows NTFS) are not validated but
   * may error at the transport layer.
   *
   * The value may hold fields filled in each time the connection opens, for a
   * partner's file-transfer system that never passes the same file name
   * twice: `%Y`, `%m`, `%d`, `%H`, `%M` and `%S` from the UTC date and time,
   * `%K` as 16 random lowercase hex characters, and `%%` for a literal `%`.
   * The rules above then apply to each run's id, and the longest expansion is
   * held to {@link MAX_PEER_ID_BYTES}. A value with no `%` is used as written.
   * Grammar: peerIdTemplate.ts.
   */
  peerId?: string;
  /**
   * When `true`, the receiver writes a zero-length acknowledgment marker after
   * consuming each message, and the sender gates its next `send()` on that
   * marker rather than on its own file's deletion. No exchange file is deleted
   * as a protocol step, so the shared directory becomes a permanent transcript.
   * Default `false`. Intended for sync-mediated transports that do not
   * propagate deletions, and for audit/transcript retention.
   *
   * Both parties must set this identically: advertised in the hello payload, a
   * mismatch fails fast at rendezvous with a usage error naming each side's
   * setting. Requires `timestampInFilename: true` (otherwise same-party
   * messages collide on filename and overwrite the transcript) and
   * `locklessRendezvous: true` (lock rendezvous is delete-based and cannot
   * produce a no-delete transcript).
   *
   * A directory may be reused: at start-up the messages, acks, abort markers
   * and answered hellos of earlier exchanges are ignored for the run, never
   * deleted (see {@link ignoreFilesOlderThanMs}).
   */
  retainFiles?: boolean;
  /**
   * In retain mode, the age past which a run starting in a folder an earlier
   * exchange left files in ignores them, in milliseconds, or `"infinite"` to
   * never ignore. Only a hello nobody answered waits on this age, the
   * partner's or one this party left in a separate outbound directory; the
   * scan ignores or refuses every other file whatever its age. Unset,
   * it is this side's own peer timeout ({@link SharedOptions.peerTimeoutMs},
   * or its default). A partner whose peer timeout is longer than this can be
   * ignored while it still waits.
   * No effect outside retain mode. A positive integer of at most
   * {@link MAX_TIMEOUT_SECONDS} seconds.
   */
  ignoreFilesOlderThanMs?: number | typeof IGNORE_FILES_OLDER_THAN_INFINITE;
  /**
   * How to handle a file that appears in the shared directory *during* the
   * message loop and is neither part of this exchange nor a known transient (an
   * in-flight `temp-*.tmp` write). Directory exclusivity is a stated
   * precondition (EXCHANGE_REFERENCE.md, "Directory exclusivity"), so such a
   * file usually means another process or session is sharing the directory, or
   * a sync tool produced a conflict copy or partial download.
   *
   * - `error`: fail the exchange with a usage error (exit 64) naming the file
   *   and the directory path.
   * - `warn`: log the file once per distinct name and continue.
   * - `ignore`: skip silently.
   *
   * **Local, not bilateral.** Detecting a foreign file is a local observation
   * of one's own directory view; it needs no peer agreement and has none of
   * the mismatch-stall risk of `lockless_rendezvous`/`retain_files`. The two
   * parties may run different values.
   *
   * When unset, the default is mode-coupled: `error` on a plain delete-mode
   * transport (`sftp`/`filedrop`), `warn` when `retain_files` or
   * `lockless_rendezvous` is set (those flags signal a sync-mediated transport
   * that legitimately produces transient conflicts and partial downloads
   * mid-session). An explicit value overrides the default.
   *
   * Governs foreign-file detection only: a peer-prefixed file that is a
   * malformed *protocol* file (a message-shaped name a correctly configured
   * peer cannot produce) is always reported, regardless of this setting.
   */
  unexpectedFiles?: "error" | "warn" | "ignore";
  /**
   * When `true`, the SFTP transport opens a fresh SFTP session at the start of
   * each poll cycle and releases it before the loop goes idle again, instead of
   * holding one for the whole exchange. Use it when the partner's server caps
   * session lifetime and the exchange spans many idle poll gaps; pair it with a
   * long `poll_interval_ms`, since a full SSH handshake per cycle is wasteful
   * at a seconds-scale interval. Default `false`.
   *
   * **Local, not bilateral.** How one party dials changes nothing on the wire
   * or in the shared directory state machine: it is not advertised in the hello
   * and cannot trigger a mismatch. One party may cycle its session while the
   * other holds one.
   *
   * **SFTP-only.** Only the SFTP adapter holds a socket; the file-drop client
   * is already connectionless, so the flag has no effect there. A filedrop
   * config holding it is accepted but inert; the CLI warns it is ignored off
   * `sftp`.
   */
  connectionPerPoll?: boolean;
  /**
   * When `true`, this party writes every exchange file straight to its final
   * name instead of writing a `temp-*.tmp` and renaming it into place, so an
   * exchange can run against a server that refuses `rename`. Default `false`.
   *
   * The operator vouches that the shared folder never delivers a file to the
   * partner while it is still being written; Alcove cannot check this. The
   * partner's readers already wait for a complete file (a message's declared
   * byte count, the hello read gate), so the partner needs no matching setting.
   *
   * **Local, not bilateral.** Not advertised in the hello or the invitation:
   * the directory holds the same final names either way. See
   * docs/spec/FILE_SYNC.md, Writing without renaming.
   */
  writeWithoutRenaming?: boolean;
}

/**
 * Millisecond threshold below which a {@link FileSyncOptions.pollIntervalMs}
 * draws the anti-flood advisory. One second: below it a sub-second poll hammers
 * the shared directory with listings and can trip a server's anti-flood/DoS
 * protection and drop the connection.
 *
 * Advisory, never a bound: {@link FileSyncOptionsSchema} floors the field at 1,
 * not here, since a demo against a controlled server may legitimately poll at
 * ~100ms. Defined here because both the CLI's `--polling-frequency` warning
 * and the console's authoring-time advisory must name the same threshold.
 */
export const LOW_POLLING_FREQUENCY_WARN_MS = 1000;

/**
 * Millisecond threshold below which pairing
 * {@link FileSyncOptions.connectionPerPoll} with the effective poll interval
 * draws the wasteful-dialing advisory. One minute: a full SSH handshake per
 * cycle is negligible at the minutes-scale interval the mode is meant for, but
 * wasteful at a seconds-scale one; the mode exists to survive a server
 * session-lifetime cap across long idle gaps, so it is only sane paired with a
 * long interval (docs/notes/connection-per-poll-sftp.md).
 *
 * Higher than {@link LOW_POLLING_FREQUENCY_WARN_MS}, which flags an
 * aggressively low poll for anti-flood reasons; this flags a poll merely too
 * short to justify per-cycle dialing. Advisory and shared for the same reasons.
 */
export const CONNECTION_PER_POLL_SHORT_INTERVAL_WARN_MS = 60_000;

// The longest `peer_id`, in UTF-8 bytes, with its fields filled in: the id
// that, with a one-byte partner id, makes the longest name the exchange writes
// -- the retain-mode ack of a timestamped message -- exactly the 255-byte file
// name limit. A longer id fits no partner.
/** @internal */
export const MAX_PEER_ID_BYTES = 211;

// The fields a `peer_id` may hold and the byte cap on its longest expansion.
// The schema admits every character in `peer_id`, and the fields expand to ASCII
// digits and hex, so no expansion holds a character the id does not admit.
function checkPeerIdTemplate(
  opts: { peerId?: string },
  ctx: z.RefinementCtx,
): void {
  if (opts.peerId === undefined) return;
  const issue = (message: string) =>
    ctx.addIssue({ code: z.ZodIssueCode.custom, message, path: ["peerId"] });
  const parsed = parsePeerIdTemplate(opts.peerId);
  if (!parsed.ok) {
    issue(parsed.problem);
    return;
  }
  const bytes = peerIdTemplateBytes(parsed.parts);
  if (bytes <= MAX_PEER_ID_BYTES) return;
  issue(
    fixedPeerId(parsed.parts) !== undefined
      ? `peer_id must be at most ${MAX_PEER_ID_BYTES} bytes of UTF-8; the ` +
          "file names built from it would exceed the 255-byte limit"
      : `peer_id comes to ${bytes} bytes of UTF-8 once its fields are ` +
          `filled in, over the ${MAX_PEER_ID_BYTES}-byte limit that keeps ` +
          "file names holding both parties' ids within 255 bytes. Shorten " +
          "peer_id or use fewer fields.",
  );
}

const FileSyncOptionsSchema: z.ZodType<FileSyncOptions> = z
  .object({
    ...sharedOptionsFields,
    pollIntervalMs: timerMs().optional(),
    timestampInFilename: z.boolean().optional(),
    locklessRendezvous: z.boolean().optional(),
    peerId: z.string().min(1).optional(),
    retainFiles: z.boolean().optional(),
    // Positive and capped like peerTimeoutMs: a zero window is not offered.
    ignoreFilesOlderThanMs: z
      .union([
        timerMs(MAX_TIMEOUT_SECONDS * 1000),
        z.literal(IGNORE_FILES_OLDER_THAN_INFINITE),
      ])
      .optional(),
    unexpectedFiles: z.enum(["error", "warn", "ignore"]).optional(),
    connectionPerPoll: z.boolean().optional(),
    writeWithoutRenaming: z.boolean().optional(),
  })
  .refine((opts) => !opts.peerId || opts.timestampInFilename === true, {
    message:
      "peer_id requires timestamp_in_filename: true; without it, a reused " +
      "stable id can collide with a leftover file from a crashed prior " +
      "session, causing phantom message detection",
    path: ["peerId"],
  })
  .superRefine(checkPeerIdTemplate)
  .refine(
    (opts) => {
      if (opts.peerId === undefined) return true;
      const parsed = parsePeerIdTemplate(opts.peerId);
      return !parsed.ok || fixedPeerId(parsed.parts) !== "temp";
    },
    {
      message:
        "peer_id 'temp' is reserved; the lockless rendezvous upload glob " +
        "('<myId>-*') would capture in-flight 'temp-*.tmp' writes",
      path: ["peerId"],
    },
  )
  .refine((opts) => !opts.retainFiles || opts.timestampInFilename === true, {
    message:
      "retain_files requires timestamp_in_filename: true; without it, every " +
      "message from the same party shares a filename and a retained transcript " +
      "would overwrite itself",
    path: ["retainFiles"],
  })
  .refine((opts) => !opts.retainFiles || opts.locklessRendezvous === true, {
    message:
      "retain_files requires lockless_rendezvous: true; lock rendezvous is " +
      "delete-based (the joiner deletes the peer hello as a role-assignment " +
      "signal) and cannot produce the whole-directory no-delete transcript " +
      "retain mode guarantees",
    path: ["retainFiles"],
  });

// --- WebSocket relay ---------------------------------------------------------

/**
 * Upper bound on a WebSocket relay's address, in UTF-16 code units: on
 * {@link WebRTCConnectionConfig.websocketRelay} and on a relay locator.
 */
export const MAX_WEBSOCKET_RELAY_URL_LENGTH = 1024;

const WEBSOCKET_RELAY_URL_FORM =
  "a wss:// url naming a host, an optional port from 1 to 65535, and the " +
  "relay's path, for example wss://relay.example.org/relay";

// Why `url` cannot name a WebSocket relay, or undefined when it can. The url
// is repeated only once a user is ruled out, since a user may hold a password.
// A url that differs from its parsed href would display one host and dial
// another, so it is refused, the empty path's trailing slash aside.
function webSocketRelayUrlProblem(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `is not a url; write it as ${WEBSOCKET_RELAY_URL_FORM}`;
  }
  if (parsed.protocol !== "wss:") return `must be ${WEBSOCKET_RELAY_URL_FORM}`;
  if (parsed.username !== "" || parsed.password !== "")
    return `names a user; write it as ${WEBSOCKET_RELAY_URL_FORM}`;
  if (parsed.port === "0")
    return `names port 0; write it as ${WEBSOCKET_RELAY_URL_FORM}`;
  // `search` and `hash` are empty for an empty `?` or `#`, so the text is read.
  if (url.includes("?") || url.includes("#"))
    return `has a query or fragment; write it as ${WEBSOCKET_RELAY_URL_FORM}`;
  const canonical = parsed.href;
  const omitsEmptyPathSlash =
    parsed.pathname === "/" && `${url}/` === canonical;
  if (url !== canonical && !omitsEmptyPathSlash)
    return `is not in canonical form; write it as ${canonical}`;
  return undefined;
}

/**
 * The grammar of a WebSocket relay's address: a `wss://` url naming a host, an
 * optional port and a path, with no user, query or fragment, written as the
 * URL parser's href gives it back (an empty path may omit its slash), at most
 * {@link MAX_WEBSOCKET_RELAY_URL_LENGTH} UTF-16 code units. Each refusal
 * starts with `name`, the field as the reader of the message knows it.
 */
export function webSocketRelayUrlSchema(name: string): z.ZodType<string> {
  return z
    .string()
    .trim()
    .check(
      maxCodeUnits(
        MAX_WEBSOCKET_RELAY_URL_LENGTH,
        `${name} is longer than ${MAX_WEBSOCKET_RELAY_URL_LENGTH} characters`,
      ),
    )
    .superRefine((url, ctx) => {
      const problem = webSocketRelayUrlProblem(url);
      if (problem !== undefined)
        ctx.addIssue({ code: "custom", message: `${name} ${problem}` });
    });
}

const WebSocketRelayUrlSchema = webSocketRelayUrlSchema("websocket_relay");

// The grammar of a registrar's address, parsed to its origin
// (relayRegistrarUrlProblem), at most `maxLength` UTF-16 code units. Each
// refusal starts with `name`, the field as the reader of the message knows it.
function relayRegistrarUrlSchema(
  name: string,
  maxLength: number,
): z.ZodType<string, string> {
  return z
    .string()
    .trim()
    .check(
      maxCodeUnits(maxLength, `${name} is longer than ${maxLength} characters`),
    )
    .superRefine((url, ctx) => {
      const problem = relayRegistrarUrlProblem(url);
      if (problem !== undefined)
        ctx.addIssue({ code: "custom", message: `${name} ${problem}` });
    })
    .transform(relayRegistrarOrigin);
}

// --- Relay exchange id -------------------------------------------------------

// The registrar refuses an id with this prefix from any caller but the relay's
// own verify.sh (infra/relay/README.md, Per-exchange keys).
const RELAY_VERIFY_EXCHANGE_ID_PREFIX = "alcove-verify-";

// The grammar of an exchange id a registrar holds a relay key under. Each
// refusal starts with `name`, the field as the reader of the message knows it.
function relayExchangeIdSchema(name: string): z.ZodType<string> {
  return z
    .string()
    .refine(isRelayRegistrarExchangeId, {
      message:
        `${name} must be 1 to 128 of A-Z, a-z, 0-9, '.', '_', and '-', not ` +
        "starting with '-' and not holding a run of 64 hex characters",
    })
    .refine((id) => id !== "." && id !== "..", {
      message:
        `${name} must not be '.' or '..', which name a directory in the ` +
        "registrar's request path rather than an exchange",
    })
    .refine((id) => !id.startsWith(RELAY_VERIFY_EXCHANGE_ID_PREFIX), {
      message:
        `${name} must not start with ${RELAY_VERIFY_EXCHANGE_ID_PREFIX}, ` +
        "which the relay keeps for its own checks",
    });
}

// --- Relay locator -----------------------------------------------------------

/**
 * Where a relay is reached, and nothing that authenticates to it: TURN and
 * STUN urls under the grammar of the connection block's own `turn` and `stun`
 * entries, a WebSocket relay's address under the grammar of its own
 * `websocket_relay` with the exchange id that relay holds the key under, and
 * the address of a registrar that enrolls the exchange's relay key without a
 * token. An invitation's webrtc endpoint may name one, and the accepting side
 * keeps it on its connection as {@link WebRTCConnectionConfig.invitationRelay}.
 * Each party mints the TURN credential from the exchange's shared secret
 * (docs/spec/RELAY_CREDENTIALS.md, "Relay credential derivation"), so the locator has no
 * username or credential field.
 */
export interface RelayLocator {
  /** TURN urls; non-empty when present. */
  turn?: string[];
  /** STUN urls; non-empty when present. */
  stun?: string[];
  /**
   * The `wss://` address of a WebSocket relay (docs/spec/WEBSOCKET_RELAY.md),
   * which a run proves the exchange's relay key to.
   */
  websocket?: string;
  /**
   * The exchange id the {@link websocket} relay holds the exchange's relay key
   * under, where the inviter enrolled it under one of its own rather than the
   * id derived from the secret; a run's proof to that relay names it
   * (docs/spec/RELAY_CREDENTIALS.md, "The WebSocket relay proof"). Present only beside
   * `websocket`.
   */
  websocketExchangeId?: string;
  /**
   * The `https://` address of a registrar, naming only a host and an optional
   * port, where a run enrolls the exchange's relay key without a token before
   * it dials (docs/spec/RELAY_CREDENTIALS.md, "Enrolling at a default relay"). Held as
   * its origin; present only beside `turn` or `websocket`. It enrolls the key
   * of the locator's TURN relay, and of its WebSocket relay where the locator
   * names no `websocketExchangeId`.
   */
  registrar?: string;
}

/** Upper bound on the urls in each list of a {@link RelayLocator}. */
export const MAX_RELAY_LOCATOR_URLS = 8;

/**
 * Upper bound on one relay locator url, in UTF-16 code units: a 256-character
 * host plus the scheme, port and `transport` parameter fits well inside it.
 */
export const MAX_RELAY_LOCATOR_URL_LENGTH = 1024;

// Each entry's length is bounded before it is split, and the count both
// before and after.
const relayUrlList = (name: "turn" | "stun", read: RelayUrlRead) => {
  const tooMany =
    `a relay locator's ${name} list must not exceed ` +
    `${MAX_RELAY_LOCATOR_URLS} urls`;
  return boundedArray(
    z
      .string()
      .check(
        maxCodeUnits(
          MAX_RELAY_LOCATOR_URL_LENGTH,
          (issue) =>
            `${relayUrlEntry(name, issue)} is longer than ` +
            `${MAX_RELAY_LOCATOR_URL_LENGTH} characters`,
        ),
      ),
    MAX_RELAY_LOCATOR_URLS,
    tooMany,
    1,
  ).pipe(
    read === "keep"
      ? keptRelayUrlListSchema(name, MAX_RELAY_LOCATOR_URLS)
      : relayUrlListSchema(name, MAX_RELAY_LOCATOR_URLS),
  );
};

const relayLocatorRegistrarSchema = relayRegistrarUrlSchema(
  "a relay locator's registrar",
  MAX_RELAY_LOCATOR_URL_LENGTH,
);

const relayLocatorWebSocketSchema = webSocketRelayUrlSchema(
  "a relay locator's websocket url",
);

const relayLocatorWebSocketExchangeIdSchema = relayExchangeIdSchema(
  "a relay locator's websocket exchange id",
);

/**
 * Build the strict {@link RelayLocator} schema. Every key outside
 * `turn`/`stun`/`websocket`/`websocketExchangeId`/`registrar`, a `username` or
 * `credential` included, is refused rather than stripped, with
 * `unknownKeysMessage` naming the keys; a locator naming no url, one naming a
 * registrar beside no TURN or WebSocket relay url, and one naming a WebSocket
 * relay's exchange id beside no WebSocket relay url, are refused too. The
 * invitation endpoint and the connection block each supply their own message:
 * one names keys a partner wrote, the other keys the operator wrote. An entry
 * of the `turn` and `stun` lists joining several urls with commas names each.
 */
export function relayLocatorSchema(
  unknownKeysMessage: (keys: ReadonlyArray<string>) => string,
): z.ZodType<RelayLocator> {
  return relayLocatorSchemaReading(unknownKeysMessage, "refuse");
}

function relayLocatorSchemaReading(
  unknownKeysMessage: (keys: ReadonlyArray<string>) => string,
  read: RelayUrlRead,
): z.ZodType<RelayLocator> {
  return z
    .strictObject(
      {
        turn: relayUrlList("turn", read).optional(),
        stun: relayUrlList("stun", read).optional(),
        websocket: relayLocatorWebSocketSchema.optional(),
        websocketExchangeId: relayLocatorWebSocketExchangeIdSchema.optional(),
        registrar: relayLocatorRegistrarSchema.optional(),
      },
      {
        error: (issue) =>
          issue.code === "unrecognized_keys"
            ? unknownKeysMessage(issue.keys)
            : undefined,
      },
    )
    .refine(
      (relay) =>
        relay.turn !== undefined ||
        relay.stun !== undefined ||
        relay.websocket !== undefined,
      {
        message:
          "a relay locator must name at least one turn, stun, or websocket " +
          "url; omit it when there is no relay to name",
      },
    )
    .refine(
      (relay) =>
        relay.registrar === undefined ||
        relay.turn !== undefined ||
        relay.websocket !== undefined,
      {
        message:
          "a relay locator's registrar enrolls the key of its TURN or " +
          "WebSocket relay, so it requires a turn or websocket url",
        path: ["registrar"],
      },
    )
    .refine(
      (relay) =>
        relay.websocketExchangeId === undefined ||
        relay.websocket !== undefined,
      {
        message:
          "a relay locator's websocket exchange id names the key its " +
          "WebSocket relay holds, so it requires a websocket url",
        path: ["websocketExchangeId"],
      },
    );
}

const connectionRelayLocatorSchema = (read: RelayUrlRead) =>
  relayLocatorSchemaReading(
    (keys) =>
      `invitation_relay has no ${keys.length === 1 ? "key" : "keys"} ` +
      `${keys.join(", ")}; it holds only turn and stun url lists, a ` +
      "websocket url with its websocket_exchange_id, and a registrar url",
    read,
  );

// --- Allowed relays ----------------------------------------------------------

/** A relay host, lowercase with no trailing dot, and a port when one is named. */
export interface RelayHostAndPort {
  host: string;
  port?: number;
}

// The default ports of RFC 7065: 3478 for turn:, 5349 for turns:.
const TURN_DEFAULT_PORT = 3478;
const TURNS_DEFAULT_PORT = 5349;

/** The form of an allowed-relays entry, as a refusal of one states it. */
export const ALLOWED_RELAY_FORM =
  "a host and an optional port from 1 to 65535, for example " +
  "relay.example.org or relay.example.org:443";

// `host`, `host:port`, `[v6]` or `[v6]:port`, with the host characters a turn
// url admits; undefined for anything else, a url with a scheme included.
function parseRelayHostAndPort(text: string): RelayHostAndPort | undefined {
  const match = /^(\[[0-9a-f:.]+\]|[^\s:?@/#[\]]+)(?::(\d{1,5}))?$/i.exec(text);
  if (match === null) return undefined;
  const host = (match[1] ?? "").toLowerCase().replace(/\.+$/, "");
  if (host === "") return undefined;
  if (match[2] === undefined) return { host };
  const port = Number(match[2]);
  return port >= 1 && port <= 65535 ? { host, port } : undefined;
}

/**
 * The relay a TURN url names: its host and its port, the scheme's default
 * port where the url names none. `undefined` for a url the grammar of
 * {@link TurnUrlSchema} does not admit.
 */
export function turnUrlRelay(url: string): RelayHostAndPort | undefined {
  const scheme = /^turns?:/.exec(url)?.[0];
  if (scheme === undefined) return undefined;
  const queryStart = url.indexOf("?");
  const relay = parseRelayHostAndPort(
    url.slice(scheme.length, queryStart === -1 ? undefined : queryStart),
  );
  if (relay === undefined) return undefined;
  return {
    host: relay.host,
    port:
      relay.port ??
      (scheme === "turns:" ? TURNS_DEFAULT_PORT : TURN_DEFAULT_PORT),
  };
}

/**
 * The `stun:` url a TURN url names, the same host and port: for a `turn:` url
 * that runs over UDP, where every `transport` parameter it sets is `udp`, since
 * a relay answers a STUN Binding request on its UDP port. A host written with
 * a trailing dot keeps it, so the stun host resolves as the TURN host does,
 * outside the DNS search list. `undefined` for a
 * `turns:` url, a url setting any other transport, and a url {@link turnUrlRelay}
 * does not admit.
 */
export function turnUrlStunUrl(url: string): string | undefined {
  if (!url.startsWith("turn:")) return undefined;
  if (!turnUrlTransports(url).every((value) => value === "udp"))
    return undefined;
  const relay = turnUrlRelay(url);
  if (relay === undefined) return undefined;
  const queryStart = url.indexOf("?");
  const hostAndPort = url.slice(
    "turn:".length,
    queryStart === -1 ? undefined : queryStart,
  );
  const absolute = /\.(?::\d+)?$/.test(hostAndPort) ? "." : "";
  return `stun:${relay.host}${absolute}:${relay.port}`;
}

/**
 * Whether a run may use the TURN relay at `url` under `allowedRelays`: every
 * url when the setting is unset, else a url whose host an entry names, on
 * the entry's port when it names one. No name is resolved.
 */
export function turnUrlIsAllowed(
  url: string,
  allowedRelays: ReadonlyArray<string> | undefined,
): boolean {
  if (allowedRelays === undefined) return true;
  const relay = turnUrlRelay(url);
  if (relay === undefined) return false;
  return relayIsAllowed(relay, allowedRelays);
}

/**
 * Whether `allowedRelays` admits a TURN relay on `host` on some port: every
 * host when the setting is unset, else a host an entry names, whatever port
 * the entry names. For a relay whose port is not known yet, such as the one a
 * provider `turn` entry's mint will name.
 */
export function turnHostIsAllowed(
  host: string,
  allowedRelays: ReadonlyArray<string> | undefined,
): boolean {
  if (allowedRelays === undefined) return true;
  return allowedRelays.some(
    (entry) => parseRelayHostAndPort(entry)?.host === host,
  );
}

function relayIsAllowed(
  relay: RelayHostAndPort,
  allowedRelays: ReadonlyArray<string>,
): boolean {
  return allowedRelays.some((entry) => {
    const allowed = parseRelayHostAndPort(entry);
    return (
      allowed !== undefined &&
      allowed.host === relay.host &&
      (allowed.port === undefined || allowed.port === relay.port)
    );
  });
}

const WSS_DEFAULT_PORT = 443;

/**
 * The relay a WebSocket relay url names: its host, lowercase with no trailing
 * dot, and its port, 443 where the url names none. `undefined` for a url
 * {@link webSocketRelayUrlSchema} does not admit.
 */
export function webSocketRelayUrlRelay(
  url: string,
): RelayHostAndPort | undefined {
  if (webSocketRelayUrlProblem(url) !== undefined) return undefined;
  const parsed = new URL(url);
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  if (host === "") return undefined;
  return {
    host,
    port: parsed.port === "" ? WSS_DEFAULT_PORT : Number(parsed.port),
  };
}

/**
 * Whether a run may use the WebSocket relay at `url` under `allowedRelays`,
 * by the rule {@link turnUrlIsAllowed} applies to a TURN url: every url when
 * the setting is unset, else a url whose host an entry names, on the entry's
 * port when it names one. No name is resolved.
 */
export function webSocketRelayUrlIsAllowed(
  url: string,
  allowedRelays: ReadonlyArray<string> | undefined,
): boolean {
  if (allowedRelays === undefined) return true;
  const relay = webSocketRelayUrlRelay(url);
  if (relay === undefined) return false;
  return relayIsAllowed(relay, allowedRelays);
}

/**
 * An allowed-relays entry as the setting holds it: trimmed, its host
 * lowercase with no trailing dot, and its port when it names one.
 * `undefined` for text not of {@link ALLOWED_RELAY_FORM}, a url with a
 * scheme included, or text holding a comma, which separates the entries of
 * `alcove config set connection.allowed_relays=`.
 */
export function normalizeAllowedRelay(text: string): string | undefined {
  if (text.includes(",")) return undefined;
  const relay = parseRelayHostAndPort(text.trim());
  if (relay === undefined) return undefined;
  return relay.port === undefined ? relay.host : `${relay.host}:${relay.port}`;
}

/**
 * One `connection.allowed_relays` entry: text of {@link ALLOWED_RELAY_FORM},
 * parsed to its {@link normalizeAllowedRelay} form.
 */
export const AllowedRelaySchema = z.string().transform((entry, ctx) => {
  const normalized = normalizeAllowedRelay(entry);
  if (normalized === undefined) {
    ctx.addIssue({
      code: "custom",
      message: `each allowed_relays entry must be ${ALLOWED_RELAY_FORM}, with no turn: or turns: scheme`,
    });
    return z.NEVER;
  }
  return normalized;
});

// --- Relay registrar ---------------------------------------------------------

/**
 * The registrar of the relay this party's own `turn` entries name
 * (docs/spec/RELAY_REGISTRAR.md): where a run registers the relay key
 * derived from each rotated shared secret, and the exchange id the key is held
 * under. It holds no credential: the relay-owner token is asked for when the
 * exchange is enrolled and is never stored.
 */
export interface RelayRegistrar {
  /** The registrar's `https://` address, held as its origin. */
  url: string;
  /** The exchange id the registrar holds this exchange's relay key under. */
  exchangeId: string;
}

/** Upper bound on {@link RelayRegistrar.url}, in UTF-16 code units. */
export const MAX_RELAY_REGISTRAR_URL_LENGTH = 1024;

const RELAY_REGISTRAR_URL_FORM =
  "an https:// url naming only a host and an optional port from 1 to 65535, " +
  "for example https://registrar.example.org";

// Why `url` cannot name a registrar, or undefined when it can: it may differ
// from its origin only by letter case, an explicit port 443 and one trailing
// slash. The url is never repeated, since one holding a user may hold a
// password.
function relayRegistrarUrlProblem(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return `is not a url; write it as ${RELAY_REGISTRAR_URL_FORM}`;
  }
  if (parsed.protocol !== "https:")
    return `must be ${RELAY_REGISTRAR_URL_FORM}`;
  if (parsed.username !== "" || parsed.password !== "")
    return `names a user; write it as ${RELAY_REGISTRAR_URL_FORM}`;
  if (parsed.port === "0")
    return `names port 0; write it as ${RELAY_REGISTRAR_URL_FORM}`;
  // `href` keeps an empty `?` or `#`, which leave `search` and `hash` empty.
  if (parsed.href !== `${parsed.origin}/`)
    return `has a path, query, or fragment; write it as ${RELAY_REGISTRAR_URL_FORM}`;
  const written = (url.endsWith("/") ? url.slice(0, -1) : url).toLowerCase();
  if (written !== parsed.origin && written !== `${parsed.origin}:443`)
    return `must be written as ${RELAY_REGISTRAR_URL_FORM}`;
  return undefined;
}

// A registrar url as its origin: lower-case host, no default port and no
// trailing slash. Applied only to a url relayRegistrarUrlProblem accepts.
function relayRegistrarOrigin(url: string): string {
  return new URL(url).origin;
}

/**
 * The validator of a {@link RelayRegistrar}: an `https://` url naming only a
 * host and an optional port, parsed to its origin, and an exchange id the
 * registrar takes.
 */
export const RelayRegistrarSchema: z.ZodType<RelayRegistrar> = z.strictObject(
  {
    url: relayRegistrarUrlSchema(
      "relay_registrar.url",
      MAX_RELAY_REGISTRAR_URL_LENGTH,
    ),
    exchangeId: relayExchangeIdSchema("relay_registrar.exchange_id"),
  },
  {
    error: (issue) =>
      issue.code === "unrecognized_keys"
        ? `relay_registrar has no ${issue.keys.length === 1 ? "key" : "keys"} ` +
          `${issue.keys.join(", ")}; it holds only url and exchange_id`
        : undefined,
  },
);

/**
 * Whether `turn` holds an entry whose credential a run mints from the shared
 * secret: a server entry that sets no username or credential. A provider
 * entry is not one: its credential comes from the provider.
 */
export function hasMintedTurnEntry(
  turn: WebRTCConnectionConfig["turn"],
): boolean {
  return turnServerEntries(turn).some(
    (server) => server.credential === undefined,
  );
}

// --- Connection config -------------------------------------------------------

/** Connection configuration for a WebRTC exchange. */
export interface WebRTCConnectionConfig {
  channel: "webrtc";
  server: WebRTCServer;
  /**
   * `inviter` | `acceptor`. Derives this party's deterministic PeerJS peer ID
   * from the shared secret, so both parties reach each other with no
   * out-of-band address exchange. A peer-addressing concern, not a PSI
   * sender/receiver role, hence its home here rather than the top-level
   * `authentication` block. The CLI transport reads it: the two parties must
   * disagree, since each registers under the id the other dials.
   */
  role?: "inviter" | "acceptor";
  /**
   * STUN servers for ICE candidate gathering; each entry is a `stun:` or
   * `stuns:` URI followed by a host.
   */
  stun?: string[];
  /**
   * TURN servers for relaying when no direct path can be found, and relay
   * providers a run mints servers from in the entry's place.
   */
  turn?: TurnEntry[];
  /**
   * The relay named by the invitation this connection was accepted from. A
   * run lists its TURN urls after {@link turn} and its STUN urls after
   * {@link stun}, with the TURN credential minted from the shared secret,
   * and enrolls at its `registrar`, when it names one, before it dials if the
   * relay it allocates on is one this locator names and takes the minted
   * credential, or if it dials this locator's `websocket` url under the id
   * derived from the secret (`runEnrollsAtInvitationRegistrar` in
   * relayCredential.ts). Its `websocket` url is listed after
   * {@link websocketRelay}, proven under its `websocketExchangeId` where it
   * names one.
   */
  invitationRelay?: RelayLocator;
  /**
   * The TURN and WebSocket relays a run may use, each a host and an optional
   * port. A run allocates on, enrolls at the registrar of, and names in the
   * invitations it creates only the {@link turn} and {@link invitationRelay}
   * TURN urls an entry names (`turnUrlIsAllowed`), and lists and names only
   * the {@link websocketRelay} and invitation WebSocket relay urls an entry
   * names (`webSocketRelayUrlIsAllowed`). Unset, every listed relay is used.
   */
  allowedRelays?: string[];
  /**
   * The registrar of the relay this party's own {@link turn} entries name,
   * where a run registers the relay key derived from each rotated shared
   * secret, whether or not an {@link invitationRelay} is listed beside it.
   * Requires a `turn` entry that sets no username or credential.
   */
  relayRegistrar?: RelayRegistrar;
  /**
   * The `wss://` address of this party's own WebSocket relay
   * (docs/spec/WEBSOCKET_RELAY.md), which a run proves the exchange's relay
   * key to with a proof made from the shared secret, under
   * {@link relayRegistrar}'s exchange id when one is set and otherwise the id
   * derived from the secret (docs/spec/RELAY_CREDENTIALS.md, "The WebSocket relay
   * proof"). An invitation this party creates names it as its relay
   * locator's `websocket` where {@link allowedRelays} keeps it, with
   * {@link relayRegistrar}'s exchange id as its `websocketExchangeId` where
   * one is set.
   */
  websocketRelay?: string;
  options?: SharedOptions;
  /**
   * Opaque key-value map passed verbatim to the underlying transport library.
   * Keys and values are defined by the connection implementation package.
   * @-file pathing is supported.
   */
  providerOptions?: Record<string, unknown>;
}

/** Connection configuration for an SFTP exchange. */
export interface SFTPConnectionConfig {
  channel: "sftp";
  server: SFTPServer;
  /**
   * The `wss://` url of the SFTP relay in front of {@link server}, which
   * `alcove invite` names in the invitation in place of an absent
   * `--sftp-relay`, so a partner using the web app can reach the server.
   * Refused by the rule that refuses `--sftp-relay` (`sftpRelayUrlRefusal`,
   * sftpRelayUrl.ts). A run connects over SSH and does not read it.
   */
  sftpRelay?: string;
  options?: FileSyncOptions;
  /**
   * Opaque key-value map passed verbatim to the underlying transport library.
   * @-file pathing is supported.
   */
  providerOptions?: Record<string, unknown>;
}

/**
 * Connection configuration for an exchange over a locally-mounted folder.
 * Both parties must have read/write access to the same directory (e.g. a
 * network share mounted by IT that is backed by an SFTP server). The
 * `-hello-<n>.json`/`-lock.json`/message-`.json` protocol is identical to the SFTP
 * channel; no SSH connection is made. Use `file://` URLs with the CLI.
 *
 * Shared-secret authentication applies in the same way as the `sftp` channel:
 * the shared secret in `.alcove.key` authenticates the exchange partner. This
 * matters because the remote end may be accessing the same storage over SFTP
 * rather than a local mount, so filesystem permissions alone do not guarantee
 * the partner's identity.
 */
export interface FileDropConnectionConfig {
  channel: "filedrop";
  /**
   * Absolute path to the shared directory (Unix or Windows) used in shared
   * mode. Mutually exclusive with the {@link inboundPath}/{@link outboundPath}
   * pair; exactly one of the two forms must be given.
   */
  path?: string;
  /**
   * Absolute path to the inbound (peer-written) directory for a split-directory
   * exchange: this party reads the peer's files here and writes its own to
   * {@link outboundPath}. Set together with `outboundPath`; mutually exclusive
   * with `path`, and requires retain mode.
   */
  inboundPath?: string;
  /**
   * Absolute path to the outbound (self-written) directory for a
   * split-directory exchange; the companion to {@link inboundPath}. Must differ
   * from it.
   */
  outboundPath?: string;
  options?: FileSyncOptions;
  // No providerOptions: LocalFSClient has no underlying transport library to
  // pass opaque options to, unlike SSH2SFTPClientAdapter.
}

/** Connection configuration for an exchange. Discriminated by `channel`. */
export type ConnectionConfig =
  WebRTCConnectionConfig | SFTPConnectionConfig | FileDropConnectionConfig;

/**
 * A connection as a configuration may state it before `alcove invite` has run:
 * an sftp or webrtc server whose create-mode `provision` block has not yet
 * supplied its `host`. Only the invite that supplies the host reads this
 * shape; a command that connects reads {@link ConnectionConfig}.
 */
export type ConnectionConfigAwaitingAddress =
  | (Omit<WebRTCConnectionConfig, "server"> & {
      server: ServerAwaitingAddress<WebRTCServer>;
    })
  | (Omit<SFTPConnectionConfig, "server"> & {
      server: ServerAwaitingAddress<SFTPServer>;
    })
  | FileDropConnectionConfig;

/** Whether the connection names its server's host, or has no server. */
export function statesServerHost(
  connection: ConnectionConfigAwaitingAddress,
): connection is ConnectionConfig {
  return (
    connection.channel === "filedrop" || connection.server.host !== undefined
  );
}

/**
 * The refusal of a create-mode server block with no `host`, by any reader that
 * needs the address, rendered after the `connection.server.host` path.
 */
export const UNALLOCATED_SERVER_HOST_MESSAGE =
  "the server this configuration's create-mode server.provision block " +
  "makes has no address yet; run 'alcove invite' with this configuration, " +
  "which creates the server and writes its address here";

// These intermediate schemas are intentionally left without z.ZodType<T>
// annotations: z.discriminatedUnion requires a concrete ZodObject, and the
// explicit annotation would widen the type to ZodType<T>, breaking it.
// Type safety is enforced at the ConnectionConfigSchema level instead.

/**
 * Name the keys a webrtc connection does not define.
 *
 * Validation runs on the camelized shape, so the keys here are the camelCase
 * form of whatever the file held; the parse names each one back the way the
 * document writes it (`unreadKeys.ts`, `unrecognizedKeysAsWritten`), which is
 * the spelling an operator can search their own file for.
 */
function unknownWebRtcKeysMessage(keys: ReadonlyArray<string>): string {
  const sftpRelayKeys = keys.filter(isSftpRelayKey);
  const misspelledKeys = keys.filter((key) => !isSftpRelayKey(key));
  const named = misspelledKeys.join(", ");
  const parts = [
    ...sftpRelayKeys.map((key) => sftpRelayOnSftpOnlyMessage(key)),
    ...(misspelledKeys.length === 0
      ? []
      : [
          misspelledKeys.length === 1
            ? `a webrtc connection has no key ${named}; correct the spelling or remove it`
            : `a webrtc connection has no keys ${named}; correct the spelling or remove them`,
        ]),
  ];
  return parts.join("; ");
}

function isSftpRelayKey(key: string): boolean {
  return key === "sftp_relay" || key === "sftpRelay";
}

function sftpRelayOnSftpOnlyMessage(key: string): string {
  return `${key} applies to an sftp connection only; remove it`;
}

/**
 * `strictObject`, unlike the sibling channel members: `allowed_relays` decides
 * which relays a run contacts, so a misspelled or misplaced key must reject at
 * parse rather than drop and leave the run on relays the operator did not
 * choose. {@link AuthenticationSchema} is strict for the same reason, and
 * EXCHANGE_FILE.md records what both cost an older reader.
 */
const webRtcConnectionConfigSchema = (read: RelayUrlRead) =>
  z.strictObject(
    {
      channel: z.literal("webrtc"),
      server: WebRTCServerSchema,
      role: z.enum(["inviter", "acceptor"]).optional(),
      stun: (read === "keep"
        ? keptRelayUrlListSchema("stun")
        : relayUrlListSchema("stun")
      ).optional(),
      turn: turnEntryListSchema(read).optional(),
      invitationRelay: connectionRelayLocatorSchema(read).optional(),
      allowedRelays: z.array(AllowedRelaySchema).optional(),
      relayRegistrar: RelayRegistrarSchema.optional(),
      websocketRelay: WebSocketRelayUrlSchema.optional(),
      options: SharedOptionsSchema.optional(),
      providerOptions: z.record(z.string(), z.unknown()).optional(),
    },
    {
      error: (issue) =>
        issue.code === "unrecognized_keys"
          ? unknownWebRtcKeysMessage(issue.keys)
          : undefined,
    },
  );

const SFTPConnectionConfigSchema = z.object({
  channel: z.literal("sftp"),
  server: SFTPServerSchema,
  sftpRelay: sftpRelayUrlSchema("sftp_relay").optional(),
  options: FileSyncOptionsSchema.optional(),
  providerOptions: z.record(z.string(), z.unknown()).optional(),
});

// An absolute filedrop directory path: Unix/UNC-forward-slash, a Windows drive
// letter (C:\ or C:/), or a Windows UNC (\\server\share). Shared by the single
// `path` and both halves of the split inbound/outbound pair so all three follow
// the identical absolute-path rule.
const filedropPathSchema = z
  .string()
  .min(1)
  .refine(
    (p) =>
      p.startsWith("/") || // Unix or UNC with forward slashes
      /^[A-Za-z]:[/\\]/.test(p) ||
      p.startsWith("\\\\"),
    { message: "path must be an absolute path" },
  );

const FileDropConnectionConfigSchema = z.object({
  channel: z.literal("filedrop"),
  sftpRelay: z
    .never({ error: () => sftpRelayOnSftpOnlyMessage("sftpRelay") })
    .optional(),
  path: filedropPathSchema.optional(),
  inboundPath: filedropPathSchema.optional(),
  outboundPath: filedropPathSchema.optional(),
  options: FileSyncOptionsSchema.optional(),
});

// The directory fields of a file-sync connection: at the top level for
// filedrop, under `server` for sftp; undefined for webrtc.
function connectionDirectories(
  conn: ConnectionConfigAwaitingAddress,
): FileSyncDirectories | undefined {
  switch (conn.channel) {
    case "sftp":
      return fileSyncDirectories(conn.channel, conn.server);
    case "filedrop":
      return fileSyncDirectories(conn.channel, conn);
    default:
      return undefined;
  }
}

function retainsFiles(conn: ConnectionConfigAwaitingAddress): boolean {
  return (
    (conn.channel === "sftp" || conn.channel === "filedrop") &&
    conn.options?.retainFiles === true
  );
}

const awaitingAddressSchema = (
  read: RelayUrlRead,
): z.ZodType<ConnectionConfigAwaitingAddress> =>
  z
    .discriminatedUnion("channel", [
      webRtcConnectionConfigSchema(read),
      SFTPConnectionConfigSchema,
      FileDropConnectionConfigSchema,
    ])
    // The registrar holds the key this party's own minted turn entries sign
    // with, so one named with no such entry registers a key no run presents.
    .refine(
      (conn) =>
        !(
          conn.channel === "webrtc" &&
          conn.relayRegistrar !== undefined &&
          !hasMintedTurnEntry(conn.turn)
        ),
      {
        message:
          "relay_registrar registers the key this party's own turn entries " +
          "mint their credential from, so it requires a turn entry that sets " +
          "no username or credential",
      },
    )
    // File-sync directory mode (filedrop and sftp). A directory is given either
    // as a single shared path or as a split inbound/outbound pair, never both and
    // never just one half; a configured outbound directory (split mode) requires
    // retain mode; and the two directories must differ, by the rule each
    // channel's open() applies (fileSyncDirectories.ts).
    .refine((conn) => directoryFormsAreExclusive(connectionDirectories(conn)), {
      message:
        "set either a single shared folder (path / server.path) or the " +
        "inbound_path/outbound_path pair, not both",
    })
    .refine((conn) => splitDirectoriesAreWhole(connectionDirectories(conn)), {
      message:
        "inbound_path and outbound_path must be set together; a split " +
        "directory needs both halves",
    })
    .refine((conn) => splitDirectoriesDiffer(connectionDirectories(conn)), {
      message: "inbound_path and outbound_path must differ",
    })
    .refine(
      (conn) =>
        !namesSplitDirectories(connectionDirectories(conn)) ||
        retainsFiles(conn),
      {
        message:
          "a separate outbound directory (inbound_path/outbound_path) requires " +
          "retain_files: true",
      },
    )
    .refine(
      (conn) =>
        filedropNamesDirectory(conn.channel, connectionDirectories(conn)),
      {
        message:
          "filedrop requires a directory: set path, or both inbound_path and " +
          "outbound_path",
      },
    );

/**
 * Whether a connection is anything but an sftp or webrtc server block with a
 * create-mode `provision` and no `host`. Runs beside the connection's other
 * issues, so it reads only the fields it needs from a value that may be
 * partly invalid.
 */
function statesCreatedServerHost(
  connection: ConnectionConfigAwaitingAddress,
): connection is ConnectionConfig {
  if (connection.channel !== "sftp" && connection.channel !== "webrtc")
    return true;
  const server: unknown = connection.server;
  if (typeof server !== "object" || server === null) return true;
  return (
    (server as { host?: unknown }).host !== undefined ||
    !statesCreateModeProvision(server)
  );
}

/**
 * A connection block's schema for a command that connects: a create-mode
 * server block with no `host` is refused with
 * {@link UNALLOCATED_SERVER_HOST_MESSAGE}, listed with the block's other
 * issues.
 */
export const ConnectionConfigSchema: z.ZodType<ConnectionConfig> =
  connectionConfigSchema("refuse");

/**
 * {@link ConnectionConfigSchema} for the exchange file a web record has
 * already stored, and for nothing else: a `stun` or `turn` list, or one of
 * the `invitation_relay`'s, holding a url the block's own schema refuses is
 * kept exactly as stored, unsplit, rather than refused, so the record still
 * loads and its reader holds its runs while the url stands.
 * {@link safeParseConnectionRelayUrls} finds the url. Every other rule holds.
 */
export const StoredRecordConnectionConfigSchema: z.ZodType<ConnectionConfig> =
  connectionConfigSchema("keep");

function connectionConfigSchema(
  read: RelayUrlRead,
): z.ZodType<ConnectionConfig> {
  return awaitingAddressSchema(read).refine(statesCreatedServerHost, {
    path: ["server", "host"],
    message: UNALLOCATED_SERVER_HOST_MESSAGE,
    ...SERVER_HOST_REQUIREMENT_WHEN,
  });
}

const AwaitingAddressSchema = awaitingAddressSchema("refuse");

// --- Parse -------------------------------------------------------------------

/**
 * Parse and validate a raw value as a {@link ConnectionConfig}, without
 * throwing. Snake_case keys are converted to camelCase before validation, so
 * JSON/YAML from disk can be passed directly. Honors the "safe" contract for
 * the `camelizeKeys` bounds too -- see {@link safeParseCamelized}.
 *
 * Note: @-file references in credential fields (e.g. `password`, `privateKey`)
 * are not resolved here. Apply `readAtSignFile` (or equivalent) to those fields
 * before calling this function.
 */
export function safeParseConnectionConfig(raw: unknown) {
  return safeParseCamelized(ConnectionConfigSchema, raw);
}

/**
 * Non-throwing parse of a connection block that may leave a create-mode
 * server's `host` out, for `alcove invite`, which supplies it; every other
 * rule of {@link safeParseConnectionConfig} holds.
 */
export function safeParseConnectionConfigAwaitingAddress(raw: unknown) {
  return safeParseCamelized(AwaitingAddressSchema, raw);
}

// The relay url lists of a connection block alone, refused as the block's own
// schema refuses them; every other key of the block is left unread.
const ConnectionRelayUrlsSchema = z.object({
  stun: relayUrlListSchema("stun").optional(),
  turn: z
    .array(z.unknown())
    .superRefine((entries, ctx) => {
      entries.forEach((entry, index) => {
        const url = serverEntryUrl(entry);
        if (url === undefined) return;
        for (const message of readRelayUrlValue(url, "turn", index).refusals)
          ctx.addIssue({
            code: "custom",
            message,
            path: [index, "url"],
            input: url,
            params: RELAY_URL_REFUSAL_PARAMS,
          });
      });
    })
    .optional(),
  invitationRelay: z
    .object({
      stun: relayUrlList("stun", "refuse").optional(),
      turn: relayUrlList("turn", "refuse").optional(),
    })
    .optional(),
});

/**
 * Non-throwing check of the relay url lists of `raw`, a connection block:
 * its `stun` and `turn` lists and its `invitation_relay`'s, each refused as
 * {@link ConnectionConfigSchema} refuses it, a url that is not valid or one
 * past a list's limit named by its position. For a command that reads no
 * other setting of the block; a command that connects reads the whole block.
 */
export function safeParseConnectionRelayUrls(raw: unknown) {
  return safeParseCamelized(ConnectionRelayUrlsSchema, raw);
}

/**
 * Parse and validate a raw value as {@link FileSyncOptions}, without throwing.
 * Snake_case keys are converted to camelCase before validation; already-
 * camelCase objects (e.g. from {@link applyConnectionOverrides}) are accepted
 * unchanged. Honors the "safe" contract for the `camelizeKeys` bounds too
 * -- see {@link safeParseCamelized}.
 */
export function safeParseFileSyncOptions(raw: unknown) {
  return safeParseCamelized(FileSyncOptionsSchema, raw);
}

/**
 * Resolves retain mode's implications on a {@link FileSyncOptions} block:
 * `retainFiles: true` turns on `locklessRendezvous` and `timestampInFilename`
 * when the caller left either unset, so stating retain alone is enough. An
 * explicit `false` is left untouched, so the contradiction reaches
 * {@link FileSyncOptionsSchema}'s refines rather than being silently corrected;
 * callers still validate the result.
 *
 * The single home for the implication: the CLI's `--retain-files` and the
 * console's authoring surface both call it rather than restating the rule, so
 * the trio a composed config holds does not depend on which surface wrote it.
 * Returns the argument unchanged when retain mode is off or both implications
 * are already stated.
 */
export function withRetainModeImplications<T extends FileSyncOptions>(
  options: T,
): T {
  if (options.retainFiles !== true) return options;
  if (
    options.locklessRendezvous !== undefined &&
    options.timestampInFilename !== undefined
  )
    return options;
  return {
    ...options,
    ...(options.locklessRendezvous === undefined
      ? { locklessRendezvous: true }
      : {}),
    ...(options.timestampInFilename === undefined
      ? { timestampInFilename: true }
      : {}),
  };
}

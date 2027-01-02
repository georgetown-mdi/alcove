// The catalog of failure causes every front end names the same way. It holds
// the facts and one plain sentence per cause saying what happened; each app
// binds its own remedy (a CLI flag, a console control) through a total map
// keyed on FailureCauseKind, so a cause added here fails to compile in an app
// that has no remedy for it. No flag, control or command name belongs here; a
// remedy every app states alike, naming none, is here for the apps to share.

import { HOST_KEY_FINGERPRINT_REGEX } from "@alcove/connection-settings/connection";
import { DEFAULT_PEER_INACTIVITY_TIMEOUT_MS } from "@alcove/connection-settings/waitDefaults";
import {
  TURN_PROVIDERS,
  TURN_KEY_REFUSED_STATUSES,
  TURN_PROVIDER_NAMES,
} from "@alcove/connection-settings/turnProviders";
import { ConnectionError, RoundSetLimitError } from "@alcove/errors/errors";
import {
  annotate,
  annotationKey,
  annotationOf,
} from "@alcove/errors/failureAnnotation";
import { LOCAL_CHECK_CAUSE_SENTENCES } from "./checkProblem.ts";
import { formatCount } from "./formatCount.ts";
import { localTimeText } from "./localTime.ts";
import { singlePassCeilingBreach, valueSlots } from "./singlePassSize.ts";

import type { TurnProviderEntry } from "@alcove/connection-settings/connection";
import type { RoundSetLimitReason } from "@alcove/errors/errors";
import type { LocalCheckCauseKind } from "./checkProblem.ts";
import type { SinglePassPartySize } from "./singlePassSize.ts";

/** Every {@link PartnerMeetingChannel}. */
export const PARTNER_MEETING_CHANNELS = ["filedrop", "sftp", "webrtc"] as const;

/** Where the two parties were to meet when a partner did not arrive. */
export type PartnerMeetingChannel = (typeof PARTNER_MEETING_CHANNELS)[number];

/** The channels whose two parties meet in folders. */
export const FILE_SYNC_CHANNELS = ["filedrop", "sftp"] as const;

/** What a wait an {@link InactivityLimit} bounds was for. */
export const INACTIVITY_WAITS = [
  "message",
  "delivery",
  "file-operation",
] as const;

/** One of {@link INACTIVITY_WAITS}. */
export type InactivityWait = (typeof INACTIVITY_WAITS)[number];

/** Every {@link InactivityLimit}. */
export const INACTIVITY_LIMITS = [
  "setting",
  "setting-under-record-counts",
  "record-counts",
] as const;

/**
 * Where the limit a wait reached came from: the operator's inactivity setting,
 * whether set or at its default (`setting`), that setting where it is set and
 * ended a wait the record counts would have made longer
 * (`setting-under-record-counts`), or the wait an exchange set from the two
 * parties' record counts (`record-counts`).
 */
export type InactivityLimit = (typeof INACTIVITY_LIMITS)[number];

/**
 * The display cap on a path a failure cause states: Linux's `PATH_MAX`, so a
 * deep path is not cut at the per-value default.
 */
export const FAILURE_CAUSE_PATH_MAX_LENGTH = 4096;

/** Every {@link FolderMissingCode}. */
export const FOLDER_MISSING_CODES = ["ENOENT", "ENOTDIR"] as const;

/** The errno codes a missing or unusable shared folder is reported under. */
export type FolderMissingCode = (typeof FOLDER_MISSING_CODES)[number];

/** The network error codes under which no connection to a host was made. */
export const NO_CONNECTION_CODES = [
  "ECONNREFUSED",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
] as const;

/** The network error codes under which a host name did not resolve. */
export const NAME_NOT_RESOLVED_CODES = ["ENOTFOUND", "EAI_AGAIN"] as const;

/**
 * Why a relay registrar did not answer, by class:
 *
 * - `no-connection`: no connection to its host and port was made;
 * - `name-not-resolved`: its host name did not resolve to an address;
 * - `no-answer`: the connection was reset, or the request timed out, before
 *   it answered.
 */
export type RelayRegistrarUnreachableFailure =
  | {
      readonly failure: "no-connection";
      readonly code: (typeof NO_CONNECTION_CODES)[number];
    }
  | {
      readonly failure: "name-not-resolved";
      readonly code: (typeof NAME_NOT_RESOLVED_CODES)[number];
    }
  | { readonly failure: "no-answer"; readonly code: "ECONNRESET" }
  | {
      readonly failure: "no-answer";
      /** The request's timeout, which ran out with no answer. */
      readonly timedOutMs: number;
    };

/**
 * Why an SFTP server was not reached, in the classes a relay registrar's
 * failure takes: `timedOutMs` is the connect timeout, which ran out before
 * the server completed the connection.
 */
export type SftpServerUnreachableFailure = Exclude<
  RelayRegistrarUnreachableFailure,
  { readonly code: "ECONNRESET" }
>;

/** What a refused SFTP sign-in offered the server. */
export const SFTP_SIGN_IN_CREDENTIALS = [
  "password",
  "key",
  "password-and-key",
] as const;

/** One of {@link SFTP_SIGN_IN_CREDENTIALS}. */
export type SftpSignInCredential = (typeof SFTP_SIGN_IN_CREDENTIALS)[number];

/**
 * A partner hello nobody had answered, which a file-sync run ignored at
 * start-up as older than its ignore-files-older-than age.
 */
export interface IgnoredUnansweredHello {
  /** The youngest such hello's age at start-up. */
  readonly ageMs: number;
  /** The window that hello was older than. */
  readonly windowMs: number;
}

/** Every {@link SetOverLimitStage}. */
export const SET_OVER_LIMIT_STAGES = [
  "before-contact",
  "after-terms",
  "in-round",
] as const;

/**
 * When a set of this party's own was refused: at the start of an exchange,
 * before contact; after the terms exchange, before any linkage key was sent;
 * or inside a round, before the set was sent.
 */
export type SetOverLimitStage = (typeof SET_OVER_LIMIT_STAGES)[number];

/** Every {@link RoundSetScope}. */
export const ROUND_SET_SCOPES = [
  "first-key",
  "every-key",
  "widest-key",
] as const;

/**
 * Which rounds a first-round refusal's figure covers: at least that many
 * values for the first key, exactly that many for every key of a count-only
 * exchange, or exactly that many for the widest key of a count-only exchange
 * whose keys differ in width.
 */
export type RoundSetScope = (typeof ROUND_SET_SCOPES)[number];

/**
 * What a set-over-limit cause found: a count over a limit, or no count.
 *
 * - `set-maximum`: more values than one PSI set can hold.
 * - `partner-ceiling`: more values than the partner stated it can receive.
 * - `uncounted`: the first round's values could not be counted.
 */
export type SetOverLimitFailure =
  | {
      readonly limit: "set-maximum" | "partner-ceiling";
      readonly valueCount: number;
      readonly limitValues: number;
      /** The rounds the count covers; unset for one linkage key's set. */
      readonly scope?: RoundSetScope;
    }
  | { readonly limit: "uncounted" };

/** Every frame a single-pass exchange can refuse as over one message. */
export const SINGLE_PASS_FRAMES = ["reply", "request"] as const;

/**
 * What a single-pass-over-limit cause found.
 *
 * - `browser-dataset`: this browser party's declared records across the
 *   linkage keys exceed the single-pass limit, before contact.
 * - `value-slots`: either party's declared value slots exceed the single-pass
 *   limit of an exchange with a browser, at the terms exchange.
 * - `frame`: a single-pass frame came to more bytes than one encrypted message
 *   on a file-sync connection can hold.
 * - `distinct-values`: this party's records give more distinct values than one
 *   single-pass set can hold.
 *
 * A `fansOut` fact is set where a step that splits values or expands a key
 * raises that party's count. `cascadeFits` is set where the terms and the
 * declared counts show that cascade would fit: both parties' sets for
 * `value-slots`, this party's alone for `browser-dataset`, as the partner's
 * count is unknown before contact.
 */
export type SinglePassOverLimitFailure =
  | {
      readonly limit: "browser-dataset";
      readonly recordCount: number;
      readonly linkageKeyCount: number;
      readonly fansOut?: true;
      readonly cascadeFits?: true;
    }
  | {
      readonly limit: "value-slots";
      readonly local: SinglePassPartySize;
      readonly partner: SinglePassPartySize;
      readonly limitSlots: number;
      readonly localFansOut?: true;
      readonly partnerFansOut?: true;
      readonly cascadeFits?: true;
    }
  | {
      readonly limit: "frame";
      readonly frame: (typeof SINGLE_PASS_FRAMES)[number];
      readonly frameBytes: number;
      readonly limitBytes: number;
    }
  | { readonly limit: "distinct-values"; readonly limitValues: number };

/**
 * What a matches-over-limit cause found: a round's grouping, or a single-pass
 * resolved table with its count and the most one message holds.
 */
export type MatchesOverLimitFailure =
  | { readonly list: "grouping" }
  | {
      readonly list: "resolved";
      readonly matchCount: number;
      readonly limitMatches: number;
    };

/** Every point at which an expired shared secret is refused. */
export const SHARED_SECRET_EXPIRED_STAGES = [
  "before-handshake",
  "before-next-saved",
] as const;

/** Every way a relay key registration ends but one that can be made again. */
export const RELAY_REGISTRATION_FAILURES = [
  "other-key",
  "request-refused",
  "key-not-kept",
] as const;

/**
 * Why the relay registrar does not hold this exchange's current relay key:
 *
 * - `other-key`: it refused the registration, since it holds a key other than
 *   the one that signed it;
 * - `request-refused`: it refused the request itself;
 * - `key-not-kept`: the secret whose key it holds was replaced and is not
 *   kept, so nothing can sign a registration;
 * - `not-confirmed`: it did not confirm the registration, which can be made
 *   again. `nextRunRetries` is set where the run is over and the next one
 *   makes it.
 */
export type RelayKeyNotRegisteredFailure =
  | { readonly failure: (typeof RELAY_REGISTRATION_FAILURES)[number] }
  | { readonly failure: "not-confirmed"; readonly nextRunRetries?: true };

/**
 * What a shared-secret-unusable cause found: a secret that is not a
 * base64url-encoded 32-byte value, or one whose expiry, `expires` as the key
 * file states it, had passed before the handshake or before the next secret
 * was saved.
 */
export type SharedSecretUnusableFailure =
  | { readonly problem: "malformed" }
  | {
      readonly problem: "expired";
      readonly expires: string;
      readonly stage: (typeof SHARED_SECRET_EXPIRED_STAGES)[number];
    };

/**
 * Why a run cannot use its key file:
 *
 * - `missing`: nothing is at the path;
 * - `not-a-file`: something other than a file is there, such as a folder or a
 *   link to a missing file or back to itself;
 * - `unreadable`: this process cannot read the file. `accessRefused` is set
 *   where the system refused it access;
 * - `malformed`: the file is not a key file this version reads;
 * - `newer`: a newer version of Alcove wrote it.
 */
export type KeyFileUnusableFailure =
  | { readonly problem: "missing" | "not-a-file" | "malformed" | "newer" }
  | { readonly problem: "unreadable"; readonly accessRefused?: true };

/** The `problem` fact of a `key-file-unusable` cause. */
export type KeyFileProblem = KeyFileUnusableFailure["problem"];

/** The cause `alcove check` names for each {@link KeyFileProblem}, whose
 * sentence both state. */
export const KEY_FILE_CHECK_CAUSES = {
  missing: "fileMissing",
  "not-a-file": "notAFile",
  unreadable: "fileUnreadable",
  malformed: "keyMalformed",
  newer: "keyFormatNewer",
} as const satisfies Record<KeyFileProblem, LocalCheckCauseKind>;

/**
 * What a partner refused in this party's signing certificate: none presented
 * where the partner signs receipts (`absent`), or one other than the
 * certificate the partner pinned for this party (`divergent`).
 */
export const PARTNER_REFUSED_CERTIFICATE_STATES = [
  "absent",
  "divergent",
] as const;

/** One of {@link PARTNER_REFUSED_CERTIFICATE_STATES}. */
export type PartnerRefusedCertificateState =
  (typeof PARTNER_REFUSED_CERTIFICATE_STATES)[number];

/**
 * What a message-write-unconfirmed cause found on a file-sync connection:
 *
 * - `rename-unconfirmed`: renaming the message's file into place was cut off
 *   before the server answered, and could not be confirmed afterwards.
 * - `write-incomplete`: the message's direct write did not complete.
 * - `sequence-spent`: a later send was refused, as sequence number `seq` was
 *   spent on a write the transport could not confirm.
 */
export type MessageWriteUnconfirmedFailure =
  | { readonly failure: "rename-unconfirmed" | "write-incomplete" }
  | { readonly failure: "sequence-spent"; readonly seq: number };

/**
 * The bound on the messages received and not yet read that an
 * unread-messages-over-limit cause went over: their bytes, or their count.
 */
export type UnreadMessagesOverLimitFailure =
  | { readonly limit: "bytes"; readonly limitBytes: number }
  | { readonly limit: "messages"; readonly limitMessages: number };

/** Every connection failure a coordination server ends a run with but a timeout. */
export const COORDINATION_SERVER_CONNECTION_FAILURES = [
  "no-connection",
  "closed",
  "server-error",
] as const;

/**
 * How the connection to the coordination server failed:
 *
 * - `no-connection`: the socket failed;
 * - `closed`: the server closed it;
 * - `server-error`: the server reported an error and closed it;
 * - `no-confirmation`: the server did not accept this side within
 *   `timedOutMs`.
 *
 * `waiting` is set where this side had registered and was waiting for its
 * partner.
 */
export type CoordinationServerConnectionFailure =
  | {
      readonly failure: (typeof COORDINATION_SERVER_CONNECTION_FAILURES)[number];
      readonly waiting?: true;
    }
  | { readonly failure: "no-confirmation"; readonly timedOutMs: number };

/** Every server through which the two parties meet before an exchange starts. */
export const MEETING_SERVERS = ["coordination-server", "relay"] as const;

/** The coordination server, or the WebSocket relay. */
export type MeetingServer = (typeof MEETING_SERVERS)[number];

/**
 * What a run whose networks let no direct connection open had of a relay on
 * its own side: a TURN relay it listed, its own or its invitation's; WebSocket
 * relays alone; none, though its allowed relays left one out; or none at all.
 */
export const NO_DIRECT_CONNECTION_RELAYS = [
  "turn",
  "websocket",
  "left-out",
  "none",
] as const;

/** One of {@link NO_DIRECT_CONNECTION_RELAYS}. */
export type NoDirectConnectionRelay =
  (typeof NO_DIRECT_CONNECTION_RELAYS)[number];

/** Which of {@link NO_DIRECT_CONNECTION_RELAYS} a run is, by the kinds of
 * relay url it listed and whether its allowed relays left any out. */
export function noDirectConnectionRelay(run: {
  turn: boolean;
  websocket: boolean;
  leftOut: boolean;
}): NoDirectConnectionRelay {
  if (run.turn) return "turn";
  if (run.websocket) return "websocket";
  return run.leftOut ? "left-out" : "none";
}

/**
 * Whether the coordination server's TLS certificate was checked: it did not
 * verify (`failed`), or no check was made because the connection went through
 * a proxy the check does not use (`skipped-proxy`).
 */
export const COORDINATION_CERTIFICATE_CHECKS = [
  "failed",
  "skipped-proxy",
] as const;

/** Every way a TURN provider issued no credential that holds no other fact. */
export const TURN_CREDENTIAL_NOT_MINTED_FAILURES = [
  "no-connection",
  "not-ice-servers",
  "no-usable-server",
] as const;

/**
 * Why a TURN provider issued this run no credential:
 *
 * - `refused`: it answered `status`, other than the
 *   {@link TURN_KEY_REFUSED_STATUSES};
 * - `no-connection`: it could not be reached;
 * - `no-answer`: it did not answer within `timedOutMs`;
 * - `not-ice-servers`: its answer was not a list of ICE servers;
 * - `no-usable-server`: its answer listed no `turns:` url on its own host
 *   with a credential.
 */
export type TurnCredentialNotMintedFailure =
  | { readonly failure: (typeof TURN_CREDENTIAL_NOT_MINTED_FAILURES)[number] }
  | { readonly failure: "refused"; readonly status: number }
  | { readonly failure: "no-answer"; readonly timedOutMs: number };

/**
 * What a WebSocket relay that refused this side's proof holds for the
 * exchange: no key (`not-enrolled`), or a key other than this side's
 * (`other-key`), where this side's key file shows a rotation a run stopped
 * part way through (`other-key-after-rotation`).
 */
export const RELAY_KEY_STATES = [
  "not-enrolled",
  "other-key",
  "other-key-after-rotation",
] as const;

/**
 * What a WebSocket relay's refusal of an expired proof followed: a proof this
 * side made again on the clock the relay stated, refused too (`used`), or a
 * stated time no proof can be made at (`unusable`). Unset for the first
 * refusal.
 */
export const RELAY_CLOCKS = ["used", "unusable"] as const;

/**
 * Where the address of the WebSocket relay a run dialed came from: this side's
 * own settings, or the partner's invitation.
 */
export const RELAY_SOURCES = ["own", "invitation"] as const;

/** One of {@link RELAY_SOURCES}. */
export type RelaySource = (typeof RELAY_SOURCES)[number];

/** Every way a WebSocket relay connection fails but a loss with a close code. */
export const RELAY_CONNECTION_FAILURES = [
  "no-connection",
  "full",
  "proof-not-checked",
  "hello-timed-out",
  "refused-message",
  "unexpected-message",
  "shut-down",
  "idle",
  "partner-stopped-receiving",
  "partner-dropped",
  "partner-not-started",
] as const;

/**
 * How the connection to a WebSocket relay failed or ended; `lost` holds the
 * close code of a close the relay's close codes do not name.
 */
export type RelayConnectionFailure =
  | { readonly failure: (typeof RELAY_CONNECTION_FAILURES)[number] }
  | { readonly failure: "lost"; readonly closeCode: number };

/** Every shape of a non-SSH answer an SFTP server's first bytes can take. */
export const SFTP_PEER_ANSWER_SHAPES = [
  "http",
  "tls-alert",
  "unrecognized",
] as const;

/**
 * What an SFTP server that never identified itself as an SSH server did:
 * closed the connection having sent nothing (`closed-unanswered`), or sent
 * first bytes of the `shape` named that are not an SSH identification string
 * (`non-ssh`).
 */
export type SftpServerNotSshFailure =
  | { readonly answer: "closed-unanswered" }
  | {
      readonly answer: "non-ssh";
      readonly shape: (typeof SFTP_PEER_ANSWER_SHAPES)[number];
    };

/**
 * Everything an OpenSSH server sends, in place of its identification, on a
 * connection it refuses for the address's failed sign-ins (9.8 and later) or
 * for its limit on connections that have not signed in.
 */
export const SFTP_CONNECTIONS_REFUSED_LINE = "Not allowed at this time\r\n";

/** Every key-agreement primitive an SSH key exchange can need that a host may lack. */
export const SSH_KEY_EXCHANGE_PRIMITIVES = ["X25519"] as const;

/** One of {@link SSH_KEY_EXCHANGE_PRIMITIVES}. */
export type SshKeyExchangePrimitive =
  (typeof SSH_KEY_EXCHANGE_PRIMITIVES)[number];

/**
 * Where an SFTP connect ran out of time: before the SSH connection was made
 * (`handshake`), or after the server accepted this side's key and before SFTP
 * started (`sftp-start`).
 */
export const SFTP_CONNECT_PHASES = ["handshake", "sftp-start"] as const;

/**
 * The file-sync setting two parties' hellos differ on: whether the exchange
 * files are kept after the exchange (`retain-files`), or whether the parties
 * meet without a lock file (`lockless-rendezvous`).
 */
export const FILE_HANDLING_SETTINGS = [
  "retain-files",
  "lockless-rendezvous",
] as const;

/**
 * How a result written to standard output failed to reach the program reading
 * it: a write failed (`write-failed`), or nothing more of it left the process
 * for `timedOutMs` (`stalled`).
 */
export type ResultNotDeliveredFailure =
  | { readonly failure: "write-failed" }
  | { readonly failure: "stalled"; readonly timedOutMs: number };

/**
 * Why a run did not take on its partner's changed linkage terms: the run is
 * not attended (`unattended`), or the change alters what the run was prepared
 * under (`not-continuable`), each writing the partner's terms beside the
 * configuration; the terms would leave the configuration unable to load,
 * `invalidTerm` the term that would be invalid (`would-not-load`); or the
 * operator declined them (`declined`).
 */
export type TermsChangeNotTakenFailure =
  | {
      readonly reason: (typeof TERMS_CHANGE_NOT_TAKEN_TERMLESS_REASONS)[number];
    }
  | { readonly reason: "would-not-load"; readonly invalidTerm: string };

/** The `reason` facts of a `terms-change-not-taken` cause that hold no term. */
const TERMS_CHANGE_NOT_TAKEN_TERMLESS_REASONS = [
  "unattended",
  "not-continuable",
  "declined",
] as const;

/**
 * The shape of an `invalidTerm` fact: a configuration key, or a key under it,
 * as `linkage_terms.payload`, each of at most 64 characters.
 */
const INVALID_TERM_PATTERN = /^[a-z][a-z0-9_]{0,63}(\.[a-z][a-z0-9_]{0,63})?$/;

/** The longest `invalidTerm` fact {@link INVALID_TERM_PATTERN} admits. */
export const INVALID_TERM_MAX_LENGTH = 129;

/**
 * What became of the configuration when the operator declined the payload
 * columns a partner declares: the run has none (`none`), its online setup
 * wrote none (`not-written`), or none of the columns was recorded in it
 * (`not-recorded`).
 */
export const PAYLOAD_COLUMNS_DECLINED_CONFIGURATIONS = [
  "none",
  "not-written",
  "not-recorded",
] as const;

/**
 * What a memory check found over the memory this process has, by `check`:
 *
 * - `own-input`: this party's own `records`, whose least need is over this
 *   process's `heapLimitBytes`, with the `--max-old-space-size` in MiB the
 *   remedy names as `suggestedHeapMiB`;
 * - `partner-message`: processing a partner message of `messageBytes`, over
 *   the `availableBytes` this machine has.
 *
 * `needBytes` is what the check needs.
 */
export type MemoryShortfallFailure =
  | {
      readonly check: "own-input";
      readonly records: number;
      readonly needBytes: number;
      readonly heapLimitBytes: number;
      readonly suggestedHeapMiB: number;
    }
  | {
      readonly check: "partner-message";
      readonly messageBytes: number;
      readonly needBytes: number;
      readonly availableBytes: number;
    };

/**
 * What a column matched on should have held, by linkage field type, worded to
 * follow "no". A caller assigning a linkage field's own type fails to compile
 * until a type the terms add is here.
 */
const MATCHING_VALUE_WORDS = {
  ssn: "Social Security number",
  ssn4: "last 4 digits of a Social Security number",
  common_id: "common ID",
  first_name: "first name",
  last_name: "last name",
  date_of_birth: "date of birth",
  phone_number: "phone number",
  email_address: "email address",
  street_number: "street number",
  street_name: "street name",
  unit: "apartment or unit number",
  city: "city",
  zip_code: "ZIP code",
  state: "state",
  county: "county",
} as const;

/** The linkage field types a blank column can be blank for. */
export type MatchingValueType = keyof typeof MATCHING_VALUE_WORDS;

/** Every {@link MatchingValueType}. */
export const MATCHING_VALUE_TYPES = Object.freeze(
  Object.keys(MATCHING_VALUE_WORDS) as Array<MatchingValueType>,
);

/** A column of this party's own input with no value of `type` in any row. */
export interface BlankMatchingColumn {
  readonly name: string;
  readonly type: MatchingValueType;
  /** Set on an `ssn` column that holds the last four digits and nothing more
   * of the number, so it is not empty. */
  readonly lastFourOnly?: true;
}

/**
 * How the clean close's wait for the partner to confirm the last message this
 * side sent ended without it: the wait ran out with the partner still
 * connected (`wait-expired`), or the connection closed first (`link-lost`).
 */
export const FINAL_MESSAGE_UNCONFIRMED_ENDINGS = [
  "wait-expired",
  "link-lost",
] as const;

/**
 * A failure whose cause the catalog names. Members hold facts only: a channel,
 * a path, an errno code, a duration. A path is composed into the sentence raw
 * and escaped where the message is shown, like every other error fragment.
 */
export type FailureCause =
  | {
      /** The partner did not arrive before this party stopped waiting. */
      readonly kind: "partner-never-arrived";
      /** Unset when the raise site cannot tell; the sentence then names no place. */
      readonly channel?: PartnerMeetingChannel;
      /** How long this party waited, when the raise site knows it. */
      readonly waitedMs?: number;
      /**
       * Set when a hello with this party's name, other than this run's own,
       * appeared during the wait: the likely cause is that both parties set
       * the same name. Unset otherwise.
       */
      readonly sharedName?: true;
      /**
       * Set when this run ignored a partner hello nobody had answered at
       * start-up: if that was the partner's run, its hello was ignored and
       * neither side met the other. Unset otherwise.
       */
      readonly ignoredHello?: IgnoredUnansweredHello;
    }
  | {
      /** The shared folder named for a file-drop exchange is not usable. */
      readonly kind: "folder-missing";
      readonly path: string;
      /** `ENOENT`: nothing at the path. `ENOTDIR`: something that is not a folder. */
      readonly code: FolderMissingCode;
    }
  | ({
      /** The relay registrar did not answer, for the reason `failure` names. */
      readonly kind: "relay-registrar-unreachable";
      readonly host: string;
      readonly port: number;
    } & RelayRegistrarUnreachableFailure)
  | ({
      /** The relay registrar does not hold this exchange's current relay key. */
      readonly kind: "relay-key-not-registered";
    } & RelayKeyNotRegisteredFailure)
  | {
      /**
       * A wait of `silentMs` on the partner ran out during matching: the
       * partner-silence bound after its still-working messages stopped, or over
       * file-sync a wait through its PSI step, for its next message or for it
       * to take this party's last one.
       */
      readonly kind: "partner-stopped-responding";
      readonly silentMs: number;
    }
  | ({
      /** A set of this party's own was too large to send, or uncounted. */
      readonly kind: "set-over-limit";
      readonly stage: SetOverLimitStage;
    } & SetOverLimitFailure)
  | ({
      /** A single-pass exchange's data was too large for its limit. */
      readonly kind: "single-pass-over-limit";
    } & SinglePassOverLimitFailure)
  | ({
      /** This party found more matches than it can send its partner. */
      readonly kind: "matches-over-limit";
    } & MatchesOverLimitFailure)
  | ({
      /** This party's shared secret cannot be used for an exchange. */
      readonly kind: "shared-secret-unusable";
    } & SharedSecretUnusableFailure)
  | ({
      /** The key file at `path`, which holds the shared secret, is not usable. */
      readonly kind: "key-file-unusable";
      readonly path: string;
    } & KeyFileUnusableFailure)
  | {
      /**
       * The key exchange did not prove that the partner holds this exchange's
       * shared secret. It holds no fact about which check failed.
       */
      readonly kind: "partner-not-verified";
    }
  | {
      /** The partner's first message of matching was its local-fault abort. */
      readonly kind: "partner-stopped-at-matching";
    }
  | {
      /** The partner stopped the exchange over this party's certificate. */
      readonly kind: "partner-refused-certificate";
      readonly certificate: PartnerRefusedCertificateState;
    }
  | ({
      /** A file-sync message write may or may not have reached the partner. */
      readonly kind: "message-write-unconfirmed";
    } & MessageWriteUnconfirmedFailure)
  | {
      /**
       * At entry, the exchange directory held a hello file with this side's
       * name that this run takes for its own leftover. `keptFiles` as in
       * `other-run-files-at-entry`.
       */
      readonly kind: "shared-name-at-entry";
      readonly keptFiles?: true;
    }
  | {
      /**
       * At entry, the exchange directory held files of another run, with no
       * hello under this side's name in the inbound directory.
       * `severalPartnerHellos` where they are partner hello files, of which a
       * folder holds one. `keptFiles` where they include one that only a run
       * that keeps its exchange files writes, so the sweep refuses them.
       */
      readonly kind: "other-run-files-at-entry";
      readonly severalPartnerHellos?: true;
      readonly keptFiles?: true;
    }
  | {
      /**
       * The partner arrived and then sent nothing within the bound on one
       * key-exchange handshake receive. `atInactivityLimit` where the
       * operator's inactivity limit, not the handshake's own bound, ended it.
       */
      readonly kind: "key-exchange-timed-out";
      readonly atInactivityLimit?: true;
      readonly unconfirmedHello?: true;
    }
  | {
      /**
       * A wait on a partner that had arrived, or on the server between the
       * parties, ran out. `limit` is absent where no setting set the wait.
       * `replacesMatchingWait` is present on an sftp or filedrop run that sets
       * no inactivity limit, where the default ended the wait and a value set
       * would also replace the longer wait matching takes.
       * `unconfirmedHello` is present where the partner's hello file was in the
       * folder at start and nothing since showed a live partner.
       */
      readonly kind: "inactivity-limit-reached";
      readonly wait: InactivityWait;
      readonly waitedMs: number;
      readonly limit?: InactivityLimit;
      readonly replacesMatchingWait?: true;
      readonly unconfirmedHello?: true;
    }
  | {
      /**
       * The server or folder refused the rename of a file this party had
       * written under a temporary name.
       */
      readonly kind: "rename-refused";
    }
  | ({
      /**
       * Messages from the partner arrived faster than this party read them,
       * and the unread ones went over a bound on the inbound queue.
       */
      readonly kind: "unread-messages-over-limit";
    } & UnreadMessagesOverLimitFailure)
  | ({
      /** The connection to the coordination server failed or ended. */
      readonly kind: "coordination-server-connection-failed";
    } & CoordinationServerConnectionFailure)
  | {
      /**
       * Another connection already held this side's role for this exchange at
       * the coordination server or the relay.
       */
      readonly kind: "role-taken";
      readonly at: MeetingServer;
      /**
       * How long after this run's previous connection attempt ended the role
       * was still held; unset on a first registration.
       */
      readonly heldMs?: number;
    }
  | {
      /** The coordination server refused the API key this side presented. */
      readonly kind: "coordination-key-refused";
    }
  | {
      /** The coordination server's TLS certificate did not verify, or was not checked. */
      readonly kind: "coordination-certificate-unverified";
      readonly check: (typeof COORDINATION_CERTIFICATE_CHECKS)[number];
    }
  | {
      /** The partner left the server the two met at before the exchange started. */
      readonly kind: "partner-left-before-start";
      readonly at: MeetingServer;
    }
  | {
      /**
       * The connection to the partner closed or was lost before the exchange
       * finished. A partner that ended its run, one whose process or page
       * ended, and a lost network can all close it, so the cause names none of
       * them. Through the WebSocket relay, a partner's socket that ended
       * without a normal close has the `relay-connection-failed` cause instead.
       */
      readonly kind: "partner-connection-closed";
    }
  | {
      /**
       * Both parties were online and exchanged session descriptions, and no
       * network path between them opened a data channel.
       */
      readonly kind: "no-direct-connection";
      /** What this side's run had of a relay. */
      readonly relay: NoDirectConnectionRelay;
    }
  | {
      /** A TURN provider refused the key id or API token this side's run sent. */
      readonly kind: "turn-key-refused";
      readonly provider: TurnProviderEntry["provider"];
      readonly status: (typeof TURN_KEY_REFUSED_STATUSES)[number];
    }
  | ({
      /** A TURN provider issued this run no credential, as `failure` names. */
      readonly kind: "turn-credential-not-minted";
      readonly provider: TurnProviderEntry["provider"];
    } & TurnCredentialNotMintedFailure)
  | {
      /** A WebSocket relay refused this side's proof under the key it holds. */
      readonly kind: "relay-key-refused";
      readonly state: (typeof RELAY_KEY_STATES)[number];
      /** Unset as `relay-connection-failed`'s is. */
      readonly relaySource?: RelaySource;
    }
  | {
      /** A WebSocket relay refused this side's proof as expired. */
      readonly kind: "relay-proof-expired";
      readonly relayClock?: (typeof RELAY_CLOCKS)[number];
    }
  | ({
      /**
       * The connection to a WebSocket relay failed or ended. `relaySource` is
       * unset for the web app's default relay unless this side set it, even
       * where the invitation names it.
       */
      readonly kind: "relay-connection-failed";
      readonly relaySource?: RelaySource;
    } & RelayConnectionFailure)
  | {
      /**
       * The partner opened a WebRTC data channel that is unordered or limits
       * its retransmissions or packet lifetime, so this side refused it
       * before any frame.
       */
      readonly kind: "partner-channel-not-reliable";
    }
  | {
      /**
       * No host key is pinned for the SFTP server, and the run has no one to
       * ask whether to trust the key the server presents.
       */
      readonly kind: "sftp-host-key-not-pinned";
    }
  | {
      /** The operator did not trust the key the SFTP server presented at first use. */
      readonly kind: "sftp-host-key-not-trusted";
    }
  | {
      /** The connection that reads the SFTP server's key at first use read none. */
      readonly kind: "sftp-host-key-not-read";
    }
  | {
      /** The SFTP server's host key matches none of the pinned fingerprints. */
      readonly kind: "sftp-host-key-changed";
      /** The fingerprint of the key the server presented, `SHA256:...`. */
      readonly presented: string;
    }
  | ({
      /** The SFTP server never identified itself as an SSH server. */
      readonly kind: "sftp-server-not-ssh";
    } & SftpServerNotSshFailure)
  | {
      /**
       * The SFTP server answered {@link SFTP_CONNECTIONS_REFUSED_LINE} in
       * place of its identification.
       */
      readonly kind: "sftp-connections-refused";
    }
  | {
      /**
       * One step of a run was cut off by the end of its SFTP session, and cut
       * off again on the next session.
       */
      readonly kind: "sftp-sessions-cut-off";
    }
  | ({
      /** The SFTP server was not reached, for the reason `failure` names. */
      readonly kind: "sftp-server-unreachable";
      readonly host: string;
      readonly port: number;
    } & SftpServerUnreachableFailure)
  | {
      /** The SFTP server refused to sign this party in. */
      readonly kind: "sftp-sign-in-refused";
      readonly username: string;
      /** What the run offered; absent where it offered no credential. */
      readonly credential?: SftpSignInCredential;
    }
  | {
      /**
       * The connection ended after the key exchange and before the sign-in had
       * succeeded, without the server saying it refused the credential.
       */
      readonly kind: "sftp-sign-in-unfinished";
      readonly username: string;
      /** What the run had to offer; absent where it had no credential. */
      readonly credential?: SftpSignInCredential;
      /** The connect timeout that ended it; absent where something else did. */
      readonly timedOutMs?: number;
    }
  | {
      /** A folder the exchange uses is not on the SFTP server. */
      readonly kind: "sftp-folder-missing";
      readonly path: string;
    }
  | {
      /**
       * The SFTP server accepts only key exchanges built on the primitives
       * `missing` names, which this computer cannot perform.
       */
      readonly kind: "sftp-key-exchange-unsupported";
      readonly missing: ReadonlyArray<SshKeyExchangePrimitive>;
    }
  | {
      /** An SFTP connect did not finish within `timedOutMs`. */
      readonly kind: "sftp-connect-timed-out";
      readonly phase: (typeof SFTP_CONNECT_PHASES)[number];
      readonly timedOutMs: number;
    }
  | {
      /**
       * The SFTP server refused to create the lock file, and no file is
       * there, so the server failed rather than lost a race.
       */
      readonly kind: "sftp-lock-file-not-created";
    }
  | {
      /** A file this run opens in the exchange folder is not a regular file. */
      readonly kind: "exchange-file-not-regular";
      readonly path: string;
    }
  | {
      /**
       * The partner's hello states a file handling other than this side's:
       * `thisSideOn` is this side's value of `setting`, the partner's the
       * other. `channel` is this side's, and `separateFolders` is set where it
       * reads one folder and writes another.
       */
      readonly kind: "file-handling-mismatch";
      readonly setting: (typeof FILE_HANDLING_SETTINGS)[number];
      readonly thisSideOn: boolean;
      readonly channel?: (typeof FILE_SYNC_CHANNELS)[number];
      readonly separateFolders?: true;
    }
  | ({
      /**
       * The result of an exchange that completed, written to standard output,
       * did not all reach the program reading it.
       */
      readonly kind: "result-not-delivered";
    } & ResultNotDeliveredFailure)
  | {
      /**
       * The results file of an exchange that completed could not be written
       * in the folder at `path`.
       */
      readonly kind: "result-file-not-written";
      readonly path: string;
    }
  | ({
      /**
       * The run stopped at the terms exchange on its partner's changed
       * linkage terms without taking them on.
       */
      readonly kind: "terms-change-not-taken";
    } & TermsChangeNotTakenFailure)
  | {
      /**
       * The operator declined the payload columns the partner declares it
       * sends, on a run whose configuration lists none it receives.
       */
      readonly kind: "payload-columns-declined";
      readonly configuration: (typeof PAYLOAD_COLUMNS_DECLINED_CONFIGURATIONS)[number];
    }
  | {
      /**
       * The run took the payload columns the partner declares it sends and
       * could not write them into its configuration, so it stopped.
       */
      readonly kind: "payload-columns-not-recorded";
    }
  | ({
      /** A run needs more memory than this process has, as `check` found. */
      readonly kind: "memory-shortfall";
    } & MemoryShortfallFailure)
  | {
      /**
       * Columns of this party's own input that the linkage keys match on have
       * no value in any row, so the run stopped before it connected.
       */
      readonly kind: "matching-column-blank";
      readonly columns: ReadonlyArray<BlankMatchingColumn>;
    }
  | {
      /**
       * An exchange that completed closed without the partner confirming it
       * received the last message this side sent.
       */
      readonly kind: "final-message-unconfirmed";
      readonly ending: (typeof FINAL_MESSAGE_UNCONFIRMED_ENDINGS)[number];
    };

/** The discriminant of {@link FailureCause}. */
export type FailureCauseKind = FailureCause["kind"];

/** The {@link FailureCause} member whose kind is `K`. */
export type FailureCauseOfKind<K extends FailureCauseKind> = Extract<
  FailureCause,
  { kind: K }
>;

/**
 * Every {@link FailureCauseKind}: the allowlist a consumer of a cause read
 * from outside this process checks the kind against
 * ({@link failureCauseFromUntrusted}).
 * @internal
 */
export const FAILURE_CAUSE_KINDS = [
  "partner-never-arrived",
  "folder-missing",
  "relay-registrar-unreachable",
  "relay-key-not-registered",
  "partner-stopped-responding",
  "set-over-limit",
  "single-pass-over-limit",
  "matches-over-limit",
  "shared-secret-unusable",
  "key-file-unusable",
  "partner-not-verified",
  "partner-stopped-at-matching",
  "partner-refused-certificate",
  "message-write-unconfirmed",
  "shared-name-at-entry",
  "other-run-files-at-entry",
  "key-exchange-timed-out",
  "inactivity-limit-reached",
  "rename-refused",
  "unread-messages-over-limit",
  "coordination-server-connection-failed",
  "role-taken",
  "coordination-key-refused",
  "coordination-certificate-unverified",
  "partner-left-before-start",
  "partner-connection-closed",
  "no-direct-connection",
  "turn-key-refused",
  "turn-credential-not-minted",
  "relay-key-refused",
  "relay-proof-expired",
  "relay-connection-failed",
  "partner-channel-not-reliable",
  "sftp-host-key-not-pinned",
  "sftp-host-key-not-trusted",
  "sftp-host-key-not-read",
  "sftp-host-key-changed",
  "sftp-server-not-ssh",
  "sftp-connections-refused",
  "sftp-sessions-cut-off",
  "sftp-server-unreachable",
  "sftp-sign-in-refused",
  "sftp-sign-in-unfinished",
  "sftp-folder-missing",
  "sftp-key-exchange-unsupported",
  "sftp-connect-timed-out",
  "sftp-lock-file-not-created",
  "exchange-file-not-regular",
  "file-handling-mismatch",
  "result-not-delivered",
  "result-file-not-written",
  "terms-change-not-taken",
  "payload-columns-declined",
  "payload-columns-not-recorded",
  "memory-shortfall",
  "matching-column-blank",
  "final-message-unconfirmed",
] as const satisfies ReadonlyArray<FailureCauseKind>;

const FAILURE_CAUSE = annotationKey<FailureCause>("failure cause");

/**
 * Annotate `error` with `cause`, leaving its message and class alone, so the
 * exit-code classification that reads the class is unchanged.
 */
export function markFailureCause<E extends object>(
  error: E,
  cause: FailureCause,
): E {
  return annotate(error, FAILURE_CAUSE, cause);
}

/**
 * The cause {@link markFailureCause} attached to `error` or to the nearest link
 * of its `cause` chain that has one, else `undefined`.
 */
export function failureCauseOf(error: unknown): FailureCause | undefined {
  return annotationOf(error, FAILURE_CAUSE);
}

const oneOf = <T extends string>(
  allowed: ReadonlyArray<T>,
  value: unknown,
): value is T => typeof value === "string" && allowed.includes(value as T);

const isAbsentOrTrue = (value: unknown): value is true | undefined =>
  value === undefined || value === true;

const isWholeNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function relayRegistrarFailureFromUntrusted({
  failure,
  code,
  timedOutMs,
}: Record<string, unknown>): RelayRegistrarUnreachableFailure | undefined {
  switch (failure) {
    case "no-connection":
      return oneOf(NO_CONNECTION_CODES, code) ? { failure, code } : undefined;
    case "name-not-resolved":
      return oneOf(NAME_NOT_RESOLVED_CODES, code)
        ? { failure, code }
        : undefined;
    case "no-answer":
      if (code !== undefined)
        return code === "ECONNRESET" && timedOutMs === undefined
          ? { failure, code }
          : undefined;
      return isWholeNumber(timedOutMs) ? { failure, timedOutMs } : undefined;
    default:
      return undefined;
  }
}

function hostAndPortFromUntrusted({
  host,
  port,
}: Record<string, unknown>): { host: string; port: number } | undefined {
  return typeof host === "string" &&
    host.length > 0 &&
    isWholeNumber(port) &&
    port >= 1 &&
    port <= 65535
    ? { host, port }
    : undefined;
}

function ignoredHelloFromUntrusted(
  value: unknown,
): IgnoredUnansweredHello | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const { ageMs, windowMs } = value as Record<string, unknown>;
  return isWholeNumber(ageMs) && isWholeNumber(windowMs)
    ? { ageMs, windowMs }
    : undefined;
}

function setOverLimitFailureFromUntrusted({
  limit,
  valueCount,
  limitValues,
  scope,
}: Record<string, unknown>): SetOverLimitFailure | undefined {
  if (limit === "uncounted") return { limit };
  if (limit !== "set-maximum" && limit !== "partner-ceiling") return undefined;
  if (!isWholeNumber(valueCount) || !isWholeNumber(limitValues))
    return undefined;
  if (scope !== undefined && !oneOf(ROUND_SET_SCOPES, scope)) return undefined;
  return {
    limit,
    valueCount,
    limitValues,
    ...(scope !== undefined ? { scope } : {}),
  };
}

function partySizeFromUntrusted(
  value: unknown,
): SinglePassPartySize | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const { effectiveKeyCount, recordCount } = value as Record<string, unknown>;
  return isWholeNumber(effectiveKeyCount) && isWholeNumber(recordCount)
    ? { effectiveKeyCount, recordCount }
    : undefined;
}

const isUnsetOrTrue = (value: unknown): value is true | undefined =>
  value === undefined || value === true;

function singlePassFailureFromUntrusted(
  fields: Record<string, unknown>,
): SinglePassOverLimitFailure | undefined {
  switch (fields.limit) {
    case "browser-dataset": {
      const { recordCount, linkageKeyCount, fansOut } = fields;
      if (!isWholeNumber(recordCount) || !isWholeNumber(linkageKeyCount))
        return undefined;
      if (!isUnsetOrTrue(fansOut)) return undefined;
      return {
        limit: "browser-dataset",
        recordCount,
        linkageKeyCount,
        ...(fansOut === true ? { fansOut } : {}),
        ...(fields.cascadeFits === true ? { cascadeFits: true } : {}),
      };
    }
    case "value-slots": {
      const local = partySizeFromUntrusted(fields.local);
      const partner = partySizeFromUntrusted(fields.partner);
      const { limitSlots, localFansOut, partnerFansOut } = fields;
      if (local === undefined || partner === undefined) return undefined;
      if (!isWholeNumber(limitSlots)) return undefined;
      if (!isUnsetOrTrue(localFansOut) || !isUnsetOrTrue(partnerFansOut))
        return undefined;
      // A cause no party's count breaches has no sentence to state.
      if (singlePassCeilingBreach(local, partner, limitSlots) === undefined)
        return undefined;
      return {
        limit: "value-slots",
        local,
        partner,
        limitSlots,
        ...(localFansOut === true ? { localFansOut } : {}),
        ...(partnerFansOut === true ? { partnerFansOut } : {}),
        ...(fields.cascadeFits === true ? { cascadeFits: true } : {}),
      };
    }
    case "frame": {
      const { frame, frameBytes, limitBytes } = fields;
      return oneOf(SINGLE_PASS_FRAMES, frame) &&
        isWholeNumber(frameBytes) &&
        isWholeNumber(limitBytes)
        ? { limit: "frame", frame, frameBytes, limitBytes }
        : undefined;
    }
    case "distinct-values":
      return isWholeNumber(fields.limitValues)
        ? { limit: "distinct-values", limitValues: fields.limitValues }
        : undefined;
    default:
      return undefined;
  }
}

function matchesFailureFromUntrusted({
  list,
  matchCount,
  limitMatches,
}: Record<string, unknown>): MatchesOverLimitFailure | undefined {
  if (list === "grouping") return { list };
  if (list !== "resolved") return undefined;
  return isWholeNumber(matchCount) && isWholeNumber(limitMatches)
    ? { list, matchCount, limitMatches }
    : undefined;
}

function turnCredentialFailureFromUntrusted({
  failure,
  status,
  timedOutMs,
}: Record<string, unknown>): TurnCredentialNotMintedFailure | undefined {
  if (failure === "refused")
    return isWholeNumber(status) ? { failure, status } : undefined;
  if (failure === "no-answer")
    return isWholeNumber(timedOutMs) ? { failure, timedOutMs } : undefined;
  return oneOf(TURN_CREDENTIAL_NOT_MINTED_FAILURES, failure)
    ? { failure }
    : undefined;
}

function memoryShortfallFromUntrusted(
  fields: Record<string, unknown>,
): MemoryShortfallFailure | undefined {
  const { needBytes } = fields;
  switch (fields.check) {
    case "own-input": {
      const { records, heapLimitBytes, suggestedHeapMiB } = fields;
      return isWholeNumber(records) &&
        isWholeNumber(needBytes) &&
        isWholeNumber(heapLimitBytes) &&
        isWholeNumber(suggestedHeapMiB) &&
        suggestedHeapMiB > 0
        ? {
            check: "own-input",
            records,
            needBytes,
            heapLimitBytes,
            suggestedHeapMiB,
          }
        : undefined;
    }
    case "partner-message": {
      const { messageBytes, availableBytes } = fields;
      return isWholeNumber(messageBytes) &&
        isWholeNumber(needBytes) &&
        isWholeNumber(availableBytes)
        ? { check: "partner-message", messageBytes, needBytes, availableBytes }
        : undefined;
    }
    default:
      return undefined;
  }
}

function blankMatchingColumnFromUntrusted(
  value: unknown,
): BlankMatchingColumn | undefined {
  if (value === null || typeof value !== "object") return undefined;
  const { name, type, lastFourOnly } = value as Record<string, unknown>;
  if (
    typeof name !== "string" ||
    name.length === 0 ||
    !oneOf(MATCHING_VALUE_TYPES, type)
  )
    return undefined;
  if (lastFourOnly === undefined) return { name, type };
  return lastFourOnly === true && type === "ssn"
    ? { name, type, lastFourOnly }
    : undefined;
}

const FROM_UNTRUSTED: {
  readonly [K in FailureCauseKind]: (
    fields: Record<string, unknown>,
  ) => FailureCauseOfKind<K> | undefined;
} = {
  "partner-never-arrived": ({
    channel,
    waitedMs,
    sharedName,
    ignoredHello,
  }) => {
    if (channel !== undefined && !oneOf(PARTNER_MEETING_CHANNELS, channel))
      return undefined;
    if (waitedMs !== undefined && !isWholeNumber(waitedMs)) return undefined;
    if (sharedName !== undefined && sharedName !== true) return undefined;
    const hello =
      ignoredHello === undefined
        ? undefined
        : ignoredHelloFromUntrusted(ignoredHello);
    if (ignoredHello !== undefined && hello === undefined) return undefined;
    return {
      kind: "partner-never-arrived",
      ...(channel !== undefined ? { channel } : {}),
      ...(waitedMs !== undefined ? { waitedMs: waitedMs as number } : {}),
      ...(sharedName === true ? { sharedName } : {}),
      ...(hello !== undefined ? { ignoredHello: hello } : {}),
    };
  },
  "folder-missing": ({ path, code }) =>
    typeof path === "string" && oneOf(FOLDER_MISSING_CODES, code)
      ? { kind: "folder-missing", path, code }
      : undefined,
  "relay-registrar-unreachable": (fields) => {
    const address = hostAndPortFromUntrusted(fields);
    const failure = relayRegistrarFailureFromUntrusted(fields);
    return address === undefined || failure === undefined
      ? undefined
      : { kind: "relay-registrar-unreachable", ...address, ...failure };
  },
  "relay-key-not-registered": ({ failure, nextRunRetries }) => {
    if (failure === "not-confirmed")
      return isAbsentOrTrue(nextRunRetries)
        ? {
            kind: "relay-key-not-registered",
            failure,
            ...(nextRunRetries === true ? { nextRunRetries } : {}),
          }
        : undefined;
    return oneOf(RELAY_REGISTRATION_FAILURES, failure)
      ? { kind: "relay-key-not-registered", failure }
      : undefined;
  },
  "partner-stopped-responding": ({ silentMs }) =>
    isWholeNumber(silentMs)
      ? { kind: "partner-stopped-responding", silentMs }
      : undefined,
  "set-over-limit": (fields) => {
    const { stage } = fields;
    if (!oneOf(SET_OVER_LIMIT_STAGES, stage)) return undefined;
    const failure = setOverLimitFailureFromUntrusted(fields);
    return failure === undefined
      ? undefined
      : { kind: "set-over-limit", stage, ...failure };
  },
  "single-pass-over-limit": (fields) => {
    const failure = singlePassFailureFromUntrusted(fields);
    return failure === undefined
      ? undefined
      : { kind: "single-pass-over-limit", ...failure };
  },
  "matches-over-limit": (fields) => {
    const failure = matchesFailureFromUntrusted(fields);
    return failure === undefined
      ? undefined
      : { kind: "matches-over-limit", ...failure };
  },
  "shared-secret-unusable": ({ problem, expires, stage }) => {
    if (problem === "malformed")
      return { kind: "shared-secret-unusable", problem };
    return problem === "expired" &&
      typeof expires === "string" &&
      expires.length > 0 &&
      oneOf(SHARED_SECRET_EXPIRED_STAGES, stage)
      ? { kind: "shared-secret-unusable", problem, expires, stage }
      : undefined;
  },
  "key-file-unusable": ({ path, problem, accessRefused }) => {
    if (typeof path !== "string" || path.length === 0) return undefined;
    switch (problem) {
      case "unreadable":
        return isAbsentOrTrue(accessRefused)
          ? {
              kind: "key-file-unusable",
              path,
              problem,
              ...(accessRefused === true ? { accessRefused } : {}),
            }
          : undefined;
      case "missing":
      case "not-a-file":
      case "malformed":
      case "newer":
        return { kind: "key-file-unusable", path, problem };
      default:
        return undefined;
    }
  },
  "partner-not-verified": () => ({ kind: "partner-not-verified" }),
  "partner-stopped-at-matching": () => ({
    kind: "partner-stopped-at-matching",
  }),
  "partner-refused-certificate": ({ certificate }) =>
    oneOf(PARTNER_REFUSED_CERTIFICATE_STATES, certificate)
      ? { kind: "partner-refused-certificate", certificate }
      : undefined,
  "message-write-unconfirmed": ({ failure, seq }) => {
    if (failure === "rename-unconfirmed" || failure === "write-incomplete")
      return { kind: "message-write-unconfirmed", failure };
    return failure === "sequence-spent" && isWholeNumber(seq)
      ? { kind: "message-write-unconfirmed", failure, seq }
      : undefined;
  },
  "shared-name-at-entry": ({ keptFiles }) =>
    isAbsentOrTrue(keptFiles)
      ? {
          kind: "shared-name-at-entry",
          ...(keptFiles === true ? { keptFiles } : {}),
        }
      : undefined,
  "other-run-files-at-entry": ({ severalPartnerHellos, keptFiles }) =>
    isAbsentOrTrue(severalPartnerHellos) && isAbsentOrTrue(keptFiles)
      ? {
          kind: "other-run-files-at-entry",
          ...(severalPartnerHellos === true ? { severalPartnerHellos } : {}),
          ...(keptFiles === true ? { keptFiles } : {}),
        }
      : undefined,
  "key-exchange-timed-out": ({ atInactivityLimit, unconfirmedHello }) =>
    isAbsentOrTrue(atInactivityLimit) && isAbsentOrTrue(unconfirmedHello)
      ? {
          kind: "key-exchange-timed-out",
          ...(atInactivityLimit === true ? { atInactivityLimit } : {}),
          ...(unconfirmedHello === true ? { unconfirmedHello } : {}),
        }
      : undefined,
  "inactivity-limit-reached": ({
    wait,
    waitedMs,
    limit,
    replacesMatchingWait,
    unconfirmedHello,
  }) =>
    oneOf(INACTIVITY_WAITS, wait) &&
    isWholeNumber(waitedMs) &&
    (limit === undefined || oneOf(INACTIVITY_LIMITS, limit)) &&
    isAbsentOrTrue(replacesMatchingWait) &&
    isAbsentOrTrue(unconfirmedHello)
      ? {
          kind: "inactivity-limit-reached",
          wait,
          waitedMs,
          ...(limit !== undefined ? { limit } : {}),
          ...(replacesMatchingWait === true ? { replacesMatchingWait } : {}),
          ...(unconfirmedHello === true ? { unconfirmedHello } : {}),
        }
      : undefined,
  "rename-refused": () => ({ kind: "rename-refused" }),
  "unread-messages-over-limit": ({ limit, limitBytes, limitMessages }) => {
    if (limit === "bytes")
      return isWholeNumber(limitBytes)
        ? { kind: "unread-messages-over-limit", limit, limitBytes }
        : undefined;
    return limit === "messages" && isWholeNumber(limitMessages)
      ? { kind: "unread-messages-over-limit", limit, limitMessages }
      : undefined;
  },
  "coordination-server-connection-failed": ({
    failure,
    waiting,
    timedOutMs,
  }) => {
    if (failure === "no-confirmation")
      return isWholeNumber(timedOutMs)
        ? { kind: "coordination-server-connection-failed", failure, timedOutMs }
        : undefined;
    if (!oneOf(COORDINATION_SERVER_CONNECTION_FAILURES, failure))
      return undefined;
    if (!isUnsetOrTrue(waiting)) return undefined;
    return {
      kind: "coordination-server-connection-failed",
      failure,
      ...(waiting === true ? { waiting } : {}),
    };
  },
  "role-taken": ({ at, heldMs }) => {
    if (!oneOf(MEETING_SERVERS, at)) return undefined;
    if (heldMs !== undefined && !isWholeNumber(heldMs)) return undefined;
    return {
      kind: "role-taken",
      at,
      ...(heldMs !== undefined ? { heldMs: heldMs as number } : {}),
    };
  },
  "coordination-key-refused": () => ({ kind: "coordination-key-refused" }),
  "coordination-certificate-unverified": ({ check }) =>
    oneOf(COORDINATION_CERTIFICATE_CHECKS, check)
      ? { kind: "coordination-certificate-unverified", check }
      : undefined,
  "partner-left-before-start": ({ at }) =>
    oneOf(MEETING_SERVERS, at)
      ? { kind: "partner-left-before-start", at }
      : undefined,
  "partner-connection-closed": () => ({ kind: "partner-connection-closed" }),
  "no-direct-connection": ({ relay }) =>
    oneOf(NO_DIRECT_CONNECTION_RELAYS, relay)
      ? { kind: "no-direct-connection", relay }
      : undefined,
  "turn-key-refused": ({ provider, status }) => {
    if (!oneOf(TURN_PROVIDERS, provider)) return undefined;
    const refused = TURN_KEY_REFUSED_STATUSES.find((s) => s === status);
    return refused === undefined
      ? undefined
      : { kind: "turn-key-refused", provider, status: refused };
  },
  "turn-credential-not-minted": (fields) => {
    const { provider } = fields;
    if (!oneOf(TURN_PROVIDERS, provider)) return undefined;
    const failure = turnCredentialFailureFromUntrusted(fields);
    return failure === undefined
      ? undefined
      : { kind: "turn-credential-not-minted", provider, ...failure };
  },
  "relay-key-refused": ({ state, relaySource }) => {
    if (!oneOf(RELAY_KEY_STATES, state)) return undefined;
    if (relaySource === undefined) return { kind: "relay-key-refused", state };
    return oneOf(RELAY_SOURCES, relaySource)
      ? { kind: "relay-key-refused", state, relaySource }
      : undefined;
  },
  "relay-proof-expired": ({ relayClock }) => {
    if (relayClock === undefined) return { kind: "relay-proof-expired" };
    return oneOf(RELAY_CLOCKS, relayClock)
      ? { kind: "relay-proof-expired", relayClock }
      : undefined;
  },
  "relay-connection-failed": ({ failure, closeCode, relaySource }) => {
    if (relaySource !== undefined && !oneOf(RELAY_SOURCES, relaySource))
      return undefined;
    const source = relaySource === undefined ? {} : { relaySource };
    if (failure === "lost")
      return isWholeNumber(closeCode)
        ? { kind: "relay-connection-failed", ...source, failure, closeCode }
        : undefined;
    return oneOf(RELAY_CONNECTION_FAILURES, failure)
      ? { kind: "relay-connection-failed", ...source, failure }
      : undefined;
  },
  "partner-channel-not-reliable": () => ({
    kind: "partner-channel-not-reliable",
  }),
  "sftp-host-key-not-pinned": () => ({ kind: "sftp-host-key-not-pinned" }),
  "sftp-host-key-not-trusted": () => ({ kind: "sftp-host-key-not-trusted" }),
  "sftp-host-key-not-read": () => ({ kind: "sftp-host-key-not-read" }),
  "sftp-host-key-changed": ({ presented }) =>
    typeof presented === "string" && HOST_KEY_FINGERPRINT_REGEX.test(presented)
      ? { kind: "sftp-host-key-changed", presented }
      : undefined,
  "sftp-server-not-ssh": ({ answer, shape }) => {
    if (answer === "closed-unanswered")
      return shape === undefined
        ? { kind: "sftp-server-not-ssh", answer }
        : undefined;
    return answer === "non-ssh" && oneOf(SFTP_PEER_ANSWER_SHAPES, shape)
      ? { kind: "sftp-server-not-ssh", answer, shape }
      : undefined;
  },
  "sftp-connections-refused": () => ({ kind: "sftp-connections-refused" }),
  "sftp-sessions-cut-off": () => ({ kind: "sftp-sessions-cut-off" }),
  "sftp-server-unreachable": (fields) => {
    const address = hostAndPortFromUntrusted(fields);
    const failure = relayRegistrarFailureFromUntrusted(fields);
    return address === undefined ||
      failure === undefined ||
      ("code" in failure && failure.code === "ECONNRESET")
      ? undefined
      : { kind: "sftp-server-unreachable", ...address, ...failure };
  },
  "sftp-sign-in-refused": ({ username, credential }) => {
    if (typeof username !== "string" || username.length === 0) return undefined;
    if (credential === undefined)
      return { kind: "sftp-sign-in-refused", username };
    return oneOf(SFTP_SIGN_IN_CREDENTIALS, credential)
      ? { kind: "sftp-sign-in-refused", username, credential }
      : undefined;
  },
  "sftp-sign-in-unfinished": ({ username, credential, timedOutMs }) =>
    typeof username === "string" &&
    username.length > 0 &&
    (credential === undefined || oneOf(SFTP_SIGN_IN_CREDENTIALS, credential)) &&
    (timedOutMs === undefined || isWholeNumber(timedOutMs))
      ? {
          kind: "sftp-sign-in-unfinished",
          username,
          ...(credential === undefined ? {} : { credential }),
          ...(timedOutMs === undefined ? {} : { timedOutMs }),
        }
      : undefined,
  "sftp-folder-missing": ({ path }) =>
    typeof path === "string" && path.length > 0
      ? { kind: "sftp-folder-missing", path }
      : undefined,
  "sftp-key-exchange-unsupported": ({ missing }) => {
    if (!Array.isArray(missing) || missing.length === 0) return undefined;
    const primitives = missing.filter(
      (entry): entry is SshKeyExchangePrimitive =>
        oneOf(SSH_KEY_EXCHANGE_PRIMITIVES, entry),
    );
    return primitives.length === missing.length &&
      new Set(primitives).size === primitives.length
      ? { kind: "sftp-key-exchange-unsupported", missing: primitives }
      : undefined;
  },
  "sftp-connect-timed-out": ({ phase, timedOutMs }) =>
    oneOf(SFTP_CONNECT_PHASES, phase) && isWholeNumber(timedOutMs)
      ? { kind: "sftp-connect-timed-out", phase, timedOutMs }
      : undefined,
  "sftp-lock-file-not-created": () => ({ kind: "sftp-lock-file-not-created" }),
  "exchange-file-not-regular": ({ path }) =>
    typeof path === "string" && path.length > 0
      ? { kind: "exchange-file-not-regular", path }
      : undefined,
  "file-handling-mismatch": ({
    setting,
    thisSideOn,
    channel,
    separateFolders,
  }) =>
    oneOf(FILE_HANDLING_SETTINGS, setting) &&
    typeof thisSideOn === "boolean" &&
    (channel === undefined || oneOf(FILE_SYNC_CHANNELS, channel)) &&
    isAbsentOrTrue(separateFolders)
      ? {
          kind: "file-handling-mismatch",
          setting,
          thisSideOn,
          ...(channel !== undefined ? { channel } : {}),
          ...(separateFolders === true ? { separateFolders } : {}),
        }
      : undefined,
  "result-not-delivered": ({ failure, timedOutMs }) => {
    if (failure === "stalled")
      return isWholeNumber(timedOutMs)
        ? { kind: "result-not-delivered", failure, timedOutMs }
        : undefined;
    return failure === "write-failed" && timedOutMs === undefined
      ? { kind: "result-not-delivered", failure }
      : undefined;
  },
  "result-file-not-written": ({ path }) =>
    typeof path === "string" && path.length > 0
      ? { kind: "result-file-not-written", path }
      : undefined,
  "terms-change-not-taken": ({ reason, invalidTerm }) => {
    if (reason === "would-not-load")
      return typeof invalidTerm === "string" &&
        INVALID_TERM_PATTERN.test(invalidTerm)
        ? { kind: "terms-change-not-taken", reason, invalidTerm }
        : undefined;
    return oneOf(TERMS_CHANGE_NOT_TAKEN_TERMLESS_REASONS, reason) &&
      invalidTerm === undefined
      ? { kind: "terms-change-not-taken", reason }
      : undefined;
  },
  "payload-columns-declined": ({ configuration }) =>
    oneOf(PAYLOAD_COLUMNS_DECLINED_CONFIGURATIONS, configuration)
      ? { kind: "payload-columns-declined", configuration }
      : undefined,
  "payload-columns-not-recorded": () => ({
    kind: "payload-columns-not-recorded",
  }),
  "memory-shortfall": (fields) => {
    const failure = memoryShortfallFromUntrusted(fields);
    return failure === undefined
      ? undefined
      : { kind: "memory-shortfall", ...failure };
  },
  "matching-column-blank": ({ columns }) => {
    if (!Array.isArray(columns) || columns.length === 0) return undefined;
    const read = columns.map(blankMatchingColumnFromUntrusted);
    return read.every((column) => column !== undefined)
      ? { kind: "matching-column-blank", columns: read }
      : undefined;
  },
  "final-message-unconfirmed": ({ ending }) =>
    oneOf(FINAL_MESSAGE_UNCONFIRMED_ENDINGS, ending)
      ? { kind: "final-message-unconfirmed", ending }
      : undefined,
};

/**
 * `value` as a {@link FailureCause} when it is one -- its `kind` on
 * {@link FAILURE_CAUSE_KINDS} and every fact that kind holds of the type and
 * value set the catalog declares -- rebuilt from those facts alone, else
 * `undefined`. A string fact is returned as it arrived: the caller escapes it
 * where it shows it.
 */
export function failureCauseFromUntrusted(
  value: unknown,
): FailureCause | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const fields = value as Record<string, unknown>;
  if (!oneOf(FAILURE_CAUSE_KINDS, fields.kind)) return undefined;
  return FROM_UNTRUSTED[fields.kind](fields);
}

/**
 * A wait as a count and a unit, in the largest whole unit that states it
 * exactly -- hours, then minutes, else seconds with any fraction kept -- the
 * count grouped by {@link formatCount}: "1 hour", "90 seconds", "0.15 seconds".
 */
export function formatWaitDuration(ms: number): string {
  const [count, unit] =
    ms > 0 && ms % 3_600_000 === 0
      ? [ms / 3_600_000, "hour"]
      : ms > 0 && ms % 60_000 === 0
        ? [ms / 60_000, "minute"]
        : [ms / 1000, "second"];
  return `${formatCount(count)} ${unit}${count === 1 ? "" : "s"}`;
}

/**
 * A file's age as {@link formatWaitDuration} states it, floored to whole
 * minutes from a minute up and to whole seconds below. A negative age, a
 * modification time ahead of this host's clock, states no age at all.
 */
export function formatFileAge(ms: number): string {
  const unit = ms >= 60_000 ? 60_000 : 1000;
  return formatWaitDuration(Math.max(0, Math.floor(ms / unit) * unit));
}

const MEETING_PLACE: Record<PartnerMeetingChannel | "unknown", string> = {
  filedrop: "arrive in the shared folder",
  sftp: "arrive in the shared folder on the SFTP server",
  webrtc: "connect",
  unknown: "arrive",
};

function relayRegistrarUnreachableSentence(
  cause: FailureCauseOfKind<"relay-registrar-unreachable">,
): string {
  const { host, port } = cause;
  if (cause.failure === "name-not-resolved")
    return `The relay registrar's host name ${host} did not resolve to an address (${cause.code}).`;
  const at = `The relay registrar at ${host} port ${port}`;
  if (cause.failure === "no-connection")
    return `${at} could not be reached (${
      cause.code === "UND_ERR_CONNECT_TIMEOUT"
        ? "connection timed out"
        : cause.code
    }).`;
  return "timedOutMs" in cause
    ? `${at} did not answer within ${formatWaitDuration(cause.timedOutMs)}.`
    : `${at} closed the connection without answering (${cause.code}).`;
}

function sftpServerUnreachableSentence(
  cause: FailureCauseOfKind<"sftp-server-unreachable">,
): string {
  const { host, port } = cause;
  if (cause.failure === "name-not-resolved")
    return `The SFTP server's host name ${host} did not resolve to an address (${cause.code}).`;
  const at = `The SFTP server at ${host} port ${port}`;
  return cause.failure === "no-connection"
    ? `${at} could not be reached (${cause.code}).`
    : `${at} did not complete the connection within ${formatWaitDuration(cause.timedOutMs)}.`;
}

const SIGN_IN_CREDENTIAL_WORDS: Record<SftpSignInCredential, string> = {
  password: "the password",
  key: "the key",
  "password-and-key": "the password and the key",
};

const RELAY_KEY_NOT_REGISTERED_SENTENCES: Record<
  RelayKeyNotRegisteredFailure["failure"],
  string
> = {
  "other-key":
    "The relay registrar does not hold the key that signed this exchange's " +
    "relay key registration.",
  "request-refused":
    "The relay registrar refused the request to register this exchange's " +
    "relay key.",
  "key-not-kept":
    "The key the relay registrar holds for this exchange is derived from a " +
    "replaced shared secret, which is not kept, so no run can register the " +
    "current key.",
  "not-confirmed":
    "The relay registrar did not confirm this exchange's relay key " +
    "registration.",
};

/** The remedy for a relay registrar that did not answer (docs/notes/failure-cause-catalog.md). */
export function relayRegistrarUnreachableRemedy({
  host,
  port,
  failure,
}: FailureCauseOfKind<"relay-registrar-unreachable">): string {
  switch (failure) {
    case "no-connection":
      return (
        `This device needs outbound access to ${host} on TCP port ${port}: ` +
        "if this network allows only some ports out, have that port opened " +
        "or run from a network that allows it."
      );
    case "name-not-resolved":
      return (
        "Check the registrar address this exchange is configured with and " +
        `that this device's DNS resolves ${host}, then run again.`
      );
    case "no-answer":
      return (
        "The registrar did not complete the request: ask whoever runs the " +
        "relay to check that its registrar is running and reachable from " +
        "this network, then run again."
      );
  }
}

function roundValuesToSend(count: string, scope: RoundSetScope): string {
  switch (scope) {
    case "every-key":
      return `a count-only exchange sends ${count} values for every linkage key`;
    case "widest-key":
      return `a count-only exchange sends ${count} values for its widest linkage key`;
    case "first-key":
      return `the first linkage key gives you at least ${count} values to send`;
  }
}

const SET_REFUSED_AT: Record<SetOverLimitStage, string> = {
  "before-contact": ", so nothing was sent.",
  "after-terms":
    ", so the exchange stopped before any linkage key was sent and told " +
    "your partner.",
  "in-round":
    ", so the exchange stopped before sending it and told your partner.",
};

function setOverLimitSentence(
  cause: FailureCauseOfKind<"set-over-limit">,
): string {
  if (cause.limit === "uncounted")
    return (
      "Alcove could not count the values the first linkage key gives you " +
      "to send, so it cannot confirm " +
      (cause.stage === "before-contact"
        ? "one PSI set can hold them, and nothing was sent."
        : "your partner can receive them, and the exchange stopped before " +
          "any linkage key was sent and told your partner.")
    );
  const count = formatCount(cause.valueCount);
  const limit = formatCount(cause.limitValues);
  const values =
    cause.scope === undefined
      ? `the set you send for this linkage key holds ${count} values`
      : roundValuesToSend(count, cause.scope);
  const over =
    cause.limit === "partner-ceiling"
      ? `over the ${limit} your partner can receive in one PSI set`
      : `over the ${limit} one ${cause.scope === undefined ? "" : "PSI "}set can hold`;
  const head =
    cause.limit === "partner-ceiling"
      ? "Too large for your partner"
      : "Too large to send";
  return `${head}: ${values}, ${over}${SET_REFUSED_AT[cause.stage]}`;
}

const counted = (count: number, noun: string, nouns = `${noun}s`): string =>
  `${formatCount(count)} ${count === 1 ? noun : nouns}`;

const unreadLimit = (failure: UnreadMessagesOverLimitFailure): string =>
  failure.limit === "bytes"
    ? counted(failure.limitBytes, "byte")
    : counted(failure.limitMessages, "message");

const declaredSize = (who: string, party: SinglePassPartySize): string =>
  `${who} declared ${counted(party.effectiveKeyCount, "effective linkage key")} ` +
  `across ${counted(party.recordCount, "record")}, which is ` +
  counted(valueSlots(party), "value slot");

function singlePassOverLimitSentence(
  cause: FailureCauseOfKind<"single-pass-over-limit">,
): string {
  switch (cause.limit) {
    case "browser-dataset":
      return (
        "This dataset is too large to try all keys at once in a browser: " +
        `${counted(cause.recordCount, "declared record")} across ` +
        `${counted(cause.linkageKeyCount, "linkage key")} exceed the ` +
        "limit for trying all keys at once."
      );
    case "value-slots": {
      const { local, partner } = cause;
      const breach = singlePassCeilingBreach(local, partner, cause.limitSlots);
      const found =
        breach === "local"
          ? declaredSize("you", local)
          : breach === "partner"
            ? declaredSize("your partner", partner)
            : `${declaredSize("you", local)}, and ${declaredSize("your partner", partner)}`;
      return (
        `This ${breach === "local" ? "dataset" : "exchange"} is too large ` +
        `to try all keys at once: ${found}, above the limit of ` +
        `${counted(cause.limitSlots, "value slot")} per party in an exchange ` +
        "with a browser" +
        (breach === "partner"
          ? `, while your own ${counted(valueSlots(local), "value slot")} ${valueSlots(local) === 1 ? "is" : "are"} within it.`
          : ".")
      );
    }
    case "frame":
      return (
        `With all keys tried at once, the ${cause.frame} came to ` +
        `${counted(cause.frameBytes, "byte")}, above the ` +
        `${counted(cause.limitBytes, "byte")} one encrypted message can hold, ` +
        "so the exchange stopped and your partner was told."
      );
    case "distinct-values":
      return (
        "Too large to send: your records give more than " +
        `${formatCount(cause.limitValues)} distinct linkage key values, the ` +
        "most one set can hold when all keys are tried at once, so the " +
        "exchange stopped before masking them and told your partner."
      );
  }
}

function coordinationServerConnectionFailedSentence(
  cause: FailureCauseOfKind<"coordination-server-connection-failed">,
): string {
  if (cause.failure === "no-confirmation")
    return (
      "The coordination server did not accept this side within " +
      `${formatWaitDuration(cause.timedOutMs)}.`
    );
  const waited =
    cause.waiting === true ? " while this side waited for your partner" : "";
  switch (cause.failure) {
    case "no-connection":
      return cause.waiting === true
        ? `The connection to the coordination server failed${waited}.`
        : "Could not connect to the coordination server.";
    case "closed":
      return (
        "The coordination server closed the connection" +
        (cause.waiting === true ? waited : " before it accepted this side") +
        "."
      );
    case "server-error":
      return `The coordination server reported an error and closed the connection${waited}.`;
  }
}

const RELAY_KEY_SENTENCES: Record<(typeof RELAY_KEY_STATES)[number], string> = {
  "not-enrolled": "The WebSocket relay holds no key for this exchange.",
  "other-key":
    "The WebSocket relay refused this side's proof: the key it holds for " +
    "this exchange is not the one this side's shared secret derives.",
  "other-key-after-rotation":
    "The WebSocket relay refused this side's proof: the key it holds for " +
    "this exchange is not the one this side's shared secret derives, and " +
    "may be the one your partner's derives, since a run stopped before both " +
    "of you saved a new shared secret.",
};

function relayProofExpiredSentence({
  relayClock,
}: FailureCauseOfKind<"relay-proof-expired">): string {
  switch (relayClock) {
    case undefined:
      return (
        "The WebSocket relay refused this side's proof as expired, so this " +
        "device's clock and the relay's differ."
      );
    case "used":
      return (
        "The WebSocket relay refused this side's proof as expired again, " +
        "after this side made it on the relay's own clock."
      );
    case "unusable":
      return (
        "The WebSocket relay refused this side's proof as expired, and the " +
        "time it stated as its clock is one this side cannot make a proof at."
      );
  }
}

const RELAY_CONNECTION_SENTENCES: Record<
  (typeof RELAY_CONNECTION_FAILURES)[number],
  string
> = {
  "no-connection": "Could not connect to the WebSocket relay.",
  full: "The WebSocket relay is serving as many exchanges as it allows.",
  "proof-not-checked": "The WebSocket relay could not check this side's proof.",
  "hello-timed-out":
    "The WebSocket relay closed the connection before this side's proof " +
    "reached it.",
  "refused-message": "The WebSocket relay refused a message this side sent.",
  "unexpected-message":
    "The WebSocket relay sent a message this side does not take at that point.",
  "shut-down": "The WebSocket relay shut down.",
  idle:
    "The WebSocket relay closed the connection because nothing crossed it " +
    "within its idle limit.",
  "partner-stopped-receiving":
    "The WebSocket relay ended the exchange because your partner stopped " +
    "receiving.",
  "partner-dropped":
    "Your partner's connection to the WebSocket relay ended without a clean " +
    "close.",
  "partner-not-started":
    "Your partner did not answer at the WebSocket relay in time.",
};

const MEETING_SERVER_NAMES: Record<MeetingServer, string> = {
  "coordination-server": "coordination server",
  relay: "WebSocket relay",
};

function turnCredentialNotMintedSentence(
  cause: FailureCauseOfKind<"turn-credential-not-minted">,
): string {
  const notMinted =
    `${TURN_PROVIDER_NAMES[cause.provider]} did not issue a TURN credential ` +
    "for this run: ";
  switch (cause.failure) {
    case "refused":
      return `${notMinted}it answered HTTP ${cause.status}.`;
    case "no-connection":
      return `${notMinted}it could not be reached.`;
    case "no-answer":
      return `${notMinted}it did not answer within ${formatWaitDuration(cause.timedOutMs)}.`;
    case "not-ice-servers":
      return `${notMinted}its answer was not a list of TURN servers.`;
    case "no-usable-server":
      return `${notMinted}its answer listed no TURN server this run can use.`;
  }
}

// Each worded as a likelihood: an SSH server whose banner outruns the read
// that classified it lands here too.
const SFTP_PEER_ANSWER_DESCRIPTIONS: Record<
  (typeof SFTP_PEER_ANSWER_SHAPES)[number],
  string
> = {
  http:
    "an HTTP response, not an SSH identification string - most likely a web " +
    "server, or a proxy or gateway intercepting this port",
  "tls-alert":
    "a TLS alert record, not an SSH identification string - most likely a " +
    "service speaking TLS, or a TLS-terminating proxy",
  unrecognized:
    "not an SSH identification string - most likely something other than an " +
    "SSH server answering this port",
};

function sftpServerNotSshSentence(
  cause: FailureCauseOfKind<"sftp-server-not-ssh">,
): string {
  return cause.answer === "closed-unanswered"
    ? "The SFTP server never identified itself: it accepted the connection " +
        "and closed it having sent nothing, so the connection was most " +
        "likely stopped in front of the server."
    : "The SFTP server did not identify itself: the first bytes it sent " +
        `were ${SFTP_PEER_ANSWER_DESCRIPTIONS[cause.shape]}.`;
}

/** The key-agreement primitives `missing` names, joined for a sentence. */
export function sshKeyExchangePrimitiveNames(
  missing: ReadonlyArray<SshKeyExchangePrimitive>,
): string {
  return missing.join(", ");
}

const NOTHING_SENT_AT_HELLO =
  ", so the exchange stopped before any of your data was sent.";

function fileHandlingMismatchSentence({
  setting,
  thisSideOn,
}: FailureCauseOfKind<"file-handling-mismatch">): string {
  const [on, off] =
    setting === "retain-files"
      ? ["keeps the exchange files after the exchange", "deletes them"]
      : ["starts the exchange without a lock file", "uses one"];
  return (
    (thisSideOn
      ? `This side ${on} and your partner's run ${off}`
      : `Your partner's run ${on} and this side ${off}`) + NOTHING_SENT_AT_HELLO
  );
}

const STOPPED_BEFORE_KEYS_SENT =
  "stopped before any linkage key or payload was sent";

function termsChangeNotTakenSentence(
  cause: FailureCauseOfKind<"terms-change-not-taken">,
): string {
  switch (cause.reason) {
    case "unattended":
      return (
        "This run is not attended (no terminal on stdin), so it did not " +
        "take on your partner's linkage terms, wrote them beside " +
        `the configuration, and ${STOPPED_BEFORE_KEYS_SENT}.`
      );
    case "not-continuable":
      return (
        "Your partner's linkage terms differ from yours in the linkage " +
        "fields, keys, algorithm, strategy, or output direction, which this " +
        "run was prepared under, or in your partner's deduplicate, which a " +
        "run does not take on, so this run wrote them beside the " +
        "configuration and " +
        `${STOPPED_BEFORE_KEYS_SENT}.`
      );
    case "would-not-load":
      return (
        "Your partner's linkage terms would leave the configuration unable " +
        `to load (its ${cause.invalidTerm} term would be invalid), so the ` +
        `exchange ${STOPPED_BEFORE_KEYS_SENT} and the configuration was ` +
        "not changed."
      );
    case "declined":
      return (
        "You did not accept your partner's linkage terms, so the " +
        `exchange ${STOPPED_BEFORE_KEYS_SENT} and the configuration was ` +
        "not changed."
      );
  }
}

const PAYLOAD_COLUMNS_DECLINED_CONFIGURATION_CLAUSES: Record<
  (typeof PAYLOAD_COLUMNS_DECLINED_CONFIGURATIONS)[number],
  string
> = {
  none: ".",
  "not-written": ", and no configuration was written.",
  "not-recorded":
    ", and no columns you receive were recorded in the configuration.",
};

const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(2)} GB`;

const megabytes = (bytes: number): string => `${(bytes / 1e6).toFixed(1)} MB`;

function memoryShortfallSentence(
  cause: FailureCauseOfKind<"memory-shortfall">,
): string {
  switch (cause.check) {
    case "own-input":
      return (
        `The ${formatCount(cause.records)} CSV records this command reads need ` +
        `at least ${gigabytes(cause.needBytes)} of heap, more than this ` +
        `process's limit of ${gigabytes(cause.heapLimitBytes)}, so it stopped.`
      );
    case "partner-message":
      return (
        `Your partner's message is ${megabytes(cause.messageBytes)} and ` +
        `needs about ${gigabytes(cause.needBytes)} of memory to process, but ` +
        `this machine has ${gigabytes(cause.availableBytes)} available now, ` +
        "so the exchange stopped."
      );
  }
}

function listedClauses(clauses: ReadonlyArray<string>): string {
  return clauses.length <= 2
    ? clauses.join(" and ")
    : `${clauses.slice(0, -1).join(", ")}, and ${clauses.at(-1)}`;
}

/** What the `ssn` columns named hold where it is only the last four digits, as
 * a clause: `column "ssn" holds only the last four digits of a Social Security
 * number`. */
export function lastFourOnlyClause(names: ReadonlyArray<string>): string {
  const [columns, hold] =
    names.length === 1 ? ["column", "holds"] : ["columns", "hold"];
  return (
    `${columns} ${listedClauses(names.map((name) => `"${name}"`))} ${hold} ` +
    "only the last four digits of a Social Security number"
  );
}

/** The way on in an exchange whose terms each party's own file sets, where both
 * files hold only the last four digits. */
export const BOTH_FILES_LAST_FOUR_STEP =
  "If your partner's file also holds only the last four digits, you can both " +
  "name the column ssn4 instead.";

function matchingColumnClause(
  columns: ReadonlyArray<BlankMatchingColumn>,
  blankConsequence: (count: number) => string,
): string {
  const blank = columns.filter(({ lastFourOnly }) => lastFourOnly !== true);
  const lastFour = columns.filter(({ lastFourOnly }) => lastFourOnly === true);
  const parts: Array<string> = [];
  if (blank.length > 0)
    parts.push(
      listedClauses(
        blank.map(
          ({ name, type }) =>
            `column "${name}" produces no ${MATCHING_VALUE_WORDS[type]}`,
        ),
      ) + ` in any row${blankConsequence(blank.length)}`,
    );
  if (lastFour.length > 0)
    parts.push(
      `${lastFourOnlyClause(lastFour.map(({ name }) => name))}, so the keys ` +
        "that need the full number would find nothing",
    );
  return parts.join(", and ");
}

/** What the blank `columns` lack, as a clause: `column "ssn" produces no Social
 * Security number in any row`. One that holds only the last four digits says
 * so, and what that leaves. */
export function matchingColumnBlankClause(
  columns: ReadonlyArray<BlankMatchingColumn>,
): string {
  return matchingColumnClause(columns, () => "");
}

/** {@link matchingColumnBlankClause} with what every column's lack leaves. */
export function matchingColumnBlankReason(
  columns: ReadonlyArray<BlankMatchingColumn>,
): string {
  return matchingColumnClause(
    columns,
    (count) =>
      `, so ${count === 1 ? "it" : "they"} cannot be used for matching`,
  );
}

function matchingColumnBlankSentence({
  columns,
}: FailureCauseOfKind<"matching-column-blank">): string {
  return (
    `C${matchingColumnBlankReason(columns).slice(1)}, and nothing was sent to ` +
    "your partner."
  );
}

function inactivityLimitReachedSentence({
  wait,
  waitedMs,
  limit,
  unconfirmedHello,
}: FailureCauseOfKind<"inactivity-limit-reached">): string {
  const within =
    `within ${formatWaitDuration(waitedMs)}` +
    (limit === "record-counts"
      ? ", the wait set from the two parties' record counts"
      : "");
  switch (wait) {
    case "message":
      return (
        `No message arrived from your partner ${within}` +
        (unconfirmedHello === true
          ? ", and no partner was confirmed: the hello file found at start " +
            "may be left over."
          : ", so they appear to have gone silent.")
      );
    case "delivery":
      return `Your partner did not take this side's last message ${within}.`;
    case "file-operation":
      return (
        `A file operation got no answer ${within}, so the exchange stopped ` +
        "waiting for it."
      );
  }
}

// A run can spend part of its wait before it connects, which leaves an odd
// count of seconds; from ten minutes up the nearest minute says it better.
const statedArrivalWait = (waitedMs: number): number =>
  waitedMs < 600_000 ? waitedMs : Math.round(waitedMs / 60_000) * 60_000;

const NO_DIRECT_CONNECTION_SENTENCE_ENDS: Record<
  NoDirectConnectionRelay,
  string
> = {
  turn: "neither a direct connection nor this side's relay connected you.",
  websocket: "neither a direct connection nor this side's relay connected you.",
  "left-out":
    "your networks blocked a direct connection, and this side's allowed " +
    "relays left out its relay.",
  none: "your networks blocked a direct connection.",
};

const SENTENCES: {
  readonly [K in FailureCauseKind]: (cause: FailureCauseOfKind<K>) => string;
} = {
  "partner-never-arrived": ({ channel, waitedMs, sharedName, ignoredHello }) =>
    `Your partner did not ${MEETING_PLACE[channel ?? "unknown"]} ` +
    (waitedMs === undefined
      ? "in the time this run waited"
      : `within ${formatWaitDuration(statedArrivalWait(waitedMs))}`) +
    (sharedName !== true
      ? ""
      : channel === "filedrop" || channel === "sftp"
        ? ", and a file with this side's name appeared in it"
        : ", and a file with this side's name appeared during the wait") +
    (ignoredHello === undefined
      ? ""
      : "; at start-up, this run ignored a partner hello file nobody had " +
        `answered for ${formatFileAge(ignoredHello.ageMs)}, past the limit ` +
        `of ${formatWaitDuration(ignoredHello.windowMs)}`) +
    ".",
  "folder-missing": ({ path, code }) =>
    code === "ENOENT"
      ? `The folder ${path} does not exist (ENOENT).`
      : `The path ${path} does not name a folder (ENOTDIR).`,
  "relay-registrar-unreachable": relayRegistrarUnreachableSentence,
  "relay-key-not-registered": ({ failure }) =>
    RELAY_KEY_NOT_REGISTERED_SENTENCES[failure],
  "partner-stopped-responding": ({ silentMs }) =>
    "Your partner stopped responding during matching: nothing arrived from " +
    `them for ${formatWaitDuration(silentMs)}.`,
  "set-over-limit": setOverLimitSentence,
  "single-pass-over-limit": singlePassOverLimitSentence,
  "matches-over-limit": (cause) =>
    "This exchange found " +
    (cause.list === "grouping"
      ? "more matches than it can send"
      : `${counted(cause.matchCount, "match", "matches")}, more than the ` +
        `${formatCount(cause.limitMatches)} it can send`) +
    ", so it stopped and told your partner.",
  "shared-secret-unusable": (cause) =>
    cause.problem === "malformed"
      ? "The key file's sharedSecret is not a base64url-encoded 32-byte " +
        "value (43 base64url characters)."
      : `The shared secret expired ${localTimeText(cause.expires)}` +
        (cause.stage === "before-next-saved"
          ? ", before the next one was saved."
          : "."),
  "key-file-unusable": ({ path, problem }) =>
    LOCAL_CHECK_CAUSE_SENTENCES[KEY_FILE_CHECK_CAUSES[problem]](path),
  "partner-not-verified": () =>
    "The check that proves your partner holds this exchange's shared secret " +
    "did not pass.",
  "partner-stopped-at-matching": () =>
    "Matching could not start because your partner's run stopped.",
  "partner-refused-certificate": ({ certificate }) =>
    certificate === "absent"
      ? "Your partner stopped the exchange because they sign receipts and " +
        "this exchange does not."
      : "Your partner stopped the exchange because they have a different " +
        "signing fingerprint on file for you.",
  "message-write-unconfirmed": (cause) =>
    cause.failure === "sequence-spent"
      ? `Cannot send: sequence number ${cause.seq} was spent on a write the ` +
        "transport could not confirm, so the partner may already hold a " +
        "message under it."
      : "The message may or may not have reached the partner: " +
        (cause.failure === "rename-unconfirmed"
          ? "renaming its file into place was cut off before the server " +
            "answered and could not be confirmed afterwards."
          : "its write did not complete."),
  "shared-name-at-entry": () =>
    "The exchange directory holds a hello file with this side's name, so " +
    "this run takes it for its own leftover.",
  "other-run-files-at-entry": ({ severalPartnerHellos }) =>
    severalPartnerHellos === true
      ? "A shared folder serves one partner, but several partner hello files " +
        "are present."
      : "The exchange directory holds files from another run.",
  "key-exchange-timed-out": () =>
    "Your partner did not answer in time during the key exchange.",
  "inactivity-limit-reached": inactivityLimitReachedSentence,
  "rename-refused": () =>
    "A file this side wrote under a temporary name could not be renamed into " +
    "place, so the server may not allow renames.",
  "unread-messages-over-limit": (cause) =>
    "Messages from your partner arrived faster than this device read them, " +
    `and the unread messages went over the limit of ${unreadLimit(cause)}.`,
  "coordination-server-connection-failed":
    coordinationServerConnectionFailedSentence,
  "role-taken": ({ at, heldMs }) =>
    `The ${MEETING_SERVER_NAMES[at]} already holds a connection in this ` +
    "side's role for this exchange" +
    (heldMs === undefined
      ? "."
      : `, ${formatWaitDuration(heldMs)} after this run's previous ` +
        "connection attempt ended."),
  "coordination-key-refused": () =>
    "The coordination server refused this side's API key.",
  "coordination-certificate-unverified": ({ check }) =>
    check === "failed"
      ? "The coordination server's TLS certificate did not verify."
      : "The connection to the coordination server failed, and this run's " +
        "connections may go through a proxy, so this run did not check " +
        "whether the server's TLS certificate was the cause.",
  "partner-left-before-start": ({ at }) =>
    at === "relay"
      ? "Your partner left the WebSocket relay before the exchange started."
      : "Your partner left the coordination server before the connection " +
        "to them opened.",
  "partner-connection-closed": () =>
    "The connection to your partner closed before the exchange finished.",
  "no-direct-connection": ({ relay }) =>
    "You and your partner were both online, but " +
    NO_DIRECT_CONNECTION_SENTENCE_ENDS[relay],
  "turn-key-refused": ({ provider, status }) =>
    `${TURN_PROVIDER_NAMES[provider]} refused the TURN key id or its API ` +
    `token: it answered HTTP ${status}.`,
  "turn-credential-not-minted": turnCredentialNotMintedSentence,
  "relay-key-refused": ({ state }) => RELAY_KEY_SENTENCES[state],
  "relay-proof-expired": relayProofExpiredSentence,
  "relay-connection-failed": (cause) =>
    cause.failure === "lost"
      ? "The connection to the WebSocket relay was lost (close code " +
        `${cause.closeCode}).`
      : RELAY_CONNECTION_SENTENCES[cause.failure],
  "partner-channel-not-reliable": () =>
    "Your partner opened a data channel that can lose or reorder messages, " +
    "so this run refused it before anything was sent.",
  "sftp-host-key-not-pinned": () =>
    "No host key is pinned for the SFTP server, and this run cannot ask " +
    "anyone to trust the key the server presents, so it did not connect.",
  "sftp-host-key-not-trusted": () =>
    "The SFTP server's host key was not trusted, so this run sent no " +
    "credential and pinned nothing.",
  "sftp-host-key-not-read": () =>
    "This run could not read the SFTP server's host key, so it pinned " +
    "nothing and sent no credential.",
  "sftp-host-key-changed": ({ presented }) =>
    `The SFTP server presented a host key with fingerprint ${presented}, ` +
    "which is not the one this exchange expects, so this run ended without " +
    "connecting to that server again.",
  "sftp-server-not-ssh": sftpServerNotSshSentence,
  "sftp-connections-refused": () =>
    "The SFTP server is refusing connections from this address for a short " +
    "time, usually after failed sign-ins: it answered " +
    `"${SFTP_CONNECTIONS_REFUSED_LINE.trimEnd()}" where it should have ` +
    "identified itself.",
  "sftp-sessions-cut-off": () =>
    "The SFTP server keeps ending the connection: it did so twice in a row " +
    "at one step of this run, such as sending a large file, so the run could " +
    "not finish.",
  "sftp-server-unreachable": sftpServerUnreachableSentence,
  "sftp-sign-in-refused": ({ username, credential }) =>
    credential === undefined
      ? `The SFTP server refused to sign in user ${username}, and this run has no password or key to offer.`
      : `The SFTP server refused ${SIGN_IN_CREDENTIAL_WORDS[credential]} for user ${username}.`,
  "sftp-sign-in-unfinished": ({ username, timedOutMs }) =>
    timedOutMs === undefined
      ? `The connection to the SFTP server ended during the sign-in for user ${username}.`
      : `The SFTP server did not finish the sign-in for user ${username} within ${formatWaitDuration(timedOutMs)}.`,
  "sftp-folder-missing": ({ path }) =>
    `The folder ${path} does not exist on the SFTP server.`,
  "sftp-key-exchange-unsupported": ({ missing }) =>
    "The SFTP server accepts no key exchange this device can perform: its " +
    `crypto provider offers no ${sshKeyExchangePrimitiveNames(missing)}.`,
  "sftp-connect-timed-out": ({ phase, timedOutMs }) =>
    (phase === "handshake"
      ? "The SFTP server did not complete the connection"
      : "The SFTP server accepted this connection's key and then did not " +
        "start SFTP") +
    ` within ${formatWaitDuration(timedOutMs)}, so no SFTP session was ` +
    "established.",
  "sftp-lock-file-not-created": () =>
    "The SFTP server could not create the lock file, and no file is there, " +
    "so the server failed rather than your partner taking the lock first.",
  "exchange-file-not-regular": ({ path }) =>
    `The path ${path} in the exchange folder is not a regular file, so this ` +
    "run did not open it.",
  "file-handling-mismatch": fileHandlingMismatchSentence,
  "result-not-delivered": (cause) =>
    cause.failure === "stalled"
      ? "Nothing more of the result left the process for " +
        `${formatWaitDuration(cause.timedOutMs)}, so the reader has stopped ` +
        "taking it and what is past that point is lost."
      : "The result could not be written to stdout, so what is past the " +
        "point it stopped is lost.",
  "result-file-not-written": ({ path }) =>
    `The results file could not be written in the folder ${path}.`,
  "terms-change-not-taken": termsChangeNotTakenSentence,
  "payload-columns-declined": ({ configuration }) =>
    "You did not accept the payload columns your partner declares it sends " +
    "you, so the exchange stopped before sending any of your linkage keys " +
    "or payload" +
    PAYLOAD_COLUMNS_DECLINED_CONFIGURATION_CLAUSES[configuration],
  "payload-columns-not-recorded": () =>
    "The run could not record in the configuration the payload columns your " +
    "partner declares it sends you, so it stopped before any linkage key or payload was sent.",
  "memory-shortfall": memoryShortfallSentence,
  "matching-column-blank": matchingColumnBlankSentence,
  "final-message-unconfirmed": ({ ending }) =>
    ending === "wait-expired"
      ? "Your partner did not confirm receiving your last message " +
        "before the wait for them ran out, so their exchange may have ended " +
        "without it."
      : "The connection closed before your partner confirmed receiving your " +
        "last message, so they may or may not have received it.",
};

/**
 * The one sentence stating what happened for `cause`: plain ASCII words ending
 * in a period, with the errno code in parentheses where there is one. It names
 * no flag or control; the app appends its own remedy.
 */
export function failureCauseSentence(cause: FailureCause): string {
  return (SENTENCES[cause.kind] as (c: FailureCause) => string)(cause);
}

/**
 * An `Error` whose message is {@link failureCauseSentence} of `cause`, tagged
 * with it by {@link markFailureCause}.
 */
export function failureCauseError(cause: FailureCause): Error {
  return markFailureCause(new Error(failureCauseSentence(cause)), cause);
}

/**
 * The remedy for a connection to the coordination server that failed or
 * ended: no setting changes it, so every app states it alike.
 */
export const COORDINATION_SERVER_CONNECTION_FAILED_REMEDY =
  "Check that this device can reach the coordination server, then run the " +
  "exchange again; if it keeps failing, ask whoever runs that server to " +
  "check it.";

/**
 * The remedy for a TURN credential the provider did not issue: no setting
 * changes it, so every app states it alike.
 */
export function turnCredentialNotMintedRemedy(
  cause: FailureCauseOfKind<"turn-credential-not-minted">,
): string {
  return cause.failure === "no-connection" || cause.failure === "no-answer"
    ? `Check that this device can reach ${TURN_PROVIDER_NAMES[cause.provider]} ` +
        "over HTTPS, then run the exchange again."
    : "Run the exchange again later.";
}

/**
 * The remedy for an SFTP server's host key the operator did not trust at
 * first use: no setting changes it, so every app states it alike.
 */
export const SFTP_HOST_KEY_NOT_TRUSTED_REMEDY =
  "Check the server's host key fingerprint with its administrator, then run " +
  "again and trust the key if it matches.";

/** The remedy for an SFTP server refusing connections for a time. */
export const SFTP_CONNECTIONS_REFUSED_REMEDY =
  "Wait a few minutes, then try again.";

/**
 * The remedy for an SFTP server that keeps ending the connection: signing in
 * for each look at the folder does not help a step longer than its limit, so
 * every app states it alike.
 */
export const SFTP_SESSIONS_CUT_OFF_REMEDY =
  "Ask whoever runs the server whether it limits how long one connection may " +
  "last, and whether that limit can be raised. Then run the exchange again.";

/**
 * The remedy for an SFTP server that could not create the lock file: no
 * setting changes it, so every app states it alike.
 */
export const SFTP_LOCK_FILE_NOT_CREATED_REMEDY =
  "Ask the server's administrator what the server logged, such as a full " +
  "disk, a permissions problem, or a quota, then run the exchange again.";

/**
 * What a webrtc no-show from a key file adds: two parties on different
 * secrets derive different rendezvous ids and never meet, so an older copy of
 * the key file is reported only here (docs/WHEN_A_RUN_FAILS.md, "Out-of-sync
 * tokens").
 */
export const OLDER_KEY_FILE_NO_SHOW_REMEDY =
  "If your partner did start, one of you may be running from an older copy " +
  "of the key file, such as one restored from a backup or copied from " +
  "another machine: run from the newest copy, or ask your partner for a new " +
  "invitation.";

/**
 * The step for a run that met the youngest of `count` partner files nobody had
 * answered and did not verify its partner. The partner starts again because
 * their waiting run has answered this side's file and takes no second one. The
 * files go between the two runs because a young one nobody has answered stops
 * the partner's new run, and stopping the old run can leave this side's own
 * without an answer. `shownName` ends the text and is redacted by the caller.
 */
export const metYoungestPartnerFileStep = ({
  shownName,
  count,
}: {
  shownName: string;
  count: number;
}): string =>
  `This run met the youngest of ${count} unanswered partner files. It may not ` +
  "be your partner's. Ask them to stop their run. Delete all files ending in " +
  "-hello-<number>.json in your folder or folders, if no other exchange uses " +
  "them. Ask them to start again, then accept again, with any new " +
  `invitation. The file: ${shownName}`;

/**
 * What two sides that set their folders differently may have done, for a
 * failure that does not show it: neither side reads the other's folders.
 */
export const ONE_FOLDER_AGAINST_TWO =
  "one of you may use one folder and the other two";

/**
 * {@link ONE_FOLDER_AGAINST_TWO} for two sides that differ in whether they keep
 * the exchange files, by this side's folders. Two folders need the files kept,
 * so the side that deletes them uses one.
 */
export const PARTNER_FOLDERS_MAY_DIFFER = {
  "this-side-two": "Your partner may use one folder while you use two.",
  "this-side-one": "Your partner may use two folders while you use one.",
} as const;

/** The keys of `alcove.yaml` that take a side from two folders to one that
 * deletes the exchange files, and back. */
export const FOLDER_CHANGE_KEYS = {
  "to-one":
    "set path in place of inbound_path and outbound_path, and remove " +
    "retain_files and lockless_rendezvous",
  "to-two":
    "set retain_files, lockless_rendezvous, and timestamp_in_filename to true " +
    "and, if they use two, set inbound_path and outbound_path in place of path",
} as const;

/** The check before any step that clears leftover files. */
export const FOLDER_UNUSED_CHECK =
  "Check that neither side, nor any other exchange, is using this folder.";

/**
 * The command line's step for files another run left in the exchange folder.
 * The time is the default wait on a silent partner; a partner that set its own
 * `inactivity_timeout_ms`, or is matching large files, takes that long.
 */
export const CLEAR_LEFTOVER_FILES_STEP =
  `${FOLDER_UNUSED_CHECK} If your partner's run is still waiting, ask them to ` +
  "stop it, or wait for it to end, usually in about " +
  `${formatWaitDuration(DEFAULT_PEER_INACTIVITY_TIMEOUT_MS)}. Then run one ` +
  "side, once, with --sweep-exchange-files before the other starts.";

/** {@link CLEAR_LEFTOVER_FILES_STEP} where this side sets `retain_files`, which
 * refuses the sweep. */
export const DELETE_LEFTOVER_FILES_STEP = `${FOLDER_UNUSED_CHECK} Then delete the listed files.`;

/**
 * The step where the leftover files include ones an exchange kept, which may be
 * a party's record of it: the sweep refuses them, so no step names it. A run
 * that keeps its own files ignores them, so only a run over one folder meets
 * them. `move` and `retry` say how the app showing the step does each.
 */
export function keptFilesStep(move: string, retry: string): string {
  return (
    "An earlier exchange kept some of these files, and they may be a record " +
    "of it. Agree with your partner on an empty folder that you both change " +
    `to, or ${move} once you both agree that nobody needs them there. Then ` +
    `${retry}. If you changed from two folders to one, your partner has to ` +
    "change too."
  );
}

/** {@link keptFilesStep} as the command line and the console state it. */
export const KEPT_FILES_STEP = keptFilesStep(
  "move these files away",
  "run again",
);

/** The remedy for a partner that left before the exchange started. */
export const PARTNER_LEFT_BEFORE_START_REMEDY =
  "Agree on a time with your partner, then both of you run the exchange " +
  "again.";

/** The remedy for a connection that closed before the exchange finished, which
 * ends the run on both sides. */
export const PARTNER_CONNECTION_CLOSED_REMEDY =
  "Ask your partner to run the exchange again, then run it again yourself.";

/** What a relay does for two parties whose networks let no direct connection
 * open. */
export const RELAY_GETS_ROUND_IT = "A relay usually gets round this.";

/** What a partner sets to use a relay, whichever app they use. */
export const PARTNER_RELAY_SETTINGS =
  '"Use this site\'s relay server" in the web app, or connection.turn on the ' +
  "command line";

/**
 * The remedy for a partner data channel that can lose or reorder messages:
 * no setting on this side changes what the partner's software opens.
 */
export const PARTNER_CHANNEL_NOT_RELIABLE_REMEDY =
  "Ask your partner to connect with the Alcove web app or command-line " +
  "application, then run the exchange again.";

/**
 * The remedy for a last message the partner did not confirm: no setting
 * changes what the partner's run took, so each app that reports it states it.
 */
export const FINAL_MESSAGE_UNCONFIRMED_REMEDY =
  "Check with your partner that their exchange finished before either of you " +
  "relies on their copy.";

/** The remedy for a partner that stopped responding during matching. */
export const PARTNER_STOPPED_RESPONDING_REMEDY =
  "Ask your partner to check their run, then run the exchange again.";

const relayOperatorCheckStep = (ask: string): string =>
  `Run the exchange again; if it fails the same way, ask ${ask}`;

const RELAY_OPERATOR_CHECK_STEP = relayOperatorCheckStep(
  "whoever runs the relay to check it.",
);

/**
 * The remedy for a WebSocket relay address the partner's invitation set and
 * this side cannot change.
 */
export const INVITATION_RELAY_REMEDY =
  "The relay came from your partner's invitation. Ask them to check it or to " +
  "send a new invitation.";

/**
 * The remedy for a WebSocket relay's refusal of an expired proof: no setting
 * changes it, so every app states it alike.
 */
export function relayProofExpiredRemedy({
  relayClock,
}: FailureCauseOfKind<"relay-proof-expired">): string {
  return relayClock === undefined
    ? "Correct this device's clock, then run the exchange again."
    : RELAY_OPERATOR_CHECK_STEP;
}

/**
 * The remedy for a WebSocket relay connection that failed or ended, naming no
 * setting; where `relaySource` is `own`, each app names the setting that holds
 * the address for `refused-message` and `unexpected-message`. `operatorAsk`
 * ends every sentence that sends the reader to whoever runs the relay, for an
 * app that knows who that is.
 */
export function relayConnectionFailedRemedy(
  cause: FailureCauseOfKind<"relay-connection-failed">,
  operatorAsk?: string,
): string {
  const operatorCheckStep =
    operatorAsk === undefined
      ? RELAY_OPERATOR_CHECK_STEP
      : relayOperatorCheckStep(operatorAsk);
  switch (cause.failure) {
    case "no-connection":
    case "lost":
      return (
        "Check that this device can reach the WebSocket relay, then run " +
        "the exchange again; if it keeps failing, ask " +
        (cause.relaySource === "invitation"
          ? "your partner to check the relay."
          : (operatorAsk ?? "whoever runs that relay to check it."))
      );
    case "full":
      return "Wait a few minutes, then run the exchange again.";
    case "proof-not-checked":
      return operatorCheckStep;
    case "hello-timed-out":
      return "Check the network connection, then run the exchange again.";
    case "refused-message":
    case "unexpected-message":
      return cause.relaySource === "invitation"
        ? INVITATION_RELAY_REMEDY
        : operatorCheckStep;
    case "shut-down":
      return "Run the exchange again once the relay is back.";
    case "idle":
      return PARTNER_LEFT_BEFORE_START_REMEDY;
    case "partner-stopped-receiving":
    case "partner-dropped":
    case "partner-not-started":
      return PARTNER_STOPPED_RESPONDING_REMEDY;
  }
}

/**
 * The `transport` failure of a wait on the partner that ran out during
 * matching, tagged with the `partner-stopped-responding` cause: a parked
 * receive at the partner-silence bound, or over file-sync a receive or a send
 * that waited through the partner's PSI step.
 */
export function partnerStoppedRespondingError(
  silentMs: number,
): ConnectionError {
  const cause: FailureCause = { kind: "partner-stopped-responding", silentMs };
  return markFailureCause(
    new ConnectionError(failureCauseSentence(cause), "transport"),
    cause,
  );
}

/**
 * The `transport` failure of a connection that closed or was lost before the
 * exchange finished, tagged with the `partner-connection-closed` cause.
 * `message` takes the place of the catalog's sentence where the operation that
 * met the close says more of it.
 */
export function partnerConnectionClosedError(
  message?: string,
): ConnectionError {
  const cause: FailureCause = { kind: "partner-connection-closed" };
  return markFailureCause(
    new ConnectionError(message ?? failureCauseSentence(cause), "transport"),
    cause,
  );
}

/**
 * The remedy for messages that arrived faster than this party read them: no
 * setting changes the bound, so every app states it alike.
 */
export const UNREAD_MESSAGES_OVER_LIMIT_REMEDY =
  "Run the exchange again when this device is less busy, or on a faster " +
  "device.";

/**
 * The `transport` failure the inbound queue raises when a message would take
 * the messages it holds unread past a bound, tagged with the
 * `unread-messages-over-limit` cause. A retry can succeed, so it is not
 * classed as a refusal.
 */
export function unreadMessagesOverLimitError(
  failure: UnreadMessagesOverLimitFailure,
): ConnectionError {
  const cause: FailureCause = {
    kind: "unread-messages-over-limit",
    ...failure,
  };
  return markFailureCause(
    new ConnectionError(failureCauseSentence(cause), "transport"),
    cause,
  );
}

/**
 * The `protocol` failure the key exchange reports in place of `error` when
 * `error` holds the `unread-messages-over-limit` cause, else `undefined`. No
 * partner following the handshake sends enough to reach the inbound queue's
 * bound, so there it is the partner's refusal; the cause is dropped, so no
 * app offers the retry its remedy states.
 */
export function keyExchangeUnreadMessagesRefusal(
  error: unknown,
): ConnectionError | undefined {
  const cause = failureCauseOf(error);
  if (cause?.kind !== "unread-messages-over-limit") return undefined;
  return new ConnectionError(
    "Your partner sent messages out of turn during the key exchange, and " +
      `the unread messages went over the limit of ${unreadLimit(cause)}.`,
    "protocol",
  );
}

const SPLIT_INPUT_REMEDY =
  "Split the input into smaller files and run one exchange for each.";

const PARTNER_CEILING_REMEDY =
  "Split the input into smaller files and run one exchange for each, or " +
  "ask your partner to run the exchange with the command-line application.";

/**
 * The remedy for a set too large to send, or uncounted: no setting changes the
 * limit, so every app states it alike. A first round over the partner's
 * ceiling also names the command-line application.
 */
export function setOverLimitRemedy(
  cause: FailureCauseOfKind<"set-over-limit">,
): string {
  return cause.limit === "partner-ceiling" && cause.stage === "after-terms"
    ? PARTNER_CEILING_REMEDY
    : SPLIT_INPUT_REMEDY;
}

const ROUND_SET_LIMIT_REASONS: Record<
  SetOverLimitFailure["limit"],
  RoundSetLimitReason
> = {
  "set-maximum": "over-set-maximum",
  "partner-ceiling": "over-partner-ceiling",
  uncounted: "uncounted",
};

/**
 * The {@link RoundSetLimitError} for `cause`, its message the catalog's
 * sentence and its reason read from the cause's limit, tagged with the cause.
 */
export function setOverLimitError(
  cause: FailureCauseOfKind<"set-over-limit">,
  options?: ErrorOptions,
): RoundSetLimitError {
  return markFailureCause(
    new RoundSetLimitError(
      failureCauseSentence(cause),
      ROUND_SET_LIMIT_REASONS[cause.limit],
      options,
    ),
    cause,
  );
}

// The linkage keys are an agreed term, so the remedy names new terms with the
// partner rather than an edit.
const SINGLE_PASS_LOCAL_REMEDY =
  "Reduce the record count or split the dataset into smaller batches, or " +
  "agree on new terms with fewer linkage keys with your partner.";

const SINGLE_PASS_FAN_OUT_CLAUSE =
  " Removing a step that splits values or expands a key also lowers the count.";

// The reply carries the receiver's re-encrypted request, so both parties'
// data sets its size.
const SINGLE_PASS_REPLY_REMEDY =
  "To shrink it, either party can reduce its record count or split its " +
  "dataset into smaller batches, or the two parties can agree on new terms " +
  "with fewer linkage keys.";

const cascadeRemedy = (setting: string | undefined, condition = ""): string =>
  " The two of you can also agree on new terms that try one key at a time" +
  `${setting === undefined ? "" : ` (${setting})`}${condition}. That finds ` +
  "the same matches in more round trips, so it is slower over a shared " +
  "folder or SFTP.";

/**
 * The remedy for a single-pass exchange over its limit: no setting raises the
 * limit, so every app states it alike, naming the party whose data is over. It
 * offers new terms with cascade where the cause states that cascade fits,
 * followed by `cascadeSetting`, the setting an app's user writes for them.
 */
export function singlePassOverLimitRemedy(
  cause: FailureCauseOfKind<"single-pass-over-limit">,
  { cascadeSetting }: { cascadeSetting?: string } = {},
): string {
  switch (cause.limit) {
    case "browser-dataset":
      return (
        SINGLE_PASS_LOCAL_REMEDY +
        (cause.fansOut === true ? SINGLE_PASS_FAN_OUT_CLAUSE : "") +
        (cause.cascadeFits === true
          ? cascadeRemedy(
              cascadeSetting,
              ", if your partner's file is not too large for that either",
            )
          : "")
      );
    case "frame":
      return cause.frame === "reply"
        ? SINGLE_PASS_REPLY_REMEDY
        : SINGLE_PASS_LOCAL_REMEDY;
    case "distinct-values":
      return SINGLE_PASS_LOCAL_REMEDY;
    case "value-slots": {
      const { local, partner } = cause;
      const breach = singlePassCeilingBreach(local, partner, cause.limitSlots);
      const remedies: Array<string> = [];
      if (breach !== "partner")
        remedies.push(
          SINGLE_PASS_LOCAL_REMEDY +
            (cause.localFansOut === true ? SINGLE_PASS_FAN_OUT_CLAUSE : ""),
        );
      if (breach !== "local")
        remedies.push(
          (breach === "both"
            ? "Ask your partner to reduce their record count or split their " +
              "dataset too."
            : "Ask your partner to reduce their record count or split their " +
              "dataset.") +
            (cause.partnerFansOut === true
              ? " Your partner can also remove a step that splits values or " +
                "expands a key."
              : ""),
        );
      return (
        remedies.join(" ") +
        (cause.cascadeFits === true ? cascadeRemedy(cascadeSetting) : "")
      );
    }
  }
}

/** The remedy for more matches than this party can send its partner. */
export const MATCHES_OVER_LIMIT_REMEDY =
  "This usually means many records on both sides share a key value. Use a " +
  "more distinctive key or split the data into smaller batches.";

/**
 * The remedy for a partner whose first message of matching was its
 * local-fault abort. An older build sends one after reading this party's first
 * still-working frame as a protocol error, and a partner on this build sends
 * one when its run faults before its first still-working frame, so the step
 * names no party as the one to update.
 */
export const PARTNER_STOPPED_AT_MATCHING_REMEDY =
  "Make sure you both run the current version of Alcove, then run the " +
  "exchange again.";

/**
 * The remedy for a file-sync message write the transport could not settle:
 * the partner may hold a message under a spent sequence number, so the
 * session cannot continue in that directory.
 */
export const CLEAN_DIRECTORY_RESTART_REMEDY =
  "Re-run the exchange in a clean directory; both parties must start the new " +
  "exchange fresh.";

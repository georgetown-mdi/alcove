import {
  INVITATION_ACCEPT_ROUTE_PATH,
  INVITATION_LIFETIME_SECONDS,
  assertInvitationLifetimeSeconds,
  decodeInvitation,
  endpointRequiresRetainedFiles,
  invitationExpires,
  relayLocatorFromOwnRelay,
} from "@alcove/exchange-file/invitation";
import {
  assertFanOutImplemented,
  assertStandardizationMatchesTerms,
  assertTransformsCompile,
  assessLinkageSatisfiability,
  decideLinkageTermsVerdict,
} from "@alcove/standardization/linkageSatisfiability";
import {
  assertInvitationTermsUsable,
  encodeUsableInvitation,
} from "@alcove/exchange-file/unusableInvitation";
import {
  inferMetadata,
  overlongDisclosedColumnPositions,
  termsStatingDeclaredPayloadSend,
} from "@alcove/linkage-terms/metadata";
import { assertPayloadSendDisclosed } from "@alcove/exchange/payloadExchange";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import {
  ownRelayForInvitation,
  ownRelayRead,
} from "./transport/ownRelaySetting";
import { allowedBlankColumnsField } from "./blankColumns";
import { emptyColumnPositions } from "./columnNames";
import { linkageRefusalFor } from "./linkageRefusal";
import { loadCSVFileOffMainThread } from "./workers/csvParseController";
import { matchingKeyField } from "./matchingKeyModel";
import { ownColumnsField } from "./ownColumnsModel";
import { standardizationForTerms } from "./authoring/advancedInviteTerms";

import {
  defaultRelayInUse,
  defaultRelayOffered,
  invitationRelayWithDefault,
} from "./transport/defaultRelay";

import type {
  ConnectionEndpoint,
  FileDropEndpoint,
  InvitationToken,
  SFTPEndpoint,
  WebRTCEndpoint,
} from "@alcove/exchange-file/invitation";
import type {
  Metadata,
  OwnColumnSelection,
} from "@alcove/linkage-terms/metadata";
import type { CSVRow } from "@alcove/csv/file";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

import type { OwnRelay, RelayUrls } from "./transport/ownRelaySetting";
import type { DefaultRelaySetting } from "@utils/clientConfig";
import type { LinkageRefusal } from "./linkageRefusal";
import type { OwnColumnsChoice } from "./ownColumnsModel";
import type { SignalingAddress } from "./transport/signalingAddress";

/** The CSV input {@link generateInvitation} parses, typed from
 * {@link loadCSVFileOffMainThread} so this module adds no papaparse dependency. */
type InvitationCSVInput = Parameters<typeof loadCSVFileOffMainThread>[0];

/** The acceptor's consent route; the token is in the URL fragment
 * ({@link deepLinkFor}). */
export const ACCEPT_ROUTE_PATH = INVITATION_ACCEPT_ROUTE_PATH;

/** The start page's paste-an-invitation field, which takes focus when the page
 * opens at this fragment: `/quick#` + this id. */
export const PASTE_INVITATION_FIELD_ID = "accept-invitation";

/**
 * The deep-link origin and signaling address an invitation names, passed in so
 * {@link generateInvitation} reads no `window`.
 */
export interface InvitationLocation {
  /** Deep-link origin, e.g. `https://example.org:3000` (no trailing slash). */
  origin: string;
  /** Where this app's inviter registers, or undefined on a build with no
   * browser signaling (the console), which mints no invitation for an exchange
   * in this browser. */
  signaling: SignalingAddress | undefined;
}

/** A mint for an exchange in this browser refused because the build names no
 * signaling address. Its message is fixed operator-facing copy. */
export class NoSignalingAddressError extends Error {
  constructor() {
    super(
      "This console does not run the exchange in this browser, so it cannot make an invitation for that. Choose WebRTC, SFTP, or a shared folder, which the console runs itself.",
    );
    this.name = "NoSignalingAddressError";
  }
}

/**
 * The signaling address a webrtc invitation from `loc` names.
 *
 * @throws {NoSignalingAddressError} when `loc` has none.
 */
export function invitationSignalingAddress(
  loc: InvitationLocation,
): SignalingAddress {
  if (loc.signaling === undefined) throw new NoSignalingAddressError();
  return loc.signaling;
}

/**
 * The inviter's run settings, checked against its file by
 * {@link checkInviterSettings}: the terms and parsed rows the run uses, and
 * this party's own settings narrowed to those terms.
 */
export interface CheckedInviterSettings {
  /**
   * The terms the run uses. A minted invitation embeds this object, and the
   * run must use it, or the terms-compatibility check with the partner fails.
   */
  linkageTerms: LinkageTerms;
  /** The parsed rows {@link linkageTerms} was derived from, so the inviter's
   * run needs no re-parse. Empty on the profiled-columns path. */
  rawRows: Array<CSVRow>;
  /** The CSV column names, paired with {@link rawRows} -- the two inputs the
   * inviter's exchange feeds to `prepareForExchange`. Local-only. */
  columns: Array<string>;
  /** The inviter's edited column metadata, for its own `prepareForExchange`;
   * absent on the quick path. Never in the token. */
  metadata?: Metadata;
  /**
   * The inviter's authored standardization, reconciled to {@link linkageTerms}
   * at the mint (the draft keeps a disabled key's cleaning), for its own
   * `prepareForExchange`; absent on the quick path. Never in the token.
   */
  standardization?: Standardization;
  /**
   * Which of the inviter's own columns its result file includes, narrowed at
   * the mint to terms that give it a result table. Every copy of the mint
   * reads it from here. Never in the token.
   */
  includeOwnColumns?: OwnColumnSelection;
  /**
   * Whether the inviter's result file ends with the `matched_on_key` column,
   * narrowed at the mint to terms that admit it, like
   * {@link includeOwnColumns}. Never in the token.
   */
  includeMatchingKey?: true;
  /** The columns of the inviter's file it allows to hold no value in any row,
   * as given to the mint less any the file lacks; absent where there is none.
   * Never in the token. */
  allowedBlankColumns?: Array<string>;
  /** The relays this exchange may use, as given to the mint; absent where it
   * restricts none. The run and a save as a recurring exchange read them from
   * here. Never in the token. */
  allowedRelays?: ReadonlyArray<string>;
  /** The exchange's own relay, as given to the mint, which the run and a
   * save as a recurring exchange read. */
  ownRelay?: OwnRelay;
  /** The exchange turned on the relay server the build offers switched
   * off. */
  defaultRelayOn?: true;
}

/**
 * An invitation composed from the inviter's file: the shareable token
 * ({@link encoded}, {@link deepLink}), its secret and expiry, and the checked
 * settings the inviter's own run uses. Only the token is shared.
 */
export interface GeneratedInvitation extends CheckedInviterSettings {
  /** The encoded invitation string -- the bare-string copy artifact. */
  encoded: string;
  /**
   * Deep-link URL `<origin>/accept#<encoded>`. The token is in the fragment so
   * it is never sent to the server (docs/SECURITY_DESIGN.md, "Invitation
   * contents and confidentiality").
   */
  deepLink: string;
  /** The secret inside `encoded`, from which the inviter derives its
   * rendezvous peer id. Never sent to a backend. */
  sharedSecret: string;
  /** The token's expiry (ISO 8601), for the key exchange's expiry checks. */
  expires: string;
  /** Where the token sends the partner: the endpoint inside {@link encoded}. */
  connectionEndpoint?: ConnectionEndpoint;
}

/**
 * A console run of the opened configuration: it continues the exchange that
 * file set up, under the key file beside it on the server, so it has no
 * invitation. Terms the steps changed are checked first, as for an invitation
 * ({@link checkInviterSettings}); the file's own are not, since
 * `alcove exchange` checks them when it runs the file.
 */
export interface OpenedExchangeRun extends CheckedInviterSettings {
  continuesOpenedExchange: true;
}

/** What an inviter's run starts from: the invitation it minted, or the opened
 * configuration it continues. */
export type InviterRunBasis = GeneratedInvitation | OpenedExchangeRun;

/** The invitation `basis` minted, or undefined for a run of the opened
 * configuration, which has none. */
export function mintedInvitation(
  basis: InviterRunBasis | undefined,
): GeneratedInvitation | undefined {
  if (basis === undefined || "continuesOpenedExchange" in basis)
    return undefined;
  return basis;
}

/** The checked settings {@link generateInvitation} hands a
 * {@link ConsoleInvitationMint}: the terms, this party's own settings
 * narrowed to them, and the lifetime. */
export interface ConsoleInvitationMintRequest {
  linkageTerms: LinkageTerms;
  metadata?: Metadata;
  standardization?: Standardization;
  includeOwnColumns?: OwnColumnSelection;
  includeMatchingKey?: true;
  allowedBlankColumns?: Array<string>;
  lifetimeSeconds: number;
}

/** A mint on the console's server, by `alcove invite`: the token the CLI
 * printed, whose secret the run states. */
export type ConsoleInvitationMint = (
  request: ConsoleInvitationMintRequest,
) => Promise<{ token: string }>;

/** A mint by the console's `alcove invite` over an `alcove.yaml` kept in the
 * working folder, which decides every setting but the lifetime. */
export type KeptConfigurationMint = (
  lifetimeSeconds: number,
) => Promise<{ token: string }>;

/** What an invitation the console's `alcove invite` minted takes from its
 * token. */
async function consoleMintedToken(
  encoded: string,
  location: InvitationLocation,
) {
  const token = await decodeInvitation(encoded);
  if (token.expires === undefined)
    throw new Error("the console minted an invitation with no expiry");
  return {
    encoded,
    deepLink: deepLinkFor(location.origin, encoded),
    sharedSecret: token.sharedSecret,
    expires: token.expires,
    linkageTerms: token.linkageTerms,
    ...(token.connectionEndpoint !== undefined
      ? { connectionEndpoint: token.connectionEndpoint }
      : {}),
  };
}

/**
 * The invitation the console mints over a kept `alcove.yaml`. The file states
 * the terms and `alcove invite` checks the input against them, so neither is
 * derived or checked here. `columns` are the input's, as the console read them.
 */
export async function generateInvitationOverKeptConfiguration({
  mint,
  location,
  lifetimeSeconds,
  columns,
}: {
  mint: KeptConfigurationMint;
  location: InvitationLocation;
  lifetimeSeconds: number;
  columns: Array<string>;
}): Promise<GeneratedInvitation> {
  assertInvitationLifetimeSeconds(lifetimeSeconds);
  const { token } = await mint(lifetimeSeconds);
  return {
    rawRows: [],
    columns,
    ...(await consoleMintedToken(token, location)),
  };
}

/** Why {@link generateInvitation} refused the inviter's file. Each is
 * user-actionable and thrown before any secret is generated; anything else it
 * throws is an internal fault. */
export type InvitationFileFailure =
  | {
      /** The CSV could not be read or parsed. */
      kind: "unreadable";
      /** The read or parse error, to show (sanitized) and log. */
      cause: unknown;
    }
  | {
      /** The file cannot satisfy every linkage key the terms declare, so the
       * run would be refused after the partner accepted (@alcove/standardization's
       * `assertLinkageTermsSatisfiable`). */
      kind: "unlinkable";
      /** Why, in the shape the operator-facing alert is total over. */
      refusal: LinkageRefusal;
    }
  | {
      /** The header has an empty column name. Refused here so the operator
       * sees a clear error, not a raw ZodError at encode. */
      kind: "unnameable";
      /** 1-based positions of the empty-named columns. */
      positions: Array<number>;
      /** 1-based positions the parse removed control characters from, so the
       * message can tell such a name from a blank header cell. */
      sanitizedPositions: Array<number>;
    }
  | {
      /** A column marked to send has a name longer than `MAX_NAME_LENGTH`,
       * which the partner's parse refuses. Unsent columns do not count. */
      kind: "overlong";
      /** 1-based positions of the offending columns; the name itself is too
       * long to show. */
      positions: Array<number>;
    };

/**
 * Thrown by {@link generateInvitation} when the inviter's file cannot back an
 * invitation. `message` is a fixed summary safe to log.
 */
export class InvitationFileError extends Error {
  readonly failure: InvitationFileFailure;
  constructor(failure: InvitationFileFailure) {
    super(
      failure.kind === "unreadable"
        ? "invitation file could not be read"
        : failure.kind === "unlinkable"
          ? "invitation file cannot satisfy the linkage terms"
          : failure.kind === "overlong"
            ? "invitation file sends an over-long column name"
            : "invitation file has an empty column name",
    );
    this.name = "InvitationFileError";
    this.failure = failure;
  }
}

/**
 * The credential-free WebRTC signaling locator the acceptor uses to reach the
 * signaling server at `address`. It names no scheme: the acceptor resolves ws
 * or wss from its own page, and an omitted port from that same scheme.
 */
export function webrtcEndpointFromAddress(
  address: SignalingAddress,
): WebRTCEndpoint {
  const endpoint: WebRTCEndpoint = {
    channel: "webrtc",
    host: address.host,
    path: address.path,
  };
  if (address.port !== undefined) endpoint.port = address.port;
  return endpoint;
}

/**
 * The webrtc endpoint in a new web invitation: the signaling locator `loc`
 * names plus the relay the inviter names ({@link webrtcEndpointWithRelay}).
 */
export function invitationWebrtcEndpoint(
  loc: InvitationLocation,
  ownRelay: RelayUrls | undefined,
): WebRTCEndpoint {
  return webrtcEndpointWithRelay(
    webrtcEndpointFromAddress(invitationSignalingAddress(loc)),
    ownRelay,
  );
}

/**
 * `endpoint`, a signaling locator, plus the relay the inviter names, if any,
 * with its registrar where the relay names a TURN url or a WebSocket relay
 * url. Both mint paths, a new invitation and a managed re-invite, call it.
 */
export function webrtcEndpointWithRelay(
  endpoint: WebRTCEndpoint,
  ownRelay: RelayUrls | undefined,
): WebRTCEndpoint {
  const relay = relayLocatorFromOwnRelay(ownRelay);
  if (relay === undefined) return endpoint;
  const registrar =
    relay.turn !== undefined || relay.websocket !== undefined
      ? ownRelay?.registrar
      : undefined;
  return {
    ...endpoint,
    relay: registrar !== undefined ? { ...relay, registrar } : relay,
  };
}

/** Build the deep-link URL with `encoded` in the fragment. */
export function deepLinkFor(origin: string, encoded: string): string {
  return `${origin}${ACCEPT_ROUTE_PATH}#${encoded}`;
}

/**
 * The endpoint to put in an invitation: `{ channel: "webrtc" }` for this
 * app's signaling locator, a webrtc endpoint naming its host for a server
 * the console runs against, or an authored sftp or filedrop locator. No
 * endpoint type has a credential field, and the encoder re-validates
 * the token through the strict schema.
 */
export type ConnectionEndpointRequest =
  { channel: "webrtc" } | WebRTCEndpoint | SFTPEndpoint | FileDropEndpoint;

/**
 * Resolve a request to the token's endpoint. This app's own webrtc locator
 * names the exchange's own relay ({@link ownRelayForInvitation}) and the
 * build's default relay with its registrar, where the locator has room for it
 * ({@link invitationRelayWithDefault}); no registrar is contacted. A webrtc
 * endpoint naming its host is taken as given.
 */
function resolveConnectionEndpoint(
  request: ConnectionEndpointRequest,
  location: InvitationLocation,
  readDefaultRelay: () => DefaultRelaySetting | undefined,
  allowedRelays: ReadonlyArray<string> | undefined,
  ownRelay: OwnRelay | undefined,
): ConnectionEndpoint {
  if (request.channel === "webrtc" && !("host" in request)) {
    const inUse = readDefaultRelay();
    return invitationWebrtcEndpoint(
      location,
      invitationRelayWithDefault(
        ownRelayForInvitation(allowedRelays, () => ownRelayRead(ownRelay)),
        inUse,
        allowedRelays,
        inUse ?? defaultRelayOffered(),
      ),
    );
  }
  return request;
}

/**
 * Whether an invitation minted from these inputs declares
 * `inviterRetainsFiles`: the caller's `retain_files`, or a split-directory
 * endpoint, which always runs in retain mode
 * ({@link endpointRequiresRetainedFiles}). The accept kit reads it from here
 * too, so the token and the sheet agree.
 */
export function invitationDeclaresRetainedFiles(params: {
  connectionEndpoint?: ConnectionEndpointRequest;
  retainsFiles?: boolean;
}): boolean {
  const { connectionEndpoint = { channel: "webrtc" }, retainsFiles = false } =
    params;
  if (connectionEndpoint.channel === "webrtc") return retainsFiles;
  return retainsFiles || endpointRequiresRetainedFiles(connectionEndpoint);
}

/** The inviter's settings {@link checkInviterSettings} checks against its
 * file. */
export interface InviterSettingsInput {
  inviterName: string;
  /** The inviter's CSV. Exactly one of `file` or `profiledColumns` is set. */
  file?: InvitationCSVInput;
  /** The delimiter the intake step read `file` with; a comma when omitted. */
  csvDelimiter?: string;
  /** Column names the console profiled server-side, bound without reading a
   * file in the browser; `rawRows` is then empty. */
  profiledColumns?: Array<string>;
  /**
   * Authored terms (`buildAdvancedTerms`), embedded as written apart from an
   * unset `payload.send`, and re-checked for satisfiability against the file;
   * `inviterName` is then unused. Omitted on the quick path, which derives the
   * terms from the columns.
   */
  linkageTerms?: LinkageTerms;
  /** The inviter's edited column metadata, used in the satisfiability
   * re-check and returned. Omitted on the quick path. */
  metadata?: Metadata;
  /** The inviter's authored standardization, used in the satisfiability
   * re-check and returned reconciled. Omitted on the quick path. */
  standardization?: Standardization;
  /** Which of the inviter's own columns its result file includes, narrowed
   * against the emitted terms and returned. Omitted on the quick path. */
  includeOwnColumns?: OwnColumnsChoice;
  /** Whether the inviter's result file names the key each pair matched on,
   * narrowed against the emitted terms and returned. Omitted is off. */
  includeMatchingKey?: boolean;
  /** The columns the inviter allows to hold no value in any row, narrowed to
   * the file's own and returned. Omitted allows none. */
  allowedBlankColumns?: ReadonlyArray<string>;
  /** The exchange's own relay, which a webrtc locator names; none when
   * omitted. Returned. */
  ownRelay?: OwnRelay;
  /** Whether the exchange turns on the relay server the build offers
   * switched off; off when omitted. Returned. */
  defaultRelayOn?: boolean;
  /**
   * The relays this exchange may use (`turnUrlIsAllowed` in @alcove/connection-settings): a webrtc
   * locator names no TURN url they leave out. Returned as
   * {@link CheckedInviterSettings.allowedRelays}. `undefined` restricts
   * nothing. Required, so a caller holding a list cannot drop it by leaving
   * it out.
   */
  allowedRelays: ReadonlyArray<string> | undefined;
}

/**
 * Generate a single-use invitation from the inviter's CSV or profiled columns:
 * a new shared secret, the linkage terms, and the endpoint, encoded and as a
 * deep link, or the token a console's `mint` returns. The inviter's own run
 * must use the returned terms and rows. Every refusal is raised before the
 * secret is generated.
 *
 * @throws as {@link checkInviterSettings} throws.
 * @throws {UnusableInvitationError} (from the library) when the invitation
 * would hold a
 *   setting no exchange can use or a character no endpoint may hold.
 */
export async function generateInvitation(
  params: InviterSettingsInput & {
    location: InvitationLocation;
    /** Lifetime in seconds, default {@link INVITATION_LIFETIME_SECONDS},
     * bounded by {@link assertInvitationLifetimeSeconds}. */
    lifetimeSeconds?: number;
    /** The token's endpoint; webrtc when omitted. */
    connectionEndpoint?: ConnectionEndpointRequest;
    /**
     * The inviter's resolved `retain_files` for a file-sync exchange, declared
     * on the token as `inviterRetainsFiles` so the partner sees it before
     * consenting. A split-directory endpoint declares it regardless
     * ({@link invitationDeclaresRetainedFiles}); the token schema refuses it
     * on webrtc.
     */
    retainsFiles?: boolean;
    /**
     * The fingerprint of the identity this browser's run signs with, stated
     * on the token so the partner pins it at accept; omitted where the run
     * signs nothing. A console mint ignores it: `alcove invite` states the
     * fingerprint of the identity file its configuration names.
     */
    inviterSigningFingerprint?: string;
    /** Reads the default relay in use; {@link defaultRelayInUse} of
     * `defaultRelayOn` when omitted. */
    defaultRelay?: () => DefaultRelaySetting | undefined;
    /**
     * The console's mint: given, the token and its secret come from the
     * console's `alcove invite` rather than this browser, and the endpoint is
     * the one the CLI names. Every check here still runs first.
     */
    mint?: ConsoleInvitationMint;
  },
): Promise<GeneratedInvitation> {
  const {
    location,
    lifetimeSeconds = INVITATION_LIFETIME_SECONDS,
    connectionEndpoint = { channel: "webrtc" },
    retainsFiles = false,
  } = params;

  assertInvitationLifetimeSeconds(lifetimeSeconds);

  const settings = await checkInviterSettings(params);
  const { linkageTerms } = settings;
  assertInvitationTermsUsable(linkageTerms);

  if (params.mint !== undefined) {
    const minted = await params.mint({
      linkageTerms,
      ...(settings.metadata !== undefined
        ? { metadata: settings.metadata }
        : {}),
      ...(settings.standardization !== undefined
        ? { standardization: settings.standardization }
        : {}),
      ...(settings.includeOwnColumns !== undefined
        ? { includeOwnColumns: settings.includeOwnColumns }
        : {}),
      ...(settings.includeMatchingKey !== undefined
        ? { includeMatchingKey: settings.includeMatchingKey }
        : {}),
      ...(settings.allowedBlankColumns !== undefined
        ? { allowedBlankColumns: settings.allowedBlankColumns }
        : {}),
      lifetimeSeconds,
    });
    return {
      ...settings,
      ...(await consoleMintedToken(minted.token, location)),
    };
  }

  // The encoder re-checks that the expiry is in the future.
  const expires = invitationExpires(lifetimeSeconds, Date.now());
  const sharedSecret = generateSharedSecret();
  const declaresRetainedFiles = invitationDeclaresRetainedFiles({
    connectionEndpoint,
    retainsFiles,
  });
  const resolvedEndpoint = resolveConnectionEndpoint(
    connectionEndpoint,
    location,
    params.defaultRelay ??
      (() =>
        defaultRelayInUse(undefined, () => params.defaultRelayOn === true)),
    params.allowedRelays,
    params.ownRelay,
  );
  const token: InvitationToken = {
    version: "1",
    linkageTerms,
    sharedSecret,
    expires,
    connectionEndpoint: resolvedEndpoint,
    ...(declaresRetainedFiles ? { inviterRetainsFiles: true } : {}),
    ...(params.inviterSigningFingerprint !== undefined
      ? { inviterSigningFingerprint: params.inviterSigningFingerprint }
      : {}),
  };

  const encoded = await encodeUsableInvitation(token);
  return {
    ...settings,
    encoded,
    deepLink: deepLinkFor(location.origin, encoded),
    sharedSecret,
    expires,
    connectionEndpoint: resolvedEndpoint,
  };
}

/**
 * Check the inviter's settings against its CSV or profiled columns, as a mint
 * does before it generates a secret, and return the terms and rows its run
 * uses: {@link generateInvitation}'s checks, with no invitation. A console
 * run of an opened configuration whose terms the steps changed runs these,
 * since it sends no invitation.
 *
 * @throws {InvitationFileError} when the file is unreadable, unlinkable, has an
 *                               unnamed column, or sends a column whose name is
 *                               too long.
 * @throws {UsageError} (from the library) when authored `payload.send` does not
 * match
 *                      the metadata's disclosed set, or a transform expands one
 *                      value into several match candidates.
 * @throws {StandardizationTermsError} (from @alcove/standardization) when the
 * reconciled
 *                      standardization still contradicts the terms.
 */
export async function checkInviterSettings(
  params: InviterSettingsInput,
): Promise<CheckedInviterSettings> {
  const {
    inviterName,
    file,
    csvDelimiter,
    profiledColumns,
    includeOwnColumns = "none",
  } = params;

  // Exactly one input source; neither or both is misuse.
  if ((file === undefined) === (profiledColumns === undefined))
    throw new Error(
      "the inviter's settings need exactly one of file or profiledColumns",
    );

  // An unreadable file or a row-level parse fault aborts with the typed
  // failure before anything is minted.
  let rawRows: Array<CSVRow>;
  let columns: Array<string>;
  // The profiled path parses nothing here; its caller states the removal
  // from the profile.
  let sanitizedPositions: Array<number> = [];
  if (file !== undefined) {
    try {
      const csvResult = await loadCSVFileOffMainThread(file, {
        ...(csvDelimiter !== undefined ? { delimiter: csvDelimiter } : {}),
      });
      rawRows = csvResult.data;
      columns = csvResult.meta.fields ?? [];
      sanitizedPositions = csvResult.meta.sanitizedColumnPositions;
    } catch (cause) {
      throw new InvitationFileError({ kind: "unreadable", cause });
    }
  } else {
    rawRows = [];
    columns = profiledColumns ?? [];
  }

  // Refuse an empty column name with the typed failure; past here it fails
  // only as a raw error the UI shows as a generic retry.
  const emptyPositions = emptyColumnPositions(columns);
  if (emptyPositions.length > 0)
    throw new InvitationFileError({
      kind: "unnameable",
      positions: emptyPositions,
      sanitizedPositions,
    });

  // Authored terms are embedded as written apart from payload.send; the quick
  // path derives them from the columns.
  let linkageTerms: LinkageTerms;
  // The metadata whose marks decide what is disclosed.
  let disclosureMetadata: Metadata;
  if (params.linkageTerms !== undefined) {
    linkageTerms = params.linkageTerms;
    // Re-check with the inputs the inviter's own run is graded on: a token
    // the run refuses would fail after the partner accepted it.
    const verdict = decideLinkageTermsVerdict(
      columns,
      linkageTerms,
      params.standardization,
      params.metadata,
    );
    const refusal = linkageRefusalFor(
      verdict,
      verdict.unsatisfiedFieldColumns.map(({ field }) => field),
      columns,
    );
    if (refusal !== undefined)
      throw new InvitationFileError({ kind: "unlinkable", refusal });
    // A safety check behind the editor: the consent screen must not misstate
    // what is sent, and prepareForExchange's check runs too late for it.
    if (params.metadata !== undefined)
      assertPayloadSendDisclosed(
        linkageTerms.payload,
        params.metadata,
        linkageTerms.output,
      );
    disclosureMetadata =
      params.metadata ?? inferMetadata(columns, sanitizedPositions);
  } else {
    const metadata = inferMetadata(columns, sanitizedPositions);
    disclosureMetadata = metadata;
    linkageTerms = getDefaultLinkageTerms(inviterName, metadata);

    // The alert names missing field types from the full default terms, since
    // the narrowed set no longer declares them.
    const refusal = linkageRefusalFor(
      decideLinkageTermsVerdict(columns, linkageTerms, undefined, metadata),
      assessLinkageSatisfiability(columns, getDefaultLinkageTerms(inviterName))
        .unsatisfied,
      columns,
    );
    if (refusal !== undefined)
      throw new InvitationFileError({ kind: "unlinkable", refusal });
  }

  // State payload.send from the disclosing metadata, as the CLI's mint does.
  linkageTerms = termsStatingDeclaredPayloadSend(
    linkageTerms,
    disclosureMetadata,
  );

  // Quick-path header names are unbounded, and encode would refuse an
  // over-long one only as a raw ZodError.
  const overlongPositions =
    overlongDisclosedColumnPositions(disclosureMetadata);
  if (overlongPositions.length > 0)
    throw new InvitationFileError({
      kind: "overlong",
      positions: overlongPositions,
    });

  // prepareForExchange refuses fan-out only at exchange time, after the
  // invitation is sent; the CLI's mint runs the same check.
  assertFanOutImplemented(linkageTerms, params.standardization);

  // A step whose compile throws would abort both runs after the invitation
  // was accepted; no editor validation runs this check.
  assertTransformsCompile(linkageTerms, params.standardization);

  // Reconcile the cleaning to the embedded terms once: every copy of the mint
  // (managed record, CLI exchange file, console job config) passes it to
  // prepareForExchange with no check of its own.
  const standardization =
    params.standardization === undefined
      ? undefined
      : standardizationForTerms(params.standardization, linkageTerms);
  if (standardization !== undefined)
    assertStandardizationMatchesTerms(standardization, linkageTerms);

  const ownSettings = {
    // Terms that leave this party no result file omit the field.
    ...ownColumnsField(includeOwnColumns, linkageTerms),
    ...matchingKeyField(params.includeMatchingKey, linkageTerms),
    ...allowedBlankColumnsField(params.allowedBlankColumns, columns),
  };
  const runRelays = {
    ...(params.allowedRelays !== undefined && {
      allowedRelays: params.allowedRelays,
    }),
    ...(params.ownRelay !== undefined && { ownRelay: params.ownRelay }),
    ...(params.defaultRelayOn === true && { defaultRelayOn: true as const }),
  };
  return {
    linkageTerms,
    rawRows,
    columns,
    metadata: params.metadata,
    standardization,
    ...ownSettings,
    ...runRelays,
  };
}

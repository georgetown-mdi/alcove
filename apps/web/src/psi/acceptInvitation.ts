import { AcceptedTermsShapeError, UsageError } from "@alcove/errors/errors";
import {
  decodeInvitation,
  isInvitationExpired,
} from "@alcove/exchange-file/invitation";
import { adoptedTermsRefusals } from "@alcove/exchange/linkageTermsNegotiation";
import { countOnlyShapeViolation } from "@alcove/linkage-terms/linkageTermsPolicy";
import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";
import { refuseUnusableInvitation } from "@alcove/exchange-file/unusableInvitation";
import { resolveLinkageCardinality } from "@alcove/exchange/exchange";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import type {
  ReviewedKeptConfiguration,
  ReviewedRefusedRuns,
} from "@alcove/cli-contract";
import type { DeploymentProfile } from "@utils/clientConfig";

import type {
  ConnectionEndpoint,
  FileDropEndpoint,
  InvitationToken,
  SFTPEndpoint,
  WebRTCEndpoint,
} from "@alcove/exchange-file/invitation";
import type { ExchangeDataSpec } from "@alcove/exchange/exchange";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { Standardization } from "@alcove/linkage-terms/standardizationSchema";

/** The next step where an invitation holds a step setting Alcove ignores. */
export const IGNORED_SETTING_IN_INVITATION_REMEDY =
  "Ask your partner to set up a new exchange and send you its invitation.";

/** The column metadata, the standardization and the columns allowed to be
 * blank that the acceptor authored in its confirm-columns step; all are local
 * to this party and never cross-checked with the partner. */
export interface AcceptorDataEdits {
  metadata: Metadata;
  standardization: Standardization;
  /** Absent allows none. */
  allowedBlankColumns?: Array<string>;
}

/** What the accept page shows and runs of an invitation: its terms, expiry,
 * endpoint, retain-mode declaration and signing fingerprint, never its
 * secret. */
export type AcceptedInvitationTerms = Pick<
  InvitationToken,
  | "linkageTerms"
  | "expires"
  | "connectionEndpoint"
  | "inviterRetainsFiles"
  | "inviterSigningFingerprint"
>;

/** The channels an accept page can drive ({@link endpointDrivableHere}). */
export type AcceptableEndpoint =
  WebRTCEndpoint | FileDropEndpoint | SFTPEndpoint;

interface AcceptableInvitationCommon {
  /** The invitation's terms: the decoded token's on the hosted build, the
   * console CLI's review on the console. */
  terms: AcceptedInvitationTerms;
  /** The endpoint of {@link terms}, narrowed to the channels this build can
   * drive. An SFTP endpoint contains only its credential-free locator; the
   * operator authors the rest in the console, or types it in this browser on
   * the hosted build. */
  endpoint: AcceptableEndpoint;
}

/**
 * An invitation that passed every local precondition for acceptance:
 * `decoded` in this browser, which holds its `token`, secret included, and
 * the `encoded` invitation, for a run here; or `reviewed` by the console's
 * CLI, whose page holds only the review and the `invitationReference` the
 * console holds the invitation under, which a console acceptance sends, and,
 * where an `alcove.yaml` is kept in the working folder, the CLI's
 * `keptConfiguration` account of what accepting would change in it; and, where
 * every exchange would then be refused, the CLI's `refusedRuns` account of why.
 */
export type AcceptableInvitation =
  | (AcceptableInvitationCommon & {
      source: "decoded";
      token: InvitationToken;
      encoded: string;
    })
  | (AcceptableInvitationCommon & {
      source: "reviewed";
      invitationReference: string;
      keptConfiguration?: ReviewedKeptConfiguration;
      refusedRuns?: ReviewedRefusedRuns;
    });

/** An {@link AcceptableInvitation} this browser decoded. */
export type DecodedInvitation = Extract<
  AcceptableInvitation,
  { source: "decoded" }
>;

/**
 * Decode and validate an encoded invitation for acceptance, failing closed
 * before the consent screen or any connection: an expired token (or an
 * unparseable `expires`), a setting no exchange can use or a
 * character its connection endpoint may not hold, an endpoint this
 * build cannot drive, a `deduplicate`
 * the run cannot honor, a linkage-key transform that does not compile, and
 * terms every run refuses are each refused.
 *
 * @param encoded  The encoded invitation string (bare code or deep-link
 *                 fragment).
 * @param options.now      The instant to compare `expires` against. Defaults
 *                         to now.
 * @param options.profile  This build's deployment profile.
 * @throws {SharedFolderInvitationError} on a shared-folder endpoint where this
 *   build does not run one.
 * @throws {Error} on an expired token, no endpoint this build can drive, or
 *   terms under which neither party expects output or whose legal agreement
 *   has expired.
 * @throws {UnusableInvitationError} on a setting no exchange can use, or a
 *   character its connection endpoint may not hold.
 * @throws {UsageError} from `deriveAcceptedLinkageTerms`, on terms no run can
 *   use.
 * @throws whatever `decodeInvitation` throws; the accept route renders every
 *   failure through `describeDecodeError`.
 */
export async function prepareAcceptedInvitation(
  encoded: string,
  options: { now?: Date; profile: DeploymentProfile },
): Promise<DecodedInvitation> {
  const { now = new Date(), profile } = options;
  const token = await decodeInvitation(encoded);

  if (isInvitationExpired(token.expires, now))
    throw new Error(INVITATION_EXPIRED_REFUSAL);
  refuseUnusableInvitation(token, IGNORED_SETTING_IN_INVITATION_REMEDY);

  const endpoint = token.connectionEndpoint;
  if (endpoint === undefined) throw new Error(NO_DRIVABLE_ENDPOINT_REFUSAL);
  if (!endpointDrivableHere(endpoint, profile))
    throw endpoint.channel === "filedrop"
      ? new SharedFolderInvitationError()
      : new Error(NO_DRIVABLE_ENDPOINT_REFUSAL);

  const refusals = invitationEveryRunRefusals(token.linkageTerms);
  if (refusals.length > 0)
    throw new Error(
      `${everyExchangeRefusedText(refusals)} ` +
        "Ask your partner to correct this and send a new invitation.",
    );

  return { source: "decoded", token, terms: token, endpoint, encoded };
}

/**
 * Why every run under these terms is refused, whatever this party sets; empty
 * where one could run. Terms no document of this party's mirrors are left to
 * the review step's own refusal ({@link acceptorDeduplicateRefusal}).
 */
function invitationEveryRunRefusals(linkageTerms: LinkageTerms): Array<string> {
  let accepted: LinkageTerms;
  try {
    accepted = deriveAcceptedLinkageTerms(linkageTerms, CHECK_IDENTITY);
  } catch (error) {
    if (error instanceof AcceptedTermsShapeError) return [];
    throw error;
  }
  return adoptedTermsRefusals(accepted, linkageTerms).map(
    ({ message }) => message,
  );
}

/** Why no exchange under an invitation could succeed, given the CLI's or
 * the library's `reasons`. */
export function everyExchangeRefusedText(
  reasons: ReadonlyArray<string>,
): string {
  return `Every exchange under this invitation would be refused: ${reasons.join("; ")}.`;
}

/** The refusal of an invitation whose `expires` has passed. */
export const INVITATION_EXPIRED_REFUSAL =
  "This invitation has expired. Ask your partner to send a new one.";

/** The refusal of an invitation with no endpoint this build can drive. */
export const NO_DRIVABLE_ENDPOINT_REFUSAL =
  "This invitation does not include a connection endpoint this build can " +
  "accept, so it cannot be run here.";

/** The web app's refusal of an invitation to a shared-folder exchange. */
export const SHARED_FOLDER_INVITATION_REFUSAL =
  "This invitation is for a shared-folder exchange, which the web app does " +
  "not run. Accept it in the Alcove console or on the command line, or ask " +
  "your partner for a live (WebRTC) or SFTP invitation.";

/** Raised where the web app opens an invitation to a shared-folder exchange,
 * so the accept page can link the guides beside the refusal. */
export class SharedFolderInvitationError extends Error {
  constructor() {
    super(SHARED_FOLDER_INVITATION_REFUSAL);
    this.name = "SharedFolderInvitationError";
  }
}

/**
 * Whether this build can drive an endpoint: WebRTC and SFTP always, file-drop
 * on a console build only. The switch has no default, so a new channel fails
 * to compile here until classified.
 */
export function endpointDrivableHere(
  endpoint: ConnectionEndpoint,
  profile: DeploymentProfile,
): boolean {
  switch (endpoint.channel) {
    case "webrtc":
    case "sftp":
      return true;
    case "filedrop":
      return profile === "console";
  }
}

/**
 * Build the data-preparation spec an acceptor runs against its own CSV: the
 * inviter's terms with this party's identity and mirrored output and payload
 * ({@link deriveAcceptedLinkageTerms}), plus the acceptor's own edits when it
 * made any (docs/spec/WEB_ACCEPTANCE.md, "Running the agreed terms"). Without edits,
 * `prepareForExchange` infers metadata and standardization from the CSV. Also
 * backs the CLI acceptor.
 *
 * `deduplicate` is this party's own side, never taken from the invitation.
 *
 * @param linkageTerms  The inviter's linkage terms from the decoded token.
 * @param acceptorName  The accepting party's name, recorded as the prepared
 *                      terms' identity.
 * @param edits         The acceptor's edits; omitted to fall back to CSV
 *                      inference.
 * @param deduplicate   Whether several of this party's records may match one
 *                      of the partner's.
 */
export function acceptorExchangeDataSpec(
  linkageTerms: LinkageTerms,
  acceptorName: string,
  edits?: AcceptorDataEdits,
  deduplicate: boolean = false,
): ExchangeDataSpec {
  return {
    linkageTerms: deriveAcceptedLinkageTerms(
      linkageTerms,
      acceptorName,
      deduplicate,
    ),
    ...(edits && {
      metadata: edits.metadata,
      standardization: edits.standardization,
      ...(edits.allowedBlankColumns !== undefined && {
        allowedBlankColumns: edits.allowedBlankColumns,
      }),
    }),
  };
}

/**
 * The placeholder identity for the checks that run before the operator enters a
 * name, which read no identity. Never displayed or run.
 */
const CHECK_IDENTITY = "you";

/**
 * Whether the accepting party may declare a `deduplicate` of its own against
 * this invitation: only a party that receives the result may, and the
 * count-only shape refuses it outright. Both are the library's own rules, so
 * the control is offered exactly where the accept would take the value.
 */
export function acceptorMaySetDeduplicate(linkageTerms: LinkageTerms): boolean {
  return (
    linkageTerms.output.shareWithPartner &&
    countOnlyShapeViolation({ ...linkageTerms, deduplicate: true }) ===
      undefined
  );
}

/**
 * A deduplicate refusal read before the run. A `pair` refusal clears when the
 * accepting operator clears its own side, so it renders beside that control; a
 * `terms` refusal remains whatever this party sets, so it blocks the accept.
 */
interface AcceptorDeduplicateRefusal {
  scope: "pair" | "terms";
  message: string;
}

/**
 * The refusal the accepting party's `deduplicate` value meets against this
 * invitation, or `undefined` when the pair runs. It resolves the pair at the
 * run's own boundary, so it refuses exactly the pairs the run refuses
 * (docs/spec/DEDUPLICATING_MATCHES.md, "Deduplicating cardinalities: many-to-X matching").
 * A refusal the closed default also meets is `terms`. Never throws, since the
 * accept screen reads it while rendering; the message is escaped here.
 */
export function acceptorDeduplicateRefusal(
  linkageTerms: LinkageTerms,
  deduplicate: boolean,
): AcceptorDeduplicateRefusal | undefined {
  try {
    resolvePresentedCardinality(linkageTerms, deduplicate);
    return undefined;
  } catch (error) {
    const clearingRuns = deduplicate && acceptorClosedDefaultRuns(linkageTerms);
    return {
      scope:
        error instanceof UsageError &&
        !(error instanceof AcceptedTermsShapeError) &&
        clearingRuns
          ? "pair"
          : "terms",
      message: sanitizeErrorForDisplay(error),
    };
  }
}

/** Resolve the joint cardinality this party's `deduplicate` makes with the
 * invitation, throwing what the run would throw. */
function resolvePresentedCardinality(
  linkageTerms: LinkageTerms,
  deduplicate: boolean,
): void {
  resolveLinkageCardinality(
    deriveAcceptedLinkageTerms(linkageTerms, CHECK_IDENTITY, deduplicate),
    linkageTerms,
  );
}

/** Whether this invitation runs with the accepting party's side closed. */
function acceptorClosedDefaultRuns(linkageTerms: LinkageTerms): boolean {
  try {
    resolvePresentedCardinality(linkageTerms, false);
    return true;
  } catch {
    return false;
  }
}

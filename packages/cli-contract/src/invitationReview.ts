// The line `alcove accept --review-only` prints on stdout. Its contract, field
// by field: docs/spec/CLI_EVENTS.md#the-invitation-review-line.

import type {
  LinkageField,
  LinkageKeyElement,
  LinkageTerms,
} from "@alcove/core";

/** The `version` of the line `alcove accept --review-only` prints. */
export const INVITATION_REVIEW_OUTPUT_VERSION = 2;

/**
 * Why `alcove accept --review-only` refused an invitation, in the order the
 * checks run: the file could not be read, its text held no one invitation to
 * read (the three after `unreadable`, `empty` also for a file holding only
 * whitespace), an invitation read from a link is cut off or changed
 * (`cutOffLink`), the decode refused it (the five after that, `tooLong` also
 * for a text too long to read), the schema refused what decoded, it has
 * expired, its terms describe an exchange that cannot run, or its WebRTC
 * endpoint names a coordination server the dial refuses.
 */
export const INVITATION_REFUSAL_REASONS = [
  "unreadable",
  "empty",
  "noLink",
  "differentLinks",
  "cutOffLink",
  "tooLong",
  "tooShort",
  "notBase64Url",
  "checksumMismatch",
  "notJson",
  "schema",
  "expired",
  "terms",
  "brokerLocation",
] as const;

/** One of {@link INVITATION_REFUSAL_REASONS}. */
export type InvitationRefusalReason =
  (typeof INVITATION_REFUSAL_REASONS)[number];

/** A linkage field's declared constraints, every member its type admits. */
export interface ReviewedFieldConstraints {
  allowedCharacters?: string;
  affixesAllowed?: boolean;
  validOnly?: boolean;
  exclude?: string[];
}

/** A linkage field of the reviewed terms. */
export interface ReviewedLinkageField {
  name: string;
  type: LinkageField["type"];
  constraints?: ReviewedFieldConstraints;
}

/** A transform param's value: the JSON the invitation states. */
export type ReviewedParamValue =
  | string
  | number
  | boolean
  | null
  | ReviewedParamValue[]
  | { [name: string]: ReviewedParamValue };

/** One step of a key element's transform. */
export interface ReviewedTransformStep {
  function: string;
  params?: { [name: string]: ReviewedParamValue };
}

/** One element of a linkage key. */
export interface ReviewedKeyElement {
  field: string;
  name?: string;
  generateFuzzyComparisons?: NonNullable<
    LinkageKeyElement["generateFuzzyComparisons"]
  >;
  transform?: ReviewedTransformStep[];
}

/** One linkage key. */
export interface ReviewedLinkageKey {
  name: string;
  elements: ReviewedKeyElement[];
  swap?: [string, string];
  condition?: { missingField: string };
}

/** One payload column of the data dictionary. */
export interface ReviewedPayloadColumn {
  name: string;
  description?: string;
}

/** The inviting party's linkage terms, as the invitation states them. */
export interface ReviewedLinkageTerms {
  identity?: string;
  date: string;
  algorithm: LinkageTerms["algorithm"];
  linkageStrategy: LinkageTerms["linkageStrategy"];
  output: { expectsOutput: boolean; shareWithPartner: boolean };
  deduplicate: boolean;
  linkageFields: ReviewedLinkageField[];
  linkageKeys: ReviewedLinkageKey[];
  payload?: {
    send?: ReviewedPayloadColumn[];
    receive?: ReviewedPayloadColumn[];
  };
  legalAgreement?: {
    reference: string;
    purpose?: string;
    expirationDate?: string;
  };
}

/** The relay a WebRTC endpoint names: its urls and registrar. */
export interface ReviewedRelay {
  turn?: string[];
  stun?: string[];
  websocket?: string;
  registrar?: string;
}

/** The invitation's connection endpoint, a locator with no credential. */
export type ReviewedEndpoint =
  | {
      channel: "webrtc";
      host: string;
      port?: number;
      path?: string;
      relay?: ReviewedRelay;
    }
  | {
      channel: "sftp";
      host: string;
      port?: number;
      path?: string;
      inboundPath?: string;
      outboundPath?: string;
      relayUrl?: string;
    }
  | {
      channel: "filedrop";
      path?: string;
      inboundPath?: string;
      outboundPath?: string;
    };

/** What the review states of an invitation the checks accept. */
export interface ReviewedInvitation {
  expires?: string;
  inviterRetainsFiles?: boolean;
  inviterSigningFingerprint?: string;
  connectionEndpoint?: ReviewedEndpoint;
  linkageTerms: ReviewedLinkageTerms;
}

/**
 * The object `alcove accept --review-only` prints as one JSON line: the
 * reviewed invitation, and whether it was read from a link made on the demo
 * site, where the checks accept it, or the reason they refused it. Each
 * string is the invitation's own text; the line is printable ASCII, every
 * other character written as its JSON `\u` escape.
 */
export type InvitationReviewOutput =
  | {
      version: typeof INVITATION_REVIEW_OUTPUT_VERSION;
      status: "review";
      invitation: ReviewedInvitation;
      demoSiteLink: boolean;
    }
  | {
      version: typeof INVITATION_REVIEW_OUTPUT_VERSION;
      status: "refused";
      reason: InvitationRefusalReason;
    };

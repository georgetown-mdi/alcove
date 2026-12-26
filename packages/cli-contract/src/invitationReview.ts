// The line `alcove accept --review-only` prints on stdout. Its contract, field
// by field: docs/spec/CLI_EVENTS.md#the-invitation-review-line.

import type {
  LinkageField,
  LinkageKeyElement,
  LinkageTerms,
} from "@alcove/linkage-terms/linkageTermsSchema";

/** The `version` of the line `alcove accept --review-only` prints. */
export const INVITATION_REVIEW_OUTPUT_VERSION = 2;

/**
 * Why `alcove accept --review-only` refused an invitation, in the order the
 * checks run: the file could not be read, its text held no one invitation to
 * read (the three after `unreadable`, `empty` also for a file holding only
 * whitespace), an invitation read from a link is cut off or changed
 * (`cutOffLink`), the decode refused it (the five after that, `tooLong` also
 * for a text too long to read), the schema refused what decoded, it has
 * expired, it holds a setting no exchange can use, its terms describe an exchange that cannot run, its WebRTC
 * endpoint names a coordination server the dial refuses, or the
 * configuration kept at `--config-file`, or the key stored for it, does not
 * take it (`keptConfiguration`).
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
  "unusableSetting",
  "terms",
  "brokerLocation",
  "keptConfiguration",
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

/** A connection setting the invitation names differently from the kept
 * configuration, which keeps its own. */
export interface ReviewedKeptSetting {
  setting: "sftpServer" | "folder" | "sftpRelay" | "coordinationServer";
  /** What the invitation names, its own text. */
  invitation: string;
  /** What the configuration holds, its own text. */
  kept: string;
}

/** A relay url the invitation names, and whether the kept configuration's
 * `allowed_relays` lets a run use it. */
export interface ReviewedRelayAllowance {
  kind: "turn" | "websocket";
  url: string;
  allowed: boolean;
}

/**
 * A relay a run from the kept configuration uses, once accepting has written
 * the invitation's relay into it: a TURN server or WebSocket relay by its url,
 * or a TURN provider by the name `connection.turn` gives it. `namedBy` states
 * whose it is.
 */
export type ReviewedRunRelay =
  | {
      kind: "turn" | "websocket";
      namedBy: "configuration" | "invitation" | "both";
      url: string;
    }
  | { kind: "turnProvider"; namedBy: "configuration"; provider: string };

/** A `connection.options` retain-mode setting, as the file spells it. */
export type ReviewedRetainModeSetting =
  "retain_files" | "lockless_rendezvous" | "timestamp_in_filename";

/**
 * What accepting the invitation into the configuration kept at
 * `--config-file` would write, and the settings of that configuration that
 * govern its runs whatever the invitation states.
 */
export interface ReviewedKeptConfiguration {
  /**
   * `replaced` where the kept key holds a secret, which accepting replaces
   * with the invitation's; `stored` where it holds none, so accepting stores
   * the invitation's as the first.
   */
  secret: "replaced" | "stored";
  /** When the secret accepting stores expires; absent where it does not. */
  secretExpires?: string;
  /** The partner signing fingerprint the configuration pins, and the
   * invitation's, which accepting writes over it. */
  partnerPinReplaced?: { pinned: string; invitation: string };
  /** The invitation's partner signing fingerprint, which accepting writes
   * where the configuration pins none. */
  partnerPinWritten?: string;
  /** The `expected_partner_deduplicate` accepting writes where the
   * configuration records none. */
  recordsPartnerDeduplicate?: boolean;
  /** What becomes of `connection.invitation_relay`, where it changes. */
  invitationRelay?: "set" | "removed";
  /** The retain-mode settings accepting turns on. */
  retainModeSettings?: ReviewedRetainModeSetting[];
  /** Each connection setting the configuration keeps over the
   * invitation's. */
  keptSettings: ReviewedKeptSetting[];
  /** The configuration's `allowed_relays`; absent where it sets none. */
  allowedRelays?: string[];
  /** Each relay url the invitation names, marked by `allowedRelays`;
   * absent where the configuration sets none. */
  relayAllowances?: ReviewedRelayAllowance[];
  /** The relays a run from a WebRTC configuration uses: the TURN server it
   * allocates on, or the provider it takes one from, then each WebSocket relay
   * it dials. Empty where it uses none, `allowedRelays` applied. */
  runRelays?: ReviewedRunRelay[];
  /** The columns the configuration's metadata sends; absent where it
   * declares no metadata, so the input file decides them. */
  columnsSent?: string[];
  /** The configuration's own `signing.mode` and `signing.identity_file`. */
  signing: {
    mode: "none" | "certificate";
    identityFile?: string;
  };
  /** The signing identity file accepting turns certificate signing on
   * with, and its fingerprint, where the invitation states the partner's
   * fingerprint and an `--identity-file` that takes effect names it, or the
   * configuration does not sign and an identity is found. */
  setsCertificateSigning?: { identityFile: string; fingerprint: string };
}

/** A setting of the kept configuration to change before a run from it can
 * take the invitation. */
export interface ReviewedSettingToChange {
  /** The setting's own name in the file, such as
   * `linkage_terms.output.expects_output`. */
  setting: string;
  /** The value the configuration holds. */
  kept: string;
  /** The value the invitation requires. */
  required: string;
}

/**
 * Why every exchange would be refused once the invitation is accepted, which
 * an accept that only writes files warns of and one that runs the exchange
 * refuses. At least one of the two is not empty.
 */
export interface ReviewedRefusedRuns {
  /** Why every exchange under the invitation's own terms is refused, for the
   * inviting party to correct. */
  reasons: string[];
  /** The `linkage_terms.output` settings of the kept configuration that
   * disagree with the invitation on who gets the result. */
  settings: ReviewedSettingToChange[];
}

/**
 * The object `alcove accept --review-only` prints as one JSON line: the
 * reviewed invitation, and whether it was read from a link made on the demo
 * site, where the checks accept it, or the reason they refused it; over a
 * configuration kept at `--config-file`, also what accepting would write into
 * it; and, where every exchange would be refused after accepting, why. Each
 * string is the invitation's own text, or the configuration's; the line is
 * printable ASCII, every other character written as its JSON `\u` escape.
 */
export type InvitationReviewOutput =
  | {
      version: typeof INVITATION_REVIEW_OUTPUT_VERSION;
      status: "review";
      invitation: ReviewedInvitation;
      demoSiteLink: boolean;
      keptConfiguration?: ReviewedKeptConfiguration;
      refusedRuns?: ReviewedRefusedRuns;
    }
  | {
      version: typeof INVITATION_REVIEW_OUTPUT_VERSION;
      status: "refused";
      reason: InvitationRefusalReason;
    };

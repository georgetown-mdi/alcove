// `alcove accept --review-only`: the invitation's checks and the one line it
// prints on stdout (docs/spec/CLI_EVENTS.md#the-invitation-review-line).

import {
  redactAndSanitizeForDisplay,
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
} from "@alcove/core";
import type {
  ConnectionEndpoint,
  InvitationToken,
  LinkageField,
  LinkageKey,
  LinkageTerms,
  RelayLocator,
  TransformStep,
} from "@alcove/core";

import { INVITATION_REVIEW_OUTPUT_VERSION } from "@alcove/cli-contract";
import type {
  InvitationRefusalReason,
  InvitationReviewOutput,
  ReviewedEndpoint,
  ReviewedFieldConstraints,
  ReviewedInvitation,
  ReviewedLinkageField,
  ReviewedLinkageKey,
  ReviewedLinkageTerms,
  ReviewedParamValue,
  ReviewedPayloadColumn,
  ReviewedRelay,
  ReviewedTransformStep,
} from "@alcove/cli-contract";

import { checkDecodedInvitation } from "./invitationChecks";
import {
  decodeAndValidateInvitation,
  InvitationRefusedError,
} from "./invitationDecode";
import { asciiSafeJsonText } from "./util/jsonLine";

/** A name-bounded value, escaped as an `error` event's `termsChange` escapes
 * a column name. */
const escapedName = (value: string): string =>
  redactAndSanitizeForDisplay(value);

/** A value whose schema bound is past a name's (free text, a url, a path),
 * escaped under the budget `termsChange` gives a diagnostic. */
const escapedText = (value: string): string =>
  redactAndSanitizeForDisplay(value, {
    maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  });

/**
 * Check the invitation `rawArg` names as `alcove accept` checks it before its
 * prompt, apart from anything this party supplies, and write the one
 * {@link InvitationReviewOutput} line to `write`. A refusal writes its
 * classified reason and is rethrown, so the command exits as `accept` does
 * on it; a failure no check classifies writes nothing.
 */
export async function reviewInvitationOnly(
  rawArg: string,
  write: (line: string) => void,
): Promise<void> {
  const refused = (reason: InvitationRefusalReason): void =>
    write(invitationReviewLine(refusedOutput(reason)));
  let token: InvitationToken;
  try {
    token = await decodeAndValidateInvitation(rawArg);
  } catch (error) {
    if (error instanceof InvitationRefusedError) refused(error.reason);
    throw error;
  }
  checkDecodedInvitation(token, {
    // A placeholder identity: only the invitation's own terms are checked here.
    identity: "you",
    // No configuration is kept, so the endpoint governs, as it does for an
    // acceptance writing a new one.
    checksEndpointBroker: true,
    onRefusal: refused,
  });
  write(
    invitationReviewLine({
      version: INVITATION_REVIEW_OUTPUT_VERSION,
      status: "review",
      invitation: reviewedInvitation(token),
    }),
  );
}

function refusedOutput(
  reason: InvitationRefusalReason,
): InvitationReviewOutput {
  return {
    version: INVITATION_REVIEW_OUTPUT_VERSION,
    status: "refused",
    reason,
  };
}

/** `output` as one line of printable-ASCII JSON, with no newline. */
function invitationReviewLine(output: InvitationReviewOutput): string {
  return asciiSafeJsonText(JSON.stringify(output));
}

/**
 * The review of `token`, built member by member from the fields named here,
 * so a member the token holds and this does not name -- its `sharedSecret`
 * above all -- never reaches the line.
 *
 * @internal exported for testing
 */
export function reviewedInvitation(token: InvitationToken): ReviewedInvitation {
  const endpoint = token.connectionEndpoint;
  return {
    ...(token.expires !== undefined
      ? { expires: escapedName(token.expires) }
      : {}),
    ...(token.inviterRetainsFiles !== undefined
      ? { inviterRetainsFiles: token.inviterRetainsFiles }
      : {}),
    ...(token.inviterSigningFingerprint !== undefined
      ? {
          inviterSigningFingerprint: escapedName(
            token.inviterSigningFingerprint,
          ),
        }
      : {}),
    ...(endpoint !== undefined
      ? { connectionEndpoint: reviewedEndpoint(endpoint) }
      : {}),
    linkageTerms: reviewedLinkageTerms(token.linkageTerms),
  };
}

function reviewedLinkageTerms(terms: LinkageTerms): ReviewedLinkageTerms {
  const { payload, legalAgreement } = terms;
  return {
    ...(terms.identity !== undefined
      ? { identity: escapedText(terms.identity) }
      : {}),
    date: escapedName(terms.date),
    algorithm: terms.algorithm,
    linkageStrategy: terms.linkageStrategy,
    output: {
      expectsOutput: terms.output.expectsOutput,
      shareWithPartner: terms.output.shareWithPartner,
    },
    deduplicate: terms.deduplicate,
    linkageFields: terms.linkageFields.map(reviewedLinkageField),
    linkageKeys: terms.linkageKeys.map(reviewedLinkageKey),
    ...(payload !== undefined
      ? {
          payload: {
            ...(payload.send !== undefined
              ? { send: payload.send.map(reviewedPayloadColumn) }
              : {}),
            ...(payload.receive !== undefined
              ? { receive: payload.receive.map(reviewedPayloadColumn) }
              : {}),
          },
        }
      : {}),
    ...(legalAgreement !== undefined
      ? {
          legalAgreement: {
            reference: escapedName(legalAgreement.reference),
            ...(legalAgreement.purpose !== undefined
              ? { purpose: escapedText(legalAgreement.purpose) }
              : {}),
            ...(legalAgreement.expirationDate !== undefined
              ? { expirationDate: escapedName(legalAgreement.expirationDate) }
              : {}),
          },
        }
      : {}),
  };
}

function reviewedLinkageField(field: LinkageField): ReviewedLinkageField {
  const constraints = field.constraints;
  return {
    name: escapedName(field.name),
    type: field.type,
    ...(constraints !== undefined
      ? { constraints: reviewedConstraints(constraints) }
      : {}),
  };
}

function reviewedConstraints(
  constraints: NonNullable<LinkageField["constraints"]>,
): ReviewedFieldConstraints {
  return {
    ...("allowedCharacters" in constraints &&
    constraints.allowedCharacters !== undefined
      ? { allowedCharacters: escapedName(constraints.allowedCharacters) }
      : {}),
    ...("affixesAllowed" in constraints &&
    constraints.affixesAllowed !== undefined
      ? { affixesAllowed: constraints.affixesAllowed }
      : {}),
    ...("validOnly" in constraints && constraints.validOnly !== undefined
      ? { validOnly: constraints.validOnly }
      : {}),
    ...(constraints.exclude !== undefined
      ? { exclude: constraints.exclude.map(escapedName) }
      : {}),
  };
}

function reviewedLinkageKey(key: LinkageKey): ReviewedLinkageKey {
  return {
    name: escapedName(key.name),
    elements: key.elements.map((element) => ({
      field: escapedName(element.field),
      ...(element.name !== undefined
        ? { name: escapedName(element.name) }
        : {}),
      ...(element.generateFuzzyComparisons !== undefined
        ? { generateFuzzyComparisons: element.generateFuzzyComparisons }
        : {}),
      ...(element.transform !== undefined
        ? { transform: element.transform.map(reviewedTransformStep) }
        : {}),
    })),
    ...(key.swap !== undefined
      ? { swap: [escapedName(key.swap[0]), escapedName(key.swap[1])] }
      : {}),
    ...(key.condition !== undefined
      ? { condition: { missingField: escapedName(key.condition.missingField) } }
      : {}),
  };
}

function reviewedTransformStep(step: TransformStep): ReviewedTransformStep {
  return {
    function: escapedName(step.function),
    ...(step.params !== undefined
      ? { params: reviewedParamRecord(step.params) }
      : {}),
  };
}

// Object.fromEntries defines each key as an own property, so a `__proto__`
// key stays a member rather than setting the copy's prototype.
function reviewedParamRecord(record: Record<string, unknown>): {
  [name: string]: ReviewedParamValue;
} {
  return Object.fromEntries(
    Object.entries(record).map(([name, value]) => [
      escapedName(name),
      reviewedParamValue(value),
    ]),
  );
}

/**
 * A transform param's value: a string escaped, a number or boolean as it is,
 * a list or object copied member by member. The invitation's JSON holds
 * nothing else; anything else is `null`.
 */
function reviewedParamValue(value: unknown): ReviewedParamValue {
  if (typeof value === "string") return escapedText(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map(reviewedParamValue);
  if (value !== null && typeof value === "object")
    return reviewedParamRecord(value as Record<string, unknown>);
  return null;
}

function reviewedPayloadColumn(
  column: NonNullable<NonNullable<LinkageTerms["payload"]>["send"]>[number],
): ReviewedPayloadColumn {
  return {
    name: escapedName(column.name),
    ...(column.description !== undefined
      ? { description: escapedText(column.description) }
      : {}),
  };
}

/**
 * The endpoint's locator, member by member. A webrtc relay's
 * `websocketExchangeId` is left out: it names the relay's record of the
 * exchange's key, which no review shows.
 */
function reviewedEndpoint(endpoint: ConnectionEndpoint): ReviewedEndpoint {
  const directories = (from: {
    path?: string | undefined;
    inboundPath?: string | undefined;
    outboundPath?: string | undefined;
  }) => ({
    ...(from.path !== undefined ? { path: escapedText(from.path) } : {}),
    ...(from.inboundPath !== undefined
      ? { inboundPath: escapedText(from.inboundPath) }
      : {}),
    ...(from.outboundPath !== undefined
      ? { outboundPath: escapedText(from.outboundPath) }
      : {}),
  });
  switch (endpoint.channel) {
    case "webrtc":
      return {
        channel: "webrtc",
        host: escapedName(endpoint.host),
        ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
        ...directories({ path: endpoint.path }),
        ...(endpoint.relay !== undefined
          ? { relay: reviewedRelay(endpoint.relay) }
          : {}),
      };
    case "sftp":
      return {
        channel: "sftp",
        host: escapedName(endpoint.host),
        ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
        ...directories(endpoint),
        ...(endpoint.relayUrl !== undefined
          ? { relayUrl: escapedText(endpoint.relayUrl) }
          : {}),
      };
    case "filedrop":
      return { channel: "filedrop", ...directories(endpoint) };
  }
}

function reviewedRelay(relay: RelayLocator): ReviewedRelay {
  return {
    ...(relay.turn !== undefined ? { turn: relay.turn.map(escapedText) } : {}),
    ...(relay.stun !== undefined ? { stun: relay.stun.map(escapedText) } : {}),
    ...(relay.websocket !== undefined
      ? { websocket: escapedText(relay.websocket) }
      : {}),
    ...(relay.registrar !== undefined
      ? { registrar: escapedText(relay.registrar) }
      : {}),
  };
}

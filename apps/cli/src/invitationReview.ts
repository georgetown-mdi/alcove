// `alcove accept --review-only`: the invitation's checks and the one line it
// prints on stdout (docs/spec/CLI_EVENTS.md#the-invitation-review-line). The
// checks over a kept configuration are accept's own, passed in by its
// handler.

import { isDemoSiteLinkOrigin } from "@alcove/core/config/demoSiteLink";
import type { RelayLocator } from "@alcove/connection-settings/connection";
import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/core/config/invitation";
import type {
  LinkageField,
  LinkageKey,
  LinkageTerms,
  TransformStep,
} from "@alcove/linkage-terms/linkageTermsSchema";

import { INVITATION_REVIEW_OUTPUT_VERSION } from "@alcove/cli-contract";
import { everyRunRefusals } from "@alcove/core/linkageTermsNegotiation";
import { providerTurnEntryToMint } from "@alcove/core/turnProvider";
import {
  selectRunRelay,
  type RunRelayConnection,
} from "@alcove/core/relayCredential";
import type {
  InvitationRefusalReason,
  InvitationReviewOutput,
  ReviewedEndpoint,
  ReviewedFieldConstraints,
  ReviewedInvitation,
  ReviewedKeptConfiguration,
  ReviewedLinkageField,
  ReviewedLinkageKey,
  ReviewedLinkageTerms,
  ReviewedParamValue,
  ReviewedPayloadColumn,
  ReviewedRefusedRuns,
  ReviewedRelay,
  ReviewedRunRelay,
  ReviewedTransformStep,
} from "@alcove/cli-contract";

import { checkDecodedInvitation } from "./invitationChecks";
import {
  InvitationRefusedError,
  readAndValidateInvitation,
} from "./invitationDecode";
import { asciiSafeJsonText } from "./util/jsonLine";

/**
 * The review of a configuration kept at `--config-file`: the checks `accept`
 * runs over it and its stored key before its prompt, the invitation's own
 * terms check among them, what accepting would write into it, and why every
 * exchange would then be refused, if so; undefined where no configuration is
 * there. A refusal tells `refused` its reason before it is rethrown.
 */
export type KeptConfigurationReviewer = (
  token: InvitationToken,
  refused: (reason: InvitationRefusalReason) => void,
) => Promise<
  | {
      keptConfiguration: ReviewedKeptConfiguration;
      refusedRuns?: ReviewedRefusedRuns;
    }
  | undefined
>;

/**
 * Check the invitation `rawArg` names as `alcove accept` checks it before its
 * prompt, apart from anything this party supplies, and write the one
 * {@link InvitationReviewOutput} line to `write`. Where `reviewKept` finds a
 * kept configuration, it checks the invitation against that configuration
 * in place of the checks a new one takes, and the line states what accepting
 * would write. Terms every exchange would refuse are stated on the line, not
 * refused. A refusal writes its classified reason and is rethrown, so
 * the command exits as `accept` does on it; a failure no check classifies
 * writes nothing.
 */
export async function reviewInvitationOnly(
  rawArg: string,
  write: (line: string) => void,
  reviewKept?: KeptConfigurationReviewer,
): Promise<void> {
  const refused = (reason: InvitationRefusalReason): void =>
    write(invitationReviewLine(refusedOutput(reason)));
  let read: { token: InvitationToken; linkOrigin?: string };
  try {
    read = await readAndValidateInvitation(rawArg);
  } catch (error) {
    if (error instanceof InvitationRefusedError) refused(error.reason);
    throw error;
  }
  const kept = await reviewKept?.(read.token, refused);
  if (kept === undefined)
    checkDecodedInvitation(read.token, {
      // A placeholder identity: only the invitation's own terms are checked
      // here.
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
      invitation: reviewedInvitation(read.token),
      demoSiteLink: isDemoSiteLinkOrigin(read.linkOrigin),
      ...(kept ?? firstAcceptRefusedRuns(read.token.linkageTerms)),
    }),
  );
}

function firstAcceptRefusedRuns(terms: LinkageTerms): {
  refusedRuns?: ReviewedRefusedRuns;
} {
  const reasons = everyRunRefusals(terms).map(({ message }) => message);
  return reasons.length === 0 ? {} : { refusedRuns: { reasons, settings: [] } };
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
 * above all -- never reaches the line. Each string is copied as the token
 * holds it: the line is a supervisor's working copy of the invitation, and
 * its writer escapes what is not printable ASCII.
 *
 * @internal exported for testing
 */
export function reviewedInvitation(token: InvitationToken): ReviewedInvitation {
  const endpoint = token.connectionEndpoint;
  return {
    ...(token.expires !== undefined ? { expires: token.expires } : {}),
    ...(token.inviterRetainsFiles !== undefined
      ? { inviterRetainsFiles: token.inviterRetainsFiles }
      : {}),
    ...(token.inviterSigningFingerprint !== undefined
      ? { inviterSigningFingerprint: token.inviterSigningFingerprint }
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
    ...(terms.identity !== undefined ? { identity: terms.identity } : {}),
    date: terms.date,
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
            reference: legalAgreement.reference,
            ...(legalAgreement.purpose !== undefined
              ? { purpose: legalAgreement.purpose }
              : {}),
            ...(legalAgreement.expirationDate !== undefined
              ? { expirationDate: legalAgreement.expirationDate }
              : {}),
          },
        }
      : {}),
  };
}

function reviewedLinkageField(field: LinkageField): ReviewedLinkageField {
  const constraints = field.constraints;
  return {
    name: field.name,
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
      ? { allowedCharacters: constraints.allowedCharacters }
      : {}),
    ...("affixesAllowed" in constraints &&
    constraints.affixesAllowed !== undefined
      ? { affixesAllowed: constraints.affixesAllowed }
      : {}),
    ...("validOnly" in constraints && constraints.validOnly !== undefined
      ? { validOnly: constraints.validOnly }
      : {}),
    ...(constraints.exclude !== undefined
      ? { exclude: [...constraints.exclude] }
      : {}),
  };
}

function reviewedLinkageKey(key: LinkageKey): ReviewedLinkageKey {
  return {
    name: key.name,
    elements: key.elements.map((element) => ({
      field: element.field,
      ...(element.name !== undefined ? { name: element.name } : {}),
      ...(element.generateFuzzyComparisons !== undefined
        ? { generateFuzzyComparisons: element.generateFuzzyComparisons }
        : {}),
      ...(element.transform !== undefined
        ? { transform: element.transform.map(reviewedTransformStep) }
        : {}),
    })),
    ...(key.swap !== undefined ? { swap: [key.swap[0], key.swap[1]] } : {}),
    ...(key.condition !== undefined
      ? { condition: { missingField: key.condition.missingField } }
      : {}),
  };
}

function reviewedTransformStep(step: TransformStep): ReviewedTransformStep {
  return {
    function: step.function,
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
      name,
      reviewedParamValue(value),
    ]),
  );
}

/**
 * A transform param's value: a string, number or boolean as it is, a list
 * or object copied member by member. The invitation's JSON holds nothing
 * else; anything else is `null`.
 */
function reviewedParamValue(value: unknown): ReviewedParamValue {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return value;
  if (Array.isArray(value)) return value.map(reviewedParamValue);
  if (value !== null && typeof value === "object")
    return reviewedParamRecord(value as Record<string, unknown>);
  return null;
}

function reviewedPayloadColumn(
  column: NonNullable<NonNullable<LinkageTerms["payload"]>["send"]>[number],
): ReviewedPayloadColumn {
  return {
    name: column.name,
    ...(column.description !== undefined
      ? { description: column.description }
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
    ...(from.path !== undefined ? { path: from.path } : {}),
    ...(from.inboundPath !== undefined
      ? { inboundPath: from.inboundPath }
      : {}),
    ...(from.outboundPath !== undefined
      ? { outboundPath: from.outboundPath }
      : {}),
  });
  switch (endpoint.channel) {
    case "webrtc":
      return {
        channel: "webrtc",
        host: endpoint.host,
        ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
        ...directories({ path: endpoint.path }),
        ...(endpoint.relay !== undefined
          ? { relay: reviewedRelay(endpoint.relay) }
          : {}),
      };
    case "sftp":
      return {
        channel: "sftp",
        host: endpoint.host,
        ...(endpoint.port !== undefined ? { port: endpoint.port } : {}),
        ...directories(endpoint),
        ...(endpoint.relayUrl !== undefined
          ? { relayUrl: endpoint.relayUrl }
          : {}),
      };
    case "filedrop":
      return { channel: "filedrop", ...directories(endpoint) };
  }
}

function reviewedRelay(relay: RelayLocator): ReviewedRelay {
  return {
    ...(relay.turn !== undefined ? { turn: [...relay.turn] } : {}),
    ...(relay.stun !== undefined ? { stun: [...relay.stun] } : {}),
    ...(relay.websocket !== undefined ? { websocket: relay.websocket } : {}),
    ...(relay.registrar !== undefined ? { registrar: relay.registrar } : {}),
  };
}

/**
 * The relays a CLI run over `connection` uses, by the rules a run chooses them
 * by: the first TURN server it lists, the only one it allocates on, or the
 * provider it takes that server from, and every WebSocket relay it dials. Of a
 * provider's entry only the provider's name is stated.
 */
export function reviewedRunRelays(
  connection: RunRelayConnection,
): ReviewedRunRelay[] {
  const { turn, websocket = [] } = selectRunRelay(connection);
  const invitation = connection.invitationRelay;
  const namedBy = (source: "own" | "invitation", invited: boolean) =>
    source === "invitation" ? "invitation" : invited ? "both" : "configuration";
  const provider = providerTurnEntryToMint(connection)?.provider;
  const server = turn?.at(0);
  const relays: ReviewedRunRelay[] = websocket.map(({ source, url }) => ({
    kind: "websocket",
    namedBy: namedBy(source, invitation?.websocket === url),
    url,
  }));
  if (provider !== undefined)
    return [
      { kind: "turnProvider", namedBy: "configuration", provider },
      ...relays,
    ];
  if (server === undefined) return relays;
  const invited = invitation?.turn?.includes(server.url) ?? false;
  return [
    {
      kind: "turn",
      namedBy: namedBy(server.source, invited),
      url: server.url,
    },
    ...relays,
  ];
}

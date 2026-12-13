/**
 * The invitation the console's `alcove accept --review-only` reviewed, as
 * the console's review routes forward it (docs/spec/CLI_EVENTS.md, The
 * invitation review line), read into the terms the accept page shows and
 * runs. Every string in it is the invitation's own, as the CLI copied it.
 */

import { safeParseLinkageTerms } from "@alcove/core";

import { isRecord } from "./jobClient/jobApiBody";

import type { ConnectionEndpoint, RelayLocator } from "@alcove/core";

import type { AcceptedInvitationTerms } from "./acceptInvitation";

/** A member that is absent, or present and of its type. */
type Member<T> = { ok: true; value: T | undefined } | { ok: false };

function optional<T>(
  value: unknown,
  is: (value: unknown) => value is T,
): Member<T> {
  if (value === undefined) return { ok: true, value: undefined };
  return is(value) ? { ok: true, value } : { ok: false };
}

const isString = (value: unknown): value is string => typeof value === "string";

const isBoolean = (value: unknown): value is boolean =>
  typeof value === "boolean";

const isPort = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value);

const isStringList = (value: unknown): value is Array<string> =>
  Array.isArray(value) && value.every(isString);

/** `fields` with each member that is undefined left out, or undefined where
 * any member is present and not of its type. */
function present<T extends Record<string, unknown>>(fields: {
  [K in keyof T]: Member<T[K]>;
}): Partial<T> | undefined {
  const copied: Partial<T> = {};
  for (const name of Object.keys(fields) as Array<keyof T>) {
    const member = fields[name];
    if (!member.ok) return undefined;
    if (member.value !== undefined) copied[name] = member.value;
  }
  return copied;
}

function reviewedRelay(value: unknown): RelayLocator | undefined {
  if (!isRecord(value)) return undefined;
  return present<Required<Omit<RelayLocator, "websocketExchangeId">>>({
    turn: optional(value.turn, isStringList),
    stun: optional(value.stun, isStringList),
    websocket: optional(value.websocket, isString),
    registrar: optional(value.registrar, isString),
  });
}

const directoryMembers = (value: Record<string, unknown>) => ({
  path: optional(value.path, isString),
  inboundPath: optional(value.inboundPath, isString),
  outboundPath: optional(value.outboundPath, isString),
});

/** The endpoint's locator, each member the review's channel admits copied by
 * name, or undefined where it is not one. */
function reviewedEndpoint(value: unknown): ConnectionEndpoint | undefined {
  if (!isRecord(value)) return undefined;
  switch (value.channel) {
    case "webrtc": {
      if (!isString(value.host)) return undefined;
      const relay =
        value.relay === undefined ? undefined : reviewedRelay(value.relay);
      if (value.relay !== undefined && relay === undefined) return undefined;
      const rest = present({
        port: optional(value.port, isPort),
        path: optional(value.path, isString),
      });
      return rest === undefined
        ? undefined
        : {
            channel: "webrtc",
            host: value.host,
            ...rest,
            ...(relay !== undefined ? { relay } : {}),
          };
    }
    case "sftp": {
      if (!isString(value.host)) return undefined;
      const rest = present({
        port: optional(value.port, isPort),
        relayUrl: optional(value.relayUrl, isString),
        ...directoryMembers(value),
      });
      return rest === undefined
        ? undefined
        : { channel: "sftp", host: value.host, ...rest };
    }
    case "filedrop": {
      const rest = present(directoryMembers(value));
      return rest === undefined ? undefined : { channel: "filedrop", ...rest };
    }
    default:
      return undefined;
  }
}

/**
 * The terms of `review`, the `invitation` object of an invitation review
 * line, or undefined where it is not one: its linkage terms must pass core's
 * terms schema, and each other member is copied only where it has its type.
 */
export function reviewedInvitationTerms(
  review: unknown,
): AcceptedInvitationTerms | undefined {
  if (!isRecord(review)) return undefined;
  const linkageTerms = safeParseLinkageTerms(review.linkageTerms);
  if (!linkageTerms.success) return undefined;
  const connectionEndpoint =
    review.connectionEndpoint === undefined
      ? undefined
      : reviewedEndpoint(review.connectionEndpoint);
  if (
    review.connectionEndpoint !== undefined &&
    connectionEndpoint === undefined
  )
    return undefined;
  const rest = present({
    expires: optional(review.expires, isString),
    inviterRetainsFiles: optional(review.inviterRetainsFiles, isBoolean),
    inviterSigningFingerprint: optional(
      review.inviterSigningFingerprint,
      isString,
    ),
  });
  if (rest === undefined) return undefined;
  return {
    linkageTerms: linkageTerms.data,
    ...rest,
    ...(connectionEndpoint !== undefined ? { connectionEndpoint } : {}),
  };
}

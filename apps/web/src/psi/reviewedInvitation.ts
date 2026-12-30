/**
 * The invitation the console's `alcove accept --review-only` reviewed, as
 * the console's review routes forward it (docs/spec/CLI_STDOUT_LINES.md, The
 * invitation review line), read into the terms the accept page shows and
 * runs, with what accepting would change in a configuration kept in the
 * working folder and why every exchange would then be refused, if so. Every
 * string in it is the invitation's own, or that configuration's, as the CLI
 * copied it.
 */

import { safeParseLinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import { isRecord } from "./jobClient/jobApiBody";

import type {
  ReviewedKeptConfiguration,
  ReviewedKeptSetting,
  ReviewedRefusedRuns,
  ReviewedRelayAllowance,
  ReviewedRetainModeSetting,
  ReviewedRunRelay,
  ReviewedSettingToChange,
} from "@alcove/cli-contract";
import type { ConnectionEndpoint } from "@alcove/exchange-file/invitation";
import type { RelayLocator } from "@alcove/connection-settings/connection";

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
 * line, or undefined where it is not one: its linkage terms must pass the
 * library's terms schema, and each other member is copied only where it has its
 * type.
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

const oneOf =
  <T extends string>(values: ReadonlyArray<T>) =>
  (value: unknown): value is T =>
    (values as ReadonlyArray<unknown>).includes(value);

const KEPT_SETTINGS = [
  "sftpServer",
  "folder",
  "sftpRelay",
  "coordinationServer",
] as const satisfies ReadonlyArray<ReviewedKeptSetting["setting"]>;

const RETAIN_MODE_SETTINGS = [
  "retain_files",
  "lockless_rendezvous",
  "timestamp_in_filename",
] as const satisfies ReadonlyArray<ReviewedRetainModeSetting>;

const SIGNING_MODES = ["none", "certificate"] as const satisfies ReadonlyArray<
  ReviewedKeptConfiguration["signing"]["mode"]
>;

const listOf =
  <T>(is: (value: unknown) => value is T) =>
  (value: unknown): value is Array<T> =>
    Array.isArray(value) && value.every(is);

const isKeptSetting = (value: unknown): value is ReviewedKeptSetting =>
  isRecord(value) &&
  oneOf(KEPT_SETTINGS)(value.setting) &&
  isString(value.invitation) &&
  isString(value.kept);

const isRelayAllowance = (value: unknown): value is ReviewedRelayAllowance =>
  isRecord(value) &&
  (value.kind === "turn" || value.kind === "websocket") &&
  isString(value.url) &&
  isBoolean(value.allowed);

const isRunRelay = (value: unknown): value is ReviewedRunRelay =>
  isRecord(value) &&
  (value.kind === "turnProvider"
    ? value.namedBy === "configuration" && isString(value.provider)
    : (value.kind === "turn" || value.kind === "websocket") &&
      oneOf(["configuration", "invitation", "both"])(value.namedBy) &&
      isString(value.url));

const isPinReplacement = (
  value: unknown,
): value is { pinned: string; invitation: string } =>
  isRecord(value) && isString(value.pinned) && isString(value.invitation);

const isSigning = (
  value: unknown,
): value is ReviewedKeptConfiguration["signing"] =>
  isRecord(value) &&
  oneOf(SIGNING_MODES)(value.mode) &&
  (value.identityFile === undefined || isString(value.identityFile));

const isSigningKeyFound = (
  value: unknown,
): value is { identityFile: string; fingerprint: string } =>
  isRecord(value) &&
  isString(value.identityFile) &&
  isString(value.fingerprint);

/**
 * What accepting would change in the configuration kept in the working
 * folder, the `keptConfiguration` object of an invitation review line, or
 * undefined where it is not one. Each member is copied only where it has its
 * type, and a member of another type refuses the whole object, so the accept
 * page never shows a partial account of a take.
 */
export function reviewedKeptConfiguration(
  value: unknown,
): ReviewedKeptConfiguration | undefined {
  if (
    !isRecord(value) ||
    (value.secret !== "replaced" && value.secret !== "stored") ||
    !listOf(isKeptSetting)(value.keptSettings) ||
    !isSigning(value.signing)
  )
    return undefined;
  const rest = present<
    Omit<ReviewedKeptConfiguration, "secret" | "keptSettings" | "signing">
  >({
    secretExpires: optional(value.secretExpires, isString),
    partnerPinReplaced: optional(value.partnerPinReplaced, isPinReplacement),
    partnerPinWritten: optional(value.partnerPinWritten, isString),
    recordsPartnerDeduplicate: optional(
      value.recordsPartnerDeduplicate,
      isBoolean,
    ),
    invitationRelay: optional(
      value.invitationRelay,
      oneOf(["set", "removed"] as const),
    ),
    retainModeSettings: optional(
      value.retainModeSettings,
      listOf(oneOf(RETAIN_MODE_SETTINGS)),
    ),
    allowedRelays: optional(value.allowedRelays, isStringList),
    relayAllowances: optional(value.relayAllowances, listOf(isRelayAllowance)),
    runRelays: optional(value.runRelays, listOf(isRunRelay)),
    columnsSent: optional(value.columnsSent, isStringList),
    setsCertificateSigning: optional(
      value.setsCertificateSigning,
      isSigningKeyFound,
    ),
  });
  if (rest === undefined) return undefined;
  return {
    secret: value.secret,
    keptSettings: value.keptSettings.map(({ setting, invitation, kept }) => ({
      setting,
      invitation,
      kept,
    })),
    signing: {
      mode: value.signing.mode,
      ...(value.signing.identityFile !== undefined
        ? { identityFile: value.signing.identityFile }
        : {}),
    },
    ...rest,
  };
}

const isSettingToChange = (value: unknown): value is ReviewedSettingToChange =>
  isRecord(value) &&
  isString(value.setting) &&
  isString(value.kept) &&
  isString(value.required);

/**
 * Why every exchange would be refused once the invitation is accepted, the
 * `refusedRuns` object of an invitation review line, or undefined where it is
 * not one, or states nothing.
 */
export function reviewedRefusedRuns(
  value: unknown,
): ReviewedRefusedRuns | undefined {
  if (
    !isRecord(value) ||
    !isStringList(value.reasons) ||
    !listOf(isSettingToChange)(value.settings) ||
    value.reasons.length + value.settings.length === 0
  )
    return undefined;
  return {
    reasons: [...value.reasons],
    settings: value.settings.map(({ setting, kept, required }) => ({
      setting,
      kept,
      required,
    })),
  };
}

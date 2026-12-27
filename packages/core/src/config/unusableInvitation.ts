/**
 * The refusal of an invitation holding a value no exchange can use, by the
 * rules an `alcove.yaml` is held to ({@link unusableSettings}), the
 * transform steps' own ({@link unusableTransformSteps}), and the characters no
 * endpoint may hold ({@link holdsControlOrZeroWidthChar}). Every app applies it
 * where it opens an invitation and where it makes one. {@link decodeInvitation}
 * does not, so that a run over the key an invitation already provided still
 * reads it (docs/spec/INVITATION_TOKEN.md, "Accepting").
 */

import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import { UsageError } from "@alcove/errors/errors";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { unusableTransformSteps } from "@alcove/standardization/unusableSteps";
import { holdsControlOrZeroWidthChar } from "@alcove/untrusted-text/nameControls";

import { encodeInvitation } from "./invitation.ts";
import type { ConnectionEndpoint, InvitationToken } from "./invitation.ts";
import { unusableSettings } from "./unusableSettings.ts";

/** What an unusable setting belongs to: the connection, by its channel, or a
 * transform step of the linkage keys. */
export type UnusableSettingKind =
  ConnectionEndpoint["channel"] | "transformStep";

interface UnusableInvitationSetting {
  kind: UnusableSettingKind;
  /** The setting in words. */
  name: string;
}

/** An invitation refused for a setting no exchange can use. Its message is
 * whole sentences and holds no text of the invitation. */
export class UnusableInvitationError extends UsageError {
  /** What the invitation holds, as `a setting no exchange can use: ...`. */
  readonly stated: string;
  /** The kinds of every such setting, including any `stated` only counts. */
  readonly kinds: ReadonlyArray<UnusableSettingKind>;
  constructor(
    settings: ReadonlyArray<UnusableInvitationSetting>,
    message: (stated: string) => string,
  ) {
    const stated = statedSettings(settings);
    super(message(stated));
    this.name = "UnusableInvitationError";
    this.stated = stated;
    this.kinds = [...new Set(settings.map(({ kind }) => kind))];
  }
}

/** The connection an acceptor would make from `endpoint`, as far as
 * {@link unusableSettings} judges it. */
function endpointConnection(endpoint: ConnectionEndpoint): ConnectionConfig {
  switch (endpoint.channel) {
    case "sftp": {
      const { host, port, path, inboundPath, outboundPath } = endpoint;
      return {
        channel: "sftp",
        server: { host, port, path, inboundPath, outboundPath },
      };
    }
    case "filedrop":
      return endpoint;
    case "webrtc": {
      const { host, port, path, relay } = endpoint;
      return {
        channel: "webrtc",
        server: { host, port, path },
        turn: relay?.turn?.map((url) => ({ url })),
        stun: relay?.stun,
      };
    }
  }
}

function endpointSettingName(
  channel: ConnectionEndpoint["channel"],
  path: ReadonlyArray<string | number>,
): string {
  const field = path[1] === "server" ? path[2] : path[1];
  switch (field) {
    case "host":
      return channel === "sftp"
        ? "the SFTP server's address"
        : "the coordination server's address";
    case "path":
      return channel === "webrtc"
        ? "the coordination server's path"
        : "the shared folder";
    case "inboundPath":
    case "outboundPath":
      return "a shared folder";
    case "turn":
      return "the address of a TURN server";
    case "stun":
      return "the address of a STUN server";
    default:
      return "a connection setting";
  }
}

const REFUSED_CHARACTER =
  ", which holds a control, text-direction, or zero-width character";

function unusableStepSettings(
  linkageTerms: LinkageTerms,
): UnusableInvitationSetting[] {
  return unusableTransformSteps(linkageTerms).map((name) => ({
    kind: "transformStep",
    name,
  }));
}

/** The path of each text in `value` that holds a control, text-direction or
 * zero-width character. */
function refusedCharacterPaths(
  value: unknown,
  path: Array<string | number>,
): Array<Array<string | number>> {
  if (typeof value === "string")
    return holdsControlOrZeroWidthChar(value) ? [path] : [];
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, member]) =>
    refusedCharacterPaths(member, [...path, key]),
  );
}

/** The settings of an invitation no exchange can use, each named once. A
 * setting refused for its characters alone states that, since they may not
 * show. */
function unusableInvitationSettings({
  connectionEndpoint: endpoint,
  linkageTerms,
}: Pick<
  InvitationToken,
  "connectionEndpoint" | "linkageTerms"
>): UnusableInvitationSetting[] {
  const steps = unusableStepSettings(linkageTerms);
  if (endpoint === undefined) return steps;
  const connection = endpointConnection(endpoint);
  const namesOf = (paths: Array<Array<string | number>>) =>
    new Set(paths.map((path) => endpointSettingName(endpoint.channel, path)));
  const unusable = namesOf(
    unusableSettings({ connection }, { usernameMayBeAbsent: true }).map(
      ({ path }) => path,
    ),
  );
  const refusedForCharacters = [
    ...namesOf(refusedCharacterPaths(connection, ["connection"])),
  ].filter((name) => !unusable.has(name));
  return [
    ...[
      ...unusable,
      ...refusedForCharacters.map((name) => name + REFUSED_CHARACTER),
    ].map((name) => ({ kind: endpoint.channel, name })),
    ...steps,
  ];
}

// An arbitrary working value, so a refusal stays a line or two.
const MAX_NAMED_SETTINGS = 3;

function statedSettings(
  settings: ReadonlyArray<UnusableInvitationSetting>,
): string {
  const named = settings.slice(0, MAX_NAMED_SETTINGS).map(({ name }) => name);
  const more = settings.length - named.length;
  return (
    (settings.length === 1 ? "a setting" : "settings") +
    ` no exchange can use: ${named.join("; ")}` +
    (more > 0 ? `; and ${more} more` : "")
  );
}

/**
 * Refuse an invitation being opened that holds a setting no exchange can use.
 *
 * @throws {UnusableInvitationError} naming the settings and saying to ask the
 *   partner for a new invitation.
 */
export function refuseUnusableInvitation(
  token: Pick<InvitationToken, "connectionEndpoint" | "linkageTerms">,
): void {
  const settings = unusableInvitationSettings(token);
  if (settings.length === 0) return;
  throw new UnusableInvitationError(
    settings,
    (stated) =>
      `This invitation holds ${stated}. Ask your partner for a new invitation.`,
  );
}

function mintRefusal(
  settings: ReadonlyArray<UnusableInvitationSetting>,
): UnusableInvitationError {
  return new UnusableInvitationError(
    settings,
    (stated) =>
      `The invitation would hold ${stated}. Your partner's ` +
      "Alcove would refuse it. Correct this, then make the invitation again.",
  );
}

/**
 * Refuse linkage terms no new invitation may hold, before anything is made for
 * one.
 *
 * @throws {UnusableInvitationError} naming the settings to correct.
 */
export function assertInvitationTermsUsable(linkageTerms: LinkageTerms): void {
  const settings = unusableStepSettings(linkageTerms);
  if (settings.length > 0) throw mintRefusal(settings);
}

/**
 * {@link encodeInvitation}, refusing an invitation {@link
 * refuseUnusableInvitation} would refuse on the partner's side. What every app
 * makes an invitation with.
 *
 * @throws {UnusableInvitationError} naming the settings to correct.
 * @throws as {@link encodeInvitation} does.
 */
export async function encodeUsableInvitation(
  token: InvitationToken,
): Promise<string> {
  const settings = unusableInvitationSettings(token);
  if (settings.length > 0) throw mintRefusal(settings);
  return encodeInvitation(token);
}

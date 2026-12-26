/**
 * The refusal of an invitation holding a value no exchange can use, by the
 * rules an `alcove.yaml` is held to ({@link unusableSettings}) and the
 * transform steps' own ({@link unusableTransformSteps}). Every app applies it
 * where it opens an invitation and where it makes one. {@link decodeInvitation}
 * does not, so that a run over the key an invitation already provided still
 * reads it (docs/spec/INVITATION_TOKEN.md, "Accepting").
 */

import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import { UsageError } from "@alcove/errors/errors";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import { unusableTransformSteps } from "@alcove/standardization/unusableSteps";

import { encodeInvitation } from "./invitation.ts";
import type { ConnectionEndpoint, InvitationToken } from "./invitation.ts";
import { unusableSettings } from "./unusableSettings.ts";

/** An invitation refused for a setting no exchange can use. Its message is
 * whole sentences and holds no text of the invitation. */
export class UnusableInvitationError extends UsageError {
  /** What the invitation holds, as `a setting no exchange can use: ...`. */
  readonly stated: string;
  constructor(stated: string, message: string) {
    super(message);
    this.name = "UnusableInvitationError";
    this.stated = stated;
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

/** The settings of an invitation no exchange can use, each named in words. */
export function unusableInvitationSettings({
  connectionEndpoint: endpoint,
  linkageTerms,
}: Pick<InvitationToken, "connectionEndpoint" | "linkageTerms">): string[] {
  const connection =
    endpoint === undefined
      ? []
      : unusableSettings(
          { connection: endpointConnection(endpoint) },
          { usernameMayBeAbsent: true },
        ).map(({ path }) => endpointSettingName(endpoint.channel, path));
  return [...new Set([...connection, ...unusableTransformSteps(linkageTerms)])];
}

// An arbitrary working value, so a refusal stays a line or two.
const MAX_NAMED_SETTINGS = 3;

function statedSettings(settings: ReadonlyArray<string>): string {
  const named = settings.slice(0, MAX_NAMED_SETTINGS);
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
  const stated = statedSettings(settings);
  throw new UnusableInvitationError(
    stated,
    `This invitation holds ${stated}. Ask your partner for a new invitation.`,
  );
}

function mintRefusal(settings: ReadonlyArray<string>): UnusableInvitationError {
  const stated = statedSettings(settings);
  return new UnusableInvitationError(
    stated,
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
  const settings = unusableTransformSteps(linkageTerms);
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

/**
 * The refusal of an invitation holding a value no exchange can use, by the
 * rules an `alcove.yaml` is held to ({@link unusableSettings}) and the
 * transform steps' own ({@link unusableTransformSteps}), or a character no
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
  /** Refused for a character it holds. An exchange may run over such a
   * setting, so the refusal is of the invitation. */
  holdsCharacter?: true;
  /** A step setting its function does not take, which a run ignores. */
  ignoredSetting?: true;
}

/** An invitation refused for a setting no exchange can use, or for a setting
 * holding a character no invitation may. Its message is whole sentences and,
 * where an invitation is opened, holds no text of it; where one is made, it
 * names the operator's own ignored step settings. */
export class UnusableInvitationError extends UsageError {
  /** The message's sentences that say what is wrong, without the remedy. */
  readonly stated: string;
  /** The kinds of every setting refused, including any `stated` only counts. */
  readonly kinds: ReadonlyArray<UnusableSettingKind>;
  constructor(
    settings: ReadonlyArray<UnusableInvitationSetting>,
    words: RefusalWords,
    remedy: string,
  ) {
    const stated = statedRefusal(settings, words);
    super(`${stated} ${remedy}`);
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

function unusableStepSettings(
  linkageTerms: LinkageTerms,
  options?: { nameIgnoredSettings: boolean },
): UnusableInvitationSetting[] {
  return unusableTransformSteps(linkageTerms, options).map((step) => ({
    kind: "transformStep",
    ...step,
  }));
}

/** `ignoredSettingRemedy` where an ignored step setting is all that is
 * refused and the app states one, and `remedy` otherwise. */
function remedyFor(
  settings: ReadonlyArray<UnusableInvitationSetting>,
  remedy: string,
  ignoredSettingRemedy: string | undefined,
): string {
  return settings.every(({ ignoredSetting }) => ignoredSetting)
    ? (ignoredSettingRemedy ?? remedy)
    : remedy;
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

/** The settings an invitation is refused for, each named once for each reason.
 * A setting refused for a character it holds is named for no other reason. */
function unusableInvitationSettings(
  {
    connectionEndpoint: endpoint,
    linkageTerms,
  }: Pick<InvitationToken, "connectionEndpoint" | "linkageTerms">,
  options?: { nameIgnoredSettings: boolean },
): UnusableInvitationSetting[] {
  const steps = unusableStepSettings(linkageTerms, options);
  if (endpoint === undefined) return steps;
  const connection = endpointConnection(endpoint);
  const characterPaths = refusedCharacterPaths(connection, ["connection"]);
  const holdingCharacter = new Set(
    characterPaths.map((path) => path.join(".")),
  );
  const unusablePaths = unusableSettings(
    { connection },
    // The document gives each relay url's path its place in the list.
    { document: { connection }, usernameMayBeAbsent: true },
  )
    .map(({ path }) => path)
    .filter((path) => !holdingCharacter.has(path.join(".")));
  const named = (paths: Array<Array<string | number>>) =>
    [
      ...new Set(
        paths.map((path) => endpointSettingName(endpoint.channel, path)),
      ),
    ].map((name) => ({ kind: endpoint.channel, name }));
  return [
    ...named(characterPaths).map((setting) => ({
      ...setting,
      holdsCharacter: true as const,
    })),
    ...named(unusablePaths),
    ...steps,
  ];
}

// An arbitrary working value, so a refusal stays a line or two.
const MAX_NAMED_SETTINGS = 3;

/** `names` as a refusal ends a sentence with them: the first few, then their
 * number. */
export function listedSettings(names: ReadonlyArray<string>): string {
  const more = names.length - MAX_NAMED_SETTINGS;
  return (
    names.slice(0, MAX_NAMED_SETTINGS).join("; ") +
    (more > 0 ? `; and ${more} more.` : ".")
  );
}

/** How each sentence of a refusal opens. */
interface RefusalWords {
  cannotBeUsed: string;
  holds: string;
  alsoHolds: string;
}

function statedRefusal(
  settings: ReadonlyArray<UnusableInvitationSetting>,
  { cannotBeUsed, holds, alsoHolds }: RefusalWords,
): string {
  const holdingCharacter = settings
    .filter(({ holdsCharacter }) => holdsCharacter)
    .map(({ name }) => name);
  const unusable = settings
    .filter(({ holdsCharacter }) => !holdsCharacter)
    .map(({ name }) => name);
  const sentences: string[] = [];
  if (holdingCharacter.length > 0)
    sentences.push(
      `${cannotBeUsed}: ` +
        new Intl.ListFormat("en-US").format(holdingCharacter) +
        (holdingCharacter.length === 1 ? " holds" : " each hold") +
        " a control, text-direction, or zero-width character.",
    );
  if (unusable.length > 0)
    sentences.push(
      `${sentences.length > 0 ? alsoHolds : holds} ` +
        (unusable.length === 1 ? "a setting" : "settings") +
        " no exchange can use: " +
        listedSettings(unusable),
    );
  return sentences.join(" ");
}

/**
 * Refuse an invitation being opened that holds a setting no exchange can use,
 * or a character no invitation's endpoint may hold.
 *
 * @param ignoredSettingRemedy - the app's next step where all that is refused
 *   is a step setting Alcove ignores.
 * @throws {UnusableInvitationError} naming the settings and saying to ask the
 *   partner for a new invitation.
 */
export function refuseUnusableInvitation(
  token: Pick<InvitationToken, "connectionEndpoint" | "linkageTerms">,
  ignoredSettingRemedy?: string,
): void {
  const settings = unusableInvitationSettings(token);
  if (settings.length === 0) return;
  throw new UnusableInvitationError(
    settings,
    {
      cannotBeUsed: "This invitation cannot be used",
      holds: "This invitation holds",
      alsoHolds: "It also holds",
    },
    remedyFor(
      settings,
      "Ask your partner for a new invitation.",
      ignoredSettingRemedy,
    ),
  );
}

function mintRefusal(
  settings: ReadonlyArray<UnusableInvitationSetting>,
  ignoredSettingRemedy?: string,
): UnusableInvitationError {
  return new UnusableInvitationError(
    settings,
    {
      cannotBeUsed: "The invitation cannot be used",
      holds: "The invitation would hold",
      alsoHolds: "It would also hold",
    },
    remedyFor(
      settings,
      "Your partner's Alcove would refuse it. Correct this, then make the " +
        "invitation again.",
      ignoredSettingRemedy,
    ),
  );
}

/**
 * Refuse linkage terms no new invitation may hold, before anything is made for
 * one.
 *
 * @param ignoredSettingRemedy - the app's next step where all that is refused
 *   is a step setting Alcove ignores.
 * @throws {UnusableInvitationError} naming the settings to correct.
 */
export function assertInvitationTermsUsable(
  linkageTerms: LinkageTerms,
  ignoredSettingRemedy?: string,
): void {
  const settings = unusableStepSettings(linkageTerms, {
    nameIgnoredSettings: true,
  });
  if (settings.length > 0) throw mintRefusal(settings, ignoredSettingRemedy);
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
  const settings = unusableInvitationSettings(token, {
    nameIgnoredSettings: true,
  });
  if (settings.length > 0) throw mintRefusal(settings);
  return encodeInvitation(token);
}

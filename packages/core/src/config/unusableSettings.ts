/**
 * The settings of an `alcove.yaml` no run can use, or whose value a run would
 * take and quietly give a wrong result: one rule per value, all of them in
 * {@link unusableSettings}. The exchange-file schema takes these values, so
 * that a saved web exchange or a backup already holding one still opens;
 * linkage terms, which both parties agree, and `invitation_relay`, which the
 * partner's invitation sets, are not read here (docs/spec/EXCHANGE_FILE.md,
 * "Settings no run can use"). `unusableInvitation.ts` applies the same rules to
 * an invitation.
 *
 * No message holds a credential or any part of one: a host, a private key, and
 * a relay url are named by their setting and never quoted.
 */

import { z } from "zod";

import {
  isTurnProviderEntry,
  relayUrlPortRefusal,
  stunEntryWrittenIndexes,
  turnEntryWrittenIndexes,
} from "@alcove/connection-settings/connection";
import type { ConnectionConfig } from "@alcove/connection-settings/connection";
import type { FileSyncDirectories } from "@alcove/connection-settings/fileSyncDirectories";
import { peerIdFileNameRefusal } from "@alcove/connection-settings/peerIdTemplate";
import { isBareSftpHost } from "@alcove/connection-settings/sftpUrl";
import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import { UsageError } from "@alcove/errors/errors";
import { unusableStandardizationParts } from "@alcove/standardization/unusableSteps";

import {
  isBareSignalingHost,
  signalingServerRefusal,
} from "@alcove/connection-settings/signalingServerAddress";
import { CONFIG_PLACEHOLDER_PREFIX } from "./configPlaceholder.ts";
import { parseExchangeSpec } from "./exchangeSpec.ts";
import type { ExchangeSpec } from "./exchangeSpec.ts";
import {
  provisionModeOf,
  provisionRequest,
  serverProvisionOf,
} from "./serverProvision.ts";
import { mistypedSftpProviderOptions } from "@alcove/connection-settings/sftpProviderOptions";

/** One setting no run can use. */
export interface UnusableSetting {
  /** Its path in the parsed configuration, so in camelCase. */
  path: Array<string | number>;
  /** What is wrong and the form the setting takes, as whole sentences. */
  message: string;
}

/** The parts of a configuration a command reads. */
export type SettingsRead = Partial<
  Pick<ExchangeSpec, "connection" | "linkageTerms" | "standardization">
>;

/** What {@link unusableSettings} leaves out, and the file it names places in. */
interface UnusableSettingsOptions {
  /** The document the settings were parsed from. Without it a relay entry is
   * named by its list alone: the parse can shift the entries. */
  document?: unknown;
  /** The settings not judged, each with every setting under it, as the file
   * spells them: those a flag replaces and those the command does not read. */
  unread?: ReadonlySet<string>;
  /** Take an sftp connection with no `username`. For a command that makes no
   * run from the file: a run can be given `--server-username`. */
  usernameMayBeAbsent?: boolean;
}

const SFTP_HOST_REFUSAL =
  "the SFTP host is not a server name or IP address alone. Write only the " +
  "name or address here, with the port in connection.server.port and the " +
  "folder in connection.server.path.";

const SIGNALING_HOST_REFUSAL =
  "the host is not a server name or IP address alone (an IPv6 address goes " +
  "in square brackets). Write only the name or address here, with the port " +
  "in connection.server.port.";

const EMPTY_USERNAME_REFUSAL =
  "the SFTP username is empty. Set it to your account name on the SFTP server.";

const MISSING_USERNAME_REFUSAL =
  "the SFTP username is not set. Set it to your account name on the SFTP " +
  "server.";

const PRIVATE_KEY_REFUSAL =
  "this is neither a file's path after an @ nor a private key. Keep the key " +
  "in a file and write @ followed by its path, for example " +
  "@~/.ssh/id_alcove.";

const EMPTY_REFERENCE_REFUSAL =
  "this is an @ with no file after it. Write @ followed by the path of the " +
  "file that holds the value.";

const EMPTY_OPTION_REFERENCE_REFUSAL =
  "an option here is an @ with no file after it. Write @ followed by the " +
  "path of the file that holds the value.";

const FOLDER_REFUSAL =
  "the folder holds a NUL character, which no folder name can hold. Write its " +
  "path without it.";

// The first line of every private key format the SFTP client reads.
const PRIVATE_KEY_TEXT = /^\s*(?:-----BEGIN |PuTTY-User-Key-File-)/;

const PROVISION_PATH = ["connection", "server", "provision"];

// Stands in for a host while another field of its block is judged.
const KNOWN_HOST = "unset.invalid";

function isPlaceholder(value: string): boolean {
  return value.includes(CONFIG_PLACEHOLDER_PREFIX);
}

function sentence(message: string): string {
  return message.endsWith(".") ? message : `${message}.`;
}

/** Each field of `server.provision` the wake call would be refused for, by
 * {@link provisionRequest}'s own rules, each judged with the others known good,
 * and each credential that is an `@` alone. An unread `@path` stands in for the
 * content a run reads from it. A block with `mode: create` has none: nothing
 * calls its endpoint. */
function unusableProvision(connection: ConnectionConfig): UnusableSetting[] {
  const provision = serverProvisionOf(connection);
  if (provision === undefined || provisionModeOf(provision) === "create")
    return [];
  const { host, path, auth } = provision;
  const unread = (value: string | undefined) =>
    value?.startsWith("@") === true ? "unread" : value;
  const bearer = unread(auth?.bearer);
  const fields = [
    {
      field: ["host"],
      block: { host: isPlaceholder(host) ? KNOWN_HOST : host },
    },
    { field: ["path"], block: { host: KNOWN_HOST, path } },
    {
      field: ["auth", bearer === undefined ? "username" : "bearer"],
      block: { host: KNOWN_HOST, auth: { ...auth, bearer } },
    },
  ];
  return [
    ...fields.flatMap(({ field, block }) => {
      try {
        provisionRequest(block);
        return [];
      } catch (err) {
        if (!(err instanceof UsageError)) throw err;
        return [{ path: [...PROVISION_PATH, ...field], message: err.message }];
      }
    }),
    ...emptyReference([...PROVISION_PATH, "auth", "bearer"], auth?.bearer),
    ...emptyReference([...PROVISION_PATH, "auth", "password"], auth?.password),
  ];
}

function emptyReference(
  path: UnusableSetting["path"],
  value: string | undefined,
): UnusableSetting[] {
  return value === "@" ? [{ path, message: EMPTY_REFERENCE_REFUSAL }] : [];
}

function holdsEmptyReference(value: unknown): boolean {
  return typeof value === "object" && value !== null
    ? Object.values(value).some(holdsEmptyReference)
    : value === "@";
}

/** The refusal of a `providerOptions` map with an `@` alone anywhere in it: a
 * run reads every reference there, those of options it drops included. The
 * path stops at the map: its keys keep the casing they are written in, which a
 * path in snake_case would misname. */
function emptyOptionReference(
  providerOptions: Record<string, unknown> | undefined,
): UnusableSetting[] {
  return holdsEmptyReference(providerOptions)
    ? [
        {
          path: ["connection", "providerOptions"],
          message: EMPTY_OPTION_REFERENCE_REFUSAL,
        },
      ]
    : [];
}

function unusableFolders(
  at: string[],
  folders: FileSyncDirectories,
): UnusableSetting[] {
  return (["path", "inboundPath", "outboundPath"] as const).flatMap((field) =>
    folders[field]?.includes("\0")
      ? [{ path: [...at, field], message: FOLDER_REFUSAL }]
      : [],
  );
}

function unusableSftpServer({
  host,
  username,
  password,
  privateKey,
  privateKeyPassphrase,
  hostKeyFingerprint,
}: Extract<
  ConnectionConfig,
  { channel: "sftp" }
>["server"]): UnusableSetting[] {
  const at = (field: string) => ["connection", "server", field];
  const found: UnusableSetting[] = [];
  if (!isBareSftpHost(host))
    found.push({ path: at("host"), message: SFTP_HOST_REFUSAL });
  if (username === undefined || username === "")
    found.push({
      path: at("username"),
      message:
        username === "" ? EMPTY_USERNAME_REFUSAL : MISSING_USERNAME_REFUSAL,
    });
  if (
    privateKey !== undefined &&
    !privateKey.startsWith("@") &&
    !PRIVATE_KEY_TEXT.test(privateKey) &&
    !isPlaceholder(privateKey)
  )
    found.push({ path: at("privateKey"), message: PRIVATE_KEY_REFUSAL });
  return [
    ...found,
    ...emptyReference(at("password"), password),
    ...emptyReference(at("privateKey"), privateKey),
    ...emptyReference(at("privateKeyPassphrase"), privateKeyPassphrase),
    ...(Array.isArray(hostKeyFingerprint)
      ? hostKeyFingerprint.flatMap((entry, index) =>
          emptyReference([...at("hostKeyFingerprint"), index], entry),
        )
      : emptyReference(at("hostKeyFingerprint"), hostKeyFingerprint)),
  ];
}

function unusableSignalingServer({
  host,
  port,
  path,
  secure,
}: Extract<
  ConnectionConfig,
  { channel: "webrtc" }
>["server"]): UnusableSetting[] {
  const refusals = [
    signalingServerRefusal({ host }) ??
      (isBareSignalingHost(host)
        ? undefined
        : { field: "host", message: SIGNALING_HOST_REFUSAL }),
    signalingServerRefusal({ host: KNOWN_HOST, port, secure }),
    signalingServerRefusal({ host: KNOWN_HOST, path }),
  ];
  return refusals.flatMap((refusal) =>
    refusal === undefined
      ? []
      : [
          {
            path: ["connection", "server", refusal.field],
            message: refusal.message,
          },
        ],
  );
}

/** The unusable entries of `turn` and `stun`, each named at the entry of
 * `document` it was read from, once however many urls that entry joins. */
function unusableRelays(
  { turn = [], stun = [] }: Extract<ConnectionConfig, { channel: "webrtc" }>,
  document: unknown,
): UnusableSetting[] {
  const written = (
    document as
      { connection?: { turn?: unknown[]; stun?: string[] } } | undefined
  )?.connection;
  const places = {
    turn: written?.turn && turnEntryWrittenIndexes(written.turn),
    stun: written?.stun && stunEntryWrittenIndexes(written.stun),
  };
  const at = (list: "turn" | "stun", position: number, ...field: string[]) => {
    const index = places[list]?.[position];
    return [
      "connection",
      list,
      ...(index === undefined ? [] : [index, ...field]),
    ];
  };
  const portAt = (path: UnusableSetting["path"], url: string) => {
    const message = relayUrlPortRefusal(
      url,
      path[1] === "stun" ? "stun" : "turn",
    );
    return message === undefined ? [] : [{ path, message }];
  };
  const found = [
    ...turn.flatMap((entry, position) =>
      isTurnProviderEntry(entry)
        ? emptyReference(at("turn", position, "apiToken"), entry.apiToken)
        : [
            ...portAt(at("turn", position, "url"), entry.url),
            ...emptyReference(
              at("turn", position, "credential"),
              entry.credential,
            ),
          ],
    ),
    ...stun.flatMap((url, position) => portAt(at("stun", position), url)),
  ];
  return [
    ...new Map(found.map((each) => [JSON.stringify(each), each])).values(),
  ];
}

function unusableConnectionSettings(
  connection: ConnectionConfig,
  document: unknown,
): UnusableSetting[] {
  const peerId =
    connection.channel !== "webrtc" && connection.options?.peerId !== undefined
      ? peerIdFileNameRefusal(connection.options.peerId)
      : undefined;
  return [
    ...(connection.channel === "sftp"
      ? [
          ...unusableSftpServer(connection.server),
          ...unusableFolders(["connection", "server"], connection.server),
          ...mistypedSftpProviderOptions(connection.providerOptions).map(
            (message) => ({ path: ["connection", "providerOptions"], message }),
          ),
        ]
      : []),
    ...(connection.channel === "filedrop"
      ? unusableFolders(["connection"], connection)
      : []),
    ...(connection.channel === "webrtc"
      ? [
          ...unusableSignalingServer(connection.server),
          ...unusableRelays(connection, document),
        ]
      : []),
    ...(connection.channel === "filedrop"
      ? []
      : emptyOptionReference(connection.providerOptions)),
    ...(peerId === undefined
      ? []
      : [{ path: ["connection", "options", "peerId"], message: peerId }]),
    ...unusableProvision(connection),
  ];
}

/** The settings no run can use among those given: the connection's, then the
 * standardization's under the linkage terms it is given with. */
export function unusableSettings(
  { connection, linkageTerms, standardization = [] }: SettingsRead,
  options: UnusableSettingsOptions = {},
): UnusableSetting[] {
  const { document, unread = new Set<string>(), usernameMayBeAbsent } = options;
  return [
    ...(connection === undefined
      ? []
      : unusableConnectionSettings(connection, document)),
    ...(linkageTerms === undefined
      ? []
      : unusableStandardizationParts(standardization, linkageTerms).map(
          ({ path, message }) => ({
            path: ["standardization", ...path],
            message,
          }),
        )),
  ]
    .filter(
      ({ path, message }) =>
        !(usernameMayBeAbsent && message === MISSING_USERNAME_REFUSAL) &&
        !path.some((_, index) =>
          unread.has(
            path
              .slice(0, index + 1)
              .map((key) => snakeizeKey(String(key)))
              .join("."),
          ),
        ),
    )
    .map(({ path, message }) => ({ path, message: sentence(message) }));
}

/** `settings` as the error {@link parseExchangeSpec} raises for a refused
 * document, so each message drops its last period: the refusal quoting it ends
 * the sentence. A message that opens with its setting's full name states no
 * path besides. */
export function unusableSettingsError(
  settings: ReadonlyArray<UnusableSetting>,
): z.ZodError {
  return new z.ZodError(
    settings.map(({ path, message }) => ({
      code: "custom",
      path: message.startsWith(`${path.join(".")} `) ? [] : path,
      message: message.replace(/\.$/, ""),
      input: undefined,
    })),
  );
}

/**
 * {@link parseExchangeSpec}, refusing a file that holds a setting no run can
 * use ({@link unusableSettings}) as it refuses one the schema does not take.
 * `leaveOut` gives what the command does not judge in the parsed file.
 *
 * @throws {ZodError} as {@link parseExchangeSpec} does, and for those settings.
 */
export function parseUsableExchangeSpec(
  raw: unknown,
  leaveOut: (spec: ExchangeSpec) => Omit<UnusableSettingsOptions, "document">,
): ExchangeSpec {
  const spec = parseExchangeSpec(raw);
  const unusable = unusableSettings(spec, { ...leaveOut(spec), document: raw });
  if (unusable.length > 0) throw unusableSettingsError(unusable);
  return spec;
}

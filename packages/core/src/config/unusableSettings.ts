/**
 * The settings of an `alcove.yaml` no run can use, or whose value a run would
 * take and quietly give a wrong result: one rule per value, which every
 * command and the console read a configuration through
 * ({@link parseUsableExchangeSpec}). The exchange-file schema takes these
 * values, so that a saved web exchange or a backup already holding one still
 * opens; linkage terms, which both parties agree, and `invitation_relay`,
 * which the partner's invitation sets, are not read here
 * (docs/spec/EXCHANGE_FILE.md, "Settings no run can use").
 *
 * No message holds a credential or any part of one: a host, a private key, and
 * a relay url are named by their setting and never quoted.
 */

import { z } from "zod";

import {
  isTurnProviderEntry,
  relayUrlPortRefusal,
} from "@alcove/connection-settings/connection";
import type { ConnectionConfigAwaitingAddress } from "@alcove/connection-settings/connection";
import { peerIdFileNameRefusal } from "@alcove/connection-settings/peerIdTemplate";
import { isBareSftpHost } from "@alcove/connection-settings/sftpUrl";
import { UsageError } from "@alcove/errors/errors";
import { unusableStandardizationParts } from "@alcove/standardization/unusableSteps";

import { isBareSignalingHost, signalingServerRefusal } from "../rendezvous.ts";
import { CONFIG_PLACEHOLDER_PREFIX } from "./configPlaceholder.ts";
import { parseExchangeSpec } from "./exchangeSpec.ts";
import type {
  ExchangeSpec,
  ExchangeSpecAwaitingAddress,
} from "./exchangeSpec.ts";
import { provisionRequest, serverProvisionOf } from "./serverProvision.ts";

/** One setting no run can use. */
export interface UnusableSetting {
  /** Its path in the parsed configuration, so in camelCase. */
  path: Array<string | number>;
  /** What is wrong and the form the setting takes, as whole sentences. */
  message: string;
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
  "file that holds the credential.";

// The first line of every private key format the SFTP client reads.
const PRIVATE_KEY_TEXT = /^\s*(?:-----BEGIN |PuTTY-User-Key-File-)/;

const PROVISION_PATH = ["connection", "server", "provision"];

function isPlaceholder(value: string): boolean {
  return value.includes(CONFIG_PLACEHOLDER_PREFIX);
}

function sentence(message: string): string {
  return message.endsWith(".") ? message : `${message}.`;
}

/** The problem the wake or create call of `server.provision` would be refused
 * for, by {@link provisionRequest}'s own rules. An unread `@path` stands in for
 * the content a run reads from it. */
function unusableProvision(
  connection: ConnectionConfigAwaitingAddress,
): UnusableSetting[] {
  const provision = serverProvisionOf(connection);
  if (provision === undefined) return [];
  const { host, port, path, auth } = provision;
  if (isPlaceholder(host)) return [];
  const unread = (value: string | undefined) =>
    value?.startsWith("@") === true ? "unread" : value;
  const bearer = unread(auth?.bearer);
  const steps = [
    { field: ["host"], block: { host, port } },
    { field: ["path"], block: { host, port, path } },
    {
      field: ["auth", bearer === undefined ? "username" : "bearer"],
      block: { host, port, path, auth: { ...auth, bearer } },
    },
  ];
  for (const { field, block } of steps) {
    try {
      provisionRequest(block);
    } catch (err) {
      if (!(err instanceof UsageError)) throw err;
      return [{ path: [...PROVISION_PATH, ...field], message: err.message }];
    }
  }
  return [];
}

/** Each credential that is an `@` naming no file. */
function emptyReferences(
  connection: ConnectionConfigAwaitingAddress,
): UnusableSetting[] {
  const auth = serverProvisionOf(connection)?.auth;
  const credentials: Array<[Array<string | number>, string | undefined]> = [
    ...(connection.channel === "sftp"
      ? (["password", "privateKey", "privateKeyPassphrase"] as const).map(
          (field): [string[], string | undefined] => [
            ["connection", "server", field],
            connection.server[field],
          ],
        )
      : []),
    [[...PROVISION_PATH, "auth", "bearer"], auth?.bearer],
    [[...PROVISION_PATH, "auth", "password"], auth?.password],
    ...(connection.channel === "webrtc" ? (connection.turn ?? []) : []).map(
      (entry, index): [Array<string | number>, string | undefined] =>
        isTurnProviderEntry(entry)
          ? [["connection", "turn", index, "apiToken"], entry.apiToken]
          : [["connection", "turn", index, "credential"], entry.credential],
    ),
  ];
  return credentials
    .filter(([, value]) => value === "@")
    .map(([path]) => ({ path, message: EMPTY_REFERENCE_REFUSAL }));
}

/** The settings of `connection` no run can use. A `host` a create-mode
 * `provision` block has yet to supply is not one. */
export function unusableConnectionSettings(
  connection: ConnectionConfigAwaitingAddress,
): UnusableSetting[] {
  const found: UnusableSetting[] = [];
  const refuse = (
    path: Array<string | number>,
    message: string | undefined,
  ) => {
    if (message !== undefined)
      found.push({ path: ["connection", ...path], message: sentence(message) });
  };
  if (connection.channel === "sftp") {
    const { host, username, privateKey } = connection.server;
    if (host !== undefined && !isBareSftpHost(host))
      refuse(["server", "host"], SFTP_HOST_REFUSAL);
    if (username === "") refuse(["server", "username"], EMPTY_USERNAME_REFUSAL);
    if (
      privateKey !== undefined &&
      !privateKey.startsWith("@") &&
      !PRIVATE_KEY_TEXT.test(privateKey) &&
      !isPlaceholder(privateKey)
    )
      refuse(["server", "privateKey"], PRIVATE_KEY_REFUSAL);
  }
  if (connection.channel === "webrtc") {
    const { host = "unset.invalid", port, path, secure } = connection.server;
    const refusal = signalingServerRefusal({ host, port, path, secure });
    if (refusal !== undefined)
      refuse(["server", refusal.field], refusal.message);
    if (refusal?.field !== "host" && !isBareSignalingHost(host))
      refuse(["server", "host"], SIGNALING_HOST_REFUSAL);
    connection.turn
      ?.flatMap((entry) => (isTurnProviderEntry(entry) ? [] : [entry.url]))
      .forEach((url, index) =>
        refuse(["turn"], relayUrlPortRefusal(url, "turn", index)),
      );
    connection.stun?.forEach((url, index) =>
      refuse(["stun"], relayUrlPortRefusal(url, "stun", index)),
    );
  } else if (connection.options?.peerId !== undefined) {
    refuse(
      ["options", "peerId"],
      peerIdFileNameRefusal(connection.options.peerId),
    );
  }
  return [
    ...found,
    ...unusableProvision(connection),
    ...emptyReferences(connection),
  ];
}

/** The settings of `spec` no run can use: its connection's, then its
 * standardization's under its own linkage terms. */
export function unusableSettings(
  spec: Pick<
    ExchangeSpecAwaitingAddress,
    "connection" | "linkageTerms" | "standardization"
  >,
): UnusableSetting[] {
  return [
    ...unusableConnectionSettings(spec.connection),
    ...unusableStandardizationParts(
      spec.standardization ?? [],
      spec.linkageTerms,
    ).map(({ path, message }) => ({
      path: ["standardization", ...path],
      message,
    })),
  ];
}

/**
 * The missing `username` of an sftp connection, if it is missing. Apart from
 * {@link unusableSettings}, since a run given `--server-username` uses a file
 * without one: a run asks this once its flags are applied.
 */
export function missingSftpUsername(
  connection: ConnectionConfigAwaitingAddress,
): UnusableSetting | undefined {
  return connection.channel === "sftp" &&
    connection.server.username === undefined
    ? {
        path: ["connection", "server", "username"],
        message: MISSING_USERNAME_REFUSAL,
      }
    : undefined;
}

/** `settings` as the error {@link parseExchangeSpec} raises for a refused
 * document. A message that opens with its setting's full name states no path
 * besides. */
export function unusableSettingsError(
  settings: ReadonlyArray<UnusableSetting>,
): z.ZodError {
  return new z.ZodError(
    settings.map(({ path, message }) => ({
      code: "custom",
      path: message.startsWith(`${path.join(".")} `) ? [] : path,
      message,
      input: undefined,
    })),
  );
}

/**
 * {@link parseExchangeSpec}, refusing a file that holds a setting no run can
 * use ({@link unusableSettings}) as it refuses one the schema does not take.
 *
 * @throws {ZodError} as {@link parseExchangeSpec} does, and for those settings.
 */
export function parseUsableExchangeSpec(raw: unknown): ExchangeSpec {
  const spec = parseExchangeSpec(raw);
  const unusable = unusableSettings(spec);
  if (unusable.length > 0) throw unusableSettingsError(unusable);
  return spec;
}

/**
 * What holds a saved exchange's runs, scheduled and attended alike: a setting
 * no run can use. A relay url is read by {@link managedRelayUrlHold}, and every
 * other setting by the rule the command line refuses an `alcove.yaml` by
 * (@alcove/core's `unusableSettings`), over the parts of the document a run in
 * this browser reads. The hold is read from the stored values at each read and
 * never stored, so the write that corrects the value lifts it.
 *
 * The linkage terms are not read: both parties agreed on them, and an exchange
 * running on a step they hold keeps running.
 */

import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import { unusableSettings } from "@alcove/core/config/unusableSettings";

import { managedRelayUrlHold } from "./managedExchangeRecord";

import type {
  ManagedExchangeRecord,
  ManagedExchangeSide,
  ManagedRelayUrlHold,
} from "./managedExchangeRecord";
import type { UnusableSetting } from "@alcove/core/config/unusableSettings";

/** A setting only the exchange's `alcove.yaml` can correct, since no page of
 * this app edits it. */
export interface UneditableSetting {
  /** Where the setting is in the stored document, by key and position. */
  path: ReadonlyArray<string | number>;
  /** The setting as the file names it. */
  name: string;
  /** What is wrong and the form the setting takes, as whole sentences. */
  message: string;
}

/** What holds a record's runs, by the setting it is in, since that decides
 * the fix. */
export type ManagedRunHold =
  | ManagedRelayUrlHold
  | {
      setting: "coordination-server";
      field: "host" | "port" | "path";
      side: ManagedExchangeSide | undefined;
    }
  | {
      setting: "configuration";
      settings: ReadonlyArray<UneditableSetting>;
      /** Whether the exported `alcove.yaml` holds the private key placeholder,
       * which an import refuses until it names a file. */
      keyPlaceholder: boolean;
    };

// The settings a run here does not read, as the file spells them: a credential
// and a provisioning call are the command line's, and the relay lists are
// managedRelayUrlHold's.
const NOT_JUDGED: ReadonlySet<string> = new Set([
  "connection.server.password",
  "connection.server.private_key",
  "connection.server.private_key_passphrase",
  "connection.server.provision",
  "connection.turn",
  "connection.stun",
]);

// Only an SFTP run here reads `provider_options`.
const NOT_JUDGED_ON_WEBRTC: ReadonlySet<string> = new Set([
  ...NOT_JUDGED,
  "connection.provider_options",
]);

function settingName(
  { path }: UnusableSetting,
  { standardization = [] }: ManagedExchangeRecord["exchangeFile"],
): string {
  const [block, index, part, step] = path;
  if (block !== "standardization")
    return path.map((key) => snakeizeKey(String(key))).join(".");
  const output = standardization[Number(index)]?.output ?? "";
  return part === "steps"
    ? `standardization, step ${Number(step) + 1} for "${output}"`
    : `standardization, the output "${output}"`;
}

/** What holds `record`'s runs, or undefined where nothing does: a relay url
 * first, then its coordination server, then every setting only its
 * `alcove.yaml` can correct. */
export function managedRunHold(
  record: Pick<ManagedExchangeRecord, "ownRelay" | "exchangeFile" | "side">,
): ManagedRunHold | undefined {
  const { exchangeFile, side } = record;
  const relayUrl = managedRelayUrlHold(record);
  if (relayUrl !== undefined) return relayUrl;
  const unusable = unusableSettings(exchangeFile, {
    unread:
      exchangeFile.connection.channel === "webrtc"
        ? NOT_JUDGED_ON_WEBRTC
        : NOT_JUDGED,
  });
  if (exchangeFile.connection.channel === "webrtc")
    for (const field of ["host", "port", "path"] as const)
      if (
        unusable.some(({ path }) => path[1] === "server" && path[2] === field)
      )
        return { setting: "coordination-server", field, side };
  if (unusable.length === 0) return undefined;
  const { connection } = exchangeFile;
  return {
    setting: "configuration",
    keyPlaceholder:
      connection.channel === "sftp" &&
      connection.server.password === undefined &&
      connection.server.privateKey === undefined,
    settings: unusable.map((each) => ({
      path: each.path,
      name: settingName(each, exchangeFile),
      message: each.message,
    })),
  };
}

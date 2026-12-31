/**
 * What holds a saved exchange's runs, scheduled and attended alike: a setting
 * no run can use. A relay url is read by {@link managedRelayUrlHold}, and every
 * other setting by the rule the command line refuses an `alcove.yaml` by
 * (`@alcove/exchange-file`'s `unusableSettings`), over the parts of the
 * document a run in this browser reads. The hold is read from the stored values
 * at each read and never stored, so the write that corrects the value lifts it.
 * Scheduled runs alone are also held while no key is confirmed for the
 * exchange's SFTP server, which only a person at the page can confirm
 * ({@link managedScheduledRunHold}).
 *
 * The linkage terms are not read: both parties agreed on them, and an exchange
 * running on a step they hold keeps running.
 */

import { snakeizeKey } from "@alcove/document-schema/camelizeKeys";
import { unusableSettings } from "@alcove/exchange-file/unusableSettings";

import {
  managedRelayUrlHold,
  managedSftpHostKeyPins,
  managedSftpRunTarget,
} from "./managedExchangeRecord";

import type {
  ManagedExchangeRecord,
  ManagedExchangeSide,
  ManagedRelayUrlHold,
} from "./managedExchangeRecord";
import type { UnusableSetting } from "@alcove/exchange-file/unusableSettings";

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
  /** SFTP settings that Connection settings on the exchange's page edits. */
  | {
      setting: "sftp-connection";
      fields: ReadonlyArray<HeldSftpField>;
    }
  /** No key is confirmed for the SFTP server. */
  | { setting: "sftp-server-key" }
  | {
      setting: "configuration";
      settings: ReadonlyArray<UneditableSetting>;
      /** Whether the exported `alcove.yaml` holds the private key placeholder,
       * which an import refuses until it names a file. */
      keyPlaceholder: boolean;
    };

// The settings a run here does not use, as the file spells them: a credential,
// a provisioning call and `provider_options` are the command line's, and the
// relay lists are managedRelayUrlHold's.
const NOT_JUDGED: ReadonlySet<string> = new Set([
  "connection.server.password",
  "connection.server.private_key",
  "connection.server.private_key_passphrase",
  "connection.server.provision",
  "connection.provider_options",
  "connection.turn",
  "connection.stun",
]);

// The fields of `connection.server` the exchange's page edits and a run can
// refuse.
const SFTP_FIELDS_ON_THE_PAGE = [
  "host",
  "path",
  "inboundPath",
  "outboundPath",
  "username",
] as const;

/** A field of the SFTP server a run here refuses and the page edits. */
export type HeldSftpField = (typeof SFTP_FIELDS_ON_THE_PAGE)[number];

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
 * first, then its coordination server, then its SFTP connection where the
 * exchange's page can correct every setting, then every setting where only its
 * `alcove.yaml` can. */
export function managedRunHold(
  record: Pick<
    ManagedExchangeRecord,
    "ownRelay" | "exchangeFile" | "side" | "sftpRelayUrl"
  >,
): ManagedRunHold | undefined {
  const { exchangeFile, side } = record;
  const relayUrl = managedRelayUrlHold(record);
  if (relayUrl !== undefined) return relayUrl;
  const unusable = unusableSettings(exchangeFile, { unread: NOT_JUDGED });
  if (exchangeFile.connection.channel === "webrtc")
    for (const field of ["host", "port", "path"] as const)
      if (
        unusable.some(({ path }) => path[1] === "server" && path[2] === field)
      )
        return { setting: "coordination-server", field, side };
  if (unusable.length === 0) return undefined;
  const { connection } = exchangeFile;
  const fields = SFTP_FIELDS_ON_THE_PAGE.filter((field) =>
    unusable.some(({ path }) => path[1] === "server" && path[2] === field),
  );
  if (
    managedSftpRunTarget(record) !== undefined &&
    fields.length === unusable.length
  )
    return { setting: "sftp-connection", fields };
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

/** What holds `record`'s scheduled runs: {@link managedRunHold}, else an SFTP
 * server with no confirmed key. Undefined for a record with no schedule that
 * nothing else holds: its runs have a person at the page, who is asked about
 * the key first. */
export function managedScheduledRunHold(
  record: Parameters<typeof managedRunHold>[0] &
    Pick<ManagedExchangeRecord, "schedule">,
): ManagedRunHold | undefined {
  return (
    managedRunHold(record) ??
    (record.schedule !== undefined && awaitsSftpServerKey(record)
      ? { setting: "sftp-server-key" }
      : undefined)
  );
}

/** Whether `record` runs over SFTP and no key is confirmed for its server. */
export function awaitsSftpServerKey(
  record: Pick<ManagedExchangeRecord, "exchangeFile" | "sftpRelayUrl">,
): boolean {
  return (
    managedSftpRunTarget(record) !== undefined &&
    managedSftpHostKeyPins(record).length === 0
  );
}

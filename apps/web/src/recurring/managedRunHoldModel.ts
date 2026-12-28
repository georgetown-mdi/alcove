/**
 * Why a setting no run can use holds a saved exchange's runs
 * (`managedRunHold`), and where to correct it, or what else to do where this
 * app does not edit it, as the exchange's page says it.
 */

import {
  redactAndSanitizeForDisplay,
  redactPrivateKeyMaterial,
} from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import { COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  CRON_EXPORT_KEY_FILE_NAME,
  SFTP_PRIVATE_KEY_PLACEHOLDER,
} from "@psi/managed/managedCronExport";
import { RELAY_URL_FIELD_LABELS } from "@psi/transport/ownRelaySetting";

import {
  HELD_RUNS,
  relayUrlHoldMessage,
} from "./managedConnectionSettingsModel";

import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedRunHold } from "@psi/managed/managedRunHold";

const SERVER_FIELD_PROBLEMS: Record<"host" | "port" | "path", string> = {
  host:
    "its host is not a server name or IP address alone (an IPv6 address goes " +
    "in square brackets)",
  port: "its port is not from 1 to 65535",
  path:
    "its path does not start with / or holds a character a path here cannot, " +
    "such as ? or a space",
};

/** What {@link runHoldMessage} reads of the record a hold is on. */
export type HeldRecord = Pick<
  ManagedExchangeRecord,
  | "label"
  | "schedule"
  | "ownRelay"
  | "relayRegistrar"
  | "defaultRelayOn"
  | "sftpRelayUrl"
  | "workingDirectoryHandle"
>;

/** What `record` holds that its two command-line files do not, so an import of
 * them after the exchange is removed starts without it. */
function notInTheFiles(record: HeldRecord): Array<string> {
  const { ownRelay } = record;
  return [
    ...(record.label !== "" ? ["its label"] : []),
    ...(record.schedule !== undefined ? ["its schedule"] : []),
    ...(record.workingDirectoryHandle !== undefined
      ? ["its working folder"]
      : []),
    ...((ownRelay?.turn.length ?? 0) > 0 && record.relayRegistrar === undefined
      ? [`its ${RELAY_URL_FIELD_LABELS.turn}`]
      : []),
    ...((ownRelay?.stun.length ?? 0) > 0
      ? [`its ${RELAY_URL_FIELD_LABELS.stun}`]
      : []),
    ...(ownRelay?.websocket !== undefined ? ["its WebSocket relay url"] : []),
    ...(ownRelay?.provider !== undefined ? ["its Cloudflare API token"] : []),
    ...(record.defaultRelayOn === true
      ? ["its use of this site's relay server"]
      : []),
  ];
}

function correctTheFile(keyPlaceholder: boolean, record: HeldRecord): string {
  const lost = notInTheFiles(record);
  return (
    "Export it for the command line, and correct that in the alcove.yaml. " +
    (keyPlaceholder
      ? `There, also replace ${SFTP_PRIVATE_KEY_PLACEHOLDER} with @ and the ` +
        "path of a private key file, which this app does not read. "
      : "") +
    "Then remove this exchange here, and import the alcove.yaml and " +
    `${CRON_EXPORT_KEY_FILE_NAME} together. ` +
    (lost.length > 0
      ? "Those files leave out some settings, to note first and set again " +
        `after the import: ${lost.join(", ")}. `
      : "") +
    (record.sftpRelayUrl !== undefined
      ? "Runs here then sign in with a new SFTP key, which the server's " +
        "administrator adds before the next run. "
      : "") +
    "Or set up this exchange again with your partner."
  );
}

/** Why a saved exchange's runs are held and what to do about it. */
export function runHoldMessage(
  hold: ManagedRunHold,
  record: HeldRecord,
): string {
  switch (hold.setting) {
    case "coordination-server": {
      const problem = SERVER_FIELD_PROBLEMS[hold.field];
      return hold.side === "acceptor"
        ? `The coordination server in your partner's invitation cannot be used: ${problem}. ` +
            `${HELD_RUNS} until your partner invites you again and you ` +
            "accept the new invitation."
        : `The Coordination server under Connection settings cannot be used: ${problem}. ` +
            `${HELD_RUNS} until you correct it there and save.`;
    }
    case "configuration": {
      const problems = hold.settings.map(({ name, message }) =>
        redactAndSanitizeForDisplay(
          `${redactPrivateKeyMaterial(name)}: ${message}`,
          { maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH },
        ),
      );
      return (
        `${problems.join(" ")} ${HELD_RUNS} until you correct it. ` +
        correctTheFile(hold.keyPlaceholder, record)
      );
    }
    default:
      return (
        `${relayUrlHoldMessage(hold)} Exporting it for the command line ` +
        "waits for the same fix."
      );
  }
}

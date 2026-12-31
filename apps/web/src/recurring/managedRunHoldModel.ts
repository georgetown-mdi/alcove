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
import { defaultRelayBuild } from "@utils/clientConfig";
import { defaultRelayUrlsLeftOut } from "@psi/managed/managedDefaultRelayExport";
import { heldSftpFieldNames } from "@psi/managed/managedRunHoldLine";

import {
  HELD_RUNS,
  relayUrlHoldMessage,
} from "./managedConnectionSettingsModel";

import type { DefaultRelayBuild } from "@utils/clientConfig";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";
import type { ManagedRunHold } from "@psi/managed/managedRunHold";

/** The button that reads the SFTP server's key and asks about it. */
export const CHECK_SERVER_KEY_LABEL = "Check the server's key";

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
  | "defaultRelayOn"
  | "sftpRelayUrl"
  | "workingDirectoryHandle"
  | "exchangeFile"
  | "relayRegistrar"
>;

/** The urls of `record`'s own relay that its export leaves out of the file. */
function ownUrlsNotInTheFiles(
  record: HeldRecord,
  build: () => DefaultRelayBuild,
): Array<string> {
  const { connection } = record.exchangeFile;
  if (connection.channel !== "webrtc") return [];
  const { turn, websocket } = defaultRelayUrlsLeftOut(
    record,
    connection,
    build,
  );
  const { ownRelay } = record;
  return [
    ...(turn !== undefined && (ownRelay?.turn ?? []).includes(turn)
      ? ["its TURN server url for this site's relay server"]
      : []),
    ...(websocket !== undefined && ownRelay?.websocket === websocket
      ? ["its WebSocket relay url for this site's relay server"]
      : []),
  ];
}

/** What `record` holds that its two command-line files do not, so an import of
 * them after the exchange is removed starts without it. */
function notInTheFiles(
  record: HeldRecord,
  build: () => DefaultRelayBuild,
): Array<string> {
  const { ownRelay } = record;
  return [
    ...(record.label !== "" ? ["its label"] : []),
    ...(record.schedule !== undefined ? ["its schedule"] : []),
    ...(record.workingDirectoryHandle !== undefined
      ? ["its working folder"]
      : []),
    ...(ownRelay?.provider !== undefined ? ["its Cloudflare API token"] : []),
    ...ownUrlsNotInTheFiles(record, build),
    ...(record.defaultRelayOn === true
      ? ["its use of this site's relay server"]
      : []),
  ];
}

function correctTheFile(
  keyPlaceholder: boolean,
  record: HeldRecord,
  build: () => DefaultRelayBuild,
): string {
  const lost = notInTheFiles(record, build);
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
      ? "Then give your SFTP private key file or password again on its page. "
      : "") +
    "Or set up this exchange again with your partner."
  );
}

/** Why a saved exchange's runs are held and what to do about it. */
export function runHoldMessage(
  hold: ManagedRunHold,
  record: HeldRecord,
  build: () => DefaultRelayBuild = defaultRelayBuild,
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
    case "sftp-connection":
      return (
        `Under Connection settings, ${heldSftpFieldNames(hold.fields)} ` +
        `cannot be used. ${HELD_RUNS} until you correct it there and save.`
      );
    case "sftp-server-key":
      return (
        "No key is confirmed for this exchange's SFTP server, so scheduled " +
        "runs do not connect to it. Under Connection settings on this page, " +
        `choose ${CHECK_SERVER_KEY_LABEL}, and trust the key if it matches ` +
        "the one the server's administrator gives you."
      );
    case "configuration": {
      const problems = hold.settings.map(({ name, message }) =>
        redactAndSanitizeForDisplay(
          `${redactPrivateKeyMaterial(name)}: ${message}`,
          { maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH },
        ),
      );
      return (
        `${problems.join(" ")} ${HELD_RUNS} until you correct it. ` +
        correctTheFile(hold.keyPlaceholder, record, build)
      );
    }
    default:
      return (
        `${relayUrlHoldMessage(hold)} Exporting it for the command line ` +
        "waits for the same fix."
      );
  }
}

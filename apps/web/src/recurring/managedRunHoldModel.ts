/**
 * What a saved exchange's page and its row in the list say while a setting no
 * run can use holds its runs (`managedRunHold`): the setting, and where to
 * correct it, or what else to do where this app does not edit it.
 */

import {
  COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";

import { SFTP_PRIVATE_KEY_PLACEHOLDER } from "@psi/managed/managedCronExport";

import {
  HELD_RUNS,
  RELAY_URL_FIELD_LABELS,
  relayUrlHoldMessage,
} from "./managedConnectionSettingsModel";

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

function correctTheFile(keyPlaceholder: boolean): string {
  return (
    "Export it for the command line, and correct that in the alcove.yaml. " +
    (keyPlaceholder
      ? `There, also replace ${SFTP_PRIVATE_KEY_PLACEHOLDER} with @ and the ` +
        "path of a private key file, which this app does not read. "
      : "") +
    "Then remove this exchange here, and import the alcove.yaml and " +
    ".alcove.key together. Or set up this exchange again with your partner."
  );
}

/** The title of the notice a saved exchange shows while its runs are held. */
export function runHoldTitle(hold: ManagedRunHold): string {
  return hold.setting === "coordination-server" ||
    hold.setting === "configuration"
    ? "Runs are held until a setting is corrected"
    : "Runs are held until a relay url is fixed";
}

/** Why a saved exchange's runs are held and what to do about it. */
export function runHoldMessage(hold: ManagedRunHold): string {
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
        sanitizeForDisplay(`${name}: ${message}`, {
          maxLength: COMPOSED_MESSAGE_MAX_DISPLAY_LENGTH,
        }),
      );
      return (
        `${problems.join(" ")} ${HELD_RUNS} until you correct it. ` +
        correctTheFile(hold.keyPlaceholder)
      );
    }
    default:
      return (
        `${relayUrlHoldMessage(hold)} Exporting it for the command line ` +
        "waits for the same fix."
      );
  }
}

const ON_ITS_PAGE = "under Connection settings on the exchange's page";
const NEW_INVITATION = "Ask your partner for a new invitation, and accept it.";

/** The one line the exchange's row in the list says for {@link hold}. */
export function runHoldRowLine(hold: ManagedRunHold): string {
  const held = (setting: string, fix: string) =>
    `Runs are held: ${setting} cannot be used. ${fix}`;
  switch (hold.setting) {
    case "own-relay":
      return held(
        `a url in ${RELAY_URL_FIELD_LABELS[hold.kind]}`,
        `Correct it ${ON_ITS_PAGE}.`,
      );
    case "exchange-file":
      return held(
        `the ${hold.kind.toUpperCase()} server list this exchange was set up with`,
        "Set up this exchange again.",
      );
    case "invitation-relay":
      return held(
        `the ${hold.kind.toUpperCase()} server list in your partner's invitation`,
        NEW_INVITATION,
      );
    case "coordination-server":
      return hold.side === "acceptor"
        ? held(
            "the coordination server in your partner's invitation",
            NEW_INVITATION,
          )
        : held("the coordination server", `Correct it ${ON_ITS_PAGE}.`);
    case "configuration":
      return held(
        hold.settings
          .map(({ name }) => sanitizeForDisplay(name))
          .join(", and "),
        "Open the exchange to see how to correct it.",
      );
  }
}

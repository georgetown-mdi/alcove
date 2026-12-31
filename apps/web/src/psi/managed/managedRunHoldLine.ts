/**
 * What a hold on a saved exchange's runs ({@link managedRunHold}) is called,
 * and the one line naming its setting and the step, shared by the exchange's
 * page, its row in the list and the between-visit notification.
 */

import { redactAndSanitizeForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";

import { RELAY_URL_FIELD_LABELS } from "../transport/ownRelaySetting";

import type { HeldSftpField, ManagedRunHold } from "./managedRunHold";

/** The title of what a saved exchange shows, or notifies, while its runs are
 * held. */
export function runHoldTitle(hold: ManagedRunHold): string {
  if (hold.setting === "sftp-server-key")
    return "Scheduled runs are held until you confirm the SFTP server's key";
  return hold.setting === "coordination-server" ||
    hold.setting === "sftp-connection" ||
    hold.setting === "configuration"
    ? "Runs are held until a setting is corrected"
    : "Runs are held until a relay url is fixed";
}

const ON_ITS_PAGE = "under Connection settings on the exchange's page";
const NEW_INVITATION = "Ask your partner for a new invitation, and accept it.";

const HELD_SFTP_FIELD_NAMES: Readonly<Record<HeldSftpField, string>> = {
  host: "the SFTP server address",
  path: "the SFTP folder",
  inboundPath: "the SFTP folder your partner writes to",
  outboundPath: "the SFTP folder you write to",
  username: "the SFTP username",
};

/** The SFTP settings `fields`, as a sentence names them. */
export function heldSftpFieldNames(
  fields: ReadonlyArray<HeldSftpField>,
): string {
  return fields.map((field) => HELD_SFTP_FIELD_NAMES[field]).join(", and ");
}

/** The one line the exchange's row in the list and its notification say for
 * {@link hold}. */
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
    case "sftp-connection":
      return held(
        heldSftpFieldNames(hold.fields),
        `Correct it ${ON_ITS_PAGE}.`,
      );
    case "sftp-server-key":
      return (
        "Scheduled runs are held: no key is confirmed for the SFTP server. " +
        `Confirm it ${ON_ITS_PAGE}.`
      );
    case "configuration":
      return held(
        [
          ...new Set(
            hold.settings.map(({ name }) => redactAndSanitizeForDisplay(name)),
          ),
        ].join(", and "),
        "Open the exchange to see how to correct it.",
      );
  }
}

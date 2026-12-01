import { sanitizeForDisplay } from "@alcove/core";

import {
  COORDINATION_SERVER_CHANGED_REFUSAL,
  WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL,
  WORKING_FOLDER_CONSOLE_EXCHANGE_REFUSAL,
  WORKING_FOLDER_UNWRITABLE_REFUSAL,
} from "@jobContract/jobCreateRefusal";

import { SIGNALING_SERVER_CHANGED_ALERT } from "./signalingServerModel";

import type { ConsoleInvitationRefusal } from "@psi/jobClient/consoleInvitationClient";

/** The alert the create step shows for a mint that failed past its own
 * checks, and for any answer it cannot read. */
export const INVITATION_CREATION_FAILED_ALERT = {
  title: "Could not create the invitation",
  message:
    "Something went wrong while creating the invitation. Your terms are unchanged - try again.",
};

/**
 * The alert for a console invitation the server did not mint. The CLI's own
 * message is escaped here, its one sink, and every alert ends with what the
 * operator does on these steps: an option the message names is one the
 * console set from them.
 */
export function consoleInvitationMintAlert(refusal: ConsoleInvitationRefusal): {
  title: string;
  message: string;
} {
  switch (refusal.kind) {
    case "cli-refused":
      return {
        title: "The invitation was not created",
        message:
          "The console runs alcove invite to create the invitation, and it " +
          "stopped. Nothing was left in your working folder." +
          (refusal.cliMessage === null
            ? " It gave no reason."
            : ` Its message - ${sanitizeForDisplay(refusal.cliMessage)}`) +
          " Any option it names is one the console sets from these steps: " +
          "check the terms, the columns and your input file, then create " +
          "the invitation again.",
      };
    case "busy":
      return {
        title: "The console is busy",
        message:
          "The console is running an exchange or creating another " +
          "invitation, so no invitation was created. Let it finish, or " +
          "discard the exchange from the recovery panel, then create the " +
          "invitation again.",
      };
    case "console-state":
      switch (refusal.reason) {
        case WORKING_FOLDER_CONFIGURATION_PRESENT_REFUSAL:
          return {
            title: "Your working folder already holds an exchange",
            message:
              "Your working folder already holds an alcove.yaml or " +
              ".alcove.key, so no invitation was created. Move them out of " +
              "the folder, then create the invitation again.",
          };
        case WORKING_FOLDER_CONSOLE_EXCHANGE_REFUSAL:
          return {
            title: "Your working folder already holds an exchange",
            message:
              "Your working folder holds the alcove.yaml and .alcove.key of " +
              "an exchange this console ran, which recorded it in them, so " +
              "no invitation was created. Move them out of the folder, then " +
              "create the invitation again.",
          };
        case WORKING_FOLDER_UNWRITABLE_REFUSAL:
          return {
            title: "The console could not write to your working folder",
            message:
              "The console could not write alcove.yaml into the working " +
              "folder. Check that the folder is mounted writable, then " +
              "create the invitation again.",
          };
        case COORDINATION_SERVER_CHANGED_REFUSAL:
          return SIGNALING_SERVER_CHANGED_ALERT;
        default:
          return INVITATION_CREATION_FAILED_ALERT;
      }
    case "failed":
      return INVITATION_CREATION_FAILED_ALERT;
  }
}

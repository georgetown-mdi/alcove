/**
 * What a saved exchange says after a run whose networks let no direct
 * connection open: on the run's own screen, at a later visit, in the list and
 * the run history, and in the between-visit notification. The one-shot
 * exchange's steps (`exchange/webFailureRemedy.ts`) name the same settings
 * from {@link RELAY_FIXES}.
 */

import { SET_RELAY_LABEL, WEBSOCKET_RELAY_URL_LABEL } from "./ownRelaySetting";
import { DEFAULT_RELAY_SWITCH_LABEL } from "./defaultRelaySwitch";

import type { NoDirectConnectionRelay } from "@alcove/failure-causes/failureCause";

/** The title over a run whose two parties were both online and whose networks
 * let no direct connection open; shared by the web app's runs and the
 * console. */
export const NO_DIRECT_CONNECTION_TITLE =
  "Your networks did not allow a direct connection";

/** What is said of a run that did not connect for a cause this browser cannot
 * name, with the build's relay server left off. */
export const DIRECT_CONNECTION_MAY_BE_BLOCKED =
  "A network may have blocked a direct connection.";

/** What an exchange's own relay needs before its next run: `site-relay-off`
 * where the build offers its relay server and the run left it off, which
 * comes before the cause's own account of the run's relays. */
export type RelayFix = NoDirectConnectionRelay | "site-relay-off";

/** The {@link RelayFix} of a run that had `relay`, `siteRelayOff` where the
 * build offers its relay server and the run left it off. */
export function relayFix(
  relay: NoDirectConnectionRelay,
  siteRelayOff: boolean,
): RelayFix {
  return siteRelayOff ? "site-relay-off" : relay;
}

/** What each {@link RelayFix} takes on the page that holds the exchange's
 * Connection settings. */
export const RELAY_FIXES: Readonly<Record<RelayFix, string>> = {
  "site-relay-off": `turn on "${DEFAULT_RELAY_SWITCH_LABEL}" under Connection settings`,
  none: `choose "${SET_RELAY_LABEL}" under Connection settings`,
  turn: "check your relay's address under Connection settings or set another",
  websocket:
    `check the ${WEBSOCKET_RELAY_URL_LABEL} under Connection settings or add ` +
    "a TURN server",
  "left-out": "add your relay's host to Allowed relays",
};

const saveStep = (fix: RelayFix): string =>
  fix === "left-out" ? "save it" : "choose Save connection settings";

/** The step on a saved exchange's page. Each side of a saved exchange keeps
 * its relay from run to run, so neither waits for the other's. */
export function savedRelayStep(fix: RelayFix): string {
  return (
    `On this exchange's page, ${RELAY_FIXES[fix]}, ${saveStep(fix)}, then ` +
    "choose Run exchange when your partner runs theirs. If that does not " +
    "connect you, ask them to turn on a relay too."
  );
}

/** {@link savedRelayStep} for the notification of a scheduled run, whose
 * reader is not in the app. */
export function savedRelayNotificationStep(fix: RelayFix): string {
  return (
    `Open this app and, on the exchange's page, ${RELAY_FIXES[fix]}, then ` +
    `${saveStep(fix)}. Later scheduled runs use it. If they do not connect ` +
    "either, ask your partner to turn on a relay too."
  );
}

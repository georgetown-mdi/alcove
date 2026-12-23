// The sentence a timed-out wait appends to say how to lengthen it: the
// --inactivity-timeout flag for the next run, or the configuration key it
// overrides.

import { INACTIVITY_TIMEOUT_KEY } from "@alcove/core";
import type { InactivityLimitSource } from "@alcove/core";

/** The flag that sets {@link INACTIVITY_TIMEOUT_KEY} for one run. */
export const INACTIVITY_TIMEOUT_FLAG = "--inactivity-timeout";

/**
 * What to raise for a slow partner. A message whose limit clause already names
 * the setting gets "that limit", so the setting is named once per message.
 */
export const raiseInactivityLimit = (limitNamed: boolean): string =>
  `run again with a longer ${INACTIVITY_TIMEOUT_FLAG}, or raise ` +
  `${limitNamed ? "that limit" : INACTIVITY_TIMEOUT_KEY} under ` +
  "connection.options in the configuration";

/**
 * What to do for a slow partner, by where the message says its limit came
 * from. A set value replaces a wait set from the record counts, so a shorter
 * one would shorten it.
 */
export const lengthenInactivityWait = (limit: InactivityLimitSource): string =>
  limit === "record counts"
    ? `run again with an ${INACTIVITY_TIMEOUT_FLAG} longer than that wait, ` +
      `or set ${INACTIVITY_TIMEOUT_KEY} to a longer wait under ` +
      "connection.options in the configuration"
    : raiseInactivityLimit(limit === "setting");

/**
 * Appended to a failure where a present partner, or the server between the
 * parties, stopped answering within the time the connection allows.
 */
export const inactivityTimeoutGuidance = (
  limit: InactivityLimitSource,
): string =>
  "If the partner or server is only slow, " + lengthenInactivityWait(limit);

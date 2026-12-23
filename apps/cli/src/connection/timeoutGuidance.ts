// The sentence a timed-out wait appends to say how to lengthen it: the
// --inactivity-timeout flag for the next run, or the configuration key it
// overrides.

import { INACTIVITY_TIMEOUT_KEY } from "@alcove/connection-settings/connection";
import type { InactivityLimitSource } from "@alcove/core/connection/messageConnection";

/** The flag that sets {@link INACTIVITY_TIMEOUT_KEY} for one run. */
export const INACTIVITY_TIMEOUT_FLAG = "--inactivity-timeout";

// Said where a file-sync run that sets no limit is advised to set one: a set
// value also replaces the wait matching sets from the record counts.
const REPLACES_LONGER_WAIT =
  "; a value set either way also replaces the longer wait during matching, " +
  "so set it at least that long";

/**
 * What to raise for a slow partner. A message whose limit clause already names
 * the setting gets "that limit", so the setting is named once per message.
 * `fileSyncAtDefault` says the run is over sftp or filedrop and sets no limit.
 */
export const raiseInactivityLimit = (
  limitNamed: boolean,
  fileSyncAtDefault = false,
): string =>
  `run again with a longer ${INACTIVITY_TIMEOUT_FLAG}, or raise ` +
  `${limitNamed ? "that limit" : INACTIVITY_TIMEOUT_KEY} under ` +
  "connection.options in the configuration" +
  (fileSyncAtDefault ? REPLACES_LONGER_WAIT : "");

/**
 * What to do for a slow partner, by where the message says its limit came
 * from. A set value replaces a wait set from the record counts, so a shorter
 * one would shorten it. `setInConfiguration` says the run is over sftp or
 * filedrop and its limit is the configuration's own, not the flag's: where
 * that limit ended a longer wait, removing the line gives the longer one.
 */
export const lengthenInactivityWait = (
  limit: InactivityLimitSource,
  fileSyncAtDefault = false,
  setInConfiguration = false,
): string => {
  if (limit === "record counts")
    return (
      `run again with an ${INACTIVITY_TIMEOUT_FLAG} longer than that wait, ` +
      `or set ${INACTIVITY_TIMEOUT_KEY} to a longer wait under ` +
      "connection.options in the configuration"
    );
  if (limit === "setting under record counts" && setInConfiguration)
    return `remove ${INACTIVITY_TIMEOUT_KEY} under connection.options in the configuration, or raise it`;
  return raiseInactivityLimit(limit !== "unnamed", fileSyncAtDefault);
};

/**
 * Appended to a failure where a present partner, or the server between the
 * parties, stopped answering within the time the connection allows.
 */
export const inactivityTimeoutGuidance = (
  limit: InactivityLimitSource,
  fileSyncAtDefault = false,
  setInConfiguration = false,
): string =>
  "If the partner or server is only slow, " +
  lengthenInactivityWait(limit, fileSyncAtDefault, setInConfiguration);

// The step that lengthens a wait that ran out: the --inactivity-timeout flag
// for the next run, or the configuration key it overrides.

import { INACTIVITY_TIMEOUT_KEY } from "@alcove/connection-settings/connection";
import type { InactivityLimit } from "@alcove/failure-causes/failureCause";

/** The flag that sets {@link INACTIVITY_TIMEOUT_KEY} for one run. */
export const INACTIVITY_TIMEOUT_FLAG = "--inactivity-timeout";

// Said where a file-sync run that sets no limit is advised to set one: a set
// value also replaces the wait matching sets from the record counts.
const REPLACES_LONGER_WAIT =
  "; a value set either way also replaces the longer wait during matching, " +
  "so set it at least that long";

/** What a step that lengthens an inactivity wait needs to know of the run. */
export interface InactivityLimitRun {
  /** The run is over sftp or filedrop. */
  readonly fileSync: boolean;
  /** The run sets no inactivity limit. */
  readonly atDefault: boolean;
  /** The run's limit is its configuration's own, not the flag's. */
  readonly setInConfiguration: boolean;
}

/**
 * What to raise for a slow partner. `fileSyncAtDefault` says the run is over
 * sftp or filedrop and sets no limit.
 */
export const raiseInactivityLimit = (fileSyncAtDefault = false): string =>
  `run again with a longer ${INACTIVITY_TIMEOUT_FLAG}, or raise ` +
  `${INACTIVITY_TIMEOUT_KEY} under ` +
  "connection.options in the configuration" +
  (fileSyncAtDefault ? REPLACES_LONGER_WAIT : "");

/**
 * What to do for a slow partner, by where the limit came from. A set value
 * replaces a wait set from the record counts, so a shorter one would shorten
 * it. Where a file-sync configuration's own limit ended a longer wait,
 * removing the line gives the longer one.
 */
export const lengthenInactivityWait = (
  limit: InactivityLimit,
  { fileSync, atDefault, setInConfiguration }: InactivityLimitRun,
): string => {
  if (limit === "record-counts")
    return (
      `run again with an ${INACTIVITY_TIMEOUT_FLAG} longer than that wait, ` +
      `or set ${INACTIVITY_TIMEOUT_KEY} to a longer wait under ` +
      "connection.options in the configuration"
    );
  if (limit === "setting-under-record-counts" && fileSync && setInConfiguration)
    return `remove ${INACTIVITY_TIMEOUT_KEY} under connection.options in the configuration, or raise it`;
  return raiseInactivityLimit(fileSync && atDefault);
};

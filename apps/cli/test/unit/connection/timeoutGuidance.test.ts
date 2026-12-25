import { expect, test } from "vitest";
import type { Arguments } from "yargs";

import { applyConnectionOverrides } from "../../../src/config";
import {
  INACTIVITY_TIMEOUT_FLAG,
  lengthenInactivityWait,
} from "../../../src/connection/timeoutGuidance";
import {
  connectionOverridesFrom,
  parseCommonBootstrapArgs,
} from "../../../src/optionDefinitions";

const AT_DEFAULT = {
  fileSync: true,
  atDefault: true,
  setInConfiguration: false,
} as const;
const SET_BY_FLAG = { ...AT_DEFAULT, atDefault: false } as const;
const SET_IN_CONFIGURATION = {
  ...SET_BY_FLAG,
  setInConfiguration: true,
} as const;
const RAISE =
  "run again with a longer --inactivity-timeout, or raise " +
  "inactivity_timeout_ms under connection.options in the configuration";

test("a file-sync run at the default is told a set value replaces the longer wait", () => {
  expect(lengthenInactivityWait("setting", AT_DEFAULT)).toBe(
    `${RAISE}; a value set either way also replaces the longer wait during ` +
      "matching, so set it at least that long",
  );
  expect(lengthenInactivityWait("setting", SET_BY_FLAG)).toBe(RAISE);
  // A webrtc run's wait is not set from the record counts.
  expect(
    lengthenInactivityWait("setting", { ...AT_DEFAULT, fileSync: false }),
  ).toBe(RAISE);
});

test("for a wait set from the record counts, the step asks for a value longer than it", () => {
  expect(lengthenInactivityWait("record-counts", AT_DEFAULT)).toBe(
    "run again with an --inactivity-timeout longer than that wait, or set " +
      "inactivity_timeout_ms to a longer wait under connection.options in " +
      "the configuration",
  );
});

test("a limit the configuration sets under the record counts' wait is to be removed or raised", () => {
  const limit = "setting-under-record-counts";
  expect(lengthenInactivityWait(limit, SET_IN_CONFIGURATION)).toBe(
    "remove inactivity_timeout_ms under connection.options in the " +
      "configuration, or raise it",
  );
  // The flag's limit, and any limit on webrtc.
  expect(lengthenInactivityWait(limit, SET_BY_FLAG)).toBe(RAISE);
  expect(
    lengthenInactivityWait(limit, { ...SET_IN_CONFIGURATION, fileSync: false }),
  ).toBe(RAISE);
  // Removing the line would lengthen no other wait.
  expect(lengthenInactivityWait("setting", SET_IN_CONFIGURATION)).toBe(RAISE);
});

test("the flag the step names is the one that sets the setting", () => {
  const parsed = parseCommonBootstrapArgs({
    _: [],
    $0: "alcove",
    [INACTIVITY_TIMEOUT_FLAG.replace(/^--/, "")]: "90s",
  } as unknown as Arguments);
  expect(
    applyConnectionOverrides(
      { channel: "filedrop", path: "/mnt/share/drop" },
      connectionOverridesFrom(parsed),
    ).options?.inactivityTimeoutMs,
  ).toBe(90_000);
});

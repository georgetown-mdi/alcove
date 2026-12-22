import { describe, expect, test } from "vitest";

import {
  selectExchangeDriver,
  sftpConnectionAvailability,
} from "@psi/exchangeDriverSelection";

import type { DeploymentProfile } from "@utils/clientConfig";
import type { ExchangeDriverSelection } from "@psi/exchangeDriverSelection";
import type { Transport } from "@psi/transportChooser";

const PROFILES: ReadonlyArray<DeploymentProfile> = ["hosted", "console"];
const CHANNELS: ReadonlyArray<Transport> = [
  "browser",
  "sftp",
  "filedrop",
  "webrtc",
];
const SAVE_FILE_PREFERRED: ReadonlyArray<boolean> = [false, true];

// Every (channel x profile x save-a-file preference) cell, asserting the fixed
// scope-decision table:
//   browser  (any profile)                   -> browser
//   filedrop + console                       -> server-job
//   filedrop + hosted                        -> save-file
//   sftp     + console (any preference)      -> server-job
//   sftp     + hosted  + no preference       -> browser
//   sftp     + hosted  + preference          -> save-file
//   webrtc   + console                       -> server-job
//   webrtc   + hosted  (never offered)       -> browser
const EXPECTED: Record<
  Transport,
  Record<
    DeploymentProfile,
    Record<"true" | "false", ExchangeDriverSelection["kind"]>
  >
> = {
  browser: {
    hosted: { false: "browser", true: "browser" },
    console: { false: "browser", true: "browser" },
  },
  filedrop: {
    hosted: { false: "save-file", true: "save-file" },
    console: { false: "server-job", true: "server-job" },
  },
  sftp: {
    hosted: { false: "browser", true: "save-file" },
    console: { false: "server-job", true: "server-job" },
  },
  webrtc: {
    hosted: { false: "browser", true: "browser" },
    console: { false: "server-job", true: "server-job" },
  },
};

describe("selectExchangeDriver", () => {
  for (const channel of CHANNELS) {
    for (const profile of PROFILES) {
      for (const preferred of SAVE_FILE_PREFERRED) {
        const expected = EXPECTED[channel][profile][`${preferred}`];
        test(`${channel} on a ${profile} build (save-a-file ${preferred ? "preferred" : "not preferred"}) selects ${expected}`, () => {
          expect(selectExchangeDriver(channel, profile, preferred).kind).toBe(
            expected,
          );
        });
      }
    }
  }

  test("the console offers no save-a-file mode for any channel", () => {
    for (const channel of CHANNELS)
      for (const preferred of SAVE_FILE_PREFERRED)
        expect(
          selectExchangeDriver(channel, "console", preferred).kind,
        ).not.toBe("save-file");
  });
});

describe("sftpConnectionAvailability", () => {
  test("hosted runs sftp in this tab", () => {
    expect(sftpConnectionAvailability("hosted", false)).toBe("inBrowser");
    expect(sftpConnectionAvailability("hosted", true)).toBe("inBrowser");
  });

  test("console runs here when configured, else needs authoring", () => {
    expect(sftpConnectionAvailability("console", true)).toBe("runHere");
    expect(sftpConnectionAvailability("console", false)).toBe(
      "authoringRequired",
    );
  });
});

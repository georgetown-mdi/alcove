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
const SFTP_CONFIGURED: ReadonlyArray<boolean> = [false, true];

// Every (channel x profile x sftp-configured) cell, asserting the fixed
// scope-decision table (with no save-a-file preference):
//   browser  (any profile, any sftp)         -> browser
//   filedrop + console (any sftp)            -> server-job
//   filedrop + hosted  (any sftp)            -> save-file
//   sftp     + console + server configured   -> server-job
//   sftp     + console + none configured     -> server-job (runs here once authored)
//   sftp     + hosted  (any sftp)            -> browser
//   webrtc   + console (any sftp)            -> server-job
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
    hosted: { false: "browser", true: "browser" },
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
      for (const configured of SFTP_CONFIGURED) {
        const expected = EXPECTED[channel][profile][`${configured}`];
        test(`${channel} on a ${profile} build (sftp ${configured ? "configured" : "absent"}) selects ${expected}`, () => {
          expect(selectExchangeDriver(channel, profile, configured).kind).toBe(
            expected,
          );
        });
      }
    }
  }

  test("the save-a-file preference flips unconfigured console sftp", () => {
    // Only when the operator explicitly chooses to save a file for their own
    // command-line tool does an unconfigured console sftp route to save-file.
    expect(selectExchangeDriver("sftp", "console", false, true).kind).toBe(
      "save-file",
    );
    // A configured connection ignores the preference -- it runs here.
    expect(selectExchangeDriver("sftp", "console", true, true).kind).toBe(
      "server-job",
    );
  });

  test("sftp on a hosted build saves a file only when the operator prefers it", () => {
    for (const configured of SFTP_CONFIGURED)
      for (const preferred of [false, true])
        expect(
          selectExchangeDriver("sftp", "hosted", configured, preferred).kind,
        ).toBe(preferred ? "save-file" : "browser");
  });

  test("the sftp-configured flag never changes a non-sftp routing", () => {
    for (const channel of ["browser", "filedrop", "webrtc"] as const)
      for (const profile of PROFILES)
        expect(selectExchangeDriver(channel, profile, true).kind).toBe(
          selectExchangeDriver(channel, profile, false).kind,
        );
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

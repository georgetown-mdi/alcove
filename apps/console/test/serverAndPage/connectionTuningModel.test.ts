import { describe, expect, test } from "vitest";

import { parse as parseYaml } from "yaml";

import {
  CONNECTION_PER_POLL_SHORT_INTERVAL_WARN_MS,
  DEFAULT_MAX_RECONNECT_ATTEMPTS,
  DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
  DEFAULT_WEBRTC_PEER_TIMEOUT_MS,
  LOW_POLLING_FREQUENCY_WARN_MS,
  MAX_RECONNECT_ATTEMPTS,
  MAX_TIMEOUT_SECONDS,
} from "@alcove/connection-settings/connection";
import {
  DEFAULT_FILEDROP_POLLING_FREQUENCY_MS,
  DEFAULT_PEER_TIMEOUT_MS,
  DEFAULT_SFTP_POLLING_FREQUENCY_MS,
} from "@alcove/connection-settings/waitDefaults";
import { MAX_TIMER_MS } from "@alcove/connection-settings/promise";

import {
  CONFIG_EXCHANGE_FILES,
  EXCHANGE_FILES_DEFAULT,
  ZERO_SETUP_EXCHANGE_FILES,
  exchangeFilesOptions,
} from "@console/exchangeFilesModel";
import {
  CONNECTION_PER_POLL_SHORT_INTERVAL_ADVISORY,
  CONNECTION_TUNING_DEFAULT,
  DURATION_FIELD_UNITS,
  FILEDROP_CONNECTION_TUNING,
  LOW_POLL_INTERVAL_ADVISORY,
  SFTP_CONNECTION_TUNING,
  TIMEOUT_FIELD_ROWS,
  WEBRTC_CONNECTION_TUNING,
  connectionTuningAdvisories,
  connectionTuningOptions,
  connectionTuningProblems,
  connectionTuningSummary,
  defaultPlaceholder,
  durationFieldForMs,
  durationUnitChoices,
  ignoreFilesOlderThanDefaultMs,
  inactivityTimeoutDescription,
  peerTimeoutDefaultMs,
  pollIntervalDefaultMs,
  timeoutFieldPlaceholder,
  withConnectionTuning,
} from "@console/connectionTuningModel";
import { zeroSetupOptionsArgv } from "@jobs/intentArgv";

import {
  composeConfigDocument,
  composeSftpConfigDocument,
} from "@jobs/intentConfig";

import {
  testSftpServerEntry,
  validIntent,
  validSftpIntent,
} from "../utils/jobFixtures";

import type { ConnectionTuningDraft } from "@console/connectionTuningModel";
import type { ExchangeFilesDraft } from "@console/exchangeFilesModel";

const draft = (
  overrides: Partial<ConnectionTuningDraft> = {},
): ConnectionTuningDraft => ({ ...CONNECTION_TUNING_DEFAULT, ...overrides });

/** The `connection.options` block a draft composes into a filedrop config, the
 * document a console invitation run actually loads. */
const composedOptions = (
  authored: ConnectionTuningDraft,
): Record<string, unknown> => {
  const options = connectionTuningOptions(authored, FILEDROP_CONNECTION_TUNING);
  const doc = parseYaml(
    composeConfigDocument(
      validIntent(options !== undefined ? { options } : {}),
      "/srv/jobs/x/exchange",
    ),
  ) as { connection: { options?: Record<string, unknown> } };
  return doc.connection.options ?? {};
};

describe("the authored draft becomes an option block", () => {
  test("an untouched draft has no options and no problems", () => {
    expect(connectionTuningOptions(CONNECTION_TUNING_DEFAULT)).toBeUndefined();
    expect(connectionTuningProblems(CONNECTION_TUNING_DEFAULT)).toEqual([]);
    expect(connectionTuningAdvisories(CONNECTION_TUNING_DEFAULT)).toEqual([]);
  });

  // A console run an operator never opened this card on composes exactly the
  // config it composed before the card existed.
  test("an untouched form composes no options block at all", () => {
    const doc = parseYaml(
      composeConfigDocument(validIntent(), "/srv/jobs/x/exchange"),
    ) as { connection: { options?: Record<string, unknown> } };
    expect(doc.connection.options).toBeUndefined();
    expect(composedOptions(CONNECTION_TUNING_DEFAULT)).toEqual({});
  });

  test.each([
    ["ms", "250", 250],
    ["s", "30", 30_000],
    ["m", "2", 120_000],
  ] as const)(
    "a check interval in %s converts to milliseconds",
    (unit, magnitude, expected) => {
      expect(
        connectionTuningOptions(draft({ pollInterval: { magnitude, unit } }))
          ?.pollIntervalMs,
      ).toBe(expected);
    },
  );

  test.each([
    ["s", "45", 45_000],
    ["m", "30", 1_800_000],
    ["h", "2", 7_200_000],
  ] as const)(
    "a partner wait in %s converts to milliseconds",
    (unit, magnitude, expected) => {
      expect(
        connectionTuningOptions(draft({ peerTimeout: { magnitude, unit } }))
          ?.peerTimeoutMs,
      ).toBe(expected);
    },
  );

  test("a padded magnitude is trimmed, and a blank one is unset", () => {
    expect(
      connectionTuningOptions(
        draft({ serverConnectTimeout: { magnitude: "  45  ", unit: "s" } }),
      ),
    ).toEqual({ serverConnectTimeoutMs: 45_000 });
    expect(
      connectionTuningOptions(
        draft({ serverConnectTimeout: { magnitude: "   ", unit: "s" } }),
      ),
    ).toBeUndefined();
  });

  test("a zero retry budget is stated, not treated as unset", () => {
    expect(
      connectionTuningOptions(draft({ maxReconnectAttempts: "0" })),
    ).toEqual({ maxReconnectAttempts: 0 });
  });

  test("the SFTP session mode is emitted only when the flow can hold it", () => {
    const authored = draft({ connectionPerPoll: true });
    expect(connectionTuningOptions(authored, SFTP_CONNECTION_TUNING)).toEqual({
      connectionPerPoll: true,
    });
    // A shared-directory client holds no session, and the intent's filedrop arm
    // refuses the field, so the card never puts it on an intent that would fail.
    expect(
      connectionTuningOptions(authored, FILEDROP_CONNECTION_TUNING),
    ).toBeUndefined();
  });
});

describe("the silence wait", () => {
  const quiet = draft({ inactivityTimeout: { magnitude: "90", unit: "m" } });

  test("is emitted, counted and checked on every channel's flow", () => {
    for (const capabilities of [
      SFTP_CONNECTION_TUNING,
      FILEDROP_CONNECTION_TUNING,
      WEBRTC_CONNECTION_TUNING,
    ]) {
      expect(connectionTuningOptions(quiet, capabilities)).toEqual({
        inactivityTimeoutMs: 5_400_000,
      });
      expect(connectionTuningSummary(quiet, capabilities)).toBe("Tuned");
      expect(
        connectionTuningProblems(
          draft({ inactivityTimeout: { magnitude: "x", unit: "m" } }),
          capabilities,
        ),
      ).toHaveLength(1);
    }
  });

  test("reaches a quick exchange's command line as --inactivity-timeout", () => {
    for (const capabilities of [
      SFTP_CONNECTION_TUNING,
      FILEDROP_CONNECTION_TUNING,
    ])
      expect(
        zeroSetupOptionsArgv(connectionTuningOptions(quiet, capabilities)),
      ).toEqual(["--inactivity-timeout=5400s"]);
  });

  test("is held to the same shape and seven-day ceiling as the partner wait", () => {
    expect(
      connectionTuningProblems(
        draft({ inactivityTimeout: { magnitude: "0", unit: "m" } }),
      ),
    ).toHaveLength(1);
    expect(
      connectionTuningProblems(
        draft({
          inactivityTimeout: {
            magnitude: String(MAX_TIMEOUT_SECONDS / 3600 + 1),
            unit: "h",
          },
        }),
      ),
    ).toHaveLength(1);
    expect(
      connectionTuningProblems(
        draft({
          inactivityTimeout: {
            magnitude: String(MAX_TIMEOUT_SECONDS / 3600),
            unit: "h",
          },
        }),
      ),
    ).toEqual([]);
  });
});

describe("the ignore-files-older-than age", () => {
  const threeHours = draft({
    ignoreFilesOlderThan: { magnitude: "3", unit: "h" },
  });
  const never = draft({ ignoreFilesOlderThanInfinite: true });

  test("is emitted, counted and checked on the folder channels only", () => {
    for (const capabilities of [
      SFTP_CONNECTION_TUNING,
      FILEDROP_CONNECTION_TUNING,
    ]) {
      expect(connectionTuningOptions(threeHours, capabilities)).toEqual({
        ignoreFilesOlderThanMs: 10_800_000,
      });
      expect(connectionTuningOptions(never, capabilities)).toEqual({
        ignoreFilesOlderThanMs: "infinite",
      });
      expect(connectionTuningSummary(never, capabilities)).toBe("Tuned");
    }
    expect(
      connectionTuningOptions(threeHours, WEBRTC_CONNECTION_TUNING),
    ).toBeUndefined();
    expect(connectionTuningSummary(never, WEBRTC_CONNECTION_TUNING)).toBe(
      "Default",
    );
    expect(
      connectionTuningProblems(
        draft({ ignoreFilesOlderThan: { magnitude: "x", unit: "m" } }),
        WEBRTC_CONNECTION_TUNING,
      ),
    ).toEqual([]);
  });

  test("offers no zero, and holds to the seven-day ceiling", () => {
    expect(
      connectionTuningProblems(
        draft({ ignoreFilesOlderThan: { magnitude: "0", unit: "m" } }),
      ),
    ).toHaveLength(1);
    expect(
      connectionTuningProblems(
        draft({
          ignoreFilesOlderThan: {
            magnitude: String(MAX_TIMEOUT_SECONDS / 3600 + 1),
            unit: "h",
          },
        }),
      ),
    ).toHaveLength(1);
    expect(
      connectionTuningProblems(
        draft({
          ignoreFilesOlderThan: { magnitude: "0", unit: "m" },
          ignoreFilesOlderThanInfinite: true,
        }),
      ),
    ).toEqual([]);
  });

  test("reaches the config and a quick exchange's command line", () => {
    expect(composedOptions(threeHours)).toMatchObject({
      ignore_files_older_than_ms: 10_800_000,
    });
    expect(composedOptions(never)).toMatchObject({
      ignore_files_older_than_ms: "infinite",
    });
    expect(
      zeroSetupOptionsArgv(
        connectionTuningOptions(threeHours, SFTP_CONNECTION_TUNING),
      ),
    ).toEqual(["--ignore-files-older-than=10800s"]);
    expect(
      zeroSetupOptionsArgv(
        connectionTuningOptions(never, SFTP_CONNECTION_TUNING),
      ),
    ).toEqual(["--ignore-files-older-than=infinite"]);
  });

  test("shows this side's peer timeout as its placeholder default", () => {
    expect(
      ignoreFilesOlderThanDefaultMs(draft(), FILEDROP_CONNECTION_TUNING),
    ).toBe(DEFAULT_PEER_TIMEOUT_MS);
    expect(
      ignoreFilesOlderThanDefaultMs(
        draft({ peerTimeout: { magnitude: "2", unit: "h" } }),
        FILEDROP_CONNECTION_TUNING,
      ),
    ).toBe(7_200_000);
  });
});

describe("each setting round-trips into the composed config", () => {
  test("every setting reaches a filedrop config under its snake_case name", () => {
    expect(
      composedOptions(
        draft({
          pollInterval: { magnitude: "30", unit: "s" },
          peerTimeout: { magnitude: "2", unit: "h" },
          inactivityTimeout: { magnitude: "90", unit: "m" },
          serverConnectTimeout: { magnitude: "45", unit: "s" },
          maxReconnectAttempts: "12",
        }),
      ),
    ).toEqual({
      poll_interval_ms: 30_000,
      peer_timeout_ms: 7_200_000,
      inactivity_timeout_ms: 5_400_000,
      server_connect_timeout_ms: 45_000,
      max_reconnect_attempts: 12,
    });
  });

  test("the SFTP session mode reaches an sftp config", () => {
    const options = connectionTuningOptions(
      draft({
        connectionPerPoll: true,
        pollInterval: { magnitude: "10", unit: "m" },
      }),
      SFTP_CONNECTION_TUNING,
    );
    const doc = parseYaml(
      composeSftpConfigDocument(
        validSftpIntent(options !== undefined ? { options } : {}),
        testSftpServerEntry(),
      ),
    ) as { connection: { options?: Record<string, unknown> } };
    expect(doc.connection.options).toMatchObject({
      connection_per_poll: true,
      poll_interval_ms: 600_000,
    });
  });

  test("the two cards' blocks merge into the one options object", () => {
    const merged = withConnectionTuning(
      exchangeFilesOptions({ ...EXCHANGE_FILES_DEFAULT, retainFiles: true }),
      draft({ pollInterval: { magnitude: "10", unit: "m" } }),
    );
    expect(merged).toEqual({
      retainFiles: true,
      locklessRendezvous: true,
      timestampInFilename: true,
      pollIntervalMs: 600_000,
    });
  });

  test("neither card contributing leaves the block absent", () => {
    expect(
      withConnectionTuning(
        exchangeFilesOptions(EXCHANGE_FILES_DEFAULT),
        CONNECTION_TUNING_DEFAULT,
      ),
    ).toBeUndefined();
  });

  test("the authored values reach a zero-setup command line unchanged", () => {
    const options = withConnectionTuning(
      exchangeFilesOptions(
        { ...EXCHANGE_FILES_DEFAULT, retainFiles: true },
        ZERO_SETUP_EXCHANGE_FILES,
      ),
      draft({
        pollInterval: { magnitude: "10", unit: "m" },
        peerTimeout: { magnitude: "2", unit: "h" },
        maxReconnectAttempts: "12",
        connectionPerPoll: true,
      }),
      SFTP_CONNECTION_TUNING,
    );
    expect(zeroSetupOptionsArgv(options)).toEqual([
      "--retain-files",
      "--lockless-rendezvous",
      "--timestamp-in-filename",
      "--polling-frequency=600000ms",
      "--peer-timeout=7200s",
      "--max-reconnect-attempts=12",
      "--connection-per-poll",
    ]);
  });
});

describe("a malformed value is a form problem, not a failed job", () => {
  test.each([
    ["a decimal", "1.5"],
    ["a negative", "-5"],
    ["a non-number", "soon"],
    ["a zero", "0"],
  ])("a check interval that is %s is refused", (_label, magnitude) => {
    const problems = connectionTuningProblems(
      draft({ pollInterval: { magnitude, unit: "s" } }),
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("check interval");
    // A refused field never reaches an option block.
    expect(
      connectionTuningOptions(
        draft({ pollInterval: { magnitude, unit: "s" } }),
      ),
    ).toBeUndefined();
  });

  test("a retry budget past core's ceiling is refused, in its terms", () => {
    const problems = connectionTuningProblems(
      draft({ maxReconnectAttempts: String(MAX_RECONNECT_ATTEMPTS + 1) }),
    );
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain(String(MAX_RECONNECT_ATTEMPTS));
    expect(problems[0]).toContain(String(DEFAULT_MAX_RECONNECT_ATTEMPTS));
    expect(
      connectionTuningProblems(
        draft({ maxReconnectAttempts: String(MAX_RECONNECT_ATTEMPTS) }),
      ),
    ).toEqual([]);
  });

  test("a wait past the command line's seven-day ceiling is refused, in days", () => {
    const ceilingHours = MAX_TIMEOUT_SECONDS / 3600;
    const past = draft({
      peerTimeout: { magnitude: String(ceilingHours + 1), unit: "h" },
    });
    const problems = connectionTuningProblems(past);
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("7 days");
    // A refused field never reaches an option block, so the job is never created
    // on a value the spawned CLI would exit 64 on.
    expect(connectionTuningOptions(past)).toBeUndefined();
    // The ceiling itself is admissible: the CLI's own cap is inclusive.
    const atCeiling = draft({
      peerTimeout: { magnitude: String(ceilingHours), unit: "h" },
    });
    expect(connectionTuningProblems(atCeiling)).toEqual([]);
    expect(connectionTuningOptions(atCeiling)).toEqual({
      peerTimeoutMs: MAX_TIMEOUT_SECONDS * 1000,
    });
  });

  test("the connection attempt wait has the same ceiling", () => {
    const pastHours = String(MAX_TIMEOUT_SECONDS / 3600 + 1);
    expect(
      connectionTuningProblems(
        draft({ serverConnectTimeout: { magnitude: pastHours, unit: "h" } }),
      ).length,
    ).toBe(1);
  });

  test("the check interval is held to the longest timer delay, as --polling-frequency is", () => {
    const atCeiling = draft({
      pollInterval: { magnitude: String(MAX_TIMER_MS), unit: "ms" },
    });
    expect(connectionTuningProblems(atCeiling)).toEqual([]);
    expect(connectionTuningOptions(atCeiling)).toEqual({
      pollIntervalMs: MAX_TIMER_MS,
    });
    const past = draft({
      pollInterval: { magnitude: String(MAX_TIMER_MS + 1), unit: "ms" },
    });
    const problems = connectionTuningProblems(past);
    expect(problems.length).toBe(1);
    expect(problems[0]).toContain("24 days");
    expect(connectionTuningOptions(past)).toBeUndefined();
    expect(
      connectionTuningProblems(
        draft({ pollInterval: { magnitude: "999999999", unit: "m" } }),
      ),
    ).toEqual(problems);
  });

  test("each malformed field reports once, and a sound draft reports nothing", () => {
    expect(
      connectionTuningProblems(
        draft({
          pollInterval: { magnitude: "x", unit: "s" },
          peerTimeout: { magnitude: "y", unit: "m" },
          serverConnectTimeout: { magnitude: "z", unit: "s" },
          maxReconnectAttempts: "w",
        }),
      ).length,
    ).toBe(4);
    expect(
      connectionTuningProblems(
        draft({
          pollInterval: { magnitude: "30", unit: "s" },
          peerTimeout: { magnitude: "2", unit: "h" },
          serverConnectTimeout: { magnitude: "45", unit: "s" },
          maxReconnectAttempts: "12",
        }),
      ),
    ).toEqual([]);
  });
});

// The CLI raises both of these at run time; the console raises them while the
// operator can still act on them. Neither blocks: both values are legitimate
// against a server the operator controls, and the command line refuses neither.
describe("the CLI's two advisories are raised at authoring time", () => {
  test("a sub-second check interval draws the anti-flood advisory", () => {
    const justUnder = LOW_POLLING_FREQUENCY_WARN_MS - 1;
    expect(
      connectionTuningAdvisories(
        draft({ pollInterval: { magnitude: String(justUnder), unit: "ms" } }),
      ),
    ).toEqual([LOW_POLL_INTERVAL_ADVISORY]);
    // And it never blocks the run.
    expect(
      connectionTuningProblems(
        draft({ pollInterval: { magnitude: String(justUnder), unit: "ms" } }),
      ),
    ).toEqual([]);
  });

  test("the advisory is silent at and above the threshold", () => {
    expect(
      connectionTuningAdvisories(
        draft({
          pollInterval: {
            magnitude: String(LOW_POLLING_FREQUENCY_WARN_MS),
            unit: "ms",
          },
        }),
      ),
    ).toEqual([]);
  });

  test("the session mode with a short interval draws the wasteful-dialing advisory", () => {
    const justUnder = CONNECTION_PER_POLL_SHORT_INTERVAL_WARN_MS / 1000 - 1;
    expect(
      connectionTuningAdvisories(
        draft({
          connectionPerPoll: true,
          pollInterval: { magnitude: String(justUnder), unit: "s" },
        }),
        SFTP_CONNECTION_TUNING,
      ),
    ).toEqual([CONNECTION_PER_POLL_SHORT_INTERVAL_ADVISORY]);
  });

  // The pairing the advisory is really about: the operator switches the mode on
  // and leaves the interval alone, so the run polls at core's seconds-scale
  // default and dials afresh every few seconds.
  test("the session mode with an unset interval reads the shared default", () => {
    expect(DEFAULT_SFTP_POLLING_FREQUENCY_MS).toBeLessThan(
      CONNECTION_PER_POLL_SHORT_INTERVAL_WARN_MS,
    );
    expect(
      connectionTuningAdvisories(
        draft({ connectionPerPoll: true }),
        SFTP_CONNECTION_TUNING,
      ),
    ).toEqual([CONNECTION_PER_POLL_SHORT_INTERVAL_ADVISORY]);
  });

  test("the session mode with a long interval draws nothing", () => {
    expect(
      connectionTuningAdvisories(
        draft({
          connectionPerPoll: true,
          pollInterval: { magnitude: "10", unit: "m" },
        }),
        SFTP_CONNECTION_TUNING,
      ),
    ).toEqual([]);
  });

  test("both advisories can be raised at once", () => {
    expect(
      connectionTuningAdvisories(
        draft({
          connectionPerPoll: true,
          pollInterval: { magnitude: "100", unit: "ms" },
        }),
        SFTP_CONNECTION_TUNING,
      ),
    ).toEqual([
      LOW_POLL_INTERVAL_ADVISORY,
      CONNECTION_PER_POLL_SHORT_INTERVAL_ADVISORY,
    ]);
  });

  test("a shared-directory flow raises no session-mode advisory", () => {
    expect(
      connectionTuningAdvisories(
        draft({ connectionPerPoll: true }),
        FILEDROP_CONNECTION_TUNING,
      ),
    ).toEqual([]);
  });

  // A shared directory has no server to flood, and its own default is
  // sub-second, so the CLI raises no anti-flood warning there either.
  test("a sub-second interval on a shared directory draws no anti-flood advisory", () => {
    expect(
      connectionTuningAdvisories(
        draft({ pollInterval: { magnitude: "100", unit: "ms" } }),
        FILEDROP_CONNECTION_TUNING,
      ),
    ).toEqual([]);
  });
});

describe("the collapsed summary counts only what the flow holds", () => {
  test("an untouched draft displays as default and a tuned one as tuned", () => {
    expect(
      connectionTuningSummary(
        CONNECTION_TUNING_DEFAULT,
        SFTP_CONNECTION_TUNING,
      ),
    ).toBe("Default");
    expect(
      connectionTuningSummary(
        draft({ maxReconnectAttempts: "12" }),
        FILEDROP_CONNECTION_TUNING,
      ),
    ).toBe("Tuned");
  });

  test("the session mode counts only where the flow holds it", () => {
    // The operator ticks the box on sftp, then switches the transport to a shared
    // directory: the field is dropped from the emitted options, so a closed card
    // still reading "Tuned" would name a departure the run does not make.
    const authored = draft({ connectionPerPoll: true });
    expect(connectionTuningSummary(authored, SFTP_CONNECTION_TUNING)).toBe(
      "Tuned",
    );
    expect(connectionTuningSummary(authored, FILEDROP_CONNECTION_TUNING)).toBe(
      "Default",
    );
    expect(
      connectionTuningOptions(authored, FILEDROP_CONNECTION_TUNING),
    ).toBeUndefined();
  });
});

describe("the placeholder shows core's own default in the chosen unit", () => {
  test.each([
    ["ms", "5000"],
    ["s", "5"],
  ] as const)(
    "the sftp poll default displays as a bare number in %s, which is exact",
    (unit, expected) => {
      expect(
        defaultPlaceholder(pollIntervalDefaultMs(SFTP_CONNECTION_TUNING), unit),
      ).toBe(expected);
    },
  );

  test("a shared-directory flow shows the filedrop poll default", () => {
    const defaultMs = pollIntervalDefaultMs(FILEDROP_CONNECTION_TUNING);
    expect(defaultMs).toBe(DEFAULT_FILEDROP_POLLING_FREQUENCY_MS);
    expect(defaultPlaceholder(defaultMs, "ms")).toBe(
      String(DEFAULT_FILEDROP_POLLING_FREQUENCY_MS),
    );
  });

  test.each([
    ["sftp", SFTP_CONNECTION_TUNING, DEFAULT_PEER_TIMEOUT_MS],
    ["filedrop", FILEDROP_CONNECTION_TUNING, DEFAULT_PEER_TIMEOUT_MS],
    ["webrtc", WEBRTC_CONNECTION_TUNING, DEFAULT_WEBRTC_PEER_TIMEOUT_MS],
  ] as const)(
    "the %s peer timeout placeholder shows that channel's default",
    (_channel, capabilities, expected) => {
      expect(peerTimeoutDefaultMs(capabilities)).toBe(expected);
    },
  );

  test("the quiet-partner field states the hour default on every channel, and on webrtc the partner's signs it is still working and the silence bound", () => {
    expect(inactivityTimeoutDescription(WEBRTC_CONNECTION_TUNING)).toContain(
      "each sign from your partner that it is still working restarts this wait, " +
        "and the run ends after 2 minutes with nothing from them.",
    );
    for (const capabilities of [
      WEBRTC_CONNECTION_TUNING,
      SFTP_CONNECTION_TUNING,
      FILEDROP_CONNECTION_TUNING,
    ])
      expect(
        timeoutFieldPlaceholder(
          TIMEOUT_FIELD_ROWS.find((row) => row.field === "inactivityTimeout")!,
          capabilities,
          "m",
        ),
      ).toBe("60");
    for (const capabilities of [
      SFTP_CONNECTION_TUNING,
      FILEDROP_CONNECTION_TUNING,
    ]) {
      const description = inactivityTimeoutDescription(capabilities);
      expect(description).not.toContain("still working");
      expect(description).toContain(
        "Left blank, it is longer while matching a large exchange, set from " +
          "how many records you each have. A value set here is used as given.",
      );
    }
  });

  // A rounded bare number here would misstate the default, or read "0", a
  // value the field itself refuses. The placeholder states the default in
  // its own natural unit as text instead.
  test.each([
    [
      "the poll default in minutes",
      DEFAULT_SFTP_POLLING_FREQUENCY_MS,
      "m",
      "default 5 s",
    ],
    [
      "the connect-timeout default in hours",
      DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
      "h",
      "default 30 s",
    ],
    [
      "the connect-timeout default in minutes",
      DEFAULT_SERVER_CONNECT_TIMEOUT_MS,
      "m",
      "default 30 s",
    ],
  ] as const)(
    "%s is stated in its own unit, not rounded",
    (_label, defaultMs, unit, expected) => {
      expect(defaultPlaceholder(defaultMs, unit)).toBe(expected);
    },
  );
});

describe("one unit chooser serves the loader and the card", () => {
  test("a field lists its own units while its value is in one of them", () => {
    expect(durationUnitChoices(DURATION_FIELD_UNITS.peerTimeout, "m")).toEqual([
      "s",
      "m",
      "h",
    ]);
    expect(durationUnitChoices(DURATION_FIELD_UNITS.pollInterval, "s")).toEqual(
      ["ms", "s", "m"],
    );
  });

  test("a value in a unit the field lacks adds that unit, finest first", () => {
    expect(
      durationUnitChoices(DURATION_FIELD_UNITS.serverConnectTimeout, "ms"),
    ).toEqual(["ms", "s", "m", "h"]);
    expect(durationUnitChoices(DURATION_FIELD_UNITS.pollInterval, "h")).toEqual(
      ["ms", "s", "m", "h"],
    );
  });

  test("a value takes the coarsest of its field's units that holds it whole", () => {
    expect(
      durationFieldForMs(3_600_000, DURATION_FIELD_UNITS.pollInterval),
    ).toEqual({ magnitude: "60", unit: "m" });
    expect(
      durationFieldForMs(3_600_000, DURATION_FIELD_UNITS.peerTimeout),
    ).toEqual({ magnitude: "1", unit: "h" });
    expect(
      durationFieldForMs(2_500, DURATION_FIELD_UNITS.serverConnectTimeout),
    ).toEqual({ magnitude: "2500", unit: "ms" });
  });

  test("a loaded unit the field lacks stays listed after switching away", () => {
    const units = DURATION_FIELD_UNITS.serverConnectTimeout;
    const loaded = durationFieldForMs(2_500, units);
    expect(loaded.unit).toBe("ms");
    // The current unit is now seconds; the choices follow the loaded one.
    expect(durationUnitChoices(units, loaded.unit)).toEqual([
      "ms",
      "s",
      "m",
      "h",
    ]);
  });

  test("zero takes the finest unit its field offers", () => {
    expect(durationFieldForMs(0, DURATION_FIELD_UNITS.peerTimeout)).toEqual({
      magnitude: "0",
      unit: "s",
    });
    expect(durationFieldForMs(0, DURATION_FIELD_UNITS.pollInterval)).toEqual({
      magnitude: "0",
      unit: "ms",
    });
  });
});

describe("the fields the two cards contribute", () => {
  /** Every setting the connection card can state, so the comparison below is over
   * the card's whole surface rather than the fields one draft happens to fill. */
  const everyTuningKnob = draft({
    pollInterval: { magnitude: "30", unit: "s" },
    peerTimeout: { magnitude: "5", unit: "m" },
    serverConnectTimeout: { magnitude: "45", unit: "s" },
    maxReconnectAttempts: "3",
    connectionPerPoll: true,
    ignoreFilesOlderThan: { magnitude: "3", unit: "h" },
  });

  /** The same for the file-handling card, whose block the tuning merges onto. */
  const everyFileHandlingChoice: ExchangeFilesDraft = {
    retainFiles: true,
    timestampInFilename: "on",
    locklessRendezvous: "on",
    peerId: "alpha",
    unexpectedFiles: "warn",
    writeWithoutRenaming: true,
  };

  test("are disjoint, so the merge overwrites no authored choice", () => {
    const tuning =
      connectionTuningOptions(everyTuningKnob, SFTP_CONNECTION_TUNING) ?? {};
    const files =
      exchangeFilesOptions(everyFileHandlingChoice, CONFIG_EXCHANGE_FILES) ??
      {};
    expect(Object.keys(tuning).length).toBeGreaterThan(0);
    expect(Object.keys(files).length).toBeGreaterThan(0);
    expect(Object.keys(tuning).filter((field) => field in files)).toEqual([]);
    const merged = withConnectionTuning(
      files,
      everyTuningKnob,
      SFTP_CONNECTION_TUNING,
    );
    expect(Object.keys(merged ?? {}).sort()).toEqual(
      [...Object.keys(files), ...Object.keys(tuning)].sort(),
    );
  });
});

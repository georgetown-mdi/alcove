import { describe, expect, test } from "vitest";

import {
  CONFIG_SETTING_PROBLEMS,
  CONFIG_SETTING_PROBLEM_TEXT,
} from "@alcove/cli-contract";

import {
  KEPT_CONFIGURATION_SETTINGS_LINE,
  KEPT_SHARED_FOLDER_UNMOUNTED,
  invitationTransport,
  keptConfiguration,
  keptConfigurationRefusal,
  keptConfigurationTransport,
  keptConfigurationView,
  keptSettingGroups,
  keptTermsBeforeMint,
  reviewCreateKeptControls,
} from "@exchange/keptConfigurationSettingsModel";
import { availableTransports, transportRunMode } from "@psi/transportChooser";
import { saveLeadCopy, saveSurfaceShape } from "@exchange/saveExchangeModel";
import { inviterCreateStatus } from "@psi/inviterModel";

import type { ConfigShowSetting } from "@alcove/cli-contract";
import type { JobRendezvousConfig } from "@psi/jobClient/workInputClient";
import type { KeptConfigurationView } from "@exchange/keptConfigurationSettingsModel";
import type { WorkingFolderSettingsAnswer } from "@psi/jobClient/workingFolderSettingsClient";

// What the console's inviter pages show over an alcove.yaml kept in the
// working folder: the CLI's listing of its settings, read-only, under one
// line, in place of the controls the file overrides, on the create step and
// on the save step before and after the mint.

const SETTINGS: Array<ConfigShowSetting> = [
  { key: "format_version", source: "file", value: 1 },
  { key: "connection.channel", source: "file", value: "sftp" },
  { key: "connection.server.host", source: "file", value: "kept.example" },
  { key: "connection.server.port", source: "file", value: 22 },
  { key: "connection.server.password", source: "file", secret: "present" },
  {
    key: "connection.server.private_key",
    source: "default",
    secret: "absent",
  },
  { key: "connection.turn[0].url", source: "invitation", value: "turn:t:3478" },
  { key: "linkage_terms.identity", source: "file", value: "Kept Org" },
  { key: "metadata[0].name", source: "file", value: "dob" },
  { key: "standardization.fields", source: "file", value: [] },
  { key: "csv_delimiter", source: "file", value: "\t" },
  { key: "include_own_columns", source: "default", value: "none" },
  { key: "signing.mode", source: "default" },
  { key: "connection.options.allowed", source: "file", value: ["a", "b"] },
];

const SHOWN: KeptConfigurationView = { kind: "shown", settings: SETTINGS };

describe("the kept alcove.yaml's settings as the page lists them", () => {
  test("lists the connection, the terms, and the other settings", () => {
    expect(keptSettingGroups(SETTINGS)).toEqual({
      connection: [
        { key: "connection.channel", value: "sftp", problems: [] },
        { key: "connection.server.host", value: "kept.example", problems: [] },
        { key: "connection.server.port", value: "22", problems: [] },
        {
          key: "connection.server.password",
          value: "present (value not shown)",
          problems: [],
        },
        {
          key: "connection.turn[0].url",
          value: "turn:t:3478 (recorded from your partner's invitation)",
          problems: [],
        },
        {
          key: "connection.options.allowed",
          value: '["a","b"]',
          problems: [],
        },
      ],
      terms: [
        { key: "linkage_terms.identity", value: "Kept Org", problems: [] },
        { key: "metadata[0].name", value: "dob", problems: [] },
        { key: "standardization.fields", value: "[]", problems: [] },
      ],
      settings: [
        { key: "csv_delimiter", value: "\\x09", problems: [] },
        {
          key: "include_own_columns",
          value: "none (default)",
          problems: [],
        },
      ],
    });
  });

  test.each(CONFIG_SETTING_PROBLEMS)(
    "states a setting's %s problem beside it in the CLI's own words",
    (problem) => {
      const [row] = keptSettingGroups([
        {
          key: "connection.server.username",
          source: "file",
          value: "REPLACE_WITH_SFTP_USERNAME",
          problems: [problem],
        },
      ]).connection;
      expect(row.problems).toEqual([CONFIG_SETTING_PROBLEM_TEXT[problem]]);
    },
  );

  test("states the placeholder problem in the words the CLI's listing prints", () => {
    const [row] = keptSettingGroups([
      {
        key: "connection.server.host",
        source: "file",
        value: "REPLACE_WITH_SFTP_HOST",
        problems: ["placeholder"],
      },
    ]).connection;
    expect(row.problems).toEqual([
      "This is still a REPLACE_WITH_... placeholder. Replace it with this " +
        "exchange's value.",
    ]);
  });

  test("lists a setting with a problem even where it holds no value", () => {
    const groups = keptSettingGroups([
      {
        key: "linkage_terms.identity",
        source: "default",
        problems: ["placeholder"],
      },
      { key: "linkage_terms.algorithm", source: "file", value: "psi" },
    ]);
    expect(groups.terms.map((row) => row.key)).toEqual([
      "linkage_terms.identity",
      "linkage_terms.algorithm",
    ]);
  });

  test("leaves out a setting the file does not state and the run gives no value", () => {
    const keys = [
      ...keptSettingGroups(SETTINGS).connection,
      ...keptSettingGroups(SETTINGS).settings,
    ].map((row) => row.key);
    expect(keys).not.toContain("signing.mode");
    expect(keys).not.toContain("connection.server.private_key");
    expect(keys).not.toContain("format_version");
  });

  test("escapes a value before the page shows it", () => {
    const [row] = keptSettingGroups([
      { key: "connection.server.host", source: "file", value: "a\u001bb" },
    ]).connection;
    expect(row.value).not.toContain("\u001b");
  });

  test("a refusal states the console's sentence, the CLI's reason, and what to do", () => {
    const text = keptConfigurationRefusal({
      kind: "refused",
      error: "alcove config show could not read it.",
      cliMessage: "bad key",
    });
    expect(text).toBe(
      "alcove config show could not read it. Bad key. Fix alcove.yaml, " +
        "then open this step again.",
    );
  });

  test("the page holds a view only where the folder holds an alcove.yaml the read answered for", () => {
    expect(keptConfigurationView(undefined)).toBeUndefined();
    expect(keptConfigurationView({ kind: "absent" })).toBeUndefined();
    expect(keptConfigurationView({ kind: "unavailable" })).toBeUndefined();
    expect(
      keptConfigurationView({ kind: "shown", settings: SETTINGS }),
    ).toEqual(SHOWN);
    expect(
      keptConfigurationView({ kind: "refused", error: "e", cliMessage: null }),
    ).toEqual({ kind: "refused", error: "e", cliMessage: null });
  });

  test("the one line says the file's terms, connection and settings apply", () => {
    expect(KEPT_CONFIGURATION_SETTINGS_LINE).toBe(
      "This invitation uses the terms, connection, and settings in the " +
        "alcove.yaml in your working folder, not the ones on these steps.",
    );
  });
});

describe("which alcove.yaml is kept", () => {
  const shownAnswer: WorkingFolderSettingsAnswer = {
    kind: "shown",
    settings: SETTINGS,
  };

  test("before the page mints, the one the CLI lists in the folder", () => {
    expect(keptConfiguration(shownAnswer, undefined)).toEqual(SHOWN);
    expect(keptConfiguration({ kind: "absent" }, undefined)).toBeUndefined();
  });

  test("not the console's own, written by an ordinary mint this page made", () => {
    expect(
      keptConfiguration(shownAnswer, { mintedOverKeptConfiguration: false }),
    ).toBeUndefined();
  });

  test("after a mint over one, that file, whatever the read since", () => {
    const pageMint = { mintedOverKeptConfiguration: true };
    expect(keptConfiguration(shownAnswer, pageMint)).toEqual(SHOWN);
    expect(keptConfiguration({ kind: "unavailable" }, pageMint)).toEqual({
      kind: "unread",
    });
  });
});

describe("the transport the page and its create both use", () => {
  const filedrop: KeptConfigurationView = {
    kind: "shown",
    settings: [
      { key: "connection.channel", source: "file", value: "filedrop" },
    ],
  };

  test("is the shown file's channel, over the steps' choice and the default", () => {
    expect(
      invitationTransport({ kept: filedrop, chosen: "sftp", fallback: "sftp" }),
    ).toBe("filedrop");
  });

  test("is the steps' choice with no file, else the default", () => {
    expect(
      invitationTransport({
        kept: undefined,
        chosen: "webrtc",
        fallback: "sftp",
      }),
    ).toBe("webrtc");
    expect(
      invitationTransport({
        kept: undefined,
        chosen: undefined,
        fallback: "sftp",
      }),
    ).toBe("sftp");
  });
});

describe("the create step", () => {
  const HELD = {
    connectionIncomplete: true,
    coordinationServerHeld: "Set a coordination server.",
    transportUnavailable: "Mount a shared folder to use this.",
  };

  test("with no kept alcove.yaml offers its controls and holds the create on them", () => {
    expect(
      reviewCreateKeptControls({
        keptConfiguration: undefined,
        makesInvitation: true,
        rendezvous: undefined,
        ...HELD,
      }),
    ).toEqual({ kept: undefined, controls: true, ...HELD });
  });

  test("over a kept alcove.yaml withholds the transport, connection, and settings controls and holds nothing on them", () => {
    expect(
      reviewCreateKeptControls({
        keptConfiguration: SHOWN,
        makesInvitation: true,
        rendezvous: undefined,
        ...HELD,
      }),
    ).toEqual({
      kept: SHOWN,
      controls: false,
      connectionIncomplete: false,
      coordinationServerHeld: undefined,
      transportUnavailable: undefined,
    });
  });

  test("over a kept alcove.yaml no control the step withholds holds the create, so only what it shows can", () => {
    const shape = reviewCreateKeptControls({
      keptConfiguration: SHOWN,
      makesInvitation: true,
      rendezvous: undefined,
      ...HELD,
    });
    const status = (problemCount: number, offlineBlocked = false) =>
      inviterCreateStatus({
        runWithheld: undefined,
        transportUnavailable: shape.transportUnavailable,
        offlineBlocked,
        connectionIncomplete: shape.connectionIncomplete,
        hostedSftpHeld: undefined,
        coordinationServerHeld: shape.coordinationServerHeld,
        connectionSettingsBlocked: false,
        allowedRelaysBlocked: false,
        splitDirectoryProblem: undefined,
        exchangeFilesBlocked: false,
        connectionTuningBlocked: false,
        runDiagnosticsBlocked: false,
        receiptsBlocked: false,
        signingIdentityDivergence: undefined,
        problemCount,
      });
    expect(status(0).ready).toBe(true);
    expect(status(1).ready).toBe(false);
    expect(status(0, true).ready).toBe(false);
  });

  test("shows the file's settings where the CLI could not read it, too", () => {
    const refused: KeptConfigurationView = {
      kind: "refused",
      error: "e",
      cliMessage: null,
    };
    const shape = reviewCreateKeptControls({
      keptConfiguration: refused,
      makesInvitation: true,
      rendezvous: undefined,
      ...HELD,
    });
    expect(shape.controls).toBe(false);
    expect(shape.connectionIncomplete).toBe(false);
  });

  test("leaves an opened configuration's run, which makes no invitation, to its own controls", () => {
    expect(
      reviewCreateKeptControls({
        keptConfiguration: SHOWN,
        makesInvitation: false,
        rendezvous: undefined,
        ...HELD,
      }),
    ).toEqual({ kept: undefined, controls: true, ...HELD });
  });
});

describe("the transport an invitation over a kept alcove.yaml runs on", () => {
  const keptOn = (channel: string): KeptConfigurationView => ({
    kind: "shown",
    settings: [
      { key: "format_version", source: "file", value: 1 },
      { key: "connection.channel", source: "file", value: channel },
    ],
  });

  test.each(["sftp", "filedrop", "webrtc"] as const)(
    "is the file's connection.channel as config show lists it: %s",
    (channel) => {
      expect(keptConfigurationTransport(keptOn(channel))).toBe(channel);
    },
  );

  test("is none where the page holds no listing of the file's channel", () => {
    expect(keptConfigurationTransport(undefined)).toBeUndefined();
    expect(keptConfigurationTransport({ kind: "unread" })).toBeUndefined();
    expect(
      keptConfigurationTransport({
        kind: "refused",
        error: "e",
        cliMessage: null,
      }),
    ).toBeUndefined();
    expect(keptConfigurationTransport(keptOn("browser"))).toBeUndefined();
    expect(
      keptConfigurationTransport({ kind: "shown", settings: [] }),
    ).toBeUndefined();
  });

  test.each(["sftp", "filedrop", "webrtc"] as const)(
    "runs here on the console with no connection, shared folder, or coordination server set up: %s",
    (channel) => {
      const available = availableTransports(true, false, false, false);
      const transport = keptConfigurationTransport(keptOn(channel));
      expect(transport).toBe(channel);
      if (transport === undefined) return;
      expect(transportRunMode(available, transport)).toBe("server-job");
    },
  );
});

describe("the console's Run over a kept alcove.yaml", () => {
  const keptOn = (channel: string): KeptConfigurationView => ({
    kind: "shown",
    settings: [{ key: "connection.channel", source: "file", value: channel }],
  });
  const UNSET = {
    connectionIncomplete: true,
    coordinationServerHeld: "Set a coordination server.",
    transportUnavailable: "Mount a shared folder to use this.",
  };
  const runStatus = (transportUnavailable: string | undefined) =>
    inviterCreateStatus({
      runWithheld: undefined,
      transportUnavailable,
      offlineBlocked: false,
      connectionIncomplete: false,
      hostedSftpHeld: undefined,
      coordinationServerHeld: undefined,
      connectionSettingsBlocked: false,
      allowedRelaysBlocked: false,
      splitDirectoryProblem: undefined,
      exchangeFilesBlocked: false,
      connectionTuningBlocked: false,
      runDiagnosticsBlocked: false,
      receiptsBlocked: false,
      signingIdentityDivergence: undefined,
      problemCount: 0,
    });

  test.each<[string, JobRendezvousConfig]>([
    ["sftp", { configured: false }],
    ["webrtc", { configured: false }],
    ["filedrop", { configured: true }],
  ])(
    "Run over a kept file runs the file as written, here, with none of the console's own connection set up: %s",
    (channel, rendezvous) => {
      const shape = reviewCreateKeptControls({
        keptConfiguration: keptOn(channel),
        makesInvitation: true,
        rendezvous,
        ...UNSET,
      });
      expect(shape.controls).toBe(false);
      expect(shape.connectionIncomplete).toBe(false);
      expect(shape.coordinationServerHeld).toBeUndefined();
      expect(shape.transportUnavailable).toBeUndefined();
      expect(runStatus(shape.transportUnavailable).ready).toBe(true);
      const transport = invitationTransport({
        kept: keptOn(channel),
        chosen: "sftp",
        fallback: "sftp",
      });
      expect(transport).toBe(channel);
      expect(
        transportRunMode(availableTransports(true, false, false), transport),
      ).toBe("server-job");
    },
  );

  test.each<[string, JobRendezvousConfig | undefined, string]>([
    ["none mounted", { configured: false }, KEPT_SHARED_FOLDER_UNMOUNTED],
    ["no answer yet", undefined, KEPT_SHARED_FOLDER_UNMOUNTED],
    [
      "unusable mounts",
      { configured: false, problem: "Set both shared folders." },
      "Set both shared folders.",
    ],
  ])(
    "Run withheld (no mint) for an unmounted shared-folder file, with the reason and the fix beside it: %s",
    (_case, rendezvous, reason) => {
      const shape = reviewCreateKeptControls({
        keptConfiguration: keptOn("filedrop"),
        makesInvitation: true,
        rendezvous,
        ...UNSET,
      });
      expect(shape.transportUnavailable).toBe(reason);
      const status = runStatus(shape.transportUnavailable);
      expect(status.ready).toBe(false);
      expect(status.statusLine).toBe(reason);
    },
  );

  test("the reason names the file and the fix: mount the shared folder", () => {
    expect(KEPT_SHARED_FOLDER_UNMOUNTED).toBe(
      "Your alcove.yaml runs over a shared folder, and none is mounted on " +
        "this console. Start the console again with the shared folder " +
        "mounted and JOB_RENDEZVOUS_DIR set to it, then run it.",
    );
  });
});

describe("the steps over a kept alcove.yaml", () => {
  test("no terms step over a kept file: before the mint the steps show the file's terms, read-only", () => {
    expect(
      keptTermsBeforeMint({
        kept: SHOWN,
        sealed: false,
        continuesOpenedExchange: false,
      }),
    ).toBe(SHOWN);
    expect(keptSettingGroups(SETTINGS).terms.map((row) => row.key)).toEqual([
      "linkage_terms.identity",
      "metadata[0].name",
      "standardization.fields",
    ]);
  });

  test("the steps' own terms apply with no kept file, after the mint, and for a run continuing an opened configuration", () => {
    expect(
      keptTermsBeforeMint({
        kept: undefined,
        sealed: false,
        continuesOpenedExchange: false,
      }),
    ).toBeUndefined();
    expect(
      keptTermsBeforeMint({
        kept: SHOWN,
        sealed: true,
        continuesOpenedExchange: false,
      }),
    ).toBeUndefined();
    expect(
      keptTermsBeforeMint({
        kept: SHOWN,
        sealed: false,
        continuesOpenedExchange: true,
      }),
    ).toBeUndefined();
  });
});

describe("the save step", () => {
  test("before the mint with no kept alcove.yaml offers the endpoint fields and creates the files", () => {
    expect(
      saveSurfaceShape({
        transport: "sftp",
        workingFolder: true,
        overKeptConfiguration: false,
        saved: false,
      }),
    ).toEqual({
      heading: "Create your exchange files",
      lead: saveLeadCopy("sftp"),
      endpointFields: true,
      keptSettings: false,
      createButton: "Create exchange files",
    });
  });

  test("before the mint over a kept alcove.yaml shows its settings in place of the fields", () => {
    expect(
      saveSurfaceShape({
        transport: "sftp",
        workingFolder: true,
        overKeptConfiguration: true,
        saved: false,
      }),
    ).toEqual({
      heading: "Create the invitation",
      lead: undefined,
      endpointFields: false,
      keptSettings: true,
      createButton: "Create the invitation",
    });
  });

  test("after the save with no kept alcove.yaml keeps the fields and the create button", () => {
    const shape = saveSurfaceShape({
      transport: "sftp",
      workingFolder: true,
      overKeptConfiguration: false,
      saved: true,
    });
    expect(shape.endpointFields).toBe(true);
    expect(shape.keptSettings).toBe(false);
    expect(shape.createButton).toBe("Create exchange files");
  });

  test("after the save over a kept alcove.yaml shows its settings, with no lead copy, Create heading or button, or endpoint fields", () => {
    const shape = saveSurfaceShape({
      transport: "sftp",
      workingFolder: true,
      overKeptConfiguration: true,
      saved: true,
    });
    expect(shape).toEqual({
      heading: "Your invitation is ready",
      lead: undefined,
      endpointFields: false,
      keptSettings: true,
      createButton: undefined,
    });
    expect(shape.heading).not.toMatch(/create/i);
  });

  test("a download, which no console runs over a folder, is unchanged", () => {
    expect(
      saveSurfaceShape({
        transport: "filedrop",
        workingFolder: false,
        overKeptConfiguration: true,
        saved: false,
      }),
    ).toEqual({
      heading: "Save your exchange file",
      lead: saveLeadCopy("filedrop"),
      endpointFields: true,
      keptSettings: false,
      createButton: "Save exchange file",
    });
  });
});

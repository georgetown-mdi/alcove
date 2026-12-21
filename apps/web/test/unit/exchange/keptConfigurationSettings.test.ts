import { describe, expect, test } from "vitest";

import {
  CONFIG_SETTING_PROBLEMS,
  CONFIG_SETTING_PROBLEM_TEXT,
} from "@alcove/cli-contract";

import {
  KEPT_CONFIGURATION_CHANGED_NOTICE,
  KEPT_CONFIGURATION_SETTINGS_LINE,
  KEPT_CONFIGURATION_UNREAD_NOTICE,
  invitationTransport,
  keptConfiguration,
  keptConfigurationAtCreate,
  keptConfigurationRefusal,
  keptConfigurationTransport,
  keptConfigurationView,
  keptSettingGroups,
  reviewCreateKeptControls,
} from "@exchange/keptConfigurationSettingsModel";
import { availableTransports, transportRunMode } from "@psi/transportChooser";
import {
  saveLeadCopy,
  saveSurfaceShape,
  workingFolderRunCommand,
} from "@exchange/saveExchangeModel";
import { inviterCreateStatus } from "@psi/inviterModel";

import type { ConfigShowSetting } from "@alcove/cli-contract";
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
  test("lists the connection and the other settings, not the terms", () => {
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

  test("lists a setting with a problem even in a block the page does not list", () => {
    const groups = keptSettingGroups([
      {
        key: "linkage_terms.identity",
        source: "file",
        value: "REPLACE_WITH_YOUR_IDENTITY",
        problems: ["placeholder"],
      },
      { key: "linkage_terms.algorithm", source: "file", value: "psi" },
    ]);
    expect(groups.settings.map((row) => row.key)).toEqual([
      "linkage_terms.identity",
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

describe("a create acts only on the folder as the page shows it", () => {
  const answerOn = (channel: string): WorkingFolderSettingsAnswer => ({
    kind: "shown",
    settings: [
      { key: "format_version", source: "file", value: 1 },
      { key: "connection.channel", source: "file", value: channel },
    ],
  });
  const ABSENT: WorkingFolderSettingsAnswer = { kind: "absent" };
  const UNAVAILABLE: WorkingFolderSettingsAnswer = { kind: "unavailable" };

  // What the page does with a decision: a mint request only on "proceed", and
  // the transport the mint runs on, taken from the answer the page then shows.
  async function click(
    shown: WorkingFolderSettingsAnswer | undefined,
    fresh: WorkingFolderSettingsAnswer,
    pageMint?: { mintedOverKeptConfiguration: boolean },
    chosen: "sftp" | "filedrop" | "webrtc" = "webrtc",
  ) {
    const decision = await keptConfigurationAtCreate(
      () => Promise.resolve(fresh),
      shown,
      pageMint,
    );
    const nextShown = decision.kind === "unanswered" ? shown : fresh;
    const minted =
      decision.kind === "proceed"
        ? invitationTransport({
            kept: keptConfiguration(shown, pageMint),
            chosen,
            fallback: "sftp",
          })
        : undefined;
    return {
      decision,
      minted,
      nextShown: invitationTransport({
        kept: keptConfiguration(nextShown, pageMint),
        chosen,
        fallback: "sftp",
      }),
    };
  }

  test("a shown file gone at the click mints nothing, and the page shows the steps' channel", async () => {
    const { decision, minted, nextShown } = await click(
      answerOn("filedrop"),
      ABSENT,
    );
    expect(decision).toEqual({
      kind: "changed",
      answer: ABSENT,
      notice: KEPT_CONFIGURATION_CHANGED_NOTICE,
    });
    expect(minted).toBeUndefined();
    expect(nextShown).toBe("webrtc");
  });

  test("no file shown and one appeared mints nothing, and the page shows the file's channel", async () => {
    const { decision, minted, nextShown } = await click(
      ABSENT,
      answerOn("filedrop"),
    );
    expect(decision.kind).toBe("changed");
    expect(minted).toBeUndefined();
    expect(nextShown).toBe("filedrop");
  });

  test("a page that had not read the folder yet, with a file there, mints nothing", async () => {
    const { decision, minted } = await click(undefined, answerOn("sftp"));
    expect(decision.kind).toBe("changed");
    expect(minted).toBeUndefined();
  });

  test("a shown file whose channel changed mints nothing, and the page shows the new channel", async () => {
    const { decision, minted, nextShown } = await click(
      answerOn("sftp"),
      answerOn("filedrop"),
    );
    expect(decision.kind).toBe("changed");
    expect(minted).toBeUndefined();
    expect(nextShown).toBe("filedrop");
  });

  test("a shown file the read cannot answer for mints nothing, and the page keeps showing the file", async () => {
    const { decision, minted, nextShown } = await click(
      answerOn("filedrop"),
      UNAVAILABLE,
    );
    expect(decision).toEqual({
      kind: "unanswered",
      notice: KEPT_CONFIGURATION_UNREAD_NOTICE,
    });
    expect(minted).toBeUndefined();
    expect(nextShown).toBe("filedrop");
  });

  test("no file shown and the read unanswered mints nothing", async () => {
    const { decision, minted } = await click(ABSENT, UNAVAILABLE);
    expect(decision.kind).toBe("unanswered");
    expect(minted).toBeUndefined();
  });

  test("a shown file on the same channel mints on it", async () => {
    const { decision, minted } = await click(
      answerOn("filedrop"),
      answerOn("filedrop"),
    );
    expect(decision.kind).toBe("proceed");
    expect(minted).toBe("filedrop");
  });

  test("no file shown and none there mints on the steps' channel", async () => {
    const { decision, minted } = await click(ABSENT, ABSENT, undefined, "sftp");
    expect(decision).toEqual({
      kind: "proceed",
      answer: ABSENT,
      kept: undefined,
    });
    expect(minted).toBe("sftp");
  });

  test("a refused file shown and still refused proceeds, for the CLI to refuse", async () => {
    const refused: WorkingFolderSettingsAnswer = {
      kind: "refused",
      error: "e",
      cliMessage: null,
    };
    const { decision } = await click(refused, refused);
    expect(decision.kind).toBe("proceed");
  });

  test("re-creating over the console's own files proceeds with none kept, whatever the read", async () => {
    for (const fresh of [answerOn("sftp"), ABSENT, UNAVAILABLE]) {
      const { decision } = await click(answerOn("sftp"), fresh, {
        mintedOverKeptConfiguration: false,
      });
      expect(decision).toMatchObject({ kind: "proceed", kept: undefined });
    }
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
        ...HELD,
      }),
    ).toEqual({ kept: undefined, controls: true, ...HELD });
  });

  test("over a kept alcove.yaml withholds the transport, connection, and settings controls and holds nothing on them", () => {
    expect(
      reviewCreateKeptControls({
        keptConfiguration: SHOWN,
        makesInvitation: true,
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

  test("an SFTP file the operator chose to run with their own command-line tool goes to the save step, which shows the command after the create", () => {
    const available = availableTransports(true, false, false, true);
    const transport = keptConfigurationTransport(keptOn("sftp"));
    expect(transport).toBe("sftp");
    if (transport !== "sftp") return;
    expect(transportRunMode(available, transport)).toBe("save-file");
    expect(
      saveSurfaceShape({
        transport,
        workingFolder: true,
        overKeptConfiguration: true,
        saved: true,
      }).keptSettings,
    ).toBe(true);
    expect(workingFolderRunCommand("clients.csv")).toBe(
      "alcove exchange clients.csv",
    );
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

import { describe, expect, test } from "vitest";

import {
  CONFIGURATION_CHECK_NOT_RUN,
  configurationCheckClean,
  configurationCheckNotRun,
  configurationCheckUnfinishedRun,
  configurationCheckWarnings,
  shownConfigurationProblems,
} from "@console/configurationCheck";
import {
  runWithheldReason,
  withConfigurationCheck,
  withReopenedFile,
  withRewrittenFile,
} from "@console/mountedConfiguration";
import {
  signInToShareStep,
  unfinishedRunSentences,
} from "@alcove/failure-causes/checkProblem";
import { HANDOFF_SIGNING_IDENTITY_PLACEHOLDER } from "@alcove/printed-run-commands/handoffBindPaths";
import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import type {
  ConfigurationCheck,
  ConfigurationProblem,
} from "@psi/jobClient/configurationCheckClient";
import type { CheckSigning } from "@alcove/cli-contract";
import type { ConfigurationCheckContext } from "@console/configurationCheck";
import type { MountedConfigurationState } from "@console/mountedConfiguration";

const SIGNING: ConfigurationCheckContext["receipts"] = {
  ...RECEIPTS_DEFAULT,
  mode: "certificate",
};

const NAMED = { mode: "certificate", identityFile: "./id.json" } as const;

const NAMED_ELSEWHERE = {
  identityFile: "/home/operator/id.json",
  consoleLocation: {
    mount: "configuration" as const,
    identityFile: "/home/operator/id.json",
  },
};

const PLACEHOLDER = {
  mode: "certificate",
  identityFile: HANDOFF_SIGNING_IDENTITY_PLACEHOLDER,
} as const;

function opened(
  check: ConfigurationCheck,
  overrides: Partial<
    Extract<MountedConfigurationState, { status: "opened" }>
  > = {},
): MountedConfigurationState {
  return {
    status: "opened",
    channel: "sftp",
    runsInPlace: true,
    carriedThrough: [],
    warnings: [],
    check,
    ...overrides,
  };
}

const CONTEXT: ConfigurationCheckContext = {
  receipts: SIGNING,
  onReviewStep: false,
};

function lines(
  problem: ConfigurationProblem,
  context: Partial<ConfigurationCheckContext> = {},
  overrides?: Parameters<typeof opened>[1],
  signing: CheckSigning = { mode: "certificate" },
) {
  return shownConfigurationProblems(
    opened({ status: "checked", problems: [problem], signing }, overrides),
    { ...CONTEXT, ...context },
  );
}

const IDENTITY_MISSING: ConfigurationProblem = {
  setting: "signing.identity_file",
  found: {
    cause: "fileMissing",
    subject: "/work/.alcove-signing-identity.json",
    remedy: { kind: "runCommand" },
  },
};

describe("a signing key problem", () => {
  test("a missing key points at the page's card and names no command", () => {
    const [{ remedy }] = lines(IDENTITY_MISSING);
    expect(remedy).toContain("Receipts and record keeping");
    expect(remedy).not.toContain("alcove signing");
  });

  test("is settled once the key is made, or the receipt is off", () => {
    expect(
      lines(IDENTITY_MISSING, {
        receipts: { ...SIGNING, ownFingerprint: "B".repeat(43) },
      }),
    ).toEqual([]);
    expect(lines(IDENTITY_MISSING, { receipts: RECEIPTS_DEFAULT })).toEqual([]);
  });

  const HELD = { ...SIGNING, ownFingerprint: "B".repeat(43) };
  const NAMED_MISSING: ConfigurationProblem = {
    setting: "signing.identity_file",
    found: {
      cause: "fileMissing",
      subject: "/home/operator/id.json",
      remedy: { kind: "changeSetting", setting: "signing.identity_file" },
    },
  };

  test("a missing key at the console's own location points at the card, and is settled once made", () => {
    const own = {
      runsInPlace: true as const,
      inPlaceSigningIdentity: {
        identityFile: "/work/.alcove-signing-identity.json",
        consoleLocation: { mount: "folder" as const },
      },
    };
    expect(lines(IDENTITY_MISSING, {}, own, NAMED)[0].remedy).toContain(
      "Receipts and record keeping",
    );
    expect(lines(IDENTITY_MISSING, { receipts: HELD }, own, NAMED)).toEqual([]);
  });

  test("a missing key at a path of the file's own stays, whatever other key the console has", () => {
    const elsewhere = {
      runsInPlace: true as const,
      inPlaceSigningIdentity: NAMED_ELSEWHERE,
    };
    for (const receipts of [SIGNING, HELD])
      expect(lines(NAMED_MISSING, { receipts }, elsewhere, NAMED)).toEqual([
        {
          text: "signing.identity_file: There is no file at /home/operator/id.json.",
          remedy:
            "To fix, put your signing key file at /home/operator/id.json, " +
            "then open the configuration again.",
        },
      ]);
  });

  test("a missing key in the secrets folder, where the card makes none, is settled only by that file's key", () => {
    const subPath = ["keys", "id.json"];
    const inSecrets = {
      runsInPlace: true as const,
      inPlaceSigningIdentity: {
        identityFile: "/secrets/keys/id.json",
        consoleLocation: { mount: "secrets" as const, subPath },
      },
    };
    expect(
      lines(NAMED_MISSING, { receipts: HELD }, inSecrets, NAMED)[0].remedy,
    ).toContain("put your signing key file at");
    expect(
      lines(
        NAMED_MISSING,
        {
          receipts: {
            ...HELD,
            identityLocation: { mount: "secrets", subPath },
          },
        },
        inSecrets,
        NAMED,
      ),
    ).toEqual([]);
  });

  test("a key to replace points at the card's own note, wherever the file names it", () => {
    const problem: ConfigurationProblem = {
      setting: "signing.identity_file",
      found: {
        cause: "identityNameDiffers",
        subject: "/work/.alcove-signing-identity.json",
        remedy: { kind: "runCommand" },
      },
    };
    expect(lines(problem)[0].remedy).toContain("About your signing key");
    expect(
      lines(problem, {}, { inPlaceSigningIdentity: NAMED_ELSEWHERE }, NAMED)[0]
        .remedy,
    ).toContain("About your signing key");
  });

  describe("where the file names none", () => {
    const PROBLEMS: Array<ConfigurationProblem> = [
      { setting: "signing.identity_file" },
      ...(
        [
          "fileMissing",
          "identityNameDiffers",
          "identityMalformed",
          "fileUnreadable",
        ] as const
      ).map((cause): ConfigurationProblem => ({
        setting: "signing.identity_file",
        found: {
          cause,
          subject: "/work/.alcove-signing-identity.json",
          remedy: { kind: "runCommand" },
        },
      })),
    ];
    // The CLI's own name for its default key, which a picked file can have.
    const PICKED = {
      ...SIGNING,
      identityLocation: {
        mount: "secrets" as const,
        subPath: [".alcove-signing-identity.json"],
      },
    };

    test("every problem is shown while no key is picked, whose key the check did not judge", () => {
      for (const problem of PROBLEMS) {
        expect(lines(problem)).toHaveLength(1);
        expect(lines(problem, { receipts: PICKED })).toEqual([]);
      }
    });

    test("every problem of a file naming the hand-off's placeholder is left to the receipts card", () => {
      for (const problem of PROBLEMS)
        for (const receipts of [SIGNING, HELD, PICKED])
          expect(lines(problem, { receipts }, {}, PLACEHOLDER)).toEqual([]);
    });

    test("every problem is shown for a file that names a key", () => {
      for (const problem of PROBLEMS)
        for (const receipts of [SIGNING, PICKED])
          expect(lines(problem, { receipts }, {}, NAMED)).toHaveLength(1);
    });
  });
});

describe("whether the page says the check found no problem", () => {
  const CLEAN: ConfigurationCheck = {
    status: "checked",
    problems: [],
    signing: { mode: "certificate" },
  };
  const HELD = { ...SIGNING, ownFingerprint: "B".repeat(43) };
  const PICKED = {
    ...SIGNING,
    identityLocation: { mount: "secrets" as const, subPath: ["id.json"] },
  };
  const clean = (
    context: Partial<ConfigurationCheckContext> = {},
    state = opened(CLEAN),
  ) => configurationCheckClean(state, { ...CONTEXT, ...context });

  test("not for a file naming no signing key while a key is picked and not read", () => {
    expect(clean({ receipts: PICKED })).toBe(false);
  });

  test("for a file naming no signing key while no key is picked", () => {
    expect(clean()).toBe(true);
  });

  test("once the card has the key, or the run signs nothing", () => {
    expect(clean({ receipts: HELD })).toBe(true);
    expect(clean({ receipts: RECEIPTS_DEFAULT })).toBe(true);
  });

  test("for a file that names its key, whatever the card has", () => {
    const named = opened({ ...CLEAN, signing: NAMED });
    expect(clean({}, named)).toBe(true);
  });

  test.each([
    ["states signing.mode: none", { mode: "none" as const }],
    [
      "states signing.mode: none and names a key",
      { mode: "none" as const, identityFile: "./id.json" },
    ],
    ["names the hand-off's placeholder", PLACEHOLDER],
    ["the check says nothing of", undefined],
  ])(
    "not for a signed run of a file that %s, until the card has the run's key",
    (_file, signing) => {
      const keyPlaces: Array<Parameters<typeof opened>[1]> = [
        {},
        {
          inPlaceSigningIdentity: {
            identityFile: "/work/.alcove-signing-identity.json",
            consoleLocation: { mount: "folder" },
          },
        },
      ];
      for (const place of keyPlaces) {
        const state = opened({ ...CLEAN, signing }, place);
        expect(clean({}, state)).toBe(false);
        expect(clean({ receipts: HELD }, state)).toBe(true);
        expect(clean({ receipts: RECEIPTS_DEFAULT }, state)).toBe(true);
      }
    },
  );

  test("not for an unsigned file naming a key other than the card's", () => {
    const state = opened(
      { ...CLEAN, signing: { ...NAMED, mode: "none" } },
      { inPlaceSigningIdentity: NAMED_ELSEWHERE },
    );
    for (const receipts of [SIGNING, HELD])
      expect(clean({ receipts }, state)).toBe(false);
  });

  test("not where the check found a problem the page leaves out, or did not run", () => {
    const found = opened({ status: "checked", problems: [IDENTITY_MISSING] });
    for (const receipts of [RECEIPTS_DEFAULT, HELD])
      expect(clean({ receipts }, found)).toBe(false);
    expect(
      clean({ receipts: RECEIPTS_DEFAULT }, opened({ status: "not-run" })),
    ).toBe(false);
  });
});

describe("the settings a run does not use", () => {
  const warning = (message: string) => ({
    setting: "connection.stun",
    message,
  });

  test("each is shown by its message, escaped, and the check stays clean", () => {
    const state = opened({
      status: "checked",
      problems: [],
      warnings: [warning("first"), warning("second\u202e")],
    });
    const [first, second] = configurationCheckWarnings(state);
    expect(first).toBe("first");
    expect(second).toMatch(/^second/);
    expect(second).not.toContain("\u202e");
    expect(runWithheldReason(state)).toBeUndefined();
    expect(
      configurationCheckClean(state, {
        ...CONTEXT,
        receipts: RECEIPTS_DEFAULT,
      }),
    ).toBe(true);
  });

  test.each([
    ["found none", { status: "checked", problems: [] }],
    ["did not run", { status: "not-run", cliMessage: null }],
  ] as const)("none is shown where the check %s", (_case, check) => {
    expect(configurationCheckWarnings(opened(check))).toEqual([]);
  });

  describe("once the console wrote the file", () => {
    const checked = (
      problems: ReadonlyArray<ConfigurationProblem>,
    ): ConfigurationCheck => ({
      status: "checked",
      problems,
      signing: { mode: "certificate" },
      warnings: [warning("first")],
    });
    const unsigned = { ...CONTEXT, receipts: RECEIPTS_DEFAULT };

    test("each stays, and the check is no longer said to find no problem", () => {
      const once = withRewrittenFile(opened(checked([])));
      const reopened = withReopenedFile(once, {
        kind: "opened",
        document: {
          channel: "sftp",
          server: { host: "sftp.partner.example" },
          linkageTerms: getDefaultLinkageTerms("County Health"),
        },
        carriedThrough: [],
        warnings: [],
      });
      expect(reopened).not.toBe(once);
      for (const state of [once, withRewrittenFile(once), reopened]) {
        expect(configurationCheckWarnings(state)).toEqual(["first"]);
        expect(state).toMatchObject({ status: "opened", check: undefined });
        expect(configurationCheckClean(state, unsigned)).toBe(false);
      }
    });

    test("each stays beside the problems", () => {
      const state = withRewrittenFile(opened(checked([IDENTITY_MISSING])));
      expect(configurationCheckWarnings(state)).toEqual(["first"]);
      expect(shownConfigurationProblems(state, CONTEXT)).toHaveLength(1);
    });

    test.each([
      ["found none", { status: "checked", problems: [] }],
      ["did not run", { status: "not-run", cliMessage: null }],
    ] as const)("none stays once the next check %s", (_case, next) => {
      const answered = withConfigurationCheck(
        withRewrittenFile(opened(checked([]))),
        next,
      );
      expect(configurationCheckWarnings(answered)).toEqual([]);
      expect(configurationCheckWarnings(withRewrittenFile(answered))).toEqual(
        [],
      );
    });
  });
});

describe("a credential the run cannot read", () => {
  const setting = "connection.server.private_key";
  const problem: ConfigurationProblem = {
    setting,
    found: {
      cause: "fileMissing",
      subject: "/keys/id",
      remedy: { kind: "changeSetting", setting },
    },
  };

  test("points at the review step, which asks for it", () => {
    const unreadable = { unreadableCredentials: [setting] };
    expect(lines(problem, {}, unreadable)[0].remedy).toContain(
      "choose the credential for this run",
    );
    expect(lines(problem, { onReviewStep: true }, unreadable)).toEqual([]);
    expect(
      lines(problem, {}, { ...unreadable, suppliedCredentials: [setting] }),
    ).toEqual([]);
  });

  test("one the console can read, which the check found missing, keeps the CLI's remedy", () => {
    expect(lines(problem)[0].remedy).toBe(
      `To fix, set ${setting} in the config file.`,
    );
  });
});

test("a missing shared folder is offered the mount point the check names", () => {
  const problem = (mountPoint?: string): ConfigurationProblem => ({
    setting: "connection.path",
    found: {
      cause: "folderMissing",
      subject: "/sync",
      remedy: {
        kind: "mountFolder",
        folder: "/sync",
        ...(mountPoint !== undefined ? { mountPoint } : {}),
      },
    },
  });
  expect(lines(problem("/rendezvous"))[0].remedy).toBe(
    "To fix, mount the folder at /sync, or mount it at /rendezvous and set " +
      "connection.path to /rendezvous in the config file.",
  );
  expect(lines(problem())[0].remedy).not.toContain("/rendezvous");
});

test("a share the account may have no sign-in to is worded as the CLI words it", () => {
  const [{ remedy }] = lines({
    setting: "connection.path",
    found: {
      cause: "folderUnreachable",
      subject: "//host/share",
      remedy: { kind: "signInToShare", path: "//host/share" },
    },
  });
  expect(remedy).toBe(`To fix, ${signInToShareStep("//host/share")}`);
});

test("paths, settings and reasons are escaped", () => {
  const [{ text, remedy }] = lines({
    setting: "linkage_terms\u202e",
    found: {
      cause: "termsRefused",
      subject: "the agreement\u202e ended\u200b",
      remedy: { kind: "changeSetting", setting: "linkage_terms\u202e" },
    },
  });
  expect(`${text}${remedy}`).not.toMatch(/[\u202e\u200b]/);
  expect(text).toContain("the agreement");
});

test("an earlier run's note is reported in the CLI's words, escaped, and only where the check found one", () => {
  const note = "/work/.alcove.key.unfinished-run.txt";
  const startedAt = "2026-11-02T09:00:00Z";
  const checked = { status: "checked", problems: [] } as const;
  expect(
    configurationCheckUnfinishedRun(
      opened({ ...checked, unfinishedRun: { path: note, startedAt } }),
    ),
  ).toBe(unfinishedRunSentences(note, startedAt, "check"));
  expect(
    configurationCheckUnfinishedRun(
      opened({
        ...checked,
        unfinishedRun: { path: "/a\u202e", startedAt: "now\u200b" },
      }),
    ),
  ).not.toMatch(/[\u202e\u200b]/);
  expect(configurationCheckUnfinishedRun(opened(checked))).toBeUndefined();
});

test("a problem of a kind the page has no words for is shown by its setting", () => {
  expect(lines({ setting: "connection.path" })).toEqual([
    {
      text: "connection.path: alcove check found a problem with this setting.",
    },
  ]);
});

test("a check that did not run says so, with the CLI's reason where it gave one", () => {
  expect(configurationCheckNotRun(opened({ status: "not-run" }))).toBe(
    CONFIGURATION_CHECK_NOT_RUN,
  );
  expect(
    configurationCheckNotRun(
      opened({ status: "not-run", cliMessage: "the file\u202e is bad" }),
    ),
  ).toMatch(/^The console could not check .* is bad\.$/);
  expect(
    configurationCheckNotRun(opened({ status: "checked", problems: [] })),
  ).toBeUndefined();
});

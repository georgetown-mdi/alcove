import { describe, expect, test } from "vitest";

import {
  CONFIGURATION_CHECK_NOT_RUN,
  configurationCheckNotRun,
  shownConfigurationProblems,
} from "@console/configurationCheck";
import { RECEIPTS_DEFAULT } from "@psi/receiptsModel";

import type {
  ConfigurationCheck,
  ConfigurationProblem,
} from "@psi/jobClient/configurationCheckClient";
import type { ConfigurationCheckContext } from "@console/configurationCheck";
import type { MountedConfigurationState } from "@console/mountedConfiguration";

const SIGNING: ConfigurationCheckContext["receipts"] = {
  ...RECEIPTS_DEFAULT,
  mode: "certificate",
};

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

function lines(
  problem: ConfigurationProblem,
  context: Partial<ConfigurationCheckContext> = {},
  overrides?: Parameters<typeof opened>[1],
) {
  return shownConfigurationProblems(
    opened({ status: "checked", problems: [problem] }, overrides),
    { receipts: SIGNING, onReviewStep: false, ...context },
  );
}

const IDENTITY_MISSING: ConfigurationProblem = {
  setting: "signing.identity_file",
  found: {
    cause: "fileMissing",
    subject: "/work/id.json",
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

  test("a key to replace points at the card's own note", () => {
    const [{ remedy }] = lines({
      setting: "signing.identity_file",
      found: {
        cause: "identityNameDiffers",
        subject: "/work/id.json",
        remedy: { kind: "runCommand" },
      },
    });
    expect(remedy).toContain("About your signing key");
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

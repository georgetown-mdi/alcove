import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CHECK_CAUSE_KINDS,
  CHECK_CONFIGURATION_CAUSE_KINDS,
  CHECK_PATH_CAUSE_KINDS,
  CHECK_RELAY_CAUSE_KINDS,
  CHECK_REMEDY_KINDS,
  type CheckCause,
  type CheckCauseKind,
  type CheckOutput,
  type CheckPathCauseKind,
  type CheckProblem,
  type CheckRelayCauseKind,
  type CheckRemedy,
  type CheckSigning,
  type CheckUnfinishedRun,
  type CheckWarning,
} from "../src/checkOutput.ts";
import { expectSpecTableLists, specTableRows } from "../src/testSupport.ts";

const SPEC_PATH = fileURLToPath(
  new URL("../../../docs/spec/CLI_STDOUT_LINES.md", import.meta.url),
);

const OUTPUT_FIELDS: Record<keyof CheckOutput, true> = {
  version: true,
  problems: true,
  signing: true,
  unfinishedRun: true,
  warnings: true,
};

const SIGNING_MEMBERS: Record<keyof CheckSigning, true> = {
  mode: true,
  identityFile: true,
};

const UNFINISHED_RUN_MEMBERS: Record<keyof CheckUnfinishedRun, true> = {
  path: true,
  startedAt: true,
};

const WARNING_MEMBERS: Record<keyof CheckWarning, true> = {
  setting: true,
  message: true,
};

const PROBLEM_MEMBERS: Record<keyof CheckProblem, true> = {
  setting: true,
  cause: true,
  remedy: true,
};

/** The members past `kind` of the causes whose kind is one of `Kinds`. */
type CauseMember<Kinds extends CheckCauseKind> = Exclude<
  keyof Extract<CheckCause, { kind: Kinds }>,
  "kind"
>;

/** Each cause kind's members past `kind`, as the type declares them. */
const CAUSE_MEMBERS: {
  [K in CheckCauseKind]: K extends CheckPathCauseKind
    ? Array<CauseMember<CheckPathCauseKind>>
    : K extends CheckRelayCauseKind | "relaysNotAsked"
      ? Array<CauseMember<CheckRelayCauseKind>>
      : Array<CauseMember<K>>;
} = {
  fileMissing: ["path"],
  notAFile: ["path"],
  fileUnreadable: ["path"],
  folderMissing: ["path"],
  notAFolder: ["path"],
  folderUnreachable: ["path"],
  identityMalformed: ["path"],
  identityFormatNewer: ["path"],
  identityFormatOlder: ["path"],
  identityKeyUnsupported: ["path"],
  identityNameDiffers: ["path"],
  keyMalformed: ["path"],
  keyFormatNewer: ["path"],
  keyExpired: ["path"],
  keyFileMounted: ["path"],
  connectionRoleMissing: [],
  settingUnusable: ["reason"],
  termsRefused: ["reason"],
  relayNotReached: ["url", "partnerRunsRelay"],
  relayNoAddress: ["url", "partnerRunsRelay"],
  relayRefused: ["url", "partnerRunsRelay"],
  relayCertificateNotVerified: ["url", "partnerRunsRelay"],
  relayUnexpectedAnswer: ["url", "partnerRunsRelay"],
  relaysNotAsked: [],
};

/** Each remedy kind's members past `kind`, as the type declares them. */
const REMEDY_MEMBERS: {
  [K in CheckRemedy["kind"]]: Array<
    Exclude<keyof Extract<CheckRemedy, { kind: K }>, "kind">
  >;
} = {
  changeSetting: ["setting"],
  runCommand: ["command"],
  askPartner: ["setting"],
  mountFolder: ["folder", "mountPoint"],
  grantAccess: ["path"],
  signInToShare: ["path"],
  updateAlcove: [],
  openOutboundAccess: ["host", "port", "protocol"],
  nameIdentity: [],
  newInvitation: [],
  fixClock: [],
  runAgainLater: [],
  checkNetworkPath: [],
  askRelayOperator: [],
  trustCertificateAuthority: [],
};

describe("the CLI_STDOUT_LINES.md configuration check tables", () => {
  it("lists exactly the fields CheckOutput declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "## The configuration check line",
      Object.keys(OUTPUT_FIELDS),
    );
  });

  it("lists exactly the members CheckSigning declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "### The signing settings",
      Object.keys(SIGNING_MEMBERS),
    );
  });

  it("lists exactly the members CheckUnfinishedRun declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "### An unfinished run",
      Object.keys(UNFINISHED_RUN_MEMBERS),
    );
  });

  it("lists exactly the members CheckWarning declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "### A setting a run does not use",
      Object.keys(WARNING_MEMBERS),
    );
  });

  it("lists exactly the members CheckProblem declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "### A problem",
      Object.keys(PROBLEM_MEMBERS),
    );
  });

  it("lists exactly the causes CHECK_CAUSE_KINDS declares, each once, with its members", () => {
    expect([...CHECK_CAUSE_KINDS].sort()).toEqual(
      Object.keys(CAUSE_MEMBERS).sort(),
    );
    expect(new Set(CHECK_CAUSE_KINDS).size).toBe(
      CHECK_PATH_CAUSE_KINDS.length +
        CHECK_CONFIGURATION_CAUSE_KINDS.length +
        CHECK_RELAY_CAUSE_KINDS.length +
        1,
    );
    expectSpecTableLists(SPEC_PATH, "### Problem causes", CHECK_CAUSE_KINDS);
    const rows = specTableRows(
      readFileSync(SPEC_PATH, "utf8"),
      "### Problem causes",
    );
    for (const row of rows) {
      const members = row.description.split("|")[0].trim();
      const declared = CAUSE_MEMBERS[row.source as CheckCauseKind];
      expect(members, row.source).toBe(
        declared.length === 0
          ? "none"
          : declared.map((member) => `\`${member}\``).join(", "),
      );
    }
  });

  it("lists exactly the remedies CHECK_REMEDY_KINDS declares, each once, with its members", () => {
    expect([...CHECK_REMEDY_KINDS].sort()).toEqual(
      Object.keys(REMEDY_MEMBERS).sort(),
    );
    expectSpecTableLists(SPEC_PATH, "### Remedies", CHECK_REMEDY_KINDS);
    const rows = specTableRows(readFileSync(SPEC_PATH, "utf8"), "### Remedies");
    for (const row of rows) {
      const members = row.description.split("|")[0].trim();
      const declared = REMEDY_MEMBERS[row.source as CheckRemedy["kind"]];
      expect(members, row.source).toBe(
        declared.length === 0
          ? "none"
          : declared.map((member) => `\`${member}\``).join(", "),
      );
    }
  });
});

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CHECK_CAUSE_KINDS,
  CHECK_REMEDY_KINDS,
  type CheckCauseKind,
  type CheckOutput,
  type CheckProblem,
  type CheckRemedy,
} from "../src/checkOutput.js";
import { expectSpecTableLists, specTableRows } from "../src/testSupport.js";

const SPEC_PATH = fileURLToPath(
  new URL("../../../docs/spec/CLI_EVENTS.md", import.meta.url),
);

const OUTPUT_FIELDS: Record<keyof CheckOutput, true> = {
  version: true,
  problems: true,
};

const PROBLEM_MEMBERS: Record<keyof CheckProblem, true> = {
  setting: true,
  cause: true,
  remedy: true,
};

const CAUSE_KINDS: Record<CheckCauseKind, true> = {
  fileMissing: true,
  notAFile: true,
  fileUnreadable: true,
  folderMissing: true,
  notAFolder: true,
  folderUnreachable: true,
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
  mountFolder: ["folder"],
  grantAccess: ["path"],
};

describe("the CLI_EVENTS.md configuration check tables", () => {
  it("lists exactly the fields CheckOutput declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "## The configuration check line",
      Object.keys(OUTPUT_FIELDS),
    );
  });

  it("lists exactly the members CheckProblem declares", () => {
    expectSpecTableLists(
      SPEC_PATH,
      "### A problem",
      Object.keys(PROBLEM_MEMBERS),
    );
  });

  it("lists exactly the causes CHECK_CAUSE_KINDS declares, each once", () => {
    expect([...CHECK_CAUSE_KINDS].sort()).toEqual(
      Object.keys(CAUSE_KINDS).sort(),
    );
    expectSpecTableLists(SPEC_PATH, "### Problem causes", CHECK_CAUSE_KINDS);
  });

  it("lists exactly the remedies CHECK_REMEDY_KINDS declares, each once, with its members", () => {
    expect([...CHECK_REMEDY_KINDS].sort()).toEqual(
      Object.keys(REMEDY_MEMBERS).sort(),
    );
    expectSpecTableLists(SPEC_PATH, "### Remedies", CHECK_REMEDY_KINDS);
    const rows = specTableRows(readFileSync(SPEC_PATH, "utf8"), "### Remedies");
    for (const row of rows) {
      const members = row.description.split("|")[0].trim();
      expect(members, row.source).toBe(
        REMEDY_MEMBERS[row.source as CheckRemedy["kind"]]
          .map((member) => `\`${member}\``)
          .join(", "),
      );
    }
  });
});

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  DETAILS,
  LEVELS,
  REGENERATE,
  REPORT,
  SECTIONS,
  SECTION_508_CHAPTERS,
  SOURCE,
  WCAG_CRITERIA,
  readAssessment,
  renderReport,
  staleReason,
  tableCells,
} from "./check-accessibility-report.mjs";
import { CHECKS } from "./run-checks.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "scripts/check-accessibility-report.mjs");
const source = readFileSync(join(root, SOURCE), "utf8");

/** The real source with the row of one criterion replaced by `change(cells)`. */
function withRow(name, change) {
  const lines = source.split("\n");
  const at = lines.findIndex((line) => tableCells(line)?.[0] === name);
  expect(at).toBeGreaterThan(-1);
  const changed = change(tableCells(lines[at]));
  lines.splice(at, 1, ...changed.map((cells) => `| ${cells.join(" | ")} |`));
  return lines.join("\n");
}

const replaced = (from, to) => {
  expect(source).toContain(from);
  return source.replace(from, to);
};

describe("the accessibility report's source", () => {
  it("answers every criterion the report lists", () => {
    const { answers, problems } = readAssessment(source);
    expect(problems).toEqual([]);
    expect(answers.size).toBe(
      WCAG_CRITERIA.length +
        SECTION_508_CHAPTERS.flatMap(({ criteria }) => criteria).length,
    );
  });

  // 30 Level A and 20 Level AA criteria in WCAG 2.1, 25 and 13 of them in 2.0.
  it.each([
    ["A", 30, 25],
    ["AA", 20, 13],
  ])("lists every WCAG 2.1 Level %s criterion", (level, all, in20) => {
    const listed = WCAG_CRITERIA.filter((entry) => entry.level === level);
    expect(listed).toHaveLength(all);
    expect(listed.filter(({ since }) => since === "2.0")).toHaveLength(in20);
  });

  const name = "1.4.3 Contrast (Minimum)";
  it.each([
    [
      "a missing level",
      () => withRow(name, (cells) => [cells.with(-2, "")]),
      `"${name}" has no conformance level. Fill in its Conformance cell with one of "Supports", "Partially Supports", "Does Not Support", "Not Applicable".`,
    ],
    [
      "an unknown level",
      () => withRow(name, (cells) => [cells.with(-2, "Mostly Supports")]),
      `"${name}" has the conformance level "Mostly Supports", which the report does not use. Change it to one of`,
    ],
    [
      "a level that is a property of every object",
      () => withRow(name, (cells) => [cells.with(-2, "constructor")]),
      'has the conformance level "constructor"',
    ],
    [
      "a missing remark",
      () => withRow(name, (cells) => [cells.with(-1, "")]),
      `"${name}" has no remark. Say in its Remarks cell`,
    ],
    [
      "a WCAG criterion missing from the source",
      () => withRow(name, () => []),
      `"${name}" has no row. Assess it and add a row`,
    ],
    [
      "a Section 508 provision missing from the source",
      () => withRow("302.1 Without Vision", () => []),
      '"302.1 Without Vision" has no row. Assess it and add a row',
    ],
    [
      "two rows for one criterion",
      () => withRow(name, (cells) => [cells, cells]),
      `"${name}" already has a row above. Keep one of the two.`,
    ],
    [
      "a row for a criterion the report does not list",
      () => withRow(name, (cells) => [cells, cells.with(0, "9.9.9 Unknown")]),
      '"9.9.9 Unknown" is not a criterion the report lists.',
    ],
    [
      "a row with a cell too many",
      () => withRow(name, (cells) => [[...cells, "more"]]),
      "Give it one cell for each column",
    ],
    [
      "a wrong WCAG level",
      () => withRow(name, (cells) => [cells.with(1, "A")]),
      `"${name}" is a Level AA criterion and its row says A.`,
    ],
    [
      "an impossible report date",
      () =>
        source.replace(
          /\| Report date \| .* \|/,
          "| Report date | 2026-02-30 |",
        ),
      'the Report date "2026-02-30" is not a date written YYYY-MM-DD.',
    ],
    [
      "a missing contact",
      () => source.replace(/^\| Contact \|.*\n/m, ""),
      'does not state the Contact. Add a "Contact" row',
    ],
    [
      "a missing opening section",
      () => replaced("### How it was evaluated", "### Methods"),
      'has no text under "### How it was evaluated"',
    ],
    [
      "no report section at all",
      () => replaced("\n## Conformance report\n", "\n## Something else\n"),
      'there is no "## Conformance report" section. Add it',
    ],
  ])("fails on %s, saying what to do", (_, changed, message) => {
    const { problems } = readAssessment(changed());
    expect(problems.join("\n")).toContain(message);
  });

  it("names the file and line of a row at fault", () => {
    const changed = withRow(name, (cells) => [cells.with(-2, "")]);
    const line =
      changed.split("\n").findIndex((text) => text.startsWith(`| ${name} `)) +
      1;
    expect(readAssessment(changed).problems).toEqual([
      expect.stringMatching(`^${SOURCE}:${line}: `),
    ]);
  });
});

describe("the generated report", () => {
  const assessment = readAssessment(source);
  const report = renderReport(assessment);

  it("states each criterion's level and remark as the source has them", () => {
    const rows = report.split("\n").map((line) => tableCells(line));
    for (const [name, { level, remark }] of assessment.answers) {
      const row = rows.find(
        (cells) => cells?.[0].replace(/ \(added in WCAG .*\)$/, "") === name,
      );
      expect(row?.slice(1), name).toEqual([level, remark]);
    }
  });

  it("carries the details, the opening sections, and every level's meaning", () => {
    for (const name of DETAILS)
      expect(report).toContain(`| ${name} | ${assessment.details.get(name)} |`);
    for (const heading of SECTIONS)
      expect(report).toContain(
        `## ${heading}\n\n${assessment.sections.get(heading)}\n`,
      );
    for (const [level, meaning] of Object.entries(LEVELS))
      expect(report).toContain(`- **${level}**: ${meaning}`);
  });

  it("is checked for staleness, naming the command that regenerates it", () => {
    expect(staleReason(report, report)).toBeNull();
    expect(staleReason(null, report)).toContain(
      `does not exist. Generate it with: ${REGENERATE}`,
    );
    const stale = staleReason(report.replace("Supports", "Fails"), report);
    expect(stale).toContain(`${REPORT} is not what ${SOURCE} generates`);
    expect(stale).toContain(`run: ${REGENERATE}`);
  });
});

describe("the command", () => {
  let tree;
  beforeEach(() => {
    tree = mkdtempSync(join(tmpdir(), "accessibility-report-"));
    mkdirSync(join(tree, "docs"));
    writeFileSync(join(tree, SOURCE), source);
  });
  afterEach(() => rmSync(tree, { recursive: true, force: true }));

  const run = (...args) =>
    spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

  it("passes on this repository and is one of the repository's checks", () => {
    const { status, stderr } = run();
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(CHECKS.map((check) => check.script)).toContain(
      "check:accessibility-report",
    );
  });

  it("fails until --write generates the page, then passes", () => {
    const before = run("--root", tree);
    expect(before.status).toBe(1);
    expect(before.stderr).toContain(REGENERATE);
    expect(run("--write", "--root", tree).status).toBe(0);
    expect(run("--root", tree).status).toBe(0);
  });

  it("writes nothing from a source with a problem", () => {
    writeFileSync(
      join(tree, SOURCE),
      withRow("1.4.3 Contrast (Minimum)", () => []),
    );
    writeFileSync(join(tree, REPORT), "as it was\n");
    const { status, stderr } = run("--write", "--root", tree);
    expect(status).toBe(1);
    expect(stderr).toContain("has no row");
    expect(readFileSync(join(tree, REPORT), "utf8")).toBe("as it was\n");
  });

  it("refuses an argument it does not know", () => {
    expect(run("--writ").status).toBe(2);
  });
});

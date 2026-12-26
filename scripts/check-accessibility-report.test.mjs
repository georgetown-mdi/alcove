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
  COLUMNS,
  DETAILS,
  FIELDS,
  LEVELS,
  MARK_LINE,
  REGENERATE,
  REPORT,
  REPORTED_WCAG,
  SECTIONS,
  SECTION_508_CHAPTERS,
  SOURCE,
  TEMPLATE_LINE,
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
  it("answers every WCAG 2.1 A and AA criterion and Section 508 provision", () => {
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

  const added = WCAG_CRITERIA.filter(({ since }) => since === "2.1").map(
    ({ name }) => name,
  );
  it.each(added)("must answer %s, which WCAG 2.1 added", (name) => {
    expect(readAssessment(withRow(name, () => [])).problems).toEqual([
      expect.stringContaining(`"${name}" has no row.`),
    ]);
  });

  it("lists the criteria WCAG 2.1 added, which the report leaves out", () => {
    const [, section] = source.split("\n## Criteria added in WCAG 2.1\n");
    const [body] = section.split("\n## ");
    expect([...body.matchAll(/^- (.+)$/gm)].map(([, name]) => name)).toEqual(
      added,
    );
  });

  it("reads a chapter's note whole, over every line of its paragraph", () => {
    const changed = replaced(
      "Notes: Alcove includes no hardware, so",
      "Notes: Alcove includes no hardware.\nSo",
    );
    const { notes, problems } = readAssessment(changed);
    expect(problems).toEqual([]);
    expect(notes.get("Chapter 4: Hardware")).toBe(
      "Notes: Alcove includes no hardware.\nSo one row answers the whole chapter.",
    );
  });

  // Section 501.1 excepts a web application from 502 and 503 only while it
  // conforms to WCAG 2.0 Level A and AA, which Tables 1 and 2 answer.
  it("claims the web exception only while no WCAG 2.0 criterion falls short", () => {
    const { answers, notes } = readAssessment(source);
    expect(notes.get("Chapter 5: Software")).toContain("excepts");
    const short = WCAG_CRITERIA.filter(
      ({ name, since }) =>
        since === "2.0" &&
        !["Supports", "Not Applicable"].includes(answers.get(name).level),
    );
    expect(short).toEqual([]);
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
      '"9.9.9 Unknown" is not a criterion this check lists.',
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
          /\| Report Date \| .* \|/,
          "| Report Date | 2026-02-30 |",
        ),
      'the Report Date "2026-02-30" is not a date written YYYY-MM-DD.',
    ],
    [
      "a missing contact",
      () => source.replace(/^\| Contact Information \|.*\n/m, ""),
      'does not state the Contact Information. Add a "Contact Information" row',
    ],
    [
      "a missing opening section",
      () => replaced("### Evaluation Methods Used", "### Methods"),
      'has no text under "### Evaluation Methods Used"',
    ],
    [
      "a chapter with no note",
      () =>
        replaced(
          "### Chapter 4: Hardware\n\nNotes: ",
          "### Chapter 4: Hardware\n\n",
        ),
      'there is no "Notes:" paragraph under "### Chapter 4: Hardware". Add one',
    ],
    [
      "a chapter whose note is empty",
      () =>
        source.replace(/^Notes: Alcove includes no hardware.*$/m, "Notes: "),
      'there is no "Notes:" paragraph under "### Chapter 4: Hardware". Add one',
    ],
    [
      "notes that open with no paragraph",
      () => replaced("### Notes\n\n", "### Notes\n\n- "),
      '"### Notes" does not start with a paragraph.',
    ],
    [
      "a missing chapter",
      () => replaced("### Chapter 4: Hardware\n", "### Hardware\n"),
      'there is no "Notes:" paragraph under "### Chapter 4: Hardware". Add one',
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
    const labels = [
      ...REPORTED_WCAG.map(({ name, label }) => [name, label]),
      ...SECTION_508_CHAPTERS.flatMap(({ criteria }) =>
        criteria.map((name) => [name, name]),
      ),
    ];
    for (const [name, label] of labels) {
      const { level, remark } = assessment.answers.get(name);
      const row = rows.find((cells) => cells?.[0] === label);
      expect(row?.slice(1), name).toEqual([level, remark]);
    }
  });

  it("answers WCAG 2.0 alone, saying where the criteria 2.1 added are answered", () => {
    const answered = report
      .split("\n")
      .map((line) => tableCells(line)?.[0].split(" ")[0]);
    for (const { name, since } of WCAG_CRITERIA)
      expect(answered.includes(name.split(" ")[0]), name).toBe(since === "2.0");
    expect(fields.get("Applicable Standards/Guidelines")).toContain(
      "| Web Content Accessibility Guidelines 2.0 | Level A (Yes), Level AA (Yes), Level AAA (No) |",
    );
    expect(fields.get("Notes")).toContain(
      "(ACCESSIBILITY.md#criteria-added-in-wcag-21). They are not part of this report.",
    );
    for (const [heading, text] of fields)
      if (heading !== "Notes")
        expect(text, heading).not.toMatch(
          /2\.1 Level|WCAG 2\.1|Guidelines 2\.1/,
        );
  });

  it("opens with the first paragraph of the source's Notes", () => {
    const [first] = assessment.sections.get("Notes").split("\n\n");
    expect(report).toContain(`\n\n**${first}** [Notes](#notes) says more.\n`);
    const changed = readAssessment(
      replaced(first, "This is a self-assessment made with a screen reader."),
    );
    expect(changed.problems).toEqual([]);
    const opening = renderReport(changed).split("\n## ")[0];
    expect(opening).toContain(
      "**This is a self-assessment made with a screen reader.**",
    );
    expect(opening).not.toContain(first);
  });

  /** The text of each `##` section, by its heading, in order. */
  const fields = new Map(
    report
      .split(/^## /m)
      .slice(1)
      .map((text) => {
        const [heading, ...body] = text.split("\n");
        return [heading, body.join("\n").trim()];
      }),
  );

  // The names below are typed out from the template, not read from the script.
  it("opens with the template's title, version line, and fields, in order", () => {
    const opening = report.slice(0, report.indexOf("\n## "));
    expect(opening).toContain(
      "\n# Alcove Accessibility Conformance Report\n\nRevised Section 508 Edition\n\n(Based on VPAT\u00ae Version 2.5Rev)\n",
    );
    expect(TEMPLATE_LINE).toBe("(Based on VPAT\u00ae Version 2.5Rev)");
    expect([...fields.keys()]).toEqual([
      "Name of Product/Version",
      "Report Date",
      "Product Description",
      "Contact Information",
      "Notes",
      "Evaluation Methods Used",
      "Applicable Standards/Guidelines",
      "Terms",
      "Summary",
      "WCAG 2.0 Report",
      "Revised Section 508 Report",
      "Evidence",
    ]);
  });

  it("fills in each field from the source", () => {
    expect([...DETAILS, ...SECTIONS].sort()).toEqual(
      FIELDS.map(({ name }) => name).sort(),
    );
    for (const name of DETAILS.filter((detail) => detail !== "Report Date"))
      expect(fields.get(name)).toBe(assessment.details.get(name));
    for (const name of SECTIONS)
      expect(fields.get(name)).toBe(assessment.sections.get(name));
    const dated = renderReport({
      ...assessment,
      details: new Map(assessment.details).set("Report Date", "2027-01-02"),
    });
    expect(dated).toContain("\n## Report Date\n\nJanuary 2, 2027\n");
  });

  it("defines each level in the template's words", () => {
    expect(LEVELS).toEqual({
      Supports:
        "The functionality of the product has at least one method that meets the criterion without known defects or meets with equivalent facilitation.",
      "Partially Supports":
        "Some functionality of the product does not meet the criterion.",
      "Does Not Support":
        "The majority of product functionality does not meet the criterion.",
      "Not Applicable": "The criterion is not relevant to the product.",
    });
    for (const [level, meaning] of Object.entries(LEVELS))
      expect(fields.get("Terms")).toContain(`- **${level}**: ${meaning}`);
    expect(fields.get("Notes")).toContain('"Partially Supports" is used more');
  });

  it("heads its tables, columns, and rows as the template does", () => {
    expect(COLUMNS).toEqual([
      "Criteria",
      "Conformance Level",
      "Remarks and Explanations",
    ]);
    const columns = `| ${COLUMNS.join(" | ")} |`;
    for (const heading of [
      "### Table 1: Success Criteria, Level A",
      "### Table 2: Success Criteria, Level AA",
    ])
      expect(report).toContain(`\n${heading}\n\n${columns}\n`);
    for (const { title } of SECTION_508_CHAPTERS)
      expect(report).toContain(
        `\n### ${title}\n\n${assessment.notes.get(title)}\n\n${columns}\n`,
      );
    expect(report).toContain("\n| 1.1.1 Non-text Content (Level A) |");
    expect(report).toContain("\n| 1.4.4 Resize text (Level AA) |");
    const cell = "Heading cell - no response required";
    expect(
      report
        .split("\n")
        .map((line) => tableCells(line))
        .filter((cells) => cells?.[1] === cell && cells[2] === cell)
        .map(([title]) => title),
    ).toEqual([
      "502 Interoperability with Assistive Technology",
      "502.3 Accessibility Services",
      "503 Applications",
      "503.4 User Controls for Captions and Audio Description",
      "504 Authoring Tools",
      "601.1 Scope",
      "602 Support Documentation",
      "603 Support Services",
    ]);
  });

  it("states whose marks it uses and shows the mark wherever it names them", () => {
    expect(MARK_LINE).toBe(
      '"Voluntary Product Accessibility Template" and "VPAT" are registered service marks of the Information Technology Industry Council (ITI).',
    );
    expect(report).toContain(`\n${MARK_LINE}\n`);
    expect(report.replace(MARK_LINE, "")).not.toMatch(/VPAT(?!\u00ae)/);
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

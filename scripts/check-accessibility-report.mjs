#!/usr/bin/env node
// Accessibility report check: `npm run check:accessibility-report`. The
// checked-in docs/ACCESSIBILITY_REPORT.md must be, byte for byte, what this
// script generates from docs/ACCESSIBILITY.md. `-- --write` regenerates it.
//
// The report names the VPAT, which the Information Technology Industry Council
// allows only for a report that keeps the template's Essential Requirements for
// Authors: the title, the fields and their names, the level definitions, the
// registered mark, and no standard outside the edition, so no criterion that
// WCAG 2.1 added. The names and definitions here are the template's own
// (Version 2.5Rev, Section 508 edition); a new version of it changes them here.
//
// The levels, the remarks, the date and the opening text all come from the
// source document; this script holds only the criteria the source must answer
// (WCAG_CRITERIA, SECTION_508_CHAPTERS), which of them the report prints
// (REPORTED_WCAG), and the page around them. It reads:
//
//   - every table in the source with a `Conformance` and a `Remarks` column,
//     its first column naming the criterion as listed here, and its `Level`
//     column, where it has one, the criterion's WCAG level;
//   - the two-column table under `## Conformance report` (DETAILS);
//   - the `###` sections under that heading (SECTIONS), copied whole, the first
//     paragraph of Notes also printed under the title;
//   - the `Notes:` paragraph under each chapter's `###` heading.
//
// Fails (exit 1), generating nothing, on a listed criterion with no row or two,
// a row naming no listed criterion, a level outside LEVELS, an empty remark, or
// a missing or malformed detail, section, or chapter note; and, checking, on a
// stale page. It cannot tell whether a level is right. `--root <tree>` reads
// another tree; exit 2 is a usage error.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { isCalendarDate } from "./check-expiry-dates.mjs";
import { stripFences } from "./lib/markdownFences.mjs";
import { firstDifference } from "./lib/regenerationChecks.mjs";

/** The self-assessment the report is generated from. */
export const SOURCE = "docs/ACCESSIBILITY.md";

/** The generated report. */
export const REPORT = "docs/ACCESSIBILITY_REPORT.md";

/** The command that rewrites the report. */
export const REGENERATE = "npm run check:accessibility-report -- --write";

/** The template the report is laid out by, as the template has its name shown. */
export const TEMPLATE_LINE = "(Based on VPAT\u00ae Version 2.5Rev)";

/** Who holds the marks the report uses, in the template's words. */
export const MARK_LINE =
  '"Voluntary Product Accessibility Template" and "VPAT" are registered service marks of the Information Technology Industry Council (ITI).';

/** The conformance levels, each with the template's definition word for word. */
export const LEVELS = {
  Supports:
    "The functionality of the product has at least one method that meets the criterion without known defects or meets with equivalent facilitation.",
  "Partially Supports":
    "Some functionality of the product does not meet the criterion.",
  "Does Not Support":
    "The majority of product functionality does not meet the criterion.",
  "Not Applicable": "The criterion is not relevant to the product.",
};

/** The columns of every criteria table, as the template names them. */
export const COLUMNS = [
  "Criteria",
  "Conformance Level",
  "Remarks and Explanations",
];

/** What the cells of a heading row hold, in the template's words. */
const HEADING_CELL = "Heading cell - no response required";

const wcag = (id, title, level, since = "2.0", title20 = title) => ({
  name: `${id} ${title}`,
  level,
  since,
  label: `${id} ${title20} (Level ${level})`,
});

/**
 * The WCAG 2.1 Level A and AA success criteria the source must answer: `name`
 * as it writes them, `since` the version adding each, and `label` as the report
 * writes one of WCAG 2.0, by that version's title.
 */
export const WCAG_CRITERIA = [
  wcag("1.1.1", "Non-text Content", "A"),
  wcag("1.2.1", "Audio-only and Video-only (Prerecorded)", "A"),
  wcag("1.2.2", "Captions (Prerecorded)", "A"),
  wcag("1.2.3", "Audio Description or Media Alternative (Prerecorded)", "A"),
  wcag("1.2.4", "Captions (Live)", "AA"),
  wcag("1.2.5", "Audio Description (Prerecorded)", "AA"),
  wcag("1.3.1", "Info and Relationships", "A"),
  wcag("1.3.2", "Meaningful Sequence", "A"),
  wcag("1.3.3", "Sensory Characteristics", "A"),
  wcag("1.3.4", "Orientation", "AA", "2.1"),
  wcag("1.3.5", "Identify Input Purpose", "AA", "2.1"),
  wcag("1.4.1", "Use of Color", "A"),
  wcag("1.4.2", "Audio Control", "A"),
  wcag("1.4.3", "Contrast (Minimum)", "AA"),
  wcag("1.4.4", "Resize Text", "AA", "2.0", "Resize text"),
  wcag("1.4.5", "Images of Text", "AA"),
  wcag("1.4.10", "Reflow", "AA", "2.1"),
  wcag("1.4.11", "Non-text Contrast", "AA", "2.1"),
  wcag("1.4.12", "Text Spacing", "AA", "2.1"),
  wcag("1.4.13", "Content on Hover or Focus", "AA", "2.1"),
  wcag("2.1.1", "Keyboard", "A"),
  wcag("2.1.2", "No Keyboard Trap", "A"),
  wcag("2.1.4", "Character Key Shortcuts", "A", "2.1"),
  wcag("2.2.1", "Timing Adjustable", "A"),
  wcag("2.2.2", "Pause, Stop, Hide", "A"),
  wcag("2.3.1", "Three Flashes or Below Threshold", "A"),
  wcag("2.4.1", "Bypass Blocks", "A"),
  wcag("2.4.2", "Page Titled", "A"),
  wcag("2.4.3", "Focus Order", "A"),
  wcag("2.4.4", "Link Purpose (In Context)", "A"),
  wcag("2.4.5", "Multiple Ways", "AA"),
  wcag("2.4.6", "Headings and Labels", "AA"),
  wcag("2.4.7", "Focus Visible", "AA"),
  wcag("2.5.1", "Pointer Gestures", "A", "2.1"),
  wcag("2.5.2", "Pointer Cancellation", "A", "2.1"),
  wcag("2.5.3", "Label in Name", "A", "2.1"),
  wcag("2.5.4", "Motion Actuation", "A", "2.1"),
  wcag("3.1.1", "Language of Page", "A"),
  wcag("3.1.2", "Language of Parts", "AA"),
  wcag("3.2.1", "On Focus", "A"),
  wcag("3.2.2", "On Input", "A"),
  wcag("3.2.3", "Consistent Navigation", "AA"),
  wcag("3.2.4", "Consistent Identification", "AA"),
  wcag("3.3.1", "Error Identification", "A"),
  wcag("3.3.2", "Labels or Instructions", "A"),
  wcag("3.3.3", "Error Suggestion", "AA"),
  wcag("3.3.4", "Error Prevention (Legal, Financial, Data)", "AA"),
  wcag("4.1.1", "Parsing", "A"),
  wcag("4.1.2", "Name, Role, Value", "A"),
  wcag("4.1.3", "Status Messages", "AA", "2.1"),
];

/** The criteria the report answers: those of WCAG 2.0. */
export const REPORTED_WCAG = WCAG_CRITERIA.filter(
  ({ since }) => since === "2.0",
);

const heading = (title) => ({ heading: title });

const chapter = (title, rows) => ({
  title,
  rows,
  criteria: rows.filter((row) => typeof row === "string"),
});

/**
 * The Revised Section 508 Standards' chapters as the template lays them out:
 * `rows` in its order, a provision by name or a {@link heading} row that takes
 * no answer, and `criteria` the provisions alone.
 */
export const SECTION_508_CHAPTERS = [
  chapter("Chapter 3: Functional Performance Criteria (FPC)", [
    "302.1 Without Vision",
    "302.2 With Limited Vision",
    "302.3 Without Perception of Color",
    "302.4 Without Hearing",
    "302.5 With Limited Hearing",
    "302.6 Without Speech",
    "302.7 With Limited Manipulation",
    "302.8 With Limited Reach and Strength",
    "302.9 With Limited Language, Cognitive, and Learning Abilities",
  ]),
  chapter("Chapter 4: Hardware", ["Chapter 4 Hardware"]),
  chapter("Chapter 5: Software", [
    "501.1 Scope - Incorporation of WCAG 2.0 AA",
    heading("502 Interoperability with Assistive Technology"),
    "502.2.1 User Control of Accessibility Features",
    "502.2.2 No Disruption of Accessibility Features",
    heading("502.3 Accessibility Services"),
    "502.3.1 Object Information",
    "502.3.2 Modification of Object Information",
    "502.3.3 Row, Column, and Headers",
    "502.3.4 Values",
    "502.3.5 Modification of Values",
    "502.3.6 Label Relationships",
    "502.3.7 Hierarchical Relationships",
    "502.3.8 Text",
    "502.3.9 Modification of Text",
    "502.3.10 List of Actions",
    "502.3.11 Actions on Objects",
    "502.3.12 Focus Cursor",
    "502.3.13 Modification of Focus Cursor",
    "502.3.14 Event Notification",
    "502.4 Platform Accessibility Features",
    heading("503 Applications"),
    "503.2 User Preferences",
    "503.3 Alternative User Interfaces",
    heading("503.4 User Controls for Captions and Audio Description"),
    "503.4.1 Caption Controls",
    "503.4.2 Audio Description Controls",
    heading("504 Authoring Tools"),
    "504.2 Content Creation or Editing",
    "504.2.1 Preservation of Information Provided for Accessibility in Format Conversion",
    "504.2.2 PDF Export",
    "504.3 Prompts",
    "504.4 Templates",
  ]),
  chapter("Chapter 6: Support Documentation and Services", [
    heading("601.1 Scope"),
    heading("602 Support Documentation"),
    "602.2 Accessibility and Compatibility Features",
    "602.3 Electronic Support Documentation",
    "602.4 Alternate Formats for Non-Electronic Support Documentation",
    heading("603 Support Services"),
    "603.2 Information on Accessibility and Compatibility Features",
    "603.3 Accommodation of Communication Needs",
  ]),
];

/** The source section holding the report's own details and opening text. */
export const REPORT_SECTION = "Conformance report";

/**
 * The report's opening fields by the template's names and in its order. A
 * `detail` is a row of the details table; the others are `###` sections under
 * REPORT_SECTION, copied whole.
 */
export const FIELDS = [
  { name: "Name of Product/Version", detail: true },
  { name: "Report Date", detail: true },
  { name: "Product Description" },
  { name: "Contact Information", detail: true },
  { name: "Notes" },
  { name: "Evaluation Methods Used" },
];

/** The rows of the details table. */
export const DETAILS = FIELDS.filter(({ detail }) => detail).map(
  ({ name }) => name,
);

/** The `###` sections under REPORT_SECTION. */
export const SECTIONS = FIELDS.filter(({ detail }) => !detail).map(
  ({ name }) => name,
);

/** What a chapter's note starts with, in the source and in the report. */
const NOTES = "Notes: ";

const DELIMITER_CELL = /^:?-+:?$/;

/** The cells of a table row, split at each `|` not written `\|`, or null. */
export function tableCells(line) {
  const text = line.trim();
  if (!/^\|.*(?<!\\)\|$/.test(text)) return null;
  return text
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim());
}

/**
 * The tables of `lines`, each as `{header, rows}` with a row `{cells, line}`,
 * `line` 1-based. A table is a header row, a delimiter row, and what follows.
 */
export function tablesIn(lines) {
  const tables = [];
  for (let at = 0; at + 1 < lines.length; at += 1) {
    const header = tableCells(lines[at]);
    const delimiter = tableCells(lines[at + 1]);
    if (!header || !delimiter?.every((cell) => DELIMITER_CELL.test(cell)))
      continue;
    const rows = [];
    let row = at + 2;
    for (; row < lines.length; row += 1) {
      const cells = tableCells(lines[row]);
      if (!cells) break;
      rows.push({ cells, line: row + 1 });
    }
    tables.push({ header, rows });
    at = row - 1;
  }
  return tables;
}

/**
 * The lines between the heading `heading` at `depth` and the next heading at
 * that depth or above, or null where there is no such heading.
 */
function sectionLines(lines, depth, heading) {
  const start = lines.indexOf(`${"#".repeat(depth)} ${heading}`);
  if (start === -1) return null;
  const after = lines.slice(start + 1);
  const end = after.findIndex((line) => {
    const marks = /^(#{1,6}) /.exec(line)?.[1];
    return marks !== undefined && marks.length <= depth;
  });
  return end === -1 ? after : after.slice(0, end);
}

/**
 * What the report is generated from, read out of the self-assessment's
 * Markdown: `answers` by criterion name, `details` by name, `sections` by
 * heading, `notes` by chapter title, and `problems`, each saying what to change
 * in the source.
 */
export function readAssessment(markdown) {
  const lines = stripFences(markdown, SOURCE).split("\n");
  const problems = [];
  const expected = new Map([
    ...WCAG_CRITERIA.map(({ name, level }) => [name, level]),
    ...SECTION_508_CHAPTERS.flatMap(({ criteria }) =>
      criteria.map((name) => [name, undefined]),
    ),
  ]);
  const levels = Object.keys(LEVELS)
    .map((level) => `"${level}"`)
    .join(", ");

  const answers = new Map();
  for (const { header, rows } of tablesIn(lines)) {
    const conformance = header.indexOf("Conformance");
    const remarks = header.indexOf("Remarks");
    if (conformance === -1 || remarks === -1) continue;
    const wcagLevel = header.indexOf("Level");
    for (const { cells, line } of rows) {
      const [name] = cells;
      const where = `${SOURCE}:${line}`;
      if (cells.length !== header.length) {
        problems.push(
          `${where}: the row for "${name}" has ${cells.length} cells and its table ${header.length} columns. Give it one cell for each column, writing a | inside a cell as \\|.`,
        );
        continue;
      }
      if (!expected.has(name)) {
        problems.push(
          `${where}: "${name}" is not a criterion this check lists. Write its number and title as scripts/check-accessibility-report.mjs lists them.`,
        );
        continue;
      }
      if (answers.has(name)) {
        problems.push(
          `${where}: "${name}" already has a row above. Keep one of the two.`,
        );
        continue;
      }
      const level = cells[conformance];
      const remark = cells[remarks];
      answers.set(name, { level, remark });
      if (level === "") {
        problems.push(
          `${where}: "${name}" has no conformance level. Fill in its Conformance cell with one of ${levels}.`,
        );
      } else if (!Object.hasOwn(LEVELS, level)) {
        problems.push(
          `${where}: "${name}" has the conformance level "${level}", which the report does not use. Change it to one of ${levels}.`,
        );
      }
      if (remark === "") {
        problems.push(
          `${where}: "${name}" has no remark. Say in its Remarks cell, in plain sentences, what the level rests on.`,
        );
      }
      if (
        wcagLevel !== -1 &&
        expected.get(name) !== undefined &&
        cells[wcagLevel] !== expected.get(name)
      ) {
        problems.push(
          `${where}: "${name}" is a Level ${expected.get(name)} criterion and its row says ${cells[wcagLevel]}. Correct its Level cell.`,
        );
      }
    }
  }
  for (const name of expected.keys()) {
    if (!answers.has(name)) {
      problems.push(
        `${SOURCE}: "${name}" has no row. Assess it and add a row to a table with Conformance and Remarks columns.`,
      );
    }
  }

  const notes = new Map();
  for (const { title } of SECTION_508_CHAPTERS) {
    const body = sectionLines(lines, 3, title) ?? [];
    const start = body.findIndex((line) => line.startsWith(NOTES.trim()));
    const end = body.findIndex((line, at) => at > start && line.trim() === "");
    const note =
      start === -1
        ? undefined
        : body
            .slice(start, end === -1 ? body.length : end)
            .join("\n")
            .trim();
    if (note === undefined || note === NOTES.trim()) {
      problems.push(
        `${SOURCE}: there is no "${NOTES.trim()}" paragraph under "### ${title}". Add one saying which parts of the product the chapter's answers cover.`,
      );
    }
    notes.set(title, note);
  }

  const details = new Map();
  const sections = new Map();
  const report = sectionLines(lines, 2, REPORT_SECTION);
  if (report === null) {
    problems.push(
      `${SOURCE}: there is no "## ${REPORT_SECTION}" section. Add it, with a table of ${DETAILS.join(", ")} and the sections ${SECTIONS.join(", ")}.`,
    );
    return { answers, details, sections, notes, problems };
  }
  for (const { rows } of tablesIn(report))
    for (const { cells } of rows) details.set(cells[0], cells[1] ?? "");
  for (const name of DETAILS) {
    if (!details.get(name)) {
      problems.push(
        `${SOURCE}: the table under "## ${REPORT_SECTION}" does not state the ${name}. Add a "${name}" row with its value.`,
      );
    }
  }
  const date = details.get("Report Date");
  if (date && !isCalendarDate(date)) {
    problems.push(
      `${SOURCE}: the Report Date "${date}" is not a date written YYYY-MM-DD. Set it to the day the assessment was last revised.`,
    );
  }
  for (const heading of SECTIONS) {
    const body = sectionLines(report, 3, heading)?.join("\n").trim();
    if (!body) {
      problems.push(
        `${SOURCE}: "## ${REPORT_SECTION}" has no text under "### ${heading}". Write it; the report copies it whole.`,
      );
    }
    sections.set(heading, body ?? "");
  }
  const notesText = sections.get("Notes");
  if (notesText && !/^[A-Z]/.test(notesText)) {
    problems.push(
      `${SOURCE}: "### Notes" does not start with a paragraph. Start it with a sentence saying who assessed the product and whether a screen reader was used; the report prints it under its title.`,
    );
  }
  return { answers, details, sections, notes, problems };
}

/** A YYYY-MM-DD date as a reader in the United States writes it. */
function writtenDate(date) {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-US", {
    dateStyle: "long",
    timeZone: "UTC",
  });
}

/** The report's Markdown for an assessment {@link readAssessment} read clean. */
export function renderReport({ answers, details, sections, notes }) {
  const row = (cells) => `| ${cells.join(" | ")} |`;
  const table = (header, rows) => [
    row(header),
    row(header.map(() => "---")),
    ...rows.map(row),
  ];
  const answer = (name, label = name) => {
    const { level, remark } = answers.get(name);
    return [label, level, remark];
  };
  const wcagTable = (wanted) =>
    table(
      COLUMNS,
      REPORTED_WCAG.filter(({ level }) => level === wanted).map(
        ({ name, label }) => answer(name, label),
      ),
    );
  const wcagNames = (wanted) =>
    REPORTED_WCAG.filter(({ level }) => level === wanted).map(
      ({ name }) => name,
    );
  const levels = Object.keys(LEVELS);
  const count = (names, level) =>
    String(names.filter((name) => answers.get(name).level === level).length);
  const field = ({ name, detail }) => {
    if (!detail) return sections.get(name);
    const value = details.get(name);
    return name === "Report Date" ? writtenDate(value) : value;
  };
  const [opening] = sections.get("Notes").split(/\n\s*\n/);

  return [
    "---",
    'title: "Alcove Accessibility Conformance Report"',
    "---",
    "",
    `<!-- Generated from ${SOURCE}. Edit that file, then run: ${REGENERATE} -->`,
    "",
    "# Alcove Accessibility Conformance Report",
    "",
    "Revised Section 508 Edition",
    "",
    TEMPLATE_LINE,
    "",
    `**${opening}** [Notes](#notes) says more.`,
    "",
    ...FIELDS.flatMap((entry) => [`## ${entry.name}`, "", field(entry), ""]),
    "## Applicable Standards/Guidelines",
    "",
    ...table(
      ["Standard/Guideline", "Included In Report"],
      [
        [
          "Web Content Accessibility Guidelines 2.0",
          "Level A (Yes), Level AA (Yes), Level AAA (No)",
        ],
        [
          "Revised Section 508 standards published January 18, 2017 and corrected January 22, 2018",
          "(Yes)",
        ],
      ],
    ),
    "",
    "## Terms",
    "",
    "These are the template's definitions of the conformance levels. [Notes](#notes) says where this report uses one more widely.",
    "",
    ...levels.map((level) => `- **${level}**: ${LEVELS[level]}`),
    "",
    "## Summary",
    "",
    ...table(
      ["Table", ...levels],
      [
        ["Table 1: WCAG 2.0 Level A", wcagNames("A")],
        ["Table 2: WCAG 2.0 Level AA", wcagNames("AA")],
        ...SECTION_508_CHAPTERS.map(({ title, criteria }) => [title, criteria]),
      ].map(([title, names]) => [
        title,
        ...levels.map((level) => count(names, level)),
      ]),
    ),
    "",
    "## WCAG 2.0 Report",
    "",
    "Notes: Tables 1 and 2 answer for the web application and the console only.",
    "",
    "### Table 1: Success Criteria, Level A",
    "",
    ...wcagTable("A"),
    "",
    "### Table 2: Success Criteria, Level AA",
    "",
    ...wcagTable("AA"),
    "",
    "## Revised Section 508 Report",
    "",
    ...SECTION_508_CHAPTERS.flatMap(({ title, rows }) => [
      `### ${title}`,
      "",
      notes.get(title),
      "",
      ...table(
        COLUMNS,
        rows.map((entry) =>
          typeof entry === "string"
            ? answer(entry)
            : [entry.heading, HEADING_CELL, HEADING_CELL],
        ),
      ),
      "",
    ]),
    "## Evidence",
    "",
    "The evidence for each level, and the gaps still open, are in the [accessibility self-assessment](ACCESSIBILITY.md) this report is generated from.",
    "",
    MARK_LINE,
    "",
  ].join("\n");
}

/** Why the checked-in report `committed` (null when absent) is stale, or null. */
export function staleReason(committed, generated) {
  if (committed === null)
    return `${REPORT} does not exist. Generate it with: ${REGENERATE}`;
  const difference = firstDifference(committed, generated);
  if (difference === null) return null;
  return `${REPORT} is not what ${SOURCE} generates (first difference at line ${difference.line}):\n    checked in: ${difference.committed}\n    generated:  ${difference.produced}\nMake the change in ${SOURCE}, then run: ${REGENERATE}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const write = args.includes("--write");
  const rootFlag = args.indexOf("--root");
  const known = args.filter(
    (arg, index) =>
      arg === "--write" ||
      arg === "--root" ||
      (rootFlag !== -1 && index === rootFlag + 1),
  );
  if (
    known.length !== args.length ||
    (rootFlag !== -1 && args[rootFlag + 1] === undefined)
  ) {
    console.error(
      "usage: node scripts/check-accessibility-report.mjs [--write] [--root <tree>]",
    );
    process.exit(2);
  }
  const root =
    rootFlag === -1
      ? resolve(dirname(fileURLToPath(import.meta.url)), "..")
      : resolve(args[rootFlag + 1]);

  const assessment = readAssessment(
    readFileSync(resolve(root, SOURCE), "utf8"),
  );
  if (assessment.problems.length > 0) {
    console.error(
      `Accessibility report check failed: ${REPORT} cannot be generated.\n`,
    );
    for (const problem of assessment.problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  const generated = renderReport(assessment);
  const path = resolve(root, REPORT);
  if (write) {
    writeFileSync(path, generated);
    console.log(`Wrote ${REPORT}.`);
  } else {
    const reason = staleReason(
      existsSync(path) ? readFileSync(path, "utf8") : null,
      generated,
    );
    if (reason !== null) {
      console.error(`Accessibility report check failed:\n\n${reason}`);
      process.exit(1);
    }
    console.log(
      `Accessibility report check passed: ${REPORT} is what ${SOURCE} generates, ${assessment.answers.size} criteria.`,
    );
  }
}

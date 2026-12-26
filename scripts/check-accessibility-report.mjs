#!/usr/bin/env node
// Accessibility report check: `npm run check:accessibility-report`. The
// checked-in docs/ACCESSIBILITY_REPORT.md must be, byte for byte, what this
// script generates from docs/ACCESSIBILITY.md. `-- --write` regenerates it.
//
// The levels, the remarks, the date and the opening text all come from the
// source document; this script holds only the criteria the report must answer
// (WCAG_CRITERIA, SECTION_508_CHAPTERS) and the page around them. It reads:
//
//   - every table in the source with a `Conformance` and a `Remarks` column,
//     its first column naming the criterion as listed here, and its `Level`
//     column, where it has one, the criterion's WCAG level;
//   - the two-column table under `## Conformance report` (DETAILS);
//   - the `###` sections under that heading (SECTIONS), copied whole.
//
// Fails (exit 1), generating nothing, on a listed criterion with no row or two,
// a row naming no listed criterion, a level outside LEVELS, an empty remark, or
// a missing or malformed detail or section; and, checking, on a stale page. It
// cannot tell whether a level is right. `--root <tree>` reads another tree;
// exit 2 is a usage error.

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

/** The conformance levels, each with its meaning as the report states it. */
export const LEVELS = {
  Supports:
    "The product meets the criterion, with no known failure, or meets it another way that serves the same users.",
  "Partially Supports":
    "Some of the product does not meet the criterion, or part of it has not been shown to. The remarks say which.",
  "Does Not Support": "Most of the product does not meet the criterion.",
  "Not Applicable": "The product has nothing the criterion governs.",
};

const wcag = (id, title, level, since = "2.0") => ({
  name: `${id} ${title}`,
  level,
  since,
});

/** The WCAG 2.1 Level A and AA success criteria, `since` the version adding each. */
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
  wcag("1.4.4", "Resize Text", "AA"),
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

/** The Revised Section 508 Standards' provisions the report answers, by chapter. */
export const SECTION_508_CHAPTERS = [
  {
    title: "Chapter 3: Functional Performance Criteria",
    criteria: [
      "302.1 Without Vision",
      "302.2 With Limited Vision",
      "302.3 Without Perception of Color",
      "302.4 Without Hearing",
      "302.5 With Limited Hearing",
      "302.6 Without Speech",
      "302.7 With Limited Manipulation",
      "302.8 With Limited Reach and Strength",
      "302.9 With Limited Language, Cognitive, and Learning Abilities",
    ],
  },
  {
    title: "Chapter 4: Hardware",
    criteria: ["Chapter 4 Hardware"],
  },
  {
    title: "Chapter 5: Software",
    criteria: [
      "501.1 Scope - Incorporation of WCAG 2.0 AA",
      "502.2.1 User Control of Accessibility Features",
      "502.2.2 No Disruption of Accessibility Features",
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
      "503.2 User Preferences",
      "503.3 Alternative User Interfaces",
      "503.4.1 Caption Controls",
      "503.4.2 Audio Description Controls",
      "504.2 Content Creation or Editing",
      "504.2.1 Preservation of Information Provided for Accessibility in Format Conversion",
      "504.2.2 PDF Export",
      "504.3 Prompts",
      "504.4 Templates",
    ],
  },
  {
    title: "Chapter 6: Support Documentation and Services",
    criteria: [
      "602.2 Accessibility and Compatibility Features",
      "602.3 Electronic Support Documentation",
      "602.4 Alternate Formats for Non-Electronic Support Documentation",
      "603.2 Information on Accessibility and Compatibility Features",
      "603.3 Accommodation of Communication Needs",
    ],
  },
];

/** The source section holding the report's own details and opening text. */
export const REPORT_SECTION = "Conformance report";

/** The rows of the details table, in the order the report shows them. */
export const DETAILS = ["Product", "Version", "Report date", "Contact"];

/** The `###` sections under REPORT_SECTION the report opens with, in order. */
export const SECTIONS = [
  "About this report",
  "What the report covers",
  "How it was evaluated",
];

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
 * heading, and `problems`, each saying what to change in the source.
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
          `${where}: "${name}" is not a criterion the report lists. Write its number and title as scripts/check-accessibility-report.mjs lists them.`,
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

  const details = new Map();
  const sections = new Map();
  const report = sectionLines(lines, 2, REPORT_SECTION);
  if (report === null) {
    problems.push(
      `${SOURCE}: there is no "## ${REPORT_SECTION}" section. Add it, with a table of ${DETAILS.join(", ")} and the sections ${SECTIONS.join(", ")}.`,
    );
    return { answers, details, sections, problems };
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
  const date = details.get("Report date");
  if (date && !isCalendarDate(date)) {
    problems.push(
      `${SOURCE}: the Report date "${date}" is not a date written YYYY-MM-DD. Set it to the day the assessment was last revised.`,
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
  return { answers, details, sections, problems };
}

/** The report's Markdown for an assessment {@link readAssessment} read clean. */
export function renderReport({ answers, details, sections }) {
  const row = (cells) => `| ${cells.join(" | ")} |`;
  const table = (header, rows) => [
    row(header),
    row(header.map(() => "---")),
    ...rows.map(row),
  ];
  const criteriaTable = (criteria) =>
    table(
      ["Criteria", "Conformance level", "Remarks and explanations"],
      criteria.map(({ name, label = name }) => {
        const { level, remark } = answers.get(name);
        return [label, level, remark];
      }),
    );
  const wcagAt = (wanted) =>
    WCAG_CRITERIA.filter(({ level }) => level === wanted).map(
      ({ name, since }) => ({
        name,
        label: since === "2.0" ? name : `${name} (added in WCAG ${since})`,
      }),
    );
  const groups = [
    ["WCAG 2.1 Level A", wcagAt("A")],
    ["WCAG 2.1 Level AA", wcagAt("AA")],
    ...SECTION_508_CHAPTERS.map(({ title, criteria }) => [
      title,
      criteria.map((name) => ({ name })),
    ]),
  ];
  const levels = Object.keys(LEVELS);
  const count = (criteria, level) =>
    String(
      criteria.filter(({ name }) => answers.get(name).level === level).length,
    );
  const [levelA, levelAa, ...chapters] = groups;

  return [
    "---",
    'title: "Accessibility Conformance Report"',
    "---",
    "",
    `<!-- Generated from ${SOURCE}. Edit that file, then run: ${REGENERATE} -->`,
    "",
    "# Accessibility Conformance Report",
    "",
    "Revised Section 508 edition, self-assessed.",
    "",
    ...table(
      ["Detail", "Value"],
      DETAILS.map((name) => [name, details.get(name)]),
    ),
    "",
    ...SECTIONS.flatMap((heading) => [
      `## ${heading}`,
      "",
      sections.get(heading),
      "",
    ]),
    "## Standards covered",
    "",
    ...table(
      ["Standard", "What this report answers"],
      [
        [
          "Web Content Accessibility Guidelines (WCAG) 2.0",
          "Level A and Level AA, which the Revised Section 508 Standards incorporate",
        ],
        [
          "Web Content Accessibility Guidelines (WCAG) 2.1",
          "Level A and Level AA; the criteria 2.1 added are marked, and go beyond what Section 508 requires",
        ],
        [
          "Revised Section 508 Standards (36 CFR Part 1194, Appendices A and C)",
          "Chapters 3, 4, 5, and 6",
        ],
      ],
    ),
    "",
    "## What the levels mean",
    "",
    ...levels.map((level) => `- **${level}**: ${LEVELS[level]}`),
    "",
    "## Summary",
    "",
    ...table(
      ["Table", ...levels],
      groups.map(([title, criteria]) => [
        title,
        ...levels.map((level) => count(criteria, level)),
      ]),
    ),
    "",
    "## WCAG 2.1 criteria",
    "",
    "These tables answer for the web application and the console. The command line application is answered under Chapter 3 and Chapter 5.",
    "",
    "### Level A",
    "",
    ...criteriaTable(levelA[1]),
    "",
    "### Level AA",
    "",
    ...criteriaTable(levelAa[1]),
    "",
    "## Revised Section 508 Standards",
    "",
    ...chapters.flatMap(([title, criteria]) => [
      `### ${title}`,
      "",
      ...criteriaTable(criteria),
      "",
    ]),
    "## Evidence",
    "",
    "The evidence for each level, and the gaps still open, are in the [accessibility self-assessment](ACCESSIBILITY.md) this report is generated from.",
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

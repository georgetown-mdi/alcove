#!/usr/bin/env node
// Makes a Dependabot pull request's title and body pass
// scripts/check-pr-checklist.mjs, which `gh pr ready` is gated on:
// `node .claude/scripts/prepare-dependabot-pr.mjs <number> --security <text>
// [--docs <text>] [--title <text>] [--apply]`.
// Prints the title and body it would set; `--apply` sets them. A pull request
// Dependabot did not open is refused.
//
// `--security` is the resolution of the Security review line, a judgment on the
// head this reads, so it has no default. `--docs` replaces the default "no
// documented behavior changed", which is false when the bump moves a version a
// page states. `--title` replaces the title chosen from Dependabot's own.
//
// The checklist lines come from .github/PULL_REQUEST_TEMPLATE.md, and
// Dependabot's text stays below them. Run it again after a push: it replaces
// the checklist at the top of the body and keeps the rest. That checklist's
// Docs and CHANGELOG.md resolutions are carried over, hand edits included,
// unless `--docs` replaces the Docs one. The Security review line is always
// written from `--security` and the current head.
//
// Exit 0 printed or applied, 1 refused or `gh` failed, 2 on a usage error.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import {
  REQUIRED_LINES,
  bodyViolations,
  prFromJson,
  stripHtmlComments,
  titleViolations,
} from "../../scripts/check-pr-checklist.mjs";

export const USAGE =
  "usage: node .claude/scripts/prepare-dependabot-pr.mjs <number> --security <text> [--docs <text>] [--title <text>] [--apply]\n" +
  '  --security  how the Security review line is resolved: the review done, or "n/a: <reason>"\n' +
  '  --docs      how the Docs line is resolved, when "no documented behavior changed" is not true.\n' +
  "              Without it, the one in the body's checklist is kept; CHANGELOG.md's is always kept\n" +
  "  --title     the title to set, when the one chosen from Dependabot's does not serve\n" +
  "  --apply     set the title and body; without it they are only printed";

const DEPENDABOT_LOGIN = "dependabot[bot]";

const TEMPLATE = fileURLToPath(
  new URL("../../.github/PULL_REQUEST_TEMPLATE.md", import.meta.url),
);

const DOCS_DEFAULT = "n/a: no documented behavior changed (a dependency bump)";
const CHANGELOG_RESOLUTION =
  "n/a: not a major feature or breaking change (a dependency bump)";

/** The most characters GitHub takes in a pull request body. */
export const BODY_LIMIT = 65536;

const CUT_NOTE =
  "\n\n(The rest of Dependabot's text was cut to fit GitHub's length limit.)\n";

// Its own `## ` heading ends the Checklist section, so a `- [ ]` line in a
// quoted release note is not read as one of the checklist's.
const DESCRIPTION_HEADING = "## Dependabot's description";

const GROUPED =
  /^Bump the (\S+) group(?: across \d+ director(?:y|ies)| in \/\S*)? with (\d+) updates?$/;
const SINGLE = /^Bump (\S+) from (\S+) to (\S+)(?: (?:in|across) .+)?$/;
const DIRECTORY = / in (\/\S+)$/;

/** `directory`, then each shorter run of its last segments. */
function pathEndings(directory) {
  const segments = directory.split("/").filter(Boolean);
  return [
    directory,
    ...segments.slice(1).map((_, index) => segments.slice(index + 1).join("/")),
  ];
}

/** Shorter forms of a title Dependabot wrote, the most informative first. */
function shorterTitles(title) {
  const grouped = GROUPED.exec(title);
  if (grouped !== null) {
    const [, group, count] = grouped;
    return [
      `Bump the ${group} group with ${count} updates`,
      `Bump the ${group} group`,
    ];
  }
  const single = SINGLE.exec(title);
  if (single === null) return [];
  const [, name, from, to] = single;
  const directory = DIRECTORY.exec(title)?.[1];
  const shortName = name.split("/").at(-1);
  return [
    ...(directory === undefined
      ? []
      : pathEndings(directory).map(
          (ending) => `Bump ${shortName} to ${to} in ${ending}`,
        )),
    ...(directory === undefined
      ? []
      : [`Bump ${name} to ${to} in ${directory}`]),
    `Bump ${name} from ${from} to ${to}`,
    `Bump ${name} to ${to}`,
    `Bump ${name}`,
    `Bump ${shortName} to ${to}`,
    `Bump ${shortName}`,
  ];
}

/**
 * `title` when it fits the budget of pull request `number`, else its first
 * shorter form that fits, or null when none does. Backticks are dropped: the
 * title becomes a commit subject, which takes no markdown.
 */
export function fittingTitle(title, number) {
  const plain = title.replaceAll("`", "");
  return (
    [plain, ...shorterTitles(plain)].find(
      (candidate) => titleViolations(candidate, number).length === 0,
    ) ?? null
  );
}

const oneLine = (text) => text.replace(/\s+/g, " ").trim();

/** The REQUIRED_LINES name of the checklist line labelled `label`. */
const requiredName = (label) =>
  REQUIRED_LINES.find(({ prefix }) =>
    label.replaceAll("`", "").startsWith(prefix),
  )?.name;

/**
 * The template's Checklist section with every line checked and resolved.
 * `resolutions` maps a REQUIRED_LINES name to its clause. Throws on a template
 * line it has no resolution for.
 */
export function resolvedChecklist(template, resolutions, sha) {
  const [, section = ""] = stripHtmlComments(template).split("## Checklist\n");
  const lines = section.split("\n").filter((line) => line.startsWith("- [ ] "));
  const resolved = lines.map((line) => {
    const label = line.slice("- [ ] ".length).split(" -- ")[0];
    const resolution = resolutions[requiredName(label)];
    if (resolution === undefined) {
      throw new Error(
        `the pull request template has a checklist line this script does not resolve: "${label}". Add its resolution to .claude/scripts/prepare-dependabot-pr.mjs.`,
      );
    }
    return `- [x] ${label.replace("<sha>", sha)} -- ${oneLine(resolution)}`;
  });
  return ["## Checklist", "", ...resolved].join("\n");
}

/**
 * The lines of the checklist `body` opens with, none when it opens otherwise,
 * and the text that stays below it.
 */
function splitBody(body) {
  const lines = body.replace(/\r\n?/g, "\n").trim().split("\n");
  if (lines[0].trim() !== "## Checklist") {
    return {
      checklist: [],
      below: `${DESCRIPTION_HEADING}\n\n${lines.join("\n")}`,
    };
  }
  const found = lines.findIndex(
    (line, index) =>
      index > 0 && line.trim() !== "" && !/^- \[[ xX]\] /.test(line),
  );
  const end = found === -1 ? lines.length : found;
  return {
    checklist: lines.slice(0, end),
    below: lines.slice(end).join("\n"),
  };
}

/** The resolutions in the checklist `body` opens with, by REQUIRED_LINES name. */
function writtenResolutions(body) {
  return Object.fromEntries(
    splitBody(body).checklist.flatMap((line) => {
      const item = /^- \[[ xX]\] (.*?)\s--\s+(\S.*)$/.exec(line);
      return item === null ? [] : [[requiredName(item[1]), item[2]]];
    }),
  );
}

/** The checklist above the pull request's own text, within BODY_LIMIT. */
export function preparedBody(checklist, body) {
  const whole = `${checklist}\n\n${splitBody(body).below}`;
  if (whole.length <= BODY_LIMIT) return whole;
  const room = whole.slice(0, BODY_LIMIT - CUT_NOTE.length);
  return room.slice(0, room.lastIndexOf("\n")) + CUT_NOTE;
}

/**
 * The title and body for the pull request in `json`, the API's
 * `repos/{owner}/{repo}/pulls/{number}` answer. Throws, saying why, when
 * Dependabot did not open it or the result would fail the checklist check.
 */
export function prepare(json, template, { security, docs, title }) {
  const read = prFromJson(json);
  if (read.error !== undefined) {
    throw new Error(`gh's answer could not be used: ${read.error}.`);
  }
  const { pr } = read;
  const author = JSON.parse(json).user?.login;
  if (author !== DEPENDABOT_LOGIN) {
    throw new Error(
      `#${pr.number} was opened by ${author ?? "an unnamed account"}, not Dependabot. Write its description by hand from .github/PULL_REQUEST_TEMPLATE.md.`,
    );
  }
  const chosen = title ?? fittingTitle(pr.title, pr.number);
  if (chosen === null) {
    throw new Error(
      `no shorter form of "${pr.title}" fits the title budget. Pass one with --title.`,
    );
  }
  const written = writtenResolutions(pr.body);
  const checklist = resolvedChecklist(
    template,
    {
      Docs: docs ?? written.Docs ?? DOCS_DEFAULT,
      Changelog: written.Changelog ?? CHANGELOG_RESOLUTION,
      "Security review": security,
    },
    pr.headSha.slice(0, 9),
  );
  const body = preparedBody(checklist, pr.body);
  const violations = [
    ...titleViolations(chosen, pr.number),
    ...bodyViolations(body, pr.headSha),
  ];
  if (violations.length > 0) {
    throw new Error(
      `the result would fail scripts/check-pr-checklist.mjs:\n  ${violations.join("\n  ")}`,
    );
  }
  return { title: chosen, body };
}

/** The command line as options, or null when it is not one USAGE describes. */
export function readArguments(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        security: { type: "string" },
        docs: { type: "string" },
        title: { type: "string" },
        apply: { type: "boolean", default: false },
      },
    });
  } catch {
    return null;
  }
  const { positionals, values } = parsed;
  if (positionals.length !== 1 || !/^[1-9]\d*$/.test(positionals[0])) {
    return null;
  }
  if (values.security === undefined) return null;
  return { number: positionals[0], ...values };
}

/** Runs the command line; `gh` takes gh's arguments and its stdin. */
export function main(argv, gh) {
  const options = readArguments(argv);
  if (options === null) return { status: 2, stderr: USAGE };
  const { number, apply } = options;
  try {
    const { title, body } = prepare(
      gh(["api", `repos/{owner}/{repo}/pulls/${number}`]),
      readFileSync(TEMPLATE, "utf8"),
      options,
    );
    if (!apply) {
      return {
        status: 0,
        stdout: `Title: ${title}\n\n${body}`,
        stderr: `#${number} was not changed. Run again with --apply to set this title and body.`,
      };
    }
    gh(["pr", "edit", number, "--title", title, "--body-file", "-"], body);
    return { status: 0, stdout: `Set the title and body of #${number}.` };
  } catch (error) {
    return { status: 1, stderr: `prepare-dependabot-pr: ${error.message}` };
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { status, stdout, stderr } = main(
    process.argv.slice(2),
    (args, input) =>
      execFileSync("gh", args, {
        encoding: "utf8",
        input,
        maxBuffer: 16 * 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
      }),
  );
  if (stdout !== undefined) console.log(stdout);
  if (stderr !== undefined) console.error(stderr);
  process.exitCode = status;
}

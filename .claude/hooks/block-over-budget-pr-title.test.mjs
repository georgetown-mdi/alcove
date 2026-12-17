import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { titleViolations } from "../../scripts/check-pr-checklist.mjs";
import {
  BODY_MAX_WORDS,
  BODY_WRAP_COLUMNS,
} from "../scripts/format-squash-message.mjs";
import {
  SUBJECT_LIMIT,
  subjectBudget,
} from "../../scripts/lib/squashSubjectBudget.mjs";

const HOOK = fileURLToPath(
  new URL("./block-over-budget-pr-title.mjs", import.meta.url),
);

/** The budget for a pull request whose number is not known yet. */
const UNNUMBERED_BUDGET = subjectBudget(null);

// Run the hook as a real subprocess with a synthesized PreToolUse payload on
// stdin, the way Claude Code invokes it. Exit 0 allows the Bash call, exit 2
// blocks it and feeds stderr back to Claude, so both are expected outcomes here
// and neither may throw.
function runHook(payload) {
  const { status, stderr } = spawnSync("node", [HOOK], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  return { status, stderr };
}

function verdict(command) {
  return runHook({ tool_name: "Bash", tool_input: { command } });
}

function expectBlocked(commands) {
  for (const command of commands) {
    const { status, stderr } = verdict(command);
    expect(status, command).toBe(2);
    expect(stderr, command).toContain("block-over-budget-pr-title");
  }
}

function expectAllowed(commands) {
  for (const command of commands) {
    expect(verdict(command).status, command).toBe(0);
  }
}

/** A title of exactly `length` characters, holding no character to quote. */
function title(length) {
  return "T".repeat(length);
}

describe("block-over-budget-pr-title hook", () => {
  it("holds the budget CONTRIBUTING.md quotes for a title", () => {
    expect(UNNUMBERED_BUDGET).toBe(42);
    const contributing = readFileSync(
      new URL("../../CONTRIBUTING.md", import.meta.url),
      "utf8",
    );
    expect(contributing).toContain(`roughly ${UNNUMBERED_BUDGET} characters`);
    expect(contributing).toContain(`${SUBJECT_LIMIT} characters or fewer`);
  });

  it("ignores tools other than Bash", () => {
    const { status } = runHook({
      tool_name: "Agent",
      tool_input: { prompt: `gh pr create --title "${title(80)}"` },
    });
    expect(status).toBe(0);
  });

  it("blocks an over-budget title on create and on edit", () => {
    expectBlocked([
      `gh pr create --title "${title(UNNUMBERED_BUDGET + 1)}" --body ok`,
      `gh pr edit --title "${title(80)}"`,
      `gh pr new --title "${title(80)}"`,
      `git push -u origin work && gh pr create --title "${title(80)}"`,
    ]);
  });

  it("names the measured length, the budget and the squash subject", () => {
    const { stderr } = verdict(`gh pr create --title "${title(57)}"`);
    expect(stderr).toContain("57 characters");
    expect(stderr).toContain(`budget is ${UNNUMBERED_BUDGET}`);
    expect(stderr).toContain("squash-merges");
    expect(stderr).toContain(" (#NNNN)");
    expect(stderr).toContain("no number yet");
  });

  it("allows a title that fits, at the boundary and under it", () => {
    expectAllowed([
      `gh pr create --title "${title(UNNUMBERED_BUDGET)}"`,
      `gh pr create --title "${title(1)}" --body "a body"`,
      "gh pr create --fill",
    ]);
  });

  it("reads the title flag in every form gh takes it", () => {
    expectBlocked([
      `gh pr create --title="${title(80)}"`,
      `gh pr create -t "${title(80)}"`,
      `gh pr create -t="${title(80)}"`,
      `gh pr create -t${title(80)}`,
      `gh pr create -t"${title(80)}"`,
    ]);
  });

  it("reads a structural word written quoted", () => {
    expectBlocked([
      `"gh" pr create --title "${title(80)}"`,
      `gh pr "create" --title "${title(80)}"`,
      `gh pr create "--title" "${title(80)}"`,
      `gh pr create "--title=${title(80)}"`,
    ]);
  });

  it("counts a quote character the title itself holds", () => {
    const written = `Don't ${title(UNNUMBERED_BUDGET - 5)}`;
    expect(written.length).toBe(UNNUMBERED_BUDGET + 1);
    expect(written.replaceAll("'", "").length).toBe(UNNUMBERED_BUDGET);
    expectBlocked([
      `gh pr create --title "${written}"`,
      `gh pr create --title="${written}"`,
      `"gh" "pr" "create" "--title" "${written}"`,
    ]);
  });

  it("takes the exact suffix from the pull request an edit names", () => {
    const budget = subjectBudget(928);
    expect(budget).toBe(UNNUMBERED_BUDGET + 1);
    expectAllowed([
      `gh pr edit 928 --title "${title(budget)}"`,
      `gh pr edit https://github.com/georgetown-mdi/alcove/pull/928 --title "${title(budget)}"`,
    ]);
    expectBlocked([`gh pr edit 928 --title "${title(budget + 1)}"`]);
    expect(verdict(`gh pr edit 928 --title "${title(80)}"`).stderr).toContain(
      " (#928)",
    );
  });

  it("leaves every other command alone", () => {
    expectAllowed([
      `gh issue create --title "${title(80)}"`,
      `gh project item-create 10 --title "${title(80)}"`,
      `gh pr list --search "${title(80)}"`,
      `git commit -m "${title(80)}"`,
      `echo "gh pr create --title ${title(80)}"`,
    ]);
  });

  it("does not read a command quoted inside another flag's value", () => {
    expectAllowed([
      `gh pr create --title "Short enough" --body "run gh pr create --title '${title(80)}'"`,
    ]);
  });

  it("leaves a shorthand cluster to the checklist run, as its header states", () => {
    expectAllowed([`gh pr create -dt "${title(80)}"`]);
  });

  it("allows a malformed or absent payload rather than wedging Bash", () => {
    const { status } = spawnSync("node", [HOOK], {
      input: "not json",
      encoding: "utf8",
    });
    expect(status).toBe(0);
    expect(runHook({ tool_name: "Bash", tool_input: {} }).status).toBe(0);
    expect(runHook({ tool_name: "Bash" }).status).toBe(0);
    expectAllowed(["gh pr create --title", "gh pr", "gh pr create"]);
  });
});

// Two readers measure one budget: this hook when the title is written, and the
// PR checklist check on the open pull request. A title one of them accepts and
// the other fails costs a red run and a retitle, so the boundary itself is
// pinned across both.
describe("the readers of the subject budget", () => {
  const PR = "1274";
  const budget = subjectBudget(PR);

  it("agree on a title of exactly the budget", () => {
    const fitting = title(budget);
    expect(verdict(`gh pr edit ${PR} --title "${fitting}"`).status).toBe(0);
    expect(titleViolations(fitting, PR)).toEqual([]);
  });

  it("agree on a title one character over the budget", () => {
    const overlong = title(budget + 1);
    expect(verdict(`gh pr edit ${PR} --title "${overlong}"`).status).toBe(2);
    expect(titleViolations(overlong, PR)).toHaveLength(1);
  });
});

/** `count` words of prose wrapped under the body width, as body lines. */
function bodyOf(count) {
  const words = Array.from({ length: count }, (_, index) => `word${index}`);
  const lines = [];
  for (let at = 0; at < words.length; at += 8) {
    lines.push(words.slice(at, at + 8).join(" "));
  }
  return lines.join("\n");
}

/** A body of the word count whose lines are all wider than the wrap column. */
function wideBody(count) {
  const words = Array.from({ length: count }, (_, index) => `word${index}`);
  return words.join(" ");
}

function fencedBody(body) {
  return `\`\`\`\n${body}\n\`\`\``;
}

function heredoc(delimiter, text) {
  return `<<'${delimiter}'\n${text}\n${delimiter}`;
}

describe("the squash comment check", () => {
  const OVER = fencedBody(bodyOf(BODY_MAX_WORDS + 1));
  const AT_LIMIT = fencedBody(bodyOf(BODY_MAX_WORDS));
  const WIDE = fencedBody(wideBody(20));

  it("blocks a fenced body over the word budget, in every way it is posted", () => {
    expectBlocked([
      `gh pr comment 12 --body '${OVER}'`,
      `gh pr comment 12 --body "${OVER}"`,
      `gh pr comment 12 -b '${OVER}'`,
      `gh pr comment 12 --body='${OVER}'`,
      `gh pr comment 12 --body-file - ${heredoc("EOF", OVER)}`,
      `gh pr comment 12 -F - ${heredoc("EOF", OVER)}`,
      `cat <<'EOF' | gh pr comment 12 --body-file -\n${OVER}\nEOF`,
      `gh pr comment 12 --body "$(cat ${heredoc("EOF", OVER)}\n)"`,
      `gh pr comment 12 \\\n  --body-file - ${heredoc("EOF", OVER)}`,
      `git push && gh pr comment 12 --body-file - ${heredoc("EOF", OVER)}`,
    ]);
  });

  it("reads a heredoc body holding quotes and a double-quoted one", () => {
    const quoted = fencedBody(`it's "quoted" ${bodyOf(BODY_MAX_WORDS + 1)}`);
    expectBlocked([
      `gh pr comment 12 --body-file - ${heredoc("EOF", quoted)}`,
      `gh pr comment 12 --body "$(cat ${heredoc("EOF", quoted)}\n)"`,
    ]);
  });

  it("names the word count and the budget, and not the normalizer", () => {
    const { stderr } = verdict(`gh pr comment 12 --body '${OVER}'`);
    expect(stderr).toContain(`${BODY_MAX_WORDS + 1} words`);
    expect(stderr).toContain(
      `Shorten the body to ${BODY_MAX_WORDS} words or fewer`,
    );
    expect(stderr).not.toContain("format-squash-message.mjs");
  });

  it("names the normalizer when a line is too wide to wrap as written", () => {
    const { stderr } = verdict(`gh pr comment 12 --body '${WIDE}'`);
    expect(stderr).toContain("format-squash-message.mjs");
  });

  it("blocks a fenced body with a line wider than the wrap column", () => {
    const { status, stderr } = verdict(`gh pr comment 12 --body '${WIDE}'`);
    expect(status).toBe(2);
    expect(stderr).toContain(`wider than ${BODY_WRAP_COLUMNS} columns`);
    expectBlocked([
      `gh pr comment 12 --body-file - ${heredoc("EOF", WIDE)}`,
      `gh pr comment 12 --body "$(cat ${heredoc("EOF", WIDE)}\n)"`,
    ]);
  });

  it("allows a fenced body at the word budget and within the wrap", () => {
    expectAllowed([
      `gh pr comment 12 --body '${AT_LIMIT}'`,
      `gh pr comment 12 --body-file - ${heredoc("EOF", AT_LIMIT)}`,
      `gh pr comment 12 --body "$(cat ${heredoc("EOF", AT_LIMIT)}\n)"`,
    ]);
  });

  it("reads the body of a file the call names, and skips one it cannot read", () => {
    const scratch = mkdtempSync(join(tmpdir(), "squash-comment-hook-"));
    try {
      const over = join(scratch, "over.md");
      const fine = join(scratch, "fine.md");
      writeFileSync(over, `${OVER}\n`);
      writeFileSync(fine, `${AT_LIMIT}\n`);
      expectBlocked([
        `gh pr comment 12 --body-file ${over}`,
        `gh pr comment 12 -F ${over}`,
        `gh pr comment 12 --body-file=${over}`,
      ]);
      expectAllowed([
        `gh pr comment 12 --body-file ${fine}`,
        `gh pr comment 12 --body-file ${join(scratch, "missing.md")}`,
      ]);
      const relative = runHook({
        tool_name: "Bash",
        cwd: scratch,
        tool_input: { command: "gh pr comment 12 --body-file over.md" },
      });
      expect(relative.status).toBe(2);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("leaves a comment that is not one fenced block alone", () => {
    const prose = bodyOf(BODY_MAX_WORDS * 3);
    expectAllowed([
      `gh pr comment 12 --body '${prose}'`,
      `gh pr comment 12 --body-file - ${heredoc("EOF", prose)}`,
      `gh pr comment 12 --body 'Notes first.\n${OVER}'`,
      `gh pr comment 12 --body '${OVER}\nand a closing remark'`,
      `gh pr comment 12 --body-file - ${heredoc("EOF", `Notes\n${OVER}`)}`,
    ]);
  });

  it("leaves other commands and unreadable bodies alone", () => {
    expectAllowed([
      `gh issue comment 12 --body '${OVER}'`,
      `gh pr review 12 --body '${OVER}'`,
      `echo 'gh pr comment 12 --body ${OVER}'`,
      "node .claude/scripts/format-squash-message.mjs draft.md --fenced | gh pr comment 12 --body-file -",
      `gh pr comment 12 --body-file - <<<'${OVER}'`,
      "gh pr comment 12 --body-file -",
      "gh pr comment 12 --body",
      "gh pr comment 12",
    ]);
  });

  it("reads only the invocation's own flags", () => {
    expectAllowed([
      `gh pr comment 12 --body '${AT_LIMIT}' && gh issue create --body '${OVER}'`,
      `gh pr view 12 --json body && gh pr comment 12 --body '${AT_LIMIT}'`,
    ]);
  });

  it("leaves a body file the same call writes first unmeasured", () => {
    const scratch = mkdtempSync(join(tmpdir(), "squash-comment-hook-"));
    try {
      writeFileSync(join(scratch, "sq.md"), `${OVER}\n`);
      const inScratch = (command) =>
        runHook({
          tool_name: "Bash",
          cwd: scratch,
          tool_input: { command },
        }).status;
      const post = "gh pr comment 12 --body-file sq.md";
      expect(inScratch(post)).toBe(2);
      for (const writer of [
        `cat > sq.md <<'EOF'\n${fencedBody("short")}\nEOF`,
        `cat >> sq.md <<'EOF'\n${fencedBody("short")}\nEOF`,
        `cat >sq.md <<'EOF'\n${fencedBody("short")}\nEOF`,
        `echo short>sq.md`,
        `printf short | tee sq.md`,
        `printf short | tee -a other.md sq.md`,
        `cat > ${join(scratch, "sq.md")} <<'EOF'\nshort\nEOF`,
      ]) {
        expect(inScratch(`${writer}\n${post}`), writer).toBe(0);
        expect(inScratch(`${writer} && ${post}`), writer).toBe(0);
      }
      expect(inScratch(`echo ok > other.md; ${post}`)).toBe(2);
      expect(inScratch(`echo ok 2>&1; ${post}`)).toBe(2);
      expect(inScratch(`echo '> sq.md'; ${post}`)).toBe(2);
      expect(inScratch(`${post}; echo short > sq.md`)).toBe(2);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("ties --body-file - only to a heredoc that feeds the comment", () => {
    expectAllowed([
      `cat > draft.md ${heredoc("EOF", OVER)}\nnode build.mjs | gh pr comment 12 --body-file -`,
      `cat > draft.md ${heredoc("EOF", OVER)}\ngh pr comment 12 --body-file -`,
      `node make.mjs <<'EOF' | gh pr comment 12 --body-file -\n${OVER}\nEOF`,
    ]);
    expectBlocked([
      `cat > draft.md ${heredoc("A", AT_LIMIT)}\ncat <<'B' | gh pr comment 12 --body-file -\n${OVER}\nB`,
      `cat - <<'EOF' | gh pr comment 12 --body-file -\n${OVER}\nEOF`,
      `cat > draft.md ${heredoc("A", AT_LIMIT)}\ngh pr comment 12 --body-file - ${heredoc("B", OVER)}`,
    ]);
  });

  it("reads a relative body file from where a leading cd goes", () => {
    const scratch = mkdtempSync(join(tmpdir(), "squash-comment-hook-"));
    try {
      mkdirSync(join(scratch, "other"));
      writeFileSync(join(scratch, "sq.md"), `${OVER}\n`);
      writeFileSync(join(scratch, "other", "sq.md"), `${AT_LIMIT}\n`);
      const inScratch = (command) =>
        runHook({
          tool_name: "Bash",
          cwd: scratch,
          tool_input: { command },
        }).status;
      expect(inScratch("gh pr comment 12 --body-file sq.md")).toBe(2);
      expect(inScratch("cd other && gh pr comment 12 --body-file sq.md")).toBe(
        0,
      );
      expect(
        inScratch("cd /nonexistent && gh pr comment 12 --body-file sq.md"),
      ).toBe(0);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it("skips a commented-out gh pr comment", () => {
    expectAllowed([
      `# gh pr comment 12 --body '${OVER}'\ngit status`,
      `git status # gh pr comment 12 --body '${OVER}'`,
      `# it's a note\ngh pr comment 12 --body '${AT_LIMIT}'`,
    ]);
    expectBlocked([`# a note\ngh pr comment 12 --body '${OVER}'`]);
  });

  it("does not wedge a heredoc that never closes", () => {
    expectAllowed([`gh pr comment 12 --body-file - <<'EOF'\n${OVER}`]);
  });
});

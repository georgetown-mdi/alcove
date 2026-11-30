import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HOOK = fileURLToPath(
  new URL("./block-nonliteral-deletions.mjs", import.meta.url),
);

// Run the hook as a real subprocess with a synthesized PreToolUse payload on
// stdin, the way Claude Code invokes it. Exit 0 allows the Bash call, exit 2
// blocks it and feeds stderr back to Claude.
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
    expect(stderr, command).toContain("block-nonliteral-deletions");
    expect(stderr, command).toContain("Print the value in a separate call");
  }
}

function expectAllowed(commands) {
  for (const command of commands) {
    const { status, stderr } = verdict(command);
    expect(status, `${command}\n${stderr}`).toBe(0);
  }
}

describe("block-nonliteral-deletions hook", () => {
  it("ignores tools other than Bash", () => {
    const { status } = runHook({
      tool_name: "Agent",
      tool_input: { prompt: "rm $RR/$K.lock" },
    });
    expect(status).toBe(0);
  });

  it("ignores an unparseable event and a missing command", () => {
    const { status } = spawnSync("node", [HOOK], {
      input: "not json",
      encoding: "utf8",
    });
    expect(status).toBe(0);
    expect(runHook({ tool_name: "Bash", tool_input: {} }).status).toBe(0);
  });

  it("refuses the two deletions that raised a permission prompt", () => {
    expectBlocked(["rm $RR/$K.lock", "rm $RR/$K.findings.md"]);
  });

  it("names the refused operand and the remedy in two lines", () => {
    const { stderr } = verdict("rm -f $RR/$K.lock");
    expect(stderr).toContain("`rm` operand `$RR/$K.lock`");
    expect(stderr).toContain("literal path written out");
    expect(stderr.trimEnd().split("\n")).toHaveLength(2);
  });

  it("refuses rm, rmdir and unlink on a parameter expansion", () => {
    expectBlocked([
      'rm -f "$x"',
      "rm ${x}",
      'rm -rf "${DIR}/sub"',
      "rm -- $x",
      "rm /tmp/a $x /tmp/b",
      "rmdir $D",
      'unlink "$f"',
      "\\rm $x",
      "/bin/rm $x",
    ]);
  });

  it("refuses rm on a command substitution", () => {
    expectBlocked([
      "rm $(cat list.txt)",
      'rm "$(git rev-parse --show-toplevel)/x"',
      "rm `cat list.txt`",
      'rm "/tmp/`date`.log"',
    ]);
  });

  it("refuses git worktree remove and git branch deletion on an expansion", () => {
    expectBlocked([
      "git worktree remove $W",
      'git worktree remove --force "$W"',
      'git -C /repo worktree remove "$W"',
      "git branch -D $B",
      'git branch -d "$B"',
      "git branch --delete ${B}",
      "git branch -rd origin/$B",
    ]);
  });

  it("refuses find deleting from an expanded start point or exec operand", () => {
    expectBlocked([
      "find \"$D\" -name '*.log' -delete",
      "find $D -exec rm {} +",
      "find /tmp/x -exec rm -f $f \\;",
    ]);
  });

  it("refuses xargs feeding a deletion", () => {
    expectBlocked([
      "ls /tmp/x | xargs rm",
      "find /tmp/x -name '*.log' -print0 | xargs -0 rm -f",
      "git branch --merged | xargs git branch -d",
      "cat trees.txt | xargs -I{} git worktree remove {}",
      "xargs -a list.txt rmdir",
      "ls | xargs -n1 find -delete",
      "ls | xargs -0n1 rm",
      "ls | xargs --max-args 1 rm",
      "ls | xargs -- rm",
    ]);
  });

  it("refuses a deletion behind a prefix, a separator, or a shell keyword", () => {
    expectBlocked([
      "sudo rm $x",
      "X=1 rm $X",
      'env -C /tmp rm "$f"',
      "echo hi && rm $x",
      'ls; rm "$x"',
      'for f in a b; do rm "$f"; done',
      "if true; then rm $x; fi",
      "(rm $x)",
      "{ rm $x; }",
    ]);
  });

  it("reads a heredoc line that opens with a deletion as a deletion", () => {
    expectBlocked(["cat <<'EOF' > /tmp/notes.txt\nrm $x\nEOF"]);
  });

  it("allows a deletion of a literal path, a glob included", () => {
    expectAllowed([
      "rm /tmp/scratch/a.lock",
      "rm -rf /tmp/x/*.log",
      "rmdir /tmp/x",
      "unlink /tmp/x",
      "rm ~/notes.txt",
      "git worktree remove /workspace/.claude/worktrees/agent-x",
      "git branch -D feature-x",
      "git branch -d a b",
      "find /tmp/x -name '*.log' -delete",
      "find /tmp/x -name '*.log' -exec rm {} +",
    ]);
  });

  it("allows an expansion the shell does not perform", () => {
    expectAllowed([
      "rm -f '/tmp/$literal'",
      "rm /tmp/a\\$b",
      'rm "/tmp/price$"',
    ]);
  });

  it("allows an expansion outside a deletion's operands", () => {
    expectAllowed([
      'find /tmp/x -name "$pattern" -delete',
      'git -C "$P" worktree remove /tmp/tree',
      "echo $x && rm /tmp/literal",
      "rm /tmp/literal; echo $(date)",
      "printf '%s\\n' $RR/$K.lock",
    ]);
  });

  it("leaves anything that is not a deletion alone", () => {
    expectAllowed([
      "git branch $B",
      "git branch -m $old $new",
      "git worktree add $W",
      'find "$D" -name x -print',
      "cat $f | grep rm",
      "ls $D | head",
      "ls | xargs echo",
      "ls | xargs grep x",
      "git ls-files | xargs grep -n unlink",
      "ls | xargs grep -lw rm",
      "ls | xargs -n 1 grep rm",
      'find "$D" -type f -exec grep -lw unlink {} +',
      "mv $a /tmp/b",
    ]);
  });
});

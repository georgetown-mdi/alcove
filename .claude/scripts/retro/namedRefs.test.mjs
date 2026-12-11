import { describe, expect, it } from "vitest";

import { newNamedRefs, noteCommand, notePrompt } from "./namedRefs.mjs";

const refsOf = (commands, cwd = "/workspace") => {
  const refs = newNamedRefs();
  for (const c of commands) noteCommand(refs, c, cwd);
  return refs;
};

describe("noteCommand", () => {
  it("binds a worktree to the branch a command checks out in it", () => {
    expect(
      refsOf([
        "git worktree add -b add-report /tmp/t1/wt origin/staging",
        "git worktree add --detach /tmp/t2/wt/ fix-parser",
        "git -C /tmp/t3 checkout -b docs-pass origin/staging",
        "env -C /tmp/t4 git switch --create retro-kit",
      ]).worktreeBranches,
    ).toEqual({
      "/tmp/t1/wt": { "add-report": 1 },
      "/tmp/t2/wt": { "fix-parser": 1 },
      "/tmp/t3": { "docs-pass": 1 },
      "/tmp/t4": { "retro-kit": 1 },
    });
  });

  it("names the branch a push or a gh pr create call names", () => {
    expect(
      refsOf([
        "git push -u origin add-report",
        "git push origin HEAD:refs/heads/fix-parser",
        "gh pr create --base staging --head docs-pass --draft",
        "git push",
      ]).namedBranches,
    ).toEqual({ "add-report": 1, "fix-parser": 1, "docs-pass": 1 });
  });

  it("names the tree each git call runs in, following cd and leaving a file checkout unbound", () => {
    const refs = refsOf([
      "cd /tmp/t5 && git switch fix-parser && git log -1",
      "git checkout origin/staging -- a.ts",
      "npm test",
    ]);
    expect(refs.namedWorktrees).toEqual({ "/tmp/t5": 2, "/workspace": 1 });
    expect(refs.worktreeBranches).toEqual({ "/tmp/t5": { "fix-parser": 1 } });
  });

  it("resolves a relative worktree path against the command's directory", () => {
    const refs = refsOf([
      "git worktree add -b feat-x .claude/worktrees/feat-x origin/staging",
      "git worktree add -b feat-y /tmp/t6/feat-y origin/staging",
    ]);
    expect(refs.worktreeBranches).toEqual({
      "/workspace/.claude/worktrees/feat-x": { "feat-x": 1 },
      "/tmp/t6/feat-y": { "feat-y": 1 },
    });
  });

  it("names no tree for a path built from a shell substitution", () => {
    const refs = refsOf([
      'T=$(mktemp -d) && git worktree add --detach "$T/wt" origin/staging',
      'git -C "$T/wt" switch -c foo',
      'env -C "$T" git log -1',
    ]);
    const keys = [
      ...Object.keys(refs.namedWorktrees),
      ...Object.keys(refs.worktreeBranches),
    ];
    expect(keys.filter((k) => k.includes("mktemp") || k.includes("$"))).toEqual(
      [],
    );
  });
});

describe("notePrompt", () => {
  it("names a branch and a worktree path a prompt names", () => {
    const refs = newNamedRefs();
    notePrompt(
      refs,
      "Work on branch `add-report` in /workspace/.claude/worktrees/agent-a1.",
    );
    expect(refs).toEqual({
      namedBranches: { "add-report": 1 },
      namedWorktrees: { "/workspace/.claude/worktrees/agent-a1": 1 },
      worktreeBranches: {},
    });
  });
});

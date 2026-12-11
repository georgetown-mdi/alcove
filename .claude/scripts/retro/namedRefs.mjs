// The branches and worktrees an agent's own words name, for map.mjs to
// attribute an agent whose transcript `gitBranch` names no PR: Claude Code
// from 2.1.333 records `main` even when the agent works in a feature
// worktree. aggregate.mjs folds each file's prompt and Bash commands into
// three tallies:
//   namedBranches    branch -> count: `git switch [-c] B`, `git checkout -b B`,
//                    `git worktree add -b B`, `git push <remote> B`,
//                    `gh pr create --head B`, and `branch B` in a prompt
//   namedWorktrees   path -> count: every `git -C P` and `env -C P`, the cwd
//                    of a Bash call that runs git, and a worktree path in a
//                    prompt
//   worktreeBranches path -> branch -> count: the branch a command checks out
//                    in a tree (`switch`, `checkout -b`, `worktree add`),
//                    which map.mjs reads across the whole store to resolve
//                    a named worktree to its branch
// A command is split at `&&`, `||`, `;`, `|` and newlines; `NAME=value`
// assignments earlier in the same command substitute for `$NAME` and
// `${NAME}`, and `cd /abs/path` moves the directory of the parts after it.
// Quoting is stripped, not parsed.

import { posix } from "node:path";

const SPLIT = /&&|\|\||[;|\n]/;
const ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(\S*)$/;
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const PROMPT_BRANCH = /\bbranch\s+[`"']?([A-Za-z0-9][A-Za-z0-9._/-]*)/gi;
const PROMPT_WORKTREE = /(\/[A-Za-z0-9._/-]*\/worktrees\/[A-Za-z0-9._-]+)/g;

/** Empty tallies for one transcript file. */
export function newNamedRefs() {
  return { namedBranches: {}, namedWorktrees: {}, worktreeBranches: {} };
}

const unquote = (t) => t.replace(/^["']+|["']+$/g, "");
const normPath = (p) => (p.length > 1 ? p.replace(/\/+$/, "") : p);
const treePath = (p) => (p.includes("$") ? null : normPath(p));
const bump = (o, k) => {
  o[k] = (o[k] || 0) + 1;
};

function nameBranch(refs, b) {
  const name = b.replace(/^\+/, "").replace(/^refs\/heads\//, "");
  if (!BRANCH.test(name)) return null;
  bump(refs.namedBranches, name);
  return name;
}

function bind(refs, tree, branch) {
  if (!tree || !branch) return;
  const t = refs.worktreeBranches[tree] || (refs.worktreeBranches[tree] = {});
  bump(t, branch);
}

const positionalsOf = (args, valued = []) => {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    if (valued.includes(args[i])) i++;
    else if (!args[i].startsWith("-")) out.push(args[i]);
  }
  return out;
};

function noteGit(refs, args, tree) {
  const [sub, ...rest] = args;
  if (sub === "switch") {
    const c = rest.findIndex((a) => ["-c", "-C", "--create"].includes(a));
    const b = c !== -1 ? rest[c + 1] : positionalsOf(rest)[0];
    if (b) bind(refs, tree, nameBranch(refs, b));
  } else if (sub === "checkout") {
    const c = rest.findIndex((a) => a === "-b" || a === "-B");
    if (c !== -1 && rest[c + 1])
      bind(refs, tree, nameBranch(refs, rest[c + 1]));
  } else if (sub === "worktree" && rest[0] === "add") {
    const opts = rest.slice(1);
    const c = opts.findIndex((a) => a === "-b" || a === "-B");
    const [wt, commitish] = positionalsOf(opts, ["-b", "-B", "--reason"]);
    if (!wt || wt.includes("$")) return;
    const path = normPath(
      wt.startsWith("/") || !tree?.startsWith("/")
        ? wt
        : posix.resolve(tree, wt),
    );
    bump(refs.namedWorktrees, path);
    const b = c !== -1 ? opts[c + 1] : commitish;
    if (b) bind(refs, path, nameBranch(refs, b));
  } else if (sub === "push") {
    const [, refspec] = positionalsOf(rest, ["-o", "--push-option"]);
    if (refspec) nameBranch(refs, refspec.split(":").pop());
  }
}

/**
 * Fold one Bash command into `refs`; `cwd` is the entry's working directory.
 */
export function noteCommand(refs, command, cwd) {
  if (typeof command !== "string") return;
  const vars = {};
  let dir = cwd ? normPath(cwd) : null;
  for (const part of command.split(SPLIT)) {
    let tokens = part
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((t) =>
        unquote(t).replace(
          /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?/g,
          (m, n) => vars[n] ?? m,
        ),
      );
    while (tokens.length && ASSIGN.test(tokens[0])) {
      const [, n, v] = ASSIGN.exec(tokens[0]);
      vars[n] = unquote(v);
      tokens = tokens.slice(1);
    }
    if (tokens[0] === "cd" && tokens[1]?.startsWith("/")) {
      dir = treePath(tokens[1]);
      continue;
    }
    let tree = dir;
    let named = false;
    if (tokens[0] === "env" && tokens[1] === "-C" && tokens[2]) {
      tree = treePath(tokens[2]);
      if (tree) bump(refs.namedWorktrees, tree);
      named = true;
      tokens = tokens.slice(3);
    }
    if (tokens[0] === "git") {
      let i = 1;
      while (i < tokens.length && tokens[i].startsWith("-")) {
        if (tokens[i] === "-C" && tokens[i + 1]) {
          tree = treePath(tokens[i + 1]);
          if (tree) bump(refs.namedWorktrees, tree);
          named = true;
          i += 2;
        } else if (tokens[i] === "-c") i += 2;
        else i++;
      }
      if (!named && tree) bump(refs.namedWorktrees, tree);
      noteGit(refs, tokens.slice(i), tree);
    } else if (
      tokens[0] === "gh" &&
      tokens[1] === "pr" &&
      tokens[2] === "create"
    ) {
      const h = tokens.findIndex((t) => t === "--head" || t === "-H");
      if (h !== -1 && tokens[h + 1]) nameBranch(refs, tokens[h + 1]);
    }
  }
}

/** Fold an agent's first prompt into `refs`. */
export function notePrompt(refs, prompt) {
  if (typeof prompt !== "string") return;
  for (const m of prompt.matchAll(PROMPT_BRANCH)) {
    nameBranch(refs, m[1].replace(/[.,;:]+$/, ""));
  }
  for (const m of prompt.matchAll(PROMPT_WORKTREE)) {
    bump(refs.namedWorktrees, normPath(m[1].replace(/[.,;:]+$/, "")));
  }
}

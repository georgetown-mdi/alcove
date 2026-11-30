#!/usr/bin/env node
// PreToolUse hook on Bash: refuse a command that would delete an agent worktree
// under .claude/worktrees/, or anything inside one this session is not working
// in. Uncommitted work in a tree has no branch, stash, or reflog behind it, so
// its loss is unrecoverable.
//
// Refuses:
//   - a path inside a tree this session neither stands in nor owns
//   - a tree taken whole, this session's own included, or the root they live
//     under, or a path that contains live trees (`rm -rf /workspace`)
//   - a `git clean` reaching inside such a tree, forced by a flag or by a
//     `clean.requireForce` git resolves to false
//   - a `git clean` with force and -d in a directory holding trees: a doubled
//     force always, a single force while any directory under the guarded root
//     no longer resolves as a repository
//   - `git worktree remove --force`
//
// Allows: anything strictly inside the session's own tree; `git worktree
// remove` without --force, which git refuses on a tree with uncommitted work
// and is how a finished tree is retired; `git clean -fdx` in a directory
// merely holding trees; any `git clean` dry run.
//
// A session owns the tree its agent id names (`agent-<agent_id>`) and the tree
// its working directory or an earlier `cd` on the line stands in; a session
// with neither owns none. A leftover in a tree nobody stands in is cleared
// without a deletion: `git -C <tree> stash push -u -- <path>`, after which the
// plain `git worktree remove` succeeds.
//
// A tree whose agent stopped mid-run on background work stays locked (`git
// worktree list` shows "locked", reason "claude agent <id> (pid <session> start
// <n>)", the same pid on every lock the session holds),
// and git refuses the plain remove: "cannot remove a locked working tree ...
// use 'remove -f -f' to override or unlock first". The doubled force is
// refused here like any other; the way through is `git worktree unlock <literal
// path>` and then the plain remove, once the tree is clean, every commit on its
// branch is on a remote or merged, and the agent that ran in it has reported. `git worktree
// unlock` is allowed: it deletes nothing, and git's own guard on uncommitted
// work stands once the lock is gone.
//
// Deletions read: rm, rmdir, unlink, shred, mv, find with a deleting action,
// those through xargs, and the git spellings above; only the words a command
// removes are targets, read by lib/deletions.mjs. It reads a plain command
// line, so composition, runtime targets and other gaps are not seen:
// docs/notes/agent-hooks-and-scripts.md lists them with the rationale.
//
// Exit 0 allows the call; exit 2 blocks it and feeds stderr back to Claude. Any
// unexpected failure falls through to exit 0 (fail open).

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { basename, resolve } from "node:path";

import {
  DELETING_COMMANDS,
  deletesPaths,
  invocation,
  isPathOperand,
  removalTargets,
} from "./lib/deletions.mjs";
import { commandOf, eventCwd, eventForTools } from "./lib/event.mjs";
import {
  readGitGlobalOptions,
  splitPipelines,
  splitStages,
  tokenize,
} from "./lib/shell.mjs";
import {
  isInside,
  isStrictlyInside,
  worktreeContext,
} from "./lib/worktrees.mjs";

/** The last date, YYYY-MM-DD, this hook stands before it is renewed or deleted. */
export const EXPIRES_ON = "2027-06-30";

const CLAUDE_DIR = ".claude";
const WORKTREES_DIR = "worktrees";
const AGENT_TREE_PREFIX = "agent-";
const GIT_PROBE_TIMEOUT_MS = 5000;

// Cheap pre-filter: a command that names none of these -- tested with quotes
// and backslashes stripped the same blunt way the token match strips them, so a
// quoted (`r"m"`) or backslashed (`r\m`) command word is not hidden from the
// gate -- cannot be any form this hook reads, and skipping it keeps the
// filesystem probes below off every unrelated Bash call.
const DELETION_MENTION = /\b(rm|rmdir|unlink|shred|mv|find|xargs|git)\b/;

function mentionsDeletion(command) {
  return DELETION_MENTION.test(command.replace(/['"\\]/g, ""));
}

// Put a read-only question to real git and return its answer, or null when it
// gave none: no git on PATH, a directory that is gone, a non-zero exit, or a run
// that outlived the timeout. `environment` holds the assignments the guarded
// command runs git under, so a probe whose answer depends on which files git
// reads resolves them from where that command would; they are passed as an
// object to the spawn rather than through a shell, so a value containing quotes or
// spaces reaches git as it stands. The three settings below are the probe's own
// contract and are not the command's to move: which git answers it -- a spawn
// resolves the program from the CHILD's PATH, so a collected PATH would have
// this hook execute a binary the command line named -- and the shape the answer
// is read in.
function askGit(args, cwd, environment = new Map()) {
  const probe = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    timeout: GIT_PROBE_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "ignore"],
    env: {
      ...process.env,
      ...Object.fromEntries(environment),
      PATH: process.env.PATH,
      LC_ALL: "C",
      GIT_PAGER: "cat",
    },
  });
  return probe.status === 0 ? (probe.stdout ?? "").trim() : null;
}

// Whether git resolves `directory` as a repository root -- the property that
// makes `git clean` skip it instead of removing it. An empty prefix is git's own
// answer that the directory it started from is the top of a working tree; a
// directory that only sits inside one answers with the path down to it, and an
// orphaned worktree answers not at all. Asked of git rather than read out of the
// gitlink, because which of those states git still treats as a repository is
// git's behavior and not this hook's reading of the layout.
function resolvesAsRepository(directory) {
  return askGit(["rev-parse", "--show-prefix"], directory) === "";
}

// The first directory under a worktree root that git would not skip, and so
// removes along with any uncommitted work in it. One probe subprocess per entry,
// so it stops at the first hit rather than pricing every sibling.
function firstTreeGitWouldNotSkip(root) {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const tree = `${root}/${entry.name}`;
    if (!resolvesAsRepository(tree)) return tree;
  }
  return undefined;
}

function block(reason) {
  process.stderr.write(
    `Blocked by block-worktree-deletions hook: ${reason}.\n` +
      "An agent worktree holds work that exists nowhere else until it is committed, so " +
      "deleting one destroys it unrecoverably -- there is no branch, stash, or reflog " +
      "behind it. Leave another session's tree alone, and retire a finished tree with " +
      "`git worktree remove <path>` (no --force), which refuses while the tree still has " +
      "uncommitted work. In a finished tree no session is working in, " +
      "an untracked leftover is cleared without a deletion: " +
      "`git -C <tree> stash push -u -- <path>` takes that path off disk, keeps its " +
      "content in the repository's stash, and leaves the tree retirable by that plain " +
      "remove. A tree git reports as locked (an agent stopped mid-run) is not forced " +
      "either: once it is clean, every commit on its branch is on a remote or merged, " +
      "and the agent that ran in it has reported, run `git worktree unlock <literal " +
      "path>` and then `git worktree remove <literal path>`. A tree another session " +
      "is working in gets no cleanup of any kind: a stash " +
      "there rips files out from under it mid-run. If the path is not a registered " +
      "worktree at all, say so to the maintainer rather than deleting it some other " +
      "way. This hook reads a plain command " +
      "line and nothing more -- the limits listed in its header are real, so rephrasing " +
      "around this refusal defeats it and destroys the tree anyway.\n",
  );
  process.exit(2);
}

function treeCount(root) {
  try {
    return readdirSync(root).length;
  } catch {
    return 0;
  }
}

function describeTrees(count) {
  return `${count} live worktree${count === 1 ? "" : "s"}`;
}

// Worktree roots this session knows about: the one it is working in, and the
// project's own, which is how a session outside any worktree still knows what a
// deletion above it would take.
function worktreeRoots(sessionRoot) {
  const roots = new Set();
  if (sessionRoot !== null) roots.add(sessionRoot);
  const projectDir = process.env.CLAUDE_PROJECT_DIR;
  if (projectDir) roots.add(resolve(projectDir, CLAUDE_DIR, WORKTREES_DIR));
  return [...roots];
}

// The worktrees this session owns: the tree named after its agent id, under each
// root it knows about. An event with no agent id yields none, so a session that
// is not an isolated agent owns nothing and every tree is guarded from it.
function ownedTrees(agentId, roots) {
  if (typeof agentId !== "string" || agentId === "") return [];
  return roots.map((root) => `${root}/${AGENT_TREE_PREFIX}${agentId}`);
}

function owns(path, ownTrees) {
  return ownTrees.some((tree) => isInside(path, tree));
}

// The single worktree a shell is standing in, or null when its directory is
// outside every tree (the worktrees root itself included, which is no tree).
function standingTreeOf(directory) {
  return worktreeContext(directory)?.tree ?? null;
}

function standsIn(path, standingTree) {
  return standingTree !== null && isInside(path, standingTree);
}

// Which tree the refused session may work in, so a refusal is diagnosable from
// the message alone. Both answers are named when they differ -- a session
// standing in one tree while its agent id names another may work in either, and
// a message reporting one of them sends it to the wrong place. With neither, the
// message has to say that no tree was named rather than leave the fail-closed
// refusal unexplained.
function ownershipNote(ownTrees, standingTree) {
  const [owned] = ownTrees.filter((tree) => tree !== standingTree);
  if (standingTree !== null) {
    return owned === undefined
      ? ` -- this session is working in '${standingTree}'`
      : ` -- this session is working in '${standingTree}' and owns '${owned}'`;
  }
  return owned === undefined
    ? " -- this session owns no agent worktree"
    : ` -- this session owns only '${owned}'`;
}

// The live worktree roots that deleting `target` would remove along with it.
function rootsUnder(target, knownRoots) {
  const candidates = new Set(knownRoots);
  candidates.add(resolve(target, CLAUDE_DIR, WORKTREES_DIR));
  // A target that IS a `.claude` directory holds the root one level down, not
  // two: `resolve` alone would build a `.claude/.claude/worktrees` that exists
  // nowhere and the trees under it would go uncounted.
  if (basename(target) === CLAUDE_DIR) {
    candidates.add(resolve(target, WORKTREES_DIR));
  }
  return [...candidates].filter(
    (root) => isStrictlyInside(root, target) && treeCount(root) > 0,
  );
}

// Why deleting `target` is refused, or null when it may proceed. A tree taken
// whole and the root they all live under are decided before the standing tree is
// consulted, so working in a tree never buys the tree itself.
function deletionVerdict(target, ownTrees, knownRoots, standingTree) {
  const context = worktreeContext(target);
  if (context === null) {
    const [root] = rootsUnder(target, knownRoots);
    return root === undefined
      ? null
      : `'${target}' contains '${root}' and the ${describeTrees(treeCount(root))} in it`;
  }
  if (target === context.root) {
    return `'${target}' is the root every agent worktree lives under`;
  }
  if (target === context.tree) {
    if (owns(target, ownTrees)) {
      return `'${target}' is this session's own worktree, taken whole`;
    }
    if (standsIn(target, standingTree)) {
      return `'${target}' is the worktree this session is working in, taken whole`;
    }
    return `'${target}' is another session's worktree, taken whole${ownershipNote(ownTrees, standingTree)}`;
  }
  if (owns(target, ownTrees) || standsIn(target, standingTree)) return null;
  return `'${target}' is inside '${context.tree}', an agent worktree this session is not working in${ownershipNote(ownTrees, standingTree)}`;
}

// The candidate targets of a pipeline: the operands its deleting commands remove,
// and nothing else on the line. `xargs` is the one shape whose targets are not on
// its own stage -- `find <tree> -print0 | xargs -0 rm -rf` names the tree in the
// stage that reads it -- so there, and only there, every operand in the pipeline
// is a candidate.
function removalOperands(commands) {
  const deleting = commands.filter((command) =>
    deletesPaths(command, DELETING_COMMANDS),
  );
  if (deleting.length === 0) return [];
  if (deleting.some((command) => command.name === "xargs")) {
    return commands.flatMap((command) => command.args).filter(isPathOperand);
  }
  return deleting.flatMap((command) =>
    removalTargets(command, DELETING_COMMANDS),
  );
}

// Read a git invocation as the directory redirects it holds, its subcommand,
// and that subcommand's arguments. Repeated `-C` is kept in order rather than
// overwritten: real git applies each one from where the last one left it, so
// `-C a -C b` lands in `a/b` and a second `-C .` stays where the first went.
function gitInvocation(words) {
  const chdirs = [];
  let workTree = null;
  const configSettings = [];
  const { options, subcommand, args } = readGitGlobalOptions(words);
  for (const { option, value } of options) {
    if (value === undefined) continue;
    if (option === "-C") chdirs.push(value);
    else if (option === "--work-tree") workTree = value;
    else if (option === "-c") configSettings.push(value);
  }
  return { chdirs, workTree, configSettings, subcommand, args };
}

// `git clean` refuses to delete without a force UNLESS `clean.requireForce` is
// configured off, so a setting that disables it satisfies the force condition on
// its own. The key is compared case-folded (git folds config key names) and the
// value against git's boolean-false spellings, both measured against real git in
// the test beside this file; the last `-c` setting of the key wins, as real git
// resolves it. Null when no `-c` names the key at all, which is what sends the
// question on to git's own config files.
const REQUIRE_FORCE_KEY = "clean.requireforce";
const FORCE_DISABLING_VALUES = new Set(["false", "no", "off", "0", ""]);

function commandLineRequireForce(configSettings) {
  let disabled = null;
  for (const setting of configSettings) {
    const equals = setting.indexOf("=");
    const key = (
      equals >= 0 ? setting.slice(0, equals) : setting
    ).toLowerCase();
    if (key !== REQUIRE_FORCE_KEY) continue;
    // A bare `-c clean.requireForce` (no value) sets the boolean true.
    const value =
      equals >= 0 ? setting.slice(equals + 1).toLowerCase() : "true";
    disabled = FORCE_DISABLING_VALUES.has(value);
  }
  return disabled;
}

// Whether git's own requirement of a force is lifted for this clean. A `-c` on
// the command line decides it, winning over the config files as real git resolves
// it; otherwise the persisted value is asked of git in the directory being
// cleaned rather than resolved here, under the environment assignments the
// command holds, which are what decide the set of files git reads it from. A
// doubled flag force has already pushed the command past every threshold this
// config could move it to, so the probe is skipped there.
function forceRequirementLifted(
  directory,
  configSettings,
  flagForce,
  environment,
) {
  const fromCommandLine = commandLineRequireForce(configSettings);
  if (fromCommandLine !== null) return fromCommandLine;
  if (flagForce >= 2) return false;
  return (
    askGit(
      ["config", "--type=bool", "--get", REQUIRE_FORCE_KEY],
      directory,
      environment,
    ) === "false"
  );
}

// Any unambiguous abbreviation of `--force`. git accepts a long option shortened
// to any unique prefix, and `f` is the only long option beginning with it for
// both `git clean` and `git worktree remove`, so `--f`, `--fo`, `--for`,
// `--forc` and `--force` all mean force (measured against real git in the test
// beside this file); `--f=` and `--forcex` do not, so the match is anchored and
// includes no `=`.
const FORCE_ABBREVIATION = /^--f(?:o(?:r(?:c(?:e)?)?)?)?$/;

// How many times a force is asked for, counting a repeated short flag (`-ff`), a
// repeated long one, and every unambiguous abbreviation git honours.
function forceCount(args) {
  let count = 0;
  for (const arg of args) {
    if (FORCE_ABBREVIATION.test(arg)) count++;
    else if (/^-[a-eg-z]*f/.test(arg)) count += (arg.match(/f/g) || []).length;
  }
  return count;
}

// A dry run reports and deletes nothing, so no spelling of it is a deletion.
function isDryRun(args) {
  return args.some((arg) => arg === "--dry-run" || /^-[a-mo-z]*n/.test(arg));
}

// The two `git clean` cases, which real git answers differently. Reaching INTO a
// worktree is an ordinary clean of that tree, so one force takes its untracked
// files and -d its untracked directories. A directory that merely HOLDS
// worktrees loses the healthy ones only to a doubled force with -d, because git
// skips a nested repository for every lesser spelling -- and loses an orphaned
// one, which git no longer treats as a repository to skip, to a single force
// with -d.
function gitCleanVerdict(
  args,
  directory,
  ownTrees,
  knownRoots,
  configSettings,
  environment,
  standingTree,
) {
  if (isDryRun(args)) return null;
  const flagForce = forceCount(args);
  const context = worktreeContext(directory);
  if (context !== null) {
    if (owns(directory, ownTrees) || standsIn(directory, standingTree)) {
      return null;
    }
    if (
      flagForce === 0 &&
      !forceRequirementLifted(directory, configSettings, flagForce, environment)
    ) {
      return null;
    }
    return `'git clean' would delete inside '${directory}', an agent worktree this session is not working in${ownershipNote(ownTrees, standingTree)}`;
  }
  const cleansDirectories = args.some(
    (arg) => arg === "--directories" || /^-[a-ce-z]*d/.test(arg),
  );
  if (!cleansDirectories) return null;
  // The roots check comes first: with no guarded root under the directory the
  // verdict is null at any force, so the config probe's answer could not change
  // it and must not run (the header's only-while-it-can-matter invariant).
  const roots = rootsUnder(directory, knownRoots);
  if (roots.length === 0) return null;
  // A lifted force requirement satisfies git's baseline, so this counts it as one
  // force: a single real -f on top of it reaches the doubled force that removes a
  // nested repository on git <= 2.44, where a disabled requireForce feeds the same
  // force counter a real -f does. git >= 2.45 stopped feeding that counter from
  // the config, so there this shape only reaches the single-force threshold and
  // the guard, which blocks it either way, conservatively over-refuses it rather
  // than model the git version. That boundary was settled by driving real git
  // across it (the 2.44/2.45 versions), not by reading git.
  const force =
    flagForce +
    (forceRequirementLifted(directory, configSettings, flagForce, environment)
      ? 1
      : 0);
  if (force === 0) return null;
  if (force >= 2) {
    const [root] = roots;
    return `'git clean' with a doubled force and -d in '${directory}' can remove nested repositories, including the ${describeTrees(treeCount(root))} under '${root}'`;
  }
  for (const root of roots) {
    const orphan = firstTreeGitWouldNotSkip(root);
    if (orphan !== undefined) {
      return `'git clean' with -d in '${directory}' would remove '${orphan}', which git no longer resolves as a repository and so no longer skips`;
    }
  }
  return null;
}

// The directory a git invocation ends up working in: each `-C` applied from
// where the one before it landed, then a work-tree redirect resolved from there,
// with `--work-tree` winning over its environment spelling when both are given.
// Real git moves both the directory `clean` walks and the one a relative
// `worktree remove` operand resolves against, so this is what a git path is
// resolved from -- measured against real git rather than modelled.
function gitDirectory(git, cwd, environment) {
  const chdir = git.chdirs.reduce((dir, next) => resolve(dir, next), cwd);
  const workTree = git.workTree ?? environment.get("GIT_WORK_TREE") ?? null;
  return workTree === null ? chdir : resolve(chdir, workTree);
}

function gitVerdict(
  args,
  cwd,
  ownTrees,
  knownRoots,
  environment,
  standingTree,
) {
  const git = gitInvocation(args);
  const directory = gitDirectory(git, cwd, environment);
  if (git.subcommand === "clean") {
    return gitCleanVerdict(
      git.args,
      directory,
      ownTrees,
      knownRoots,
      git.configSettings,
      environment,
      standingTree,
    );
  }
  if (git.subcommand !== "worktree" || git.args[0] !== "remove") return null;
  const removeArgs = git.args.slice(1);
  if (forceCount(removeArgs) === 0) return null;
  const path = removeArgs.find(isPathOperand);
  if (path === undefined) return null;
  const target = resolve(directory, path);
  return worktreeContext(target) === null
    ? null
    : `'git worktree remove --force' deletes '${target}' along with any uncommitted work in it`;
}

// The directory a stage moves into, for the `cd <dir> && rm <relative path>`
// shape; null for every other stage.
function chdirTarget(command) {
  if (command.name !== "cd") return null;
  return command.args.find(isPathOperand) ?? null;
}

// The variables an `export VAR=val ...` stage sets for the commands that follow
// it, the way a `VAR=val cmd` prefix sets one for a single command -- the same
// GIT_WORK_TREE redirect, reached through git's environment rather than its flags
// (measured against real git in the test beside this file). A bare `VAR=val`
// standing as its own stage is a shell variable git never sees, so only the
// exported form is read.
function exportedAssignments(command) {
  if (command.name !== "export") return [];
  return command.args.flatMap((arg) => {
    const assignment = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(arg);
    return assignment === null ? [] : [[assignment[1], assignment[2]]];
  });
}

function main() {
  const event = eventForTools("Bash");
  if (event === null) process.exit(0); // unreadable, or another tool
  const command = commandOf(event);
  if (command === null) process.exit(0);
  if (!mentionsDeletion(command)) process.exit(0);

  const sessionCwd = eventCwd(event) ?? process.cwd();
  const session = worktreeContext(sessionCwd);
  const knownRoots = worktreeRoots(session?.root ?? null);
  const ownTrees = ownedTrees(event.agent_id, knownRoots);

  let cwd = sessionCwd;
  const exported = new Map();
  for (const pipeline of splitPipelines(command)) {
    // The tree the shell stands in when this pipeline runs, which a `cd` in an
    // earlier one moves exactly as it moves what a relative operand resolves
    // against.
    const standingTree = standingTreeOf(cwd);
    const commands = splitStages(pipeline)
      .map((stage) => invocation(tokenize(stage)))
      .filter((entry) => entry !== null);
    for (const entry of commands) {
      if (entry.name !== "git") continue;
      const reason = gitVerdict(
        entry.args,
        cwd,
        ownTrees,
        knownRoots,
        new Map([...exported, ...entry.environment]),
        standingTree,
      );
      if (reason) block(reason);
    }
    for (const token of removalOperands(commands)) {
      const reason = deletionVerdict(
        resolve(cwd, token),
        ownTrees,
        knownRoots,
        standingTree,
      );
      if (reason) block(reason);
    }
    if (commands.length === 1) {
      for (const [name, value] of exportedAssignments(commands[0])) {
        exported.set(name, value);
      }
    }
    const moved = commands.length === 1 ? chdirTarget(commands[0]) : null;
    if (moved !== null) cwd = resolve(cwd, moved);
  }
  process.exit(0);
}

try {
  main();
} catch {
  process.exit(0); // fail open: never wedge Bash on an unexpected hook error
}

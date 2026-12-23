#!/usr/bin/env node
// `npm run lint`, `formatcheck` and `typecheck`: each tool over the whole tree,
// with the caches `check:changed` keeps (scripts/lib/checkCaches.mjs). Further
// arguments go to the tool. A whole-tree run holds every entry, so each cache it
// writes becomes the copy new worktrees take.

import { fileURLToPath } from "node:url";

import {
  TYPECHECK_PROJECTS,
  cachePaths,
  eslintCommand,
  lintParts,
  prettierCommand,
  publishCache,
  typecheckCommand,
} from "./lib/checkCaches.mjs";
import { repositoryRoot, runCheck } from "./run-checks.mjs";

/**
 * The runs `kind` takes, each `{script, command, publish}`; `publish` is the
 * cache to share afterwards, if a new worktree can use one. `stopOnFailure` is
 * set where a later run needs an earlier one to have passed.
 */
export function wholeTreeRuns(kind, caches, extra = []) {
  if (kind === "formatcheck")
    return {
      runs: [
        {
          script: kind,
          command: prettierCommand(
            caches,
            [...extra, "."],
            ["--list-different"],
          ),
        },
      ],
    };
  if (kind === "lint")
    return {
      runs: lintParts(null).map((part) => {
        const command = eslintCommand(caches, part, extra);
        return {
          script: `${kind} ${part.part}`,
          command,
          publish: caches.eslint(part.part),
        };
      }),
    };
  if (kind === "typecheck")
    return {
      stopOnFailure: true,
      runs: TYPECHECK_PROJECTS.map((project) => ({
        script: `${kind} ${project.name}`,
        command: [...typecheckCommand(caches, project), ...extra],
        publish: caches.tsc(project.name),
      })),
    };
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [kind, ...extra] = process.argv.slice(2);
  const root = repositoryRoot();
  const plan = wholeTreeRuns(kind, cachePaths(root), extra);
  if (!plan) {
    console.error("Usage: cached-checks.mjs lint|formatcheck|typecheck [args]");
    process.exit(2);
  }
  let failed = false;
  for (const run of plan.runs) {
    const result = await runCheck(run, root);
    if (run.publish) publishCache(root, run.publish);
    failed ||= !result.ok;
    if (failed && plan.stopOnFailure) break;
  }
  if (failed) process.exit(1);
}

#!/usr/bin/env node
// `npm run lint`, `formatcheck` and `typecheck`: each tool over the whole tree,
// with the caches `check:changed` keeps (scripts/lib/checkCaches.mjs). Further
// arguments go to the tool. A whole-tree run holds every entry, so each cache it
// writes becomes the copy new worktrees take, unless what names it changed
// while the tool ran.

import { fileURLToPath } from "node:url";

import {
  TYPECHECK_PROJECTS,
  cachePaths,
  cachedStep,
  eslintCommand,
  lintParts,
  prettierCommand,
  runStep,
  typecheckCommand,
} from "./lib/checkCaches.mjs";
import { repositoryRoot, runCheck } from "./run-checks.mjs";

/**
 * The runs `kind` takes, each a {@link cachedStep}. `stopOnFailure` is set
 * where a later run needs an earlier one to have passed.
 */
export function wholeTreeRuns(kind, caches, extra = []) {
  if (kind === "formatcheck")
    return {
      runs: [
        cachedStep(
          kind,
          () => caches.prettier(),
          (cache) =>
            prettierCommand(cache, [...extra, "."], ["--list-different"]),
        ),
      ],
    };
  if (kind === "lint")
    return {
      runs: lintParts(null).map((part) =>
        cachedStep(
          `${kind} ${part.part}`,
          () => caches.eslint(part.part),
          (cache) => eslintCommand(cache, part, extra),
          true,
        ),
      ),
    };
  if (kind === "typecheck")
    return {
      stopOnFailure: true,
      runs: TYPECHECK_PROJECTS.map((project) =>
        cachedStep(
          `${kind} ${project.name}`,
          () => caches.tsc(project.name),
          (cache) => [...typecheckCommand(cache, project), ...extra],
          true,
        ),
      ),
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
  for (const step of plan.runs) {
    const result = await runStep(root, step, runCheck);
    failed ||= !result.ok;
    if (failed && plan.stopOnFailure) break;
  }
  if (failed) process.exit(1);
}

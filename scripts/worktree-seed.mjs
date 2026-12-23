#!/usr/bin/env node
// Gives a new worktree the eslint and tsc caches shared in the primary checkout,
// for .claude/scripts/worktree-init.sh once its node_modules is in place:
//
//   worktree-seed.mjs <worktree>

import { realpathSync } from "node:fs";
import { join } from "node:path";

import { SHARED_DIR, primaryCheckout, seedCaches } from "./lib/checkCaches.mjs";

const [worktree] = process.argv.slice(2);
if (!worktree) {
  console.error("Usage: worktree-seed.mjs <worktree>");
  process.exit(2);
}
const root = realpathSync(worktree);
const seeded = seedCaches(root);
console.log(
  `worktree-init: ${seeded.length} lint and typecheck cache(s) copied from ${join(primaryCheckout(root), SHARED_DIR)}.`,
);

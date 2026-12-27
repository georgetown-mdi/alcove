// The hooks that gate a Bash call, and the two ways one runs: as a process of
// its own, which is how its test drives it, and beside the others in
// ../run-bash-hooks.mjs, which is what the harness starts.
//
// Each hook exports a synchronous `check(event)`, which returns to allow the
// call and ends in `refuse` to block it, and calls `runAsHook` last. An error
// `check` does not handle allows the call as far as that hook goes. Rationale:
// docs/notes/agent-hooks-and-scripts.md, One process for the Bash hooks.

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { eventForTools } from "./event.mjs";

/** The hook file .claude/settings.json registers on Bash to run BASH_HOOKS. */
export const BASH_HOOK_RUNNER = "run-bash-hooks.mjs";

/** The hook files the runner runs, in the order their refusals print. */
export const BASH_HOOKS = [
  "block-detached-launch.mjs",
  "block-git-identity-override.mjs",
  "block-nonliteral-deletions.mjs",
  "block-over-budget-pr-title.mjs",
  "block-premature-pr-ready.mjs",
  "block-protected-push.mjs",
  "block-sleep-poll.mjs",
  "block-subagent-short-background.mjs",
  "block-tmp-symlink-worktree-writes.mjs",
  "block-worktree-cd.mjs",
  "block-worktree-deletions.mjs",
  "block-zsh-only-syntax.mjs",
];

/** What `refuse` throws, so that nothing after it in a check runs. */
export class Refusal extends Error {}

/** Block the call; `message` is what Claude reads, its last newline included. */
export function refuse(message) {
  throw new Refusal(message);
}

/** The message `check` refuses the event with, or null when it allows it. */
function refusalOf(check, event) {
  try {
    check(event);
  } catch (error) {
    if (error instanceof Refusal) return error.message;
  }
  return null;
}

/** Whether the module at `moduleUrl` is the process's entry point. */
function isEntryPoint(moduleUrl) {
  try {
    return realpathSync(process.argv[1] ?? "") === fileURLToPath(moduleUrl);
  } catch {
    return false;
  }
}

/**
 * Run `check` on the event on stdin when its module is the process's entry
 * point, and exit: 0 allows the call, 2 blocks it with the refusal on stderr.
 */
export function runAsHook(moduleUrl, check) {
  if (!isEntryPoint(moduleUrl)) return;
  const event = eventForTools("Bash");
  const refusal = event === null ? null : refusalOf(check, event);
  if (refusal === null) process.exit(0);
  process.stderr.write(refusal);
  process.exit(2);
}

/**
 * Run the hooks at these URLs on one event. `refusals` holds each refusal's
 * message, in the order given, and `faults` a line for each hook that did not
 * load. While they run, `process.exit` throws rather than ending the process,
 * and a check that called it with 2 has refused, its message already on stderr.
 */
export async function runHooks(urls, event) {
  const exit = process.exit;
  let exitCode;
  process.exit = (code) => {
    exitCode ??= Number(code ?? process.exitCode ?? 0);
    throw new Error(`the hook called process.exit(${code ?? ""})`);
  };
  try {
    const loaded = await Promise.allSettled(urls.map((url) => import(url)));
    const refusals = [];
    const faults = [];
    for (const [index, { value, reason }] of loaded.entries()) {
      if (typeof value?.check !== "function") {
        const why = reason?.message ?? reason ?? "it exports no check";
        faults.push(`${fileURLToPath(urls[index])} did not load: ${why}\n`);
        continue;
      }
      exitCode = undefined;
      const refusal = refusalOf(value.check, structuredClone(event));
      if (refusal !== null) refusals.push(refusal);
      else if (exitCode === 2) refusals.push("");
    }
    return { refusals, faults };
  } finally {
    process.exit = exit;
  }
}

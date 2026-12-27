import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { BASH_HOOKS, BASH_HOOK_RUNNER } from "./lib/bashHooks.mjs";

const HOOKS_DIR = fileURLToPath(new URL(".", import.meta.url));
const REPO = resolve(HOOKS_DIR, "..", "..");
const PROJECT = "/repo";
const SIBLING = `${PROJECT}/.claude/worktrees/agent-sibling`;

let scratch;
beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "run-bash-hooks-"));
  mkdirSync(join(scratch, "no-programs"));
  symlinkSync(REPO, join(scratch, "link"));
});
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

// Run a hook file as the harness does, the event on stdin. `path` replaces PATH.
function run(file, input, { path, dir = HOOKS_DIR } = {}) {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [join(dir, file)],
    {
      input: typeof input === "string" ? input : JSON.stringify(input),
      encoding: "utf8",
      env: {
        ...process.env,
        CLAUDE_PROJECT_DIR: PROJECT,
        ...(path === undefined ? {} : { PATH: path }),
      },
    },
  );
  return { status, stdout, stderr };
}

function bash(command, { background, ...fields } = {}) {
  return {
    tool_name: "Bash",
    tool_input: {
      command,
      ...(background ? { run_in_background: true } : {}),
    },
    cwd: PROJECT,
    ...fields,
  };
}

// One event each hook refuses and no other does, and a near one it allows.
const EVENTS = {
  "block-detached-launch.mjs": () => ({
    refused: bash("nohup node server.mjs"),
    allowed: bash("grep -n nohup notes.md"),
  }),
  "block-git-identity-override.mjs": () => ({
    refused: bash('git commit --author="A <a@example.com>" -m x'),
    allowed: bash("git log --author=A"),
  }),
  "block-nonliteral-deletions.mjs": () => ({
    refused: bash('rm -rf "$BUILD"'),
    allowed: bash("rm -rf build"),
  }),
  "block-over-budget-pr-title.mjs": () => ({
    refused: bash(`gh pr create --title "${"long ".repeat(20)}"`),
    allowed: bash('gh pr create --title "Short"'),
  }),
  // With no `gh` on PATH the gate cannot read the pull request, and refuses.
  "block-premature-pr-ready.mjs": () => ({
    refused: bash("gh pr ready 12"),
    allowed: bash("gh pr ready 12 --undo"),
    path: join(scratch, "no-programs"),
  }),
  "block-protected-push.mjs": () => ({
    refused: bash("git push origin staging"),
    allowed: bash("git push origin feature"),
  }),
  "block-sleep-poll.mjs": () => ({
    refused: bash("sleep 30"),
    allowed: bash("sleep 1"),
  }),
  "block-subagent-short-background.mjs": () => ({
    refused: bash("timeout 60 npm test", { background: true, agent_id: "a1" }),
    allowed: bash("timeout 3600 npm test", {
      background: true,
      agent_id: "a1",
    }),
  }),
  "block-tmp-symlink-worktree-writes.mjs": () => ({
    refused: bash(`echo x > ${join(scratch, "link", "note.txt")}`),
    allowed: bash(`echo x > ${join(scratch, "note.txt")}`),
  }),
  "block-worktree-cd.mjs": () => ({
    refused: bash(`cd ${SIBLING} && npm test`),
    allowed: bash(`cd ${SIBLING} && npm test`, { agent_id: "a1" }),
  }),
  "block-worktree-deletions.mjs": () => ({
    refused: bash(`rm -rf ${SIBLING}`),
    allowed: bash("rm -rf /repo/dist"),
  }),
  "block-zsh-only-syntax.mjs": () => ({
    refused: bash('ls "${(f)files}"'),
    allowed: bash('ls "${files}"'),
  }),
};

const ALLOWED = { status: 0, stdout: "", stderr: "" };

describe("run-bash-hooks", () => {
  it("lists every hook in this directory that exports a Bash check", () => {
    const checks = readdirSync(HOOKS_DIR).filter(
      (file) =>
        file.endsWith(".mjs") &&
        !file.endsWith(".test.mjs") &&
        readFileSync(join(HOOKS_DIR, file), "utf8").includes(
          "\nrunAsHook(import.meta.url, check);\n",
        ),
    );
    expect(BASH_HOOKS).toEqual(checks);
    expect(Object.keys(EVENTS)).toEqual(BASH_HOOKS);
  });

  it.each(BASH_HOOKS)("answers as %s does run by itself", (hook) => {
    const { refused, allowed, path } = EVENTS[hook]();
    const alone = run(hook, refused, { path });
    expect(alone.status).toBe(2);
    expect(alone.stderr).toContain(
      `Blocked by ${hook.replace(/\.mjs$/, "")} hook: `,
    );
    expect(run(BASH_HOOK_RUNNER, refused, { path })).toEqual(alone);
    expect(run(hook, allowed, { path })).toEqual(ALLOWED);
    expect(run(BASH_HOOK_RUNNER, allowed, { path })).toEqual(ALLOWED);
  });

  it.each([
    ["not JSON", "not json"],
    ["empty", ""],
    ["not an object", "[1]"],
    ["for another tool", { tool_name: "Read", tool_input: {} }],
    ["without a command", { tool_name: "Bash", tool_input: {} }],
    ["without a tool input", { tool_name: "Bash" }],
  ])("allows an event that is %s", (_, input) => {
    expect(run(BASH_HOOK_RUNNER, input)).toEqual(ALLOWED);
  });

  it("prints both refusals, in list order, for a call two hooks refuse", () => {
    const event = bash(`cd ${SIBLING} && git push origin main`);
    const push = run("block-protected-push.mjs", event);
    const cd = run("block-worktree-cd.mjs", event);
    expect([push.status, cd.status]).toEqual([2, 2]);
    expect(run(BASH_HOOK_RUNNER, event)).toEqual({
      status: 2,
      stdout: "",
      stderr: push.stderr + cd.stderr,
    });
  });
});

describe("a faulty hook among the others", () => {
  const FAULTY = "block-detached-launch.mjs";

  // A copy of the hooks with one replaced by `source`.
  function copyWith(name, source) {
    const root = join(scratch, name);
    const dir = join(root, ".claude", "hooks");
    cpSync(HOOKS_DIR, dir, { recursive: true });
    symlinkSync(join(REPO, ".claude/scripts"), join(root, ".claude/scripts"));
    symlinkSync(join(REPO, "scripts"), join(root, "scripts"));
    writeFileSync(join(dir, FAULTY), source);
    return dir;
  }

  const push = bash("git push origin staging");
  const pushRefusal = () => run("block-protected-push.mjs", push);

  it.each([
    ["throws", 'throw new Error("fault");'],
    ["calls process.exit(0)", "process.exit(0);"],
    ["calls process.exit(1)", "process.exit(1);"],
    [
      "swallows its own process.exit(0)",
      "try { process.exit(0); } catch { return; }",
    ],
    ["changes the event", 'event.tool_input.command = "ls";'],
  ])("one that %s leaves the others in force", (what, body) => {
    const dir = copyWith(what, `export function check(event) { ${body} }\n`);
    expect(run(BASH_HOOK_RUNNER, push, { dir })).toEqual(pushRefusal());
    expect(run(BASH_HOOK_RUNNER, bash("ls"), { dir })).toEqual(ALLOWED);
  });

  it("one that writes and exits 2 refuses, as it would by itself", () => {
    const dir = copyWith(
      "exits 2",
      `export function check() {
         process.stderr.write("refused by exit\\n");
         process.exit(2);
       }\n`,
    );
    expect(run(BASH_HOOK_RUNNER, bash("ls"), { dir })).toEqual({
      status: 2,
      stdout: "",
      stderr: "refused by exit\n",
    });
    const both = run(BASH_HOOK_RUNNER, push, { dir });
    expect(both.status).toBe(2);
    expect(both.stderr).toBe("refused by exit\n" + pushRefusal().stderr);
  });

  it.each([
    ["does not parse", "export function check( {"],
    ["throws as it loads", 'throw new Error("fault");'],
    ["exits as it loads", "process.exit(0);"],
    ["exports no check", "export {};"],
  ])(
    "one that %s is reported without blocking, and hides no refusal",
    (what, source) => {
      const dir = copyWith(what, source);
      expect(run(BASH_HOOK_RUNNER, push, { dir })).toEqual(pushRefusal());
      const { status, stderr } = run(BASH_HOOK_RUNNER, bash("ls"), { dir });
      expect(status).toBe(1);
      expect(stderr).toContain(`${FAULTY} did not load: `);
    },
  );
});

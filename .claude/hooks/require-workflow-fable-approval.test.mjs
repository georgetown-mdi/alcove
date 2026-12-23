import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const HOOK = fileURLToPath(
  new URL("./require-workflow-fable-approval.mjs", import.meta.url),
);

// Run the hook as a real subprocess with a synthesized PreToolUse payload on
// stdin, the way Claude Code invokes it, and return its stdout. The hook always
// exits 0 (it asks via stdout JSON or emits nothing), so a nonzero exit here is
// itself a test failure.
function runHook(payload) {
  return execFileSync("node", [HOOK], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
}

function assertAsks(out) {
  const parsed = JSON.parse(out);
  expect(parsed.hookSpecificOutput.hookEventName).toBe("PreToolUse");
  expect(parsed.hookSpecificOutput.permissionDecision).toBe("ask");
  expect(parsed.hookSpecificOutput.permissionDecisionReason).toBe(
    "This Workflow's script requests the Fable tier for one of its agents, which " +
      "needs your approval " +
      "(`.claude/orchestration/ruleset.md`, Models and spawns). Approve to run it " +
      "on Fable, or deny and it will be re-issued on a cheaper tier.",
  );
}

describe("require-workflow-fable-approval hook", () => {
  it("asks for approval on every Fable spelling in the script", () => {
    const scripts = [
      "await agent(p, { model: 'fable' })",
      'await agent(p, { model: "claude-fable-5" })',
      "await agent(p, { model: `fable` })",
      "await agent(p, { \"model\": 'fable' })",
      "await agent(p, { 'model': 'claude-fable-5' })",
      "const tier = 'claude-fable-5'\nawait agent(p, { model: tier })",
    ];
    for (const script of scripts) {
      assertAsks(
        runHook({ tool_name: "Workflow", tool_input: { script, args: {} } }),
      );
    }
  });

  it("asks when the script reads the tier out of Fable-naming args", () => {
    const argsObjects = [
      { model: "fable" },
      { model: "claude-fable-5" },
      { model: "claude-fable-5-1" },
      { tier: "fable" },
    ];
    for (const args of argsObjects) {
      assertAsks(
        runHook({
          tool_name: "Workflow",
          tool_input: {
            script: "await agent(p, { model: args.model ?? args.tier })",
            args,
          },
        }),
      );
    }
  });

  it("passes through a script pinning a non-Fable tier", () => {
    const out = runHook({
      tool_name: "Workflow",
      tool_input: {
        script:
          "await agent(p, { model: 'opus' })\nawait agent(q, { model: 'sonnet' })",
        args: {},
      },
    });
    expect(out).toBe("");
  });

  it("passes through args that merely discuss Fable in prose", () => {
    const out = runHook({
      tool_name: "Workflow",
      tool_input: {
        script: "await agent(p, { model: 'opus' })",
        args: { claims: ["The hook asks before a Workflow runs on Fable"] },
      },
    });
    expect(out).toBe("");
  });

  it("passes through args naming a ref that begins with fable", () => {
    const out = runHook({
      tool_name: "Workflow",
      tool_input: {
        script: "await agent(p, { model: 'opus' })",
        args: { targetRef: "fable-ask-text", model: "fable-notes" },
      },
    });
    expect(out).toBe("");
  });

  describe("scriptPath", () => {
    const dir = mkdtempSync(join(tmpdir(), "workflow-fable-"));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    function writeScript(name, text) {
      const path = join(dir, name);
      writeFileSync(path, text);
      return path;
    }

    it("asks when the named file pins a Fable model", () => {
      const scriptPath = writeScript(
        "pinned.mjs",
        "await agent(p, { model: 'fable' })\n",
      );
      assertAsks(
        runHook({ tool_name: "Workflow", tool_input: { scriptPath } }),
      );
    });

    it("asks when a relative path resolves against the call's cwd", () => {
      writeScript(
        "relative.mjs",
        "await agent(p, { model: 'claude-fable-5' })",
      );
      assertAsks(
        runHook({
          tool_name: "Workflow",
          cwd: dir,
          tool_input: { scriptPath: "relative.mjs" },
        }),
      );
    });

    it("passes through a file pinning a non-Fable tier", () => {
      const scriptPath = writeScript(
        "unpinned.mjs",
        "await agent(p, { model: 'opus' })\n",
      );
      expect(
        runHook({ tool_name: "Workflow", tool_input: { scriptPath } }),
      ).toBe("");
    });

    it("fails open on a path that cannot be read", () => {
      const missing = join(dir, "missing.mjs");
      expect(
        runHook({
          tool_name: "Workflow",
          tool_input: { scriptPath: missing },
        }),
      ).toBe("");
      expect(
        runHook({ tool_name: "Workflow", tool_input: { scriptPath: dir } }),
      ).toBe("");
    });
  });

  // The call .claude/commands/review-round.md, Step 2, has the session make.
  describe("a /review-round call", () => {
    const scriptPath = fileURLToPath(
      new URL("../scripts/review-round-workflow.mjs", import.meta.url),
    );
    const roundArgs = (fields) => ({
      targetRef: "a-branch",
      worktreePath: null,
      docs: [],
      role: null,
      claims: [],
      base: null,
      model: null,
      ...fields,
    });
    const securityRound = {
      role: "security-reviewer",
      claims: ["the key is erased [docs/spec/X.md: 'erased']"],
    };
    const deliveries = [(args) => args, (args) => JSON.stringify(args)];

    it("asks when a security round names Fable as its model", () => {
      for (const deliver of deliveries) {
        const args = deliver(roundArgs({ ...securityRound, model: "fable" }));
        assertAsks(
          runHook({ tool_name: "Workflow", tool_input: { scriptPath, args } }),
        );
      }
    });

    it("passes through a round on the default models", () => {
      for (const deliver of deliveries) {
        for (const fields of [{}, securityRound]) {
          const args = deliver(roundArgs(fields));
          expect(
            runHook({
              tool_name: "Workflow",
              tool_input: { scriptPath, args },
            }),
          ).toBe("");
        }
      }
    });
  });

  it("passes through a Workflow call holding no script", () => {
    const out = runHook({ tool_name: "Workflow", tool_input: {} });
    expect(out).toBe("");
  });

  it("ignores tools other than Workflow", () => {
    const out = runHook({
      tool_name: "Agent",
      tool_input: { model: "fable", prompt: "x" },
    });
    expect(out).toBe("");
  });
});

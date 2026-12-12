import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { armFor } from "./lib/compactionTrial.mjs";

const HOOK = fileURLToPath(
  new URL("./instruct-implementer-handoff.mjs", import.meta.url),
);
const SESSION = "8f2b1c66-0000-4000-8000-0123456789ab";

const dirs = [];

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop(), { recursive: true, force: true });
});

function makeDir(prefix) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
}

function agentIdInArm(arm) {
  for (let i = 0; ; i++) {
    const id = `a${i.toString(16).padStart(16, "0")}`;
    if (armFor(id) === arm) return id;
  }
}

const assistantLine = (contextTokens) =>
  `${JSON.stringify({
    type: "assistant",
    message: {
      usage: {
        input_tokens: 4,
        cache_read_input_tokens: contextTokens - 4,
        cache_creation_input_tokens: 0,
      },
    },
  })}\n`;

// A checkout outside any repository, so the trial directory is under it, and
// a session transcript beside the agent's own, laid out as the harness does.
function setup(agentId) {
  const checkout = makeDir("trial-checkout-");
  const projects = makeDir("trial-projects-");
  const transcript = join(projects, `${SESSION}.jsonl`);
  writeFileSync(transcript, "");
  const subagents = join(projects, SESSION, "subagents");
  mkdirSync(subagents, { recursive: true });
  const agentTranscript = join(subagents, `agent-${agentId}.jsonl`);
  return {
    checkout,
    transcript,
    trialDir: join(checkout, "scratch", "compaction-trial"),
    setContext: (tokens) =>
      writeFileSync(agentTranscript, assistantLine(tokens)),
  };
}

// The PostToolUse payload measured for a subagent's tool call.
const postToolUse = (env, extra = {}) => ({
  session_id: SESSION,
  transcript_path: env.transcript,
  cwd: env.checkout,
  permission_mode: "bypassPermissions",
  hook_event_name: "PostToolUse",
  tool_name: "Read",
  tool_input: { file_path: "/workspace/README.md" },
  tool_response: { type: "text" },
  tool_use_id: "toolu_01",
  model: "claude-opus-5-5",
  context_window: { context_window_size: 1_000_000 },
  ...extra,
});

function runHook(payload) {
  const { status, stdout, stderr } = spawnSync("node", [HOOK], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
  });
  return { status, stdout, stderr };
}

function logLines(trialDir) {
  return readFileSync(join(trialDir, "arms.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

describe("instruct-implementer-handoff hook", () => {
  it("tells a handoff-arm implementer to hand off past the point, once", () => {
    const agentId = agentIdInArm("handoff");
    const env = setup(agentId);
    const payload = postToolUse(env, {
      agent_id: agentId,
      agent_type: "implementer",
    });

    env.setContext(250_000);
    expect(runHook(payload)).toMatchObject({ status: 0, stdout: "" });

    env.setContext(260_000);
    const first = runHook(payload);
    expect(first.status).toBe(0);
    const output = JSON.parse(first.stdout).hookSpecificOutput;
    expect(output.hookEventName).toBe("PostToolUse");
    const handoff = join(env.trialDir, "handoffs", `${agentId}.md`);
    expect(output.additionalContext).toContain("260000 tokens");
    expect(output.additionalContext).toContain("WIP commit");
    expect(output.additionalContext).toContain(`Write a handoff to ${handoff}`);
    expect(output.additionalContext).toContain("`Handoff: <path>`");
    expect(output.additionalContext).toContain(
      "its prompt naming the handoff's path",
    );

    env.setContext(300_000);
    for (let i = 0; i < 3; i++) {
      expect(runHook(payload)).toMatchObject({ status: 0, stdout: "" });
    }
  });

  it("logs one line per implementer agent with its arm", () => {
    for (const arm of ["as-now", "blocked", "handoff"]) {
      const agentId = agentIdInArm(arm);
      const env = setup(agentId);
      env.setContext(10_000);
      const payload = postToolUse(env, {
        agent_id: agentId,
        agent_type: "implementer",
      });
      for (let i = 0; i < 3; i++) runHook(payload);
      const lines = logLines(env.trialDir);
      expect(lines, arm).toHaveLength(1);
      expect(lines[0], arm).toMatchObject({
        agent_id: agentId,
        arm,
        continues: null,
        session_id: SESSION,
        cwd: env.checkout,
        model: "claude-opus-5-5",
        context_window_size: 1_000_000,
      });
      expect(Number.isNaN(Date.parse(lines[0].time)), arm).toBe(false);
    }
  });

  it("gives the as-now and blocked arms no instruction past the point", () => {
    for (const arm of ["as-now", "blocked"]) {
      const agentId = agentIdInArm(arm);
      const env = setup(agentId);
      env.setContext(600_000);
      const result = runHook(
        postToolUse(env, { agent_id: agentId, agent_type: "implementer" }),
      );
      expect(result, arm).toMatchObject({ status: 0, stdout: "" });
    }
  });

  it("passes the main session and other agent types untouched", () => {
    const agentId = agentIdInArm("handoff");
    const env = setup(agentId);
    env.setContext(600_000);
    const payloads = [
      postToolUse(env),
      postToolUse(env, { agent_id: agentId, agent_type: "Explore" }),
      postToolUse(env, { agent_id: agentId, agent_type: "general-purpose" }),
      postToolUse(env, { agent_id: agentId }),
      postToolUse(env, { agent_type: "implementer" }),
    ];
    for (const payload of payloads) {
      expect(runHook(payload)).toMatchObject({ status: 0, stdout: "" });
    }
    expect(existsSync(env.trialDir)).toBe(false);
  });

  it("gives no instruction when the agent transcript cannot be read", () => {
    const agentId = agentIdInArm("handoff");
    const env = setup(agentId);
    const result = runHook(
      postToolUse(env, { agent_id: agentId, agent_type: "implementer" }),
    );
    expect(result).toMatchObject({ status: 0, stdout: "" });
  });

  it("exits 0 with no output on an unreadable event", () => {
    for (const payload of ["", "not json", "null", "[]", "7", "{"]) {
      expect(runHook(payload), payload).toMatchObject({
        status: 0,
        stdout: "",
      });
    }
  });
});

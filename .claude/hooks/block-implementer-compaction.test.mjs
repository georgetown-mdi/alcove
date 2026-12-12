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
  new URL("./block-implementer-compaction.mjs", import.meta.url),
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

// A checkout outside any repository, so the trial directory is under it, and
// a session transcript beside the agent's own, laid out as the harness does.
function setup(agentId, contextTokens) {
  const checkout = makeDir("trial-checkout-");
  const projects = makeDir("trial-projects-");
  const transcript = join(projects, `${SESSION}.jsonl`);
  writeFileSync(transcript, "");
  const subagents = join(projects, SESSION, "subagents");
  mkdirSync(subagents, { recursive: true });
  writeFileSync(
    join(subagents, `agent-${agentId}.jsonl`),
    `${JSON.stringify({
      type: "assistant",
      message: {
        usage: {
          input_tokens: 4,
          cache_read_input_tokens: contextTokens - 4,
          cache_creation_input_tokens: 0,
        },
      },
    })}\n`,
  );
  return {
    checkout,
    transcript,
    trialDir: join(checkout, "scratch", "compaction-trial"),
  };
}

// The PreCompact payload measured for a subagent's compaction.
const preCompact = (env, extra = {}) => ({
  session_id: SESSION,
  transcript_path: env.transcript,
  cwd: env.checkout,
  hook_event_name: "PreCompact",
  trigger: "auto",
  custom_instructions: null,
  ...extra,
});

// The PostToolUse payload measured for a subagent's tool call, which records
// the agent's window before any compaction.
const postToolUse = (env, extra = {}) => ({
  session_id: SESSION,
  transcript_path: env.transcript,
  cwd: env.checkout,
  hook_event_name: "PostToolUse",
  tool_name: "Read",
  tool_input: { file_path: "/x" },
  tool_response: {},
  model: "claude-opus-5-5",
  context_window: { context_window_size: 1_000_000 },
  ...extra,
});

function run(hook, payload) {
  const { status, stdout, stderr } = spawnSync("node", [hook], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
  });
  return { status, stdout, stderr };
}

const HANDOFF_HOOK = fileURLToPath(
  new URL("./instruct-implementer-handoff.mjs", import.meta.url),
);

function blockedAgent(contextTokens, window = 1_000_000) {
  const agentId = agentIdInArm("blocked");
  const env = setup(agentId, contextTokens);
  const agent = { agent_id: agentId, agent_type: "implementer" };
  run(
    HANDOFF_HOOK,
    postToolUse(env, {
      ...agent,
      context_window: { context_window_size: window },
    }),
  );
  return { env, agent };
}

describe("block-implementer-compaction hook", () => {
  it("holds a blocked-arm implementer's compaction below the release point", () => {
    const { env, agent } = blockedAgent(400_000);
    const result = run(HOOK, preCompact(env, agent));
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
  });

  it("releases it past the release point", () => {
    const { env, agent } = blockedAgent(850_001);
    expect(run(HOOK, preCompact(env, agent)).status).toBe(0);
    const { env: atPoint, agent: atAgent } = blockedAgent(850_000);
    expect(run(HOOK, preCompact(atPoint, atAgent)).status).toBe(2);
  });

  it("does not hold an agent whose window is under 1M or not recorded", () => {
    const small = blockedAgent(150_000, 200_000);
    expect(run(HOOK, preCompact(small.env, small.agent)).status).toBe(0);

    const agentId = agentIdInArm("blocked");
    const env = setup(agentId, 400_000);
    const agent = { agent_id: agentId, agent_type: "implementer" };
    expect(run(HOOK, preCompact(env, agent)).status).toBe(0);
  });

  it("does not hold a manual compaction", () => {
    const { env, agent } = blockedAgent(400_000);
    expect(
      run(HOOK, preCompact(env, { ...agent, trigger: "manual" })).status,
    ).toBe(0);
  });

  it("does not hold an unreadable agent transcript", () => {
    const { env, agent } = blockedAgent(400_000);
    const missing = { ...env, transcript: join(env.checkout, "gone.jsonl") };
    expect(run(HOOK, preCompact(missing, agent)).status).toBe(0);
  });

  it("passes the as-now and handoff arms and logs each arm once", () => {
    for (const arm of ["as-now", "handoff"]) {
      const agentId = agentIdInArm(arm);
      const env = setup(agentId, 400_000);
      const agent = { agent_id: agentId, agent_type: "implementer" };
      for (let i = 0; i < 2; i++) {
        const result = run(HOOK, preCompact(env, agent));
        expect(result.status, arm).toBe(0);
        expect(result.stdout, arm).toBe("");
      }
      const lines = readFileSync(join(env.trialDir, "arms.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        agent_id: agentId,
        arm,
        continues: null,
        session_id: SESSION,
        cwd: env.checkout,
      });
      expect(Number.isNaN(Date.parse(lines[0].time))).toBe(false);
    }
  });

  it("passes the main session and other agent types untouched", () => {
    const agentId = agentIdInArm("blocked");
    const env = setup(agentId, 400_000);
    const payloads = [
      preCompact(env),
      preCompact(env, { agent_id: agentId, agent_type: "Explore" }),
      preCompact(env, { agent_id: agentId }),
      preCompact(env, { agent_type: "implementer" }),
    ];
    for (const payload of payloads) {
      const result = run(HOOK, payload);
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
    }
    expect(existsSync(env.trialDir)).toBe(false);
  });

  it("never blocks on an unreadable event", () => {
    for (const payload of ["", "not json", "null", "[]", "7", "{"]) {
      const result = run(HOOK, payload);
      expect(result.status, payload).toBe(0);
      expect(result.stdout, payload).toBe("");
    }
  });
});

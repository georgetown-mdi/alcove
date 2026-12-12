import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  agentTranscriptPath,
  armFor,
  ARMS,
  assignArm,
  continuedAgentId,
  lastContextTokens,
  trialAgentId,
} from "./compactionTrial.mjs";

const dirs = [];

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop(), { recursive: true, force: true });
});

function makeDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "compaction-trial-")));
  dirs.push(dir);
  return dir;
}

const assistant = (input, cacheRead, cacheCreation, output = 0) =>
  JSON.stringify({
    type: "assistant",
    message: {
      role: "assistant",
      model: "claude-opus-5-5",
      usage: {
        input_tokens: input,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheCreation,
        output_tokens: output,
      },
    },
  });

const toolResult = (bytes) =>
  JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "tool_result" }] },
    toolUseResult: { stdout: "x".repeat(bytes) },
  });

function writeTranscript(lines) {
  const path = join(makeDir(), "agent.jsonl");
  writeFileSync(path, `${lines.join("\n")}\n`);
  return path;
}

describe("armFor", () => {
  it("gives one agent id the same arm on every call", () => {
    for (const id of ["a9d5915596af8e503", "0", "ffffffffffffffff"]) {
      const arm = armFor(id);
      expect(ARMS).toContain(arm);
      for (let i = 0; i < 5; i++) expect(armFor(id)).toBe(arm);
    }
  });

  it("spreads agent ids across both arms", () => {
    const counts = Object.fromEntries(ARMS.map((arm) => [arm, 0]));
    const total = 3000;
    for (let i = 0; i < total; i++) {
      counts[armFor(`a${i.toString(16).padStart(16, "0")}`)] += 1;
    }
    for (const arm of ARMS) {
      expect(counts[arm], arm).toBeGreaterThan(total / 2 - 150);
      expect(counts[arm], arm).toBeLessThan(total / 2 + 150);
    }
  });
});

describe("trialAgentId", () => {
  it("names an implementer agent's id", () => {
    expect(trialAgentId({ agent_type: "implementer", agent_id: "abc" })).toBe(
      "abc",
    );
  });

  it("names nothing for the main session or another agent type", () => {
    expect(trialAgentId({ session_id: "s" })).toBeNull();
    expect(trialAgentId({ agent_type: "implementer" })).toBeNull();
    expect(trialAgentId({ agent_type: "Explore", agent_id: "abc" })).toBeNull();
    expect(trialAgentId({ agent_type: "implementer", agent_id: 7 })).toBeNull();
    expect(
      trialAgentId({ agent_type: "implementer", agent_id: "" }),
    ).toBeNull();
  });
});

describe("agentTranscriptPath", () => {
  it("derives the agent's transcript from the session's", () => {
    expect(
      agentTranscriptPath({
        transcript_path: "/home/node/.claude/projects/-workspace/s1.jsonl",
        agent_id: "a12",
      }),
    ).toBe(
      "/home/node/.claude/projects/-workspace/s1/subagents/agent-a12.jsonl",
    );
  });

  it("derives nothing from a missing transcript or an id unsafe in a path", () => {
    expect(agentTranscriptPath({ agent_id: "a12" })).toBeNull();
    expect(
      agentTranscriptPath({ transcript_path: "/t/s1.json", agent_id: "a12" }),
    ).toBeNull();
    expect(
      agentTranscriptPath({ transcript_path: "/t/s1.jsonl", agent_id: "../x" }),
    ).toBeNull();
  });
});

describe("lastContextTokens", () => {
  it("sums the last assistant entry's input, cache-read and cache-creation tokens", () => {
    const path = writeTranscript([
      assistant(1, 1000, 10),
      toolResult(100),
      assistant(3, 200_000, 5_000),
      toolResult(100),
    ]);
    expect(lastContextTokens(path)).toBe(205_003);
  });

  it("counts the last entry's output tokens, which the next call sends", () => {
    const path = writeTranscript([assistant(3, 200_000, 5_000, 12_000)]);
    expect(lastContextTokens(path)).toBe(217_003);
  });

  it("reads back past a tool result longer than the first tail window", () => {
    const path = writeTranscript([
      assistant(2, 300_000, 0),
      toolResult(1024 * 1024),
    ]);
    expect(lastContextTokens(path)).toBe(300_002);
  });

  it("skips a synthetic assistant entry reporting no tokens", () => {
    const path = writeTranscript([assistant(5, 90_000, 0), assistant(0, 0, 0)]);
    expect(lastContextTokens(path)).toBe(90_005);
  });

  it("skips a line still being written", () => {
    const path = join(makeDir(), "agent.jsonl");
    writeFileSync(
      path,
      `${assistant(1, 50_000, 0)}\n${assistant(1, 60_000, 0).slice(0, 40)}`,
    );
    expect(lastContextTokens(path)).toBe(50_001);
  });

  it("gives nothing for a missing file or one with no usage in its tail", () => {
    expect(lastContextTokens(join(makeDir(), "none.jsonl"))).toBeNull();
    expect(lastContextTokens(writeTranscript([toolResult(10)]))).toBeNull();
    expect(
      lastContextTokens(
        writeTranscript([assistant(1, 1, 1), toolResult(5 * 1024 * 1024)]),
      ),
    ).toBeNull();
  });
});

const SESSION = "8f2b1c66-0000-4000-8000-0123456789ab";

function agentIdInArm(arm, skip = 0) {
  for (let i = 0, found = 0; ; i++) {
    const id = `a${i.toString(16).padStart(16, "0")}`;
    if (armFor(id) === arm && found++ === skip) return id;
  }
}

const userPrompt = (content) =>
  JSON.stringify({
    parentUuid: null,
    isSidechain: true,
    type: "user",
    message: { role: "user", content },
  });

// A trial directory and a session transcript with its agents' transcripts
// beside it, laid out as the harness does.
function trialSetup() {
  const projects = makeDir();
  const transcript = join(projects, `${SESSION}.jsonl`);
  writeFileSync(transcript, "");
  const subagents = join(projects, SESSION, "subagents");
  mkdirSync(subagents, { recursive: true });
  const trialDir = join(makeDir(), "scratch", "compaction-trial");
  return {
    trialDir,
    event: (agentId) => ({
      session_id: SESSION,
      transcript_path: transcript,
      agent_id: agentId,
      agent_type: "implementer",
      context_window: { context_window_size: 1_000_000 },
    }),
    writePrompt: (agentId, lines) =>
      writeFileSync(
        join(subagents, `agent-${agentId}.jsonl`),
        `${lines.join("\n")}\n`,
      ),
    log: () =>
      readFileSync(join(trialDir, "arms.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

const handoffPrompt = (agentId) =>
  `Continue the branch from the handoff at /workspace/scratch/compaction-trial/handoffs/${agentId}.md and the committed diff.`;

describe("continuedAgentId", () => {
  it("names the agent whose handoff the prompt names, in text or blocks", () => {
    const id = "a0e67501e246f8e96";
    expect(
      continuedAgentId(writeTranscript([userPrompt(handoffPrompt(id))])),
    ).toBe(id);
    expect(
      continuedAgentId(
        writeTranscript([
          userPrompt([{ type: "text", text: handoffPrompt(id) }]),
        ]),
      ),
    ).toBe(id);
  });

  it("reads only the first user message", () => {
    const path = writeTranscript([
      userPrompt("Fix the review findings."),
      assistant(3, 20_000, 0),
      userPrompt(handoffPrompt("a0e67501e246f8e96")),
    ]);
    expect(continuedAgentId(path)).toBeNull();
  });

  it("names nothing for a missing file or a prompt past the head", () => {
    expect(continuedAgentId(null)).toBeNull();
    expect(continuedAgentId(join(makeDir(), "none.jsonl"))).toBeNull();
    const long = `${"x".repeat(300 * 1024)} ${handoffPrompt("a1")}`;
    expect(continuedAgentId(writeTranscript([userPrompt(long)]))).toBeNull();
  });
});

describe("assignArm", () => {
  it("gives a continuation its predecessor's recorded arm and logs the link", () => {
    const env = trialSetup();
    const predecessor = agentIdInArm("handoff");
    env.writePrompt(predecessor, [userPrompt("Implement the item.")]);
    expect(assignArm(env.trialDir, env.event(predecessor))).toBe("handoff");

    const continuation = agentIdInArm("as-now");
    env.writePrompt(continuation, [userPrompt(handoffPrompt(predecessor))]);
    for (let i = 0; i < 3; i++) {
      expect(assignArm(env.trialDir, env.event(continuation))).toBe("handoff");
    }

    const lines = env.log();
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      agent_id: predecessor,
      arm: "handoff",
      continues: null,
    });
    expect(lines[1]).toMatchObject({
      agent_id: continuation,
      arm: "handoff",
      continues: predecessor,
      context_window_size: 1_000_000,
    });
  });

  it("gives a continuation of an unrecorded predecessor that id's hashed arm", () => {
    const env = trialSetup();
    const predecessor = agentIdInArm("handoff");
    const continuation = agentIdInArm("as-now");
    env.writePrompt(continuation, [userPrompt(handoffPrompt(predecessor))]);
    expect(assignArm(env.trialDir, env.event(continuation))).toBe("handoff");
    expect(env.log()[0]).toMatchObject({ continues: predecessor });
  });

  it("keeps the hashed arm for a prompt naming no handoff", () => {
    const env = trialSetup();
    const agentId = agentIdInArm("as-now", 1);
    env.writePrompt(agentId, [userPrompt("Implement the item.")]);
    expect(assignArm(env.trialDir, env.event(agentId))).toBe("as-now");
    expect(env.log()).toEqual([
      expect.objectContaining({ agent_id: agentId, continues: null }),
    ]);
  });

  it("gives an agent its recorded arm over its hashed arm", () => {
    const env = trialSetup();
    const agentId = agentIdInArm("as-now");
    mkdirSync(join(env.trialDir, "marks"), { recursive: true });
    writeFileSync(
      join(env.trialDir, "marks", `${agentId}.arm`),
      `${JSON.stringify({ agent_id: agentId, arm: "handoff" })}\n`,
    );
    expect(assignArm(env.trialDir, env.event(agentId))).toBe("handoff");
  });

  it("keeps a recorded arm the trial never assigns", () => {
    const env = trialSetup();
    const agentId = agentIdInArm("handoff");
    mkdirSync(join(env.trialDir, "marks"), { recursive: true });
    writeFileSync(
      join(env.trialDir, "marks", `${agentId}.arm`),
      `${JSON.stringify({ agent_id: agentId, arm: "blocked" })}\n`,
    );
    expect(assignArm(env.trialDir, env.event(agentId))).toBe("blocked");
  });

  it("falls back to the hashed arm when the transcript cannot be read", () => {
    const env = trialSetup();
    const agentId = agentIdInArm("handoff", 1);
    expect(assignArm(env.trialDir, env.event(agentId))).toBe("handoff");
    expect(env.log()[0]).toMatchObject({ agent_id: agentId, continues: null });
  });
});

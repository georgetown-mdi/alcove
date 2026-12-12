import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  agentTranscriptPath,
  armFor,
  ARMS,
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

const assistant = (input, cacheRead, cacheCreation) =>
  JSON.stringify({
    type: "assistant",
    message: {
      role: "assistant",
      model: "claude-opus-5-5",
      usage: {
        input_tokens: input,
        cache_read_input_tokens: cacheRead,
        cache_creation_input_tokens: cacheCreation,
        output_tokens: 900,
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

  it("spreads agent ids across the three arms", () => {
    const counts = Object.fromEntries(ARMS.map((arm) => [arm, 0]));
    const total = 3000;
    for (let i = 0; i < total; i++) {
      counts[armFor(`a${i.toString(16).padStart(16, "0")}`)] += 1;
    }
    for (const arm of ARMS) {
      expect(counts[arm], arm).toBeGreaterThan(total / 3 - 150);
      expect(counts[arm], arm).toBeLessThan(total / 3 + 150);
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

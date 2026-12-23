import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HOOK = fileURLToPath(
  new URL("./block-detached-launch.mjs", import.meta.url),
);
const AGENT_ID = "a0123456789abcdef";

// Run the hook as a real subprocess with a synthesized PreToolUse payload on
// stdin, the way Claude Code invokes it. Exit 0 allows the Bash call, exit 2
// blocks it and feeds stderr back to Claude.
function runHook(payload) {
  const { status, stderr } = spawnSync("node", [HOOK], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
  });
  return { status, stderr };
}

function mainSession(command) {
  return runHook({ tool_name: "Bash", tool_input: { command } });
}

function subagent(command) {
  return runHook({
    tool_name: "Bash",
    agent_id: AGENT_ID,
    tool_input: { command },
  });
}

function expectRefused({ status, stderr }, command, happened) {
  expect(status, command).toBe(2);
  expect(stderr, command).toContain("block-detached-launch");
  expect(stderr, command).toContain(happened);
  expect(stderr, command).toContain("run_in_background");
  expect(stderr, command).toContain("timeout 3600 <command>");
}

describe("block-detached-launch hook", () => {
  it("blocks nohup, setsid and disown in any session's command", () => {
    for (const [name, commands] of Object.entries({
      nohup: [
        "nohup npm test",
        "nohup npm test > log 2>&1 &",
        "cd apps/cli && nohup npm test &",
        "CI=1 env -C apps/cli nohup npm test",
        "nohup timeout 3000 npm test &",
        "timeout 3000 nohup npm test &",
        "for s in 1 2; do A=$s nohup npm test & done",
        "if ! nohup npm test; then echo no; fi",
        "(nohup npm test &)",
        "/usr/bin/nohup npm test",
        "exec nohup npm test",
        "echo start\nnohup npm test",
        "cat <<'EOF' > x\ntext\nEOF\nnohup npm test",
      ],
      setsid: [
        "setsid npm test",
        "setsid -f npm test",
        "true; setsid npm test",
      ],
      disown: [
        "npm test & disown",
        "timeout 900 npm test > /dev/null 2>&1 & disown 2>/dev/null; true",
        "timeout 900 npm test &\ndisown %1",
      ],
    })) {
      for (const command of commands) {
        for (const run of [mainSession, subagent]) {
          expectRefused(run(command), command, `\`${name}\``);
        }
      }
    }
  });

  it("allows those words where they are not the command that runs", () => {
    for (const command of [
      "grep -n nohup file",
      "grep -rn 'nohup npm test &' .claude/hooks",
      "grep -nE 'nohup|setsid|disown' CLAUDE.md",
      "git commit -m 'Refuse setsid and disown'",
      'git commit -m "Refuse a launch\n\nnohup npm test & is refused; setsid too"',
      "cat nohup.out",
      "rm nohup setsid.txt",
      "command -v setsid",
      "which nohup setsid",
      "for p in nohup setsid; do command -v $p; done",
      "cat > note.md <<'EOF'\nnohup npm test &\ndisown\nEOF",
      "git commit -F - <<EOF\nsetsid npm test\nEOF",
      "true # nohup npm test &",
    ]) {
      for (const run of [mainSession, subagent]) {
        expect(run(command).status, command).toBe(0);
      }
    }
  });

  it("blocks a subagent's backgrounded command that no timeout bounds", () => {
    for (const command of [
      "npm test &",
      "npm test > log 2>&1 & echo started",
      "npm test 2>&1& sleep 1",
      "npm run lint & npm run typecheck & wait",
      "timeout 600 npm run lint & npm run typecheck & wait",
      "timeout 5 true; npm test &",
      "timeout 0 npm test &",
      "echo timeout 600 npm test &",
      "cd apps/cli && npm test &",
      "npm test | tail -5 &",
      "(npm test; echo $?) &",
      "timeout 5 true; (npm test; echo $?) &",
      "{ npm test; echo $?; } &",
      "for w in a b; do npm test -w $w & done; wait",
      "until test -s out; do :; done & wait",
      "(cd apps/cli && npm test &)",
      'timeout "$T" npm run lint & npm run typecheck & wait',
      "x=$((a & b)); npm test &",
    ]) {
      expectRefused(subagent(command), command, "no `timeout <N>`");
    }
  });

  it("blocks a subagent's backgrounded loop, brace group or function call with a timeout only inside", () => {
    for (const command of [
      "for w in a b; do timeout 600 npm test -w $w; done & wait",
      "{ timeout 600 npm test; echo $?; } & wait",
      "(timeout 600 npm test; echo $?) & wait",
      "run() { timeout 60 npm test; }; run & wait",
    ]) {
      const result = subagent(command);
      expectRefused(result, command, "no `timeout <N>` around it");
      expect(result.stderr, command).toContain("timeout 600 sh -c '");
    }
  });

  it("allows a subagent's backgrounded command under its own timeout", () => {
    for (const command of [
      "timeout 600 npm test &",
      "timeout 600 npm test > log 2>&1 & sleep 1; tail -5 log",
      "timeout 600 npm run lint & timeout 600 npm run typecheck & wait",
      "CI=1 env -C apps/cli timeout 10m npm test &",
      "gtimeout -k 5 600 npm test &",
      "cd apps/cli && timeout 600 npm test &",
      "timeout 600 npm test | tail -5 &",
      "(cd apps/cli && timeout 600 npm test) &",
      "for w in a b; do timeout 600 npm test -w $w & done; wait",
      "timeout $T npm test &",
      'timeout "$T" npm test & wait',
      "timeout -k 5 ${T}s npm test &",
      "timeout 600 sh -c 'npm run lint & npm run typecheck & wait'",
    ]) {
      expect(subagent(command).status, command).toBe(0);
    }
  });

  it("does not take another use of an ampersand for a launch", () => {
    for (const command of [
      "npm run lint && npm test",
      "npm test 2>&1 | tail -5",
      "npm test &> log",
      "npm test >& log",
      "npm test |& tail -5",
      "exec 3<&0",
      "x=$((flags & 4)); echo $x",
      "if (( n & 1 )); then echo odd; fi",
      "curl 'http://localhost/?a=1&b=2'",
      'echo "a & b"',
      "echo a \\& b",
      "git commit -m 'Run lint & typecheck'",
      "cat <<EOF\nnpm test &\nEOF",
      "true # npm test &",
    ]) {
      expect(subagent(command).status, command).toBe(0);
    }
  });

  it("allows any backgrounded command in the main session", () => {
    for (const agent_id of [undefined, ""]) {
      const { status } = runHook({
        tool_name: "Bash",
        agent_id,
        tool_input: { command: "npm run dev & sleep 3; curl localhost:3000" },
      });
      expect(status, String(agent_id)).toBe(0);
    }
  });

  it("allows the background form its refusals name", () => {
    for (const agent_id of [undefined, AGENT_ID]) {
      const { status } = runHook({
        tool_name: "Bash",
        agent_id,
        tool_input: {
          command: "timeout 3600 npm test",
          run_in_background: true,
        },
      });
      expect(status, String(agent_id)).toBe(0);
    }
  });

  it("ignores tools other than Bash and an unreadable event", () => {
    expect(
      runHook({ tool_name: "Agent", tool_input: { prompt: "nohup x" } }).status,
    ).toBe(0);
    expect(runHook({ tool_name: "Bash", tool_input: {} }).status).toBe(0);
    expect(runHook("not json").status).toBe(0);
  });
});

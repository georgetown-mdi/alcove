import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HOOK = fileURLToPath(new URL("./block-sleep-poll.mjs", import.meta.url));

// Run the hook as a real subprocess with a synthesized PreToolUse payload on
// stdin, the way Claude Code invokes it. Exit 0 allows the Bash call, exit 2
// blocks it and feeds stderr back to Claude, so both are expected outcomes here
// and neither may throw.
function runHook(payload) {
  const { status, stderr } = spawnSync("node", [HOOK], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  return { status, stderr };
}

function verdict(command) {
  return runHook({ tool_name: "Bash", tool_input: { command } });
}

function background(command) {
  return runHook({
    tool_name: "Bash",
    tool_input: { command, run_in_background: true },
  });
}

function expectBlocked(commands) {
  for (const command of commands) {
    const { status, stderr } = verdict(command);
    expect(status, command).toBe(2);
    expect(stderr, command).toContain("block-sleep-poll");
    expect(stderr, command).toContain("run_in_background");
  }
}

function expectAllowed(commands) {
  for (const command of commands) {
    expect(verdict(command).status, command).toBe(0);
  }
}

describe("block-sleep-poll hook", () => {
  it("ignores tools other than Bash", () => {
    const { status } = runHook({
      tool_name: "Agent",
      tool_input: { prompt: "sleep 60" },
    });
    expect(status).toBe(0);
  });

  it("blocks a bare sleep at or past the threshold, in every unit", () => {
    expectBlocked(["sleep 5", "sleep 30", "  sleep 120  ", "sleep 2m"]);
  });

  it("allows a short settle, which is not a poll", () => {
    expectAllowed(["sleep 1", "sleep 0.5", "sleep 4.9"]);
  });

  it("allows a sleep that is not part of a wait loop", () => {
    expectAllowed([
      "sleep 60 && npm run build",
      "npm run dev & sleep 30; curl localhost:3000",
      "timeout 60 sleep 30",
    ]);
  });

  it("allows a command that merely mentions sleeping", () => {
    expectAllowed([
      "echo sleep 60",
      "grep -rn 'sleep 60' scripts",
      'node -e "await new Promise((r) => setTimeout(r, 60000))"',
    ]);
  });

  it("names the timeout wrapper a background wait needs", () => {
    const { status, stderr } = background("sleep 800");
    expect(status).toBe(2);
    expect(stderr).toContain("800-second sleep");
    expect(stderr).toContain("run_in_background, opening with `timeout <N>`");
    expect(stderr).toContain("timeout 170 sh -c 'until");
  });

  it("names the duration it refused", () => {
    expect(verdict("sleep 1m").stderr).toContain("60-second sleep");
  });

  it("reads only a command that is a naked sleep", () => {
    expect(verdict("sleep 1.5h").stderr).toContain("5400-second sleep");
    expectAllowed(["sleep 90 &", "sleep", "sleep infinity", "sleep -- 90"]);
  });

  it("blocks a sleeping wait loop with no bound, whatever it waits on", () => {
    const refused = [
      'until ! ps aux | grep -q "[e]slint"; do sleep 10; done',
      'while ps aux | grep "[e]slint" >/dev/null; do sleep 30; done; echo linted',
      "until curl -sf localhost:3000; do sleep 5; done",
      "while ! test -f build/done; do sleep 30; done",
      "until [ -f /tmp/out ] && ! kill -0 $(pgrep -f vitest); do sleep 30; done",
      'while kill -0 "$pid" 2>/dev/null; do sleep 2; done',
      "while pgrep -f 'npm run build' >/dev/null\ndo\n  sleep 5\ndone",
      "while sleep 5; do curl -sf localhost:3000 && break; done",
      "npm run build & until ! pgrep -f rollup; do sleep 1; done; echo built",
      "timeout 30 npm test; while kill -0 1234; do sleep 2; done",
      "timeout 5 bash -c 'true'; while kill -0 1234; do sleep 2; done",
      "timeout 5 bash -c 'true' && until ! pgrep -f vitest; do sleep 3; done",
    ];
    for (const command of refused) {
      const { status, stderr } = verdict(command);
      expect(status, command).toBe(2);
      expect(stderr, command).toContain("no upper bound");
      expect(stderr, command).toContain("timeout 170 sh -c 'until");
      expect(stderr, command).toContain("$((n+=1)) -gt 80");
    }
  });

  it("allows a wait loop bounded by a timeout wrapper, a counter or a deadline", () => {
    expectAllowed([
      `timeout 600 sh -c 'until ! ps aux | grep -q "[e]slint"; do sleep 10; done'`,
      "timeout 600 bash -c 'until curl -sf localhost:3000; do sleep 2; done'",
      'timeout 600 bash -c "while kill -0 $pid 2>/dev/null; do sleep 2; done"',
      "timeout -s KILL 10m sh -c 'until ! pgrep -f vitest; do sleep 5; done'",
      "gtimeout 600 zsh -c 'until test -f build/done; do sleep 2; done'",
      "n=0; until curl -sf localhost:3000 || [ $((n+=1)) -gt 300 ]; do sleep 2; done",
      "i=0; until ! pgrep vitest; do sleep 2; i=$((i+1)); [ $i -ge 60 ] && break; done",
      "while ! test -f out && (( SECONDS < 600 )); do sleep 2; done",
      "end=$((SECONDS+600)); while kill -0 $pid && [ $SECONDS -lt $end ]; do sleep 2; done",
      "stop=$(( $(date +%s) + 600 )); until curl -sf localhost:3000 || [ $(date +%s) -ge $stop ]; do sleep 2; done",
    ]);
  });

  it("blocks a loop that waits without sleep, whatever timeout stands beside it", () => {
    const decoy = "timeout 550 tail --pid=0 -f /dev/null & ";
    for (const command of [
      "until test -s out; do timeout 5 tail -f /dev/null; done",
      "until test -s out; do timeout 5 tail -n 0 -F log; done",
      "while timeout 5 tail --follow=name log; do test -s out && break; done",
      "until test -s out; do read -t 5 < /dev/zero; done",
      "until test -s out; do read -r -t 5 line < fifo; done",
      "while ! read -rt5 line; do echo waiting; done",
      "until read -t 5 line; do echo waiting; done",
      "while read -t 5 line || ! test -s out; do echo waiting; done",
      "while read -t 0; do echo waiting; done",
      "until test -s out; do inotifywait -q -t 5 .; done",
      "while inotifywait -q log; do test -s out && break; done",
      "until test -s out; do timeout 5 cat /dev/zero > /dev/null; done",
      "bash -c 'until test -s out; do read -t 5 < /dev/zero; done'",
      "timeout 5 true; bash -c 'until test -s out; do read -t 5; done'",
    ]) {
      for (const line of [command, decoy + command]) {
        const { status, stderr } = verdict(line);
        expect(status, line).toBe(2);
        expect(stderr, line).toContain("no upper bound");
        expect(stderr, line).toContain("timeout 170 sh -c 'until");
      }
    }
  });

  it("allows a loop that waits without sleep once something bounds it", () => {
    expectAllowed([
      "timeout 600 sh -c 'until test -s out; do timeout 5 tail -f /dev/null; done'",
      "timeout 600 bash -c 'until test -s out; do read -t 5 < /dev/zero; done'",
      "timeout 600 sh -c 'until test -s out; do inotifywait -q -t 5 .; done'",
      "timeout 600 sh -c 'until test -s out; do read -t 5; done' & wait",
      "n=0; until test -s out || [ $((n+=1)) -gt 80 ]; do timeout 5 tail -f /dev/null; done",
      "until test -s out || [ $SECONDS -gt 600 ]; do read -t 5 < /dev/zero; done",
      "until test -s out || [ $SECONDS -gt 600 ]; do inotifywait -q -t 5 .; done",
    ]);
  });

  it("allows a followed file outside a loop, and a loop that reads to the end of its input", () => {
    expectAllowed([
      "timeout 170 tail -f --pid=1 /dev/null",
      "timeout 170 tail -f --pid=1 /dev/null; tail -5 log",
      "timeout 550 tail --pid=0 -f /dev/null & wait",
      "for i in 1 2 3; do timeout 5 tail -f /dev/null; done",
      'while read -r file; do tail -n 3 "$file"; done < list',
      "while IFS= read -r line; do :; done < list",
      "while read -r n; do timeout 5 tail -f --pid=$n /dev/null; done < pids",
      "until test -s out; do tail -n 5 log; done",
      'while read -t 5 line; do echo "$line"; done < fifo',
      "while IFS= read -r -t 0.5 line <&3; do :; done",
    ]);
  });

  it("judges a loop inside another loop by its own bound", () => {
    for (const command of [
      "while read -r p; do while kill -0 $p; do :; done; done < pids",
      "while true; do until test -s out; do :; done; done",
      "while read -r p; do while read -r q; do until test -s $q; do :; done; done < $p; done < list",
      "while [ $((n+=1)) -lt 5 ]; do until test -s out; do sleep 2; done; done",
    ]) {
      const { status, stderr } = verdict(command);
      expect(status, command).toBe(2);
      expect(stderr, command).toContain("no upper bound");
    }
    expectAllowed([
      "while read -r p; do while read -r q; do :; done < $p; done < list",
      "while read -r p; do until test -s $p || [ $((n+=1)) -gt 80 ]; do sleep 2; done; done < list",
      "timeout 600 sh -c 'while read -r p; do while kill -0 $p; do sleep 2; done; done < pids'",
    ]);
  });

  it("blocks a busy wait that only a timeout on another command bounds", () => {
    for (const command of [
      "until grep -q WORD FILE && ! pgrep -f PATTERN >/dev/null; do :; done; timeout 1 true",
      "timeout 1 true; until grep -q WORD FILE; do :; done",
      "timeout 590 tail --pid=0 -f /dev/null & until grep -q WORD FILE; do :; done",
      "while ! grep -q WORD FILE; do true; done",
      "while kill -0 1234\ndo\n  :\ndone",
    ]) {
      const { status, stderr } = verdict(command);
      expect(status, command).toBe(2);
      expect(stderr, command).toContain("no upper bound");
    }
    expectAllowed([
      "timeout 600 sh -c 'until grep -q WORD FILE && ! pgrep -f PATTERN >/dev/null; do sleep 2; done'",
      "timeout 600 sh -c 'until grep -q WORD FILE; do :; done'",
      "until mkdir lock || [ $SECONDS -gt 5 ]; do :; done",
    ]);
  });

  it("does not read a loop without sleep in a quoted string, a comment or a heredoc", () => {
    expectAllowed([
      "git commit -m 'Refuse until test -s out; do :; done'",
      'git commit -m "Refuse until test -s out; do read -t 5; done"',
      "grep -n 'while true; do :; done' docs/*.md",
      "cat > note.md <<'EOF'\nuntil test -s out; do :; done\nEOF",
      "true # until test -s out; do :; done",
    ]);
  });

  it("allows a loop that does not wait, or that is not an until or while loop", () => {
    expectAllowed([
      "kill -0 1234 && echo alive",
      "pgrep -f vitest || npm test",
      "while pgrep -f vitest; do pkill -f vitest; done",
      "for i in $(seq 60); do curl -sf localhost:3000 && break; sleep 2; done",
      "grep -n 'until ! kill -0' .claude/hooks/*.mjs",
    ]);
  });

  it("blocks a background command that no timeout bounds, naming the wrapped form", () => {
    const refused = [
      "npm run lint",
      "sleep 20; echo done",
      "timeout 0 npm run dev",
      "timeout 0s npm run dev",
      "timeout 600",
      "timeout npm run dev",
      "timeout 600 npm run build && npm run dev",
      "timeout 600 npm run build; npm run dev",
      "timeout 600 npm run build || npm run dev",
      "timeout 600 npm run build\nnpm run dev",
      "timeout 5 true & sleep 999",
      "timeout 5 true &",
    ];
    for (const command of refused) {
      const { status, stderr } = background(command);
      expect(status, command).toBe(2);
      expect(stderr, command).toContain("run_in_background");
      expect(stderr, command).toContain("timeout 900 sh -c");
    }
  });

  it("allows a background command a non-zero timeout bounds whole", () => {
    for (const command of [
      "timeout 900 npm run lint",
      "  timeout 15m npm test -w apps/cli",
      "timeout 900 npm run lint 2>&1 | tee /tmp/lint.log",
      "timeout -s KILL -k 5 1h npm run test:browser -w apps/web",
      "timeout --kill-after=5 --preserve-status 0.5h npm test",
      "gtimeout 600 npm run build",
      "timeout 900 sh -c 'cd apps/web && npm test; echo done'",
      'timeout 900 bash -c "npm run build && npm test"',
      "timeout 600 sh -c 'until curl -sf localhost:3000; do sleep 2; done'",
      "timeout 5 sh -c 'a && b'",
      "timeout 900 sh -c 'npm run dev & npm test'",
      "timeout 900 npm test &> /tmp/test.log",
      "timeout 900 npm test >& /tmp/test.log",
      "timeout 900 npm test |& tee /tmp/test.log",
    ]) {
      expect(background(command).status, command).toBe(0);
    }
  });

  it("allows setup before, and a read-only tail after, a bounded background command", () => {
    for (const command of [
      "cd apps/web && timeout 900 npm test",
      "env timeout 600 npm run lint",
      "env -C /w timeout 600 npm run lint",
      "W=/w; env -C $W timeout 590 npm run x > /tmp/l 2>&1; echo exit=$?",
      'cd /w && timeout 9 npm t; echo "e $?"',
      'PORT=3471 timeout 1500 npm run test:browser > /tmp/b.log 2>&1; echo "exit $?" >> /tmp/b.log',
      "export CI=1; timeout 900 npm test",
      "timeout 900 npm run lint > /tmp/l.log 2>&1; echo exit=$?; tail -20 /tmp/l.log",
      "timeout 900 npm test > /tmp/t.log 2>&1; grep -c FAIL /tmp/t.log | head -3",
      "timeout 600 npm run build && timeout 900 npm test",
      "timeout 600 npm run build || echo build failed",
      "timeout 600 npm test > /tmp/t.log 2>/dev/null; cat /tmp/t.log | grep 'a|b'",
      "timeout 5 a | tail -n 5",
      "timeout 5 a 2>&1 | grep -v x | head -3",
      "timeout 5 a | timeout 5 b",
      "timeout 5 a; grep x log 2>/dev/null; cat log 2>//dev/null",
      "timeout 5 a; tail -n 5 log",
      "timeout 5 a; tail -5 log",
      "timeout 5 a; tail -n5 -q log",
      "timeout 5 a; tail --lines=20 log",
      "timeout 5 a; tail -c 100 --quiet log",
      "timeout 5 a; echo dev",
      "timeout 5 a; grep -c dev log",
      "timeout 900 sh -c 'echo $(date) `pwd`'",
      "timeout 5 a; grep '$(x)' log",
    ]) {
      expect(background(command).status, command).toBe(0);
    }
  });

  it("blocks a background command any unbounded element of which runs on", () => {
    const refused = [
      "cd /w && npm test",
      "W=/w; env -C $W npm test",
      "timeout 0 npm test; echo $?",
      "echo hi; npm test",
      "cd /w; timeout 5 a; sleep 1000",
      "X=$(sleep 99) timeout 5 a",
      "timeout 5 a; npm test",
      "npm test; echo $?",
      'env -C /w npm test; echo "exit=$?"',
      "W=1 npm test",
      "cd /w; tail -f log",
      "timeout 5 a; tail -f log",
      "timeout 5 a; tail -n 5 -F log",
      "timeout 5 a; tail --follow=name log",
      "timeout 5 a && npm run dev",
      "timeout 5 a || npm run dev",
      "timeout 5 a & npm run dev",
      "echo $(npm test)",
      "W=$(npm test); timeout 5 a",
      "cd /w",
      "echo done",
      "tail -5 /tmp/log",
      "(npm test; echo $?)",
      "cat <<EOF\nx\nEOF",
      "timeout 5 cat <<EOF\nx\nEOF",
      "timeout 5 a;\nnpm test",
      "sleep 1000; echo $?",
      "while true; do npm test; done; echo $?",
      "timeout 5 a; echo `npm test`",
      "cd /w; cat /dev/zero | tail -F f",
      "timeout 5 a; cat /dev/zero | grep x",
      "timeout 5 a; cat <(npm test)",
      "timeout 5 a; git status",
      "timeout 5 a; rm -rf /tmp/x",
      'timeout 5 a "$(sleep 9999)"',
      "timeout 5 a `sleep 9999`",
      'timeout 900 sh -c "echo $(sleep 9999)"',
      "timeout 5 a > >(npm run dev)",
      "timeout 5 a | npm run dev",
      "timeout 5 a | tail -n 1 | npm run dev",
      "timeout 5 a |& sleep 9999",
      "timeout 5 a | tail -f log",
    ];
    for (const command of refused) {
      const { status, stderr } = background(command);
      expect(status, command).toBe(2);
      expect(stderr, command).toContain("run_in_background");
    }
  });

  it("refuses a read-only element that follows a file or reads a device, however written", () => {
    const refused = [
      "timeout 5 a; tail +1f log",
      "timeout 5 a; tail +f log",
      "timeout 5 a; tail -f log",
      "timeout 5 a; tail -s 1 log",
      "timeout 5 a; tail --retry log",
      "timeout 5 a; tail -n 5 --retry log",
      "timeout 5 a; tail -n +5 log",
      "timeout 5 a; tail -n log",
      "timeout 5 a; tail --fol log",
      "timeout 5 a; tail --f log",
      "timeout 5 a; tail --follow log",
      "timeout 5 a; tail --foll=descriptor log",
      'timeout 5 a; tail "-f" log',
      "timeout 5 a; tail '-F' log",
      'timeout 5 a; tail "--follow" log',
      "timeout 5 a; tail -n5f log",
      "timeout 5 a; tail -qF log",
      "timeout 5 a; \\tail -f log",
      'timeout 5 a; "tail" -f log',
      'timeout 5 a; cat "/dev/zero"',
      "timeout 5 a; cat '/dev/zero'",
      "timeout 5 a; cat //dev/zero",
      "timeout 5 a; cat /dev/./zero",
      "timeout 5 a; cat ../../dev/zero",
      "timeout 5 a; cat < /dev/zero",
      "timeout 5 a; cat </dev/urandom",
      "timeout 5 a; grep -f/dev/zero log",
      "timeout 5 a; cat /dev/stdin",
    ];
    for (const command of refused) {
      expect(background(command).status, command).toBe(2);
    }
  });

  it("reads the background rule only on a run_in_background call", () => {
    expectAllowed(["npm run lint", "timeout 0 npm test"]);
    expect(
      runHook({
        tool_name: "Bash",
        tool_input: { command: "npm run lint", run_in_background: false },
      }).status,
    ).toBe(0);
  });

  it("allows a malformed or absent payload rather than wedging Bash", () => {
    const { status } = spawnSync("node", [HOOK], {
      input: "not json",
      encoding: "utf8",
    });
    expect(status).toBe(0);
    expect(runHook({ tool_name: "Bash", tool_input: {} }).status).toBe(0);
  });
});

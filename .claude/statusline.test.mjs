import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const STATUSLINE = fileURLToPath(new URL("./statusline.mjs", import.meta.url));

// Every run gets a temporary HOME, so no case reads or writes the real log.
let home;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "statusline-home-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

// Run it the way the harness does: the payload on stdin, one line on stdout. A
// statusline that exits nonzero or throws puts a stack trace where the line goes,
// so every case asserts the exit status too.
function render(payload) {
  const { status, stdout } = spawnSync("node", [STATUSLINE], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, HOME: home },
  });
  return { status, line: stdout };
}

const full = () => ({
  model: { display_name: "Opus 5" },
  context_window: {
    used_percentage: 42.4,
    context_window_size: 1000000,
    current_usage: {
      input_tokens: 1000,
      cache_read_input_tokens: 117000,
      cache_creation_input_tokens: 20000,
      output_tokens: 3000,
    },
  },
  cost: { total_cost_usd: 1.239 },
  rate_limits: {
    five_hour: { used_percentage: 12 },
    seven_day: { used_percentage: 33.6 },
  },
});

describe("statusline", () => {
  it("renders a full payload", () => {
    const { status, line } = render(full());
    expect(status).toBe(0);
    expect(line).toBe("Opus 5 | ctx 42% (141k) | last -- | $1.24 | 7d 34%");
  });

  it("shows no 5-hour reading when the payload has only that one", () => {
    const { status, line } = render({
      rate_limits: { five_hour: { used_percentage: 12 } },
    });
    expect(status).toBe(0);
    expect(line).toBe("model? | ctx -- | last --");
  });

  it("shows no window size beside a captured payload's percentage", () => {
    const { status, line } = render({
      model: { display_name: "Opus 5" },
      context_window: {
        context_window_size: 1000000,
        current_usage: {
          input_tokens: 2,
          output_tokens: 441,
          cache_creation_input_tokens: 487,
          cache_read_input_tokens: 113898,
        },
        used_percentage: 34,
      },
    });
    expect(status).toBe(0);
    expect(line).toContain("ctx 34% (115k)");
    expect(line).not.toContain("1000k");
  });

  it("falls back to the percentage when a usage subfield is missing", () => {
    const payload = full();
    delete payload.context_window.current_usage.cache_creation_input_tokens;
    const { status, line } = render(payload);
    expect(status).toBe(0);
    expect(line).toContain("ctx 42%");
    expect(line).not.toContain("NaN");
    expect(line).not.toContain("(");
  });

  it("renders placeholders for a payload carrying nothing", () => {
    const { status, line } = render({});
    expect(status).toBe(0);
    expect(line).toBe("model? | ctx -- | last --");
  });

  it("exits quietly on garbage stdin", () => {
    const { status, line } = render("}{ not json");
    expect(status).toBe(0);
    expect(line).toBe("statusline: unreadable payload");
  });
});

describe("statusline usage log", () => {
  const reading = (used_percentage, resets_at = 4102444800) => ({
    session_id: "session-a",
    rate_limits: { seven_day: { used_percentage, resets_at } },
  });
  const claudeDir = () => join(home, ".claude");
  const logged = () =>
    readFileSync(join(claudeDir(), "usage-readings.jsonl"), "utf8")
      .split("\n")
      .filter((text) => text !== "")
      .map((text) => JSON.parse(text));
  const last = () =>
    readFileSync(join(claudeDir(), "usage-readings.last"), "utf8");

  beforeEach(() => {
    mkdirSync(claudeDir());
  });

  it("appends a new reading and records it as the last one", () => {
    expect(render(reading(33.6)).status).toBe(0);
    const [entry, ...rest] = logged();
    expect(rest).toEqual([]);
    expect(Object.keys(entry)).toEqual([
      "t",
      "weeklyUsedPercent",
      "resetsAt",
      "session",
    ]);
    expect(entry).toMatchObject({
      weeklyUsedPercent: 33.6,
      resetsAt: 4102444800,
      session: "session-a",
    });
    expect(new Date(entry.t).toISOString()).toBe(entry.t);
    expect(last()).toBe("33.6|4102444800");
  });

  it("does not append the same reading again", () => {
    render(reading(33));
    render({ ...reading(33), session_id: "session-b" });
    expect(logged()).toHaveLength(1);
  });

  it("appends when the percent or the reset time changes", () => {
    render(reading(33));
    render(reading(34));
    render(reading(34, 4103049600));
    expect(
      logged().map((entry) => [entry.weeklyUsedPercent, entry.resetsAt]),
    ).toEqual([
      [33, 4102444800],
      [34, 4102444800],
      [34, 4103049600],
    ]);
    expect(last()).toBe("34|4103049600");
  });

  it("writes nothing for a reading whose reset time has passed", () => {
    const { status } = render(reading(98, 1000000000));
    expect(status).toBe(0);
    expect(readdirSync(claudeDir())).toEqual([]);
  });

  it("writes null for a reset time and session the payload lacks", () => {
    render({ rate_limits: { seven_day: { used_percentage: 5 } } });
    expect(logged()).toMatchObject([{ resetsAt: null, session: null }]);
    expect(last()).toBe("5|");
  });

  it("writes nothing for a payload with no weekly value", () => {
    const { status } = render({
      rate_limits: { five_hour: { used_percentage: 12 } },
    });
    expect(status).toBe(0);
    expect(readdirSync(claudeDir())).toEqual([]);
  });

  // A file where the folder belongs refuses the write for root too, which a
  // permission bit would not.
  it("prints the line when the folder cannot be written", () => {
    rmSync(claudeDir(), { recursive: true });
    writeFileSync(claudeDir(), "");
    const { status, line } = render(reading(33));
    expect(status).toBe(0);
    expect(line).toBe("model? | ctx -- | last -- | 7d 33%");
    expect(existsSync(join(claudeDir(), "usage-readings.jsonl"))).toBe(false);
  });
});

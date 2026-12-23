#!/usr/bin/env node
// Claude Code statusline: model | context usage | session cost | weekly plan
// usage. Reads the statusline JSON payload on stdin, prints a single line, and
// logs the weekly usage under ~/.claude.

import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const READINGS = join(homedir(), ".claude", "usage-readings.jsonl");
const LAST_READING = join(homedir(), ".claude", "usage-readings.last");

// The weekly share is account-wide, so a reading covers every session. The log
// is what .claude/scripts/retro/review-day.mjs reads, taking differences
// between lines.
function logWeeklyReading(status) {
  const weekly = status.rate_limits?.seven_day;
  if (!Number.isFinite(weekly?.used_percentage)) return;
  // A session idle across a reset still holds the old week's reading.
  const { resets_at: resetsAt } = weekly;
  if (Number.isFinite(resetsAt) && resetsAt * 1000 <= Date.now()) return;
  const key = `${weekly.used_percentage}|${weekly.resets_at ?? ""}`;
  try {
    let last = "";
    try {
      last = readFileSync(LAST_READING, "utf8");
    } catch {
      /* first reading */
    }
    if (last === key) return;
    appendFileSync(
      READINGS,
      `${JSON.stringify({
        t: new Date().toISOString(),
        weeklyUsedPercent: weekly.used_percentage,
        resetsAt: weekly.resets_at ?? null,
        session: status.session_id ?? null,
      })}\n`,
    );
    writeFileSync(LAST_READING, key);
  } catch {
    /* an unwritable log skips the reading; the line still prints */
  }
}

const RED = "\x1b[31m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";

// Local time, so it reads against a wall clock. Resolves from TZ in the
// environment Claude Code passes down (America/New_York here).
const formatClock = (date) =>
  date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

let raw = "";
process.stdin.on("data", (chunk) => {
  raw += chunk;
});
// A statusline is decoration: a stream that fails takes the line with it rather
// than putting a stack trace where the line belongs.
process.stdin.on("error", () => {
  process.exit(0);
});
process.stdin.on("end", () => {
  let status;
  try {
    status = JSON.parse(raw);
  } catch {
    process.stdout.write("statusline: unreadable payload");
    return;
  }

  const parts = [];

  const modelName = status.model?.display_name ?? status.model?.id ?? "model?";
  parts.push(
    /fable/i.test(modelName) ? `${RED}${modelName}${RESET}` : modelName,
  );

  const contextWindow = status.context_window;
  if (Number.isFinite(contextWindow?.used_percentage)) {
    const usage = contextWindow.current_usage;
    // Summed blind, a subfield the payload leaves out renders as "NaNk". The
    // count is shown only when all four are numbers; the percentage alone is
    // the fallback, as it is for a payload carrying no usage at all. The
    // percentage is against the auto-compact window, not context_window_size,
    // so no denominator is shown.
    const counted = [
      usage?.input_tokens,
      usage?.cache_read_input_tokens,
      usage?.cache_creation_input_tokens,
      usage?.output_tokens,
    ];
    const usedTokens = counted.every((count) => Number.isFinite(count))
      ? counted.reduce((sum, count) => sum + count, 0)
      : null;
    const percent = Math.round(contextWindow.used_percentage);
    const kilo = (n) => `${Math.round(n / 1000)}k`;
    const detail =
      usedTokens != null
        ? `ctx ${percent}% (${kilo(usedTokens)})`
        : `ctx ${percent}%`;
    const color = percent >= 80 ? RED : percent >= 60 ? YELLOW : "";
    parts.push(color ? `${color}${detail}${RESET}` : detail);
  } else {
    parts.push("ctx --");
  }

  // The transcript is appended on every message, so its mtime is the last
  // conversation update -- and so the age of the prompt cache written with it.
  let lastUpdate = null;
  try {
    if (status.transcript_path)
      lastUpdate = statSync(status.transcript_path).mtimeMs;
  } catch {
    /* transcript not written yet */
  }

  // An absolute time, never a relative age or an age-derived color: the
  // statusline re-renders on conversation updates, not on a timer, so it is
  // frozen for the whole idle stretch this is meant to measure. A wall-clock
  // time stays true while stale; "idle 3s" would not. The prompt cache holds
  // for an hour past this (measured), which is a glance at a clock away.
  parts.push(
    lastUpdate == null
      ? "last --"
      : `last ${formatClock(new Date(lastUpdate))}`,
  );

  const totalCost = status.cost?.total_cost_usd;
  if (Number.isFinite(totalCost)) parts.push(`$${totalCost.toFixed(2)}`);

  logWeeklyReading(status);
  const sevenDay = status.rate_limits?.seven_day?.used_percentage;
  if (Number.isFinite(sevenDay)) parts.push(`7d ${Math.round(sevenDay)}%`);

  process.stdout.write(parts.join(" | "));
});

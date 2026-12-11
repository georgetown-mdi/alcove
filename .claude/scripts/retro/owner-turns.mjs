#!/usr/bin/env node
//
// Owner-turn step of the retro kit: extracts every owner turn of the window
// from the transcript stores, labels each by script (ownerClasses.mjs), and
// writes the tallies a script can make, with the turns that need a person's
// judgment listed apart.
//
// Usage:
//   node owner-turns.mjs --cut ISO --end ISO --kit DIR --out-dir DIR
//     (--project NAME=DIR | --root NAME=DIR)... [--exclude SESSION]...
//     [--baseline DIR [--baseline-classed FILE]] [--sample N]
//
// --project names one project directory of a store, --root a store's
// `projects` directory, every project directory under it read; NAME labels
// the store (host, container). --exclude leaves out every session whose id
// starts with SESSION. --kit is the window's kit output (cost.mjs's
// rollups.json, map.mjs's pr-cost.json), --baseline the baseline window's,
// with the baseline's owner turns in its classed.json unless
// --baseline-classed names another file. --sample (default 150) is the size
// of the non-cue sample, seeded by the --end value.
//
// Writes classed.json (every turn and its script label), owner-turns.json
// (the tallies) and owner-judge.txt (the turns for judgment) to --out-dir,
// and a summary to stdout.
//
// Rules:
//   - An owner turn is a top-level session's user entry or queued message of
//     kind typed, command or interrupt (aggregate.mjs's ownerKind) in the
//     window, cut <= timestamp < end, a slash command logged twice counting
//     once (aggregate.mjs's isCommandTwin). A worktree agent's file
//     (`agent-*.jsonl`) holds no owner turn, and an entry from the `sdk-cli`
//     entry point is a scripted launch, not one. A turn a resumed session
//     copies (same timestamp and text) counts once.
//   - A turn's text drops its system reminders; a command's text is its
//     arguments. Its `prev` is the session's last assistant text before it.
//   - Days are trend.mjs's: a UTC day with spend, a merge or an owner turn.
//     The per-PR rows count merged PRs not authored by Dependabot. A ratio's
//     interval is trend.mjs's bootstrap over days.
//   - The like-for-like class table labels both windows by script from the
//     same fields: when the baseline's rows have no `prev`, both windows are
//     labelled without it, from their text cut to 300 characters.
//   - A write into a docket directory is a Write or Edit of a file in it, or a
//     Bash command with a `>` or `>>` redirect, a `tee` operand or a `mkdir`
//     operand naming it; a command that only reads it is not one.
//   - A docket span: each `scratch/docket-<date>/` directory written in the
//     window and dated on or after the cut's day, in the session writing it
//     most. It starts at that session's last /docket command or docket skill
//     call within 6 h before the first write (a skill call 120 s earlier),
//     else its last owner turn naming the docket within 2 h before, else its
//     last owner turn within 2 h before, else the first write. It ends 60 s
//     after the last of the session's writes to the directory before its next
//     /docket, /follow-ups or /wind-down, cut at the first gap over 60 min. A
//     turn two spans cover belongs to the first (by directory name).
//   - For judgment: every turn the correction cue fires on (is it a
//     correction, and its tag); --sample of the turns that neither a template
//     labels nor the cue fires on, those with the lowest sha1 of --end and id
//     (is it a correction); and in a docket span every ruling the sort leaves
//     unsorted and every turn classed IN (how it relates to the
//     recommendation). No other class is judged.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  commandNameOf,
  fileLineBatches,
  isCommandTwin,
  ownerKind,
} from "./aggregate.mjs";
import {
  parseFlags,
  parseInstant,
  r2,
  readJson,
  runWhenMain,
  UsageError,
} from "./args.mjs";
import { CLUSTERS, one, scriptLabel, sortRuling } from "./ownerClasses.mjs";
import { bootstrapRatio, perDay, ratioOfSums, seededRandom } from "./trend.mjs";

const USAGE =
  "Usage: node owner-turns.mjs --cut ISO --end ISO --kit DIR --out-dir DIR\n" +
  "         (--project NAME=DIR | --root NAME=DIR)... [--exclude SESSION]...\n" +
  "         [--baseline DIR [--baseline-classed FILE]] [--sample N]\n";

const HOUR = 3600e3;
const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
const DOCKET_DIR = /scratch\/(docket-\d{4}-\d{2}-\d{2}[a-z]?)\//;
const LIFECYCLE = /docket|follow-ups|wind-down/;
const DOCKET_PATH = `["']?[^\\s|;&<>"']*${DOCKET_DIR.source}`;
const OPERANDS = "(?:[^\\s|;&<>]+\\s+)*?";
// A write into a docket directory: a redirect (which a `cat <<` heredoc sent
// there is), a `tee` operand or a `mkdir` operand.
const BASH_WRITE = new RegExp(
  `>>?\\s*${DOCKET_PATH}|\\b(?:tee|mkdir)\\s+${OPERANDS}${DOCKET_PATH}`,
);

/** The docket directory a Bash `command` writes into, or null. */
export function bashDocketWrite(command) {
  const m = BASH_WRITE.exec(command || "");
  return m ? DOCKET_DIR.exec(m[0])[1] : null;
}

const ms = (ts) => Date.parse(ts);
const iso = (t) => new Date(t).toISOString();

function storeSpec(flag, value, root) {
  const m = /^([^=]+)=(.+)$/.exec(value);
  return m ? { name: m[1], dir: m[2], root } : `${flag} is not NAME=DIR`;
}

/**
 * Parse the owner-turn step's arguments. Returns `{ ok: true, options }` or
 * `{ ok: false, message }`.
 */
export function parseArgs(argv) {
  const parsed = parseFlags(argv, {
    values: [
      "--cut",
      "--end",
      "--kit",
      "--out-dir",
      "--baseline",
      "--baseline-classed",
      "--sample",
    ],
    lists: ["--project", "--root", "--exclude"],
    required: ["--cut", "--end", "--kit", "--out-dir"],
  });
  if (!parsed.ok) return parsed;
  if (parsed.positionals.length) {
    return { ok: false, message: `unexpected ${parsed.positionals[0]}` };
  }
  const { values: v, lists } = parsed;
  const cutMs = parseInstant(v["--cut"]);
  const endMs = parseInstant(v["--end"]);
  if (cutMs === null) return { ok: false, message: "--cut is not an ISO date" };
  if (endMs === null) return { ok: false, message: "--end is not an ISO date" };
  if (endMs <= cutMs) return { ok: false, message: "--end is not after --cut" };
  const stores = [
    ...lists["--project"].map((s) => storeSpec("--project", s, false)),
    ...lists["--root"].map((s) => storeSpec("--root", s, true)),
  ];
  const bad = stores.find((s) => typeof s === "string");
  if (bad) return { ok: false, message: bad };
  if (!stores.length) {
    return { ok: false, message: "name a store with --project or --root" };
  }
  if (v["--baseline-classed"] && !v["--baseline"]) {
    return { ok: false, message: "--baseline-classed needs --baseline" };
  }
  const sample = Number(v["--sample"] ?? 150);
  if (!Number.isInteger(sample) || sample < 0) {
    return { ok: false, message: "--sample is not a whole number" };
  }
  return {
    ok: true,
    options: {
      cut: v["--cut"],
      end: v["--end"],
      cutMs,
      endMs,
      kit: v["--kit"],
      outDir: v["--out-dir"],
      baseline: v["--baseline"] ?? null,
      baselineClassed: v["--baseline-classed"] ?? null,
      exclude: lists["--exclude"],
      stores,
      sample,
    },
  };
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) =>
      typeof b === "string" ? b : b?.type === "text" ? b.text || "" : "",
    )
    .join("\n");
}

function noteTools(e, at, events) {
  if (!Array.isArray(e.message.content)) return;
  for (const b of e.message.content) {
    if (b?.type !== "tool_use") continue;
    const input = b.input || {};
    if (b.name === "Skill" && LIFECYCLE.test(input.skill || "")) {
      events.push({ ...at, ts: e.timestamp, kind: "skill", name: input.skill });
    }
    const dir =
      (b.name === "Write" || b.name === "Edit"
        ? DOCKET_DIR.exec(input.file_path || "")?.[1]
        : null) || (b.name === "Bash" ? bashDocketWrite(input.command) : null);
    if (dir) events.push({ ...at, ts: e.timestamp, kind: "write", name: dir });
  }
}

async function scanSession(file, at, run) {
  const { cutMs, endMs, turns, events, bump } = run;
  const inWin = (ts) => ms(ts || "") >= cutMs && ms(ts || "") < endMs;
  let prev = "";
  let last = null;
  for await (const lines of fileLineBatches(file)) {
    for (const line of lines) {
      if (!line.trim()) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        bump("unparsable line");
        continue;
      }
      if (e.isSidechain) continue;
      if (e.type === "assistant" && e.message) {
        const t = textOf(e.message.content).trim();
        if (t) prev = t;
        if (inWin(e.timestamp)) noteTools(e, at, events);
        continue;
      }
      let txt;
      if (e.type === "user" && e.message && !e.isMeta) {
        const c = e.message.content;
        if (Array.isArray(c) && c.some((b) => b?.type === "tool_result")) {
          continue;
        }
        txt = textOf(c);
      } else if (
        e.type === "attachment" &&
        e.attachment?.type === "queued_command"
      ) {
        txt =
          typeof e.attachment.prompt === "string" ? e.attachment.prompt : "";
      } else continue;
      if (!inWin(e.timestamp)) continue;
      const kind = ownerKind(txt, e);
      if (kind !== "typed" && kind !== "command" && kind !== "interrupt") {
        continue;
      }
      const name = kind === "command" ? commandNameOf(txt) : null;
      if (name && LIFECYCLE.test(name)) {
        events.push({ ...at, ts: e.timestamp, kind: "slash", name });
      }
      if (kind !== "interrupt") {
        const cur = { kind, ms: ms(e.timestamp), txt, name, row: null };
        if (last && isCommandTwin(last, cur)) {
          if (last.row && last.kind === "typed") {
            last.row.slash = name;
            last.row.text = last.row.text.slice(name.length).trim();
          }
          last = null;
          bump("command logged twice");
          continue;
        }
        last = cur;
      }
      if (e.entrypoint === "sdk-cli") {
        bump("sdk-cli launch");
        continue;
      }
      const row = { ...at, ts: e.timestamp, prev: prev.slice(-700) };
      if (kind === "command") {
        const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(txt);
        row.slash = name;
        row.text = args ? args[1].trim() : "";
      } else {
        row.text = txt.replace(REMINDER, "").trim();
        if (!row.text) {
          bump("empty after reminders");
          continue;
        }
      }
      if (last && kind !== "interrupt") last.row = row;
      turns.push(row);
    }
  }
}

function projectDirs(store) {
  if (!store.root) return [store.dir];
  return fs
    .readdirSync(store.dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(store.dir, e.name));
}

/**
 * Every owner turn and docket event in the stores `options` names (as
 * parseArgs returns them): `{ turns, events, dropped }`, turns in time order
 * with ids from 1, `dropped` counting what was left out and why.
 */
export async function extract(options) {
  const dropped = {};
  const bump = (k) => (dropped[k] = (dropped[k] || 0) + 1);
  const run = { ...options, turns: [], events: [], bump };
  for (const store of options.stores) {
    for (const pd of projectDirs(store)) {
      let entries;
      try {
        entries = fs.readdirSync(pd, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (!ent.isFile() || !ent.name.endsWith(".jsonl")) continue;
        if (ent.name.startsWith("agent-")) continue;
        const sid = ent.name.slice(0, -".jsonl".length);
        const file = path.join(pd, ent.name);
        if (fs.statSync(file).mtimeMs < options.cutMs) continue;
        if (options.exclude.some((x) => sid.startsWith(x))) {
          bump("session excluded");
          continue;
        }
        await scanSession(file, { store: store.name, sid }, run);
      }
    }
  }
  const seen = new Set();
  const turns = run.turns
    .sort((a, b) => a.ts.localeCompare(b.ts) || a.sid.localeCompare(b.sid))
    .filter((r) => {
      const key = `${r.ts}|${r.slash ?? ""}|${r.text}`;
      if (seen.has(key)) {
        bump("copied into a resumed session");
        return false;
      }
      seen.add(key);
      return true;
    });
  turns.forEach((r, i) => (r.id = i + 1));
  return { turns, events: run.events, dropped };
}

/** The docket spans of `events` and `turns`, by the rule in the header. */
export function docketSpans(events, turns, cut) {
  const sorted = [...events].sort((a, b) => a.ts.localeCompare(b.ts));
  const dirs = new Map();
  for (const e of sorted) {
    if (e.kind !== "write") continue;
    if (!dirs.has(e.name))
      dirs.set(e.name, { store: e.store, bySid: new Map() });
    const d = dirs.get(e.name);
    if (!d.bySid.has(e.sid)) d.bySid.set(e.sid, []);
    d.bySid.get(e.sid).push(e.ts);
  }
  const used = new Set();
  const spans = [];
  for (const [dir, d] of [...dirs].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (dir.slice("docket-".length, "docket-".length + 10) < cut.slice(0, 10)) {
      continue;
    }
    const [sid, writes] = [...d.bySid].sort(
      (a, b) => b[1].length - a[1].length || a[1][0].localeCompare(b[1][0]),
    )[0];
    const first = writes[0];
    const marks = sorted.filter(
      (e) => e.sid === sid && (e.kind === "slash" || e.kind === "skill"),
    );
    const trigger = marks
      .filter(
        (e) =>
          /docket/.test(e.name) &&
          e.ts <= first &&
          ms(first) - ms(e.ts) < 6 * HOUR &&
          !used.has(e),
      )
      .pop();
    if (trigger) used.add(trigger);
    const before = turns.filter(
      (r) => r.sid === sid && r.ts <= first && ms(first) - ms(r.ts) < 2 * HOUR,
    );
    const words = before.filter((r) => /docket/i.test(r.text)).pop();
    const from = trigger
      ? trigger.kind === "skill"
        ? iso(ms(trigger.ts) - 120e3)
        : trigger.ts
      : ((words ?? before.at(-1))?.ts ?? first);
    const stop = marks.find((e) => e.ts > first && e.ts > from);
    const kept = [first];
    for (const t of writes.slice(1)) {
      if (stop && t >= stop.ts) break;
      if (ms(t) - ms(kept.at(-1)) > HOUR) break;
      kept.push(t);
    }
    spans.push({
      dir,
      store: sorted.find((e) => e.sid === sid).store,
      sid,
      from,
      to: iso(ms(kept.at(-1)) + 60e3),
      trigger: trigger
        ? `${trigger.kind} ${trigger.name}`
        : words
          ? `owner turn #${words.id}`
          : before.length
            ? "owner turn before the first write"
            : "first write",
      stop: stop ? `${stop.kind} ${stop.name} ${stop.ts}` : null,
      writes: writes.length,
      writesInSpan: kept.length,
      otherSessions: [...d.bySid.keys()].filter((s) => s !== sid),
    });
  }
  return spans;
}

const authorOf = (p) =>
  typeof p.author === "string" ? p.author : p.author?.login || "";

/**
 * One window's days as `{ turns, prs }` records: every day of `rollups.byDay`
 * with spend, every merge day in `prCost`, and every day of `rows`.
 */
export function dayRecords({ rollups, prCost }, rows) {
  const byDay = new Map();
  const day = (d) => byDay.get(d) || byDay.set(d, { turns: 0, prs: 0 }).get(d);
  for (const [d, usd] of Object.entries(rollups.byDay)) if (usd > 0) day(d);
  for (const p of prCost) {
    const r = day(p.mergedAt.slice(0, 10));
    if (!/dependabot/i.test(authorOf(p))) r.prs++;
  }
  for (const r of rows) day(r.ts.slice(0, 10)).turns++;
  return [...byDay.values()];
}

const both = (stat) => (b, c) => [stat(b), stat(c)];
const TURNS_PER_PR = ratioOfSums(
  (d) => d.turns,
  (d) => d.prs,
);
const sum = (days, k) => days.reduce((t, d) => t + d[k], 0);

function rates(days, n) {
  const prs = sum(days, "prs");
  return {
    activeDays: days.length,
    mergedPrs: prs,
    count: n,
    perDay: days.length ? r2(n / days.length) : null,
    per100Prs: prs ? r2((100 * n) / prs) : null,
  };
}

function countBy(rows, key) {
  const by = {};
  for (const r of rows) {
    const k = key(r);
    if (k !== null) by[k] = (by[k] || 0) + 1;
  }
  return by;
}

/**
 * The class counts of `cur` and `base` labelled by script from the same
 * fields, each per active day and per 100 merged PRs, with merge relays as
 * their own row.
 */
export function likeForLike(cur, base, curDays, baseDays) {
  const trimmed = base.some((r) => !("prev" in r));
  const label = (r) =>
    scriptLabel(
      trimmed ? { text: one(r.text).slice(0, 300), slash: r.slash } : r,
    );
  const key = (r) => {
    const l = label(r);
    return l.cls === "RE" && l.tag === "merge" ? ["RE", "RE merge"] : [l.cls];
  };
  const tally = (rows) => {
    const by = {};
    for (const r of rows) for (const k of key(r)) by[k] = (by[k] || 0) + 1;
    return by;
  };
  const b = tally(base);
  const c = tally(cur);
  const rows = [...new Set([...Object.keys(b), ...Object.keys(c)])]
    .sort()
    .map((cls) => ({
      cls,
      baseline: rates(baseDays, b[cls] || 0),
      current: rates(curDays, c[cls] || 0),
    }));
  return {
    note: trimmed
      ? "the baseline's rows have no prev text: both windows labelled without it, from text cut to 300 characters"
      : null,
    rows,
  };
}

function sampleKey(seed, id) {
  return crypto.createHash("sha1").update(`${seed}:${id}`).digest("hex");
}

/**
 * The step's output from extracted `turns` and `events`, the window's `kit`
 * (`{ rollups, prCost }`) and the baseline's (`{ rollups, prCost, rows }`, or
 * null): `{ classed, report, judge }`.
 */
export function ownerTurnReport({ turns, events, dropped }, kit, base, opts) {
  const { cut, end, sample } = opts;
  const classed = turns.map((r) => ({ ...r, ...scriptLabel(r), docket: null }));
  const spans = docketSpans(events, classed, cut);
  const inSpan = [];
  for (const s of spans) {
    for (const r of classed) {
      if (r.docket || r.sid !== s.sid || r.ts < s.from || r.ts > s.to) {
        continue;
      }
      if (r.slash === "/compact") continue;
      r.docket = s.dir;
      inSpan.push(r);
    }
  }
  const rulings = inSpan.filter((r) => r.cls === "RU");
  for (const r of rulings) r.sort = sortRuling(r);

  const curDays = dayRecords(kit, classed);
  const baseDays = base ? dayRecords(base, base.rows) : null;
  const random = seededRandom(1);
  const ratio = (pair) =>
    baseDays ? bootstrapRatio(baseDays, curDays, pair, { random }) : null;

  const corrections = classed.filter((r) => r.cue);
  const sampled = classed
    .filter((r) => r.rule !== "template" && !r.cue)
    .map((r) => [sampleKey(end, r.id), r])
    .sort((a, b) => a[0].localeCompare(b[0]))
    .slice(0, sample)
    .map(([, r]) => r)
    .sort((a, b) => a.id - b.id);
  const docketRulings = inSpan.filter(
    (r) => r.cls === "IN" || (r.cls === "RU" && r.sort === "unsorted"),
  );

  const clusters = {};
  for (const [name, re] of Object.entries(CLUSTERS)) {
    const hits = classed.filter((r) => re.test(r.text));
    clusters[name] = {
      regex: re.source,
      current: { ...rates(curDays, hits.length), ids: hits.map((r) => r.id) },
      baseline: base
        ? rates(baseDays, base.rows.filter((r) => re.test(r.text || "")).length)
        : null,
    };
  }

  const report = {
    cut: opts.cut,
    end: opts.end,
    byStore: countBy(classed, (r) => r.store),
    dropped,
    turns: {
      current: rates(curDays, classed.length),
      baseline: base ? rates(baseDays, base.rows.length) : null,
      perDay: ratio(both(perDay((d) => d.turns))),
      perPr: ratio(both(TURNS_PER_PR)),
    },
    classes: countBy(classed, (r) => r.cls),
    mergeRelays: rates(
      curDays,
      classed.filter((r) => r.cls === "RE" && r.tag === "merge").length,
    ),
    likeForLike: base
      ? likeForLike(classed, base.rows, curDays, baseDays)
      : null,
    docket: {
      spans,
      ownerTurns: inSpan.length,
      share: classed.length ? r2(inSpan.length / classed.length) : null,
      byClass: countBy(inSpan, (r) => r.cls),
      rulings: countBy(rulings, (r) => r.sort),
    },
    clusters,
    judgment: {
      corrections: corrections.length,
      sample: sampled.length,
      docketRulings: docketRulings.length,
      total: corrections.length + sampled.length + docketRulings.length,
    },
  };
  const fmt = (r) =>
    `#${r.id} ${r.store} ${r.sid.slice(0, 8)} ${r.ts.slice(0, 16)}` +
    `${r.docket ? ` ${r.docket}` : ""} [script ${r.cls}]\n` +
    `OWNER: ${r.slash ? `${r.slash} ` : ""}${one(r.text).slice(0, 900)}\n` +
    `PREV: ${one(r.prev).slice(-450)}\n`;
  const section = (title, rows) =>
    [`## ${title} (${rows.length})`, "", ...rows.map(fmt)].join("\n");
  const judge = [
    section(
      "Correction cue hits: a correction or not, and a correction's tag",
      corrections,
    ),
    section(
      `Sample of ${sampled.length} non-cue turns: a correction or not, and a correction's tag`,
      sampled,
    ),
    section(
      "Docket rulings: took the recommendation, took it with a rider, took a revised one, differed, no recommendation in view, or not a ruling",
      docketRulings,
    ),
  ].join("\n");
  return {
    classed: classed.map(({ prev, ...r }) => ({
      ...r,
      prev: prev.slice(-400),
    })),
    report,
    judge,
  };
}

const fmtRatio = (x) =>
  !x
    ? "no baseline"
    : x.notMeasured
      ? `not measured, ${x.notMeasured}`
      : `${r2(x.ratio)} [${r2(x.lo)}, ${r2(x.hi)}]${x.moved ? " moved" : ""}`;

/** The step's summary as text. */
export function formatSummary(report) {
  const t = report.turns.current;
  const d = report.docket;
  const j = report.judgment;
  return [
    `owner turns ${t.count} (${Object.entries(report.byStore)
      .map(([k, v]) => `${k} ${v}`)
      .join(
        ", ",
      )}); ${t.perDay} per active day over ${t.activeDays}, ${t.per100Prs} per 100 merged PRs over ${t.mergedPrs}`,
    `  ratio to baseline per day ${fmtRatio(report.turns.perDay)}; per PR ${fmtRatio(report.turns.perPr)}`,
    `merge relays ${report.mergeRelays.count}, ${report.mergeRelays.per100Prs} per 100 PRs`,
    `docket spans ${d.spans.length}, owner turns ${d.ownerTurns} (share ${d.share}); rulings ${JSON.stringify(d.rulings)}`,
    `clusters ${Object.entries(report.clusters)
      .map(([k, v]) => `${k} ${v.current.count}`)
      .join(", ")}`,
    `for judgment ${j.total}: ${j.corrections} cue hits, ${j.sample} sampled, ${j.docketRulings} docket rulings`,
  ].join("\n");
}

const readKitDir = (dir) => ({
  rollups: readJson(path.join(dir, "rollups.json")),
  prCost: readJson(path.join(dir, "pr-cost.json")),
});

async function main(argv) {
  const parsed = parseArgs(argv);
  if (!parsed.ok) throw new UsageError(parsed.message);
  const o = parsed.options;
  const base = o.baseline && {
    ...readKitDir(o.baseline),
    rows: readJson(o.baselineClassed ?? path.join(o.baseline, "classed.json")),
  };
  const out = ownerTurnReport(await extract(o), readKitDir(o.kit), base, o);
  fs.mkdirSync(o.outDir, { recursive: true });
  const write = (name, text) =>
    fs.writeFileSync(path.join(o.outDir, name), text);
  write("classed.json", JSON.stringify(out.classed));
  write("owner-turns.json", JSON.stringify(out.report, null, 1));
  write("owner-judge.txt", out.judge);
  console.log(formatSummary(out.report));
}

runWhenMain(import.meta.url, USAGE, main);

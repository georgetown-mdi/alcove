#!/usr/bin/env node
//
// Trend step of the retro spend kit: compares the current window's kit output
// with the baseline window's, one row per measure, per day beside per merged
// PR. Writes trend.json to --out and the table to stdout.
//
// Usage:
//   node trend.mjs --baseline DIR --current DIR [--review-day FILE]
//     [--ledgers DIR] [--repo DIR] [--ref REF] [--out FILE] [--draws N]
//     [--seed N]
//
// Each DIR is one window's kit output: rollups.json, sessions-enriched.json
// and agents.json from cost.mjs, pr-cost.json from map.mjs, followups.json
// when followups.mjs has run over it, and escapes.json when escapes.mjs has
// joined the labeler's labels over it. --out defaults to trend.json in the
// current DIR. --review-day is review-day.mjs's output: its rows print as not
// measured when it read no day's record, and a lens with no landed unit
// (`null`) prints as not measured. --ledgers is the review-round ledger
// directory, default scratch/review-rounds in the primary checkout. --repo
// and --ref (default this checkout and origin/staging) give the instruction
// files' sizes.
//
// Rules:
//   - A day is a UTC day with spend, a merge, an owner turn or a ledger row.
//     A merged PR counts on its merge day, an agent's cost on its first
//     call's day.
//   - Each ratio is current over baseline. Its interval is the 2.5% and 97.5%
//     quantiles over --draws (default 2000) draws, each resampling both
//     windows' days with replacement (seeded by --seed); a draw with no finite
//     ratio is dropped and the row's note counts the dropped draws. A row is
//     moved only when 1.0 lies outside its interval. The interval's
//     half-width is printed as the smallest change one window can detect.
//   - Main-session calls, wakes (all, and those of watch-prs.mjs) and
//     re-orientation dollars per compaction boundary are aggregate.mjs's,
//     whose header defines them.
//   - A ledger row of kind `light` or `fix-review` is one lens round, in the
//     window when its `date` is on or after the cut's UTC date and before the
//     end's. Its majors are clusters of severity `major` or `critical` with
//     verification `confirmed`; the verifier's refuted share is clusters with
//     verification `refuted` over clusters with any verification.
//   - An instruction file's size is its bytes at the last first-parent commit
//     of --ref before each window's cut and end.
//   - Size bands are the fixed cuts 65 / 451 / 1,203 changed lines.
//   - Cost per merged PR is method D (`costD`), each window's band means
//     weighted by the baseline's band shares. The bands both windows hold are
//     fixed once from the full windows and used by every draw.
//   - Escaped defects are escapes.json's follow-ups labelled defect, on the
//     follow-up's day. The share a round raised counts raised over raised
//     plus not raised; a defect with no ledger is left out and counted in the
//     row's note.
//   - A row whose input a window lacks, and every row no kit output measures,
//     prints as not measured with its reason, never as zero. An escaped-defect
//     row whose baseline alone lacks escapes.json prints the current window's
//     value with its interval over the current days, the baseline as not
//     measured.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isApparatusOrFix, PEAK_CTX_REPORTED } from "./analyze.mjs";
import { parseFlags, readJson, runWhenMain, UsageError } from "./args.mjs";

const USAGE =
  "Usage: node trend.mjs --baseline DIR --current DIR [--review-day FILE]\n" +
  "         [--ledgers DIR] [--repo DIR] [--ref REF] [--out FILE]\n" +
  "         [--draws N] [--seed N]\n";

/** The fixed size cuts, in changed lines (additions plus deletions). */
export const SIZE_CUTS = [65, 451, 1203];

/** The instruction files whose sizes the trend prints. */
export const INSTRUCTION_FILES = [
  "CLAUDE.md",
  ".claude/orchestration/ruleset.md",
  ".claude/pm/ruleset.md",
];

const LENS_KINDS = new Set(["light", "fix-review"]);

const CHECKOUT = fileURLToPath(new URL("../../..", import.meta.url));

const ORCHESTRATION_MISSING =
  "the kit output predates the main-session call, wake and re-orientation counts; re-run aggregate.mjs and cost.mjs";

const ESCAPES_MISSING =
  "escapes.json is missing; run escapes.mjs prepare, the labeler and escapes.mjs join";

const NOT_IN_KIT = [
  [
    "docket count, owner turns and share",
    "needs the owner-turn labels scout B writes",
  ],
  [
    "audit day's problems found and fixed",
    "no kit input records the audit day",
  ],
];

const REVIEW_DAY_COUNTS = [
  ["review day security escape count", "escapesSecurity"],
  ["review day findings raised before and still true", "raisedBefore"],
  ["review day owner calls", "ownerCalls"],
  ["review day items filed", "itemsFiled"],
  ["review day items delivered", "itemsDelivered"],
  ["review day fix PRs amended by a follow-up", "fixPrsAmended"],
];

/**
 * Parse the trend step's arguments. Returns `{ ok: true, options }` or
 * `{ ok: false, message }`.
 */
export function parseArgs(argv) {
  const parsed = parseFlags(argv, {
    values: [
      "--baseline",
      "--current",
      "--review-day",
      "--ledgers",
      "--repo",
      "--ref",
      "--out",
      "--draws",
      "--seed",
    ],
    required: ["--baseline", "--current"],
  });
  if (!parsed.ok) return parsed;
  if (parsed.positionals.length) {
    return { ok: false, message: `unexpected ${parsed.positionals[0]}` };
  }
  const v = parsed.values;
  const draws = Number(v["--draws"] ?? 2000);
  const seed = Number(v["--seed"] ?? 1);
  if (!Number.isInteger(draws) || draws < 1) {
    return { ok: false, message: "--draws is not a positive integer" };
  }
  if (!Number.isInteger(seed)) {
    return { ok: false, message: "--seed is not an integer" };
  }
  return {
    ok: true,
    options: {
      baseline: v["--baseline"],
      current: v["--current"],
      reviewDay: v["--review-day"] ?? null,
      ledgers: v["--ledgers"] ?? null,
      repo: v["--repo"] ?? CHECKOUT,
      ref: v["--ref"] ?? "origin/staging",
      out: v["--out"] ?? path.join(v["--current"], "trend.json"),
      draws,
      seed,
    },
  };
}

/** A seeded uniform generator on [0, 1). */
export function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sizeBand = (size) => {
  const i = SIZE_CUTS.findIndex((cut) => size <= cut);
  return i < 0 ? SIZE_CUTS.length : i;
};

const bandRange = (i) =>
  i === 0
    ? `<=${SIZE_CUTS[0]} lines`
    : i === SIZE_CUTS.length
      ? `>${SIZE_CUTS.at(-1)} lines`
      : `${SIZE_CUTS[i - 1] + 1}-${SIZE_CUTS[i]} lines`;

function newDay() {
  return {
    spend: 0,
    merged: 0,
    mainUSD: 0,
    ownerTurns: 0,
    apparatusUSD: 0,
    compactManual: 0,
    compactAuto: 0,
    compactTurns: 0,
    boundaries: 0,
    mainCalls: 0,
    wakes: 0,
    watchWakes: 0,
    reorientUSD: 0,
    lensRounds: 0,
    lensMajors: 0,
    verChecked: 0,
    verRefuted: 0,
    implOver500k: 0,
    followups: 0,
    planned: 0,
    unplanned: 0,
    seriesPRs: 0,
    defects: 0,
    defectsRaised: 0,
    defectsNotRaised: 0,
    defectsNoLedger: 0,
    bands: SIZE_CUTS.concat(0).map(() => ({ n: 0, usd: 0 })),
  };
}

/**
 * The lens rounds of the ledgers in `dir` (`*.jsonl`), each `{ date, majors,
 * checked, refuted }` by the rule in the header. Returns `{ rows }`, or
 * `{ missing }` saying why there are none. A malformed line is skipped.
 */
export function readLedgers(dir) {
  if (!fs.existsSync(dir)) return { missing: `no review ledgers at ${dir}` };
  const rows = [];
  for (const f of fs.readdirSync(dir).sort()) {
    if (!f.endsWith(".jsonl")) continue;
    for (const line of fs.readFileSync(path.join(dir, f), "utf8").split("\n")) {
      if (!line.trim()) continue;
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        continue;
      }
      if (!LENS_KINDS.has(r?.kind) || typeof r.date !== "string") continue;
      const clusters = Array.isArray(r.clusters) ? r.clusters : [];
      const verified = clusters.filter((c) => c?.verification);
      rows.push({
        date: r.date.slice(0, 10),
        majors: verified.filter(
          (c) =>
            (c.severity === "major" || c.severity === "critical") &&
            c.verification === "confirmed",
        ).length,
        checked: verified.length,
        refuted: verified.filter((c) => c.verification === "refuted").length,
      });
    }
  }
  return { rows };
}

/**
 * One window's kit output as per-day records, with the inputs it lacks.
 * `kit` has `rollups`, `sessions`, `agents`, `prCost`, `followups` and
 * `escapes` (each or null) and `ledgers` (readLedgers's result, or null).
 * Returns `{ days, missing, over500k, window }`: `missing` maps an input name
 * to why it is absent, and `window` is rollups.json's `{ cut, end }` or null.
 */
export function windowDays(kit) {
  const byDay = new Map();
  const day = (d) => byDay.get(d) || byDay.set(d, newDay()).get(d);
  const missing = {};
  for (const [d, usd] of Object.entries(kit.rollups.byDay)) day(d).spend += usd;
  if (kit.rollups.mainByDay) {
    for (const [d, usd] of Object.entries(kit.rollups.mainByDay)) {
      day(d).mainUSD += usd;
    }
  } else missing.mainByDay = "rollups.json has no mainByDay";
  for (const p of kit.prCost) {
    const r = day(p.mergedAt.slice(0, 10));
    r.merged++;
    const b = r.bands[sizeBand(p.size)];
    b.n++;
    b.usd += p.costD;
  }
  if (kit.sessions.every((s) => s.compactByDay)) {
    for (const s of kit.sessions) {
      for (const [d, k] of Object.entries(s.ownerByDay || {})) {
        day(d).ownerTurns +=
          (k.typed || 0) + (k.command || 0) + (k.interrupt || 0);
      }
      for (const [d, c] of Object.entries(s.compactByDay)) {
        const r = day(d);
        r.compactManual += c.manual;
        r.compactAuto += c.auto;
        r.compactTurns += c.ownerTurns;
        r.boundaries += c.manual + c.auto + (c.unknown || 0);
      }
    }
  } else {
    missing.sessionFields =
      "sessions-enriched.json predates the command-twin and compaction counts";
  }
  const { mainCallsByDay, reorientByDay } = kit.rollups;
  if (
    mainCallsByDay &&
    reorientByDay &&
    kit.sessions.every((s) => s.wakesByDay)
  ) {
    for (const [d, n] of Object.entries(mainCallsByDay)) day(d).mainCalls += n;
    for (const [d, usd] of Object.entries(reorientByDay)) {
      day(d).reorientUSD += usd;
    }
    for (const s of kit.sessions) {
      for (const [d, w] of Object.entries(s.wakesByDay)) {
        day(d).wakes += w.all;
        day(d).watchWakes += w.watch;
      }
    }
  } else missing.orchestration = ORCHESTRATION_MISSING;
  const window = kit.rollups.window?.cut ? kit.rollups.window : null;
  if (!kit.ledgers) missing.ledgers = "no review ledgers read";
  else if (kit.ledgers.missing) missing.ledgers = kit.ledgers.missing;
  else if (!window) missing.ledgers = "rollups.json has no window";
  else {
    const from = window.cut.slice(0, 10);
    const to = new Date(Date.parse(window.end)).toISOString().slice(0, 10);
    for (const l of kit.ledgers.rows) {
      if (l.date < from || l.date >= to) continue;
      const r = day(l.date);
      r.lensRounds++;
      r.lensMajors += l.majors;
      r.verChecked += l.checked;
      r.verRefuted += l.refuted;
    }
  }
  for (const a of kit.agents) {
    if (isApparatusOrFix(a)) day(a.firstTs.slice(0, 10)).apparatusUSD += a.cost;
  }
  const over500k = [];
  if (kit.agents.every((a) => "peakCtx" in a)) {
    for (const a of kit.agents) {
      if (a.agentType !== "implementer" || !(a.peakCtx > PEAK_CTX_REPORTED))
        continue;
      day(a.firstTs.slice(0, 10)).implOver500k++;
      over500k.push({
        session: a.session.slice(0, 8),
        id: a.id,
        desc: a.desc,
        peakCtx: a.peakCtx,
        usd: a.cost,
      });
    }
  } else missing.peakCtx = "agents.json has no peak context";
  if (kit.followups) {
    for (const p of kit.followups.prs) {
      if (p.bump) continue;
      const r = day(p.day);
      r.seriesPRs++;
      if (!p.follows.length) continue;
      r.followups++;
      if (p.follows.some((l) => l.planned)) r.planned++;
      else r.unplanned++;
    }
  } else missing.followups = "followups.json is missing; run followups.mjs";
  if (kit.escapes) {
    for (const f of kit.escapes.followups) {
      if (f.label !== "defect") continue;
      const r = day(f.day);
      r.defects++;
      if (f.raised === "raised") r.defectsRaised++;
      else if (f.raised === "not raised") r.defectsNotRaised++;
      else r.defectsNoLedger++;
    }
  } else missing.escapes = ESCAPES_MISSING;
  return { days: [...byDay.values()], missing, over500k, window };
}

const total = (days, f) => days.reduce((t, d) => t + f(d), 0);

/** A per-day rate: the sum of `num` over the days, over the day count. */
export const perDay = (num) => (days) => total(days, num) / days.length;

/** A ratio of sums over the days, times `scale`. */
export const ratioOfSums =
  (num, den, scale = 1) =>
  (days) =>
    (scale * total(days, num)) / total(days, den);

/**
 * Method D cost per merged PR in each window, standardized to the baseline's
 * size mix: each window's band means weighted by the baseline's band shares.
 * A band either window has no PR in is left out of both, the weights
 * renormalized over the bands both hold. `fixed`, from `sharedBands`, pins the
 * band set; a window lacking a PR in a fixed band gives `[NaN, NaN]`. Returns
 * `[baseline, current, note]`, where `note` names the left-out bands that held
 * PRs in the other window, or says why nothing is measured.
 */
export function standardizedCost(baseDays, curDays, fixed) {
  const base = bandTotals(baseDays);
  const cur = bandTotals(curDays);
  const shared = fixed ?? sharedBands(baseDays, curDays);
  if (shared.some((s, i) => s && !(base[i].n > 0 && cur[i].n > 0))) {
    return [NaN, NaN];
  }
  const n = base.reduce((t, b, i) => t + (shared[i] ? b.n : 0), 0);
  if (n === 0) return [NaN, NaN, NO_SHARED_BAND];
  let vb = 0;
  let vc = 0;
  base.forEach((b, i) => {
    if (!shared[i]) return;
    vb += (b.n / n) * (b.usd / b.n);
    vc += (b.n / n) * (cur[i].usd / cur[i].n);
  });
  const left = [...base.keys()].filter(
    (i) => !shared[i] && base[i].n + cur[i].n > 0,
  );
  const note = left.length
    ? `left out, absent from one window: ${left.map(bandRange).join("; ")}`
    : undefined;
  return [vb, vc, note];
}

const NO_SHARED_BAND = "no size band holds PRs in both windows";

const bandTotals = (days) =>
  SIZE_CUTS.concat(0).map((_, i) => ({
    n: total(days, (d) => d.bands[i].n),
    usd: total(days, (d) => d.bands[i].usd),
  }));

/** The size bands that hold PRs in both windows, as a mask by band. */
export function sharedBands(baseDays, curDays) {
  const cur = bandTotals(curDays);
  return bandTotals(baseDays).map((b, i) => b.n > 0 && cur[i].n > 0);
}

standardizedCost.fix = sharedBands;

const quantile = (sorted, p) =>
  sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

/**
 * Compare two windows' days under `pair`, which maps `(baseDays, curDays)` to
 * `[baseline, current]` or `[baseline, current, note]`. A pair with a `fix`
 * function has `fix(baseDays, curDays)` computed once on the full windows and
 * passed to every draw as its third argument. Returns the point values, their
 * ratio, its bootstrap interval over days and that interval's half-width,
 * whether the row moved and the pair's note on the full windows with the
 * count of dropped draws, if any. When a
 * point value is not finite, returns `{ notMeasured }` with the pair's note.
 */
export function bootstrapRatio(
  baseDays,
  curDays,
  pair,
  { draws = 2000, random },
) {
  const fixed = pair.fix?.(baseDays, curDays);
  const [baseline, current, pairNote] = pair(baseDays, curDays, fixed);
  if (!Number.isFinite(baseline) || !Number.isFinite(current)) {
    return {
      notMeasured: pairNote ?? "a window has no data for this measure",
    };
  }
  if (baseline === 0) {
    return {
      notMeasured: `no ratio, the baseline is 0 (current ${current})`,
    };
  }
  const resample = (days) =>
    days.map(() => days[Math.floor(random() * days.length)]);
  const ratios = [];
  for (let i = 0; i < draws; i++) {
    const [b, c] = pair(resample(baseDays), resample(curDays), fixed);
    const r = c / b;
    if (Number.isFinite(r)) ratios.push(r);
  }
  ratios.sort((x, y) => x - y);
  const lo = ratios.length ? quantile(ratios, 0.025) : null;
  const hi = ratios.length ? quantile(ratios, 0.975) : null;
  const dropped = draws - ratios.length;
  const note = [
    pairNote,
    dropped && `${dropped} of ${draws} draws dropped, no finite ratio`,
  ]
    .filter(Boolean)
    .join("; ");
  return {
    baseline,
    current,
    ratio: current / baseline,
    lo,
    hi,
    halfWidth: lo === null ? null : (hi - lo) / 2,
    moved: lo !== null && (lo > 1 || hi < 1),
    ...(note ? { note } : {}),
  };
}

const both = (stat) => (b, c) => [stat(b), stat(c)];

function rowSpecs() {
  const band = (i) =>
    ratioOfSums(
      (d) => d.bands[i].usd,
      (d) => d.bands[i].n,
    );
  const bandName = (i) => `method D cost per merged PR, ${bandRange(i)}`;
  const merged = (d) => d.merged;
  return [
    ["spend per day", [], both(perDay((d) => d.spend))],
    ["spend per merged PR", [], both(ratioOfSums((d) => d.spend, merged))],
    ["merged PRs per day", [], both(perDay(merged))],
    ["cost per merged PR, baseline size mix", [], standardizedCost],
    ...SIZE_CUTS.concat(0).map((_, i) => [
      bandName(i),
      [],
      (b, c) => {
        const pair = [band(i)(b), band(i)(c)];
        return pair.every(Number.isFinite)
          ? pair
          : [...pair, "no PRs in this size band in at least one window"];
      },
    ]),
    [
      "owner turns per day",
      ["sessionFields"],
      both(perDay((d) => d.ownerTurns)),
    ],
    [
      "owner turns per merged PR",
      ["sessionFields"],
      both(ratioOfSums((d) => d.ownerTurns, merged)),
    ],
    [
      "main-session cost per day",
      ["mainByDay"],
      both(perDay((d) => d.mainUSD)),
    ],
    [
      "main-session cost per merged PR",
      ["mainByDay"],
      both(ratioOfSums((d) => d.mainUSD, merged)),
    ],
    [
      "main-session calls per merged PR",
      ["orchestration"],
      both(ratioOfSums((d) => d.mainCalls, merged)),
    ],
    [
      "wakes per merged PR",
      ["orchestration"],
      both(ratioOfSums((d) => d.wakes, merged)),
    ],
    [
      "watch-prs wakes per merged PR",
      ["orchestration"],
      both(ratioOfSums((d) => d.watchWakes, merged)),
    ],
    [
      "re-orientation dollars per compaction boundary",
      ["sessionFields", "orchestration"],
      both(
        ratioOfSums(
          (d) => d.reorientUSD,
          (d) => d.boundaries,
        ),
      ),
    ],
    [
      "majors per lens round",
      ["ledgers"],
      both(
        ratioOfSums(
          (d) => d.lensMajors,
          (d) => d.lensRounds,
        ),
      ),
    ],
    [
      "verifier's refuted share",
      ["ledgers"],
      both(
        ratioOfSums(
          (d) => d.verRefuted,
          (d) => d.verChecked,
        ),
      ),
    ],
    [
      "review apparatus plus fix implementers per day",
      [],
      both(perDay((d) => d.apparatusUSD)),
    ],
    [
      "review apparatus plus fix implementers per merged PR",
      [],
      both(ratioOfSums((d) => d.apparatusUSD, merged)),
    ],
    [
      "manual compactions per day",
      ["sessionFields"],
      both(perDay((d) => d.compactManual)),
    ],
    [
      "auto compactions per day",
      ["sessionFields"],
      both(perDay((d) => d.compactAuto)),
    ],
    [
      "owner turns on compaction per day",
      ["sessionFields"],
      both(perDay((d) => d.compactTurns)),
    ],
    [
      "implementer runs with peak context over 500k per day",
      ["peakCtx"],
      both(perDay((d) => d.implOver500k)),
    ],
    ["follow-ups per day", ["followups"], both(perDay((d) => d.followups))],
    [
      "follow-ups per 100 merged PRs",
      ["followups"],
      both(
        ratioOfSums(
          (d) => d.followups,
          (d) => d.seriesPRs,
          100,
        ),
      ),
    ],
    [
      "planned follow-ups per 100 merged PRs",
      ["followups"],
      both(
        ratioOfSums(
          (d) => d.planned,
          (d) => d.seriesPRs,
          100,
        ),
      ),
    ],
    [
      "unplanned follow-ups per 100 merged PRs",
      ["followups"],
      both(
        ratioOfSums(
          (d) => d.unplanned,
          (d) => d.seriesPRs,
          100,
        ),
      ),
    ],
    [
      "escaped defects per 100 merged PRs",
      ["followups", "escapes"],
      both(escapedPer100),
      (days) => [escapedPer100(days)],
    ],
    [
      "share of escaped defects a review round raised",
      ["escapes"],
      (b, c) => [
        raisedShare(b),
        raisedShare(c),
        `left out, no ledger: baseline ${noLedgerOf(b)}, current ${noLedgerOf(c)}`,
      ],
      (days) => [raisedShare(days), `left out, no ledger: ${noLedgerOf(days)}`],
    ],
  ];
}

const escapedPer100 = ratioOfSums(
  (d) => d.defects,
  (d) => d.seriesPRs,
  100,
);

const raisedShare = ratioOfSums(
  (d) => d.defectsRaised,
  (d) => d.defectsRaised + d.defectsNotRaised,
);

const noLedgerOf = (days) =>
  `${total(days, (d) => d.defectsNoLedger)} of ${total(days, (d) => d.defects)} defects`;

/**
 * One window's value under `stat`, which maps days to `[value]` or `[value,
 * note]`, with the 2.5% and 97.5% quantiles over `draws` resamples of its
 * days. Returns `{ current, lo, hi, halfWidth, note? }`, or `{ notMeasured }`
 * when the value is not finite.
 */
export function bootstrapValue(days, stat, { draws = 2000, random }) {
  const [value, statNote] = stat(days);
  if (!Number.isFinite(value)) {
    return {
      notMeasured: statNote ?? "the window has no data for this measure",
    };
  }
  const values = [];
  for (let i = 0; i < draws; i++) {
    const [v] = stat(days.map(() => days[Math.floor(random() * days.length)]));
    if (Number.isFinite(v)) values.push(v);
  }
  values.sort((x, y) => x - y);
  const lo = values.length ? quantile(values, 0.025) : null;
  const hi = values.length ? quantile(values, 0.975) : null;
  const dropped = draws - values.length;
  const note = [
    statNote,
    dropped && `${dropped} of ${draws} draws dropped, no finite value`,
  ]
    .filter(Boolean)
    .join("; ");
  return {
    current: value,
    lo,
    hi,
    halfWidth: lo === null ? null : (hi - lo) / 2,
    ...(note ? { note } : {}),
  };
}

/**
 * The instruction files' size rows: each file's bytes at the start and end of
 * each window (`{ cut, end }` or null), read from `ref` in `repo` by the rule
 * in the header; a file absent at a commit is null. Every row is not
 * measured, with the reason, when a window or git gives none.
 */
export function instructionSizes(repo, ref, windows) {
  const rowOf = (file) => `instruction bytes, ${file}`;
  const notMeasured = (why) =>
    INSTRUCTION_FILES.map((f) => ({ row: rowOf(f), notMeasured: why }));
  for (const [name, w] of Object.entries(windows)) {
    if (!w) return notMeasured(`${name}: rollups.json has no window`);
  }
  const git = (args) =>
    execFileSync("git", args, {
      cwd: repo,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const sizeAt = (commit, file) => {
    if (!commit) return null;
    try {
      return Number(git(["cat-file", "-s", `${commit}:${file}`]));
    } catch {
      return null;
    }
  };
  let commits;
  try {
    commits = Object.fromEntries(
      Object.entries(windows).map(([name, w]) => [
        name,
        [w.cut, w.end].map(
          (at) =>
            git(["rev-list", "-1", "--first-parent", `--before=${at}`, ref]) ||
            null,
        ),
      ]),
    );
  } catch (err) {
    const cause = String(err?.stderr || err?.message || err)
      .trim()
      .split("\n")[0];
    return notMeasured(`git could not read ${ref} in ${repo} (${cause})`);
  }
  return INSTRUCTION_FILES.map((file) => ({
    row: rowOf(file),
    sizes: Object.fromEntries(
      Object.entries(commits).map(([name, cs]) => [
        name,
        cs.map((c) => sizeAt(c, file)),
      ]),
    ),
  }));
}

/**
 * The trend table. `baseline` and `current` are windows as windowDays returns
 * them; `reviewDay` is the review-day reader's output or null; `sizes` is
 * instructionSizes's rows, or omitted. Returns `{ rows, over500k }`.
 */
export function trend(baseline, current, reviewDay, { draws, seed, sizes }) {
  const random = seededRandom(seed);
  const rows = [];
  for (const [row, needs, pair, alone] of rowSpecs()) {
    const baseGap = needs.filter((k) => baseline.missing[k]);
    const curGap = needs.filter((k) => current.missing[k]);
    if (alone && baseGap.length && !curGap.length) {
      const baselineNotMeasured = baseGap
        .map((k) => baseline.missing[k])
        .join("; ");
      const value = bootstrapValue(current.days, alone, { draws, random });
      rows.push(
        value.notMeasured
          ? {
              row,
              notMeasured: `baseline: ${baselineNotMeasured}; current: ${value.notMeasured}`,
            }
          : { row, baselineNotMeasured, ...value },
      );
      continue;
    }
    const gap = needs
      .flatMap((k) => [
        baseline.missing[k] && `baseline: ${baseline.missing[k]}`,
        current.missing[k] && `current: ${current.missing[k]}`,
      ])
      .filter(Boolean);
    if (gap.length) {
      rows.push({ row, notMeasured: gap.join("; ") });
      continue;
    }
    rows.push({
      row,
      ...bootstrapRatio(baseline.days, current.days, pair, { draws, random }),
    });
  }
  const noReviewDay = !reviewDay
    ? "no review-day reader output given (--review-day)"
    : reviewDay.records === 0
      ? "the review-day reader found no day's record in the window"
      : null;
  if (noReviewDay) {
    for (const row of [
      "review day dollars per landed unit by lens",
      "review day escape count",
    ]) {
      rows.push({ row, notMeasured: noReviewDay });
    }
  } else {
    for (const [lens, usd] of Object.entries(
      reviewDay.usdPerLandedUnitByLens,
    )) {
      const row = `review day dollars per landed unit, ${lens}`;
      rows.push(
        usd === null
          ? { row, notMeasured: "no landed unit in this lens" }
          : { row, value: usd },
      );
    }
    rows.push({ row: "review day escape count", value: reviewDay.escapes });
    for (const [row, key] of REVIEW_DAY_COUNTS) {
      if (key in reviewDay) {
        rows.push(
          reviewDay[key] === null
            ? { row, notMeasured: "the reader was given no followups.json" }
            : { row, value: reviewDay[key] },
        );
      }
    }
  }
  for (const [row, why] of NOT_IN_KIT) rows.push({ row, notMeasured: why });
  if (sizes) rows.push(...sizes);
  return { rows, over500k: current.over500k };
}

const fmt = (x) =>
  x === null || x === undefined
    ? "-"
    : Number(x.toFixed(x < 10 ? 3 : 1)).toString();

const fmtBytes = (n) => (n === null ? "absent" : String(n));

/** The trend table as text, one row per line. */
export function formatTable(rows) {
  return rows
    .map((r) => {
      if (r.notMeasured) return `${r.row}: not measured (${r.notMeasured})`;
      if (r.baselineNotMeasured) {
        const note = r.note ? ` (${r.note})` : "";
        return `${r.row}: baseline not measured (${r.baselineNotMeasured}), current ${fmt(r.current)} [${fmt(r.lo)}, ${fmt(r.hi)}]${note}`;
      }
      if ("value" in r) return `${r.row}: ${fmt(r.value)}`;
      if (r.sizes) {
        return `${r.row}: ${Object.entries(r.sizes)
          .map(([w, [a, b]]) => `${w} ${fmtBytes(a)} -> ${fmtBytes(b)}`)
          .join(", ")}`;
      }
      const detect =
        r.halfWidth === null || r.halfWidth === undefined
          ? ""
          : `, smallest detectable change ${Math.round(r.halfWidth * 100)}%`;
      const moved = r.moved ? "  MOVED" : "";
      const note = r.note ? ` (${r.note})` : "";
      return `${r.row}: ${fmt(r.baseline)} -> ${fmt(r.current)}, ratio ${fmt(r.ratio)} [${fmt(r.lo)}, ${fmt(r.hi)}]${detect}${moved}${note}`;
    })
    .join("\n");
}

/**
 * The primary checkout's review-round ledger directory: scratch/review-rounds
 * beside the git common directory of `checkout`, else inside `checkout`.
 */
export function defaultLedgerDir(checkout) {
  let primary = checkout;
  try {
    primary = path.dirname(
      execFileSync(
        "git",
        ["rev-parse", "--path-format=absolute", "--git-common-dir"],
        {
          cwd: checkout,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        },
      ).trim(),
    );
  } catch {
    primary = checkout;
  }
  return path.join(primary, "scratch", "review-rounds");
}

function readKit(dir, ledgers) {
  const read = (f) => readJson(path.join(dir, f));
  const optional = (f) => (fs.existsSync(path.join(dir, f)) ? read(f) : null);
  return {
    rollups: read("rollups.json"),
    sessions: read("sessions-enriched.json"),
    agents: read("agents.json"),
    prCost: read("pr-cost.json"),
    followups: optional("followups.json"),
    escapes: optional("escapes.json"),
    ledgers,
  };
}

async function main(argv) {
  const parsed = parseArgs(argv);
  if (!parsed.ok) throw new UsageError(parsed.message);
  const { options } = parsed;
  const ledgers = readLedgers(
    options.ledgers ?? defaultLedgerDir(options.repo),
  );
  const baseline = windowDays(readKit(options.baseline, ledgers));
  const current = windowDays(readKit(options.current, ledgers));
  const out = trend(
    baseline,
    current,
    options.reviewDay ? readJson(options.reviewDay) : null,
    {
      ...options,
      sizes: instructionSizes(options.repo, options.ref, {
        baseline: baseline.window,
        current: current.window,
      }),
    },
  );
  fs.writeFileSync(options.out, JSON.stringify(out, null, 1));
  console.log(formatTable(out.rows));
  for (const a of out.over500k) {
    console.log(
      `  implementer over 500k: ${a.session} ${a.id} ${a.desc} peak ${a.peakCtx}, $${a.usd}`,
    );
  }
}

runWhenMain(import.meta.url, USAGE, main);

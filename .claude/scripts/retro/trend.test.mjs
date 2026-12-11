import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import { createGitFixtures } from "../lib/gitFixture.mjs";
import { tempDir } from "./transcriptFixtures.mjs";
import {
  bootstrapRatio,
  defaultLedgerDir,
  formatTable,
  instructionSizes,
  parseArgs,
  perDay,
  readLedgers,
  seededRandom,
  sharedBands,
  standardizedCost,
  trend,
  windowDays,
} from "./trend.mjs";

const SCRIPT = fileURLToPath(new URL("./trend.mjs", import.meta.url));

const dirs = [];
const gitFixtures = createGitFixtures();
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  gitFixtures.cleanup();
});

const day = (n) => `2026-01-${String(n).padStart(2, "0")}`;

// One window's kit output: `days` UTC days from `first`, each with `spend`
// dollars and the merged PRs `prsPerDay(i)` returns as [size, costD] pairs.
function kit({
  first = 1,
  days = 10,
  spend = () => 100,
  prsPerDay = () => [[50, 10]],
  mainCalls = () => 50,
  followups = null,
  escapes = null,
  ledgerRows = [],
} = {}) {
  const byDay = {};
  const mainByDay = {};
  const mainCallsByDay = {};
  const prCost = [];
  for (let i = 0; i < days; i++) {
    const d = day(first + i);
    byDay[d] = spend(i);
    mainByDay[d] = spend(i) / 4;
    mainCallsByDay[d] = mainCalls(i);
    for (const [size, costD] of prsPerDay(i)) {
      prCost.push({
        number: prCost.length + 1,
        mergedAt: `${d}T12:00:00Z`,
        size,
        costD,
      });
    }
  }
  return {
    rollups: {
      byDay,
      mainByDay,
      mainCallsByDay,
      reorientByDay: { [day(first)]: 3 },
      window: {
        cut: `${day(first)}T06:00:00Z`,
        end: `${day(first + days)}T06:00:00Z`,
      },
    },
    sessions: [
      {
        ownerByDay: {
          [day(first)]: {
            typed: 3,
            command: 1,
            "command-twin": 1,
            notification: 4,
          },
        },
        compactByDay: {
          [day(first)]: { manual: 1, auto: 2, unknown: 0, ownerTurns: 2 },
        },
        wakesByDay: { [day(first)]: { all: 4, watch: 3 } },
      },
    ],
    agents: [
      {
        agentType: "implementer",
        desc: "Build stage 2",
        kind: "subagent",
        session: "s1234567890",
        id: "agent-a1",
        firstTs: `${day(first)}T09:00:00Z`,
        cost: 50,
        peakCtx: 859000,
      },
      {
        agentType: "implementer",
        desc: "Build stage 3",
        kind: "subagent",
        session: "s1234567890",
        id: "agent-a2",
        firstTs: `${day(first)}T09:00:00Z`,
        cost: 9,
        peakCtx: 400000,
      },
    ],
    prCost,
    followups,
    escapes,
    ledgers: { rows: ledgerRows },
  };
}

const random = () => seededRandom(7);

describe("bootstrapRatio", () => {
  it("does not call a row moved when its interval holds 1.0", () => {
    const base = [
      { v: 8 },
      { v: 12 },
      { v: 9 },
      { v: 11 },
      { v: 10 },
      { v: 7 },
      { v: 13 },
    ];
    const cur = [
      { v: 9 },
      { v: 13 },
      { v: 8 },
      { v: 12 },
      { v: 10 },
      { v: 11 },
      { v: 7 },
    ];
    const stat = perDay((d) => d.v);
    const r = bootstrapRatio(base, cur, (b, c) => [stat(b), stat(c)], {
      draws: 500,
      random: random(),
    });
    expect(r.ratio).toBeCloseTo(1, 5);
    expect(r.lo).toBeLessThan(1);
    expect(r.hi).toBeGreaterThan(1);
    expect(r.moved).toBe(false);
  });

  it("calls a row moved when its interval excludes 1.0", () => {
    const base = [
      { v: 8 },
      { v: 12 },
      { v: 9 },
      { v: 11 },
      { v: 10 },
      { v: 7 },
      { v: 13 },
    ];
    const cur = base.map((d) => ({ v: d.v * 2 }));
    const stat = perDay((d) => d.v);
    const r = bootstrapRatio(base, cur, (b, c) => [stat(b), stat(c)], {
      draws: 500,
      random: random(),
    });
    expect(r.ratio).toBeCloseTo(2, 5);
    expect(r.lo).toBeGreaterThan(1);
    expect(r.moved).toBe(true);
  });

  it("returns not measured, never NaN, when the baseline is 0", () => {
    const zero = [{ v: 0 }, { v: 0 }, { v: 0 }];
    const stat = perDay((d) => d.v);
    const r = bootstrapRatio(zero, zero, (b, c) => [stat(b), stat(c)], {
      draws: 50,
      random: random(),
    });
    expect(r.notMeasured).toBe("no ratio, the baseline is 0 (current 0)");
  });
});

describe("size-mix standardization", () => {
  it("weights each window's band means by the baseline's band shares", () => {
    // Baseline: half small PRs at $10, half large at $30. Current: a quarter
    // small, three quarters large, at the same band means.
    const base = windowDays(
      kit({
        prsPerDay: () => [
          [50, 10],
          [2000, 30],
        ],
      }),
    ).days;
    const cur = windowDays(
      kit({
        prsPerDay: () => [
          [50, 10],
          [2000, 30],
          [2000, 30],
          [2000, 30],
        ],
      }),
    ).days;
    const rawMean = (days) =>
      days.reduce((t, d) => t + d.bands.reduce((s, b) => s + b.usd, 0), 0) /
      days.reduce((t, d) => t + d.merged, 0);
    expect(rawMean(cur) / rawMean(base)).toBeCloseTo(1.25, 5);
    const [b, c] = standardizedCost(base, cur);
    expect(b).toBeCloseTo(20, 5);
    expect(c).toBeCloseTo(20, 5);
  });

  it("leaves out a band the current window lacks and names it", () => {
    const base = windowDays(
      kit({
        prsPerDay: () => [
          [50, 10],
          [2000, 30],
        ],
      }),
    ).days;
    const cur = windowDays(kit({ prsPerDay: () => [[2000, 60]] })).days;
    const [b, c, note] = standardizedCost(base, cur);
    expect(b).toBeCloseTo(30, 5);
    expect(c).toBeCloseTo(60, 5);
    expect(note).toContain("<=65 lines");
    const r = bootstrapRatio(base, cur, standardizedCost, {
      draws: 200,
      random: seededRandom(1),
    });
    expect(r.ratio).toBeCloseTo(2, 5);
    expect(r.lo).toBeCloseTo(2, 5);
    expect(r.hi).toBeCloseTo(2, 5);
    expect(r.note).toBe(note);
  });

  it("fixes the band set from the full windows and counts the draws that lack a fixed band", () => {
    // The large band holds one baseline PR, on the first day only, so many
    // resampled baselines lack it. Each band's current mean is $20 small, $30
    // large against $10 and $30: a draw over both bands has a ratio under 2,
    // and a draw that re-picked the bands without the large one would read 2.
    const base = windowDays(
      kit({
        prsPerDay: (i) =>
          i === 0
            ? [
                [50, 10],
                [2000, 30],
              ]
            : [[50, 10]],
      }),
    ).days;
    const cur = windowDays(
      kit({
        prsPerDay: () => [
          [50, 20],
          [2000, 30],
        ],
      }),
    ).days;
    expect(sharedBands(base, cur)).toEqual([true, false, false, true]);
    const draws = 400;
    const r = bootstrapRatio(base, cur, standardizedCost, {
      draws,
      random: seededRandom(5),
    });
    const dropped = Number(r.note.match(/^(\d+) of 400 draws dropped/)[1]);
    expect(dropped).toBeGreaterThan(0);
    expect(dropped).toBeLessThan(draws);
    expect(r.hi).toBeLessThan(1.9);
  });

  it("returns not measured, never NaN, when no size band holds PRs in both windows", () => {
    const base = windowDays(kit({ prsPerDay: () => [[50, 10]] })).days;
    const cur = windowDays(kit({ prsPerDay: () => [[2000, 30]] })).days;
    const r = bootstrapRatio(base, cur, standardizedCost, {
      draws: 50,
      random: seededRandom(1),
    });
    expect(r).toEqual({
      notMeasured: "no size band holds PRs in both windows",
    });
  });
});

describe("windowDays", () => {
  it("counts owner turns without twins and implementer runs over 500k", () => {
    const w = windowDays(kit());
    const first = w.days[0];
    expect(first.ownerTurns).toBe(4);
    expect(first).toMatchObject({
      compactManual: 1,
      compactAuto: 2,
      compactTurns: 2,
      implOver500k: 1,
    });
    expect(w.over500k).toEqual([
      {
        session: "s1234567",
        id: "agent-a1",
        desc: "Build stage 2",
        peakCtx: 859000,
        usd: 50,
      },
    ]);
    expect(w.missing).toEqual({
      followups: "followups.json is missing; run followups.mjs",
      escapes:
        "escapes.json is missing; run escapes.mjs prepare, the labeler and escapes.mjs join",
    });
  });

  it("names each input an older kit output lacks", () => {
    const old = kit();
    delete old.rollups.mainByDay;
    delete old.rollups.mainCallsByDay;
    delete old.rollups.window;
    delete old.sessions[0].compactByDay;
    for (const a of old.agents) delete a.peakCtx;
    const { missing } = windowDays(old);
    expect(Object.keys(missing).sort()).toEqual([
      "escapes",
      "followups",
      "ledgers",
      "mainByDay",
      "orchestration",
      "peakCtx",
      "sessionFields",
    ]);
    expect(missing.ledgers).toBe("rollups.json has no window");
    const noWakes = kit();
    delete noWakes.sessions[0].wakesByDay;
    expect(windowDays(noWakes).missing.orchestration).toContain(
      "re-run aggregate.mjs and cost.mjs",
    );
    expect(
      windowDays({ ...kit(), ledgers: { missing: "no review ledgers at x" } })
        .missing.ledgers,
    ).toBe("no review ledgers at x");
  });

  it("counts main-session calls, wakes, and re-orientation dollars over compaction boundaries", () => {
    const days = windowDays(kit()).days;
    const sum = (k) => days.reduce((t, d) => t + d[k], 0);
    expect([
      sum("mainCalls"),
      sum("wakes"),
      sum("watchWakes"),
      sum("reorientUSD"),
      sum("boundaries"),
    ]).toEqual([500, 4, 3, 3, 3]);
  });

  it("puts a ledger row in the window from the cut's date up to but not including the end's", () => {
    const row = (date) => ({ date, majors: 1, checked: 4, refuted: 1 });
    const w = windowDays(
      kit({
        ledgerRows: [
          row("2025-12-31"),
          row(day(1)),
          row(day(5)),
          row(day(10)),
          row(day(11)),
        ],
      }),
    );
    const sum = (k) => w.days.reduce((t, d) => t + d[k], 0);
    expect([
      sum("lensRounds"),
      sum("lensMajors"),
      sum("verChecked"),
      sum("verRefuted"),
    ]).toEqual([3, 3, 12, 3]);
  });

  it("counts follow-ups per series PR, leaving out Bump PRs", () => {
    const followups = {
      prs: [
        { pr: 1, day: day(1), bump: false, follows: [] },
        {
          pr: 2,
          day: day(1),
          bump: false,
          follows: [{ pr: 1, planned: true }],
        },
        {
          pr: 3,
          day: day(2),
          bump: false,
          follows: [{ pr: 2, planned: false }],
        },
        { pr: 4, day: day(2), bump: true, follows: [] },
      ],
    };
    const days = windowDays(kit({ followups })).days;
    const sum = (k) => days.reduce((t, d) => t + d[k], 0);
    expect([
      sum("seriesPRs"),
      sum("followups"),
      sum("planned"),
      sum("unplanned"),
    ]).toEqual([3, 2, 1, 1]);
  });
});

// followups.json with ten series PRs a day over `days` days from `first`, and
// escapes.json with the labelled follow-ups `labelsOn(i)` returns for day i,
// each as [label, raised].
function escapeInputs(first, labelsOn, days = 10) {
  const prs = [];
  const labelled = [];
  for (let i = 0; i < days; i++) {
    for (let k = 0; k < 10; k++) {
      prs.push({
        pr: prs.length + 1,
        day: day(first + i),
        bump: false,
        follows: [],
      });
    }
    for (const [label, raised] of labelsOn(i)) {
      labelled.push({
        pr: 1000 + labelled.length,
        day: day(first + i),
        label,
        raised,
      });
    }
  }
  return { followups: { prs }, escapes: { followups: labelled } };
}

describe("escaped-defect rows", () => {
  const opts = { draws: 300, seed: 4 };
  const row = (out, name) => out.rows.find((r) => r.row === name);
  const PER_100 = "escaped defects per 100 merged PRs";
  const SHARE = "share of escaped defects a review round raised";
  // Baseline: one defect a day, raised on even days and not on odd ones, a
  // continuation a day, and one more defect with no ledger on the first day.
  const baselineLabels = (i) => [
    ["defect", i % 2 === 0 ? "raised" : "not raised"],
    ["continuation", null],
    ...(i === 0 ? [["defect", "no ledger"]] : []),
  ];

  it("counts each window's defects by the join's verdict on their day", () => {
    const days = windowDays(kit(escapeInputs(1, baselineLabels))).days;
    const sum = (k) => days.reduce((t, d) => t + d[k], 0);
    expect([
      sum("defects"),
      sum("defectsRaised"),
      sum("defectsNotRaised"),
      sum("defectsNoLedger"),
      sum("seriesPRs"),
    ]).toEqual([11, 5, 5, 1, 100]);
  });

  it("prints both rows with intervals when both windows have labels, leaving no-ledger defects out of the share", () => {
    const out = trend(
      windowDays(kit(escapeInputs(1, baselineLabels))),
      windowDays(
        kit({
          first: 11,
          ...escapeInputs(11, () => [
            ["defect", "raised"],
            ["defect", "raised"],
          ]),
        }),
      ),
      null,
      opts,
    );
    const per100 = row(out, PER_100);
    expect(per100).toMatchObject({ baseline: 11, current: 20 });
    expect(per100.ratio).toBeCloseTo(20 / 11, 10);
    expect(per100.lo).toBeLessThanOrEqual(per100.ratio);
    expect(per100.hi).toBeGreaterThanOrEqual(per100.ratio);
    const share = row(out, SHARE);
    expect(share).toMatchObject({ baseline: 0.5, current: 1, ratio: 2 });
    expect(share.lo).toBeGreaterThan(1);
    expect(share.moved).toBe(true);
    expect(share.note).toBe(
      "left out, no ledger: baseline 1 of 11 defects, current 0 of 20 defects",
    );
    expect(formatTable([share])).toMatch(
      /^share of escaped defects a review round raised: 0\.5 -> 1, ratio 2 \[[\d.]+, [\d.]+\], smallest detectable change \d+%  MOVED \(left out, no ledger: baseline 1 of 11 defects, current 0 of 20 defects\)$/,
    );
  });

  it("prints the current window's value and interval, the baseline not measured, when only the baseline lacks labels", () => {
    const { followups } = escapeInputs(1, () => []);
    const out = trend(
      windowDays(kit({ followups })),
      windowDays(kit({ first: 11, ...escapeInputs(11, baselineLabels) })),
      null,
      opts,
    );
    const per100 = row(out, PER_100);
    expect(per100).toMatchObject({
      baselineNotMeasured:
        "escapes.json is missing; run escapes.mjs prepare, the labeler and escapes.mjs join",
      current: 11,
    });
    expect(per100.lo).toBeLessThan(11);
    expect(per100.hi).toBeGreaterThan(11);
    expect(per100.halfWidth).toBeCloseTo((per100.hi - per100.lo) / 2, 10);
    expect("ratio" in per100).toBe(false);
    const share = row(out, SHARE);
    expect(share).toMatchObject({
      current: 0.5,
      note: "left out, no ledger: 1 of 11 defects",
    });
    const shown = (x) => Number(x.toFixed(x < 10 ? 3 : 1));
    expect(formatTable([per100])).toBe(
      `escaped defects per 100 merged PRs: baseline not measured (escapes.json is missing; run escapes.mjs prepare, the labeler and escapes.mjs join), current 11 [${shown(per100.lo)}, ${shown(per100.hi)}]`,
    );
  });

  it("prints both rows as not measured, never as zero, when the current window has no labels", () => {
    const out = trend(
      windowDays(kit(escapeInputs(1, baselineLabels))),
      windowDays(
        kit({ first: 11, followups: escapeInputs(11, () => []).followups }),
      ),
      null,
      opts,
    );
    for (const name of [PER_100, SHARE]) {
      expect(row(out, name)).toEqual({
        row: name,
        notMeasured:
          "current: escapes.json is missing; run escapes.mjs prepare, the labeler and escapes.mjs join",
      });
    }
  });

  it("prints the share as not measured when every current defect has no ledger", () => {
    const out = trend(
      windowDays(kit({ followups: escapeInputs(1, () => []).followups })),
      windowDays(
        kit({
          first: 11,
          ...escapeInputs(11, () => [["defect", "no ledger"]]),
        }),
      ),
      null,
      opts,
    );
    expect(row(out, SHARE).notMeasured).toBe(
      "baseline: escapes.json is missing; run escapes.mjs prepare, the labeler and escapes.mjs join; current: left out, no ledger: 10 of 10 defects",
    );
    expect(row(out, PER_100).current).toBe(10);
  });
});

describe("trend", () => {
  const opts = { draws: 200, seed: 3 };

  it("prints every row it cannot measure as not measured with its reason, never as zero", () => {
    const old = kit();
    delete old.rollups.mainByDay;
    old.ledgers = null;
    const out = trend(
      windowDays(old),
      windowDays(kit({ first: 11 })),
      null,
      opts,
    );
    const row = (name) => out.rows.find((r) => r.row === name);
    expect(row("main-session cost per merged PR")).toEqual({
      row: "main-session cost per merged PR",
      notMeasured: "baseline: rollups.json has no mainByDay",
    });
    expect(row("follow-ups per 100 merged PRs").notMeasured).toContain(
      "followups.json is missing",
    );
    expect(row("review day escape count").notMeasured).toContain(
      "--review-day",
    );
    expect(row("majors per lens round").notMeasured).toBe(
      "baseline: no review ledgers read",
    );
    expect(row("verifier's refuted share").notMeasured).toBe(
      "baseline: no review ledgers read",
    );
    expect(row("spend per day")).toMatchObject({
      baseline: 100,
      current: 100,
      ratio: 1,
      moved: false,
    });
    for (const r of out.rows)
      expect("notMeasured" in r || "value" in r || "ratio" in r).toBe(true);
  });

  it("prints the size rows as not measured when no size band holds PRs in both windows", () => {
    const out = trend(
      windowDays(kit({ prsPerDay: () => [[50, 10]] })),
      windowDays(kit({ first: 11, prsPerDay: () => [[2000, 30]] })),
      null,
      opts,
    );
    const row = (name) => out.rows.find((r) => r.row === name);
    expect(row("cost per merged PR, baseline size mix")).toEqual({
      row: "cost per merged PR, baseline size mix",
      notMeasured: "no size band holds PRs in both windows",
    });
    expect(
      row("method D cost per merged PR, <=65 lines").notMeasured,
    ).toContain("no PRs in this size band");
    const sizeRows = out.rows.filter((r) => /size mix|method D/.test(r.row));
    expect(sizeRows).toHaveLength(5);
    expect(formatTable(sizeRows)).not.toContain("NaN");
  });

  it("prints the review day's dollars per landed unit by lens and its escape count when given", () => {
    const reviewDay = {
      usdPerLandedUnitByLens: { 1: 4.5, 3: 12 },
      escapes: 37,
    };
    const out = trend(
      windowDays(kit()),
      windowDays(kit({ first: 11 })),
      reviewDay,
      opts,
    );
    expect(out.rows.filter((r) => r.row.startsWith("review day"))).toEqual([
      { row: "review day dollars per landed unit, 1", value: 4.5 },
      { row: "review day dollars per landed unit, 3", value: 12 },
      { row: "review day escape count", value: 37 },
    ]);
  });

  it("prints the review-day reader's counts, and a lens with no landed unit as not measured", () => {
    const reviewDay = {
      records: 2,
      usdPerLandedUnitByLens: { 1: null, 2: 80 },
      escapes: 1,
      escapesSecurity: 1,
      raisedBefore: 1,
      ownerCalls: 3,
      itemsFiled: 2,
      itemsDelivered: 1,
      fixPrsAmended: null,
    };
    const out = trend(windowDays(kit()), windowDays(kit()), reviewDay, opts);
    const rows = out.rows.filter((r) => r.row.startsWith("review day"));
    expect(rows).toContainEqual({
      row: "review day dollars per landed unit, 1",
      notMeasured: "no landed unit in this lens",
    });
    expect(rows).toContainEqual({ row: "review day owner calls", value: 3 });
    expect(rows).toContainEqual({
      row: "review day fix PRs amended by a follow-up",
      notMeasured: "the reader was given no followups.json",
    });
  });

  it("prints the orchestration and ledger rows with intervals and the smallest change each detects", () => {
    // Current: twice the main calls a PR; majors in one lens round of two
    // against one of four; a third of the verified clusters refuted against
    // a quarter.
    const ledger = (first, majors, refuted) =>
      Array.from({ length: 10 }, (_, i) => [
        { date: day(first + i), majors, checked: 12, refuted },
        { date: day(first + i), majors: 0, checked: 0, refuted: 0 },
      ]).flat();
    const out = trend(
      windowDays(kit({ ledgerRows: ledger(1, 1, 3) })),
      windowDays(
        kit({
          first: 11,
          mainCalls: (i) => 90 + 2 * i,
          ledgerRows: ledger(11, 2, 4),
        }),
      ),
      null,
      opts,
    );
    const row = (name) => out.rows.find((r) => r.row === name);
    const calls = row("main-session calls per merged PR");
    expect(calls).toMatchObject({ baseline: 50, current: 99, moved: true });
    expect(calls.halfWidth).toBeCloseTo((calls.hi - calls.lo) / 2, 10);
    expect(row("wakes per merged PR")).toMatchObject({
      baseline: 0.4,
      current: 0.4,
    });
    expect(row("watch-prs wakes per merged PR")).toMatchObject({
      baseline: 0.3,
      current: 0.3,
    });
    expect(row("re-orientation dollars per compaction boundary")).toMatchObject(
      { baseline: 1, current: 1, ratio: 1 },
    );
    const majors = row("majors per lens round");
    expect(majors).toMatchObject({ baseline: 0.5, current: 1, ratio: 2 });
    expect(majors.halfWidth).toBe(0);
    expect(row("verifier's refuted share").ratio).toBeCloseTo(4 / 3, 10);
    const text = formatTable([calls]);
    expect(text).toBe(
      `main-session calls per merged PR: 50 -> 99, ratio 1.98 [${Number(calls.lo.toFixed(3))}, ${Number(calls.hi.toFixed(3))}], smallest detectable change ${Math.round(calls.halfWidth * 100)}%  MOVED`,
    );
    expect(out.rows.some((r) => r.notMeasured?.includes("ledgers"))).toBe(
      false,
    );
  });

  it("appends the instruction size rows it is given", () => {
    const sizes = [
      {
        row: "instruction bytes, CLAUDE.md",
        sizes: { baseline: [100, 120], current: [120, null] },
      },
    ];
    const out = trend(windowDays(kit()), windowDays(kit()), null, {
      ...opts,
      sizes,
    });
    expect(out.rows.at(-1)).toEqual(sizes[0]);
    expect(formatTable(sizes)).toBe(
      "instruction bytes, CLAUDE.md: baseline 100 -> 120, current 120 -> absent",
    );
  });

  it("keeps the review-day rows not measured when the reader found no record", () => {
    const reviewDay = {
      records: 0,
      usdPerLandedUnitByLens: { 1: null, 2: null, 3: null, 4: null },
      escapes: 0,
    };
    const out = trend(windowDays(kit()), windowDays(kit()), reviewDay, opts);
    expect(out.rows.filter((r) => r.row.startsWith("review day"))).toEqual(
      [
        "review day dollars per landed unit by lens",
        "review day escape count",
      ].map((row) => ({
        row,
        notMeasured:
          "the review-day reader found no day's record in the window",
      })),
    );
  });
});

describe("readLedgers", () => {
  it("reads the lens rounds, confirmed majors, and the verifier's checked and refuted clusters", () => {
    const dir = tempDir();
    dirs.push(dir);
    const cluster = (severity, verification) => ({
      name: "x",
      severity,
      ...(verification ? { verification } : {}),
    });
    fs.writeFileSync(
      path.join(dir, "a-branch.jsonl"),
      [
        JSON.stringify({
          kind: "light",
          date: "2026-11-10",
          clusters: [
            cluster("major", "confirmed"),
            cluster("major", "refuted"),
            cluster("critical", "confirmed"),
            cluster("minor", "unverifiable"),
            cluster("nit"),
          ],
        }),
        JSON.stringify({ kind: "fix-review", date: "2026-11-11" }),
        JSON.stringify({
          kind: "security-reviewer",
          date: "2026-11-11",
          clusters: [cluster("major", "confirmed")],
        }),
        "{ not json",
      ].join("\n"),
    );
    fs.writeFileSync(path.join(dir, "notes.md"), "not a ledger");
    expect(readLedgers(dir)).toEqual({
      rows: [
        { date: "2026-11-10", majors: 2, checked: 4, refuted: 1 },
        { date: "2026-11-11", majors: 0, checked: 0, refuted: 0 },
      ],
    });
  });

  it("says where it looked when the directory is missing", () => {
    expect(readLedgers("/nonexistent/review-rounds")).toEqual({
      missing: "no review ledgers at /nonexistent/review-rounds",
    });
  });

  it("defaults to the primary checkout's scratch/review-rounds", () => {
    const repo = gitFixtures.makeFixture("retro-trend-primary-");
    repo.write("a.txt", "a\n");
    repo.commit("Start");
    const linked = gitFixtures.makeTempDir("retro-trend-linked-");
    fs.rmSync(linked, { recursive: true });
    repo.git(["worktree", "add", "-q", "--detach", linked]);
    expect(defaultLedgerDir(linked)).toBe(
      path.join(fs.realpathSync(repo.dir), "scratch", "review-rounds"),
    );
  });
});

describe("instructionSizes", () => {
  it("reads each file's bytes at the last commit before each window's cut and end", () => {
    const repo = gitFixtures.makeFixture("retro-trend-sizes-");
    const commitAt = (iso, message) => {
      repo.git(["add", "-A"]);
      execFileSync("git", ["commit", "-q", "-m", message], {
        cwd: repo.dir,
        env: { ...process.env, GIT_AUTHOR_DATE: iso, GIT_COMMITTER_DATE: iso },
      });
    };
    repo.write("CLAUDE.md", "x".repeat(100));
    repo.write(".claude/pm/ruleset.md", "p".repeat(10));
    commitAt("2026-10-01T00:00:00Z", "One");
    repo.write("CLAUDE.md", "x".repeat(150));
    repo.write(".claude/orchestration/ruleset.md", "r".repeat(40));
    commitAt("2026-11-01T00:00:00Z", "Two");
    repo.write("CLAUDE.md", "x".repeat(170));
    commitAt("2026-12-01T00:00:00Z", "Three");
    const rows = instructionSizes(repo.dir, "HEAD", {
      baseline: { cut: "2026-10-15T00:00:00Z", end: "2026-11-15T00:00:00Z" },
      current: { cut: "2026-11-15T00:00:00Z", end: "2026-12-15T00:00:00Z" },
    });
    expect(rows).toEqual([
      {
        row: "instruction bytes, CLAUDE.md",
        sizes: { baseline: [100, 150], current: [150, 170] },
      },
      {
        row: "instruction bytes, .claude/orchestration/ruleset.md",
        sizes: { baseline: [null, 40], current: [40, 40] },
      },
      {
        row: "instruction bytes, .claude/pm/ruleset.md",
        sizes: { baseline: [10, 10], current: [10, 10] },
      },
    ]);
  });

  it("is not measured, with the reason, without a window or a readable ref", () => {
    const window = { cut: "2026-11-15T00:00:00Z", end: "2026-12-15T00:00:00Z" };
    expect(
      instructionSizes(".", "HEAD", { baseline: null, current: window })[0],
    ).toEqual({
      row: "instruction bytes, CLAUDE.md",
      notMeasured: "baseline: rollups.json has no window",
    });
    const empty = gitFixtures.makeTempDir("retro-trend-norepo-");
    const rows = instructionSizes(empty, "origin/staging", {
      baseline: window,
      current: window,
    });
    expect(rows).toHaveLength(3);
    expect(rows[0].notMeasured).toMatch(/^git could not read origin\/staging/);
  });
});

describe("command line", () => {
  function writeKit(k) {
    const dir = tempDir();
    dirs.push(dir);
    const write = (f, v) =>
      fs.writeFileSync(path.join(dir, f), JSON.stringify(v));
    write("rollups.json", k.rollups);
    write("sessions-enriched.json", k.sessions);
    write("agents.json", k.agents);
    write("pr-cost.json", k.prCost);
    if (k.followups) write("followups.json", k.followups);
    if (k.escapes) write("escapes.json", k.escapes);
    return dir;
  }

  it("writes trend.json to the current window's directory and the table to stdout", () => {
    const baseline = writeKit(kit());
    const current = writeKit(
      kit({
        first: 11,
        spend: (i) => 200 + i,
        ...escapeInputs(11, () => [["defect", "raised"]]),
      }),
    );
    const ledgers = tempDir();
    dirs.push(ledgers);
    fs.writeFileSync(
      path.join(ledgers, "b.jsonl"),
      [day(2), day(12)]
        .map((date) =>
          JSON.stringify({
            kind: "light",
            date,
            clusters: [{ severity: "major", verification: "confirmed" }],
          }),
        )
        .join("\n"),
    );
    const noRepo = gitFixtures.makeTempDir("retro-trend-cli-");
    const run = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--baseline",
        baseline,
        "--current",
        current,
        "--draws",
        "100",
        "--ledgers",
        ledgers,
        "--repo",
        noRepo,
      ],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toMatch(
      /^spend per day: 100 -> 204\.5, ratio 2\.045 \[.*\], smallest detectable change \d+%  MOVED$/m,
    );
    expect(run.stdout).toMatch(/^majors per lens round: 1 -> 1, ratio 1 /m);
    expect(run.stdout).toMatch(
      /^escaped defects per 100 merged PRs: baseline not measured \(followups\.json is missing; run followups\.mjs; escapes\.json is missing; .*\), current 10 \[/m,
    );
    expect(run.stdout).toMatch(
      /^instruction bytes, CLAUDE\.md: not measured \(git could not read origin\/staging/m,
    );
    expect(run.stdout).toContain("implementer over 500k: s1234567 agent-a1");
    const written = JSON.parse(
      fs.readFileSync(path.join(current, "trend.json"), "utf8"),
    );
    expect(written.rows[0].row).toBe("spend per day");
  });

  it("requires both windows", () => {
    expect(parseArgs(["--baseline", "a"])).toEqual({
      ok: false,
      message: "--current is required",
    });
    expect(
      parseArgs(["--baseline", "a", "--current", "b", "--draws", "0"]).ok,
    ).toBe(false);
  });
});

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  ACCOUNT_WIDE,
  accountOf,
  BoardReadError,
  daySpend,
  deliveredBy,
  formatProjectShare,
  parseArgs,
  parseFiled,
  projectShare,
  readBoard,
  readDays,
  reviewDayReport,
  sharesByAccount,
  spendInWindow,
  weeklyShare,
} from "./review-day.mjs";
import { implementingPrs } from "../lib/implementsLine.mjs";
import { tempDir } from "./transcriptFixtures.mjs";

const SCRIPT = fileURLToPath(new URL("./review-day.mjs", import.meta.url));
const dirs = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const HOUR = 3600 * 1000;
const START = Date.parse("2026-11-20T09:00:00Z");
const END = START + 8 * HOUR;

const finding = (id, extra) => ({
  id,
  slice: "s1",
  lens: 2,
  severity: "major",
  verdict: "CONFIRMED",
  behaviourChanging: false,
  reachable: false,
  security: false,
  raisedBefore: false,
  window: "untouched",
  sort: "fix",
  outcome: "drop",
  ...extra,
});

const record = () => ({
  sha: "a".repeat(40),
  window: { from: "b".repeat(40), to: "a".repeat(40), commits: 10 },
  slices: [
    { id: "s1", lens: 2, selector: "census", lines: 900, cost: 30 },
    { id: "s2", lens: 3, selector: "outward", lines: 700, cost: 20 },
    { id: "s3", lens: 4, selector: "hot", lines: 800, cost: 10 },
  ],
  findings: [
    finding("delivered", {
      behaviourChanging: true,
      security: true,
      window: "reviewed",
      outcome: "fix-a",
    }),
    finding("delivered-claim", { lens: 3, slice: "s2", outcome: "fix-a" }),
    finding("undelivered", {
      lens: 3,
      slice: "s2",
      raisedBefore: true,
      outcome: "fix-b",
    }),
    finding("no-item", { lens: 4, slice: "s3", outcome: "held" }),
    finding("refuted", {
      lens: 1,
      behaviourChanging: true,
      verdict: "REFUTED",
      window: "reviewed",
      outcome: "10/1",
    }),
  ],
  totals: { ownerCalls: 3 },
  spend: { day: 120, fortnight: 900, weeklyAllowanceShare: null },
});

const FILED = "fix-a -> 10/1\nfix-b -> 10/2\n";
const BOARD = {
  "10/1": "Summary.\n\nDelivered by: #500 (2026-11-24)\n",
  "10/2": "Summary, not delivered.\n",
};
const PR_COST = [{ number: 500, costD: 40 }];
const FOLLOWUPS = {
  prs: [
    { pr: 500, bump: false, follows: [] },
    { pr: 510, bump: false, follows: [{ pr: 500, planned: false }] },
  ],
};

function writeDays(recordExtra = {}) {
  const root = tempDir();
  dirs.push(root);
  const final = path.join(root, "2026-11-20", "FINAL");
  fs.mkdirSync(final, { recursive: true });
  const write = (name, text, ms) => {
    const file = path.join(final, name);
    fs.writeFileSync(file, text);
    fs.utimesSync(file, ms / 1000, ms / 1000);
  };
  write("filed.md", FILED, START);
  write("record.json", JSON.stringify({ ...record(), ...recordExtra }), END);
  fs.mkdirSync(path.join(root, "2026-11-27"));
  return root;
}

function report(extra = {}) {
  const { days, skipped } = readDays(writeDays(), null, null);
  return reviewDayReport({
    days,
    skipped,
    bodies: new Map(Object.entries(BOARD)),
    prCost: PR_COST,
    followups: FOLLOWUPS,
    readings: null,
    usagePath: "/no/such/log",
    retro: null,
    ...extra,
  });
}

describe("a day's window", () => {
  const recorded = {
    startedAt: new Date(START - 2 * HOUR).toISOString(),
    endedAt: new Date(END + 3 * HOUR).toISOString(),
  };

  it("is the record's startedAt to endedAt when both are present, whatever the file times", () => {
    const { days } = readDays(writeDays(recorded), null, null);
    expect(days[0]).toMatchObject({
      from: START - 2 * HOUR,
      to: END + 3 * HOUR,
      windowFrom: "the record",
    });
  });

  it("is the first and last file modification time when the record has no window", () => {
    const { days } = readDays(writeDays(), null, null);
    expect(days[0]).toMatchObject({
      from: START,
      to: END,
      windowFrom: "file modification times",
    });
  });

  it("falls back to the file times when the record's window is incomplete, malformed or reversed", () => {
    for (const extra of [
      { startedAt: recorded.startedAt },
      { startedAt: "yesterday", endedAt: recorded.endedAt },
      { startedAt: recorded.endedAt, endedAt: recorded.startedAt },
    ]) {
      const { days } = readDays(writeDays(extra), null, null);
      expect(days[0].windowFrom).toBe("file modification times");
    }
  });
});

describe("the value-unit join", () => {
  it("counts a delivered item's findings, not an undelivered one's or a finding with no item", () => {
    const out = report();
    expect(out.records).toBe(1);
    expect(out.landedUnitsByLens).toEqual({ 1: 0, 2: 1, 3: 1, 4: 0 });
    expect(out.itemsFiled).toBe(2);
    expect(out.itemsDelivered).toBe(1);
  });

  it("prices a landed unit at its lens's day cost plus its share of the fix PR", () => {
    // spend.day 120 over slice costs 60 scales each lens by 2; PR #500's 40 is
    // shared by its two units.
    expect(report().usdPerLandedUnitByLens).toEqual({
      1: null,
      2: 80,
      3: 60,
      4: null,
    });
  });

  it("counts the escape, its security subset, the lag and the owner calls, leaving the refuted finding out", () => {
    const out = report();
    expect(out).toMatchObject({
      findings: 4,
      escapes: 1,
      security: 1,
      escapesSecurity: 1,
      raisedBefore: 1,
      ownerCalls: 3,
    });
    expect(out.days[0]).toMatchObject({ day: "2026-11-20", escapes: 1 });
    expect(out.notes).toContain("days with no FINAL/record.json: 2026-11-27");
  });

  it("counts the fix PRs a follow-up amended, and says so when it has no follow-up series", () => {
    expect(report()).toMatchObject({
      fixPrsInFollowupSeries: 1,
      fixPrsAmended: 1,
    });
    const out = report({ followups: null });
    expect(out.fixPrsAmended).toBeNull();
    expect(out.notes.join("\n")).toContain("no --followups given");
  });

  it("counts an item with no Delivered by line as delivered by the merged PR whose Implements line names it", () => {
    const mergedPrs = [
      {
        number: 520,
        body: "Implements [2](https://github.com/orgs/example/projects/10/views/1?pane=issue&itemId=2).",
      },
    ];
    const before = report();
    expect(before.notes.join("\n")).toContain("no --prs given");
    const out = report({
      mergedPrs,
      prCost: [...PR_COST, { number: 520, costD: 10 }],
    });
    expect(out.itemsDelivered).toBe(2);
    expect(out.landedUnitsByLens).toEqual({ 1: 0, 2: 1, 3: 2, 4: 0 });
    expect(out.usdPerLandedUnitByLens[3]).toBe(35);
    expect(out.notes).toContain(
      "delivered by a merged PR's Implements line, with no Delivered by: line: 10/2",
    );
  });

  it("names a fix PR the kit has no cost for, and leaves its cost out", () => {
    const out = report({ prCost: [] });
    expect(out.usdPerLandedUnitByLens[2]).toBe(60);
    expect(out.notes.join("\n")).toContain("#500");
  });
});

describe("weeklyShare", () => {
  const reset1 = Date.parse("2026-11-20T12:00:00Z") / 1000;
  const reset2 = reset1 + 7 * 86400;
  const at = (h, pct, resetsAt) => ({
    t: START + h * HOUR,
    weeklyUsedPercent: pct,
    resetsAt,
  });

  it("sums across a reset inside the window rather than subtracting", () => {
    const readings = [
      at(-1, 40, reset1),
      at(1, 45, reset1),
      at(2, 44, reset1),
      at(2.5, 47, reset1),
      at(4, 3, reset2),
      at(6, 5, reset2),
    ];
    expect(weeklyShare(readings, START, END)).toBe(7 + 3 + 2);
  });

  it("takes a reset time moved before it falls due as a change, not a reset", () => {
    const readings = [at(-1, 90, reset2), at(1, 92, reset1), at(2, 95, reset1)];
    expect(weeklyShare(readings, START, END)).toBe(5);
  });

  it("is null with no reading in the window", () => {
    expect(weeklyShare([at(-1, 40, reset1)], START, END)).toBeNull();
  });

  it("is null with no reading at or before the window's start", () => {
    expect(
      weeklyShare([{ t: 5, weeklyUsedPercent: 40, resetsAt: 1e12 }], 0, 10),
    ).toBeNull();
  });

  it("says no reading covers the start, not that the window has none", () => {
    const readings = [at(1, 40, reset1)];
    expect(spendInWindow(9, readings, "log", START, END)).toEqual({
      usd: 9,
      weeklySharePct: null,
      byAccount: null,
      shareNote:
        "no weekly-allowance reading covers the window's start; dollars alone",
    });
    expect(
      spendInWindow(9, [at(-1, 40, reset1)], "log", START, END).shareNote,
    ).toBe("no weekly-allowance reading in the window; dollars alone");
  });
});

describe("the allowance split by account", () => {
  const friday = Date.parse("2026-12-11T16:00:00Z") / 1000;
  const monday = Date.parse("2026-12-14T06:00:00Z") / 1000;

  it("names an account by the weekday and hour its allowance resets at", () => {
    expect(accountOf(friday)).toBe("Fri 16:00Z");
    expect(accountOf(monday)).toBe("Mon 06:00Z");
    expect(accountOf(friday + 7 * 86400)).toBe("Fri 16:00Z");
    expect(accountOf(monday + 12)).toBe("Mon 06:00Z");
  });

  it("keeps two interleaved accounts' readings apart", () => {
    // One account near its cap, the other early in its week, read in turn.
    const at = (h, pct, resetsAt) => ({
      t: START + h * HOUR,
      weeklyUsedPercent: pct,
      resetsAt,
    });
    const readings = [
      at(-2, 97, friday),
      at(-1, 3, monday),
      at(1, 98, friday),
      at(2, 7, monday),
      at(3, 99, friday),
      at(4, 12, monday),
    ];
    expect(sharesByAccount(readings, START, END)).toEqual([
      { account: "Fri 16:00Z", sharePct: 2 },
      { account: "Mon 06:00Z", sharePct: 9 },
    ]);
    expect(spendInWindow(30, readings, "log", START, END)).toEqual({
      usd: 30,
      weeklySharePct: null,
      byAccount: [
        { account: "Fri 16:00Z", sharePct: 2 },
        { account: "Mon 06:00Z", sharePct: 9 },
      ],
      shareNote: ACCOUNT_WIDE,
    });
  });

  it("leaves out an account with no reading at or before the window's start", () => {
    const readings = [
      { t: START - HOUR, weeklyUsedPercent: 40, resetsAt: friday },
      { t: START + HOUR, weeklyUsedPercent: 45, resetsAt: friday },
      { t: START + HOUR, weeklyUsedPercent: 5, resetsAt: monday },
    ];
    expect(spendInWindow(30, readings, "log", START, END)).toMatchObject({
      weeklySharePct: 5,
      byAccount: [{ account: "Fri 16:00Z", sharePct: 5 }],
    });
  });
});

describe("the project share", () => {
  const window = { cut: "2026-11-28T00:00:00Z", end: "2026-12-11T17:52:57Z" };
  const sessions = [
    { projectDir: "-workspace", cost: { total: 60 } },
    {
      projectDir: "-workspace--claude-worktrees-agent-a1",
      cost: { total: 15 },
    },
    { projectDir: "-workspaces", cost: { total: 5 } },
    { projectDir: "-Users-x-dbarts", cost: { total: 20 } },
  ];

  it("is the named projects' spend over every project's", () => {
    expect(projectShare(sessions, ["-workspace"], window)).toEqual({
      projects: ["-workspace"],
      usd: 75,
      allUsd: 100,
      pct: 75,
      from: window.cut,
      to: window.end,
    });
    expect(
      formatProjectShare(projectShare(sessions, ["-workspace"], window)),
    ).toBe(
      "spend in -workspace: $75 of $100 in every project (75%), 2026-11-28T00:00:00Z to 2026-12-11T17:52:57Z",
    );
  });

  it("has no percentage when nothing was spent", () => {
    expect(projectShare([], ["-workspace"], window).pct).toBeNull();
  });

  it("takes --all-projects and --project together", () => {
    const retro = [
      "--retro-start",
      "2026-12-11T17:00:00Z",
      "--retro-end",
      "2026-12-11T18:00:00Z",
    ];
    expect(parseArgs([...retro, "--project", "-workspace"])).toEqual({
      ok: false,
      message: "--all-projects and --project must be given together",
    });
    expect(parseArgs([...retro, "--all-projects", "d"]).ok).toBe(false);
    const ok = parseArgs([
      ...retro,
      "--all-projects",
      "d",
      "--project",
      "-workspace",
      "--project",
      "-Users-x-alcove",
    ]);
    expect(ok.options).toMatchObject({
      allProjects: "d",
      projects: ["-workspace", "-Users-x-alcove"],
    });
  });
});

describe("a day's share", () => {
  const reset = Date.parse("2026-11-20T12:00:00Z") / 1000;
  const readings = [
    { t: START - HOUR, weeklyUsedPercent: 50, resetsAt: reset },
    { t: START + HOUR, weeklyUsedPercent: 58, resetsAt: reset },
  ];
  const win = [START, END];

  it("is the record's own share when that is a number, ignoring the log", () => {
    const rec = { spend: { weeklyAllowanceShare: 4 } };
    expect(daySpend(120, rec, readings, "log", ...win)).toEqual({
      usd: 120,
      weeklySharePct: 4,
      byAccount: null,
      shareNote: `from the record; ${ACCOUNT_WIDE}`,
      shareFrom: "the record",
    });
    expect(daySpend(120, rec, null, "log", ...win).weeklySharePct).toBe(4);
    expect(
      daySpend(
        120,
        { spend: { weeklyAllowanceShare: 0 } },
        readings,
        "log",
        ...win,
      ).weeklySharePct,
    ).toBe(0);
  });

  it("falls back to the log over the day's window when the record's is null or absent", () => {
    for (const spend of [{ weeklyAllowanceShare: null }, {}, undefined]) {
      expect(daySpend(120, { spend }, readings, "log", ...win)).toMatchObject({
        weeklySharePct: 8,
        shareFrom: "the usage log over the day's window",
        shareNote: `from the usage log over the day's window; ${ACCOUNT_WIDE}`,
      });
    }
    expect(
      daySpend(120, { spend: {} }, null, "log", ...win).shareFrom,
    ).toBeNull();
  });
});

describe("parsers", () => {
  it("reads the PR numbers of a Delivered by line", () => {
    expect(deliveredBy("x\nDelivered by: #12, #15 (2026-11-01)\n")).toEqual({
      delivered: true,
      prs: [12, 15],
      from: "delivered-by",
    });
    expect(deliveredBy("x\nDelivered by: <host result> (2026-11-01)")).toEqual({
      delivered: true,
      prs: [],
      from: "delivered-by",
    });
    expect(deliveredBy(undefined).delivered).toBe(false);
  });

  it("takes an item with no Delivered by line from a merged PR's Implements line naming it", () => {
    const link = (board, id) =>
      `https://github.com/orgs/example/projects/${board}/views/1?pane=issue&itemId=${id}`;
    const implementers = implementingPrs([
      { number: 601, body: `Summary.\n\nImplements [11](${link(10, 11)}).\n` },
      { number: 602, body: `Part of [12](${link(10, 12)}).\n` },
      { number: 603, body: `Implements [13](${link(9, 13)}).`, state: "OPEN" },
      { number: 604, body: `Implements [11](${link(9, 11)}).` },
      { number: 605, body: "Implements [14](?pane=issue&itemId=14)." },
      { number: 606, body: `  Implements [11](${link(10, 11)}).` },
    ]);
    const of = (ref, body = "Summary.\n") =>
      deliveredBy(body, ref, implementers);
    expect(of("10/11")).toEqual({
      delivered: true,
      prs: [601, 606],
      from: "implements",
    });
    expect(of("10/12").delivered).toBe(false);
    expect(of("9/13").delivered).toBe(false);
    expect(of("10/14").prs).toEqual([605]);
    expect(of("10/11", "Delivered by: #700 (2026-11-01)").prs).toEqual([700]);
    expect(deliveredBy("Summary.\n", "10/11", null).delivered).toBe(false);
  });

  it("maps drafts to items from filed.md", () => {
    expect([...parseFiled("# Filed\nfix-a -> 10/1\nnoise\n")]).toEqual([
      ["fix-a", "10/1"],
    ]);
  });

  it("defaults the usage log and checks the retro window", () => {
    const ok = parseArgs(["--days", "d", "--out", "o"]);
    expect(ok.options.usage).toMatch(/\.claude[/\\]usage-readings\.jsonl$/);
    expect(
      parseArgs(["--days", "d", "--out", "o", "--retro-usd", "3"]).ok,
    ).toBe(false);
    expect(parseArgs(["--days", "d", "--out", "o", "--cut", "11-20"]).ok).toBe(
      false,
    );
  });

  it("takes the retro's window alone, and --days and --out only together", () => {
    const retro = [
      "--retro-start",
      "2026-11-20T09:00:00Z",
      "--retro-end",
      "2026-11-20T17:00:00Z",
    ];
    const alone = parseArgs([...retro, "--retro-usd", "3"]);
    expect(alone.ok).toBe(true);
    expect(alone.options).toMatchObject({ days: null, out: null });
    expect(parseArgs(["--days", "d", ...retro])).toMatchObject({
      ok: false,
      message: "--out is required with --days",
    });
    expect(parseArgs(["--out", "o", ...retro])).toMatchObject({
      ok: false,
      message: "--days is required with --out",
    });
    expect(parseArgs([...retro, "--board", "b"]).ok).toBe(false);
    expect(parseArgs([]).ok).toBe(false);
  });
});

describe("readBoard", () => {
  it("reads the bodies a runner returns", () => {
    const run = () => JSON.stringify([{ id: "1", body: "text" }]);
    expect([...readBoard(["10/1"], run)]).toEqual([["10/1", "text"]]);
  });

  it("names the board and --board FILE when a read fails, on one line", () => {
    const run = () => {
      throw Object.assign(new Error("Command failed"), {
        stderr: "gh: could not resolve host\nmore detail\n",
      });
    };
    let thrown;
    try {
      readBoard(["10/1"], run);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(BoardReadError);
    expect(thrown.message).toBe(
      "could not read board 10 (gh: could not resolve host); pass --board FILE to use a saved board instead",
    );
  });
});

describe("command line", () => {
  function run(usage, recordExtra = {}) {
    const days = writeDays(recordExtra);
    const board = path.join(days, "board.json");
    fs.writeFileSync(board, JSON.stringify(BOARD));
    const out = path.join(days, "review-day.json");
    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--days",
        days,
        "--out",
        out,
        "--board",
        board,
        "--usage",
        usage,
        "--retro-start",
        new Date(START).toISOString(),
        "--retro-end",
        new Date(END).toISOString(),
        "--retro-usd",
        "15",
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    return {
      stdout: result.stdout,
      written: JSON.parse(fs.readFileSync(out, "utf8")),
    };
  }

  it("prints the dollars alone and says so when the usage log is missing", () => {
    const logDir = tempDir();
    dirs.push(logDir);
    const { stdout, written } = run(path.join(logDir, "missing.jsonl"));
    expect(written.days[0].spend).toMatchObject({
      usd: 120,
      weeklySharePct: null,
    });
    expect(stdout).toMatch(/spend \$120 \(no usage log at .*; dollars alone\)/);
    expect(stdout).toMatch(/retro spend \$15 \(no usage log at .*\)/);
    expect(stdout).toContain("no --pr-cost given");
  });

  it("prints the window and which source it came from", () => {
    const logDir = tempDir();
    dirs.push(logDir);
    const usage = path.join(logDir, "missing.jsonl");
    const from = new Date(START - HOUR).toISOString();
    const to = new Date(END + HOUR).toISOString();
    const recorded = run(usage, { startedAt: from, endedAt: to });
    expect(recorded.stdout).toContain(
      `  window ${from} to ${to}, from the record`,
    );
    expect(recorded.written.days[0].spend).toMatchObject({
      from,
      to,
      windowFrom: "the record",
    });
    const files = run(usage);
    expect(files.stdout).toContain(
      `  window ${new Date(START).toISOString()} to ${new Date(END).toISOString()}, from file modification times`,
    );
    expect(files.written.days[0].spend.windowFrom).toBe(
      "file modification times",
    );
  });

  it("prints the share beside the dollars, stating it is account-wide", () => {
    const logDir = tempDir();
    dirs.push(logDir);
    const log = path.join(logDir, "usage-readings.jsonl");
    const resetAt = (START + 3 * HOUR) / 1000;
    const line = (h, pct, resetsAt) =>
      JSON.stringify({
        t: new Date(START + h * HOUR).toISOString(),
        weeklyUsedPercent: pct,
        resetsAt,
        session: "s",
      });
    fs.writeFileSync(
      log,
      [
        line(-2, 50, resetAt),
        line(1, 58, resetAt),
        line(4, 2, resetAt + 7 * 86400),
        "not json",
      ].join("\n"),
    );
    const { stdout, written } = run(log);
    expect(written.days[0].spend.weeklySharePct).toBe(10);
    expect(stdout).toContain(
      `spend $120, 10% of the weekly allowance resetting Fri 12:00Z (from the usage log over the day's window; ${ACCOUNT_WIDE})`,
    );
    expect(written.days[0].spend.shareFrom).toBe(
      "the usage log over the day's window",
    );
    expect(written.retro.weeklySharePct).toBe(10);
  });

  it("prints only the retro's spend line when given no --days or --out", () => {
    const logDir = tempDir();
    dirs.push(logDir);
    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--retro-start",
        new Date(START).toISOString(),
        "--retro-end",
        new Date(END).toISOString(),
        "--retro-usd",
        "15",
        "--usage",
        path.join(logDir, "missing.jsonl"),
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(
      /^retro spend \$15 \(no usage log at .*; dollars alone\)\n$/,
    );
    expect(fs.readdirSync(logDir)).toEqual([]);
  });

  it("prints each account's share and the project share on the retro's spend line", () => {
    const dir = tempDir();
    dirs.push(dir);
    const log = path.join(dir, "usage-readings.jsonl");
    const friday = Date.parse("2026-11-20T16:00:00Z") / 1000;
    const monday = Date.parse("2026-11-23T06:00:00Z") / 1000;
    const line = (h, pct, resetsAt) =>
      JSON.stringify({
        t: new Date(START + h * HOUR).toISOString(),
        weeklyUsedPercent: pct,
        resetsAt,
        session: "s",
      });
    fs.writeFileSync(
      log,
      [
        line(-2, 97, friday),
        line(-1, 3, monday),
        line(1, 99, friday),
        line(2, 12, monday),
      ].join("\n"),
    );
    const all = path.join(dir, "all");
    fs.mkdirSync(all);
    fs.writeFileSync(
      path.join(all, "sessions-enriched.json"),
      JSON.stringify([
        { projectDir: "-workspace", cost: { total: 30 } },
        { projectDir: "-other", cost: { total: 10 } },
      ]),
    );
    fs.writeFileSync(
      path.join(all, "rollups.json"),
      JSON.stringify({ window: { cut: "C", end: "E" } }),
    );
    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--retro-start",
        new Date(START).toISOString(),
        "--retro-end",
        new Date(END).toISOString(),
        "--retro-usd",
        "15",
        "--usage",
        log,
        "--all-projects",
        all,
        "--project",
        "-workspace",
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(
      `retro spend $15, 2% of the weekly allowance resetting Fri 16:00Z, 9% of the weekly allowance resetting Mon 06:00Z (${ACCOUNT_WIDE})\n` +
        "spend in -workspace: $30 of $40 in every project (75%), C to E\n",
    );
  });

  it("stops with one line naming --board when the board cannot be read", () => {
    const days = writeDays();
    const emptyPath = tempDir();
    dirs.push(emptyPath);
    const out = path.join(days, "review-day.json");
    const result = spawnSync(
      process.execPath,
      [SCRIPT, "--days", days, "--out", out],
      { encoding: "utf8", env: { PATH: emptyPath } },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /^could not read board 10 \(.*\); pass --board FILE to use a saved board instead\n$/,
    );
    expect(fs.existsSync(out)).toBe(false);
  });
});

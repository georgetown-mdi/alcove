import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  bashDocketWrite,
  docketSpans,
  extract,
  ownerTurnReport,
  parseArgs,
} from "./owner-turns.mjs";
import {
  assistant,
  queuedCommand,
  sessionId,
  tempDir,
  toolResult,
  toolUse,
  user,
  writeProject,
} from "./transcriptFixtures.mjs";

const SCRIPT = fileURLToPath(new URL("./owner-turns.mjs", import.meta.url));
const CUT = "2026-01-10T00:00:00Z";
const END = "2026-01-12T00:00:00Z";
const WRITTEN = new Date("2026-01-11T12:00:00Z");
const S1 = sessionId(1);
const S2 = sessionId(2);
const S3 = sessionId(3);
const S4 = "deadbeef-0000-4000-a000-000000000004";
const S5 = sessionId(5);

const dirs = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function fresh() {
  const d = tempDir();
  dirs.push(d);
  return d;
}

const command = (ts, name, args) =>
  user(ts, [
    {
      type: "text",
      text: `<command-name>${name}</command-name><command-args>${args}</command-args>`,
    },
  ]);

// A host store is one project directory; a container store is a projects
// directory holding the main project and one-session worktree folders.
function bothStores() {
  const root = fresh();
  const host = writeProject(
    path.join(root, "host"),
    "-Users-someone-repo",
    {
      [S1]: {
        main: [
          user("2026-01-09T10:00:00Z", "Before the cut."),
          assistant("2026-01-11T10:00:00Z", {
            id: "m1",
            content: [{ type: "text", text: "Shall I merge?" }],
          }),
          user(
            "2026-01-11T10:01:00Z",
            "<system-reminder>context</system-reminder>Yes, merge it.",
          ),
          user("2026-01-11T10:02:00Z", "/docket now"),
          command("2026-01-11T10:02:01Z", "/docket", "now"),
          queuedCommand("2026-01-11T10:03:00Z", "PR #2101 merged."),
          queuedCommand(
            "2026-01-11T10:03:30Z",
            '<cross-session-message from="s2">PR #2104 merged.</cross-session-message>',
          ),
          toolResult("2026-01-11T10:03:40Z", "ok"),
          user("2026-01-11T10:03:50Z", "A sidechain prompt.", {
            isSidechain: true,
          }),
          assistant("2026-01-11T10:04:00Z", {
            id: "m2",
            content: [
              toolUse("Write", {
                file_path: "/repo/scratch/docket-2026-01-11/rulings.md",
              }),
            ],
          }),
        ],
      },
    },
    WRITTEN,
  );
  const container = path.join(root, "container");
  const copied = user("2026-01-11T10:05:00Z", "Please fix the parser.");
  writeProject(
    container,
    "-workspace",
    {
      [S2]: { main: [copied] },
      [S3]: { main: [copied, user("2026-01-11T10:07:00Z", "Thanks.")] },
      [S4]: { main: [user("2026-01-11T10:06:00Z", "Excluded turn.")] },
      "agent-a1": { main: [user("2026-01-11T10:06:00Z", "A spawn prompt.")] },
    },
    WRITTEN,
  );
  writeProject(
    container,
    "-workspace--claude-worktrees-agent-a1",
    {
      [S5]: {
        main: [
          user("2026-01-11T10:06:00Z", "Please use the commit history.", {
            entrypoint: "sdk-cli",
          }),
        ],
      },
    },
    WRITTEN,
  );
  return { host, container };
}

function options(stores, extra = {}) {
  return {
    cut: CUT,
    end: END,
    cutMs: Date.parse(CUT),
    endMs: Date.parse(END),
    exclude: [],
    stores,
    ...extra,
  };
}

describe("extraction", () => {
  it("reads a host project directory and a container projects directory, each turn once", async () => {
    const { host, container } = bothStores();
    const { turns, events, dropped } = await extract(
      options([
        { name: "host", dir: host, root: false },
        { name: "container", dir: container, root: true },
      ]),
    );
    expect(
      turns.map((r) => [r.id, r.store, r.sid, r.slash ?? null, r.text]),
    ).toEqual([
      [1, "host", S1, null, "Yes, merge it."],
      [2, "host", S1, "/docket", "now"],
      [3, "host", S1, null, "PR #2101 merged."],
      [4, "container", S2, null, "Please fix the parser."],
      [5, "container", S4, null, "Excluded turn."],
      [6, "container", S3, null, "Thanks."],
    ]);
    expect(turns[0].prev).toBe("Shall I merge?");
    expect(dropped).toEqual({
      "command logged twice": 1,
      "sdk-cli launch": 1,
      "copied into a resumed session": 1,
    });
    expect(events.map((e) => [e.kind, e.name, e.sid])).toEqual([
      ["slash", "/docket", S1],
      ["write", "docket-2026-01-11", S1],
    ]);
  });

  it("leaves out a session --exclude names by its id's prefix", async () => {
    const { container } = bothStores();
    const { turns, dropped } = await extract(
      options([{ name: "container", dir: container, root: true }], {
        exclude: ["deadbeef"],
      }),
    );
    expect(turns.map((r) => r.text)).toEqual([
      "Please fix the parser.",
      "Thanks.",
    ]);
    expect(dropped["session excluded"]).toBe(1);
  });
});

describe("docket spans", () => {
  const ev = (sid, ts, kind, name) => ({ store: "host", sid, ts, kind, name });
  const A = "sess-a";
  const B = "sess-b";
  const C = "sess-c";
  const events = [
    ev(A, "2026-01-11T10:00:00Z", "slash", "/docket"),
    ev(A, "2026-01-11T10:05:00Z", "write", "docket-2026-01-11"),
    ev(A, "2026-01-11T10:20:00Z", "write", "docket-2026-01-11"),
    ev(B, "2026-01-11T10:30:00Z", "write", "docket-2026-01-11"),
    ev(A, "2026-01-11T11:30:00Z", "write", "docket-2026-01-11"),
    ev(A, "2026-01-11T12:00:00Z", "skill", "docket"),
    ev(A, "2026-01-11T12:03:00Z", "write", "docket-2026-01-11b"),
    ev(A, "2026-01-11T12:08:00Z", "slash", "/follow-ups"),
    ev(A, "2026-01-11T12:10:00Z", "write", "docket-2026-01-11b"),
    ev(C, "2026-01-11T13:40:00Z", "write", "docket-2026-01-11c"),
    ev(B, "2026-01-11T14:00:00Z", "write", "docket-2026-01-09"),
    ev(B, "2026-01-11T15:00:00Z", "write", "docket-2026-01-11d"),
  ];
  const turns = [
    { id: 1, sid: C, ts: "2026-01-11T13:00:00Z", text: "Bring me the docket." },
    { id: 2, sid: C, ts: "2026-01-11T13:30:00Z", text: "ok" },
  ];

  it("spans each directory dated in the window by its trigger, its stop and the 60-minute gap", () => {
    const spans = docketSpans(events, turns, CUT);
    expect(
      spans.map((s) => [s.dir, s.sid, s.from, s.to, s.trigger, s.stop]),
    ).toEqual([
      [
        "docket-2026-01-11",
        A,
        "2026-01-11T10:00:00Z",
        "2026-01-11T10:21:00.000Z",
        "slash /docket",
        "skill docket 2026-01-11T12:00:00Z",
      ],
      [
        "docket-2026-01-11b",
        A,
        "2026-01-11T11:58:00.000Z",
        "2026-01-11T12:04:00.000Z",
        "skill docket",
        "slash /follow-ups 2026-01-11T12:08:00Z",
      ],
      [
        "docket-2026-01-11c",
        C,
        "2026-01-11T13:00:00Z",
        "2026-01-11T13:41:00.000Z",
        "owner turn #1",
        null,
      ],
      [
        "docket-2026-01-11d",
        B,
        "2026-01-11T15:00:00Z",
        "2026-01-11T15:01:00.000Z",
        "first write",
        null,
      ],
    ]);
    expect(spans[0].otherSessions).toEqual([B]);
    expect(spans[0]).toMatchObject({ writes: 3, writesInSpan: 2 });
  });
});

const kitOf = (byDay, merged) => ({
  rollups: { byDay },
  prCost: merged.map(([mergedAt, login]) => ({ mergedAt, author: { login } })),
});

const row = (id, sid, ts, text, prev = "") => ({
  id,
  store: "host",
  sid,
  ts,
  text,
  prev,
});

function window() {
  const A = "sess-a";
  const turns = [
    row(1, "sess-b", "2026-01-10T09:00:00Z", "PR #2101 merged."),
    row(2, "sess-b", "2026-01-10T09:10:00Z", "Why did you skip the tests?"),
    row(3, "sess-b", "2026-01-10T09:20:00Z", "Please make the copy simpler."),
    row(4, "sess-b", "2026-01-10T09:30:00Z", "Add a test for the parser."),
    row(5, A, "2026-01-11T10:06:00Z", "Use your recommendation."),
    row(
      6,
      A,
      "2026-01-11T10:10:00Z",
      "Option 2.",
      "My recommendation is option 2.",
    ),
    row(
      7,
      A,
      "2026-01-11T10:15:00Z",
      "Keep it per exchange, not per name.",
      "Recommendation: one identity per name. Should I file it?",
    ),
    row(8, A, "2026-01-11T10:18:00Z", "Also record the ruling in the file."),
  ];
  const events = [
    {
      store: "host",
      sid: A,
      ts: "2026-01-11T10:00:00Z",
      kind: "slash",
      name: "/docket",
    },
    {
      store: "host",
      sid: A,
      ts: "2026-01-11T10:05:00Z",
      kind: "write",
      name: "docket-2026-01-11",
    },
    {
      store: "host",
      sid: A,
      ts: "2026-01-11T10:20:00Z",
      kind: "write",
      name: "docket-2026-01-11",
    },
    {
      store: "host",
      sid: A,
      ts: "2026-01-11T10:40:00Z",
      kind: "slash",
      name: "/follow-ups",
    },
  ];
  const kit = kitOf({ "2026-01-10": 5, "2026-01-11": 5 }, [
    ["2026-01-10T12:00:00Z", "someone"],
    ["2026-01-10T13:00:00Z", "someone"],
    ["2026-01-11T12:00:00Z", "dependabot[bot]"],
  ]);
  return { turns, events, kit };
}

function baseline(rows) {
  return {
    ...kitOf({ "2025-12-20": 1, "2025-12-21": 1 }, [
      ["2025-12-20T12:00:00Z", "someone"],
      ["2025-12-20T13:00:00Z", "someone"],
      ["2025-12-21T12:00:00Z", "someone"],
      ["2025-12-21T13:00:00Z", "someone"],
    ]),
    rows,
  };
}

const OPTS = { cut: CUT, end: END, sample: 3 };

function report(base = null, sample = 3) {
  const { turns, events, kit } = window();
  return ownerTurnReport({ turns, events, dropped: {} }, kit, base, {
    ...OPTS,
    sample,
  });
}

describe("tallies", () => {
  const base = baseline([
    { ts: "2025-12-20T09:00:00Z", text: "PR #2001 merged.", prev: "" },
    { ts: "2025-12-20T09:10:00Z", text: "PR #2002 merged.", prev: "" },
    { ts: "2025-12-21T09:00:00Z", text: "Add docs.", prev: "" },
    { ts: "2025-12-21T09:10:00Z", text: "Fix it.", prev: "" },
  ]);

  it("counts turns per active day and per 100 merged non-Dependabot PRs, with the ratio to the baseline and its interval", () => {
    const { report: r } = report(base);
    expect(r.turns.current).toEqual({
      activeDays: 2,
      mergedPrs: 2,
      count: 8,
      perDay: 4,
      per100Prs: 400,
    });
    expect(r.turns.baseline).toMatchObject({
      count: 4,
      perDay: 2,
      per100Prs: 100,
    });
    expect(r.turns.perDay.ratio).toBe(2);
    expect(r.turns.perPr.ratio).toBe(4);
    for (const x of [r.turns.perDay, r.turns.perPr]) {
      expect(x.lo).toBeLessThanOrEqual(x.ratio);
      expect(x.hi).toBeGreaterThanOrEqual(x.ratio);
    }
  });

  it("states no ratio without a baseline", () => {
    const { report: r } = report();
    expect(r.turns.perDay).toBeNull();
    expect(r.likeForLike).toBeNull();
    expect(r.clusters.simplicity.baseline).toBeNull();
  });

  it("labels each turn by script and counts merge relays", () => {
    const { report: r, classed } = report(base);
    expect(r.classes).toEqual({ RE: 1, QU: 1, IN: 3, RU: 3 });
    expect(r.mergeRelays).toMatchObject({ count: 1, per100Prs: 50 });
    expect(classed.find((x) => x.id === 2)).toMatchObject({
      cls: "QU",
      cue: true,
    });
  });

  it("tables the classes like for like against the baseline's classed rows", () => {
    const { report: r } = report(base);
    expect(r.likeForLike.note).toBeNull();
    const byCls = Object.fromEntries(
      r.likeForLike.rows.map((x) => [
        x.cls,
        [x.baseline.count, x.current.count],
      ]),
    );
    expect(byCls).toEqual({
      IN: [2, 3],
      QU: [0, 1],
      RE: [2, 1],
      "RE merge": [2, 1],
      RU: [0, 3],
    });
  });

  it("labels both windows without prev text when the baseline's rows have none", () => {
    const trimmed = baseline([
      { ts: "2025-12-20T09:00:00Z", text: "Add docs." },
    ]);
    const cur = [
      row(
        1,
        "sess-b",
        "2026-01-10T09:00:00Z",
        "The second layout.",
        "Which layout do you want? I recommend the first.",
      ),
    ];
    const { kit } = window();
    const { report: r, classed } = ownerTurnReport(
      { turns: cur, events: [], dropped: {} },
      kit,
      trimmed,
      OPTS,
    );
    expect(classed[0].cls).toBe("RU");
    expect(r.likeForLike.note).toMatch(/no prev text/);
    expect(r.likeForLike.rows.map((x) => [x.cls, x.current.count])).toEqual([
      ["IN", 1],
    ]);
  });

  it("counts the docket span's owner turns, their share and the rulings the sort places", () => {
    const { report: r, classed } = report(base);
    expect(r.docket.spans.map((s) => s.dir)).toEqual(["docket-2026-01-11"]);
    expect(r.docket).toMatchObject({
      ownerTurns: 4,
      share: 0.5,
      byClass: { RU: 3, IN: 1 },
      rulings: { "took-phrase": 1, "took-option": 1, unsorted: 1 },
    });
    expect(classed.filter((x) => x.docket).map((x) => x.id)).toEqual([
      5, 6, 7, 8,
    ]);
  });

  it("counts each regex cluster in both windows", () => {
    const { report: r } = report(base);
    expect(r.clusters.simplicity.current).toMatchObject({ count: 1, ids: [3] });
    expect(r.clusters.simplicity.baseline.count).toBe(0);
    expect(r.clusters.heldBack.current.count).toBe(0);
    expect(r.clusters.restatement.current.count).toBe(0);
  });
});

describe("judgment", () => {
  it("lists only cue hits, the non-cue sample and the unsorted docket rulings", () => {
    const { report: r, judge } = report(null, 3);
    expect(r.judgment).toEqual({
      corrections: 2,
      sample: 3,
      docketRulings: 2,
      total: 7,
    });
    const ids = (title) =>
      judge
        .split(/^## /m)
        .find((s) => s.startsWith(title))
        .match(/^#\d+/gm);
    expect(ids("Correction cue hits")).toEqual(["#2", "#3"]);
    expect(ids("Docket rulings")).toEqual(["#7", "#8"]);
    const sampled = ids("Sample");
    expect(sampled).toHaveLength(3);
    for (const id of sampled) expect(["#4", "#6", "#7", "#8"]).toContain(id);
  });

  it("draws the same sample for the same seed", () => {
    const a = report(null, 2).judge;
    const b = report(null, 2).judge;
    expect(a).toBe(b);
  });
});

describe("docket writes by Bash", () => {
  it("counts a redirect, a tee operand and a mkdir operand into a docket directory, not a read", () => {
    expect(bashDocketWrite("ls scratch/docket-2026-12-10/ 2>/dev/null")).toBe(
      null,
    );
    expect(bashDocketWrite("cat scratch/docket-2026-12-10/rulings.md")).toBe(
      null,
    );
    expect(bashDocketWrite("cat > scratch/docket-2026-12-10/rulings.md")).toBe(
      "docket-2026-12-10",
    );
    expect(
      bashDocketWrite(
        "cat <<'EOF' >> /repo/scratch/docket-2026-12-10/rulings.md\nx\nEOF",
      ),
    ).toBe("docket-2026-12-10");
    expect(
      bashDocketWrite("echo x | tee -a scratch/docket-2026-12-10/rulings.md"),
    ).toBe("docket-2026-12-10");
    expect(bashDocketWrite("mkdir -p scratch/docket-2026-12-10/a")).toBe(
      "docket-2026-12-10",
    );
  });
});

describe("overlapping docket spans", () => {
  it("counts a turn once when two spans of a session cover it", () => {
    const t = (id, ts, text) => row(id, "sess-a", ts, text);
    const ev = (ts, kind, name) => ({
      store: "host",
      sid: "sess-a",
      ts,
      kind,
      name,
    });
    const { classed, report: r } = ownerTurnReport(
      {
        turns: [t(1, "2026-01-11T10:10:00Z", "Go ahead.")],
        events: [
          ev("2026-01-11T10:00:00Z", "slash", "/docket"),
          ev("2026-01-11T10:05:00Z", "write", "docket-2026-01-11"),
          ev("2026-01-11T10:06:00Z", "write", "docket-2026-01-11b"),
          ev("2026-01-11T10:20:00Z", "write", "docket-2026-01-11"),
          ev("2026-01-11T10:21:00Z", "write", "docket-2026-01-11b"),
        ],
        dropped: {},
      },
      window().kit,
      null,
      OPTS,
    );
    expect(r.docket.spans).toHaveLength(2);
    expect(r.docket.ownerTurns).toBe(1);
    expect(classed[0].docket).toBe("docket-2026-01-11");
  });
});

describe("arguments", () => {
  it("refuses a missing store, a malformed store and a baseline file with no baseline", () => {
    const base = ["--cut", CUT, "--end", END, "--kit", "k", "--out-dir", "o"];
    expect(parseArgs(base).message).toMatch(/name a store/);
    expect(parseArgs([...base, "--root", "nodir"]).message).toMatch(
      /--root is not NAME=DIR/,
    );
    expect(
      parseArgs([...base, "--root", "c=d", "--baseline-classed", "f"]).message,
    ).toMatch(/needs --baseline/);
    expect(parseArgs([...base, "--root", "c=d"]).options).toMatchObject({
      stores: [{ name: "c", dir: "d", root: true }],
      sample: 150,
    });
  });
});

describe("command line", () => {
  it("writes classed.json, owner-turns.json and owner-judge.txt", () => {
    const { host, container } = bothStores();
    const kit = fresh();
    fs.writeFileSync(
      path.join(kit, "rollups.json"),
      JSON.stringify({ byDay: { "2026-01-11": 3 } }),
    );
    fs.writeFileSync(path.join(kit, "pr-cost.json"), JSON.stringify([]));
    const out = path.join(fresh(), "out");
    const res = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--cut",
        CUT,
        "--end",
        END,
        "--kit",
        kit,
        "--out-dir",
        out,
        "--project",
        `host=${host}`,
        "--root",
        `container=${container}`,
        "--exclude",
        S4,
      ],
      { encoding: "utf8" },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/^owner turns 5 \(host 3, container 2\)/);
    const classed = JSON.parse(fs.readFileSync(path.join(out, "classed.json")));
    expect(classed).toHaveLength(5);
    const tallies = JSON.parse(
      fs.readFileSync(path.join(out, "owner-turns.json")),
    );
    expect(tallies.docket.spans).toHaveLength(1);
    expect(fs.readFileSync(path.join(out, "owner-judge.txt"), "utf8")).toMatch(
      /^## Correction cue hits/,
    );
  });
});

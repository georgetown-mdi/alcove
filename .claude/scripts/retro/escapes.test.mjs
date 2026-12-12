import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  joinLabels,
  labelProblems,
  ledgerFileName,
  ledgerItems,
  NO_LEDGER,
  NOT_RAISED,
  parseArgs,
  prepareInput,
  RAISED,
} from "./escapes.mjs";
import { tempDir } from "./transcriptFixtures.mjs";

const SCRIPT = fileURLToPath(new URL("./escapes.mjs", import.meta.url));

const dirs = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const newDir = () => {
  const d = tempDir();
  dirs.push(d);
  return d;
};

const writeLedger = (dir, branch, rows) =>
  fs.writeFileSync(
    path.join(dir, ledgerFileName(branch)),
    rows.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n"),
  );

// Follow-ups 20 (unplanned, source 10 on branch fix-a), 21 (unplanned, source
// 11 on branch no-review), 22 (planned) and 23 (a Bump PR).
const followups = {
  prs: [
    {
      pr: 10,
      sha: "s10",
      day: "2026-12-01",
      title: "Add a (#10)",
      bump: false,
      follows: [],
    },
    {
      pr: 11,
      sha: "s11",
      day: "2026-12-01",
      title: "Add b (#11)",
      bump: false,
      follows: [],
    },
    {
      pr: 20,
      sha: "f20",
      day: "2026-12-02",
      title: "Fix a (#20)",
      bump: false,
      follows: [{ pr: 10, sha: "s10", lines: 8, planned: false }],
    },
    {
      pr: 21,
      sha: "f21",
      day: "2026-12-03",
      title: "Fix b (#21)",
      bump: false,
      follows: [{ pr: 11, sha: "s11", lines: 6, planned: false }],
    },
    {
      pr: 22,
      sha: "f22",
      day: "2026-12-03",
      title: "Stage 2 (#22)",
      bump: false,
      follows: [{ pr: 10, sha: "s10", lines: 9, planned: true }],
    },
    {
      pr: 23,
      sha: "f23",
      day: "2026-12-03",
      title: "Bump x",
      bump: true,
      follows: [],
    },
  ],
};

const ledgerRows = [
  {
    kind: "light",
    ref: "fix/a",
    clusters: [
      {
        name: "Expiry check skips the last day",
        file: "apps/cli/src/expiry.ts",
        severity: "major",
        verification: "confirmed",
      },
      { name: "Wording nit", file: "", severity: "nit" },
    ],
  },
  {
    kind: "security-reviewer",
    ref: "fix/a",
    findings: [
      {
        name: "Token logged on failure",
        file: "/workspace/.claude/worktrees/agent-x/apps/cli/src/log.ts",
        severity: "major",
      },
    ],
  },
  "{ not json",
];

function setup() {
  const ledgers = newDir();
  writeLedger(ledgers, "fix/a", ledgerRows);
  const itemsOf = (branch) => ledgerItems(ledgers, branch);
  const input = prepareInput({
    followups,
    heads: new Map([
      [10, "fix/a"],
      [11, "no-review"],
    ]),
    itemsOf,
    changedFiles: (sha) =>
      ({
        f20: ["apps/cli/src/expiry.ts", "apps/cli/src/log.ts"],
        f21: ["apps/web/src/b.ts"],
      })[sha],
  });
  return { ledgers, itemsOf, input };
}

describe("ledgerFileName", () => {
  it("keys a branch as review-round.md keys it", () => {
    expect(ledgerFileName("release/v0.9.0")).toBe("release_v0.9.0.jsonl");
    expect(ledgerFileName("..a b//c")).toBe("a_b__c.jsonl");
  });
});

describe("ledgerItems", () => {
  it("lists each row's clusters and findings once, skipping a malformed line", () => {
    const dir = newDir();
    writeLedger(dir, "fix/a", [...ledgerRows, ledgerRows[0]]);
    expect(ledgerItems(dir, "fix/a")).toEqual([
      {
        name: "Expiry check skips the last day",
        file: "apps/cli/src/expiry.ts",
        severity: "major",
      },
      { name: "Wording nit", file: "", severity: "nit" },
      {
        name: "Token logged on failure",
        file: "/workspace/.claude/worktrees/agent-x/apps/cli/src/log.ts",
        severity: "major",
      },
    ]);
  });

  it("is null for a branch with no ledger or none but malformed lines", () => {
    const dir = newDir();
    writeLedger(dir, "broken", ["{ not json"]);
    expect(ledgerItems(dir, "absent")).toBeNull();
    expect(ledgerItems(dir, "broken")).toBeNull();
  });
});

describe("prepareInput", () => {
  it("lists each unplanned follow-up with its sources' ledger items, or the reason a source has none", () => {
    const { input } = setup();
    expect(input.followups.map((f) => f.pr)).toEqual([20, 21]);
    const [a, b] = input.followups;
    expect(a).toMatchObject({
      sha: "f20",
      day: "2026-12-02",
      changedFiles: ["apps/cli/src/expiry.ts", "apps/cli/src/log.ts"],
    });
    expect(a.sources).toHaveLength(1);
    expect(a.sources[0]).toMatchObject({
      pr: 10,
      sha: "s10",
      title: "Add a (#10)",
      branch: "fix/a",
      ledger: true,
    });
    expect(a.sources[0].items).toHaveLength(3);
    expect(b.sources[0]).toEqual({
      pr: 11,
      sha: "s11",
      title: "Add b (#11)",
      branch: "no-review",
      ledger: false,
      note: "no review ledger for no-review",
      items: [],
    });
  });

  it("says so when the PR file names no head branch for a source", () => {
    const { itemsOf } = setup();
    const input = prepareInput({
      followups,
      heads: new Map(),
      itemsOf,
      changedFiles: () => [],
    });
    expect(input.followups[0].sources[0]).toMatchObject({
      branch: null,
      ledger: false,
      note: "the PR file names no head branch for this PR",
    });
  });
});

describe("joinLabels", () => {
  const label = (pr, l, raisedBy = null) => ({
    pr,
    label: l,
    reason: "a one-line reason",
    raisedBy,
  });

  it("records a defect a round raised when the named item is in the source's ledger on a file the follow-up changed", () => {
    const { input, itemsOf } = setup();
    for (const name of [
      "Expiry check skips the last day",
      "Token logged on failure",
    ]) {
      const out = joinLabels(
        input,
        [label(20, "defect", name), label(21, "continuation")],
        itemsOf,
      );
      expect(out.followups[0]).toEqual({
        pr: 20,
        day: "2026-12-02",
        sources: [10],
        label: "defect",
        reason: "a one-line reason",
        raisedBy: name,
        raised: RAISED,
      });
    }
  });

  it("records a defect no round raised: raisedBy null, a name no ledger item has, or an item on a file the follow-up did not change", () => {
    const { input, itemsOf } = setup();
    const join = (raisedBy) =>
      joinLabels(
        input,
        [label(20, "defect", raisedBy), label(21, "continuation")],
        itemsOf,
      ).followups[0];
    expect(join(null)).toMatchObject({ raised: NOT_RAISED, raisedBy: null });
    expect(join(null)).not.toHaveProperty("check");
    expect(join("A cluster the labeler made up")).toMatchObject({
      raised: NOT_RAISED,
      check: "no item named so in the ledger of fix/a",
    });
    expect(join("Wording nit")).toMatchObject({
      raised: NOT_RAISED,
      check: "the item names no file, which the follow-up did not change",
    });
  });

  it("records a defect whose source PR has no ledger as no ledger, whatever it names", () => {
    const { input, itemsOf } = setup();
    const out = joinLabels(
      input,
      [
        label(20, "continuation", "Wording nit"),
        label(21, "defect", "Expiry check skips the last day"),
      ],
      itemsOf,
    );
    expect(out.followups[1]).toMatchObject({ pr: 21, raised: NO_LEDGER });
    expect(out.followups[0]).toMatchObject({
      label: "continuation",
      raisedBy: null,
      raised: null,
    });
  });

  it("refuses labels that do not match the input, naming each problem", () => {
    const { input, itemsOf } = setup();
    expect(
      labelProblems(input, [
        label(20, "bug"),
        { pr: 20, label: "defect", reason: " ", raisedBy: 3 },
        label(99, "defect"),
      ]),
    ).toEqual([
      'PR 20: label "bug" is not defect or continuation',
      "PR 20: no reason",
      "PR 20: raisedBy is neither a cluster name nor null",
      "a label for PR 99, which the input does not list",
      "PR 20: 2 labels, expected 1",
      "PR 21: 0 labels, expected 1",
    ]);
    expect(labelProblems(input, {})).toEqual([
      "the labels file is not a JSON array",
    ]);
    expect(() => joinLabels(input, [label(20, "defect")], itemsOf)).toThrow(
      /PR 21: 0 labels, expected 1/,
    );
  });
});

describe("command line", () => {
  it("joins the labels file in --dir to the ledgers and writes escapes.json", () => {
    const { ledgers, input } = setup();
    const dir = newDir();
    fs.writeFileSync(
      path.join(dir, "escape-input.json"),
      JSON.stringify(input),
    );
    fs.writeFileSync(
      path.join(dir, "escape-labels.json"),
      JSON.stringify([
        {
          pr: 20,
          label: "defect",
          reason: "fixes the expiry check",
          raisedBy: "Expiry check skips the last day",
        },
        { pr: 21, label: "defect", reason: "fixes b", raisedBy: null },
      ]),
    );
    const run = spawnSync(
      process.execPath,
      [SCRIPT, "join", "--dir", dir, "--ledgers", ledgers],
      { encoding: "utf8" },
    );
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(
      "2 follow-ups, 2 defects: 1 raised, 0 not raised, 1 no ledger",
    );
    const written = JSON.parse(
      fs.readFileSync(path.join(dir, "escapes.json"), "utf8"),
    );
    expect(written.followups.map((f) => f.raised)).toEqual([RAISED, NO_LEDGER]);
  });

  it("refuses a PR file that names no head branch, and writes nothing", () => {
    const dir = newDir();
    const prs = path.join(dir, "prs.json");
    fs.writeFileSync(prs, JSON.stringify([{ number: 20, body: "" }]));
    const run = spawnSync(
      process.execPath,
      [SCRIPT, "prepare", "--dir", dir, "--prs", prs],
      { encoding: "utf8" },
    );
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("names no head branch for any PR");
    expect(fs.existsSync(path.join(dir, "escape-input.json"))).toBe(false);
  });

  it("takes prepare or join first, and prepare needs the PR file", () => {
    expect(parseArgs(["--dir", "d"]).ok).toBe(false);
    expect(parseArgs(["prepare", "--dir", "d"])).toEqual({
      ok: false,
      message: "--prs is required",
    });
    expect(parseArgs(["join", "--dir", "d", "--prs", "p"]).ok).toBe(false);
    expect(parseArgs(["join", "--dir", "d"]).options).toMatchObject({
      command: "join",
      dir: "d",
      ledgers: null,
    });
  });
});

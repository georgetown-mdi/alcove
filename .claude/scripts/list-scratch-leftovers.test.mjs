import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runBoardScript, STUB_FIRST_ID } from "./lib/stubbedBoardRun.mjs";
import {
  awaitsResult,
  citations,
  judgeEntries,
  recentSince,
  scratchEntries,
} from "./list-scratch-leftovers.mjs";

const NOW = Date.parse("2026-06-30T12:00:00Z");
const OLD = Date.parse("2026-01-02T00:00:00Z");

/** The entry at `path` holding `files`, `{ <path inside>: <modified> }`. */
const entry = (path, files = { "": OLD }) => ({
  path,
  error: null,
  files: Object.entries(files).map(([inside, modified]) => ({
    path: inside,
    bytes: 1024,
    modified,
  })),
});

/** The reason for each entry, by path. */
function reasons(entries, { texts = {}, sources = [], ignore = [] } = {}) {
  const judged = judgeEntries(entries, {
    now: NOW,
    outside: [citations(sources)],
    productNames: new Set(["alcove-config.yaml"]),
    readKept: (path) => texts[path] ?? "",
    ignored: (name) => ignore.includes(name),
  });
  return Object.fromEntries(judged.map(({ path, reason }) => [path, reason]));
}

const board = (text) => ({ name: "9/100000000", text });

describe("judgeEntries", () => {
  it("lists an old entry nothing cites, and keeps the named ones", () => {
    const kept = [
      "review-rounds",
      "tools",
      "core-packages-tools",
      "review-days",
      "audit-days",
      "repo-review-2026-01",
      "docket-2026-01-02",
      "owner-rulings-2026-01-02",
      "retro-review-2026-01-23",
      "retro-review-2026-01-09",
    ];
    const listed = ["old-notes.md", "tools-old", "retro-review-2026-01-02"];
    const found = reasons([...kept, ...listed].map((path) => entry(path)));
    for (const path of kept) expect(found[path], path).not.toBeNull();
    for (const path of listed) expect(found[path], path).toBeNull();
  });

  it("keeps what changed or is dated in the last 14 days, and what it could not read", () => {
    const found = reasons([
      entry("work", { "a.txt": OLD, "deep/b.txt": NOW - 1000 }),
      entry("notes-2026-06-20.md"),
      entry("notes-2026-06-01.md"),
      { path: "locked", files: [], error: "EACCES" },
    ]);
    expect(found).toEqual({
      work: "changed recently",
      "notes-2026-06-20.md": "dated recently",
      "notes-2026-06-01.md": null,
      locked: "could not be read: EACCES",
    });
  });

  it.each([
    ["its path", "see scratch/relay-notes.md."],
    ["its bare filename", "Measured in `relay-notes.md`, step 2"],
    ["its name without the extension", "the relay-notes measurement"],
    ["a glob", "scratch/relay-*.md"],
  ])("keeps a file cited by %s", (_form, text) => {
    expect(
      reasons([entry("relay-notes.md")], { sources: [board(text)] }),
    ).toEqual({ "relay-notes.md": "cited by 9/100000000" });
  });

  it("keeps a folder whole when a file inside it is cited by path or bare filename", () => {
    const survey = entry("survey", { "deep/shard-07.md": OLD, "x.md": OLD });
    for (const text of ["scratch/survey/deep/shard-07.md", "shard-07.md"])
      expect(
        reasons([survey], { sources: [board(text)] }).survey,
        text,
      ).toContain("cited by 9/100000000");
  });

  it("does not take a longer name, a common word, a product file or a shared name as a citation", () => {
    const found = reasons(
      [
        entry("relay-notes.md"),
        entry("demo"),
        entry("run-a", { "alcove-config.yaml": OLD, "run-1.log": OLD }),
        entry("run-b", { "run-1.log": OLD }),
      ],
      {
        sources: [
          board("old-relay-notes.md, the demo, alcove-config.yaml, run-1.log"),
        ],
      },
    );
    expect(Object.values(found)).toEqual([null, null, null, null]);
  });

  it("takes no glob in a tracked file, or over every session's records, as a citation", () => {
    const records = [
      "continuation-2026-01-02.md",
      "session-log-2026-01-02.md",
      "pending-2026-01-02.md",
      "handoffs/2026-01-02-x.result.md",
    ];
    const found = reasons(
      records.map((path) => entry(path)),
      {
        sources: [
          { name: "a.md", text: "scratch/handoffs/2026-*", template: true },
          board(
            "scratch/continuation-*.md scratch/session-log-*.md scratch/pending-*.md",
          ),
        ],
      },
    );
    expect(Object.values(found)).toEqual([null, null, null, null]);
  });

  it("follows citations from kept files one step, and leaves out an ignored source", () => {
    const entries = [
      entry("first.md"),
      entry("second.md"),
      entry("third.md"),
      entry("tools", { "run.mjs": OLD }),
      entry("input-data"),
    ];
    const options = {
      texts: {
        "first.md": "second.md",
        "second.md": "third.md",
        "tools/run.mjs": 'read("scratch/input-data")',
      },
      sources: [board("scratch/first.md")],
    };
    expect(reasons(entries, options)).toMatchObject({
      "second.md": "cited by scratch/first.md",
      "third.md": null,
      "input-data": "cited by scratch/tools/run.mjs",
    });
    expect(
      reasons(entries, { ...options, ignore: ["scratch/first.md"] }),
    ).toMatchObject({ "first.md": expect.any(String), "second.md": null });
  });

  it("keeps an entry whose own name holds measurement, in any case", () => {
    const named = [
      "relay-Measurement-notes.md",
      "panels/stem-z.measurements.md",
      "measurements-run",
    ];
    const found = reasons([
      ...named.map((path) => entry(path)),
      entry("run-data", { "measurement.csv": OLD }),
    ]);
    for (const path of named)
      expect(found[path], path).toBe('its name holds "measurement"');
    expect(found["run-data"]).toBeNull();
  });

  it("keeps a file one level down that shares its stem with a cited sibling", () => {
    const found = reasons(
      [
        entry("panels/stem-a.json"),
        entry("panels/stem-a.notes.md"),
        entry("panels/stem-a-two.notes.md"),
        entry("reviews/stem-a.notes.md"),
        entry("stem-b.json"),
        entry("stem-b.notes.md"),
      ],
      {
        sources: [board("scratch/panels/stem-a.json scratch/stem-b.json")],
      },
    );
    expect(found).toEqual({
      "panels/stem-a.json": "cited by 9/100000000",
      "panels/stem-a.notes.md": "beside stem-a.json, which is cited",
      "panels/stem-a-two.notes.md": null,
      "reviews/stem-a.notes.md": null,
      "stem-b.json": "cited by 9/100000000",
      "stem-b.notes.md": null,
    });
  });

  it("does not read a kept .txt cleanup list as a source", () => {
    const list = "cleanup-list-2026-06-29.txt";
    const found = reasons([entry(list), entry("old-run-7.md")], {
      texts: { [list]: "/workspace/scratch/old-run-7.md" },
    });
    expect(found).toEqual({
      [list]: "dated recently",
      "old-run-7.md": null,
    });
  });
});

describe("recentSince", () => {
  const day = (iso) => Date.parse(`${iso}T00:00:00Z`);
  const briefs = (...stamps) =>
    stamps.map((stamp) => entry(`continuation-${stamp}.md`));

  it("reaches back to the previous session when that is over 14 days ago", () => {
    expect(
      recentSince(briefs("2026-06-30", "2026-05-01", "2026-04-01"), NOW),
    ).toBe(day("2026-05-01"));
  });

  it("is 14 days ago otherwise", () => {
    const bound = NOW - 14 * 24 * 60 * 60 * 1000;
    expect(recentSince(briefs("2026-06-30", "2026-06-30b"), NOW)).toBe(bound);
    expect(recentSince(briefs("2026-04-01"), NOW)).toBe(bound);
  });
});

describe("awaitsResult", () => {
  it.each([
    ["handoffs/x.md", ["handoffs/x-artifacts"], true],
    ["handoffs/x.md", ["handoffs/x-b.result.md"], true],
    ["handoffs/x.md", ["handoffs/x.result.md"], false],
    ["handoffs/x.md", ["handoffs/x.result-run1.md"], false],
    ["handoffs/x-vm.md", ["handoffs/x.result.md"], false],
    ["handoffs/x.draft.md", [], true],
    ["handoffs/x-ask.md", ["handoffs/x-result.md"], false],
    ["handoffs/x-ask.md", ["handoffs/x-ask.result.md"], false],
    ["handoffs/x.result.md", [], false],
    ["handoffs/x-upload-results-check.md", [], true],
    ["handoffs/x-upload.md", ["handoffs/x-upload-results-check.md"], true],
    ["handoffs/x.md", ["handoffs/x-results"], true],
    ["handoffs/x-artifacts", [], false],
    ["briefs/x.md", [], false],
  ])("%s beside %j: %s", (path, others, expected) => {
    expect(awaitsResult(path, [path, ...others])).toBe(expected);
  });
});

// Made per run: this file is tracked, so a name written in it is a cited one.
const [OLD_RUN, CITED_RUN, AUDITED, LEFT] = Array.from({ length: 4 }, () =>
  randomUUID(),
);

// Each run reads every tracked file of the checkout, several seconds of work.
describe("list-scratch-leftovers.mjs", { timeout: 60_000 }, () => {
  let dir;
  let scratch;
  let research;
  const put = (path, text = "x") => {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, text);
    utimesSync(full, new Date(OLD), new Date(OLD));
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "scratch-leftovers-"));
    scratch = join(dir, "scratch");
    research = join(dir, "research");
    put(`scratch/handoffs/${OLD_RUN}.result.md`);
    put(`scratch/handoffs/${CITED_RUN}.result.md`);
    put(`scratch/${AUDITED}.csv`);
    put(`scratch/${LEFT}/inner.txt`);
    put("research/INDEX.md", "nothing");
    put("research/audits/shards/one.md", `from ${AUDITED}.csv`);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const bodies = { [`10/${STUB_FIRST_ID}`]: `${CITED_RUN}.result.md` };
  const list = (args = [scratch, research], options = {}) =>
    runBoardScript("list-scratch-leftovers.mjs", args, { bodies, ...options });

  it("prints literal paths with sizes, judges handoffs/ one level down, and writes nothing", async () => {
    const run = await list();
    expect(run.stderr).toBe("");
    expect(run.code).toBe(0);
    const [left, kept] = run.stdout.split("\nKept: ");
    expect(left).toContain("Not covered by the keep rule: 2 entries");
    expect(left).toMatch(/^\d+\.\d\d MB {2}\//m);
    expect(left).toContain(`${scratch}/${LEFT}\n`);
    expect(left).toContain(`${scratch}/handoffs/${OLD_RUN}.result.md\n`);
    expect(kept).toContain(
      `${scratch}/handoffs/${CITED_RUN}.result.md  (cited by 10/${STUB_FIRST_ID})`,
    );
    expect(kept).toContain(
      `${scratch}/${AUDITED}.csv  (cited by research/audits/shards/one.md)`,
    );
    expect(existsSync(join(scratch, `${LEFT}/inner.txt`))).toBe(true);
    expect(scratchEntries(scratch)).toHaveLength(4);
    expect(readFileSync(join(research, "INDEX.md"), "utf8")).toBe("nothing");
  });

  it("leaves out an ignored source, by item or by folder", async () => {
    const run = await list([
      scratch,
      research,
      "--ignore",
      `10/${STUB_FIRST_ID}`,
      "--ignore",
      "research/audits",
    ]);
    expect(run.stdout).toContain("Not covered by the keep rule: 4 entries");
  });

  it("lists nothing when a board or the research folder cannot be read", async () => {
    const short = await list(undefined, { listing: "short" });
    const noResearch = await list([scratch, join(dir, "missing")]);
    for (const run of [short, noResearch]) {
      expect(run.code).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain("Nothing listed: ");
    }
  });

  it("exits 2 on a usage error", async () => {
    for (const args of [[scratch], [scratch, research, "--delete"]]) {
      const run = await list(args);
      expect(run.code).toBe(2);
      expect(run.stderr).toMatch(/^Usage:/);
    }
  });
});

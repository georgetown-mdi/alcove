import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import { implementedItems } from "../lib/implementsLine.mjs";
import {
  acceptanceCriteria,
  formatLandings,
  itemRefs,
  landings,
  parseArgs,
  readItems,
} from "./landings.mjs";
import { tempDir } from "./transcriptFixtures.mjs";

const SCRIPT = fileURLToPath(new URL("./landings.mjs", import.meta.url));

const dirs = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const link = (board, id) =>
  `[${id}](https://github.com/orgs/example/projects/${board}/views/1?pane=issue&itemId=${id})`;

const BOARD = {
  "10/100001": {
    title: "Delivered by its line",
    fields: { Status: "Done" },
    body: [
      "Delivered by: #2101 (2026-01-10)",
      "",
      "## Acceptance criteria",
      "",
      "- First.",
      "- Second,",
      "  continued.",
      "",
      "## Notes",
      "",
      "- Not a criterion.",
    ].join("\n"),
  },
  "9/100002": {
    title: "Found through a PR body",
    fields: { Status: "Done" },
    body: "## Acceptance criteria\n\n- [ ] Only one.\n",
  },
  "10/100003": {
    title: "No PR",
    fields: { Status: "Todo" },
    body: "No criteria heading here.",
  },
};

const PRS = [
  {
    number: 2101,
    title: "Deliver the first",
    state: "MERGED",
    mergedAt: "2026-01-10T12:00:00Z",
    body: `Implements ${link(10, 100001)}.`,
  },
  {
    number: 2102,
    title: "Deliver part of the second",
    state: "MERGED",
    mergedAt: "2026-01-11T12:00:00Z",
    body: `Part of ${link(9, 100002)}.`,
  },
  {
    number: 2103,
    title: "Still open",
    state: "OPEN",
    mergedAt: null,
    body: `Implements ${link(10, 100003)}.`,
  },
];

const REFS = ["10/100001", "9/100002", "10/100003", "10/100004"];

describe("landings", () => {
  const out = landings(REFS, new Map(Object.entries(BOARD)), PRS);
  const byRef = Object.fromEntries(out.items.map((r) => [r.ref, r]));

  it("takes an item's delivering PR from its Delivered by: line", () => {
    expect(byRef["10/100001"]).toMatchObject({
      status: "Done",
      prs: [
        {
          number: 2101,
          title: "Deliver the first",
          mergedAt: "2026-01-10T12:00:00Z",
        },
      ],
      from: "delivered-by",
      criteria: ["First.", "Second, continued."],
    });
  });

  it("finds an item with no Delivered by: line through a merged PR's Part of line", () => {
    expect(byRef["9/100002"]).toMatchObject({
      prs: [{ number: 2102, from: "part-of" }],
      from: "part-of",
      criteria: ["Only one."],
    });
  });

  it("keeps each PR's verb when one item has an Implements PR and a Part of PR", () => {
    const both = landings(
      ["9/100002"],
      new Map([["9/100002", BOARD["9/100002"]]]),
      [
        ...PRS,
        {
          number: 2105,
          title: "Close the second",
          state: "MERGED",
          mergedAt: "2026-01-12T12:00:00Z",
          body: `Implements ${link(9, 100002)}.`,
        },
      ],
    );
    expect(both.items[0]).toMatchObject({
      prs: [
        { number: 2102, from: "part-of" },
        { number: 2105, from: "pr-body" },
      ],
      from: "pr-body",
    });
    expect(formatLandings(both)).toContain("#2102 (part-of) #2105 (pr-body)");
  });

  it("gives an item no PR when only an unmerged PR names it, and says when it has no criteria heading", () => {
    expect(byRef["10/100003"]).toMatchObject({
      status: "Todo",
      prs: [],
      from: null,
      criteria: null,
    });
  });

  it("marks an item the board does not return, and counts the list", () => {
    expect(byRef["10/100004"].status).toBe("not on the board");
    expect(out.counts).toEqual({
      items: 4,
      byStatus: { Done: 2, Todo: 1, "not on the board": 1 },
      byPrSource: { "delivered-by": 1, "part-of": 1, "no PR": 2 },
      criteria: 3,
      noCriteriaHeading: 2,
    });
  });

  it("reads Part of lines only when asked, so the review-day reader keeps Implements alone", () => {
    const body = `Part of ${link(9, 100002)}.`;
    expect(implementedItems(body)).toEqual([]);
    expect(implementedItems(body, { partOf: true })).toEqual(["9/100002"]);
  });
});

describe("parsing", () => {
  it("names each board item once, in order", () => {
    expect(
      itemRefs(
        "draft a -> 10/100001\ndraft b -> 9/100002\n10/100003 and 10/100001\n2026-01-10 projects/10/views",
      ),
    ).toEqual(["10/100001", "9/100002", "10/100003"]);
  });

  it("reads numbered criteria and stops at the next heading", () => {
    expect(
      acceptanceCriteria(
        "## Acceptance criteria\n1. One.\n2) Two.\n### Sub\n- Not.",
      ),
    ).toEqual(["One.", "Two."]);
  });

  it("reads the items per board through fetch-issues.mjs", () => {
    const calls = [];
    const run = (_node, args) => {
      calls.push(args.slice(1));
      const board = args[2];
      return JSON.stringify(
        args
          .slice(3)
          .map((id) =>
            id === "100004"
              ? { id: Number(id), type: "missing" }
              : { id: Number(id), title: `t${id}`, body: "", fields: {} },
          ),
      );
    };
    const items = readItems(REFS, run);
    expect(calls).toEqual([
      ["--json", "10", "100001", "100003", "100004"],
      ["--json", "9", "100002"],
    ]);
    expect([...items.keys()]).toEqual(["10/100001", "10/100003", "9/100002"]);
  });

  it("requires --items", () => {
    expect(parseArgs(["--prs", "p", "--out", "o"]).message).toMatch(
      /--items is required/,
    );
  });
});

describe("command line", () => {
  it("writes the landings from a saved board", () => {
    const d = tempDir();
    dirs.push(d);
    const write = (name, value) => {
      const f = path.join(d, name);
      fs.writeFileSync(
        f,
        typeof value === "string" ? value : JSON.stringify(value),
      );
      return f;
    };
    const res = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--items",
        write("filed.md", "a -> 10/100001\nb -> 9/100002\n"),
        "--items",
        write("retro.txt", "10/100003\n"),
        "--prs",
        write("prs.json", PRS),
        "--board",
        write("board.json", BOARD),
        "--out",
        path.join(d, "landings.json"),
      ],
      { encoding: "utf8" },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/^3 items; status \{"Done":2,"Todo":1\}/);
    const out = JSON.parse(fs.readFileSync(path.join(d, "landings.json")));
    expect(out.items.map((r) => r.ref)).toEqual([
      "10/100001",
      "9/100002",
      "10/100003",
    ]);
  });
});

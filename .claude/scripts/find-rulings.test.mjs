import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  capList,
  citedItemIds,
  citedRulings,
  excerpt,
  flatEntry,
  hitRank,
  holdsAllWords,
  itemEntry,
  OUTPUT_LIMIT,
  parseArgs,
  renderDefault,
  renderSection,
  rulingEntries,
  rulingLines,
  rulingMarkerIndex,
  SECTION_NAMES,
} from "./find-rulings.mjs";

describe("holdsAllWords", () => {
  it("matches every word case-insensitively, a suffix included", () => {
    expect(
      holdsAllWords("Polling Intervals default to five seconds.", [
        "poll",
        "interval",
      ]),
    ).toBe(true);
  });

  it("refuses when one word is missing", () => {
    expect(holdsAllWords("a poll timer", ["poll", "interval"])).toBe(false);
  });

  it("does not match a word that only ends another word", () => {
    expect(holdsAllWords("consent to the poll", ["poll", "sent"])).toBe(false);
  });

  it("treats regex characters in a word literally", () => {
    expect(holdsAllWords("pass --log-level debug", ["--log-level"])).toBe(true);
    expect(holdsAllWords("a.b", ["a*b"])).toBe(false);
  });

  it("matches nothing for no words or no text", () => {
    expect(holdsAllWords("anything", [])).toBe(false);
    expect(holdsAllWords(null, ["x"])).toBe(false);
  });
});

describe("rulingMarkerIndex", () => {
  it.each([
    "## Ruling (2026-01-05)",
    "Ruled 2026-01-05; see Ruling.",
    "The owner decided both questions.",
    "The placement question is settled.",
    "Decision 3 is ratified.",
    "Keep it. Not to be re-raised.",
    "Owner, 2026-01-05, verbatim:",
    'the owner said "keep five seconds"',
    "the owner said “keep five seconds”",
  ])("finds a marker in %j", (line) => {
    expect(rulingMarkerIndex(line)).toBeGreaterThanOrEqual(0);
  });

  it.each([
    "The owner's preference is unknown.",
    "An owner reviews the board.",
    "Overrule nothing; the rules stand.",
    "Undecided.",
  ])("finds none in %j", (line) => {
    expect(rulingMarkerIndex(line)).toBe(-1);
  });

  it("returns the earliest marker's position", () => {
    expect(rulingMarkerIndex("x settled, then ruled")).toBe(2);
  });
});

describe("excerpt", () => {
  it("keeps a short line whole, trimmed", () => {
    expect(excerpt("   a ruling  ", 3)).toBe("a ruling");
  });

  it("windows a long line around the index", () => {
    const line = `${"a".repeat(500)} ruling ${"b".repeat(500)}`;
    const out = excerpt(line, 501);
    expect(out).toContain("ruling");
    expect(out.startsWith("...")).toBe(true);
    expect(out.endsWith("...")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(246);
  });
});

describe("rulingLines", () => {
  it("returns only the marker lines", () => {
    const body = [
      "## Summary",
      "Poll every five seconds.",
      "## Ruling (2026-01-05)",
      "Keep five seconds. Not to be re-raised.",
    ].join("\n");
    expect(rulingLines(body)).toEqual([
      "## Ruling (2026-01-05)",
      "Keep five seconds. Not to be re-raised.",
    ]);
  });

  it("brings a marker heading's section and a colon line's next line", () => {
    const body = [
      "## Ruling (2026-01-05)",
      "",
      "Keep the five second wait between checks. Not to be",
      "re-raised.",
      "## Notes",
      "Unrelated.",
      "Owner, 2026-01-05, verbatim:",
      "",
      '"Any wait under two seconds is refused."',
      "Trailing line.",
    ].join("\n");
    expect(rulingLines(body)).toEqual([
      "## Ruling (2026-01-05)",
      "Keep the five second wait between checks. Not to be",
      "re-raised.",
      "Owner, 2026-01-05, verbatim:",
      '"Any wait under two seconds is refused."',
    ]);
  });

  it("caps a section and keeps scanning past it", () => {
    const body = [
      "## Ruling",
      ...Array.from({ length: 12 }, (_, n) => `line ${n}`),
      "later: settled",
    ].join("\n");
    const out = rulingLines(body);
    expect(out).toHaveLength(10);
    expect(out.at(-1)).toBe("later: settled");
  });

  it("returns none for a missing body", () => {
    expect(rulingLines(null)).toEqual([]);
  });
});

describe("cited rulings", () => {
  const item = (id, title, lines) => ({
    board: 9,
    id,
    status: "Done",
    title,
    lines,
  });

  it("reads item ids, not PR numbers, from ruling lines", () => {
    expect(
      citedItemIds(["agrees with the ruling on 9/100000002 (PR #1234)"]),
    ).toEqual(new Set([100000002]));
  });

  it("adds a cited item holding a ruling, once, naming every citer", () => {
    const earlier = item(100000002, "Earlier", ["## Ruling (2026-01-05)"]);
    const hits = [
      item(100000003, "Later", ["the 2026-01-05 ruling on 9/100000002"]),
      item(100000004, "Other", ["the ruling on 100000002 set the remedy"]),
    ];
    const noRuling = item(111111111, "Plain", []);
    const cited = citedRulings(hits, [...hits, earlier, noRuling]);
    expect(cited.map((entry) => entry.id)).toEqual([100000002]);
    expect(cited[0].citedBy).toEqual(["9/100000003", "9/100000004"]);
  });

  it("skips a cited item that is already a hit or holds no ruling", () => {
    const hits = [
      item(1, "A", ["ruled on 222222222 and 333333333"]),
      item(333333333, "Also a hit", ["## Ruling"]),
    ];
    const items = [...hits, item(222222222, "Plain", [])];
    expect(citedRulings(hits, items)).toEqual([]);
  });
});

describe("hitRank", () => {
  const words = ["poll", "interval"];
  it("puts a title holding every word above a ruling line", () => {
    const titled = { title: "Set the poll interval", lines: [] };
    const ruled = { title: "Other", lines: ["ruling: poll stays"] };
    const plain = { title: "Other", lines: ["settled"] };
    expect(hitRank(titled, words)).toBeGreaterThan(hitRank(ruled, words));
    expect(hitRank(ruled, words)).toBeGreaterThan(hitRank(plain, words));
    expect(hitRank(plain, words)).toBeGreaterThan(
      hitRank({ title: "Other", lines: [] }, words),
    );
  });
});

describe("capList", () => {
  it("keeps the first entries and counts the rest", () => {
    expect(capList([1, 2, 3, 4, 5], 3)).toEqual({ shown: [1, 2, 3], more: 2 });
  });

  it("cuts nothing at or under the limit", () => {
    expect(capList([1, 2, 3], 3)).toEqual({ shown: [1, 2, 3], more: 0 });
    expect(capList([], 3)).toEqual({ shown: [], more: 0 });
  });
});

describe("owner-quoted lines", () => {
  it("flags the owner's words and what a marker line brings in", () => {
    const body = [
      "## Ruling (owner, 2026-10-13)",
      'Verbatim: "OK, use count per paragraph."',
      "The freeze wins; the sweep continues.",
      "Owner, 2026-01-05, verbatim:",
      "",
      '"Any wait under two seconds is refused."',
      'The owner said "keep five seconds"',
      "## Notes",
      "Settled in review; owner-only mode stays.",
      'A file "owner-only" is written 0600 (ruled 2026-01-05).',
    ].join("\n");
    expect(rulingEntries(body).map(({ text, owner }) => [text, owner])).toEqual(
      [
        ["## Ruling (owner, 2026-10-13)", false],
        ['Verbatim: "OK, use count per paragraph."', true],
        ["The freeze wins; the sweep continues.", false],
        ["Owner, 2026-01-05, verbatim:", true],
        ['"Any wait under two seconds is refused."', true],
        ['The owner said "keep five seconds"', true],
        ["Settled in review; owner-only mode stays.", false],
        ['A file "owner-only" is written 0600 (ruled 2026-01-05).', false],
      ],
    );
  });

  it("groups a marker line with the lines it brings in", () => {
    const body = [
      "## Ruling",
      "one",
      "two",
      "## Notes",
      "settled",
      "Owner, 2026-01-05, verbatim:",
      "",
      '"x"',
    ];
    const groups = rulingEntries(body.join("\n")).map((entry) => entry.group);
    expect(groups).toEqual([0, 0, 0, 1, 2, 2]);
  });

  it("protects an owner line only when its group holds every search word", () => {
    const body = [
      'Owner, 2026-01-05: "keep the poll interval."',
      'Owner, 2026-01-06: "Option A, poll."',
      "Owner, 2026-01-07, verbatim:",
      "",
      '"the interval stays."',
    ].join("\n");
    const entry = itemEntry(
      {
        board: 9,
        id: 100000001,
        status: "Done",
        title: "T",
        ruling: rulingEntries(body),
      },
      ["poll", "interval"],
    );
    expect(entry.lines.map((line) => line.owner)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });
});

describe("itemEntry on a cited item", () => {
  it("protects every owner line when words is null", () => {
    const entry = itemEntry(
      {
        board: 9,
        id: 100000002,
        status: "Done",
        title: "T",
        ruling: rulingEntries('Owner, 2026-01-05: "Option A."'),
      },
      null,
      " (cited by 9/100000001)",
    );
    expect(entry.lines.map((line) => line.owner)).toEqual([true]);
  });
});

describe("parseArgs", () => {
  it("separates the section name from the words", () => {
    expect(parseArgs(["poll", "--section", "docs", "interval"])).toEqual({
      words: ["poll", "interval"],
      section: "docs",
      error: null,
    });
    expect(parseArgs(["--section=commits", "poll"]).section).toBe("commits");
    expect(parseArgs(["poll"]).section).toBeNull();
  });

  it("names the valid sections for an unknown or missing one", () => {
    for (const argv of [
      ["--section", "nope", "poll"],
      ["poll", "--section"],
    ]) {
      const { error } = parseArgs(argv);
      for (const name of SECTION_NAMES) expect(error).toContain(name);
    }
  });

  it("refuses an empty word list", () => {
    expect(parseArgs([]).error).not.toBeNull();
    expect(parseArgs(["--section", "docs"]).error).not.toBeNull();
  });

  it("exits 2 listing the section names on the command line", () => {
    const script = fileURLToPath(
      new URL("./find-rulings.mjs", import.meta.url),
    );
    const run = spawnSync(
      process.execPath,
      [script, "--section", "nope", "poll"],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(2);
    for (const name of SECTION_NAMES) expect(run.stderr).toContain(name);
  });
});

describe("default output under the cap", () => {
  const words = ["poll", "interval"];
  const filler = (n, k) =>
    `Settled in review ${k} of the poll interval for item ${n}: ${"the wait between checks stays as the earlier ruling set it, ".repeat(3)}`;
  const boardItem = (n) => {
    const day = String((n % 28) + 1).padStart(2, "0");
    const body = [
      `## Ruling (owner, 2026-01-${day})`,
      `Verbatim: "Keep the poll interval for item ${n}."`,
      "Owner, 2026-01-05, verbatim:",
      "",
      `"Any poll interval under two seconds is refused, item ${n}."`,
      ...Array.from({ length: 5 }, (_, k) => filler(n, k)),
    ].join("\n");
    return {
      board: 9,
      id: 100000000 + n,
      status: "Done",
      title: `Set the poll interval, item ${n}`,
      ruling: rulingEntries(body),
    };
  };
  const makeSections = () => [
    {
      name: "board",
      title: "Board items",
      entries: Array.from({ length: 60 }, (_, n) =>
        itemEntry(boardItem(n), words),
      ),
    },
    {
      name: "cited",
      title: "Cited rulings",
      entries: Array.from({ length: 10 }, (_, n) =>
        itemEntry(boardItem(100 + n), words, " (cited by 9/100000001)"),
      ),
    },
    {
      name: "docs",
      title: "Documented behavior",
      entries: [
        ...Array.from({ length: 60 }, (_, n) =>
          flatEntry(`docs/a${n}.md:3: ${filler(n, 0)}`),
        ),
        flatEntry('docs/z.md:9: the owner said "keep the poll interval"', true),
      ],
    },
    {
      name: "commits",
      title: "Commits",
      entries: Array.from({ length: 10 }, (_, n) =>
        flatEntry(`abc${n} Set the poll interval ${n}`),
      ),
    },
    { name: "scratch", title: "Scratch records", entries: [] },
  ];
  const ownerTexts = (sections) =>
    sections.flatMap((section) =>
      section.entries.flatMap((entry) =>
        entry.lines.filter((line) => line.owner).map((line) => line.text),
      ),
    );

  it("uses a fixture whose uncut output passes the cap", () => {
    const uncut = makeSections()
      .map((section) => renderSection(section))
      .join("");
    expect(uncut.length).toBeGreaterThan(OUTPUT_LIMIT);
  });

  it("stays under the cap and prints every owner-quoted line", () => {
    const sections = makeSections();
    const out = renderDefault(sections, { notes: ["note: a note"] });
    expect(out.length).toBeLessThan(OUTPUT_LIMIT);
    const owned = ownerTexts(sections);
    expect(owned.length).toBeGreaterThan(100);
    for (const text of owned) expect(out).toContain(text);
    expect(out).toContain("note: a note");
  });

  it("states per-section matches and cuts on the first line", () => {
    const sections = makeSections();
    const out = renderDefault(sections);
    const [first] = out.split("\n");
    const counts = Object.fromEntries(
      [...first.matchAll(/(\w+) (\d+) match(?:es)?, (\d+) cut/g)].map(
        (match) => [match[1], { matches: +match[2], cut: +match[3] }],
      ),
    );
    expect(Object.keys(counts)).toEqual(
      sections.map((section) => section.name),
    );
    const blocks = out.split("\n== ").slice(1);
    for (const section of sections) {
      const candidates = section.entries
        .filter(
          (entry) =>
            entry.lines.length === 0 || entry.lines.some((line) => !line.owner),
        )
        .map((entry) => entry.header ?? entry.lines[0].text);
      const block = blocks.find((text) => text.startsWith(section.title));
      const printed = new Set((block ?? "").split("\n"));
      const shown = candidates.filter((label) => printed.has(label)).length;
      expect(counts[section.name].matches).toBe(section.entries.length);
      expect(counts[section.name].cut).toBe(candidates.length - shown);
      if (counts[section.name].cut > 0) {
        expect(first).toContain(`(--section ${section.name})`);
      }
    }
    expect(counts.board.cut).toBeGreaterThan(0);
    expect(counts.docs.cut).toBeGreaterThan(0);
  });

  it("holds the cap and counts the cut when owner-quoted lines alone pass it", () => {
    const sections = makeSections();
    const out = renderDefault(sections, { limit: 3000 });
    expect(out.length).toBeLessThanOrEqual(3000);
    const owned = ownerTexts(sections);
    const [first] = out.split("\n");
    const owner = /Owner-quoted lines: (\d+), (\d+) printed/.exec(first);
    expect(Number(owner[1])).toBe(owned.length);
    const shown = Number(owner[2]);
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(owned.length);
    const block = out.split("\n== ")[1];
    const printed = block
      .split("\n")
      .filter((line) => line.startsWith("    "))
      .map((line) => line.trim());
    expect(printed).toEqual(owned.slice(0, shown));
    expect(first).toContain("board 60 matches, 60 cut (--section board)");
    expect(first).toContain("docs 61 matches, 61 cut (--section docs)");
    expect(first).toContain("--section <name>");
  });

  it("prints a named section whole, with every line", () => {
    const sections = makeSections();
    for (const section of sections) {
      const out = renderSection(section);
      expect(out).not.toContain("more not shown");
      for (const entry of section.entries) {
        if (entry.header !== null) expect(out).toContain(entry.header);
        for (const line of entry.lines) expect(out).toContain(line.text);
      }
    }
    expect(renderSection(sections[4])).toContain("none");
  });
});

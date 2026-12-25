import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createGitFixtures } from "./lib/gitFixture.mjs";
import { runBoardScript } from "./lib/stubbedBoardRun.mjs";
import {
  boardListing,
  capList,
  citedItemIds,
  citedRulings,
  excerpt,
  flatEntry,
  hitRank,
  holdsAllWords,
  itemEntry,
  LISTING_REUSE_MS,
  OUTPUT_LIMIT,
  parseArgs,
  renderDefault,
  renderSection,
  reuseNote,
  rulingEntries,
  rulingLines,
  rulingMarkerIndex,
  SECTION_NAMES,
} from "./find-rulings.mjs";

const { makeTempDir, makeFixture, cleanup } = createGitFixtures();

afterEach(cleanup);

describe("a kept board listing", () => {
  const START = Date.parse("2026-01-05T14:00:00Z");

  /** `boardListing` over one directory, each fetch numbering its one item. */
  function listings() {
    const directory = makeTempDir("find-rulings-");
    let fetches = 0;
    const list = (now, options = {}) =>
      boardListing(9, {
        directory,
        now: () => now,
        fetchItems: async () => [{ id: (fetches += 1) }],
        ...options,
      });
    const file = join(directory, "find-rulings.board-9.json");
    return { directory, file, list, fetches: () => fetches };
  }

  it("is reused for less than 10 minutes, keeping the time it was read", async () => {
    const { list, fetches, directory } = listings();
    const first = { items: [{ id: 1 }], readAt: START };
    expect(await list(START)).toEqual({ ...first, reused: false });
    for (const later of [START, START + LISTING_REUSE_MS - 1]) {
      expect(await list(later)).toEqual({ ...first, reused: true });
    }
    expect(fetches()).toBe(1);
    expect(LISTING_REUSE_MS).toBe(600_000);
    expect(readdirSync(directory)).toEqual(["find-rulings.board-9.json"]);
  });

  it("is read again at 10 minutes, and the new one kept", async () => {
    const { list } = listings();
    await list(START);
    const expiry = START + LISTING_REUSE_MS;
    const second = { items: [{ id: 2 }], readAt: expiry };
    expect(await list(expiry)).toEqual({ ...second, reused: false });
    expect(await list(expiry + 1)).toEqual({ ...second, reused: true });
  });

  it("is dated from the start of the listing, not its end", async () => {
    const { list } = listings();
    let clock = START;
    await list(START, {
      now: () => clock,
      fetchItems: async () => {
        clock += 60_000;
        return [];
      },
    });
    expect((await list(clock)).readAt).toBe(START);
  });

  it("is not used once expired, even when the fresh listing fails", async () => {
    const { list } = listings();
    await list(START);
    const failing = {
      fetchItems: async () => {
        throw new Error("HTTP 502");
      },
    };
    await expect(list(START + LISTING_REUSE_MS, failing)).rejects.toThrow(
      "HTTP 502",
    );
  });

  it("is not used when dated ahead of the clock or not readable as a listing", async () => {
    const { list, file } = listings();
    await list(START);
    expect((await list(START - 1)).reused).toBe(false);
    for (const text of ["{", "null", '{"items": []}', '{"readAt": 1}']) {
      writeFileSync(file, text);
      expect((await list(START)).reused).toBe(false);
    }
  });

  it("is kept per board, and one that cannot be kept is still returned", async () => {
    const { list, directory } = listings();
    await list(START);
    const other = { directory, now: () => START, fetchItems: async () => [] };
    expect((await boardListing(10, other)).reused).toBe(false);
    writeFileSync(join(directory, "file"), "");
    expect(
      await list(START, { directory: join(directory, "file", "below") }),
    ).toMatchObject({ reused: false, items: [{ id: 2 }] });
  });

  it("is read again on --fresh, and the new one kept", async () => {
    const { list } = listings();
    await list(START);
    const second = { items: [{ id: 2 }], readAt: START + 1 };
    expect(await list(START + 1, { fresh: true })).toEqual({
      ...second,
      reused: false,
    });
    expect(await list(START + 2)).toEqual({ ...second, reused: true });
  });

  it("is named with its time, its age and the flag that reads again", () => {
    const note = reuseNote(9, START, START + 4.5 * 60_000);
    expect(note).toContain(
      "board 9 as listed at 2026-01-05T14:00:00Z, 4 min ago",
    );
    expect(note).toContain("anything written since is not in it");
    expect(note).toContain("--fresh reads the boards again");
    expect(note).not.toContain("\n");
  });

  // The stub's short listing fails a run that fetches, so a second run that
  // prints the items reused the first one's listing.
  it("is shared by runs from the primary checkout and a linked worktree, which say so", async () => {
    const fixture = makeFixture("find-rulings-");
    fixture.write("README.md", "# Fixture\n");
    fixture.commit("Base");
    const linked = fixture.addWorktree("linked");
    const args = ["--section", "board", "item", "7"];
    const first = await runBoardScript("find-rulings.mjs", args, {
      cwd: linked.dir,
    });
    expect(first.stdout).toContain("Stub item 7");
    expect(first.stdout).not.toContain("as listed at");
    expect(existsSync(join(linked.dir, "scratch"))).toBe(false);

    const second = await runBoardScript("find-rulings.mjs", args, {
      cwd: fixture.dir,
      listing: "short",
    });
    expect(second.stdout).toContain("Stub item 7");
    expect(second.stdout).toMatch(/note: board 9 as listed at \S+Z, 0 min ago/);
    expect(second.stdout).toMatch(/note: board 10 as listed at/);
    expect(second.stdout).not.toContain("could not search board");

    const third = await runBoardScript(
      "find-rulings.mjs",
      ["--fresh", ...args],
      { cwd: fixture.dir, listing: "short" },
    );
    expect(third.stdout).toContain("could not search board 9");
    expect(third.stdout).toContain("could not search board 10");
    expect(third.stdout).not.toContain("as listed at");
  });
});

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
      fresh: false,
      error: null,
    });
    expect(parseArgs(["--section=commits", "poll"]).section).toBe("commits");
    expect(parseArgs(["poll"]).section).toBeNull();
    expect(parseArgs(["poll", "--fresh"])).toMatchObject({
      words: ["poll"],
      fresh: true,
    });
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

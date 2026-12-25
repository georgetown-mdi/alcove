import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { closedBrief, owedBriefLine, owedBriefs } from "./close-session.mjs";
import { runBoardScript, STUB_FIRST_ID } from "./lib/stubbedBoardRun.mjs";

const OWED = "Brief owed since 2026-12-04: write or schedule.";

describe("owedBriefLine", () => {
  it("reads the line alone or as a list item, anywhere in the body", () => {
    expect(owedBriefLine(`${OWED}\n\n## Summary`)).toBe(OWED);
    expect(owedBriefLine(`## Summary\r\n\r\n- ${OWED}\r\nMore.`)).toBe(
      `- ${OWED}`,
    );
  });

  it("reads no other line that names the words", () => {
    for (const body of [
      null,
      "",
      "Decision item owed since 2026-12-04: write, schedule or drop.",
      'This answers the "Brief owed since 2026-10-26" line, removed.',
      "The host brief owed since 2026-12-16 was run on 2026-12-24.",
    ])
      expect(owedBriefLine(body)).toBeNull();
  });
});

describe("owedBriefs", () => {
  const item = (id, { status = "Todo", body = OWED } = {}) => ({
    board: 9,
    id,
    title: `Item ${id}`,
    body,
    fields: status === null ? {} : { Status: status },
  });

  it("keeps an open item the records name, with the line, with or without a Status", () => {
    const owed = owedBriefs(
      [item(345861006), item(345861217, { status: null })],
      "9/345861006 and 345861217 updated",
    );
    expect(owed.map((o) => o.id)).toEqual([345861006, 345861217]);
    expect(owed[0]).toEqual({
      board: 9,
      id: 345861006,
      title: "Item 345861006",
      line: OWED,
    });
  });

  it("leaves out a Done item, one without the line, and one the records do not name", () => {
    expect(
      owedBriefs(
        [
          item(345861006, { status: "Done" }),
          item(345861217, { body: "Brief: scratch/handoffs/x.md" }),
          item(347359789),
        ],
        "9/345861006, 9/345861217, run 53473597891",
      ),
    ).toEqual([]);
  });
});

describe("closedBrief", () => {
  it("puts the closing line first and keeps the rest", () => {
    const closed = closedBrief("# Brief\n", "2026-12-25");
    expect(closed).toBe(
      "Closed out 2026-12-25: the board alone holds the state.\n\n# Brief\n",
    );
    expect(closedBrief(closed, "2026-12-26")).toBe(closed);
  });
});

describe("close-session.mjs", () => {
  const BRIEF = "# Continuation brief\n\nQueue: 9/100000002\n";
  let dir;
  let brief;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "close-session-"));
    brief = join(dir, "continuation-2026-12-25b.md");
    writeFileSync(brief, BRIEF);
    writeFileSync(join(dir, "session-log-2026-12-25b.md"), "Did 9/100000000\n");
    writeFileSync(join(dir, "pending-2026-12-25b.md"), "Ruled 10/100000001\n");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const close = (options) =>
    runBoardScript("close-session.mjs", [brief], options);

  it.each([
    ["the session log", `9/${STUB_FIRST_ID}`],
    ["the pending file", `10/${STUB_FIRST_ID + 1}`],
  ])(
    "refuses while an item named in %s has the line, and leaves the brief open",
    async (_source, owedItem) => {
      const run = await close({ bodies: { [owedItem]: `- ${OWED}` } });
      expect(run.code).toBe(1);
      expect(run.stderr).toContain("Not closed: 1 item");
      expect(run.stderr).toContain(owedItem);
      expect(run.stderr).toContain(OWED);
      expect(readFileSync(brief, "utf8")).toBe(BRIEF);
    },
  );

  it("closes when only an item in the brief's queue has the line", async () => {
    const run = await close({
      bodies: { [`9/${STUB_FIRST_ID + 2}`]: OWED },
    });
    expect(run.stderr).toBe("");
    expect(run.code).toBe(0);
    const text = readFileSync(brief, "utf8");
    expect(text).toMatch(/^Closed out \d{4}-\d{2}-\d{2}: the board alone/);
    expect(text.endsWith(BRIEF)).toBe(true);
  });

  it("leaves the brief open when a board listing is incomplete", async () => {
    const run = await close({ listing: "short" });
    expect(run.code).toBe(1);
    expect(run.stderr).toContain("Not closed: could not confirm a complete");
    expect(readFileSync(brief, "utf8")).toBe(BRIEF);
  }, 20_000);

  it("exits 2 without the session's log, or on a path that is no brief", async () => {
    rmSync(join(dir, "session-log-2026-12-25b.md"));
    const noLog = await close();
    expect(noLog.code).toBe(2);
    expect(noLog.stderr).toContain("session-log-2026-12-25b.md");
    const noBrief = await runBoardScript("close-session.mjs", [
      join(dir, "pending-2026-12-25b.md"),
    ]);
    expect(noBrief.code).toBe(2);
    expect(noBrief.stderr).toMatch(/^Usage:/);
    expect(readFileSync(brief, "utf8")).toBe(BRIEF);
  });
});

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { closedBrief } from "./close-session.mjs";

const SCRIPT = fileURLToPath(new URL("close-session.mjs", import.meta.url));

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

  const close = (path) =>
    spawnSync(process.execPath, [SCRIPT, path], { encoding: "utf8" });

  it("closes the brief and keeps its text", () => {
    const run = close(brief);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    const text = readFileSync(brief, "utf8");
    expect(text).toMatch(/^Closed out \d{4}-\d{2}-\d{2}: the board alone/);
    expect(text.endsWith(BRIEF)).toBe(true);
  });

  it.each(["session-log-2026-12-25b.md", "pending-2026-12-25b.md"])(
    "exits 2 without %s, and leaves the brief open",
    (file) => {
      rmSync(join(dir, file));
      const run = close(brief);
      expect(run.status).toBe(2);
      expect(run.stderr).toContain(file);
      expect(readFileSync(brief, "utf8")).toBe(BRIEF);
    },
  );

  it("exits 2 on a path that is no brief", () => {
    const run = close(join(dir, "pending-2026-12-25b.md"));
    expect(run.status).toBe(2);
    expect(run.stderr).toMatch(/^Usage:/);
  });
});

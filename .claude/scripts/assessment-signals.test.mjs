import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  ALTERNATION_DAYS,
  STREAK_THRESHOLD,
  collectSignals,
  daysSince,
  dueThisWeek,
  failureStreak,
  lastRetro,
  lastReviewDay,
  renderSignals,
} from "./assessment-signals.mjs";

// gh and the clock are stubs: no case touches the network.

const SCRIPT = fileURLToPath(
  new URL("./assessment-signals.mjs", import.meta.url),
);
const NOW = new Date("2026-12-18T15:00:00Z");

const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function tempDir() {
  const directory = mkdtempSync(join(tmpdir(), "assessment-signals-"));
  directories.push(directory);
  return directory;
}

function writeFile(path, text) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
}

const run = (conclusion, id) => ({
  conclusion,
  html_url: `https://example.test/runs/${id}`,
});

describe("the failure streak", () => {
  it("counts the failures that end the runs, newest first", () => {
    const streak = failureStreak([
      run("failure", 3),
      run("timed_out", 2),
      run("success", 1),
      run("failure", 0),
    ]);
    expect(streak).toEqual({
      count: 2,
      latest: run("failure", 3),
      atLeast: false,
    });
  });

  it("passes over a cancelled or skipped run without ending the streak", () => {
    const streak = failureStreak([
      run("cancelled", 4),
      run("failure", 3),
      run("skipped", 2),
      run("startup_failure", 1),
      run("success", 0),
    ]);
    expect(streak.count).toBe(2);
    expect(streak.latest.html_url).toBe("https://example.test/runs/3");
  });

  it("is empty when the newest run passed", () => {
    expect(failureStreak([run("success", 1), run("failure", 0)])).toEqual({
      count: 0,
      latest: null,
      atLeast: false,
    });
  });

  it("marks a streak that runs past every run read", () => {
    expect(failureStreak([run("failure", 1), run("failure", 0)]).atLeast).toBe(
      true,
    );
  });
});

describe("the retro and the off-week day alternating", () => {
  it("counts whole days from a date", () => {
    expect(daysSince("2026-12-12", NOW)).toBe(6);
    expect(daysSince("2026-12-11", NOW)).toBe(7);
  });

  it(`makes the off-week day due ${ALTERNATION_DAYS} days after a retro with no review day since`, () => {
    expect(dueThisWeek("2026-12-11", "2026-12-04", NOW)).toEqual({
      due: "review",
    });
    expect(dueThisWeek("2026-12-11", null, NOW)).toEqual({ due: "review" });
  });

  it(`makes the retro due ${ALTERNATION_DAYS} days after a review day with no retro since`, () => {
    expect(dueThisWeek("2026-12-04", "2026-12-11", NOW)).toEqual({
      due: "retro",
    });
    expect(dueThisWeek(null, "2026-12-11", NOW)).toEqual({ due: "retro" });
  });

  it("names the next one and its date when neither is due", () => {
    expect(dueThisWeek("2026-12-12", "2026-12-05", NOW)).toEqual({
      due: null,
      next: "review",
      on: "2026-12-19",
    });
    expect(dueThisWeek("2026-12-05", "2026-12-12", NOW)).toEqual({
      due: null,
      next: "retro",
      on: "2026-12-19",
    });
  });

  it("makes the off-week day due when neither has run", () => {
    expect(dueThisWeek(null, null, NOW)).toEqual({ due: "review" });
  });

  it("takes the newest retro directory", () => {
    const scratch = tempDir();
    mkdirSync(join(scratch, "retro-review-2026-11-06"));
    mkdirSync(join(scratch, "retro-review-2026-12-11"));
    mkdirSync(join(scratch, "review-days"));
    expect(lastRetro(scratch)).toBe("2026-12-11");
    expect(lastRetro(join(scratch, "review-days"))).toBeNull();
  });

  it("takes the newest review day holding FINAL/, with its pinned sha", () => {
    const root = tempDir();
    mkdirSync(join(root, "2026-12-11"));
    writeFile(
      join(root, "2026-12-04", "FINAL", "record.json"),
      JSON.stringify({ sha: "a".repeat(40) }),
    );
    mkdirSync(join(root, "2026-11-06", "FINAL"), { recursive: true });
    expect(lastReviewDay(root)).toEqual({
      name: "2026-12-04",
      sha: "a".repeat(40),
    });
    expect(lastReviewDay(join(root, "absent"))).toBeNull();
  });
});

/** A gh stub over canned answers keyed by the API path's start. */
function ghStub(answers) {
  const calls = [];
  const gh = async (args) => {
    const path = args.at(-1);
    calls.push(path);
    const key = Object.keys(answers).find((prefix) => path.startsWith(prefix));
    if (key === undefined) throw new Error(`unexpected gh call: ${path}`);
    return JSON.stringify(answers[key]);
  };
  return { gh, calls };
}

const REPO = "repos/{owner}/{repo}";

describe("collecting and printing the signals", () => {
  function answers() {
    return {
      [`${REPO}/actions/workflows?`]: [
        {
          workflows: [
            { id: 1, name: "Nightly Platform Tests", state: "active" },
            { id: 2, name: "Core Stress Tests", state: "active" },
            { id: 3, name: "Retired Probe", state: "disabled_manually" },
          ],
        },
      ],
      [`${REPO}/actions/workflows/1/runs`]: {
        workflow_runs: [
          run("failure", 12),
          run("failure", 11),
          run("success", 10),
        ],
      },
      [`${REPO}/actions/workflows/2/runs`]: {
        workflow_runs: [run("failure", 22), run("success", 21)],
      },
      [`${REPO}/dependabot/alerts`]: [
        [
          {
            security_advisory: { severity: "medium", ghsa_id: "GHSA-test" },
            dependency: {
              package: { name: "glob" },
              manifest_path: "engine/package-lock.json",
            },
            created_at: "2026-12-17T18:29:13Z",
            html_url: "https://example.test/dependabot/1",
          },
        ],
      ],
      [`${REPO}/code-scanning/alerts`]: [[]],
      [REPO]: { default_branch: "main" },
    };
  }

  it("reports a workflow only at the streak threshold, each alert, and the run due", async () => {
    const scratch = tempDir();
    writeFile(
      join(scratch, "review-days", "2026-12-11", "FINAL", "record.json"),
      JSON.stringify({ sha: "b".repeat(40) }),
    );
    mkdirSync(join(scratch, "retro-review-2026-12-04"));
    const { gh, calls } = ghStub(answers());

    const signals = await collectSignals({
      gh,
      commitsSince: (sha) => (sha === "b".repeat(40) ? 37 : null),
      now: NOW,
      scratch,
    });

    expect(STREAK_THRESHOLD).toBe(2);
    expect(signals.streaks.map(({ name, count }) => ({ name, count }))).toEqual(
      [{ name: "Nightly Platform Tests", count: 2 }],
    );
    expect(calls.some((path) => path.includes("/workflows/3/"))).toBe(false);
    expect(calls.find((path) => path.includes("/workflows/1/runs"))).toContain(
      "event=schedule&branch=main&status=completed",
    );
    expect(signals.reviewDay).toEqual({
      last: "2026-12-11",
      days: 7,
      sha: "b".repeat(40),
      commitsSince: 37,
    });
    expect(signals.retro).toEqual({ last: "2026-12-04", days: 14 });
    expect(signals.week).toEqual({ due: "retro" });

    const text = renderSignals(signals);
    expect(text).toContain(
      "- Nightly Platform Tests: 2 in a row, latest https://example.test/runs/12\n",
    );
    expect(text).not.toContain("Core Stress Tests");
    expect(text).toContain(
      "- medium glob GHSA-test (engine/package-lock.json), opened 2026-12-17: https://example.test/dependabot/1\n",
    );
    expect(text).toContain("Open code-scanning alerts: 0\n");
    expect(text).toContain("Due this week: the retro (/retro).\n");
    expect(text).toContain("Last retro: 2026-12-04, 14 days ago.\n");
    expect(text).toContain("Last review day: 2026-12-11, 7 days ago.\n");
    expect(text).toContain(
      `  37 first-parent commits on origin/staging since its pinned sha ${"b".repeat(12)}.\n`,
    );
  });

  it("names the off-week day due, and the next one when neither is", () => {
    const base = {
      defaultBranch: "main",
      streaks: [],
      dependabot: [],
      codeScanning: [],
      retro: { last: null, days: null },
      reviewDay: { last: null, days: null, sha: null, commitsSince: null },
    };
    expect(renderSignals({ ...base, week: { due: "review" } })).toContain(
      "Due this week: the review day, with the audit as its last phase (/review-day).\n",
    );
    const text = renderSignals({
      ...base,
      week: { due: null, next: "retro", on: "2026-12-25" },
    });
    expect(text).toContain(
      "Due this week: neither. Next: the retro (/retro), due from 2026-12-25.\n",
    );
    expect(text).toContain("Last retro: none on record.\n");
  });

  it("rejects when gh fails", async () => {
    const gh = async () => {
      throw new Error("gh api repos/{owner}/{repo} failed: HTTP 401");
    };
    await expect(
      collectSignals({
        gh,
        commitsSince: () => null,
        now: NOW,
        scratch: tempDir(),
      }),
    ).rejects.toThrow("HTTP 401");
  });

  it("exits 1 with a plain message when gh fails", () => {
    const bin = tempDir();
    const fakeGh = join(bin, "gh");
    writeFileSync(
      fakeGh,
      "#!/bin/sh\necho 'HTTP 401: Bad credentials' >&2\nexit 1\n",
    );
    chmodSync(fakeGh, 0o755);
    const result = spawnSync(process.execPath, [SCRIPT], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("HTTP 401: Bad credentials");
    expect(result.stderr).toContain("gh auth status");
    expect(result.stdout).toBe("");
  });

  it("exits 2 with its usage on an argument", () => {
    const result = spawnSync(process.execPath, [SCRIPT, "--today"], {
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "Usage: node .claude/scripts/assessment-signals.mjs",
    );
  });
});

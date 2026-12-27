import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_INTERVAL_SECONDS,
  NOT_COMPLETED_EXIT,
  USAGE,
  parseArgs,
} from "./wait-run.mjs";

const SCRIPT = fileURLToPath(new URL("./wait-run.mjs", import.meta.url));
const SLEEP_POLL_HOOK = fileURLToPath(
  new URL("../hooks/block-sleep-poll.mjs", import.meta.url),
);
const RUN_PATH = "api repos/{owner}/{repo}/actions/runs/123 ";

const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const run = (status, conclusion = null, attempt = 1) => ({
  stdout: JSON.stringify({ status, conclusion, run_attempt: attempt }),
});

const refused = (message) => ({ stderr: `gh: ${message}`, status: 1 });

// The failures below are what gh 2.108.0 writes to stderr.
const NOT_FOUND = refused("Not Found (HTTP 404)");
const BAD_CREDENTIALS = refused("Bad credentials (HTTP 401)");
const LIMITED = refused("API rate limit exceeded for user ID 1. (HTTP 403)");
const BAD_GATEWAY = refused("HTTP 502");
const DROPPED = {
  stderr: 'Get "https://api.github.com/repos/o/r/actions/runs/123": EOF',
  status: 1,
};
const NOT_SIGNED_IN = {
  stderr:
    "To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n",
  status: 4,
};
const NO_CHECKOUT = {
  stderr:
    "unable to expand placeholder in path: failed to run git: fatal: not a git repository (or any of the parent directories): .git\n",
  status: 1,
};
const NO_NETWORK = {
  stderr:
    "error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n",
  status: 1,
};

/**
 * A `gh` on PATH that gives the nth call the nth of `answers`, and every call
 * past the last the last one again. `calls()` lists each call's arguments.
 */
function fakeGh(answers) {
  const bin = mkdtempSync(join(tmpdir(), "wait-run-"));
  directories.push(bin);
  answers.forEach(({ stdout = "", stderr = "", status = 0 }, index) => {
    writeFileSync(join(bin, `${index + 1}.out`), stdout);
    writeFileSync(join(bin, `${index + 1}.err`), stderr);
    writeFileSync(join(bin, `${index + 1}.status`), String(status));
  });
  writeFileSync(
    join(bin, "gh"),
    [
      "#!/bin/sh",
      `cd '${bin}' || exit 9`,
      `echo "$*" >> calls`,
      "n=$(($(wc -l < calls)))",
      `[ "$n" -gt ${answers.length} ] && n=${answers.length}`,
      'cat "$n.out"',
      'cat "$n.err" >&2',
      'exit "$(cat "$n.status")"',
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "gh"), 0o755);
  const calls = join(bin, "calls");
  return {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    calls: () =>
      existsSync(calls)
        ? readFileSync(calls, "utf8").trimEnd().split("\n")
        : [],
  };
}

function waitWith(answers, args = []) {
  const gh = fakeGh(answers);
  const { status, stdout, stderr } = spawnSync(
    "node",
    [SCRIPT, "123", "--interval", "0.05", ...args],
    { encoding: "utf8", env: gh.env, timeout: 20_000 },
  );
  return { status, stdout, stderr, calls: gh.calls() };
}

const notes = (stderr) => stderr.split("\n").filter((line) => line !== "");

describe("wait-run.mjs", () => {
  it("prints one line and exits 0 on success, with one request", () => {
    const result = waitWith([run("completed", "success")]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("run 123 attempt 1: success\n");
    expect(result.stderr).toBe("");
    expect(result.calls).toHaveLength(1);
    expect(result.calls[0].startsWith(RUN_PATH)).toBe(true);
  });

  it.each(["failure", "cancelled", "skipped", "timed_out"])(
    "exits 1 on the conclusion %s",
    (conclusion) => {
      const result = waitWith([run("completed", conclusion)]);
      expect(result.status).toBe(1);
      expect(result.stdout).toBe(`run 123 attempt 1: ${conclusion}\n`);
    },
  );

  it("makes one request per poll and prints only on a change", () => {
    const result = waitWith([
      run("queued"),
      run("in_progress"),
      run("in_progress"),
      run("in_progress"),
      run("completed", "success"),
    ]);
    expect(result.status).toBe(0);
    expect(result.calls).toHaveLength(5);
    expect(notes(result.stderr)).toEqual([
      "wait-run: run 123 attempt 1 is queued; reading it every 0.05 s.",
      "wait-run: run 123 attempt 1 is in_progress; reading it every 0.05 s.",
    ]);
  });

  it.each([
    ["the rate limit's 403", LIMITED],
    ["a 429", refused("You have exceeded a secondary rate limit. (HTTP 429)")],
    ["a 500", refused("Server Error (HTTP 500)")],
    ["a 502 with no JSON body", BAD_GATEWAY],
  ])("reads again after %s on the first read", (name, failure) => {
    const result = waitWith([failure, run("completed", "success")]);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("run 123 attempt 1: success\n");
    expect(result.calls).toHaveLength(2);
  });

  it.each([
    ["a dropped connection", DROPPED],
    ["no network", NO_NETWORK],
    ["output that is not JSON", { stdout: "" }],
  ])("reads again after %s once a read succeeded", (name, failure) => {
    const result = waitWith([
      run("in_progress"),
      failure,
      run("completed", "success"),
    ]);
    expect(result.status).toBe(0);
    expect(result.calls).toHaveLength(3);
  });

  it("prints a failure again only when its status or first line changes", () => {
    const result = waitWith([
      run("in_progress"),
      refused("API rate limit exceeded, request ID A. (HTTP 403)"),
      refused("API rate limit exceeded, request ID B. (HTTP 403)"),
      BAD_GATEWAY,
      DROPPED,
      DROPPED,
      NO_NETWORK,
      run("completed", "success"),
    ]);
    expect(result.status).toBe(0);
    expect(result.calls).toHaveLength(8);
    const unread = (reason) =>
      `wait-run: could not read run 123 (${reason}); reading it every 0.05 s.`;
    expect(notes(result.stderr)).toEqual([
      "wait-run: run 123 attempt 1 is in_progress; reading it every 0.05 s.",
      unread("gh: API rate limit exceeded, request ID A. (HTTP 403)"),
      unread("gh: HTTP 502"),
      unread(DROPPED.stderr),
      unread("error connecting to api.github.com"),
    ]);
  });

  it.each([
    ["gh is not signed in", NOT_SIGNED_IN, "gh auth login"],
    ["there is no checkout", NO_CHECKOUT, "not a git repository"],
    ["there is no network", NO_NETWORK, "error connecting to api.github.com"],
    ["the connection drops", DROPPED, "EOF"],
  ])(
    "ends at once, exit 2, when on the first read %s",
    (name, failure, reason) => {
      const result = waitWith([failure]);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("could not read run 123 (");
      expect(result.stderr).toContain(reason);
      expect(result.stderr).toContain("Check gh auth status");
      expect(result.calls).toHaveLength(1);
    },
  );

  it.each([
    ["the first read", [BAD_CREDENTIALS]],
    ["a later read", [run("in_progress"), BAD_CREDENTIALS]],
  ])("ends at once, exit 2, on a 401 at %s", (name, answers) => {
    const result = waitWith(answers);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "could not read run 123 (gh: Bad credentials (HTTP 401)). Check that gh is signed in",
    );
    expect(result.calls).toHaveLength(answers.length);
  });

  it("ends at once, exit 2, when gh cannot be started", () => {
    const empty = mkdtempSync(join(tmpdir(), "wait-run-"));
    directories.push(empty);
    const { status, stderr } = spawnSync(process.execPath, [SCRIPT, "123"], {
      encoding: "utf8",
      env: { ...process.env, PATH: empty },
      timeout: 20_000,
    });
    expect(status).toBe(2);
    expect(stderr).toContain(
      "(spawn gh ENOENT). Install gh, or put it on PATH",
    );
  });

  it("ends at once, exit 2, when there is no such run", () => {
    const result = waitWith([NOT_FOUND]);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("GitHub shows no run 123");
    expect(result.calls).toHaveLength(1);
  });

  it("waits for the attempt --attempt names", () => {
    const result = waitWith(
      [
        run("completed", "failure", 1),
        run("completed", "failure", 1),
        run("in_progress", null, 2),
        run("completed", "success", 2),
      ],
      ["--attempt", "2"],
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("run 123 attempt 2: success\n");
    expect(result.calls).toHaveLength(4);
    expect(notes(result.stderr)).toEqual([
      "wait-run: run 123 is at attempt 1, waiting for attempt 2; reading it every 0.05 s.",
      "wait-run: run 123 attempt 2 is in_progress; reading it every 0.05 s.",
    ]);
  });

  it("reads an earlier attempt's own result once a later one exists", () => {
    const result = waitWith(
      [run("in_progress", null, 3), run("completed", "failure", 2)],
      ["--attempt", "2"],
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("run 123 attempt 2: failure\n");
    expect(result.calls).toHaveLength(2);
    expect(result.calls[1]).toMatch(/actions\/runs\/123\/attempts\/2 /);
  });

  it("reads the run in the repository --repo names", () => {
    const result = waitWith(
      [run("completed", "success")],
      ["--repo", "some-org/some-fork"],
    );
    expect(result.calls[0]).toMatch(
      /^api repos\/some-org\/some-fork\/actions\/runs\/123 /,
    );
  });

  it.each([
    [
      "a run it read",
      run("in_progress"),
      "is in_progress",
      "run 123 has not completed",
    ],
    [
      "a run it never read",
      LIMITED,
      "could not read",
      "the wait ended before run 123 was read (gh: API rate limit exceeded for user ID 1. (HTTP 403))",
    ],
  ])(
    "exits 124 on the SIGTERM timeout sends, for %s",
    async (name, answer, first, last) => {
      const gh = fakeGh([answer]);
      const child = spawn("node", [SCRIPT, "123"], { env: gh.env });
      let stderr = "";
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
        if (stderr.includes(first)) child.kill("SIGTERM");
      });
      const status = await new Promise((resolve) => child.on("close", resolve));
      expect(status).toBe(NOT_COMPLETED_EXIT);
      expect(stderr).toContain(last);
    },
  );

  it("reads once a minute unless --interval says otherwise", () => {
    expect(DEFAULT_INTERVAL_SECONDS).toBe(60);
    expect(parseArgs(["123"])).toEqual({ runId: "123", intervalSeconds: 60 });
  });

  it.each([
    [[], "name the run to wait for"],
    [["abc"], "is not a run id"],
    [["123", "456"], "one run only"],
    [["123", "--interval", "0"], "--interval takes"],
    [["123", "--interval"], "--interval takes"],
    [["123", "--repo", "alcove"], "--repo takes owner/repo"],
    [["123", "--attempt", "0"], "--attempt takes"],
    [["123", "--watch"], "unknown option '--watch'"],
  ])("exits 2 on the usage error %j", (args, message) => {
    const gh = fakeGh([NOT_FOUND]);
    const { status, stderr } = spawnSync("node", [SCRIPT, ...args], {
      encoding: "utf8",
      env: gh.env,
      timeout: 20_000,
    });
    expect(status).toBe(2);
    expect(stderr).toContain(message);
    expect(gh.calls()).toEqual([]);
  });

  it("prints a usage that states it has no time limit of its own", () => {
    const { status, stdout } = spawnSync("node", [SCRIPT, "--help"], {
      encoding: "utf8",
    });
    expect(status).toBe(0);
    expect(stdout).toBe(USAGE);
    expect(stdout).toContain("It has no time limit of its own");
  });

  it("gives a background line block-sleep-poll.mjs admits", () => {
    const line = USAGE.split("\n").find((text) =>
      text.trim().startsWith("timeout "),
    );
    expect(line).toBeDefined();
    const { status, stderr } = spawnSync("node", [SLEEP_POLL_HOOK], {
      input: JSON.stringify({
        tool_name: "Bash",
        tool_input: { command: line.trim(), run_in_background: true },
      }),
      encoding: "utf8",
    });
    expect(stderr).toBe("");
    expect(status).toBe(0);
  });
});

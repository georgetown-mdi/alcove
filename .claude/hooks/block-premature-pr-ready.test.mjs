import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { fenced } from "../scripts/format-squash-message.mjs";

const HOOK = fileURLToPath(
  new URL("./block-premature-pr-ready.mjs", import.meta.url),
);
const FIXTURES = join(dirname(HOOK), "fixtures", "pr-ready");

// Two real pull-request bodies, board references removed, replayed through the
// checklist check against the heads they named: the first passed CI's PR
// Checklist, the second is the body a pull request was marked ready with before
// its CHANGELOG line gained the resolution clause CI then failed it for.
const PASSING_BODY = readFileSync(
  join(FIXTURES, "checklist-passes.txt"),
  "utf8",
);
const PASSING_HEAD = "b9ab5d74f6e4d096250e897c7138ceea608724d9";
const PASSING_TITLE = "Name the cause when an accept leaves files";
const FAILING_BODY = readFileSync(
  join(FIXTURES, "checklist-fails.txt"),
  "utf8",
);
const FAILING_HEAD = "6c47927e5bd0b6caf3c04b785bf6e0650599ec1e";
const FAILING_TITLE = "Sign the runs of a saved exchange";
const THIS_REPOSITORY_URL = "https://github.com/georgetown-mdi/alcove.git";

const temporaries = [];
afterEach(() => {
  for (const path of temporaries.splice(0)) {
    rmSync(path, { recursive: true, force: true });
  }
});

function temporary(prefix) {
  const path = mkdtempSync(join(tmpdir(), prefix));
  temporaries.push(path);
  return path;
}

/** A throwaway repository with one commit, standing in for the primary checkout. */
function makeRepo() {
  const dir = temporary("pr-ready-repo-");
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "staging");
  git("remote", "add", "origin", THIS_REPOSITORY_URL);
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(dir, "file.txt"), "base\n");
  git("add", "file.txt");
  git("commit", "-q", "-m", "Base");
  return { dir, git };
}

// A `gh` ahead of the real one on PATH. It logs its arguments, the directory it
// ran in and GH_REPO, then prints the view JSON, or fails with a message.
function stubGh({ view = null, failure = null } = {}) {
  const dir = temporary("pr-ready-gh-");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const log = join(dir, "gh.log");
  const viewFile = join(dir, "view.json");
  if (view !== null) writeFileSync(viewFile, JSON.stringify(view));
  writeFileSync(
    join(bin, "gh"),
    "#!/bin/sh\n" +
      'printf \'%s\\n\' "$@" > "$GH_STUB_LOG"\n' +
      'printf \'cwd=%s\\nGH_REPO=%s\\n\' "$(pwd -P)" "$GH_REPO" >> "$GH_STUB_LOG"\n' +
      'if [ -n "$GH_STUB_FAILURE" ]; then printf \'%s\\n\' "$GH_STUB_FAILURE" >&2; exit 1; fi\n' +
      'cat "$GH_STUB_VIEW"\n',
    { mode: 0o755 },
  );
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GH_STUB_LOG: log,
    GH_STUB_VIEW: viewFile,
    GH_STUB_FAILURE: failure ?? "",
  };
  delete env.GH_REPO;
  return {
    env,
    called: () => existsSync(log),
    calls: () => readFileSync(log, "utf8").trim().split("\n"),
  };
}

// Run the hook as a real subprocess with a PreToolUse payload on stdin, the way
// Claude Code invokes it. Exit 0 allows the call, exit 2 blocks it.
function runHook(command, { env, cwd }) {
  return spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd }),
    encoding: "utf8",
    env,
  });
}

const checkRun = (name, conclusion, startedAt, extra = {}) => ({
  __typename: "CheckRun",
  name,
  workflowName: "CI",
  status: "COMPLETED",
  conclusion,
  startedAt,
  ...extra,
});

const GREEN_ROLLUP = [
  checkRun("Typecheck, Lint, Format", "SUCCESS", "2026-12-04T20:00:00Z"),
  checkRun("PR Checklist", "SKIPPED", "2026-12-04T20:00:00Z", {
    workflowName: "PR Checklist",
  }),
];

/** A draft pull request that passes every condition, with these fields changed. */
function draft(overrides = {}) {
  return {
    number: 2965,
    title: PASSING_TITLE,
    body: PASSING_BODY,
    url: "https://github.com/georgetown-mdi/alcove/pull/2965",
    isDraft: true,
    headRefName: "pr-ready-gate-fixture",
    headRefOid: PASSING_HEAD,
    statusCheckRollup: GREEN_ROLLUP,
    commits: [{ oid: PASSING_HEAD }],
    comments: [],
    ...overrides,
  };
}

/** The hook's verdict on `gh pr ready 2965` when gh reads the pull request as `view`. */
function verdict(view, command = "gh pr ready 2965") {
  const { dir } = makeRepo();
  const gh = stubGh({ view });
  return { ...runHook(command, { env: gh.env, cwd: dir }), gh };
}

function expectRefused(result, ...fragments) {
  expect(result.status, result.stderr).toBe(2);
  expect(result.stderr).toContain("block-premature-pr-ready");
  for (const fragment of fragments) expect(result.stderr).toContain(fragment);
}

describe("block-premature-pr-ready hook", () => {
  it("allows a draft that passes all four conditions", () => {
    const result = verdict(draft());
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("allows a pull request that is already ready, checking nothing", () => {
    const result = verdict(draft({ isDraft: false, statusCheckRollup: [] }));
    expect(result.status).toBe(0);
  });

  describe("which repository's pull requests it gates", () => {
    // Fails the CI, checklist and squash conditions at once.
    const failingEverything = (url) =>
      draft({
        url,
        title: FAILING_TITLE,
        body: FAILING_BODY,
        headRefOid: FAILING_HEAD,
        statusCheckRollup: [],
        commits: [{ oid: "a" }, { oid: "b" }],
      });

    function verdictWithOrigin(origin, view) {
      const { dir, git } = makeRepo();
      git("remote", "remove", "origin");
      if (origin !== null) git("remote", "add", "origin", origin);
      const gh = stubGh({ view });
      return runHook("gh pr ready 2965", { env: gh.env, cwd: dir });
    }

    const other = "https://github.com/georgetown-mdi/psi-engine/pull/7";
    const here = "https://github.com/georgetown-mdi/alcove/pull/2965";

    it("passes a draft in another repository that fails every condition", () => {
      const result = verdictWithOrigin(
        THIS_REPOSITORY_URL,
        failingEverything(other),
      );
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });

    it("refuses the same draft in this repository", () => {
      expectRefused(
        verdictWithOrigin(THIS_REPOSITORY_URL, failingEverything(here)),
        "- CI:",
        "- PR checklist:",
        "- Squash comment:",
      );
    });

    it("matches the repository across remote forms and letter case", () => {
      for (const origin of [
        "git@github.com:Georgetown-MDI/Alcove.git",
        "ssh://git@github.com/georgetown-mdi/alcove",
      ]) {
        expectRefused(
          verdictWithOrigin(origin, failingEverything(here)),
          "- CI:",
        );
      }
    });

    it("gates a pull request when origin names no github.com repository", () => {
      for (const origin of [null, "https://example.com/a/b.git"]) {
        expectRefused(
          verdictWithOrigin(origin, failingEverything(other)),
          "- CI:",
        );
      }
    });
  });

  describe("parsing the command", () => {
    it("never refuses --undo, and does not call gh for it", () => {
      for (const command of [
        "gh pr ready 2965 --undo",
        "gh pr ready --undo",
        "gh pr ready --undo=true 2965",
      ]) {
        const { dir } = makeRepo();
        const gh = stubGh({ failure: "unreachable" });
        expect(runHook(command, { env: gh.env, cwd: dir }).status).toBe(0);
        expect(gh.called(), command).toBe(false);
      }
    });

    it("ignores commands that are not gh pr ready", () => {
      for (const command of [
        "echo gh pr ready 2965",
        "gh pr view 2965",
        "git commit -m 'get ready'",
      ]) {
        const { dir } = makeRepo();
        const gh = stubGh({ failure: "unreachable" });
        expect(runHook(command, { env: gh.env, cwd: dir }).status).toBe(0);
        expect(gh.called(), command).toBe(false);
      }
    });

    it("ignores tools other than Bash", () => {
      const result = spawnSync(process.execPath, [HOOK], {
        input: JSON.stringify({
          tool_name: "Agent",
          tool_input: { prompt: "gh pr ready 2965" },
        }),
        encoding: "utf8",
      });
      expect(result.status).toBe(0);
    });

    it("hands gh the selector and repository the command named", () => {
      const cases = [
        ["gh pr ready 2965", ["2965"], ""],
        [
          "gh pr ready -R owner/name https://github.com/owner/name/pull/2965",
          ["https://github.com/owner/name/pull/2965", "--repo", "owner/name"],
          "",
        ],
        [
          "gh pr ready --repo=owner/name 2965",
          ["2965", "--repo", "owner/name"],
          "",
        ],
        ["gh pr ready -Rowner/name 2965", ["2965", "--repo", "owner/name"], ""],
        ["gh pr ready some-branch", ["some-branch"], ""],
        ["GH_REPO=owner/name gh pr ready 2965", ["2965"], "owner/name"],
      ];
      for (const [command, selectorArgs, ghRepo] of cases) {
        const { dir } = makeRepo();
        const gh = stubGh({ view: draft() });
        const result = runHook(command, { env: gh.env, cwd: dir });
        expect(result.status, `${command}\n${result.stderr}`).toBe(0);
        const calls = gh.calls();
        expect(calls.slice(0, 2), command).toEqual(["pr", "view"]);
        const jsonAt = calls.indexOf("--json");
        expect(
          [...calls.slice(2, jsonAt), ...calls.slice(jsonAt + 2, -2)],
          command,
        ).toEqual(selectorArgs);
        expect(calls.at(-1), command).toBe(`GH_REPO=${ghRepo}`);
      }
    });

    it("reads the current branch's pull request when none is named", () => {
      const { dir } = makeRepo();
      const gh = stubGh({ view: draft() });
      expect(runHook("gh pr ready", { env: gh.env, cwd: dir }).status).toBe(0);
      expect(gh.calls().slice(0, 3)).toEqual(["pr", "view", "--json"]);
    });

    it("asks gh from the directory a leading cd moves to", () => {
      const { dir } = makeRepo();
      const elsewhere = temporary("pr-ready-cwd-");
      const gh = stubGh({ view: draft() });
      const result = runHook(`cd ${dir} && gh pr ready 2965`, {
        env: gh.env,
        cwd: elsewhere,
      });
      expect(result.status).toBe(0);
      expect(gh.calls().at(-2)).toBe(
        `cwd=${execFileSync("realpath", [dir], { encoding: "utf8" }).trim()}`,
      );
    });

    it("gates every gh pr ready in a chained command", () => {
      const { dir } = makeRepo();
      const gh = stubGh({ view: draft({ statusCheckRollup: [] }) });
      const result = runHook("git push && gh pr ready 2965", {
        env: gh.env,
        cwd: dir,
      });
      expectRefused(result, "no check has registered");
    });
  });

  describe("when GitHub cannot be read", () => {
    it("refuses with gh's own message when gh fails", () => {
      const { dir } = makeRepo();
      const gh = stubGh({
        failure:
          'Post "https://api.github.com/graphql": dial tcp: connection refused',
      });
      const result = runHook("gh pr ready 2965", { env: gh.env, cwd: dir });
      expectRefused(
        result,
        "could not read pull request 2965",
        "connection refused",
        "retry once `gh pr view` answers",
      );
    });

    it("refuses when gh answers without the fields it reads", () => {
      const result = verdict({ number: 2965 });
      expectRefused(result, "without a field this hook reads");
    });
  });

  describe("(a) CI checks", () => {
    it("refuses a failing check and names it", () => {
      const result = verdict(
        draft({
          statusCheckRollup: [
            ...GREEN_ROLLUP,
            checkRun("Test (unit)", "FAILURE", "2026-12-04T20:00:00Z"),
          ],
        }),
      );
      expectRefused(result, "CI: 1 failing (Test (unit))", "--log-failed");
    });

    it("refuses a pending check run and a pending status", () => {
      const result = verdict(
        draft({
          statusCheckRollup: [
            ...GREEN_ROLLUP,
            {
              __typename: "CheckRun",
              name: "Test (webrtc)",
              workflowName: "CLI",
              status: "IN_PROGRESS",
              conclusion: "",
              startedAt: "2026-12-04T20:00:00Z",
            },
            {
              __typename: "StatusContext",
              context: "deploy",
              state: "PENDING",
            },
          ],
        }),
      );
      expectRefused(result, "2 pending (Test (webrtc), deploy)");
    });

    it("refuses a head with no check registered yet", () => {
      expectRefused(
        verdict(draft({ statusCheckRollup: [] })),
        "no check has registered on head b9ab5d74f",
      );
    });

    // The rollup lists every run of a check on the head, as measured on a live
    // pull request whose PR Checklist appeared three times, once per event.
    it("judges a check that ran more than once by its latest run", () => {
      const earlier = "2026-12-04T20:00:00Z";
      const later = "2026-12-04T20:30:00Z";
      const passedOnRerun = [
        checkRun("Test (unit)", "SUCCESS", later),
        checkRun("Test (unit)", "FAILURE", earlier),
      ];
      expect(verdict(draft({ statusCheckRollup: passedOnRerun })).status).toBe(
        0,
      );
      const failedOnRerun = [
        checkRun("Test (unit)", "SUCCESS", earlier),
        checkRun("Test (unit)", "FAILURE", later),
      ];
      expectRefused(
        verdict(draft({ statusCheckRollup: failedOnRerun })),
        "1 failing (Test (unit))",
      );
    });

    it("keeps checks of one name in different workflows apart", () => {
      const result = verdict(
        draft({
          statusCheckRollup: [
            checkRun("Build", "SUCCESS", "2026-12-04T20:30:00Z"),
            checkRun("Build", "FAILURE", "2026-12-04T20:00:00Z", {
              workflowName: "Web",
            }),
          ],
        }),
      );
      expectRefused(result, "1 failing (Build)");
    });
  });

  describe("(b) PR checklist", () => {
    it("passes the body CI passed", () => {
      expect(verdict(draft()).status).toBe(0);
    });

    it("refuses the body CI failed, with the check's own reason", () => {
      const result = verdict(
        draft({
          number: 2963,
          title: FAILING_TITLE,
          body: FAILING_BODY,
          headRefOid: FAILING_HEAD,
          commits: [{ oid: FAILING_HEAD }],
        }),
        "gh pr ready 2963",
      );
      expectRefused(
        result,
        "PR checklist: this checkout's scripts/check-pr-checklist.mjs",
        'checked box without a "-- <resolution>" clause',
        "gh pr edit 2963 --body-file",
      );
      expect(result.stderr).not.toContain("CI:");
    });

    it("applies the title rule CI applies", () => {
      const result = verdict(draft({ title: "T".repeat(60) }));
      expectRefused(result, "PR title: PR title is 60 characters");
    });
  });

  describe("(c) review ledger", () => {
    // A repository whose staging-based branch head is the pull request's head,
    // with the body's Security review line re-pointed at that head.
    function ledgerCase(rows) {
      const { dir, git } = makeRepo();
      git("checkout", "-q", "-b", "side");
      writeFileSync(join(dir, "side.txt"), "side\n");
      git("add", "side.txt");
      git("commit", "-q", "-m", "Elsewhere");
      const elsewhere = git("rev-parse", "HEAD");
      git("checkout", "-q", "staging");
      const head = git("rev-parse", "HEAD");
      const ledger = join(
        dir,
        "scratch",
        "review-rounds",
        "feature_ledger.jsonl",
      );
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(
        ledger,
        rows({ head, elsewhere })
          .map((row) => `${JSON.stringify(row)}\n`)
          .join(""),
      );
      const view = draft({
        headRefName: "feature/ledger",
        headRefOid: head,
        commits: [{ oid: head }],
        body: PASSING_BODY.replaceAll("b9ab5d74f", head.slice(0, 9)),
      });
      const gh = stubGh({ view });
      return runHook("gh pr ready 2965", { env: gh.env, cwd: dir });
    }

    const round = (head, dispositions) => ({
      round: 1,
      kind: "light",
      date: "2026-12-08",
      ref: "feature/ledger",
      head,
      dispositions,
    });

    it("passes a ledger whose dispositions hold, found by the branch's key", () => {
      const result = ledgerCase(({ head }) => [
        round(head, [
          { item: "A nit", disposition: "limit", surface: "internal" },
        ]),
      ]);
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
    });

    it("refuses a ledger the check refuses, with its reason", () => {
      const result = ledgerCase(({ head, elsewhere }) => [
        round(head, [
          { item: "A real bug", disposition: "fixed", commit: elsewhere },
        ]),
      ]);
      expectRefused(
        result,
        "Review ledger:",
        "feature_ledger.jsonl refuses",
        "[REFUSED] round 1 fixed: A real bug",
        "dispositions: REFUSED",
      );
    });

    it("refuses when the head is not in this clone", () => {
      const { dir } = makeRepo();
      const ledger = join(dir, "scratch", "review-rounds", "feature.jsonl");
      mkdirSync(dirname(ledger), { recursive: true });
      writeFileSync(ledger, "");
      const gh = stubGh({ view: draft({ headRefName: "feature" }) });
      const result = runHook("gh pr ready 2965", { env: gh.env, cwd: dir });
      expectRefused(result, "Review ledger:", "git fetch origin");
    });

    it("passes a branch with no ledger, the case every other test here takes", () => {
      const { dir } = makeRepo();
      expect(
        existsSync(
          join(dir, "scratch", "review-rounds", "pr-ready-gate-fixture.jsonl"),
        ),
      ).toBe(false);
      const gh = stubGh({ view: draft() });
      expect(
        runHook("gh pr ready 2965", { env: gh.env, cwd: dir }).status,
      ).toBe(0);
    });
  });

  describe("(d) squash comment", () => {
    const twoCommits = [{ oid: "a" }, { oid: "b" }];
    const body = "Name the cause when an accept leaves files.\n";

    it("refuses two commits with no squash comment", () => {
      const result = verdict(
        draft({ commits: twoCommits, comments: [{ body: "LGTM" }] }),
      );
      expectRefused(
        result,
        "Squash comment: the pull request has 2 commits",
        "format-squash-message.mjs <draft> --fenced | gh pr comment 2965",
      );
    });

    it("passes two commits with the comment the formatter prints", () => {
      for (const text of [body, "A body quoting ```code``` inline.\n"]) {
        const result = verdict(
          draft({ commits: twoCommits, comments: [{ body: fenced(text) }] }),
        );
        expect(result.status, text).toBe(0);
      }
    });

    it("passes the comment as GitHub stores it, with CRLF endings", () => {
      const crlf = fenced(body).replace(/\n/g, "\r\n");
      const result = verdict(
        draft({ commits: twoCommits, comments: [{ body: crlf }] }),
      );
      expect(result.status).toBe(0);
    });

    it("refuses a comment that is more than one fenced block", () => {
      for (const comment of [
        `Squash message:\n${fenced(body)}`,
        `${fenced(body)}${fenced(body)}`,
        fenced("\n"),
      ]) {
        const result = verdict(
          draft({ commits: twoCommits, comments: [{ body: comment }] }),
        );
        expectRefused(result, "Squash comment:");
      }
    });

    it("asks for no comment on a single commit", () => {
      expect(verdict(draft({ comments: [] })).status).toBe(0);
    });
  });

  describe("as a module", () => {
    it("runs no hook on import, and its exports run the four checks", async () => {
      const { readinessFindings, viewPullRequest } = await import(HOOK);
      const { dir } = makeRepo();
      expect(readinessFindings(draft(), dir)).toEqual([]);
      const findings = readinessFindings(
        draft({ statusCheckRollup: [], commits: [{ oid: "a" }, { oid: "b" }] }),
        dir,
      );
      expect(findings.map((finding) => finding.split(":")[0])).toEqual([
        "CI",
        "Squash comment",
      ]);
      expect(typeof viewPullRequest).toBe("function");
    });

    it("exports the gate's decision, passing another repository's draft", async () => {
      const { gateFindings } = await import(HOOK);
      const { dir } = makeRepo();
      const failing = { statusCheckRollup: [], body: "" };
      const other = "https://github.com/georgetown-mdi/psi-engine/pull/7";
      expect(gateFindings(draft({ ...failing, url: other }), dir)).toEqual([]);
      expect(gateFindings(draft({ ...failing, isDraft: false }), dir)).toEqual(
        [],
      );
      expect(gateFindings(draft(failing), dir)).toHaveLength(2);
    });

    it("tells a pending CI from a failing one", async () => {
      const { ciPending } = await import(HOOK);
      const pending = checkRun("Unit", null, "2026-12-04T20:05:00Z", {
        status: "IN_PROGRESS",
      });
      const failing = checkRun("Lint", "FAILURE", "2026-12-04T20:05:00Z");
      const rollup = (...extra) => [...GREEN_ROLLUP, ...extra];
      expect(ciPending(draft())).toBe(false);
      expect(ciPending(draft({ statusCheckRollup: [] }))).toBe(true);
      expect(ciPending(draft({ statusCheckRollup: rollup(pending) }))).toBe(
        true,
      );
      expect(
        ciPending(draft({ statusCheckRollup: rollup(pending, failing) })),
      ).toBe(false);
    });

    it("gates when run through a symlink to it", () => {
      const link = join(temporary("pr-ready-link-"), "hook.mjs");
      symlinkSync(HOOK, link);
      const { dir } = makeRepo();
      const gh = stubGh({ view: draft({ statusCheckRollup: [] }) });
      const result = spawnSync(process.execPath, [link], {
        input: JSON.stringify({
          tool_name: "Bash",
          tool_input: { command: "gh pr ready 2965" },
          cwd: dir,
        }),
        encoding: "utf8",
        env: gh.env,
      });
      expectRefused(result, "no check has registered");
    });
  });

  it("names every condition that fails in one refusal", () => {
    const result = verdict(
      draft({
        number: 2963,
        title: FAILING_TITLE,
        body: FAILING_BODY,
        headRefOid: FAILING_HEAD,
        statusCheckRollup: [],
        commits: [{ oid: "a" }, { oid: "b" }],
      }),
      "gh pr ready 2963",
    );
    expectRefused(result, "- CI:", "- PR checklist:", "- Squash comment:");
  });
});

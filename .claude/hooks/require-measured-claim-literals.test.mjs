import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const HOOK = fileURLToPath(
  new URL("./require-measured-claim-literals.mjs", import.meta.url),
);

// Run the hook as a real subprocess with a synthesized PreToolUse payload on
// stdin. Exit 0 allows the Workflow call, exit 2 blocks it and feeds stderr back
// to Claude, so both are expected outcomes and neither may throw.
function runHook(payload) {
  const { status, stderr } = spawnSync("node", [HOOK], {
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
  });
  return { status, stderr };
}

// A throwaway repo with one message in a source file on `primary` and a second
// one added by `branch`, so a claim can be checked against a ref whose tree
// holds a literal the base does not. The document both refs hold is the one a
// claim cites, and `branch` adds a sentence to it.
const BASE_MESSAGE = "could not reach the partner within the window";
const BRANCH_MESSAGE = "refuses a run whose secret file is world readable";

const DOC = "docs/spec/GUARD.md";
const DOC_PHRASE = "A run refuses a secret file others can read.";
const DOC_TEXT = [
  "# Guard",
  "",
  DOC_PHRASE,
  "The partner's address is checked",
  '   before the run sends "a secret',
  '   value" to it.',
  "",
].join("\n");

const BRANCH_PHRASE = "A run refuses a secret file its group can write.";

const cited = (claim, phrase = DOC_PHRASE, path = DOC) =>
  `${claim} [${path}: '${phrase}']`;

let repos = [];

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), "claim-literals-"));
  repos.push(dir);
  const git = (...args) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", "primary");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(
    join(dir, "source.ts"),
    `throw new Error("${BASE_MESSAGE}");\n`,
  );
  mkdirSync(join(dir, "docs/spec"), { recursive: true });
  writeFileSync(join(dir, DOC), DOC_TEXT);
  git("add", "source.ts", DOC);
  git("commit", "-q", "-m", "Base commit");
  git("checkout", "-q", "-b", "branch");
  writeFileSync(
    join(dir, "guard.ts"),
    `const refusal = "${BRANCH_MESSAGE}";\n`,
  );
  writeFileSync(join(dir, DOC), `${DOC_TEXT}${BRANCH_PHRASE}\n`);
  git("add", "guard.ts", DOC);
  git("commit", "-q", "-m", "Branch commit");
  return dir;
}

// The Workflow call review-round Step 2 makes for a role round.
function round(cwd, claims, rest = {}) {
  return runHook({
    tool_name: "Workflow",
    cwd,
    tool_input: {
      scriptPath: ".claude/scripts/review-round-workflow.mjs",
      args: {
        targetRef: "branch",
        docs: [],
        role: "security-reviewer",
        claims,
      },
      ...rest,
    },
  });
}

afterEach(() => {
  for (const dir of repos) rmSync(dir, { recursive: true, force: true });
  repos = [];
});

describe("require-measured-claim-literals hook", () => {
  it("ignores tools other than Workflow", () => {
    const { status } = runHook({
      tool_name: "Agent",
      cwd: makeRepo(),
      tool_input: {
        subagent_type: "implementer",
        prompt: 'fix "nothing here"',
      },
    });
    expect(status).toBe(0);
  });

  it("ignores an unparseable event", () => {
    expect(runHook("not json").status).toBe(0);
  });

  it("allows a lens round, which carries no claims", () => {
    const dir = makeRepo();
    const { status } = runHook({
      tool_name: "Workflow",
      cwd: dir,
      tool_input: {
        scriptPath: ".claude/scripts/review-round-workflow.mjs",
        args: { targetRef: "branch", docs: [], role: null, claims: [] },
      },
    });
    expect(status).toBe(0);
  });

  it("allows claims whose quoted literals all occur at the target ref", () => {
    const dir = makeRepo();
    const { status, stderr } = round(dir, [
      cited(
        `the run refuses with "${BRANCH_MESSAGE}" among the measured deliveries`,
      ),
      cited(`the timeout path still reports "${BASE_MESSAGE}"`),
    ]);
    expect(stderr).toBe("");
    expect(status).toBe(0);
  });

  it("blocks a claim quoting a literal absent from the target ref, naming both", () => {
    const dir = makeRepo();
    const claim = cited(
      'the run refuses with "secret file must not be group writable"',
    );
    const { status, stderr } = round(dir, [claim]);
    expect(status).toBe(2);
    expect(stderr).toContain("secret file must not be group writable");
    expect(stderr).toContain(claim);
    expect(stderr).toContain("'branch'");
  });

  it("names the single-quote form for a string the round feeds the surface", () => {
    const dir = makeRepo();
    const { stderr } = round(dir, [
      cited('the parser rejects "0000-00-00" as a date'),
    ]);
    expect(stderr).toContain("single");
  });

  it("allows an input-quoted string written per the convention", () => {
    const dir = makeRepo();
    const { status, stderr } = round(dir, [
      cited("the parser refuses the input '0000-00-00' rather than throwing"),
      cited("a `--secret` path outside the mount refuses"),
    ]);
    expect(stderr).toBe("");
    expect(status).toBe(0);
  });

  it("blocks a claim about a literal the target ref removed", () => {
    const dir = makeRepo();
    execFileSync("git", ["-C", dir, "rm", "-q", "source.ts"]);
    execFileSync("git", ["-C", dir, "commit", "-q", "-m", "Drop the message"]);
    const { status, stderr } = round(dir, [
      cited(`the run still reports "${BASE_MESSAGE}"`),
    ]);
    expect(stderr).toContain("Absent:");
    expect(status).toBe(2);
  });

  it("checks the target ref's tree, not the base branch's", () => {
    const dir = makeRepo();
    const claim = cited(`it refuses with "${BRANCH_MESSAGE}"`);
    const onBase = round(dir, [claim], {
      args: {
        targetRef: "primary",
        docs: [],
        role: "security-reviewer",
        claims: [claim],
      },
    });
    expect(onBase.status).toBe(2);
    expect(round(dir, [claim]).status).toBe(0);
  });

  it("reads claims delivered as a JSON string", () => {
    const dir = makeRepo();
    const { status, stderr } = runHook({
      tool_name: "Workflow",
      cwd: dir,
      tool_input: {
        scriptPath: ".claude/scripts/review-round-workflow.mjs",
        args: JSON.stringify({
          targetRef: "branch",
          role: "adversarial-verifier",
          claims: [cited('it logs "no such rendezvous"')],
        }),
      },
    });
    expect(stderr).toContain("no such rendezvous");
    expect(status).toBe(2);
  });

  it("allows a quoted span holding no letter or digit", () => {
    const dir = makeRepo();
    const { status } = round(dir, [cited('an empty payload ("") is refused')]);
    expect(status).toBe(0);
  });

  it("allows a round whose target ref does not resolve", () => {
    const dir = makeRepo();
    const { status } = round(dir, ['it reports "nothing measured anywhere"'], {
      args: {
        targetRef: "no-such-branch",
        role: "security-reviewer",
        claims: ['it reports "nothing measured anywhere"'],
      },
    });
    expect(status).toBe(0);
  });

  it("allows a call whose args cannot be read as named arguments", () => {
    const dir = makeRepo();
    const { status } = runHook({
      tool_name: "Workflow",
      cwd: dir,
      tool_input: {
        scriptPath: ".claude/scripts/review-round-workflow.mjs",
        args: 'claims: it reports "nothing measured anywhere"',
      },
    });
    expect(status).toBe(0);
  });

  it("allows a call made from outside a git repository", () => {
    const dir = mkdtempSync(join(tmpdir(), "claim-literals-bare-"));
    repos.push(dir);
    const { status } = runHook({
      tool_name: "Workflow",
      cwd: dir,
      tool_input: {
        scriptPath: ".claude/scripts/review-round-workflow.mjs",
        args: {
          targetRef: "branch",
          role: "security-reviewer",
          claims: ['it reports "nothing measured anywhere"'],
        },
      },
    });
    expect(status).toBe(0);
  });
});

describe("require-measured-claim-literals hook, claim citations", () => {
  const refused = (claim, reason) => {
    const { status, stderr } = round(makeRepo(), [claim]);
    expect(stderr).toContain(reason);
    expect(stderr).toContain(`claim: ${claim}`);
    expect(stderr).toContain("[<path to a tracked .md file>: 'phrase']");
    expect(status).toBe(2);
  };
  const allowed = (claim) => {
    const { status, stderr } = round(makeRepo(), [claim]);
    expect(stderr).toBe("");
    expect(status).toBe(0);
  };

  it("allows a cited claim", () => {
    allowed(cited("a world-readable secret file is refused"));
  });

  it("refuses a claim with no citation", () => {
    refused(
      "a world-readable secret file is refused",
      "does not end with a citation",
    );
  });

  it("refuses a citation the claim does not end with", () => {
    refused(
      `${cited("the secret file is refused")}, on every run`,
      "does not end with a citation",
    );
  });

  it("refuses a citation quoting no phrase", () => {
    refused(cited("the secret file is refused", ""), "cites no phrase");
  });

  it("refuses a file the target ref does not hold", () => {
    refused(
      cited("the secret file is refused", DOC_PHRASE, "docs/spec/NONE.md"),
      "cites 'docs/spec/NONE.md', which is not a tracked file",
    );
  });

  it("refuses a file that is in the working tree but untracked", () => {
    const dir = makeRepo();
    writeFileSync(join(dir, "NOTES.md"), DOC_TEXT);
    const { status, stderr } = round(dir, [
      cited("the secret file is refused", DOC_PHRASE, "NOTES.md"),
    ]);
    expect(stderr).toContain("'NOTES.md', which is not a tracked file");
    expect(status).toBe(2);
  });

  it("refuses a file that is not markdown, though it holds the phrase", () => {
    refused(
      cited("the run times out", BASE_MESSAGE, "source.ts"),
      "cites 'source.ts', which is not a .md file",
    );
  });

  it("refuses a phrase the file does not contain", () => {
    refused(
      cited("the secret file is refused", "A run accepts any secret file."),
      `cites a phrase that '${DOC}' does not contain`,
    );
  });

  it("reads the cited file at the target ref, not the checked-out one", () => {
    const dir = makeRepo();
    const claim = cited("a group-writable secret is refused", BRANCH_PHRASE);
    const onBase = round(dir, [claim], {
      args: {
        targetRef: "primary",
        role: "security-reviewer",
        claims: [claim],
      },
    });
    expect(onBase.stderr).toContain("does not contain");
    expect(onBase.status).toBe(2);
    expect(round(dir, [claim]).status).toBe(0);
  });

  it("finds a phrase the file wraps across lines", () => {
    allowed(
      cited(
        "the address is checked first",
        "partner's address is checked before the run  sends",
      ),
    );
  });

  it("reads a phrase holding an apostrophe up to the claim's closing", () => {
    allowed(cited("the address is checked first", "The partner's address"));
    refused(
      cited("the address is checked first", "The partner's port"),
      "does not contain",
    );
  });

  it("leaves a double-quoted span of the phrase to the citation check", () => {
    allowed(cited("the value is sent last", 'sends "a secret value" to it.'));
  });

  it("names every claim at fault, with the absent literals beside them", () => {
    const { status, stderr } = round(makeRepo(), [
      "first uncited claim",
      cited('it logs "no such rendezvous"'),
      "second uncited claim",
    ]);
    expect(stderr).toContain("claim: first uncited claim");
    expect(stderr).toContain("claim: second uncited claim");
    expect(stderr).toContain('"no such rendezvous"');
    expect(status).toBe(2);
  });
});

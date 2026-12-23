import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

import { subjectBudget } from "../../scripts/lib/squashSubjectBudget.mjs";
import {
  BODY_LIMIT,
  USAGE,
  fittingTitle,
  main,
  resolvedChecklist,
} from "./prepare-dependabot-pr.mjs";

const repositoryFile = (path) =>
  fileURLToPath(new URL(`../../${path}`, import.meta.url));
const CHECKLIST_SCRIPT = repositoryFile("scripts/check-pr-checklist.mjs");

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const NUMBER = 3322;
const BUDGET = subjectBudget(String(NUMBER));
const SECURITY = "n/a: none of the above touched (eslint only)";

const directories = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

// The shape Dependabot writes, with a release note quoting an unchecked box.
const DEPENDABOT_BODY = `Bumps the routine group with 2 updates:

| Package | From | To |
| --- | --- | --- |
| [eslint](https://github.com/eslint/eslint) | \`10.16.0\` | \`10.17.0\` |

- [ ] a box a release note left open

---

<details>
<summary>Dependabot commands and options</summary>
</details>`;

const pullRequest = (overrides = {}) => ({
  number: NUMBER,
  title: "Bump the routine group across 1 directory with 12 updates",
  body: DEPENDABOT_BODY,
  head: { sha: HEAD },
  user: { login: "dependabot[bot]" },
  ...overrides,
});

/** Runs the command line over a `gh` that answers with `pr`, recording calls. */
function run(argv, pr = pullRequest()) {
  const calls = [];
  const result = main(argv, (args, input) => {
    calls.push({ args, input });
    return args[0] === "api" ? JSON.stringify(pr) : "";
  });
  return { ...result, calls };
}

/** The title and body `--apply` hands to `gh pr edit`. */
function applied(pr, ...options) {
  const { status, stderr, calls } = run(
    [String(NUMBER), "--security", SECURITY, "--apply", ...options],
    pr,
  );
  expect(stderr).toBeUndefined();
  expect(status).toBe(0);
  const { args, input } = calls[1];
  expect(args.slice(0, 4)).toEqual(["pr", "edit", String(NUMBER), "--title"]);
  expect(args.slice(5)).toEqual(["--body-file", "-"]);
  return { title: args[4], body: input };
}

/** The checklist check, run as the ready gate and the workflow run it. */
function checklistCheck({ title, body }) {
  const directory = mkdtempSync(join(tmpdir(), "prepare-dependabot-pr-"));
  directories.push(directory);
  const path = join(directory, "pull-request.json");
  writeFileSync(path, JSON.stringify({ ...pullRequest(), title, body }));
  return spawnSync(process.execPath, [CHECKLIST_SCRIPT], {
    encoding: "utf8",
    env: { ...process.env, PR_JSON: path, GITHUB_ACTIONS: "true" },
  });
}

describe("the prepared pull request", () => {
  it("passes the checklist check that Dependabot's own title and body fail", () => {
    expect(checklistCheck(pullRequest()).status).toBe(1);
    const prepared = applied(pullRequest());
    expect(checklistCheck(prepared)).toMatchObject({ status: 0, stderr: "" });
    expect(prepared.title).toBe("Bump the routine group with 12 updates");
    expect(prepared.body).toContain(
      `- [x] Security review of ${HEAD.slice(0, 9)} -- ${SECURITY}\n`,
    );
    expect(prepared.body.endsWith(DEPENDABOT_BODY)).toBe(true);
  });

  it("replaces its own checklist after a push and keeps everything below it", () => {
    const first = applied(pullRequest());
    const head = { sha: `fedcba987${HEAD.slice(9)}` };
    const second = applied(pullRequest({ ...first, head }));
    expect(second.title).toBe(first.title);
    expect(second.body).toBe(first.body.replace(HEAD.slice(0, 9), "fedcba987"));
  });

  it("keeps the Docs and CHANGELOG.md resolutions its checklist holds", () => {
    const docs = "docs/spec/DEPENDENCY_PINS.md names the new version";
    const first = applied(pullRequest(), "--docs", docs);
    const edited = first.body.replace(
      "n/a: not a major feature or breaking change (a dependency bump)",
      "added under Changed",
    );
    const head = { sha: `fedcba987${HEAD.slice(9)}` };
    // A body edited in the browser comes back with CRLF endings.
    const body = edited.replaceAll("\n", "\r\n");
    const security = "read the eslint diff";
    const second = applied(pullRequest({ body, head }), "--security", security);
    expect(second.body).toBe(
      edited.replace(HEAD.slice(0, 9), "fedcba987").replace(SECURITY, security),
    );

    const third = applied(
      pullRequest({ ...second, head }),
      "--docs",
      "docs/RELEASES.md",
    );
    expect(third.body).toContain(" -- docs/RELEASES.md\n");
    expect(third.body).not.toContain(docs);
    expect(third.body).toContain(" -- added under Changed\n");
    expect(third.body).toContain(` -- ${SECURITY}\n`);
  });

  it("keeps a note written by hand under the checklist", () => {
    const body = applied(pullRequest()).body.replace(
      "\n\n## Dependabot",
      "\n\nThe second commit dedupes vite.\n\n## Dependabot",
    );
    const prepared = applied(pullRequest({ body }));
    expect(prepared.body).toContain("\n\nThe second commit dedupes vite.\n");
    expect(prepared.body.match(/^- \[x\] Docs:/gm)).toHaveLength(1);
  });

  it("cuts Dependabot's text, not the checklist, to GitHub's body limit", () => {
    const body = "a release note line\n".repeat(BODY_LIMIT / 20);
    const prepared = applied(pullRequest({ body }));
    expect(prepared.body.length).toBeLessThanOrEqual(BODY_LIMIT);
    expect(prepared.body).toContain("was cut to fit GitHub's length limit");
    expect(checklistCheck(prepared).status).toBe(0);
  });

  it("takes the Docs resolution and the title it is given", () => {
    const prepared = applied(
      pullRequest(),
      "--docs",
      "docs/spec/DEPENDENCY_PINS.md names the new version",
      "--title",
      "Bump eslint",
    );
    expect(prepared.title).toBe("Bump eslint");
    expect(prepared.body).toContain(
      " -- docs/spec/DEPENDENCY_PINS.md names the new version\n",
    );
  });
});

describe("the command line", () => {
  it("prints without --apply, and edits nothing", () => {
    const { status, stdout, stderr, calls } = run([
      String(NUMBER),
      "--security",
      SECURITY,
    ]);
    expect(status).toBe(0);
    expect(stdout).toMatch(
      /^Title: Bump the routine group with 12 updates\n\n## Checklist\n/,
    );
    expect(stderr).toContain("was not changed");
    expect(calls.map(({ args }) => args[0])).toEqual(["api"]);
  });

  it.each([
    [[]],
    [[String(NUMBER)]],
    [["--security", SECURITY]],
    [["dependabot/npm", "--security", SECURITY]],
    [[String(NUMBER), "--security", SECURITY, "--force"]],
  ])("prints its usage for %j and calls nothing", (argv) => {
    expect(run(argv)).toEqual({ status: 2, stderr: USAGE, calls: [] });
  });

  it.each([
    [
      "a pull request Dependabot did not open",
      { user: { login: "a-person" } },
      [],
      "opened by a-person, not Dependabot",
    ],
    [
      "a title it cannot shorten",
      { title: `Bump ${"a".repeat(40)} from 1.0.0 to 2.0.0` },
      [],
      "Pass one with --title",
    ],
    [
      "a --title over the budget",
      {},
      ["--title", "x".repeat(BUDGET + 1)],
      `over the ${BUDGET}-character budget`,
    ],
    [
      "an n/a with no reason",
      {},
      ["--security", "n/a"],
      "n/a without a reason",
    ],
  ])("refuses %s and edits nothing", (_, overrides, options, message) => {
    const { status, stderr, calls } = run(
      [String(NUMBER), "--security", SECURITY, "--apply", ...options],
      pullRequest(overrides),
    );
    expect(status).toBe(1);
    expect(stderr).toContain(message);
    expect(calls).toHaveLength(1);
  });

  it("reports a gh failure", () => {
    const result = main([String(NUMBER), "--security", SECURITY], () => {
      throw new Error("gh: Not Found (HTTP 404)");
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("HTTP 404");
  });
});

it("refuses a template checklist line it has no resolution for", () => {
  expect(() =>
    resolvedChecklist(
      "## Checklist\n\n- [ ] Licenses: read -- <how>\n",
      {},
      "0",
    ),
  ).toThrow('does not resolve: "Licenses: read"');
});

describe("fitting a title Dependabot wrote", () => {
  it.each([
    [
      "Bump the engine-development group in /engine with 17 updates",
      "Bump the engine-development group",
    ],
    [
      "Bump the github-actions group across 2 directories with 2 updates",
      "Bump the github-actions group",
    ],
    [
      "Bump sigstore/cosign-installer from 4.1.2 to 4.1.3 in the github-actions group across 1 directory",
      "Bump sigstore/cosign-installer to 4.1.3",
    ],
    [
      "Bump werift from 0.29.3 to 0.29.4 in the webrtc-stack group",
      "Bump werift from 0.29.3 to 0.29.4",
    ],
    [
      "Bump typescript from 6.0.3 to 7.0.2 in /engine",
      "Bump typescript to 7.0.2 in /engine",
    ],
    [
      "Bump cloudflare/cloudflare from 5.29.0 to 5.30.0 in /infra/hosted",
      "Bump cloudflare to 5.30.0 in /infra/hosted",
    ],
    [
      "Bump library/nginx from `7fc0fb4` to `25a0ee1` in /infra/relay/front",
      "Bump nginx to 25a0ee1 in relay/front",
    ],
    [
      "Bump library/nginx from `7fc0fb4` to `25a0ee1` in /infra/broker",
      "Bump nginx to 25a0ee1 in /infra/broker",
    ],
    [
      "Bump node from `8996bb5` to `6bd9ab4`",
      "Bump node from 8996bb5 to 6bd9ab4",
    ],
    [
      "Bump node from `8996bb5` to `6bd9ab4` in /packages/sftp-relay",
      "Bump node to 6bd9ab4 in sftp-relay",
    ],
    [
      "Bump @babel/plugin-transform-modules-commonjs from 7.29.7 to 8.1.5 in /engine",
      "Bump plugin-transform-modules-commonjs",
    ],
    [
      "Bump postcss-selector-parser from 7.1.6 to 7.2.1",
      "Bump postcss-selector-parser to 7.2.1",
    ],
    ["Bump yaml from 2.9.0 to 2.9.1", "Bump yaml from 2.9.0 to 2.9.1"],
    ["Bump the CodeQL action to 4.39.7", "Bump the CodeQL action to 4.39.7"],
  ])("%s", (title, fitting) => {
    expect(fittingTitle(title, NUMBER)).toBe(fitting);
  });
});

describe("the group names in .github/dependabot.yml", () => {
  const { updates } = parse(
    readFileSync(repositoryFile(".github/dependabot.yml"), "utf8"),
  );
  // A group naming its packages outright moves at most that many; one with a
  // wildcard is allowed two digits, and the largest seen moved 19.
  const groups = updates.flatMap((block) =>
    Object.entries(block.groups ?? {}).map(([name, { patterns = ["*"] }]) => ({
      name,
      directory: block.directory,
      count: patterns.includes("*") ? 99 : patterns.length,
    })),
  );
  const atRoot = groups.filter(({ directory }) => directory === "/");

  const plainForm = ({ name, count }) =>
    `Bump the ${name} group with ${count} updates`;
  const directoryForm = ({ name, count, directory }) =>
    `Bump the ${name} group in ${directory} with ${count} updates`;
  const acrossForm = ({ name, count }) =>
    `Bump the ${name} group across 1 directory with ${count} updates`;

  it("fit the title of a grouped bump at the root", () => {
    expect(atRoot.map(({ name }) => name)).toContain("vite");
    for (const group of atRoot) {
      expect(plainForm(group).length, group.name).toBeLessThanOrEqual(BUDGET);
    }
  });

  // Dependabot retitles a root group this way when it rebuilds the pull
  // request, and titles a block listing `directories` this way from the start.
  it("cannot fit the forms naming a directory, which are left to this script", () => {
    expect(acrossForm({ name: "x", count: 2 }).length).toBeGreaterThan(BUDGET);
    expect(
      directoryForm({ name: "xx", count: 2, directory: "/engine" }).length,
    ).toBeGreaterThan(BUDGET);
    for (const group of groups) {
      const forms = [
        acrossForm,
        ...(group.directory === undefined ? [] : [directoryForm]),
      ];
      for (const form of forms) {
        expect(fittingTitle(form(group), NUMBER), group.name).not.toBeNull();
      }
    }
  });

  it("are the whole of a title, with no commit-message prefix before them", () => {
    expect(
      updates.filter((block) => block["commit-message"] !== undefined),
    ).toEqual([]);
  });

  it("move vite, vitest and their plugins in one pull request", () => {
    const { vite, ...others } = updates.find(
      (block) =>
        block["package-ecosystem"] === "npm" && block.directory === "/",
    ).groups;
    const lock = JSON.parse(
      readFileSync(repositoryFile("package-lock.json"), "utf8"),
    ).packages;
    const declared = new Set(
      Object.entries(lock)
        .filter(([path]) => !path.includes("node_modules"))
        .flatMap(([, manifest]) => [
          ...Object.keys(manifest.dependencies ?? {}),
          ...Object.keys(manifest.devDependencies ?? {}),
        ]),
    );
    const moveTogether = [...declared].filter((name) => {
      const entry = lock[`node_modules/${name}`];
      return ["vite", "vitest"].some(
        (peer) =>
          name === peer ||
          (entry?.peerDependencies?.[peer] !== undefined &&
            !entry.peerDependenciesMeta?.[peer]?.optional),
      );
    });
    expect(vite["update-types"]).toBeUndefined();
    expect([...vite.patterns].sort()).toEqual(moveTogether.sort());
    expect(others.routine["exclude-patterns"]).toEqual(
      expect.arrayContaining(vite.patterns),
    );
  });
});

import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  NO_SCOPES,
  PERMISSIONS_RECORD,
  REPOSITORY_DEFAULT,
  describePermissions,
  effectivePermissions,
  permissionDifferences,
  renderRecord,
  workflowPermissionsReport,
} from "./check-workflow-permissions.mjs";
import { readWorkflows } from "./lib/workflows.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const SCRIPT = resolve(here, "check-workflow-permissions.mjs");

const RELEASE = `name: Release
on: push
permissions:
  contents: read
jobs:
  publish:
    runs-on: ubuntu-latest
    permissions:
      packages: write
      contents: read
    steps: []
  read-back:
    runs-on: ubuntu-latest
    steps: []
`;

const CHECKS = `name: Checks
on: pull_request
jobs:
  lint:
    runs-on: ubuntu-latest
    steps: []
  none:
    runs-on: ubuntu-latest
    permissions: {}
    steps: []
  all:
    runs-on: ubuntu-latest
    permissions: read-all
    steps: []
`;

const tree = (release = RELEASE, checks = CHECKS) => [
  { path: ".github/workflows/release.yaml", source: release },
  { path: ".github/workflows/checks.yaml", source: checks },
];

const RECORD = effectivePermissions(tree());

describe("the effective scopes of each job", () => {
  it("takes the job's block, else the workflow's, else the repository default", () => {
    expect(RECORD).toEqual({
      "checks.yaml": {
        all: "read-all",
        lint: REPOSITORY_DEFAULT,
        none: NO_SCOPES,
      },
      "release.yaml": {
        publish: "contents: read, packages: write",
        "read-back": "contents: read",
      },
    });
  });

  it("writes a mapping in scope order whatever order the block uses", () => {
    expect(describePermissions({ "id-token": "write", contents: "read" })).toBe(
      "contents: read, id-token: write",
    );
  });
});

describe("the comparison with the record", () => {
  it("finds nothing in an unchanged tree", () => {
    expect(permissionDifferences(RECORD, effectivePermissions(tree()))).toEqual(
      [],
    );
  });

  it("names a widened scope and a scope added to a job", () => {
    const widened = RELEASE.replace(
      "      packages: write\n      contents: read",
      "      packages: write\n      contents: write\n      id-token: write",
    );
    expect(
      permissionDifferences(RECORD, effectivePermissions(tree(widened))),
    ).toEqual([
      "release.yaml, job `publish`: contents: read -> write; adds id-token: write (recorded `contents: read, packages: write`, now `contents: write, id-token: write, packages: write`).",
    ]);
  });

  it("names a job that inherits a widened workflow-level block", () => {
    const widened = RELEASE.replace(
      "permissions:\n  contents: read\njobs:",
      "permissions:\n  contents: write\njobs:",
    );
    expect(
      permissionDifferences(RECORD, effectivePermissions(tree(widened))),
    ).toEqual([
      "release.yaml, job `read-back`: contents: read -> write (recorded `contents: read`, now `contents: write`).",
    ]);
  });

  it("names a new job with the scopes it is granted", () => {
    const added = `${CHECKS}  deploy:
    runs-on: ubuntu-latest
    permissions:
      deployments: write
    steps: []
`;
    expect(
      permissionDifferences(RECORD, effectivePermissions(tree(RELEASE, added))),
    ).toEqual([
      "checks.yaml, job `deploy`: not in the record; it is granted `deployments: write`.",
    ]);
  });

  it("names a job the tree no longer has, and a change between a named grant and a mapping", () => {
    const changed = CHECKS.replace(
      "  none:\n    runs-on: ubuntu-latest\n    permissions: {}\n    steps: []\n",
      "",
    ).replace("permissions: read-all", "permissions: write-all");
    expect(
      permissionDifferences(
        RECORD,
        effectivePermissions(tree(RELEASE, changed)),
      ),
    ).toEqual([
      "checks.yaml, job `all`: read-all -> write-all (recorded `read-all`, now `write-all`).",
      "checks.yaml, job `none`: in the record as `none`, but no such job is in the tree.",
    ]);
  });
});

describe("the committed record", () => {
  it("matches the tree's workflows", () => {
    expect(workflowPermissionsReport(repoRoot)).toMatchObject({
      differences: [],
      missing: false,
    });
  });

  it("is in the form --write produces", () => {
    const { current } = workflowPermissionsReport(repoRoot);
    expect(Object.keys(current).length).toBe(readWorkflows(repoRoot).length);
    expect(renderRecord(current)).toBe(
      renderRecord(JSON.parse(renderRecord(current))),
    );
  });
});

describe("the command", () => {
  const scratch = realpathSync(
    mkdtempSync(join(tmpdir(), "workflow-permissions-")),
  );
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  // The script resolves the repository from its own location, so each run
  // works on a copy of it beside a tree of fixtures.
  // with `yaml` resolved from the repository's own install.
  function fixtureRoot(name, release) {
    const root = join(scratch, name);
    mkdirSync(join(root, "scripts", "lib"), { recursive: true });
    mkdirSync(join(root, ".github", "workflows"), { recursive: true });
    mkdirSync(join(root, "node_modules"), { recursive: true });
    for (const file of [
      "check-workflow-permissions.mjs",
      "lib/workflows.mjs",
    ]) {
      copyFileSync(resolve(here, file), join(root, "scripts", file));
    }
    symlinkSync(
      join(repoRoot, "node_modules", "yaml"),
      join(root, "node_modules", "yaml"),
    );
    writeFileSync(join(root, ".github", "workflows", "release.yaml"), release);
    return root;
  }

  const run = (root, args = []) => {
    try {
      return {
        status: 0,
        output: execFileSync(
          process.execPath,
          [join(root, "scripts", "check-workflow-permissions.mjs"), ...args],
          { encoding: "utf8", stdio: "pipe" },
        ),
      };
    } catch (error) {
      return { status: error.status, output: `${error.stdout}${error.stderr}` };
    }
  };

  it("writes the record, passes on it, and fails naming the job once a scope widens", () => {
    const root = fixtureRoot("widen", RELEASE);
    expect(run(root).status).toBe(1);
    expect(run(root, ["--write"]).status).toBe(0);
    expect(run(root)).toMatchObject({ status: 0 });
    writeFileSync(
      join(root, ".github", "workflows", "release.yaml"),
      RELEASE.replace(
        "packages: write",
        "packages: write\n      id-token: write",
      ),
    );
    const failed = run(root);
    expect(failed.status).toBe(1);
    expect(failed.output).toContain(
      "release.yaml, job `publish`: adds id-token: write",
    );
    expect(failed.output).toContain(PERMISSIONS_RECORD);
  });
});

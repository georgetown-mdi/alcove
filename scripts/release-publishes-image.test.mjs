import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  refPatternForTagFilter,
  tagFilters,
} from "./check-release-signing.mjs";
import { parseWorkflow } from "./lib/workflows.mjs";
import {
  RELEASE_WORKFLOW,
  isReleaseTag,
  publishingTags,
  unpublishedSummary,
} from "./release-publishes-image.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const SCRIPT = resolve(here, "release-publishes-image.mjs");
const PUBLISHED_IMAGES = ".github/workflows/published_images.yaml";

const PACKAGE = "ghcr.io/georgetown-mdi/alcove-sftp-relay";
const IMAGE = `${PACKAGE}:latest`;
const SUBJECT = "SFTP relay image";

const sandbox = mkdtempSync(join(tmpdir(), "release-publishes-image-"));
afterAll(() => rmSync(sandbox, { recursive: true, force: true }));

const gitEnv = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" });

let counter = 0;

// A real repository, one commit per entry of `tags`, each carrying a release
// workflow that names the package or does not, and each tagged with its name.
const repositoryWith = (tags) => {
  const root = join(sandbox, `repository-${(counter += 1)}`);
  mkdirSync(join(root, dirname(RELEASE_WORKFLOW)), { recursive: true });
  git(root, "init", "--quiet");
  for (const [tag, names] of Object.entries(tags)) {
    writeFileSync(
      join(root, RELEASE_WORKFLOW),
      names
        ? `# publishes ${PACKAGE}\non: push\n# ${tag}\n`
        : `# publishes another image\non: push\n# ${tag}\n`,
    );
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "-m", tag);
    git(root, "tag", tag);
  }
  return root;
};

const runScript = (cwd) => {
  const output = join(cwd, "..", `output-${(counter += 1)}`);
  const summary = join(cwd, "..", `summary-${counter}`);
  writeFileSync(output, "");
  writeFileSync(summary, "");
  const result = spawnSync("node", [SCRIPT, PACKAGE, IMAGE, SUBJECT], {
    cwd,
    env: { ...gitEnv, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
    encoding: "utf8",
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: readFileSync(output, "utf8"),
    summary: readFileSync(summary, "utf8"),
  };
};

describe("the decision, over a real git repository", () => {
  it("says published=false and writes the summary when no release tag names the package", () => {
    const root = repositoryWith({ "v1.0.0": false, "v1.1.0-rc.1": false });
    expect(publishingTags(PACKAGE, root)).toEqual([]);

    const run = runScript(root);
    expect(run.status).toBe(0);
    expect(run.output).toBe("published=false\n");
    const expected = unpublishedSummary(PACKAGE, IMAGE, SUBJECT);
    expect(run.summary).toBe(expected);
    expect(run.stdout).toBe(expected);
    expect(run.summary).toContain(
      `Not run: no release tag's release workflow names \`${PACKAGE}\`, so no release has published the SFTP relay image yet. This job scans \`${IMAGE}\` from the first release that does.`,
    );
  });

  it("says published=false for a repository with no tag at all", () => {
    const root = repositoryWith({});
    expect(runScript(root).output).toBe("published=false\n");
  });

  it.each(["v1.0.0", "v0.9.0-rc.1", "v2.3.4-beta.12"])(
    "says published=true when the release tag %s names the package",
    (tag) => {
      const root = repositoryWith({ [tag]: true });
      expect(publishingTags(PACKAGE, root)).toEqual([tag]);

      const run = runScript(root);
      expect(run.status).toBe(0);
      expect(run.output).toBe("published=true\n");
      expect(run.stdout).toBe(
        `Release tag ${tag} publishes the SFTP relay image.\n`,
      );
      expect(run.summary).toBe("");
    },
  );

  it("reads each tag's workflow at that tag's own commit", () => {
    const root = repositoryWith({ "v1.0.0": false, "v1.1.0": true });
    expect(publishingTags(PACKAGE, root)).toEqual(["v1.1.0"]);
  });

  it.each([
    "v1.0.0-alpha.1",
    "v1.0.0-rc",
    "v1.0.0-rc.1.2",
    "v1.0",
    "v1.0.0+build",
    "vnext",
    "v1.0.0.1",
  ])(
    "ignores the tag %s, outside the release pattern, that names the package",
    (tag) => {
      const root = repositoryWith({ [tag]: true });
      expect(publishingTags(PACKAGE, root)).toEqual([]);
      expect(runScript(root).output).toBe("published=false\n");
    },
  );

  it("is not moved by a non-version tag among release tags that do not name it", () => {
    const root = repositoryWith({ "v1.0.0": false, "v1.0.1-alpha.1": true });
    expect(publishingTags(PACKAGE, root)).toEqual([]);
  });

  it("matches the package as a fixed string", () => {
    const root = repositoryWith({ "v1.0.0": true });
    expect(
      publishingTags("ghcr.io/georgetown-mdi/alcove-sftp-relay.", root),
    ).toEqual([]);
  });

  it("fails when the directory is not a git repository", () => {
    const outside = join(sandbox, "not-a-repository");
    mkdirSync(outside);
    expect(() => publishingTags(PACKAGE, outside)).toThrow();
  });

  it("refuses a missing argument without writing an output", () => {
    const root = repositoryWith({});
    const result = spawnSync("node", [SCRIPT], {
      cwd: root,
      env: gitEnv,
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("usage:");
  });
});

describe("the images published_images.yaml asks about", () => {
  const { strategy } = parseWorkflow(
    PUBLISHED_IMAGES,
    readFileSync(resolve(repoRoot, PUBLISHED_IMAGES), "utf8"),
  ).jobs.published_image_if_released;
  const entries = strategy.matrix.include;

  it("are the SFTP relay image and the FIPS image on UBI 9", () => {
    expect(entries.map(({ image }) => image)).toEqual([
      "ghcr.io/georgetown-mdi/alcove-sftp-relay:latest",
      "ghcr.io/georgetown-mdi/alcove:latest-fips-ubi9",
    ]);
  });

  it.each(entries)(
    "names a text this tree's release workflow holds and the image contains: $publishes",
    ({ publishes, image }) => {
      expect(
        readFileSync(resolve(repoRoot, RELEASE_WORKFLOW), "utf8"),
      ).toContain(publishes);
      expect(image).toContain(publishes);
    },
  );

  it("finds a text that starts with a hyphen", () => {
    const root = repositoryWith({ "v1.0.0": true });
    writeFileSync(join(root, RELEASE_WORKFLOW), "tags: -fips-ubi9\n");
    git(root, "commit", "--quiet", "--all", "-m", "v1.1.0");
    git(root, "tag", "v1.1.0");
    expect(publishingTags("-fips-ubi9", root)).toEqual(["v1.1.0"]);
  });
});

// release.yaml is where a release tag is defined: its `on.push.tags` filters
// start the run, and the version check reads the same shape through
// taggedVersion. The script's predicate is the latter, so this fails when the
// workflow's filters and that predicate stop admitting the same tags.
describe("what a release tag is", () => {
  const workflow = parseWorkflow(
    RELEASE_WORKFLOW,
    readFileSync(resolve(repoRoot, RELEASE_WORKFLOW), "utf8"),
  );
  const filters = tagFilters(workflow);
  const translated = filters.map(refPatternForTagFilter);
  const triggers = (tag) =>
    translated.some(({ pattern }) => new RegExp(`^${pattern}$`).test(tag));

  const SAMPLES = [
    "v0.0.1",
    "v1.2.3",
    "v10.20.30",
    "v1.2.3-beta.1",
    "v1.2.3-beta.12",
    "v1.2.3-rc.1",
    "v0.9.0-rc.10",
    "1.2.3",
    "v1",
    "v1.2",
    "v1.2.3.4",
    "v1.2.3-",
    "v1.2.3-rc",
    "v1.2.3-rc.",
    "v1.2.3-rc.1.2",
    "v1.2.3-alpha.1",
    "v1.2.3-RC.1",
    "v1.2.3+build",
    "v1.2.3-rc.1+build",
    "v1.2.3x",
    "xv1.2.3",
    "vnext",
    "latest",
    "",
  ];

  it("reads a non-empty set of tag filters from the release workflow", () => {
    expect(filters.length).toBeGreaterThan(0);
    expect(translated.map(({ problem }) => problem)).toEqual(
      filters.map(() => undefined),
    );
  });

  it.each(SAMPLES)("agrees with the workflow's filters about %j", (tag) => {
    expect(isReleaseTag(tag)).toBe(triggers(tag));
  });

  it("admits a final release and each prerelease form the workflow runs on", () => {
    for (const tag of ["v1.2.3", "v1.2.3-beta.1", "v1.2.3-rc.1"]) {
      expect(triggers(tag)).toBe(true);
      expect(isReleaseTag(tag)).toBe(true);
    }
  });
});

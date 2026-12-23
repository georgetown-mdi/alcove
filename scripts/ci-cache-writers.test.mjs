import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

// Which runs save the two cache families that share the repository's Actions
// cache limit with everything else, read from the workflow files as data: the
// engine's Bazel caches, saved on staging only and never read by the build that
// ships, and the image smoke's layer cache, which no pull request writes.
//
// What it cannot see: which entries GitHub lets a run restore, and what a
// restored entry contains.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const stepsOf = (file) =>
  Object.values(
    workflowDocument(repoRoot, `${WORKFLOW_DIR}/${file}`).jobs,
  ).flatMap((job) => job.steps ?? []);
const using = (steps, prefix) =>
  steps.filter((step) => String(step.uses ?? "").startsWith(prefix));

describe("the engine workflow's Bazel caches", () => {
  const jobs = workflowDocument(
    repoRoot,
    `${WORKFLOW_DIR}/psi_engine.yaml`,
  ).jobs;

  it.each(["core", "js"])("job %s saves on staging only", (id) => {
    const { steps } = jobs[id];
    const [setup, ...otherSetups] = using(steps, "bazel-contrib/setup-bazel@");
    expect(otherSetups).toEqual([]);
    expect(setup.with["cache-save"]).toBe(
      "${{ github.ref == 'refs/heads/staging' }}",
    );
    expect(using(steps, "actions/cache@")).toEqual([]);
    const saves = using(steps, "actions/cache/save@");
    expect(saves).toHaveLength(1);
    expect(saves[0].if).toBe(
      "github.ref == 'refs/heads/staging' && steps.disk-cache.outputs.cache-hit != 'true'",
    );
  });

  it.each(["core", "js"])(
    "job %s saves the folder Bazel writes, under the key taken before npm ci",
    (id) => {
      const { steps } = jobs[id];
      const [setup] = using(steps, "bazel-contrib/setup-bazel@");
      const [restore] = using(steps, "actions/cache/restore@");
      const [save] = using(steps, "actions/cache/save@");
      expect(setup.with["disk-cache"]).toBeUndefined();
      expect(setup.with.bazelrc.trim().split("\n")).toEqual([
        "build --incompatible_strict_action_env",
        `build --disk_cache=${restore.with.path}`,
      ]);
      expect(save.with.path).toBe(restore.with.path);
      expect(restore.id).toBe("disk-cache");
      expect(save.with.key).toBe(
        "${{ steps.disk-cache.outputs.cache-primary-key }}",
      );
      expect(restore.with.key.startsWith(restore.with["restore-keys"])).toBe(
        true,
      );
      const install = steps.findIndex((step) => step.run === "npm ci");
      if (install !== -1) {
        expect(steps.indexOf(restore)).toBeLessThan(install);
      }
    },
  );
});

describe("the engine build that ships", () => {
  const steps = stepsOf("psi_engine_build.yaml");

  it("restores no cache", () => {
    const setups = using(steps, "bazel-contrib/setup-bazel@");
    expect(setups.length).toBeGreaterThan(0);
    for (const setup of setups) {
      expect(setup.with).toMatchObject({
        "bazelisk-cache": false,
        "repository-cache": false,
        "disk-cache": false,
      });
    }
    expect(using(steps, "actions/cache")).toEqual([]);
  });
});

describe("the image smoke's layer cache", () => {
  const builds = using(
    stepsOf("image_smoke.yaml"),
    "docker/build-push-action@",
  );

  it("is written by no pull request", () => {
    expect(builds.length).toBeGreaterThan(0);
    for (const build of builds) {
      expect(build.with["cache-to"]).toMatch(
        /^\$\{\{ github\.event_name != 'pull_request' && format\('type=gha,mode=max,scope=.*\) \|\| '' \}\}$/,
      );
    }
  });
});

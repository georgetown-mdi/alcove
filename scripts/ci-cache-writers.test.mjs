import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

// Which runs save to the Actions cache, whose size limit the whole repository
// shares, read from the workflow files as data: neither the engine's CI nor the
// build that ships uses it, and no pull request writes the image smoke's layer
// cache.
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

describe("the engine workflow", () => {
  it("saves and restores no cache", () => {
    const steps = stepsOf("psi_engine.yaml");
    expect(steps.length).toBeGreaterThan(0);
    expect(using(steps, "actions/cache")).toEqual([]);
    expect(using(steps, "bazel-contrib/setup-bazel@")).toEqual([]);
    for (const setup of using(steps, "actions/setup-node@")) {
      expect(setup.with.cache).toBeUndefined();
    }
  });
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
  ).filter((build) => build.with["cache-to"] !== undefined);

  it("is written by no pull request", () => {
    expect(builds.length).toBeGreaterThan(0);
    for (const build of builds) {
      expect(build.with["cache-to"]).toMatch(
        /^\$\{\{ github\.event_name != 'pull_request' && format\('type=gha,mode=max,scope=.*\) \|\| '' \}\}$/,
      );
    }
  });
});

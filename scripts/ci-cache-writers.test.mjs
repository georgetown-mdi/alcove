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

  // What runner.arch holds on each runner label.
  const archOf = {
    "ubuntu-26.04": "X64",
    "ubuntu-26.04-arm": "ARM64",
    "macos-15": "ARM64",
  };

  it.each(["20261215.1.0", ""])(
    "no leg's restore prefix matches another leg's key (image version '%s')",
    (version) => {
      const legs = ["core", "js"].flatMap((id) => {
        const { steps, strategy } = jobs[id];
        const [restore] = using(steps, "actions/cache/restore@");
        return strategy.matrix.os.map((os) => {
          expect(archOf).toHaveProperty([os]);
          const render = (template) =>
            template
              .replaceAll("${{ matrix.os }}", os)
              .replaceAll("${{ runner.arch }}", archOf[os])
              .replaceAll("${{ steps.image.outputs.version }}", version)
              .replace(/\$\{\{ hashFiles\([^)]*\) \}\}/, "hash");
          const leg = {
            name: `${id} ${os}`,
            key: render(restore.with.key),
            prefix: render(restore.with["restore-keys"]),
          };
          expect(`${leg.key}${leg.prefix}`).not.toContain("${{");
          return leg;
        });
      });
      for (const leg of legs) {
        const matched = legs.filter((other) =>
          other.key.startsWith(leg.prefix),
        );
        expect(matched.map((other) => other.name)).toEqual([leg.name]);
      }
    },
  );

  it.each(["core", "js"])(
    "job %s names the runner image in the key and not in restore-keys",
    (id) => {
      const { steps } = jobs[id];
      const [restore] = using(steps, "actions/cache/restore@");
      const image = steps.find((step) => step.id === "image");
      const version = "${{ steps.image.outputs.version }}";
      expect(image.run).toBe(
        'echo "version=$ImageVersion" >> "$GITHUB_OUTPUT"',
      );
      expect(steps.indexOf(image)).toBeLessThan(steps.indexOf(restore));
      expect(restore.with.key).toContain(
        `${restore.with["restore-keys"]}${version}-`,
      );
      expect(restore.with["restore-keys"]).not.toContain(version);
    },
  );

  it("job core builds what it tests, then saves, then tests", () => {
    const { steps } = jobs.core;
    const bazel = (command) => {
      const [step, ...others] = steps.filter((candidate) =>
        String(candidate.run ?? "").startsWith(`bazel ${command} `),
      );
      expect(others).toEqual([]);
      return {
        at: steps.indexOf(step),
        args: step.run.trim().split(/\s+/).slice(2),
      };
    };
    const build = bazel("build");
    const test = bazel("test");
    const [save] = using(steps, "actions/cache/save@");
    expect(build.args).toEqual(
      test.args.filter((arg) => arg !== "--test_output=errors"),
    );
    expect(build.at).toBeLessThan(steps.indexOf(save));
    expect(steps.indexOf(save)).toBeLessThan(test.at);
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

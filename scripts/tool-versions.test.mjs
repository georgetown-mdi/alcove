import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  WORKFLOW_DIR,
  parseWorkflow,
  readWorkflows,
  workflowDocument,
} from "./lib/workflows.mjs";

// Holds each tool version a workflow input, a step's env, or a Dockerfile ARG
// names equal to the tag of its stage in .github/tool-versions/Dockerfile, the
// file the Dependabot docker entry for /.github/tool-versions moves, since no
// Dependabot block reads those consumers. A bump there fails here until the
// same pull request moves the consumer.

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TOOL_VERSIONS_DOCKERFILE = ".github/tool-versions/Dockerfile";
const MOVE_WITH_TOOL_VERSIONS = `set it to the release ${TOOL_VERSIONS_DOCKERFILE} names`;

const toolTags = new Map(
  [
    ...readFileSync(resolve(ROOT, TOOL_VERSIONS_DOCKERFILE), "utf8").matchAll(
      /^FROM \S+:(\S+) AS (\S+)$/gm,
    ),
  ].map((match) => [match[2], match[1]]),
);

const steps = readWorkflows(ROOT).flatMap(({ path, source }) =>
  Object.values(parseWorkflow(path, source).jobs ?? {}).flatMap((job) =>
    Array.isArray(job?.steps) ? job.steps : [],
  ),
);

describe("tool versions mirrored for Dependabot", () => {
  it("names a stage for each tool, and nothing else", () => {
    expect([...toolTags.keys()]).toEqual([
      "cosign",
      "python",
      "aws-cli",
      "opentofu",
      "buildx",
    ]);
  });

  it("installs the OpenTofu release the opentofu stage names", () => {
    const versions = steps
      .filter((step) => /^opentofu\/setup-opentofu@/.test(step.uses ?? ""))
      .map((step) => step.with?.tofu_version);
    expect(versions.length).toBeGreaterThan(0);
    expect(toolTags.get("opentofu")).toMatch(/^\d+\.\d+\.\d+$/);
    for (const version of versions) {
      expect(String(version), MOVE_WITH_TOOL_VERSIONS).toBe(
        toolTags.get("opentofu"),
      );
    }
  });

  it("installs the Cosign release the cosign stage names", () => {
    const releases = steps
      .filter((step) => /^sigstore\/cosign-installer@/.test(step.uses ?? ""))
      .map((step) => step.with?.["cosign-release"])
      .filter((release) => release !== undefined);
    expect(releases.length).toBeGreaterThan(0);
    expect(toolTags.get("cosign")).toMatch(/^v\d+\.\d+\.\d+$/);
    for (const release of releases) {
      expect(String(release), MOVE_WITH_TOOL_VERSIONS).toBe(
        toolTags.get("cosign"),
      );
    }
  });

  describe("the buildx release the buildx stage names", () => {
    const isInstall = (step) => step.name === "Install buildx";
    const installs = steps.filter(isInstall);
    const usesImagetools = (step) =>
      /\bdocker\s+buildx\s+imagetools\b/.test(step.run ?? "");
    const jobsOf = (file) =>
      workflowDocument(ROOT, `${WORKFLOW_DIR}/${file}`).jobs;
    const releaseJobs = Object.entries(jobsOf("release.yaml")).filter(
      ([, job]) => job.steps?.some(usesImagetools),
    );

    it("is the version of every step that installs it", () => {
      expect(toolTags.get("buildx")).toMatch(/^\d+\.\d+\.\d+$/);
      expect(installs).toHaveLength(3);
      for (const step of installs) {
        expect(
          step.env.BUILDX_VERSION,
          `${MOVE_WITH_TOOL_VERSIONS}, with a leading v`,
        ).toBe(`v${toolTags.get("buildx")}`);
      }
    });

    it("is checked against one sha256 by one script in every step", () => {
      const checksums = installs.map((step) => step.env.BUILDX_SHA256);
      expect(new Set(checksums).size).toBe(1);
      expect(checksums[0]).toMatch(/^[0-9a-f]{64}$/);
      expect(new Set(installs.map((step) => step.run)).size).toBe(1);
    });

    it("is the only buildx release a workflow names", () => {
      const named = steps.filter(
        (step) =>
          /^docker\/setup-buildx-action@/.test(step.uses ?? "") &&
          step.with?.version !== undefined,
      );
      expect(named).toEqual([]);
    });

    it("finds the release jobs that run imagetools", () => {
      expect(releaseJobs.map(([name]) => name)).toEqual([
        "publish",
        "dockerhub",
      ]);
    });

    // scripts/buildx-digest-push.test.mjs skips without this release, so the
    // job that runs it is held to install it too.
    it.each([
      ...releaseJobs.map(([name, job]) => [name, job, usesImagetools]),
      [
        "repo-guards",
        jobsOf("static_checks.yaml")["repo-guards"],
        (step) => step.run === "npm run check:all",
      ],
    ])("is installed in the %s job before it runs", (_name, job, uses) => {
      const found = job.steps.filter(isInstall);
      expect(found).toHaveLength(1);
      expect(found[0].if).toBeUndefined();
      expect(job.steps.indexOf(found[0])).toBeLessThan(
        job.steps.findIndex(uses),
      );
    });
  });

  it("sets up the Python release the python stage names", () => {
    const versions = steps
      .filter((step) => /^actions\/setup-python@/.test(step.uses ?? ""))
      .map((step) => step.with?.["python-version"]);
    expect(versions.length).toBeGreaterThan(0);
    expect(toolTags.get("python")).toMatch(/^\d+\.\d+\.\d+$/);
    for (const version of versions) {
      expect(String(version), MOVE_WITH_TOOL_VERSIONS).toBe(
        toolTags.get("python"),
      );
    }
  });

  it("installs the AWS CLI release the aws-cli stage names", () => {
    const declared = [
      ...readFileSync(
        resolve(ROOT, ".devcontainer/Dockerfile"),
        "utf8",
      ).matchAll(/^ARG AWSCLI_VERSION=(\S+)$/gm),
    ].map((match) => match[1]);
    expect(declared).toHaveLength(1);
    expect(toolTags.get("aws-cli")).toMatch(/^\d+\.\d+\.\d+$/);
    expect(declared[0], MOVE_WITH_TOOL_VERSIONS).toBe(toolTags.get("aws-cli"));
  });
});

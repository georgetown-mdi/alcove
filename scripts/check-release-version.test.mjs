import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  agreementViolations,
  manifestVersion,
} from "./check-release-version.mjs";
import { taggedVersion } from "./lib/releaseManifest.mjs";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const SCRIPT = resolve(here, "check-release-version.mjs");

const readRoot = (relative) =>
  readFileSync(resolve(repoRoot, relative), "utf8");

const committedVersion = manifestVersion(readRoot("apps/cli/package.json"));

describe("the tag a release publishes under", () => {
  it("names the version its release-tag shape has", () => {
    expect(taggedVersion("v1.2.3")).toBe("1.2.3");
    expect(taggedVersion("v10.0.11")).toBe("10.0.11");
  });

  it("names the whole prerelease version of either prerelease form", () => {
    expect(taggedVersion("v0.9.0-beta.1")).toBe("0.9.0-beta.1");
    expect(taggedVersion("v0.9.0-rc.1")).toBe("0.9.0-rc.1");
    expect(taggedVersion("v1.0.0-rc.12")).toBe("1.0.0-rc.12");
  });

  it("names none in any other shape", () => {
    // The trigger's filters admit some of these (`-beta.0`, `-rc.01`), and the
    // rest reach the check only from a hand-run or a widened trigger -- where a
    // tag it cannot parse must fail rather than compare nothing and pass.
    for (const tag of [
      "1.2.3",
      "v1.2",
      "v1.2.3.4",
      "v0.9.0-beta",
      "v0.9.0-beta1",
      "v0.9.0-rc1",
      "v0.9.0-alpha.1",
      "v0.9.0-beta.0",
      "v0.9.0-rc.01",
      "v0.9.0-rc.1.2",
      "v0.9.0-RC.1",
      "v0.9.0+build.1",
      "release-1.2.3",
      "",
      undefined,
    ]) {
      expect(taggedVersion(tag)).toBeUndefined();
    }
  });
});

describe("the version a manifest has", () => {
  it("reads a release version", () => {
    expect(manifestVersion('{"name":"alcove","version":"0.4.2"}')).toBe(
      "0.4.2",
    );
  });

  it("reads an absent, empty, or non-string version as none", () => {
    // Each is a manifest the image build bakes nothing from, so each is the
    // same failure rather than three.
    expect(manifestVersion('{"name":"alcove"}')).toBeUndefined();
    expect(manifestVersion('{"version":""}')).toBeUndefined();
    expect(manifestVersion('{"version":null}')).toBeUndefined();
    expect(manifestVersion('{"version":2}')).toBeUndefined();
  });
});

describe("the agreement the check holds", () => {
  it("passes a tag naming the manifest's version", () => {
    expect(agreementViolations("v0.4.2", "0.4.2")).toEqual([]);
  });

  it("passes a prerelease tag naming the manifest's prerelease version", () => {
    expect(agreementViolations("v0.9.0-beta.1", "0.9.0-beta.1")).toEqual([]);
    expect(agreementViolations("v0.9.0-rc.2", "0.9.0-rc.2")).toEqual([]);
  });

  it("fails a prerelease tag over its release's manifest, and the reverse", () => {
    expect(agreementViolations("v0.9.0-beta.1", "0.9.0")).toHaveLength(1);
    expect(agreementViolations("v0.9.0", "0.9.0-rc.1")).toHaveLength(1);
    expect(agreementViolations("v0.9.0-rc.1", "0.9.0-beta.1")).toHaveLength(1);
  });

  it("fails a malformed prerelease tag even when the manifest has the same string", () => {
    for (const version of ["0.9.0-beta", "0.9.0-beta1", "0.9.0-alpha.1"]) {
      const [violation] = agreementViolations(`v${version}`, version);
      expect(violation).toContain("is not a release tag");
    }
  });

  it("fails a disagreement, naming both values", () => {
    // Naming both is the whole report: which of the two is the wrong one is the
    // maintainer's call, and a message naming one leaves the reader to go find
    // the other.
    const [violation] = agreementViolations("v0.2.0", "0.1.0");
    expect(violation).toContain("v0.2.0");
    expect(violation).toContain("0.1.0");
  });

  it("fails a manifest having no version, naming the tag", () => {
    const [violation] = agreementViolations("v0.2.0", undefined);
    expect(violation).toContain("v0.2.0");
    expect(violation).toContain("apps/cli/package.json");
  });

  it("fails a tag it cannot read a version out of", () => {
    const [violation] = agreementViolations("latest", "0.1.0");
    expect(violation).toContain("latest");
    expect(violation).toContain("0.1.0");
  });

  it("passes nothing on a prefix or suffix of a matching version", () => {
    // String equality, not containment: `v0.1.0` and `0.1.0-rc.1` name
    // different builds, and so do `v0.1.0` and `10.1.0`.
    expect(agreementViolations("v0.1.0", "0.1.0-rc.1")).toHaveLength(1);
    expect(agreementViolations("v0.1.0", "10.1.0")).toHaveLength(1);
  });
});

// The script driven as the workflow runs it, against the committed manifest.
function runCheck(tag) {
  const env = { ...process.env };
  delete env.ALCOVE_TAG;
  if (tag !== undefined) env.ALCOVE_TAG = tag;
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT], {
      cwd: repoRoot,
      encoding: "utf8",
      env,
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    return { status: error.status, stdout: error.stdout, stderr: error.stderr };
  }
}

describe("the check as the release workflow runs it", () => {
  it("passes the tag the committed manifest's version names", () => {
    const { status, stdout } = runCheck(`v${committedVersion}`);
    expect(status).toBe(0);
    expect(stdout).toContain(committedVersion);
  });

  it("fails the release when the pushed tag names another version", () => {
    // The release this check exists for: a tag pushed ahead of the manifest
    // bump, which publishes an image whose accept kit names the release before
    // it.
    const [major, minor, patch] = committedVersion.split(".");
    const bumped = `v${major}.${Number(minor) + 1}.${patch}`;
    const { status, stderr } = runCheck(bumped);
    expect(status).toBe(1);
    expect(stderr).toContain(bumped);
    expect(stderr).toContain(committedVersion);
  });

  it("refuses to pass when it is handed no tag at all", () => {
    // A step whose env assignment is dropped or renamed must not be treated as
    // a release whose versions agree.
    expect(runCheck(undefined).status).toBe(2);
    expect(runCheck("").status).toBe(2);
  });
});

describe("the release workflow's version check step", () => {
  const releaseDocument = workflowDocument(
    repoRoot,
    `${WORKFLOW_DIR}/release.yaml`,
  );
  const { jobs } = releaseDocument;
  const checkJobs = Object.keys(jobs).filter((name) =>
    (jobs[name].steps ?? []).some((step) =>
      (step.run ?? "").includes("npm run check:release-version"),
    ),
  );
  const steps = jobs[checkJobs[0]]?.steps ?? [];
  const upstream = (name) =>
    [jobs[name].needs ?? []]
      .flat()
      .flatMap((need) => [need, ...upstream(need)]);

  it("is registered as the command the workflow invokes", () => {
    expect(JSON.parse(readRoot("package.json")).scripts).toHaveProperty(
      "check:release-version",
      "node scripts/check-release-version.mjs",
    );
  });

  it("passes before any job builds an image the release publishes", () => {
    // Ahead of the build, because a check after it has already published the
    // image whose kit it was to hold: the build job pushes as it builds.
    expect(checkJobs).toHaveLength(1);
    const building = Object.keys(jobs).filter(
      (name) =>
        jobs[name].if === "${{ github.event_name == 'push' }}" &&
        (jobs[name].steps ?? []).some((step) =>
          (step.uses ?? "").startsWith("docker/build-push-action@"),
        ),
    );
    expect(building).toEqual(["scan", "build"]);
    for (const name of building) {
      expect(upstream(name)).toContain(checkJobs[0]);
    }
  });

  it("hands it the pushed tag", () => {
    // The tag arrives in the environment, which is also what keeps the ref out
    // of the `run:` line's shell.
    const step = steps.find((s) =>
      (s.run ?? "").includes("npm run check:release-version"),
    );
    expect(step.env).toEqual({ ALCOVE_TAG: "${{ github.ref_name }}" });
  });

  it("runs under a Node the workflow pins", () => {
    // That job skips the ./.github/actions/setup prologue, so without a
    // pinned Node this step would run on whatever the runner image ships.
    const nodeIndex = steps.findIndex((step) =>
      (step.uses ?? "").startsWith("actions/setup-node@"),
    );
    const checkIndex = steps.findIndex((step) =>
      (step.run ?? "").includes("npm run check:release-version"),
    );
    expect(nodeIndex).toBeGreaterThanOrEqual(0);
    expect(nodeIndex).toBeLessThan(checkIndex);
    expect(steps[nodeIndex].with["node-version"]).toBe("26");
  });
});

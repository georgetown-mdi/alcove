import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

import {
  VERIFICATION_DOC,
  certificateFlags,
  publishedCertificatePair,
} from "./check-release-signing.mjs";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

// The release workflow's Helm chart steps: the chart job packages charts/alcove
// at the tag's version, pushes it to ghcr.io and signs it there by the digest
// helm push reports; the dockerhub job pushes the same package to Docker Hub,
// refuses a digest other than ghcr.io's, and signs it there. Each step's run
// text is run under bash with helm and cosign stubbed, so what is held is the
// shell around them. What helm push prints is held against the real tool by
// scripts/helm-chart.test.mjs; a real registry and signature only a release
// shows.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const document = workflowDocument(repoRoot, `${WORKFLOW_DIR}/release.yaml`);
const chartJob = document.jobs.chart;
const chartSteps = chartJob?.steps ?? [];
const dockerhubJob = document.jobs.dockerhub;
const dockerhubSteps = dockerhubJob?.steps ?? [];
const setupHelm = parse(
  readFileSync(
    resolve(repoRoot, ".github/actions/setup-helm/action.yml"),
    "utf8",
  ),
);
const published = publishedCertificatePair(
  readFileSync(resolve(repoRoot, VERIFICATION_DOC), "utf8"),
);

const DIGEST = `sha256:${"d".repeat(64)}`;
const OTHER_DIGEST = `sha256:${"e".repeat(64)}`;

const named = (steps, name) => steps.find((step) => step.name === name);
const indexNamed = (steps, name) =>
  steps.findIndex((step) => step.name === name);

let scratch;
afterEach(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

/**
 * Runs a step's `run` under bash in a scratch directory, with `helm`, `cosign`
 * and `git` replaced by shell functions given as `stubs`. Each stub call is
 * logged as one line, "<tool> <args>". Returns the exit status, the log,
 * stderr and what the step wrote to GITHUB_OUTPUT.
 */
function runStep(step, { env = {}, stubs = {} } = {}) {
  scratch = mkdtempSync(join(tmpdir(), "release-helm-chart-"));
  const calls = join(scratch, "calls");
  const output = join(scratch, "output");
  writeFileSync(calls, "");
  writeFileSync(output, "");
  const functions = ["helm", "cosign", "git"]
    .map(
      (tool) =>
        `${tool}() { echo "${tool} $*" >>"$STUB_CALLS"; ${stubs[tool] ?? ":"}; }`,
    )
    .join("\n");
  const result = spawnSync("bash", ["-c", `${functions}\n${step.run}`], {
    cwd: scratch,
    env: {
      PATH: process.env.PATH,
      STUB_CALLS: calls,
      GITHUB_OUTPUT: output,
      RUNNER_TEMP: scratch,
      ...env,
    },
    encoding: "utf8",
  });
  return {
    status: result.status,
    stderr: result.stderr,
    calls: readFileSync(calls, "utf8").split("\n").filter(Boolean),
    output: Object.fromEntries(
      readFileSync(output, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => [
          line.slice(0, line.indexOf("=")),
          line.slice(line.indexOf("=") + 1),
        ]),
    ),
  };
}

/** The keys of a step's `env:` whose value is a `secrets.` expression. */
const secretKeys = (step) =>
  Object.entries(step.env ?? {})
    .filter(([, value]) => String(value).includes("secrets."))
    .map(([key]) => key);

/**
 * Runs a registry login step's `run` under bash with a real `helm` executable
 * first on PATH, because the step starts helm through `env -u`, which a shell
 * function stub cannot answer. The executable records its arguments, what it
 * read on standard input, and whether REGISTRY_TOKEN was in its environment.
 */
function runLogin(step, env) {
  scratch = mkdtempSync(join(tmpdir(), "release-helm-login-"));
  const bin = join(scratch, "bin");
  const recordFile = join(scratch, "record");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "helm"),
    [
      "#!/bin/bash",
      'echo "args $*" >>"$STUB_RECORD"',
      'echo "stdin $(cat)" >>"$STUB_RECORD"',
      'if [ "${REGISTRY_TOKEN+set}" = set ]; then',
      '  echo "environment with the token" >>"$STUB_RECORD"',
      "else",
      '  echo "environment without the token" >>"$STUB_RECORD"',
      "fi",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const result = spawnSync("bash", ["-c", step.run], {
    cwd: scratch,
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      STUB_RECORD: recordFile,
      ...env,
    },
    encoding: "utf8",
  });
  return {
    status: result.status,
    stderr: result.stderr,
    record: readFileSync(recordFile, "utf8").split("\n").filter(Boolean),
  };
}

const pushPrints = (digest) =>
  `printf 'Pushed: registry/alcove-chart:1.2.3\\nDigest: %s\\n' '${digest}'`;

// The release steps call GNU `touch -d @epoch`; BSD touch on macOS rejects it,
// and the workflow runs on Ubuntu.
const itOnGnuTouch = it.skipIf(process.platform !== "linux");

describe("the release workflow's chart job", () => {
  it("runs after the publish job, with the ghcr.io push and signing permissions alone", () => {
    expect([chartJob?.needs].flat()).toEqual(["publish"]);
    expect(chartJob?.permissions).toEqual({
      contents: "read",
      packages: "write",
      "id-token": "write",
    });
    expect(chartJob?.environment).toBeUndefined();
  });

  it("packages, uploads, pushes, signs and verifies, in that order", () => {
    const order = [
      "Package the chart",
      "Upload the chart package",
      "Push the chart",
      "Sign the chart",
      "Verify the chart's signature",
    ].map((name) => indexNamed(chartSteps, name));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const cosign = chartSteps.findIndex((step) =>
      (step.uses ?? "").startsWith("sigstore/cosign-installer@"),
    );
    expect(cosign).toBeGreaterThanOrEqual(0);
    expect(cosign).toBeLessThan(order[2]);
  });

  itOnGnuTouch(
    "packages the chart under the tag's version, sets its modification time to the release commit's, and reports the file, its digest and the time",
    () => {
      const step = named(chartSteps, "Package the chart");
      const result = runStep(step, {
        env: { ALCOVE_TAG: "v1.2.3-rc.1" },
        stubs: {
          helm: 'mkdir -p "$4" && printf chart >"$4/alcove-chart-1.2.3-rc.1.tgz"',
          git: "echo 1700000000",
        },
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.calls).toEqual([
        "helm package charts/alcove --destination chart-package",
        "git log -1 --format=%ct",
      ]);
      expect(result.output).toEqual({
        file: "alcove-chart-1.2.3-rc.1.tgz",
        // sha256 of "chart"
        sha256:
          "cc57fc1903e444cf6a726490b43b27ee9f87facc037f86872201847c565b45fb",
        mtime: "1700000000",
      });
      expect(
        statSync(join(scratch, "chart-package", "alcove-chart-1.2.3-rc.1.tgz"))
          .mtimeMs,
      ).toBe(1700000000 * 1000);
    },
  );

  it("refuses a package whose version is not the tag's", () => {
    const step = named(chartSteps, "Package the chart");
    const result = runStep(step, {
      env: { ALCOVE_TAG: "v1.2.3" },
      stubs: {
        helm: 'mkdir -p "$4" && printf chart >"$4/alcove-chart-1.2.2.tgz"',
      },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("did not write alcove-chart-1.2.3.tgz");
    expect(result.output).toEqual({});
  });

  it("logs in to ghcr.io in a step of its own, handing helm the token on standard input alone", () => {
    const step = named(chartSteps, "Log in to ghcr.io for helm");
    expect(step.env.REGISTRY_USERNAME).toBe("${{ github.actor }}");
    expect(step.env.REGISTRY_TOKEN).toBe("${{ secrets.GITHUB_TOKEN }}");
    expect(indexNamed(chartSteps, "Log in to ghcr.io for helm")).toBeLessThan(
      indexNamed(chartSteps, "Push the chart"),
    );
    const login = runLogin(step, {
      REGISTRY_USERNAME: "actor",
      REGISTRY_TOKEN: "token",
    });
    expect(login.status, login.stderr).toBe(0);
    expect(login.record).toEqual([
      "args registry login ghcr.io --username actor --password-stdin",
      "stdin token",
      "environment without the token",
    ]);
  });

  it("pushes to ghcr.io and reports the digest helm push prints", () => {
    const step = named(chartSteps, "Push the chart");
    expect(secretKeys(step)).toEqual([]);
    const result = runStep(step, {
      env: { CHART_FILE: "alcove-chart-1.2.3.tgz" },
      stubs: { helm: `if [ "$1" = push ]; then ${pushPrints(DIGEST)}; fi` },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([
      "helm push chart-package/alcove-chart-1.2.3.tgz oci://ghcr.io/georgetown-mdi",
    ]);
    expect(result.output).toEqual({ digest: DIGEST });
  });

  it("fails when helm push prints no digest", () => {
    const step = named(chartSteps, "Push the chart");
    const result = runStep(step, {
      env: { CHART_FILE: "alcove-chart-1.2.3.tgz" },
      stubs: { helm: `if [ "$1" = push ]; then echo Pushed; fi` },
    });
    expect(result.status).not.toBe(0);
    expect(result.output).toEqual({});
  });

  it("signs and verifies the ghcr.io chart by that digest, with the published certificate pair", () => {
    const sign = runStep(named(chartSteps, "Sign the chart"), {
      env: { CHART_DIGEST: DIGEST },
    });
    expect(sign.status, sign.stderr).toBe(0);
    expect(sign.calls).toEqual([
      `cosign sign --yes ghcr.io/georgetown-mdi/alcove-chart@${DIGEST}`,
    ]);
    const step = named(chartSteps, "Verify the chart's signature");
    const verify = runStep(step, { env: { CHART_DIGEST: DIGEST } });
    expect(verify.status, verify.stderr).toBe(0);
    expect(verify.calls).toHaveLength(1);
    expect(verify.calls[0]).toMatch(
      new RegExp(`ghcr\\.io/georgetown-mdi/alcove-chart@${DIGEST}$`),
    );
    expect(certificateFlags(step.run)).toEqual({
      identities: [published.identity],
      issuers: [published.issuer],
    });
  });
});

describe("the dockerhub job's chart steps", () => {
  it("waits for the chart job", () => {
    expect([dockerhubJob?.needs].flat()).toContain("chart");
  });

  it("installs the Helm release .github/actions/setup-helm pins", () => {
    const step = named(dockerhubSteps, "Install Helm");
    const pinned = setupHelm.runs.steps.find(
      (candidate) => candidate.name === "Install Helm",
    );
    expect(step.env).toEqual(pinned.env);
    expect(step.run.trim().split("\n")).toEqual(
      pinned.run
        .trim()
        .split("\n")
        .filter((line) => !line.includes("version --short")),
    );
  });

  it("refuses a package other than the one the chart job reported", () => {
    const step = named(
      dockerhubSteps,
      "Check the package is the one the chart job pushed",
    );
    const env = {
      CHART_FILE: "alcove-chart-1.2.3.tgz",
      // sha256 of the empty file
      CHART_SHA256:
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      CHART_DIGEST: DIGEST,
    };
    const withPackage = (content, overrides) => {
      const result = runStep(
        {
          run: `mkdir -p chart-package && printf '${content}' >chart-package/${env.CHART_FILE}\n${step.run}`,
        },
        { env: { ...env, ...overrides } },
      );
      return result.status;
    };
    expect(withPackage("", {})).toBe(0);
    expect(withPackage("changed", {})).not.toBe(0);
    expect(withPackage("", { CHART_DIGEST: "" })).not.toBe(0);
    expect(withPackage("", { CHART_SHA256: "" })).not.toBe(0);
  });

  it("pushes the chart after the images are verified, and signs and verifies it after the push", () => {
    const order = [
      "Verify each signature on Docker Hub",
      "Push the chart and compare its digest with ghcr.io's",
      "Sign the chart on Docker Hub",
      "Verify the chart's signature on Docker Hub",
    ].map((name) => indexNamed(dockerhubSteps, name));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const fetch = indexNamed(dockerhubSteps, "Fetch the chart package");
    const check = indexNamed(
      dockerhubSteps,
      "Check the package is the one the chart job pushed",
    );
    const firstLogin = dockerhubSteps.findIndex((step) =>
      (step.uses ?? "").startsWith("docker/login-action@"),
    );
    expect(fetch).toBeLessThan(check);
    expect(check).toBeLessThan(firstLogin);
  });

  it("logs in to Docker Hub in a step of its own, handing helm the token on standard input alone", () => {
    const name = "Log in to Docker Hub for the chart";
    const step = named(dockerhubSteps, name);
    expect(step.env.REGISTRY_USERNAME).toBe(
      "${{ secrets.DOCKERHUB_PUBLISH_USERNAME }}",
    );
    expect(step.env.REGISTRY_TOKEN).toBe(
      "${{ secrets.DOCKERHUB_PUBLISH_TOKEN }}",
    );
    expect(
      indexNamed(
        dockerhubSteps,
        "Check the package is the one the chart job pushed",
      ),
    ).toBeLessThan(indexNamed(dockerhubSteps, name));
    expect(indexNamed(dockerhubSteps, name)).toBeLessThan(
      indexNamed(
        dockerhubSteps,
        "Push the chart and compare its digest with ghcr.io's",
      ),
    );
    const login = runLogin(step, {
      REGISTRY_USERNAME: "publisher",
      REGISTRY_TOKEN: "token",
    });
    expect(login.status, login.stderr).toBe(0);
    expect(login.record).toEqual([
      "args registry login registry-1.docker.io --username publisher --password-stdin",
      "stdin token",
      "environment without the token",
    ]);
  });

  itOnGnuTouch(
    "pushes to Docker Hub and refuses a digest other than ghcr.io's",
    () => {
      const step = named(
        dockerhubSteps,
        "Push the chart and compare its digest with ghcr.io's",
      );
      expect(secretKeys(step)).toEqual([]);
      const env = {
        CHART_FILE: "alcove-chart-1.2.3.tgz",
        CHART_DIGEST: DIGEST,
        CHART_MTIME: "1700000000",
      };
      const withPackage = (pushed, overrides = {}) =>
        runStep(
          {
            run: `mkdir -p "$RUNNER_TEMP/chart-package" && : >"$RUNNER_TEMP/chart-package/$CHART_FILE"\n${step.run}`,
          },
          {
            env: { ...env, ...overrides },
            stubs: {
              helm: `if [ "$1" = push ]; then ${pushPrints(pushed)}; fi`,
            },
          },
        );
      const same = withPackage(DIGEST);
      expect(same.status, same.stderr).toBe(0);
      expect(same.calls).toEqual([
        `helm push ${scratch}/chart-package/alcove-chart-1.2.3.tgz oci://registry-1.docker.io/gumdi`,
      ]);
      expect(
        statSync(join(scratch, "chart-package", "alcove-chart-1.2.3.tgz"))
          .mtimeMs,
      ).toBe(1700000000 * 1000);
      const other = withPackage(OTHER_DIGEST);
      expect(other.status).not.toBe(0);
      expect(other.stderr).toContain(`not ${DIGEST}`);
    },
  );

  it("refuses a modification time that is not a number of seconds, before pushing", () => {
    const step = named(
      dockerhubSteps,
      "Push the chart and compare its digest with ghcr.io's",
    );
    for (const mtime of ["", "-1", "17e8", "$(id)", "1700000000 "]) {
      const result = runStep(step, {
        env: {
          CHART_FILE: "alcove-chart-1.2.3.tgz",
          CHART_DIGEST: DIGEST,
          CHART_MTIME: mtime,
        },
        stubs: { helm: `if [ "$1" = push ]; then ${pushPrints(DIGEST)}; fi` },
      });
      expect(result.status, `mtime '${mtime}'`).not.toBe(0);
      expect(result.stderr).toContain("::error::");
      expect(result.calls).toEqual([]);
    }
  });

  it("signs and verifies the Docker Hub chart by the ghcr.io digest, with the published certificate pair", () => {
    const env = {
      CHART_DIGEST: DIGEST,
      CHART_DOCKERHUB_REPOSITORY: dockerhubJob.env.CHART_DOCKERHUB_REPOSITORY,
    };
    expect(env.CHART_DOCKERHUB_REPOSITORY).toBe("docker.io/gumdi/alcove-chart");
    const sign = runStep(
      named(dockerhubSteps, "Sign the chart on Docker Hub"),
      {
        env,
      },
    );
    expect(sign.calls).toEqual([
      `cosign sign --yes docker.io/gumdi/alcove-chart@${DIGEST}`,
    ]);
    const step = named(
      dockerhubSteps,
      "Verify the chart's signature on Docker Hub",
    );
    const verify = runStep(step, { env });
    expect(verify.status, verify.stderr).toBe(0);
    expect(verify.calls[0]).toMatch(
      new RegExp(`docker\\.io/gumdi/alcove-chart@${DIGEST}$`),
    );
    expect(certificateFlags(step.run)).toEqual({
      identities: [published.identity],
      issuers: [published.issuer],
    });
  });
});

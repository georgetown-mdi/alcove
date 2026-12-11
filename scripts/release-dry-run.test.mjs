import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  RELEASES_DOC,
  certificateFlags,
  publishedCertificatePair,
} from "./check-release-signing.mjs";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

// The release workflow publishes on a pushed version tag; a manual dispatch,
// from any branch, runs the dry-run job instead. This holds the shape that
// keeps a dispatch from holding a write permission: the publishing jobs and the
// hosted app's production deploy run on a tag push only, and the dry-run job
// has read access alone, no publishing step, and builds with a literal
// `push: false`.
//
// What this cannot see: a `run` that publishes through a script file, such as
// `run: ./publish.sh`, since only the step's own text is read.

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");

const RELEASE_WORKFLOW = `${WORKFLOW_DIR}/release.yaml`;
const document = workflowDocument(repoRoot, RELEASE_WORKFLOW);

const TAG_PUSH_ONLY = "${{ github.event_name == 'push' }}";
const DISPATCH_ONLY = "${{ github.event_name == 'workflow_dispatch' }}";
const PUBLISHING_JOBS = [
  "publish",
  "launchers",
  "dockerhub",
  "hosted-manifest-sign",
  "hosted-manifest-publish",
  "chart",
];
const DRY_RUN_JOB = "dry-run";
const HOSTED_APP_DEPLOY_JOB = "pages";
const HOSTED_APP_JOBS = [HOSTED_APP_DEPLOY_JOB];
// The hosted app's build and its manifest run on a dispatch too, so a dry run
// proves both without deploying or signing.
const DISPATCHED_HOSTED_APP_JOBS = ["web", "hosted-manifest"];

const PUBLISHING_ACTIONS = [
  /(^|\/)login-action@/,
  /^actions\/attest/,
  /release/i,
];
const PUBLISHING_COMMANDS = [
  /\bcosign\s+sign(?![-\w])/,
  /\bcosign\s+verify(?![-\w])/,
  /\bcosign\s+copy\b/,
  /\bdocker\s+push\b/,
  /\bimagetools\s+create\b/,
  /\bgh\s+release\b/,
  /\bhelm\s+push\b/,
  /\bhelm\s+registry\s+login\b/,
  /\bgh\s+api\b.*(-X|--method)[\s=]*['"]?(POST|PUT|PATCH|DELETE)\b/i,
  /\bgh\s+api\b.*\s(-f|-F|--field|--raw-field|--input)\b/,
];

// The Docker Hub login ahead of the image pulls: the default registry, and the
// repository's pull token, which is created read-only. That scope is the
// owner's setting on Docker Hub, which nothing here can read.
const isHubPullLogin = (step) =>
  /^docker\/login-action@/.test(step.uses ?? "") &&
  step.with?.registry === undefined &&
  step.with?.password === "${{ secrets.DOCKERHUB_TOKEN }}";

/** Why a step publishes, or undefined when it does not. */
function publishes(step) {
  if (isHubPullLogin(step)) return undefined;
  const uses = step.uses ?? "";
  const run = step.run ?? "";
  const action = PUBLISHING_ACTIONS.find((pattern) => pattern.test(uses));
  if (action !== undefined) return `uses ${uses}`;
  const command = PUBLISHING_COMMANDS.find((pattern) => pattern.test(run));
  if (command !== undefined) return `runs ${command.source}`;
  return undefined;
}

/** The build-push-action steps of a job's step list. */
function buildSteps(steps) {
  return steps.filter((step) =>
    (step.uses ?? "").startsWith("docker/build-push-action@"),
  );
}

/** The `scope` of a gha cache spec; the unnamed default scope is "default". */
function cacheScope(spec) {
  return /(?:^|,)scope=([^,]+)/.exec(spec ?? "")?.[1] ?? "default";
}

const dryRun = document.jobs[DRY_RUN_JOB];
const dryRunSteps = dryRun?.steps ?? [];

const SFTP_RELAY_DOCKERFILE = "packages/sftp-relay/Dockerfile";
const SFTP_RELAY_REPOSITORY = "ghcr.io/georgetown-mdi/alcove-sftp-relay";

describe("the release workflow's dry run", () => {
  it("is triggered by a pushed release or prerelease tag and by a manual dispatch alone", () => {
    expect(Object.keys(document.on).sort()).toEqual([
      "push",
      "workflow_dispatch",
    ]);
    expect(document.on.push.tags).toEqual([
      "v[0-9]+.[0-9]+.[0-9]+",
      "v[0-9]+.[0-9]+.[0-9]+-beta.[0-9]+",
      "v[0-9]+.[0-9]+.[0-9]+-rc.[0-9]+",
    ]);
  });

  for (const job of PUBLISHING_JOBS) {
    it(`runs the ${job} job on a tag push only`, () => {
      expect(document.jobs[job]?.if).toBe(TAG_PUSH_ONLY);
    });
  }

  // The production deploy of the hosted app follows the published images, so
  // a tag the publish job refuses deploys nothing; release-line.test.mjs holds
  // the newest-line half of its condition.
  for (const job of HOSTED_APP_JOBS) {
    it(`runs the ${job} job on a tag push only`, () => {
      expect(document.jobs[job]?.if).toBe(
        "${{ github.event_name == 'push' && (needs.release-line.outputs.newest == 'true' || needs.release-line.outputs.prerelease == 'true') }}",
      );
    });
  }

  it("decides the release line on a tag push only", () => {
    expect(document.jobs["release-line"]?.if).toBe(TAG_PUSH_ONLY);
  });

  it("deploys the hosted app only after the publish job succeeds and the manifest is signed", () => {
    const deploy = document.jobs[HOSTED_APP_DEPLOY_JOB];
    expect([deploy?.needs].flat()).toContain("publish");
    expect([deploy?.needs].flat()).toContain("hosted-manifest-sign");
    expect(deploy?.environment).toBe("Production");
  });

  for (const job of DISPATCHED_HOSTED_APP_JOBS) {
    it(`runs the ${job} job on a tag push and a dispatch alike, read-only`, () => {
      expect(document.jobs[job]).toBeDefined();
      expect(document.jobs[job].if).toBeUndefined();
      expect(document.jobs[job].permissions).toEqual({ contents: "read" });
    });
  }

  it("has no publishing step in the manifest job a dispatch runs", () => {
    const steps = document.jobs["hosted-manifest"]?.steps ?? [];
    expect(steps.length).toBeGreaterThan(0);
    const found = steps
      .map((step) => ({ name: step.name ?? step.uses, why: publishes(step) }))
      .filter(({ why }) => why !== undefined);
    expect(found).toEqual([]);
  });

  it("runs the Docker Hub copy in the Release environment", () => {
    expect(document.jobs.dockerhub?.environment).toBe("Release");
  });

  it("runs the dry-run job on a manual dispatch only", () => {
    expect(dryRun?.if).toBe(DISPATCH_ONLY);
  });

  it("keeps the test job read-only", () => {
    const permissions = document.jobs.test?.permissions;
    if (permissions === undefined) {
      expect(document.permissions).toEqual({ contents: "read" });
    } else {
      expect(permissions).toEqual({ contents: "read" });
    }
  });

  it("gives the dry-run job read access to the repository and nothing else", () => {
    expect(dryRun?.permissions).toEqual({ contents: "read" });
  });

  it("has no publishing login, attest, sign, verify, push or release step in the dry-run job", () => {
    expect(dryRunSteps.length).toBeGreaterThan(0);
    const found = dryRunSteps
      .map((step) => ({ name: step.name ?? step.uses, why: publishes(step) }))
      .filter(({ why }) => why !== undefined);
    expect(found).toEqual([]);
  });

  it("builds with a literal `push: false` in every dry-run build step", () => {
    const builds = dryRunSteps.filter((step) =>
      (step.uses ?? "").startsWith("docker/build-push-action@"),
    );
    expect(builds.length).toBe(3);
    for (const step of builds) {
      expect(step.with?.push).toBe(false);
    }
  });

  it("builds the SFTP relay image for both platforms", () => {
    const relayBuilds = buildSteps(dryRunSteps).filter(
      (step) => step.with?.file === SFTP_RELAY_DOCKERFILE,
    );
    expect(relayBuilds).toHaveLength(1);
    expect(relayBuilds[0].with?.platforms).toBe("linux/amd64,linux/arm64");
  });

  it("pushes nothing to a registry from a dry-run build", () => {
    for (const step of buildSteps(dryRunSteps)) {
      expect(step.with?.outputs ?? "").not.toMatch(/type=registry/);
      expect(step.with).not.toHaveProperty("push-by-digest");
    }
  });

  it("keeps the dry-run build cache scopes apart from every publish step's", () => {
    const publishScopes = new Set();
    for (const job of PUBLISHING_JOBS) {
      for (const step of buildSteps(document.jobs[job]?.steps ?? [])) {
        publishScopes.add(cacheScope(step.with?.["cache-from"]));
        publishScopes.add(cacheScope(step.with?.["cache-to"]));
      }
    }
    expect(publishScopes.size).toBeGreaterThan(0);
    for (const step of buildSteps(dryRunSteps)) {
      for (const input of ["cache-from", "cache-to"]) {
        expect(step.with?.[input]).toBeDefined();
        expect(publishScopes).not.toContain(cacheScope(step.with[input]));
      }
    }
  });
});

// The Docker Hub copy is signed in place: the dockerhub job copies each image,
// signs the copy by its docker.io digest reference under the release identity,
// and verifies it there with the command docs/RELEASES.md publishes. The sign
// and verify steps are run under a cosign stub, so what is held is the
// references they pass. What this cannot see is whether the signature cosign
// writes on Docker Hub is one `cosign verify` finds there; the verify step is
// what a real release fails on.
describe("the Docker Hub copy's signature", () => {
  const dockerhub = document.jobs.dockerhub;
  const steps = dockerhub?.steps ?? [];
  const publishSteps = document.jobs.publish?.steps ?? [];
  const COPIED_DIGESTS = {
    DEFAULT_DIGEST: "${{ needs.publish.outputs.digest }}",
    FIPS_DIGEST: "${{ needs.publish.outputs.fips_digest }}",
    SFTP_RELAY_DIGEST: "${{ needs.publish.outputs.sftp_relay_digest }}",
  };
  const REPOSITORIES = {
    GHCR_REPOSITORY: "ghcr.io/georgetown-mdi/alcove",
    DOCKERHUB_REPOSITORY: "docker.io/gumdi/alcove",
    SFTP_RELAY_GHCR_REPOSITORY: SFTP_RELAY_REPOSITORY,
    SFTP_RELAY_DOCKERHUB_REPOSITORY: "docker.io/gumdi/alcove-sftp-relay",
    CHART_DOCKERHUB_REPOSITORY: "docker.io/gumdi/alcove-chart",
  };
  const DIGESTS = {
    DEFAULT_DIGEST: `sha256:${"a".repeat(64)}`,
    FIPS_DIGEST: `sha256:${"b".repeat(64)}`,
    SFTP_RELAY_DIGEST: `sha256:${"c".repeat(64)}`,
  };
  const EXPECTED_REFERENCES = [
    `docker.io/gumdi/alcove@${DIGESTS.DEFAULT_DIGEST}`,
    `docker.io/gumdi/alcove@${DIGESTS.FIPS_DIGEST}`,
    `docker.io/gumdi/alcove-sftp-relay@${DIGESTS.SFTP_RELAY_DIGEST}`,
  ];
  const published = publishedCertificatePair(
    readFileSync(resolve(repoRoot, RELEASES_DOC), "utf8"),
  );

  const indexOf = (predicate) => steps.findIndex(predicate);
  const runs = (pattern) => (step) => pattern.test(step.run ?? "");
  const imageCopy = indexOf(runs(/\bimagetools\s+create\b/));
  const sign = indexOf(runs(/\bcosign\s+sign(?![-\w])/));
  const verify = indexOf(runs(/\bcosign\s+verify(?![-\w])/));
  const isCosignInstall = (step) =>
    (step.uses ?? "").startsWith("sigstore/cosign-installer@");
  const cosignInstall = indexOf(isCosignInstall);

  /**
   * The step's run under bash, with cosign stubbed to log its last argument,
   * the reference. Returns the exit status and the references logged.
   */
  function referencesCosignIsGiven(step, digests) {
    const scratch = mkdtempSync(join(tmpdir(), "release-dockerhub-"));
    const log = join(scratch, "cosign");
    writeFileSync(log, "");
    const stub = 'cosign() { echo "${@: -1}" >>"$ALCOVE_COSIGN_LOG"; }\n';
    const result = spawnSync("bash", ["-c", stub + step.run], {
      env: {
        PATH: process.env.PATH,
        ALCOVE_COSIGN_LOG: log,
        ...REPOSITORIES,
        ...digests,
      },
      encoding: "utf8",
    });
    const references = readFileSync(log, "utf8").split("\n").filter(Boolean);
    rmSync(scratch, { recursive: true, force: true });
    return { status: result.status, references };
  }

  it("copies the images by the digests the publish job signed", () => {
    expect(imageCopy).toBeGreaterThanOrEqual(0);
    expect(steps[imageCopy].env).toMatchObject(COPIED_DIGESTS);
  });

  it("signs each docker.io digest reference after the image copy and before the verify step", () => {
    expect(imageCopy).toBeGreaterThanOrEqual(0);
    expect(sign).toBeGreaterThan(imageCopy);
    expect(sign).toBeLessThan(verify);
    const step = steps[sign];
    expect(step.run).toMatch(/\bcosign\s+sign\s+--yes\s+"\$\{reference\}"/);
    expect(step.run).toContain("set -euo pipefail");
    expect(step.env).toEqual(COPIED_DIGESTS);
    expect(referencesCosignIsGiven(step, DIGESTS)).toEqual({
      status: 0,
      references: EXPECTED_REFERENCES,
    });
  });

  it("fails on a missing digest output rather than signing a bare repository", () => {
    const { status, references } = referencesCosignIsGiven(steps[sign], {
      ...DIGESTS,
      SFTP_RELAY_DIGEST: "",
    });
    expect(status).not.toBe(0);
    expect(references).toEqual(EXPECTED_REFERENCES.slice(0, 2));
  });

  it("verifies each signature on Docker Hub after it is made", () => {
    expect(sign).toBeGreaterThan(imageCopy);
    expect(verify).toBeGreaterThan(sign);
    const step = steps[verify];
    expect(step.env).toEqual(COPIED_DIGESTS);
    expect(referencesCosignIsGiven(step, DIGESTS)).toEqual({
      status: 0,
      references: EXPECTED_REFERENCES,
    });
    const flags = certificateFlags(step.run);
    expect(published.identity).toBeDefined();
    expect(published.issuer).toBeDefined();
    expect(flags.identities).toEqual([published.identity]);
    expect(flags.issuers).toEqual([published.issuer]);
  });

  it("names the repositories the copy runs between", () => {
    expect(dockerhub?.env).toEqual(REPOSITORIES);
  });

  it("installs Cosign before anything is written to Docker Hub", () => {
    expect(cosignInstall).toBeGreaterThanOrEqual(0);
    expect(cosignInstall).toBeLessThan(imageCopy);
  });

  it("holds read access to the ghcr.io package, the OIDC token it signs with, and the attestation store write, nothing else", () => {
    expect(dockerhub?.permissions).toEqual({
      packages: "read",
      "id-token": "write",
      attestations: "write",
    });
  });

  it("pins one cosign release in every installer step of the workflow", () => {
    const installers = Object.values(document.jobs)
      .flatMap((job) => job.steps ?? [])
      .filter(isCosignInstall);
    expect([...publishSteps, ...steps].filter(isCosignInstall)).toHaveLength(2);
    expect(installers).toHaveLength(4);
    const releases = installers.map((step) => step.with?.["cosign-release"]);
    expect(releases[0]).toMatch(/^v\d+\.\d+\.\d+$/);
    expect(new Set(releases)).toEqual(new Set([releases[0]]));
  });
});

// The SFTP relay's image is published to a ghcr.io package of its own by the
// publish job, scanned with the other images before the login, then pushed,
// signed and verified by its digest under the published identity, and
// attested, before the job ends, and then copied to Docker Hub with the Alcove
// images. check-release-signing.mjs holds the ordering rule for every pushed
// image; this holds that the relay image is one of them, under its own
// repository name. Whether the package grants this repository
// write access is the owner's setting on ghcr.io, which nothing here can read.
describe("the SFTP relay image's release", () => {
  const steps = document.jobs.publish?.steps ?? [];
  const published = publishedCertificatePair(
    readFileSync(resolve(repoRoot, RELEASES_DOC), "utf8"),
  );
  const indexOf = (predicate) => steps.findIndex(predicate);
  const isRelayBuild = (step) =>
    (step.uses ?? "").startsWith("docker/build-push-action@") &&
    step.with?.file === SFTP_RELAY_DOCKERFILE;

  const push = indexOf(
    (step) => isRelayBuild(step) && step.with?.push === true,
  );
  const pushId = steps[push]?.id;
  const digestReference = `${SFTP_RELAY_REPOSITORY}@\${{ steps.${pushId}.outputs.digest }}`;
  const relaySign = indexOf(
    (step) =>
      /\bcosign\s+sign(?![-\w])/.test(step.run ?? "") &&
      (step.run ?? "").includes(digestReference),
  );
  const relayVerify = indexOf(
    (step) =>
      /\bcosign\s+verify(?![-\w])/.test(step.run ?? "") &&
      (step.run ?? "").includes(digestReference),
  );
  const relayAttest = indexOf(
    (step) =>
      (step.uses ?? "").startsWith("actions/attest-build-provenance@") &&
      step.with?.["subject-name"] === SFTP_RELAY_REPOSITORY,
  );
  const registryLogin = indexOf(
    (step) =>
      /^docker\/login-action@/.test(step.uses ?? "") &&
      step.with?.registry === "ghcr.io",
  );

  it("builds the image from packages/sftp-relay/Dockerfile for both platforms and pushes it", () => {
    expect(push).toBeGreaterThanOrEqual(0);
    expect(pushId).toMatch(/^[A-Za-z_][\w-]*$/);
    expect(steps[push].with?.platforms).toBe("linux/amd64,linux/arm64");
    expect(steps[push].with?.context).toBe(".");
  });

  it("tags it in the relay's own ghcr.io package, under the default image's tag rules", () => {
    const tags = steps[push]?.with?.tags ?? "";
    const metaId = /^\$\{\{ steps\.([\w-]+)\.outputs\.tags \}\}$/.exec(
      tags,
    )?.[1];
    expect(metaId).toBeDefined();
    const relayMeta = steps.find((step) => step.id === metaId);
    const defaultMeta = steps.find((step) => step.id === "meta");
    expect(relayMeta?.uses).toBe(defaultMeta?.uses);
    expect(relayMeta?.with?.images).toBe(SFTP_RELAY_REPOSITORY);
    expect(defaultMeta?.with?.images).toBe("ghcr.io/georgetown-mdi/alcove");
    expect(relayMeta?.with?.tags).toBe(defaultMeta?.with?.tags);
    expect(relayMeta?.with?.flavor).toBe(defaultMeta?.with?.flavor);
  });

  it("builds from a Dockerfile whose every base is pinned by digest", () => {
    const dockerfile = readFileSync(
      resolve(repoRoot, SFTP_RELAY_DOCKERFILE),
      "utf8",
    );
    const bases = [...dockerfile.matchAll(/^FROM\s+(\S+)/gm)].map(
      (match) => match[1],
    );
    expect(bases.length).toBeGreaterThan(0);
    for (const base of bases) {
      expect(base).toMatch(/^[^@\s]+@sha256:[0-9a-f]{64}$/);
    }
  });

  it("signs, verifies and attests the pushed image by its digest, in that order, before the job ends", () => {
    expect(relaySign).toBeGreaterThan(push);
    expect(relayVerify).toBeGreaterThan(relaySign);
    expect(relayAttest).toBeGreaterThan(relayVerify);
    expect(steps[relaySign].run).toMatch(
      /\bcosign\s+sign\s+--yes\s+\\\s*\n\s*ghcr\.io\/georgetown-mdi\/alcove-sftp-relay@\$\{\{ steps\.[\w-]+\.outputs\.digest \}\}\s*$/,
    );
    expect(steps[relayAttest].with?.["subject-digest"]).toBe(
      `\${{ steps.${pushId}.outputs.digest }}`,
    );
    const nextBuild = steps.findIndex(
      (step, index) =>
        index > push &&
        (step.uses ?? "").startsWith("docker/build-push-action@"),
    );
    if (nextBuild !== -1) expect(nextBuild).toBeGreaterThan(relayAttest);
  });

  it("verifies the signature with the command docs/RELEASES.md publishes", () => {
    const flags = certificateFlags(steps[relayVerify]?.run ?? "");
    expect(published.identity).toBeDefined();
    expect(published.issuer).toBeDefined();
    expect(flags.identities).toEqual([published.identity]);
    expect(flags.issuers).toEqual([published.issuer]);
  });

  it("scans a build of the image before the job logs in to ghcr.io", () => {
    const scanBuild = indexOf(
      (step) => isRelayBuild(step) && step.with?.push === false,
    );
    expect(scanBuild).toBeGreaterThanOrEqual(0);
    expect(steps[scanBuild].with?.load).toBe(true);
    const candidate = steps[scanBuild].with?.tags;
    const scan = indexOf(
      (step) =>
        (step.uses ?? "").startsWith("aquasecurity/trivy-action@") &&
        step.with?.["image-ref"] === candidate,
    );
    expect(scan).toBeGreaterThan(scanBuild);
    expect(registryLogin).toBeGreaterThan(scan);
    expect(steps[scan].with?.["exit-code"]).toBe("1");
  });

  it("hands its digest to the dockerhub job, which copies it to Docker Hub", () => {
    expect(document.jobs.publish?.outputs?.sftp_relay_digest).toBe(
      `\${{ steps.${pushId}.outputs.digest }}`,
    );
    const copy = (document.jobs.dockerhub?.steps ?? []).find((step) =>
      /\bimagetools\s+create\b/.test(step.run ?? ""),
    );
    expect(copy?.env?.SFTP_RELAY_DIGEST).toBe(
      "${{ needs.publish.outputs.sftp_relay_digest }}",
    );
    expect(copy?.run).toContain(
      'copy_and_compare "${SFTP_RELAY_GHCR_REPOSITORY}" "${SFTP_RELAY_DOCKERHUB_REPOSITORY}" "${SFTP_RELAY_DIGEST}" ""',
    );
  });

  it("names the relay's package on both registries in docs/RELEASES.md's verification commands", () => {
    const doc = readFileSync(resolve(repoRoot, RELEASES_DOC), "utf8");
    for (const repository of [
      "docker\\.io\\/gumdi\\/alcove-sftp-relay",
      "ghcr\\.io\\/georgetown-mdi\\/alcove-sftp-relay",
    ]) {
      expect(doc).toMatch(
        new RegExp(
          `cosign verify \\\\\\n(?:\\s+--certificate-[^\\n]+\\\\\\n){2}\\s+${repository}:X\\.Y\\.Z\\n`,
        ),
      );
    }
    expect(doc).toContain(
      "gh attestation verify oci://ghcr.io/georgetown-mdi/alcove-sftp-relay@sha256:...",
    );
  });
});

// Each image's build provenance attestation is pushed to both registries beside
// its signature: by the publish job to ghcr.io, and in place by the dockerhub
// job to Docker Hub, each read back with the command docs/RELEASES.md
// publishes in a job that no other job waits for. check-release-signing.mjs
// holds that a registry attestation is read back there; this holds that all six
// are made, by which action and with which subject, and the read-back job's
// shape. Whether the registry accepts the push, and whether cosign finds the
// attestation there, only a release shows: the read-back steps are what fail it.
describe("the provenance attestations in the registries", () => {
  const ATTEST_ACTION =
    "actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8";
  const PREDICATE_TYPE = "https://slsa.dev/provenance/v1";
  const READ_BACK_JOB = "verify-registry-attestations";
  const publishSteps = document.jobs.publish?.steps ?? [];
  const dockerhubSteps = document.jobs.dockerhub?.steps ?? [];
  const isAttest = (step) =>
    (step.uses ?? "").startsWith("actions/attest-build-provenance@");
  const isReadBack = (step) =>
    /\bcosign\s+verify-attestation\b/.test(step.run ?? "");
  const published = publishedCertificatePair(
    readFileSync(resolve(repoRoot, RELEASES_DOC), "utf8"),
  );

  /** Every `--type` value a run text passes. */
  const predicateTypes = (run) =>
    [...(run ?? "").matchAll(/--type\s+(\S+)/g)].map((match) => match[1]);

  it("pushes every image attestation to the registry with the pinned action, and creates no storage record", () => {
    const attests = [...publishSteps, ...dockerhubSteps].filter(isAttest);
    expect(attests).toHaveLength(6);
    for (const step of attests) {
      expect(step.uses).toBe(ATTEST_ACTION);
      expect(step.with?.["push-to-registry"]).toBe(true);
      expect(step.with?.["create-storage-record"]).toBe(false);
      expect(step.with?.["predicate-type"]).toBeUndefined();
    }
  });

  it("attests each ghcr.io image by its pushed digest under its ghcr.io name", () => {
    const attests = publishSteps.filter(isAttest);
    expect(
      attests.map((step) => [
        step.with?.["subject-name"],
        step.with?.["subject-digest"],
      ]),
    ).toEqual([
      ["ghcr.io/georgetown-mdi/alcove", "${{ steps.build.outputs.digest }}"],
      [
        "ghcr.io/georgetown-mdi/alcove",
        "${{ steps.build_fips.outputs.digest }}",
      ],
      [SFTP_RELAY_REPOSITORY, "${{ steps.build_sftp_relay.outputs.digest }}"],
    ]);
  });

  it("reads no attestation back in the job that pushes it, so a failing read-back stops no push", () => {
    expect(publishSteps.filter(isReadBack)).toEqual([]);
    expect(dockerhubSteps.filter(isReadBack)).toEqual([]);
  });

  describe("the job reading every attestation back", () => {
    const readBackJob = document.jobs[READ_BACK_JOB];
    const readBackSteps = readBackJob?.steps ?? [];
    const runningReadBacks = readBackSteps.filter(isReadBack);
    const DIGESTS = {
      digest: `sha256:${"a".repeat(64)}`,
      fips_digest: `sha256:${"b".repeat(64)}`,
      sftp_relay_digest: `sha256:${"c".repeat(64)}`,
    };

    /** The read-back step's run under bash, cosign stubbed, digests filled in. */
    function callsOf(step) {
      const scratch = mkdtempSync(join(tmpdir(), "release-read-back-"));
      const log = join(scratch, "cosign");
      writeFileSync(log, "");
      const stub = 'cosign() { echo "$1 ${@: -1}" >>"$ALCOVE_COSIGN_LOG"; }\n';
      const run = step.run.replace(
        /\$\{\{ needs\.publish\.outputs\.(\w+) \}\}/g,
        (_, output) => DIGESTS[output],
      );
      const result = spawnSync("bash", ["-c", stub + run], {
        env: { PATH: process.env.PATH, ALCOVE_COSIGN_LOG: log },
        encoding: "utf8",
      });
      const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
      rmSync(scratch, { recursive: true, force: true });
      return { status: result.status, calls };
    }

    it("waits for the publish, Docker Hub and release-line jobs, and no job waits for it", () => {
      expect(readBackJob?.name).toBe(
        "Read back the registry attestations and signatures",
      );
      expect([readBackJob?.needs].flat().sort()).toEqual([
        "dockerhub",
        "publish",
        "release-line",
      ]);
      expect(readBackJob?.if).toBe(document.jobs.dockerhub?.if);
      for (const [id, job] of Object.entries(document.jobs)) {
        expect([job?.needs ?? []].flat(), `job ${id}`).not.toContain(
          READ_BACK_JOB,
        );
      }
    });

    it("reads the repository and nothing else, with no environment, login or secret", () => {
      expect(readBackJob?.permissions).toEqual({ contents: "read" });
      expect(readBackJob?.environment).toBeUndefined();
      expect(JSON.stringify(readBackJob)).not.toContain("secrets.");
      expect(
        readBackSteps.filter((step) =>
          (step.uses ?? "").startsWith("docker/login-action@"),
        ),
      ).toEqual([]);
    });

    it("installs Cosign before the first read-back", () => {
      const install = readBackSteps.findIndex((step) =>
        (step.uses ?? "").startsWith("sigstore/cosign-installer@"),
      );
      expect(install).toBeGreaterThanOrEqual(0);
      expect(install).toBeLessThan(readBackSteps.findIndex(isReadBack));
    });

    it("reads each attestation back, and each signature again after it, with the published commands", () => {
      expect(runningReadBacks).toHaveLength(4);
      for (const step of runningReadBacks) {
        expect(step.run).toContain("set -euo pipefail");
        expect(step.run).not.toMatch(/\bcosign\s+sign(?![-\w])/);
        expect(predicateTypes(step.run)).toEqual([PREDICATE_TYPE]);
        const flags = certificateFlags(step.run);
        expect(new Set(flags.identities)).toEqual(
          new Set([published.identity]),
        );
        expect(new Set(flags.issuers)).toEqual(new Set([published.issuer]));
        expect(step.run.search(/\bcosign\s+verify-attestation\b/)).toBeLessThan(
          step.run.search(/\bcosign\s+verify(?![-\w])/),
        );
      }
    });

    it("names every attested image on both registries by the digest the publish job exposes", () => {
      const calls = runningReadBacks.flatMap((step) => {
        const { status, calls: stepCalls } = callsOf(step);
        expect(status).toBe(0);
        return stepCalls;
      });
      const references = [
        `ghcr.io/georgetown-mdi/alcove@${DIGESTS.digest}`,
        `ghcr.io/georgetown-mdi/alcove@${DIGESTS.fips_digest}`,
        `${SFTP_RELAY_REPOSITORY}@${DIGESTS.sftp_relay_digest}`,
        `docker.io/gumdi/alcove@${DIGESTS.digest}`,
        `docker.io/gumdi/alcove@${DIGESTS.fips_digest}`,
        `docker.io/gumdi/alcove-sftp-relay@${DIGESTS.sftp_relay_digest}`,
      ];
      expect(calls).toEqual(
        references.flatMap((reference) => [
          `verify-attestation ${reference}`,
          `verify ${reference}`,
        ]),
      );
    });
  });

  it("attests each Docker Hub copy in place, after its signature is verified there", () => {
    const signatureVerify = dockerhubSteps.findIndex((step) =>
      /\bcosign\s+verify(?![-\w])/.test(step.run ?? ""),
    );
    const attests = dockerhubSteps
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => isAttest(step));
    expect(attests).toHaveLength(3);
    for (const { index } of attests) {
      expect(index).toBeGreaterThan(signatureVerify);
    }
    expect(
      attests.map(({ step }) => [
        step.with?.["subject-name"],
        step.with?.["subject-digest"],
      ]),
    ).toEqual([
      [
        "${{ env.DOCKERHUB_REPOSITORY }}",
        "${{ needs.publish.outputs.digest }}",
      ],
      [
        "${{ env.DOCKERHUB_REPOSITORY }}",
        "${{ needs.publish.outputs.fips_digest }}",
      ],
      [
        "${{ env.SFTP_RELAY_DOCKERHUB_REPOSITORY }}",
        "${{ needs.publish.outputs.sftp_relay_digest }}",
      ],
    ]);
    expect(document.jobs.dockerhub?.env).toMatchObject({
      DOCKERHUB_REPOSITORY: "docker.io/gumdi/alcove",
      SFTP_RELAY_DOCKERHUB_REPOSITORY: "docker.io/gumdi/alcove-sftp-relay",
    });
  });

  it("publishes the attestation check for each image on both registries in docs/RELEASES.md", () => {
    const doc = readFileSync(resolve(repoRoot, RELEASES_DOC), "utf8");
    for (const repository of [
      "docker\\.io\\/gumdi\\/alcove",
      "ghcr\\.io\\/georgetown-mdi\\/alcove",
      "docker\\.io\\/gumdi\\/alcove-sftp-relay",
      "ghcr\\.io\\/georgetown-mdi\\/alcove-sftp-relay",
    ]) {
      expect(doc).toMatch(
        new RegExp(
          `cosign verify-attestation \\\\\\n\\s+--type https:\\/\\/slsa\\.dev\\/provenance\\/v1 \\\\\\n(?:\\s+--certificate-[^\\n]+\\\\\\n){2}\\s+${repository}:X\\.Y\\.Z\\n`,
        ),
      );
    }
  });
});

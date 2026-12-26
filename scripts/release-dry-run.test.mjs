import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { describe, expect, it } from "vitest";

import {
  RELEASES_DOC,
  certificateFlags,
  publishedCertificatePair,
} from "./check-release-signing.mjs";
import { ubi9Labels } from "./fips-ubi9-labels.mjs";
import { basePin } from "./generate-os-package-attribution.mjs";
import {
  IMAGE_SCAN_ACTION,
  IMAGE_SCAN_ACTION_FILE,
  WORKFLOW_DIR,
  parseWorkflow,
  readWorkflows,
  workflowDocument,
} from "./lib/workflows.mjs";
import { RELEASE_ARTIFACTS } from "./release-read-back.mjs";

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
  "build",
  "publish",
  "setup-scripts",
  "dockerhub",
  "hosted-manifest-sign",
  "hosted-manifest-publish",
  "chart",
];
// The job ahead of the publishing ones that writes nothing. The scan job,
// which reads what the build job pushed, runs under a condition of its own.
const GATING_JOBS = ["prepare"];
const DRY_RUN_JOB = "dry-run";
const HOSTED_APP_DEPLOY_JOB = "pages";
const HOSTED_APP_JOBS = [HOSTED_APP_DEPLOY_JOB];
// The test suites, the hosted app's build, its manifest and the SBOM run on a
// dispatch too, so a dry run proves them without deploying or signing.
const DISPATCHED_JOBS = ["cli", "web", "hosted-manifest", "sbom"];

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
const ALCOVE_REPOSITORY = "ghcr.io/georgetown-mdi/alcove";
const SFTP_RELAY_REPOSITORY = "ghcr.io/georgetown-mdi/alcove-sftp-relay";
const IMAGE_FILES = [
  ["default", "Dockerfile"],
  ["fips", "Dockerfile.fips"],
  ["sftp_relay", SFTP_RELAY_DOCKERFILE],
];
// The image the build job's fips legs build after their own.
const UBI9_IMAGE = "fips_ubi9";
const UBI9_PIN_FILE = "support/fips-ubi9/Dockerfile";

/**
 * A matrix job's legs as `[image, arch, <property>, runner]`, with each
 * `include` entry applied to the legs whose image or arch it names.
 */
function legsOf(job, property = "file") {
  expect(document.jobs[job]?.["runs-on"]).toBe("${{ matrix.runner }}");
  const {
    image: images,
    arch: arches,
    include,
  } = document.jobs[job].strategy.matrix;
  return images.flatMap((image) =>
    arches.map((arch) => {
      const leg = Object.assign(
        { image, arch },
        ...include.filter((entry) =>
          entry.image === undefined
            ? entry.arch === arch
            : entry.image === image,
        ),
      );
      return [leg.image, leg.arch, leg[property], leg.runner];
    }),
  );
}

const digestOf = (text) =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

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

  for (const job of [...GATING_JOBS, ...PUBLISHING_JOBS]) {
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

  for (const job of DISPATCHED_JOBS) {
    it(`runs the ${job} job on a tag push and a dispatch alike, read-only`, () => {
      expect(document.jobs[job]).toBeDefined();
      expect(document.jobs[job].if).toBeUndefined();
      expect(document.jobs[job].permissions).toEqual({ contents: "read" });
    });
  }

  it.each(DISPATCHED_JOBS)(
    "has no publishing step in the %s job a dispatch runs",
    (id) => {
      const job = document.jobs[id];
      const steps =
        job.uses === undefined
          ? job.steps
          : Object.values(
              workflowDocument(repoRoot, job.uses.replace(/^\.\//, "")).jobs,
            ).flatMap((called) => called.steps);
      expect(steps.length).toBeGreaterThan(0);
      const found = steps
        .map((step) => ({ name: step.name ?? step.uses, why: publishes(step) }))
        .filter(({ why }) => why !== undefined);
      expect(found).toEqual([]);
    },
  );

  it("runs the Docker Hub copy in the Release environment", () => {
    expect(document.jobs.dockerhub?.environment).toBe("Release");
  });

  it("runs the dry-run job on a manual dispatch only", () => {
    expect(dryRun?.if).toBe(DISPATCH_ONLY);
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
    const builds = buildSteps(dryRunSteps);
    expect(builds).toHaveLength(1);
    for (const step of builds) {
      expect(step.with?.push).toBe(false);
    }
  });

  it("builds every image the release builds, for each platform on its own architecture", () => {
    expect(legsOf(DRY_RUN_JOB)).toEqual(
      IMAGE_FILES.flatMap(([image, file]) => [
        [image, "amd64", file, "ubuntu-26.04"],
        [image, "arm64", file, "ubuntu-26.04-arm"],
      ]),
    );
    const [build] = buildSteps(dryRunSteps);
    expect(build.with?.file).toBe("${{ matrix.file }}");
    expect(build.with?.platforms).toBe("linux/${{ matrix.arch }}");
  });

  it("builds the UBI 9 image from the -fips image it loaded, in the fips legs alone", () => {
    const [build] = buildSteps(dryRunSteps);
    const ubi9 = dryRunSteps.filter((step) =>
      step.run?.includes("scripts/fips-base-smoke.mjs"),
    );
    expect(ubi9).toHaveLength(1);
    expect(ubi9[0].if).toBe("${{ matrix.image == 'fips' }}");
    expect(build.with?.load).toBe(ubi9[0].if);
    expect(ubi9[0].run).toBe(
      `node scripts/fips-base-smoke.mjs ${build.with?.tags} --build-only`,
    );
    expect(dryRunSteps.indexOf(ubi9[0])).toBeGreaterThan(
      dryRunSteps.indexOf(build),
    );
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

describe("the Trivy scans of the release and of any signing job", () => {
  const holdsSigningToken = (workflow, job) => {
    const permissions = job.permissions ?? workflow.permissions;
    return permissions === "write-all" || permissions?.["id-token"] === "write";
  };
  const scans = readWorkflows(repoRoot).flatMap(({ path, source }) => {
    const workflow = parseWorkflow(path, source);
    return Object.entries(workflow.jobs)
      .filter(
        ([, job]) =>
          path === RELEASE_WORKFLOW || holdsSigningToken(workflow, job),
      )
      .flatMap(([name, job]) =>
        (job.steps ?? [])
          .filter((step) => step.uses === IMAGE_SCAN_ACTION)
          .map((step) => ({
            site: `${path} ${name}`,
            cache: step.with?.cache,
          })),
      );
  });

  it("fetch the scanner and database in the run", () => {
    expect(scans.length).toBeGreaterThan(0);
    for (const { site, cache } of scans) {
      expect(
        cache,
        `${site}: set \`cache: "false"\` on the image scan step`,
      ).toBe("false");
    }
  });

  it("hand the scanner the cache input their step passes", () => {
    const scanner = workflowDocument(
      repoRoot,
      IMAGE_SCAN_ACTION_FILE,
    ).runs.steps.filter((step) =>
      (step.uses ?? "").startsWith("aquasecurity/trivy-action@"),
    );
    expect(scanner.map((step) => step.with.cache)).toEqual([
      "${{ inputs.cache }}",
    ]);
  });
});

// Each image is built once per architecture and pushed by digest, then the
// scan job reads each pushed build, and the publish job merges the two builds,
// signs the index and only then tags it. check-release-signing.mjs holds that
// no tag comes before a signature; this holds what the tags wait on, what each
// leg builds and scans, and what the merge and tag steps do, run under a docker
// stub. What it cannot see is what buildx, Trivy and ghcr.io do with those
// commands, which only a real release shows.
describe("the images built per architecture", () => {
  const { build, scan, publish } = document.jobs;
  const stepIn = (job, name) => job.steps.find((step) => step.name === name);
  const merge = publish.steps.find((step) => step.id === "index");
  const tag = stepIn(publish, "Tag the signed images");
  const LEGS = ["default", "fips", UBI9_IMAGE, "sftp_relay"].flatMap((image) =>
    ["amd64", "arm64"].map((arch) => ({
      output: `${image}_${arch}`,
      variable: `${image}_${arch}`.toUpperCase(),
      digest: digestOf(`${image} ${arch}`),
    })),
  );
  const legDigests = Object.fromEntries(
    LEGS.map(({ variable, digest }) => [variable, digest]),
  );

  // Logs each call's arguments, one call to a line. A dry run prints an index
  // over its two sources in the shape buildx 0.39.1 prints, edited by the jq
  // filter ALCOVE_FAULT; a create writes the digest of the index last printed,
  // or ALCOVE_PUSHED, to its metadata file.
  const DOCKER_STUB = `docker() {
    echo "$*" >>"$ALCOVE_DOCKER_LOG"
    case "$*" in
      *--dry-run*)
        jq -n --arg amd64 "\${@: -2:1}" --arg arm64 "\${@: -1}" '
          def leg($source; $arch): ($source | split("@")[1]) as $image | [
            {digest: $image, platform: {os: "linux", architecture: $arch}},
            {digest: "sha256:attests-\\($arch)",
             platform: {os: "unknown", architecture: "unknown"},
             annotations: {"vnd.docker.reference.type": "attestation-manifest",
                           "vnd.docker.reference.digest": $image}}];
          {schemaVersion: 2, manifests: (leg($amd64; "amd64") + leg($arm64; "arm64"))}
        ' | jq "$ALCOVE_FAULT" | tee "$RUNNER_TEMP/printed"
        ;;
      *--metadata-file*)
        jq -n --arg digest "\${ALCOVE_PUSHED:-sha256:$(printf '%s' "$(cat "$RUNNER_TEMP/printed")" | sha256sum | cut -d ' ' -f 1)}" \\
          '{"containerimage.descriptor": {digest: $digest}}' >"$5"
        ;;
    esac
  }
`;

  /** A step's run under bash with docker stubbed, in the folder `cwd`. */
  function runStep(run, env, cwd = repoRoot) {
    const scratch = mkdtempSync(join(tmpdir(), "release-images-"));
    const log = join(scratch, "docker");
    const output = join(scratch, "output");
    writeFileSync(log, "");
    writeFileSync(output, "");
    // --norc: bash also reads ~/.bashrc when its input is a socket, as it is
    // on macOS.
    const result = spawnSync("bash", ["--norc", "-c", DOCKER_STUB + run], {
      cwd,
      env: {
        PATH: process.env.PATH,
        RUNNER_TEMP: scratch,
        GITHUB_OUTPUT: output,
        ALCOVE_DOCKER_LOG: log,
        ALCOVE_FAULT: ".",
        ...env,
      },
      encoding: "utf8",
    });
    const lines = (path) =>
      readFileSync(path, "utf8").split("\n").filter(Boolean);
    const outcome = {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      calls: lines(log),
      outputs: Object.fromEntries(lines(output).map((line) => line.split("="))),
    };
    rmSync(scratch, { recursive: true, force: true });
    return outcome;
  }

  it("pushes nothing before every check passes, and merges nothing before every build, every scan and the SBOM do", () => {
    const checks = ["cli", "web", "test", "verify-tag", "prepare"];
    expect(build.needs).toEqual(expect.arrayContaining(checks));
    expect(publish.needs).toEqual(
      expect.arrayContaining([...checks, "build", "scan", "sbom"]),
    );
    expect(publish.if).toBe(TAG_PUSH_ONLY);
    for (const job of [...checks, "build", "scan", "sbom"]) {
      expect(document.jobs[job]["continue-on-error"]).toBeUndefined();
      for (const step of document.jobs[job].steps ?? []) {
        expect(step["continue-on-error"]).toBeUndefined();
      }
    }
  });

  it("builds each image on a runner of its own architecture, with the dry run's files", () => {
    expect(legsOf("build")).toEqual(
      IMAGE_FILES.flatMap(([image, file]) => [
        [image, "amd64", file, "ubuntu-24.04"],
        [image, "arm64", file, "ubuntu-24.04-arm"],
      ]),
    );
    const [step, ...rest] = buildSteps(build.steps);
    expect(rest).toHaveLength(1);
    expect(step.if).toBeUndefined();
    expect(step.with).toEqual({
      context: ".",
      file: "${{ matrix.file }}",
      platforms: "linux/${{ matrix.arch }}",
      labels:
        "${{ matrix.image != 'sftp_relay' && needs.prepare.outputs.labels || '' }}",
      outputs:
        "type=image,name=${{ matrix.repository }},push-by-digest=true,name-canonical=true,push=true",
    });
    expect(
      Object.fromEntries(
        build.strategy.matrix.include
          .filter(({ image }) => image !== undefined)
          .map(({ image, repository }) => [image, repository]),
      ),
    ).toEqual({
      default: ALCOVE_REPOSITORY,
      fips: ALCOVE_REPOSITORY,
      sftp_relay: SFTP_RELAY_REPOSITORY,
    });
  });

  describe("the FIPS image on UBI 9", () => {
    const [push, ubi9] = buildSteps(build.steps);
    const base = build.steps.find((step) => step.id === "ubi9_base");
    const FIPS_LEG = "${{ matrix.image == 'fips' }}";

    it("is built by the fips legs alone, with the recipe, over the image the leg just pushed", () => {
      expect(push.id).toBe("push");
      expect(ubi9.uses).toBe(push.uses);
      expect(ubi9.with).toEqual({
        context: "support/fips-base",
        file: "support/fips-base/Dockerfile",
        platforms: push.with.platforms,
        "build-args":
          "BASE_IMAGE=${{ steps.ubi9_base.outputs.image }}\n" +
          "ALCOVE_IMAGE=${{ matrix.repository }}@${{ steps.push.outputs.digest }}\n",
        labels: "${{ needs.prepare.outputs.fips_ubi9_labels }}",
        outputs: push.with.outputs,
      });
      const added = build.steps.slice(build.steps.indexOf(base));
      expect(added.map((step) => step.id)).toEqual([
        "ubi9_base",
        "push_ubi9",
        "ubi9_leg",
      ]);
      for (const step of added) expect(step.if).toBe(FIPS_LEG);
      expect(build.steps.indexOf(base)).toBeGreaterThan(
        build.steps.indexOf(push),
      );
    });

    it("is built on the base support/fips-ubi9/Dockerfile pins", () => {
      const pinned = basePin(
        readFileSync(resolve(repoRoot, UBI9_PIN_FILE), "utf8"),
        UBI9_PIN_FILE,
      );
      const { status, stderr, outputs } = runStep(base.run, {});
      expect(stderr).toBe("");
      expect(status).toBe(0);
      expect(outputs).toEqual({ image: pinned });
    });

    it.each([
      ["no FROM line", "# nothing\n"],
      ["a tag", "FROM registry.access.redhat.com/ubi9/nodejs-26-minimal:1\n"],
      [
        "another registry's image",
        `FROM docker.io/ubi9/nodejs-26-minimal@${digestOf("base")}\n`,
      ],
      [
        "two images",
        `FROM registry.access.redhat.com/ubi9/a@${digestOf("a")}\nFROM registry.access.redhat.com/ubi9/b@${digestOf("b")}\n`,
      ],
    ])("is not built when that file names %s", (_what, text) => {
      const folder = mkdtempSync(join(tmpdir(), "release-ubi9-"));
      mkdirSync(dirname(join(folder, UBI9_PIN_FILE)), { recursive: true });
      writeFileSync(join(folder, UBI9_PIN_FILE), text);
      const { status, stderr, outputs } = runStep(base.run, {}, folder);
      rmSync(folder, { recursive: true, force: true });
      expect(status).toBe(1);
      expect(stderr).toContain("nothing is published");
      expect(outputs).toEqual({});
    });

    it("is labeled by fips-ubi9-labels.mjs from the labels of the other Alcove images", () => {
      const step = document.jobs.prepare.steps.find(
        ({ id }) => id === "fips_ubi9_meta",
      );
      expect(step.env).toEqual({
        OCI_LABELS: "${{ steps.meta.outputs.labels }}",
      });
      const oci = [
        ["created", "2027-01-05T10:00:00.000Z"],
        ["revision", "0123456789012345678901234567890123456789"],
        ["source", "https://github.com/georgetown-mdi/alcove"],
        ["version", "1.4.3"],
      ].map(([name, value]) => `org.opencontainers.image.${name}=${value}`);
      const folder = mkdtempSync(join(tmpdir(), "release-ubi9-"));
      const output = join(folder, "output");
      const run = (labels) => {
        writeFileSync(output, "");
        const { status } = spawnSync("bash", ["--norc", "-c", step.run], {
          cwd: repoRoot,
          env: {
            PATH: process.env.PATH,
            GITHUB_OUTPUT: output,
            OCI_LABELS: labels.join("\n"),
          },
          encoding: "utf8",
        });
        return { status, written: readFileSync(output, "utf8") };
      };
      const written = run(oci);
      const unlabeled = run([]);
      rmSync(folder, { recursive: true, force: true });
      expect(written).toEqual({
        status: 0,
        written: `labels<<ALCOVE_FIPS_UBI9_LABELS\n${ubi9Labels(oci).join("\n")}\nALCOVE_FIPS_UBI9_LABELS\n`,
      });
      expect(unlabeled.status).not.toBe(0);
    });
  });

  it("hands every leg's digest to the merge step under the leg's own name", () => {
    const leg = build.steps.find((step) => step.id === "leg");
    const ubi9Leg = build.steps.find((step) => step.id === "ubi9_leg");
    expect(ubi9Leg.run).toBe(leg.run);
    expect(ubi9Leg.env).toEqual({
      LEG: "fips_ubi9_${{ matrix.arch }}",
      DIGEST: "${{ steps.push_ubi9.outputs.digest }}",
    });
    const { outputs } = runStep(leg.run, {
      LEG: "fips_arm64",
      DIGEST: legDigests.FIPS_ARM64,
    });
    expect(outputs).toEqual({ fips_arm64: legDigests.FIPS_ARM64 });
    expect(leg.env).toEqual({
      LEG: "${{ matrix.image }}_${{ matrix.arch }}",
      DIGEST: "${{ steps.push.outputs.digest }}",
    });
    expect(build.outputs).toEqual(
      Object.fromEntries(
        LEGS.map(({ output }) => [
          output,
          `\${{ steps.${output.startsWith(UBI9_IMAGE) ? "ubi9_leg" : "leg"}.outputs.${output} }}`,
        ]),
      ),
    );
    expect(merge.env).toEqual(
      Object.fromEntries(
        LEGS.map(({ output, variable }) => [
          variable,
          `\${{ needs.build.outputs.${output} }}`,
        ]),
      ),
    );
  });

  describe("the scan of each pushed image", () => {
    const image = scan.steps.find((step) => step.id === "image");
    const scans = scan.steps.filter((step) => step.uses === IMAGE_SCAN_ACTION);
    const probe = scan.steps.find((step) =>
      (step.run ?? "").includes("image-engagement.mjs"),
    );
    const summary = stepIn(scan, "Record the scan in the run summary");
    const DIGEST = digestOf("fips arm64");
    const REFERENCE = `${ALCOVE_REPOSITORY}@${DIGEST}`;
    const LEG = "fips image on arm64";

    it("runs after the build job on a tag push, a failed build leg included, with read access alone", () => {
      expect([scan.needs].flat()).toContain("build");
      expect(scan.if).toBe(
        "${{ !cancelled() && github.event_name == 'push' && (needs.build.result == 'success' || needs.build.result == 'failure') }}",
      );
      expect(scan.permissions).toEqual({ contents: "read" });
      expect(scan.strategy["fail-fast"]).toBe(false);
    });

    it("has a leg for every image the build job pushes, on a runner of its architecture", () => {
      const scanned = legsOf("scan", "repository");
      expect(scanned.map(([name, arch]) => `${name}_${arch}`)).toEqual(
        LEGS.map(({ output }) => output),
      );
      const isUbi9 = ([name]) => name === UBI9_IMAGE;
      expect(scanned.filter((leg) => !isUbi9(leg))).toEqual(
        legsOf("build", "repository"),
      );
      // Pushed by the build job's fips legs, to the fips image's repository.
      expect(
        scanned.filter(isUbi9).map(([, ...leg]) => ["fips", ...leg]),
      ).toEqual(legsOf("build", "repository").filter(([n]) => n === "fips"));
      expect(Object.keys(scan.strategy.matrix).sort()).toEqual([
        "arch",
        "image",
        "include",
      ]);
    });

    it("builds and publishes nothing", () => {
      expect(buildSteps(scan.steps)).toEqual([]);
      for (const step of scan.steps) {
        expect(publishes(step)).toBeUndefined();
        expect(step.run ?? "").not.toMatch(/\bdocker\s+(buildx\s+)?build\b/);
      }
    });

    it("takes each leg's digest from the build job output the merge step takes", () => {
      expect(image.env).toEqual({
        LEG: "${{ matrix.image }} image on ${{ matrix.arch }}",
        REPOSITORY: "${{ matrix.repository }}",
        DIGEST:
          "${{ needs.build.outputs[format('{0}_{1}', matrix.image, matrix.arch)] }}",
      });
      expect(
        legsOf("scan").map(
          ([name, arch]) => `\${{ needs.build.outputs.${name}_${arch} }}`,
        ),
      ).toEqual(Object.values(merge.env));
      const { status, stderr, outputs } = runStep(image.run, {
        LEG,
        REPOSITORY: ALCOVE_REPOSITORY,
        DIGEST,
      });
      expect(stderr).toBe("");
      expect(status).toBe(0);
      expect(outputs).toEqual({ reference: REFERENCE });
    });

    it.each([
      ["no digest", ""],
      ["a tag", "latest"],
      ["a short digest", "sha256:abc"],
      ["a digest with more after it", `${DIGEST} ${DIGEST}`],
    ])("fails when the build job reported %s", (_what, digest) => {
      expect(image.if).toBeUndefined();
      const { status, stderr, outputs } = runStep(image.run, {
        LEG,
        REPOSITORY: ALCOVE_REPOSITORY,
        DIGEST: digest,
      });
      expect(status).toBe(1);
      expect(stderr).toContain(`gave no digest for the ${LEG}`);
      expect(outputs).toEqual({});
    });

    // Trivy 0.70.0, the release the pinned action installs, looked for
    // linux/amd64 in an arm64 image's index on an arm64 host until it was
    // given the platform.
    it("scans that digest, for the leg's own platform, and fails on a finding", () => {
      expect(scans).toHaveLength(1);
      const [step] = scans;
      expect(step.if).toBe(
        "${{ !cancelled() && steps.image.outcome == 'success' }}",
      );
      expect(step.env).toEqual({
        TRIVY_PLATFORM: "linux/${{ matrix.arch }}",
      });
      expect(step["continue-on-error"]).toBeUndefined();
      expect(step.with["image-ref"]).toBe(
        "${{ steps.image.outputs.reference }}",
      );
    });

    it("runs the FIPS probe inside each pushed FIPS image, on both architectures", () => {
      expect(probe.if).toBe(
        "${{ !cancelled() && startsWith(matrix.image, 'fips') && steps.image.outcome == 'success' }}",
      );
      expect(
        scan.strategy.matrix.image.filter((name) => name.startsWith("fips")),
      ).toEqual(["fips", UBI9_IMAGE]);
      expect(probe.env).toEqual({
        IMAGE: "${{ steps.image.outputs.reference }}",
      });
      expect(runStep(probe.run, { IMAGE: REFERENCE }).calls).toEqual([
        `run --rm --entrypoint node ${REFERENCE} /app/fips-probe/image-engagement.mjs`,
      ]);
    });

    it("names the image, its architecture and its digest in the run summary, scanned or not", () => {
      expect(summary.if).toBe("${{ !cancelled() }}");
      expect(summary.env).toEqual({
        TITLE: "${{ matrix.title }} (linux/${{ matrix.arch }})",
        REFERENCE: "${{ steps.image.outputs.reference }}",
        SCAN_OUTCOME: "${{ steps.vulnerability_scan.outcome }}",
      });
      expect(
        scan.strategy.matrix.include.flatMap(({ title }) => title ?? []),
      ).toEqual([
        "Default image",
        "FIPS variant image",
        "FIPS image on UBI 9",
        "SFTP relay image",
      ]);
      const summarize = (env) =>
        runStep(`GITHUB_STEP_SUMMARY=/dev/null\n${summary.run}`, {
          TITLE: "FIPS variant image (linux/arm64)",
          ...env,
        }).stdout;
      const scanned = summarize({
        REFERENCE,
        SCAN_OUTCOME: "failure",
      });
      expect(scanned).toContain("FIPS variant image (linux/arm64)");
      expect(scanned).toContain(REFERENCE);
      expect(scanned).toContain("**failure**");
      const unscanned = summarize({ REFERENCE: "", SCAN_OUTCOME: "skipped" });
      expect(unscanned).toContain("no digest from the build job");
      expect(unscanned).toContain("**skipped**");
    });
  });

  it("merges each image's two legs into the index it checked, pushed by digest", () => {
    const { status, stderr, calls, outputs } = runStep(merge.run, legDigests);
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(Object.keys(outputs)).toEqual([
      "default_digest",
      "fips_digest",
      "fips_ubi9_digest",
      "sftp_relay_digest",
    ]);
    expect(new Set(Object.values(outputs)).size).toBe(4);
    const expected = [
      ["DEFAULT", ALCOVE_REPOSITORY, outputs.default_digest],
      ["FIPS", ALCOVE_REPOSITORY, outputs.fips_digest],
      ["FIPS_UBI9", ALCOVE_REPOSITORY, outputs.fips_ubi9_digest],
      ["SFTP_RELAY", SFTP_RELAY_REPOSITORY, outputs.sftp_relay_digest],
    ].flatMap(([image, repository, digest]) => {
      const sources = `${repository}@${legDigests[`${image}_AMD64`]} ${repository}@${legDigests[`${image}_ARM64`]}`;
      return [
        `buildx imagetools create --dry-run ${sources}`,
        expect.stringMatching(
          new RegExp(
            `^buildx imagetools create --metadata-file \\S+ --tag ${repository}@${digest} ${sources}$`,
          ),
        ),
      ];
    });
    expect(calls).toEqual(expected);
  });

  it.each([
    ["no build for an architecture", "del(.manifests[2:])"],
    ["no provenance attestation for one image", "del(.manifests[3])"],
    ["no provenance attestation at all", "del(.manifests[1,3])"],
    [
      "an attestation of another image",
      '.manifests[3].annotations["vnd.docker.reference.digest"] = "sha256:other"',
    ],
    ["the wrong platform", '.manifests[2].platform.architecture = "arm"'],
    [
      "one architecture twice",
      ".manifests[2].platform = .manifests[0].platform",
    ],
    ["a third image", ".manifests += [.manifests[0]]"],
  ])("refuses an index holding %s, and pushes none", (_what, fault) => {
    const { status, stderr, calls, outputs } = runStep(merge.run, {
      ...legDigests,
      ALCOVE_FAULT: fault,
    });
    expect(status).toBe(1);
    expect(stderr).toContain(
      "::error::The default image's index does not hold",
    );
    expect(calls).toHaveLength(1);
    expect(outputs).toEqual({});
  });

  it("refuses a leg that reported no digest, and names the re-run that works", () => {
    const { status, stderr, calls, outputs } = runStep(merge.run, {
      ...legDigests,
      DEFAULT_ARM64: "",
    });
    expect(status).toBe(1);
    expect(stderr).toContain("the default image on arm64");
    expect(stderr).toContain("Re-run all jobs");
    expect(calls).toEqual([]);
    expect(outputs).toEqual({});
  });

  it("refuses an index pushed under a digest other than the one it checked", () => {
    const { status, stderr, outputs } = runStep(merge.run, {
      ...legDigests,
      ALCOVE_PUSHED: digestOf("another index"),
    });
    expect(status).toBe(1);
    expect(stderr).toContain("not sha256:");
    expect(outputs).toEqual({});
  });

  describe("the step that tags them", () => {
    const DIGESTS = {
      default_digest: digestOf("default"),
      fips_digest: digestOf("fips"),
      fips_ubi9_digest: digestOf("fips ubi9"),
      sftp_relay_digest: digestOf("relay"),
    };
    const run = tag.run.replace(
      /\$\{\{ steps\.index\.outputs\.(\w+) \}\}/g,
      (_, name) => DIGESTS[name],
    );
    const TAGS = {
      DEFAULT_TAGS: `${ALCOVE_REPOSITORY}:1.4.3\n${ALCOVE_REPOSITORY}:latest`,
      FIPS_TAGS: `${ALCOVE_REPOSITORY}:1.4.3-fips`,
      FIPS_UBI9_TAGS: `${ALCOVE_REPOSITORY}:1.4.3-fips-ubi9`,
      SFTP_RELAY_TAGS: `${SFTP_RELAY_REPOSITORY}:1.4.3`,
    };

    it("is the publish job's last, and names each signed digest by its image's own tags", () => {
      expect(publish.steps.at(-1)).toBe(tag);
      expect(tag.env).toEqual({
        DEFAULT_TAGS: "${{ needs.prepare.outputs.tags }}",
        FIPS_TAGS: "${{ needs.prepare.outputs.fips_tags }}",
        FIPS_UBI9_TAGS: "${{ needs.prepare.outputs.fips_ubi9_tags }}",
        SFTP_RELAY_TAGS: "${{ needs.prepare.outputs.sftp_relay_tags }}",
      });
      expect(document.jobs.prepare.outputs).toEqual({
        labels: "${{ steps.meta.outputs.labels }}",
        tags: "${{ steps.meta.outputs.tags }}",
        fips_tags: "${{ steps.fips_meta.outputs.tags }}",
        fips_ubi9_tags: "${{ steps.fips_meta.outputs.ubi9_tags }}",
        fips_ubi9_labels: "${{ steps.fips_ubi9_meta.outputs.labels }}",
        sftp_relay_tags: "${{ steps.sftp_relay_meta.outputs.tags }}",
      });
      const { status, stderr, calls } = runStep(run, TAGS);
      expect(stderr).toBe("");
      expect(status).toBe(0);
      expect(calls).toEqual([
        `buildx imagetools create --tag ${ALCOVE_REPOSITORY}:1.4.3 --tag ${ALCOVE_REPOSITORY}:latest ${ALCOVE_REPOSITORY}@${DIGESTS.default_digest}`,
        `buildx imagetools create --tag ${ALCOVE_REPOSITORY}:1.4.3-fips ${ALCOVE_REPOSITORY}@${DIGESTS.fips_digest}`,
        `buildx imagetools create --tag ${ALCOVE_REPOSITORY}:1.4.3-fips-ubi9 ${ALCOVE_REPOSITORY}@${DIGESTS.fips_ubi9_digest}`,
        `buildx imagetools create --tag ${SFTP_RELAY_REPOSITORY}:1.4.3 ${SFTP_RELAY_REPOSITORY}@${DIGESTS.sftp_relay_digest}`,
      ]);
    });

    it.each(Object.keys(TAGS))("tags nothing when %s is empty", (name) => {
      const { status, stderr, calls } = runStep(run, { ...TAGS, [name]: "" });
      expect(status).toBe(1);
      expect(stderr).toContain("Nothing was tagged");
      expect(calls).toEqual([]);
    });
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
    FIPS_UBI9_DIGEST: "${{ needs.publish.outputs.fips_ubi9_digest }}",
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
    FIPS_UBI9_DIGEST: `sha256:${"e".repeat(64)}`,
    SFTP_RELAY_DIGEST: `sha256:${"c".repeat(64)}`,
  };
  const EXPECTED_REFERENCES = [
    `docker.io/gumdi/alcove@${DIGESTS.DEFAULT_DIGEST}`,
    `docker.io/gumdi/alcove@${DIGESTS.FIPS_DIGEST}`,
    `docker.io/gumdi/alcove@${DIGESTS.FIPS_UBI9_DIGEST}`,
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
    const result = spawnSync("bash", ["--norc", "-c", stub + step.run], {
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
    expect(references).toEqual(EXPECTED_REFERENCES.slice(0, -1));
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

  // Docker Hub can answer that it holds no signature for one just pushed, so
  // each verify step tries that answer again. Run with fake cosign and sleep
  // commands on PATH: cosign gives the answers in ALCOVE_ANSWERS in turn, one
  // to a line and the last one for good, and sleep logs its wait.
  describe.each([
    ["images'", "Verify each signature on Docker Hub", EXPECTED_REFERENCES],
    [
      "chart's",
      "Verify the chart's signature on Docker Hub",
      [`docker.io/gumdi/alcove-chart@sha256:${"d".repeat(64)}`],
    ],
  ])("the %s verify step's retry", (_what, name, references) => {
    const step = steps.find((candidate) => candidate.name === name);
    const NOT_FOUND = "Error: no signatures found";
    const VERIFIED = "verified";

    function runVerify(answers) {
      const scratch = mkdtempSync(join(tmpdir(), "release-verify-"));
      const log = join(scratch, "log");
      writeFileSync(log, "");
      const command = (file, body) =>
        writeFileSync(join(scratch, file), `#!/usr/bin/env bash\n${body}`, {
          mode: 0o755,
        });
      command(
        "cosign",
        `echo "\${@: -1}" >>"$ALCOVE_LOG"
call="$(grep -c @ "$ALCOVE_LOG")"
answer="$(sed -n "\${call}p" <<<"$ALCOVE_ANSWERS")"
answer="\${answer:-$(tail -n 1 <<<"$ALCOVE_ANSWERS")}"
if [ "$answer" = "${VERIFIED}" ]; then echo "$answer"; exit 0; fi
echo "$answer" >&2
exit 10
`,
      );
      command("sleep", 'echo "sleep $1" >>"$ALCOVE_LOG"\n');
      const result = spawnSync("bash", ["--norc", "-c", step.run], {
        env: {
          PATH: `${scratch}:${process.env.PATH}`,
          ALCOVE_LOG: log,
          ALCOVE_ANSWERS: answers.join("\n"),
          ...REPOSITORIES,
          ...DIGESTS,
          CHART_DIGEST: `sha256:${"d".repeat(64)}`,
        },
        encoding: "utf8",
      });
      const calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
      rmSync(scratch, { recursive: true, force: true });
      return { ...result, calls };
    }

    it("reads each signature once when it is found at once", () => {
      const { status, stderr, calls } = runVerify([VERIFIED]);
      expect(stderr).toBe("");
      expect(status).toBe(0);
      expect(calls).toEqual(references);
    });

    it("passes a signature found on the third try", () => {
      const { status, stdout, calls } = runVerify([
        NOT_FOUND,
        NOT_FOUND,
        VERIFIED,
      ]);
      expect(status).toBe(0);
      expect(stdout).toContain(VERIFIED);
      const [first, ...rest] = references;
      expect(calls).toEqual([
        first,
        "sleep 10",
        first,
        "sleep 10",
        first,
        ...rest,
      ]);
    });

    it("fails after six tries over 50 seconds when the signature is never found", () => {
      const { status, stderr, calls } = runVerify([NOT_FOUND]);
      expect(status).toBe(1);
      expect(stderr).toContain(
        `::error::Docker Hub returned no signature for ${references[0]} in 6 tries over 50 seconds.`,
      );
      expect(calls.filter((call) => call !== "sleep 10")).toEqual(
        Array(6).fill(references[0]),
      );
      expect(calls.filter((call) => call === "sleep 10")).toHaveLength(5);
      expect(calls.at(-1)).toBe(references[0]);
    });

    it.each([
      "Error: no matching signatures: none of the expected identities matched",
      "Error: GET https://index.docker.io/v2/: TOOMANYREQUESTS",
    ])("fails on the first try on another failure: %s", (failure) => {
      const { status, stderr, calls } = runVerify([failure, VERIFIED]);
      expect(status).toBe(1);
      expect(stderr).toBe(`${failure}\n`);
      expect(calls).toEqual([references[0]]);
    });

    it("fails at once on another failure that follows a signature not found", () => {
      const { status, calls } = runVerify([
        NOT_FOUND,
        "Error: no matching signatures",
        VERIFIED,
      ]);
      expect(status).toBe(1);
      expect(calls).toEqual([references[0], "sleep 10", references[0]]);
    });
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

// The SFTP relay's image is published to a ghcr.io package of its own:
// built, pushed by digest and scanned with the other images, then signed and
// verified by its index's digest under the published identity, attested and
// tagged by the publish job, and copied to Docker Hub with the Alcove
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
  const RELAY_DIGEST = "${{ steps.index.outputs.sftp_relay_digest }}";
  const digestReference = `${SFTP_RELAY_REPOSITORY}@${RELAY_DIGEST}`;
  const tagStep = indexOf((step) =>
    (step.run ?? "").includes(`tag_image ${digestReference}`),
  );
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

  it("tags it in the relay's own ghcr.io package, under the default image's tag rules", () => {
    expect(steps[tagStep]?.env?.SFTP_RELAY_TAGS).toBe(
      "${{ needs.prepare.outputs.sftp_relay_tags }}",
    );
    const { outputs, steps: prepareSteps } = document.jobs.prepare;
    const metaId = /^\$\{\{ steps\.([\w-]+)\.outputs\.tags \}\}$/.exec(
      outputs.sftp_relay_tags,
    )?.[1];
    expect(metaId).toBeDefined();
    const relayMeta = prepareSteps.find((step) => step.id === metaId);
    const defaultMeta = prepareSteps.find((step) => step.id === "meta");
    expect(relayMeta?.uses).toBe(defaultMeta?.uses);
    expect(relayMeta?.with?.images).toBe(SFTP_RELAY_REPOSITORY);
    expect(defaultMeta?.with?.images).toBe(ALCOVE_REPOSITORY);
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

  it("signs, verifies and attests the pushed image by its digest, in that order, before it is tagged", () => {
    expect(relaySign).toBeGreaterThanOrEqual(0);
    expect(relayVerify).toBeGreaterThan(relaySign);
    expect(relayAttest).toBeGreaterThan(relayVerify);
    expect(tagStep).toBeGreaterThan(relayAttest);
    expect(steps[relaySign].run).toMatch(
      /\bcosign\s+sign\s+--yes\s+\\\s*\n\s*ghcr\.io\/georgetown-mdi\/alcove-sftp-relay@\$\{\{ steps\.index\.outputs\.sftp_relay_digest \}\}\s*$/,
    );
    expect(steps[relayAttest].with?.["subject-digest"]).toBe(RELAY_DIGEST);
  });

  it("verifies the signature with the command docs/RELEASES.md publishes", () => {
    const flags = certificateFlags(steps[relayVerify]?.run ?? "");
    expect(published.identity).toBeDefined();
    expect(published.issuer).toBeDefined();
    expect(flags.identities).toEqual([published.identity]);
    expect(flags.issuers).toEqual([published.issuer]);
  });

  it("is scanned in its own package, on both architectures, before the publish job", () => {
    expect(
      legsOf("scan", "repository").filter(([image]) => image === "sftp_relay"),
    ).toEqual([
      ["sftp_relay", "amd64", SFTP_RELAY_REPOSITORY, "ubuntu-24.04"],
      ["sftp_relay", "arm64", SFTP_RELAY_REPOSITORY, "ubuntu-24.04-arm"],
    ]);
    expect(document.jobs.publish?.needs).toContain("scan");
  });

  it("hands its digest to the dockerhub job, which copies it to Docker Hub", () => {
    expect(document.jobs.publish?.outputs?.sftp_relay_digest).toBe(
      RELAY_DIGEST,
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
// job to Docker Hub. This holds that all six are made, by which action and with
// which subject, and that scripts/release-read-back.mjs, which
// verify-release.yaml runs after the release, verifies each subject. Whether
// the registry accepts the push, and whether cosign finds the attestation
// there, only that verification shows.
describe("the provenance attestations in the registries", () => {
  const ATTEST_ACTION =
    "actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8";
  const publishSteps = document.jobs.publish?.steps ?? [];
  const dockerhubSteps = document.jobs.dockerhub?.steps ?? [];
  const isAttest = (step) =>
    (step.uses ?? "").startsWith("actions/attest-build-provenance@");

  it("is verified after the release under every subject name the attest steps record", () => {
    const subjects = new Set(
      [...publishSteps, ...dockerhubSteps]
        .filter(isAttest)
        .map((step) =>
          step.with?.["subject-name"].replace(
            /^\$\{\{ env\.(\w+) \}\}$/,
            (_, name) => document.jobs.dockerhub?.env?.[name],
          ),
        ),
    );
    const verified = new Set(
      RELEASE_ARTIFACTS.filter(({ attested }) => attested).flatMap(
        ({ repositories }) => repositories,
      ),
    );
    expect(verified).toEqual(subjects);
  });

  it("pushes every image attestation to the registry with the pinned action, and creates no storage record", () => {
    const attests = [...publishSteps, ...dockerhubSteps].filter(isAttest);
    expect(attests).toHaveLength(8);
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
      [ALCOVE_REPOSITORY, "${{ steps.index.outputs.default_digest }}"],
      [ALCOVE_REPOSITORY, "${{ steps.index.outputs.fips_digest }}"],
      [ALCOVE_REPOSITORY, "${{ steps.index.outputs.fips_ubi9_digest }}"],
      [SFTP_RELAY_REPOSITORY, "${{ steps.index.outputs.sftp_relay_digest }}"],
    ]);
  });

  it("attests each Docker Hub copy in place, after its signature is verified there", () => {
    const signatureVerify = dockerhubSteps.findIndex((step) =>
      /\bcosign\s+verify(?![-\w])/.test(step.run ?? ""),
    );
    const attests = dockerhubSteps
      .map((step, index) => ({ step, index }))
      .filter(({ step }) => isAttest(step));
    expect(attests).toHaveLength(4);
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
        "${{ env.DOCKERHUB_REPOSITORY }}",
        "${{ needs.publish.outputs.fips_ubi9_digest }}",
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

import { spawnSync } from "node:child_process";
import {
  chmodSync,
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
  publishedCertificatePair,
} from "./check-release-signing.mjs";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";
import {
  CERTIFICATE_OIDC_ISSUER,
  IMAGES_ONLY_RELEASES,
  PROVENANCE_PREDICATE_TYPE,
  PULL_LIMIT,
  RELEASES_BEFORE_UBI9,
  RELEASE_ARTIFACTS,
  TIMED_OUT,
  certificateIdentity,
  cosignArguments,
  parseArguments,
  registryDigest,
  releaseContents,
  reportLines,
  verifyCommand,
  verifyRelease,
} from "./release-read-back.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const DIGEST = {
  image: `sha256:${"a".repeat(64)}`,
  fips: `sha256:${"b".repeat(64)}`,
  "fips-ubi9": `sha256:${"f".repeat(64)}`,
  "sftp-relay": `sha256:${"c".repeat(64)}`,
  chart: `sha256:${"d".repeat(64)}`,
};
const OTHER = `sha256:${"e".repeat(64)}`;

// The registries of a good release 1.2.3: every version tag names its
// artifact's digest, and cosign verifies every reference but those listed as
// unsigned.
function registry({ tags = {}, unsigned = [] } = {}) {
  const named = {
    "ghcr.io/georgetown-mdi/alcove:1.2.3": DIGEST.image,
    "docker.io/gumdi/alcove:1.2.3": DIGEST.image,
    "ghcr.io/georgetown-mdi/alcove:1.2.3-fips": DIGEST.fips,
    "docker.io/gumdi/alcove:1.2.3-fips": DIGEST.fips,
    "ghcr.io/georgetown-mdi/alcove:1.2.3-fips-ubi9": DIGEST["fips-ubi9"],
    "docker.io/gumdi/alcove:1.2.3-fips-ubi9": DIGEST["fips-ubi9"],
    "ghcr.io/georgetown-mdi/alcove-sftp-relay:1.2.3": DIGEST["sftp-relay"],
    "docker.io/gumdi/alcove-sftp-relay:1.2.3": DIGEST["sftp-relay"],
    "ghcr.io/georgetown-mdi/alcove-chart:1.2.3": DIGEST.chart,
    "docker.io/gumdi/alcove-chart:1.2.3": DIGEST.chart,
    ...tags,
  };
  const calls = [];
  return {
    calls,
    resolveDigest: async (reference) => {
      if (named[reference] === undefined) {
        throw new Error("the registry has no such tag");
      }
      return named[reference];
    },
    runCosign: (args) => {
      calls.push(args);
      const reference = args.at(-1);
      return unsigned.some((digest) => reference.endsWith(digest))
        ? { status: 1, output: "Error: no signatures found\nmain.go: error" }
        : { status: 0, output: "" };
    },
  };
}

const failures = (results) =>
  results
    .filter(({ passed }) => !passed)
    .map(({ kind, reference }) => `${kind} ${reference}`);

describe("the signer each check pins", () => {
  const published = publishedCertificatePair(
    readFileSync(resolve(repoRoot, RELEASES_DOC), "utf8"),
  );

  it("is one the identity pattern docs/RELEASES.md publishes admits, under the published issuer", () => {
    for (const version of ["1.2.3", "1.2.3-beta.4", "1.2.3-rc.5"]) {
      expect(certificateIdentity(version)).toMatch(
        new RegExp(published.identity),
      );
    }
    expect(CERTIFICATE_OIDC_ISSUER).toBe(published.issuer);
  });

  it("is the release workflow at the version's own tag, exactly", () => {
    const reference = `ghcr.io/georgetown-mdi/alcove@${DIGEST.image}`;
    const pin = [
      "--certificate-identity",
      "https://github.com/georgetown-mdi/alcove/.github/workflows/release.yaml@refs/tags/v1.2.3",
      "--certificate-oidc-issuer",
      CERTIFICATE_OIDC_ISSUER,
    ];
    expect(cosignArguments("attestation", reference, "1.2.3")).toEqual([
      "verify-attestation",
      "--type",
      PROVENANCE_PREDICATE_TYPE,
      ...pin,
      reference,
    ]);
    expect(cosignArguments("signature", reference, "1.2.3")).toEqual([
      "verify",
      ...pin,
      reference,
    ]);
  });
});

describe("what a release is held to", () => {
  it("is every artifact, each image attested, for any release but those listed", () => {
    expect(releaseContents("1.2.3")).toBe(RELEASE_ARTIFACTS);
    expect(
      RELEASE_ARTIFACTS.map(({ name, attested }) => [name, attested]),
    ).toEqual([
      ["image", true],
      ["fips", true],
      ["fips-ubi9", true],
      ["sftp-relay", true],
      ["chart", false],
    ]);
  });

  it("is all but the FIPS image on UBI 9 for the full release before that image", () => {
    expect(RELEASES_BEFORE_UBI9).toEqual(["0.9.0-beta.2"]);
    expect(releaseContents("0.9.0-beta.2")).toEqual(
      RELEASE_ARTIFACTS.filter(({ tagSuffix }) => tagSuffix !== "-fips-ubi9"),
    );
    expect(releaseContents("0.9.0-beta.2")).toHaveLength(4);
    // The next release publishes the image, and is held to it.
    expect(releaseContents("0.9.0-beta.3")).toBe(RELEASE_ARTIFACTS);
  });

  it("is the two signed Alcove images for a release that published those alone", () => {
    expect(IMAGES_ONLY_RELEASES).toEqual(["0.9.0-beta.1"]);
    expect(
      releaseContents("0.9.0-beta.1").map(({ name, attested }) => [
        name,
        attested,
      ]),
    ).toEqual([
      ["image", false],
      ["fips", false],
    ]);
  });
});

describe("a verification of a good release", () => {
  it("passes every check: each tag, each image's attestation and signature, and the chart's signature, on both registries", async () => {
    const fake = registry();
    const results = await verifyRelease("1.2.3", fake);
    expect(failures(results)).toEqual([]);
    expect(
      results.map(({ kind, reference }) => `${kind} ${reference}`),
    ).toEqual(
      [
        ["alcove", "", "image", true],
        ["alcove", "-fips", "fips", true],
        ["alcove", "-fips-ubi9", "fips-ubi9", true],
        ["alcove-sftp-relay", "", "sftp-relay", true],
        ["alcove-chart", "", "chart", false],
      ].flatMap(([name, suffix, artifact, attested]) => {
        const repositories = [
          `ghcr.io/georgetown-mdi/${name}`,
          `docker.io/gumdi/${name}`,
        ];
        return [
          ...repositories.map(
            (repository) => `tag ${repository}:1.2.3${suffix}`,
          ),
          ...repositories.flatMap((repository) => [
            ...(attested
              ? [`attestation ${repository}@${DIGEST[artifact]}`]
              : []),
            `signature ${repository}@${DIGEST[artifact]}`,
          ]),
        ];
      }),
    );
    expect(fake.calls.map((args) => args[0])).toEqual([
      ...Array(8).fill(["verify-attestation", "verify"]).flat(),
      "verify",
      "verify",
    ]);
  });

  it("reports each check on a line of its own and exits 0", async () => {
    const outcome = await verifyCommand(["--version", "v1.2.3"], registry());
    expect(outcome.exitCode).toBe(0);
    expect(outcome.version).toBe("1.2.3");
    expect(outcome.lines).toHaveLength(29);
    expect(outcome.lines.at(-1)).toBe(
      "All 28 checks passed for release 1.2.3.",
    );
  });
});

describe("a verification that fails", () => {
  it("names each reference with no signature or attestation", async () => {
    const results = await verifyRelease(
      "1.2.3",
      registry({ unsigned: [DIGEST.fips] }),
    );
    expect(failures(results)).toEqual([
      `attestation ghcr.io/georgetown-mdi/alcove@${DIGEST.fips}`,
      `signature ghcr.io/georgetown-mdi/alcove@${DIGEST.fips}`,
      `attestation docker.io/gumdi/alcove@${DIGEST.fips}`,
      `signature docker.io/gumdi/alcove@${DIGEST.fips}`,
    ]);
    expect(reportLines(results.filter(({ passed }) => !passed))[1]).toBe(
      `FAIL  signature   ghcr.io/georgetown-mdi/alcove@${DIGEST.fips}: cosign verify failed: Error: no signatures found main.go: error`,
    );
  });

  it("names both tags when the registries' digests differ, and checks each digest", async () => {
    const fake = registry({
      tags: { "docker.io/gumdi/alcove-chart:1.2.3": OTHER },
      unsigned: [OTHER],
    });
    const results = await verifyRelease("1.2.3", fake);
    expect(failures(results)).toEqual([
      "tag ghcr.io/georgetown-mdi/alcove-chart:1.2.3",
      "tag docker.io/gumdi/alcove-chart:1.2.3",
      `signature docker.io/gumdi/alcove-chart@${OTHER}`,
    ]);
    expect(
      results.find(
        ({ reference }) => reference === "docker.io/gumdi/alcove-chart:1.2.3",
      ).detail,
    ).toBe(
      `names ${OTHER}, but ghcr.io/georgetown-mdi/alcove-chart:1.2.3 names ${DIGEST.chart}`,
    );
  });

  it("names a missing tag and still checks the other registry's digest", async () => {
    const fake = registry({
      tags: { "docker.io/gumdi/alcove-sftp-relay:1.2.3": undefined },
    });
    const results = await verifyRelease("1.2.3", fake);
    expect(failures(results)).toEqual([
      "tag docker.io/gumdi/alcove-sftp-relay:1.2.3",
    ]);
    expect(fake.calls.map((args) => args.at(-1))).toContain(
      `ghcr.io/georgetown-mdi/alcove-sftp-relay@${DIGEST["sftp-relay"]}`,
    );
  });

  it("fails every artifact of a version nothing was published under", async () => {
    const fake = registry();
    const results = await verifyRelease("1.2.4", fake);
    expect(results).toHaveLength(10);
    expect(results.every(({ passed, kind }) => !passed && kind === "tag")).toBe(
      true,
    );
    expect(fake.calls).toEqual([]);
  });

  it("verifies under the asked version's identity, so a tag moved to another release's signed digest fails", async () => {
    const fake = registry();
    await verifyRelease("1.2.4", {
      resolveDigest: (reference) =>
        fake.resolveDigest(reference.replace(":1.2.4", ":1.2.3")),
      runCosign: fake.runCosign,
    });
    expect(fake.calls).toHaveLength(18);
    for (const args of fake.calls) {
      expect(args).toContain(certificateIdentity("1.2.4"));
      expect(args).not.toContain("--certificate-identity-regexp");
    }
  });

  it("exits 1 and points at the remedy", async () => {
    const outcome = await verifyCommand(
      ["--version", "1.2.3"],
      registry({ unsigned: [DIGEST.chart] }),
    );
    expect(outcome.exitCode).toBe(1);
    expect(outcome.errors).toEqual([
      "2 of 28 checks failed for release 1.2.3. Each FAIL line names the reference that failed. What to do: docs/RELEASES.md, The post-release checks.",
    ]);
  });
});

describe("a verification that could not complete", () => {
  const timedOut = {
    status: 1,
    output: "context deadline",
    incomplete: TIMED_OUT,
  };

  it("marks a cosign call that timed out, not one that found no signature", async () => {
    const fake = registry();
    const results = await verifyRelease("1.2.3", {
      resolveDigest: fake.resolveDigest,
      runCosign: (args) =>
        args.at(-1).startsWith("docker.io/gumdi/alcove@")
          ? timedOut
          : fake.runCosign(args),
    });
    const unpassed = results.filter(({ passed }) => !passed);
    expect(unpassed.length).toBeGreaterThan(0);
    expect(unpassed.every(({ incomplete }) => incomplete === TIMED_OUT)).toBe(
      true,
    );
    expect(unpassed.map(({ detail }) => detail)).toContain(
      "cosign verify did not complete: context deadline",
    );
  });

  it("marks a cosign call a registry refused under its pull limit", async () => {
    const fake = registry();
    const results = await verifyRelease("1.2.3", {
      resolveDigest: fake.resolveDigest,
      runCosign: (args) =>
        args.at(-1).startsWith("docker.io/gumdi/alcove-chart@")
          ? {
              status: 1,
              output:
                "Error: GET https://index.docker.io/v2/: TOOMANYREQUESTS: You have reached your unauthenticated pull rate limit",
            }
          : fake.runCosign(args),
    });
    expect(
      results
        .filter(({ passed }) => !passed)
        .map(({ incomplete }) => incomplete),
    ).toEqual([PULL_LIMIT]);
  });

  it("marks a tag read that timed out or was refused, and leaves a missing tag a failure", async () => {
    const fake = registry();
    const refused = (message, incomplete) =>
      Object.assign(new Error(message), { incomplete });
    const results = await verifyRelease("1.2.3", {
      runCosign: fake.runCosign,
      resolveDigest: async (reference) => {
        if (reference === "docker.io/gumdi/alcove:1.2.3") {
          throw refused("timed out", TIMED_OUT);
        }
        if (reference === "ghcr.io/georgetown-mdi/alcove-chart:1.2.3") {
          throw refused("answered 429", PULL_LIMIT);
        }
        if (reference === "ghcr.io/georgetown-mdi/alcove:1.2.3-fips") {
          throw new Error("the registry has no such tag");
        }
        return fake.resolveDigest(reference);
      },
    });
    const unpassed = results.filter(({ passed }) => !passed);
    expect(
      unpassed.map(({ reference, incomplete }) => [reference, incomplete]),
    ).toEqual([
      ["docker.io/gumdi/alcove:1.2.3", TIMED_OUT],
      ["ghcr.io/georgetown-mdi/alcove:1.2.3-fips", undefined],
      ["ghcr.io/georgetown-mdi/alcove-chart:1.2.3", PULL_LIMIT],
    ]);
  });

  it("exits 1 and names the checks that did not complete apart from the failed ones", async () => {
    const outcome = await verifyCommand(["--version", "1.2.3"], {
      resolveDigest: registry().resolveDigest,
      runCosign: (args) =>
        args.at(-1).includes("alcove-chart@")
          ? timedOut
          : { status: 0, output: "" },
    });
    expect(outcome.exitCode).toBe(1);
    expect(
      outcome.lines.filter((line) => line.startsWith("INCOMPLETE")),
    ).toHaveLength(2);
    expect(outcome.lines.some((line) => line.startsWith("FAIL"))).toBe(false);
    expect(outcome.errors).toHaveLength(1);
    expect(outcome.errors[0]).toContain("2 of 28 checks did not complete");
  });
});

describe("the arguments", () => {
  it.each([
    [[], "--version is required"],
    [["--version", "latest"], "--version must be a release version"],
    [["--version", "1.2.3-alpha.1"], "--version must be a release version"],
    [["--version"], "The only argument is --version"],
    [["--version", "1.2.3", "--digest", DIGEST.image], "The only argument"],
    [["--artifacts", "image"], "The only argument"],
  ])("refuses %j", (argv, message) => {
    expect(() => parseArguments(argv)).toThrow(message);
  });

  it("takes the version with or without its tag's v", () => {
    expect(parseArguments(["--version", "v1.2.3-rc.1"])).toBe("1.2.3-rc.1");
    expect(parseArguments(["--version", "1.2.3"])).toBe("1.2.3");
  });

  it("exits 1 with the usage on a refused argument, running no check", async () => {
    const fake = registry();
    const outcome = await verifyCommand(["--version", "x"], fake);
    expect(outcome.exitCode).toBe(1);
    expect(outcome.errors.at(-1)).toContain("Usage:");
    expect(fake.calls).toEqual([]);
  });
});

describe("the registry read", () => {
  const challenge =
    'Bearer realm="https://auth.example/token",service="registry.example",scope="repository:org/app:pull"';
  const headers = (entries) => new Headers(entries);

  it("takes a token from the registry's challenge and reads the digest header", async () => {
    const requests = [];
    const fetchImpl = async (url, init = {}) => {
      requests.push([String(url), init.headers?.authorization]);
      if (String(url).startsWith("https://auth.example/")) {
        return new Response(JSON.stringify({ token: "t0k" }), { status: 200 });
      }
      return init.headers?.authorization === "Bearer t0k"
        ? new Response(null, {
            status: 200,
            headers: headers({ "docker-content-digest": DIGEST.image }),
          })
        : new Response(null, {
            status: 401,
            headers: headers({ "www-authenticate": challenge }),
          });
    };
    await expect(
      registryDigest("docker.io/org/app:1.2.3", fetchImpl),
    ).resolves.toBe(DIGEST.image);
    expect(requests).toEqual([
      ["https://registry-1.docker.io/v2/org/app/manifests/1.2.3", undefined],
      [
        "https://auth.example/token?service=registry.example&scope=repository%3Aorg%2Fapp%3Apull",
        undefined,
      ],
      ["https://registry-1.docker.io/v2/org/app/manifests/1.2.3", "Bearer t0k"],
    ]);
  });

  it("says a repository whose token is refused is missing or not public", async () => {
    const fetchImpl = async (url) =>
      String(url).startsWith("https://auth.example/")
        ? new Response(null, { status: 403 })
        : new Response(null, {
            status: 401,
            headers: headers({ "www-authenticate": challenge }),
          });
    await expect(
      registryDigest("ghcr.io/org/app:1.2.3", fetchImpl),
    ).rejects.toThrow("does not exist or is not public");
  });

  it("marks a request that timed out, whether the fetch or its connection timed out", async () => {
    await expect(
      registryDigest("ghcr.io/org/app:1.2.3", async () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      }),
    ).rejects.toMatchObject({
      message: "the request to ghcr.io timed out after 30 seconds",
      incomplete: TIMED_OUT,
    });
    await expect(
      registryDigest("ghcr.io/org/app:1.2.3", async () => {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error(""), {
            code: "UND_ERR_CONNECT_TIMEOUT",
          }),
        });
      }),
    ).rejects.toMatchObject({ incomplete: TIMED_OUT });
  });

  it("marks a 429 from the registry or its token service as its pull limit", async () => {
    await expect(
      registryDigest(
        "docker.io/org/app:1.2.3",
        async () => new Response(null, { status: 429 }),
      ),
    ).rejects.toMatchObject({
      message: "the registry answered 429",
      incomplete: PULL_LIMIT,
    });
    await expect(
      registryDigest("docker.io/org/app:1.2.3", async (url) =>
        String(url).startsWith("https://auth.example/")
          ? new Response(null, { status: 429 })
          : new Response(null, {
              status: 401,
              headers: headers({ "www-authenticate": challenge }),
            }),
      ),
    ).rejects.toMatchObject({
      message: "the registry's token service answered 429",
      incomplete: PULL_LIMIT,
    });
  });

  it("refuses a missing tag, an unreachable host, and a digest header of another form", async () => {
    await expect(
      registryDigest(
        "ghcr.io/org/app:1.2.3",
        async () => new Response(null, { status: 404 }),
      ),
    ).rejects.toThrow("no such tag");
    await expect(
      registryDigest("ghcr.io/org/app:1.2.3", async () => {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error(""), { code: "EHOSTUNREACH" }),
        });
      }),
    ).rejects.toThrow("could not reach ghcr.io: EHOSTUNREACH");
    await expect(
      registryDigest(
        "ghcr.io/org/app:1.2.3",
        async () =>
          new Response(null, {
            status: 200,
            headers: headers({ "docker-content-digest": "sha512:00" }),
          }),
      ),
    ).rejects.toThrow("not sha256:");
  });
});

// The workflow that runs the verification. Each `run` is compared as a whole
// string, so any edit to the command fails here and comes to review with this
// file; what the command does is the behavioural test's to show.
describe("verify-release.yaml", () => {
  const workflow = workflowDocument(
    repoRoot,
    `${WORKFLOW_DIR}/verify-release.yaml`,
  );
  const release = workflowDocument(repoRoot, `${WORKFLOW_DIR}/release.yaml`);
  const { verify, report, reverify } = workflow.jobs;
  const selfTest = workflow.jobs["self-test"];
  const reverifyReport = workflow.jobs["reverify-report"];
  const releaseCosign = new Set(
    Object.values(release.jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => (step.uses ?? "").startsWith("sigstore/"))
      .map((step) => step.with?.["cosign-release"]),
  );

  it("runs after every completed release run, daily, on a dispatch naming a version, and on a pull request touching the verifier", () => {
    expect(workflow.on.workflow_run).toEqual({
      workflows: [release.name],
      types: ["completed"],
    });
    expect(workflow.on.schedule).toEqual([{ cron: "11 7 * * *" }]);
    expect(workflow.on.workflow_dispatch.inputs.version).toMatchObject({
      required: true,
      type: "string",
    });
    expect(workflow.on.pull_request.paths).toEqual([
      "scripts/release-read-back.mjs",
      "scripts/release-read-back-live.mjs",
      ".github/workflows/verify-release.yaml",
      RELEASES_DOC,
    ]);
    expect(Object.keys(workflow.jobs).sort()).toEqual([
      "report",
      "reverify",
      "reverify-report",
      "self-test",
      "verify",
    ]);
  });

  it("re-verifies the published releases on the schedule alone, read-only, with the token only listing them", () => {
    expect(reverify.if).toBe("${{ github.event_name == 'schedule' }}");
    expect(reverify.permissions).toEqual({ contents: "read" });
    expect(reverify.environment).toBeUndefined();
    expect(reverify.steps.at(-1)).toEqual({
      name: "Verify every artifact of each supported release",
      id: "verify",
      env: { GH_TOKEN: "${{ github.token }}" },
      run: "node scripts/release-reverify.mjs",
    });
    expect(reverify.outputs).toEqual({
      failed: "${{ steps.verify.outputs.failed }}",
    });
    for (const job of [verify, report, selfTest]) {
      expect(job.if).not.toContain("schedule");
    }
  });

  it("opens or comments on each failed release's own issue after a failed re-check, holding issues: write alone", () => {
    expect(reverifyReport.needs).toBe("reverify");
    expect(reverifyReport.if).toBe(
      "${{ always() && github.event_name == 'schedule' && needs.reverify.result != 'success' && needs.reverify.result != 'skipped' }}",
    );
    expect(reverifyReport.permissions).toEqual({ issues: "write" });
    expect(reverifyReport.steps.map(({ uses }) => uses)).toEqual([undefined]);
    const [step] = reverifyReport.steps;
    expect(step.env.FAILED).toBe("${{ needs.reverify.outputs.failed }}");
    expect(step.run).toContain(
      'title="Release ${tag} failed its post-release verification"',
    );
    expect(report.steps[0].run).toContain(
      'title="Release ${RELEASE_TAG} failed its post-release verification"',
    );
    expect(step.run).toContain(
      'title="The daily verification of the published releases failed"',
    );
  });

  // The report step run with a `gh` that prints what it would file: the
  // issues the `failed` lines open, as [title, body] pairs.
  function filedIssues(failed, { job = reverifyReport, env = {} } = {}) {
    const directory = mkdtempSync(join(tmpdir(), "reverify-report-"));
    try {
      writeFileSync(
        join(directory, "gh"),
        [
          "#!/bin/sh",
          '[ "$2" = list ] && exit 0',
          'if [ "$2" = create ]; then',
          '  echo "=== $4"',
          '  cat "$6"',
          "fi",
          "",
        ].join("\n"),
      );
      chmodSync(join(directory, "gh"), 0o755);
      const result = spawnSync("bash", ["-c", job.steps[0].run], {
        encoding: "utf8",
        env: {
          PATH: `${directory}:${process.env.PATH}`,
          FAILED: failed,
          RUN_URL: "https://example.test/run/1",
          ...env,
        },
      });
      expect(result.status).toBe(0);
      return result.stdout
        .split("=== ")
        .filter(Boolean)
        .map((issue) => [
          issue.slice(0, issue.indexOf("\n")),
          issue.slice(issue.indexOf("\n") + 1),
        ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  // The step calls `mapfile`, which the bash macOS ships lacks; the workflow
  // runs on Ubuntu.
  const itOnBashMapfile = it.skipIf(process.platform !== "linux");

  itOnBashMapfile(
    "files a failed check under its header and a run failure apart from it, in the release's one issue",
    () => {
      const issues = filedIssues(
        [
          "v1.0.0 signature ghcr.io/a@sha256:0",
          "v1.0.0 run The tag check of docker.io/a:1.0.0 did not complete (timed out), so it says nothing about the release. The run's log, linked above, has the detail.",
          "v1.0.1 run The run stopped before it finished the verification, so it did not show the release to pass or fail. The run's log, linked above, says where it stopped.",
        ].join("\n"),
      );
      expect(issues.map(([title]) => title)).toEqual([
        "Release v1.0.0 failed its post-release verification",
        "Release v1.0.1 failed its post-release verification",
      ]);
      const [failedRelease, runFailure] = issues.map(([, body]) => body);
      expect(failedRelease).toContain(
        "Each failed check and its reference:\n\n```\nsignature ghcr.io/a@sha256:0\n```",
      );
      expect(failedRelease).toContain(
        "The run also did not complete these, which says nothing about the release:\n\n```\nThe tag check of docker.io/a:1.0.0 did not complete (timed out)",
      );
      expect(runFailure).not.toContain("Each failed check and its reference");
      expect(runFailure).toContain(
        "did not complete, so the run failed. No check of it failed: https://example.test/run/1",
      );
      expect(runFailure).toContain(
        "The run's log, linked above, says where it stopped.",
      );
    },
  );

  it("verifies a release's tag push or a dispatched version, read-only, with the script and the version alone", () => {
    expect(verify.if).toBe(
      "${{ github.event_name == 'workflow_dispatch' || (github.event_name == 'workflow_run' && github.event.workflow_run.event == 'push') }}",
    );
    expect(verify.permissions).toEqual({ contents: "read" });
    expect(verify.environment).toBeUndefined();
    expect(JSON.stringify(workflow)).not.toMatch(/\bsecrets\b/);
    const step = verify.steps.find(({ id }) => id === "verify");
    expect(step).toEqual({
      name: "Verify every artifact of the release",
      id: "verify",
      env: {
        RELEASE_VERSION:
          "${{ github.event_name == 'workflow_run' && github.event.workflow_run.head_branch || inputs.version }}",
      },
      run: 'node scripts/release-read-back.mjs --version "${RELEASE_VERSION}"',
    });
    expect(verify.outputs).toEqual({
      failed: "${{ steps.verify.outputs.failed }}",
      incomplete: "${{ steps.verify.outputs.incomplete }}",
    });
  });

  it("names an incomplete check in the release-time issue, alone or beside a failed one", () => {
    const incomplete = "tag docker.io/a:1.2.3 timed out";
    const run = (failed, unfinished) =>
      filedIssues(failed, {
        job: report,
        env: { RELEASE_TAG: "v1.2.3", INCOMPLETE: unfinished },
      });

    const [[title, alone]] = run("", incomplete);
    expect(title).toBe("Release v1.2.3 failed its post-release verification");
    expect(alone).toContain(
      `The run did not complete these checks, which says nothing about the release:\n\n\`\`\`\n${incomplete}\n\`\`\``,
    );
    expect(alone).not.toContain("Each failed check and its reference");
    expect(alone).not.toContain("The run names no failed reference");

    const [[, mixed]] = run("signature ghcr.io/a@sha256:0", incomplete);
    expect(mixed).toContain(
      "Each failed check and its reference:\n\n```\nsignature ghcr.io/a@sha256:0\n```",
    );
    expect(mixed).toContain(incomplete);
    expect(mixed).not.toContain("The run names no failed reference");

    const [[, neither]] = run("", "");
    expect(neither).toContain("The run names no failed reference");
  });

  it("checks out the default branch's commit, not the release's, and installs the release's cosign", () => {
    for (const job of [verify, reverify, selfTest]) {
      const checkout = job.steps.find(({ uses }) =>
        (uses ?? "").startsWith("actions/checkout@"),
      );
      expect(checkout.with).toEqual({ "persist-credentials": false });
      const cosign = job.steps.find(({ uses }) =>
        (uses ?? "").startsWith("sigstore/cosign-installer@"),
      );
      expect(releaseCosign).toEqual(new Set([cosign.with["cosign-release"]]));
    }
  });

  it("opens an issue for a release whose verification did not pass, holding issues: write alone", () => {
    expect(report.needs).toBe("verify");
    expect(report.if).toBe(
      "${{ always() && github.event_name == 'workflow_run' && needs.verify.result != 'success' && needs.verify.result != 'skipped' }}",
    );
    expect(report.permissions).toEqual({ issues: "write" });
    expect(report.steps.map(({ uses }) => uses)).toEqual([undefined]);
    expect(report.steps[0].env.FAILED).toBe(
      "${{ needs.verify.outputs.failed }}",
    );
  });

  it("comments only on an open issue the workflow's own token opened under exactly the expected title", () => {
    for (const job of [report, reverifyReport]) {
      const { run } = job.steps[0];
      expect(run).toContain(
        `existing="$(gh issue list --state open --author app/github-actions --search "\\"\${title}\\" in:title" --json number,title --jq '[.[] | select(.title == $ENV.title)] | .[0].number // empty')"`,
      );
      expect(run.indexOf("export title")).toBeLessThan(
        run.indexOf("gh issue list"),
      );
    }
  });

  it("runs the behavioural test on a pull request, read-only", () => {
    expect(selfTest.if).toBe("${{ github.event_name == 'pull_request' }}");
    expect(selfTest.permissions).toEqual({ contents: "read" });
    expect(selfTest.steps.at(-1)).toEqual({
      name: "Verify a good release, an unsigned reference and a moved tag",
      run: "node scripts/release-read-back-live.mjs",
    });
  });

  it("lets no step's failure pass", () => {
    for (const job of Object.values(workflow.jobs)) {
      expect(job["continue-on-error"]).toBeUndefined();
      for (const step of job.steps) {
        expect(step["continue-on-error"]).toBeUndefined();
        expect(step.shell).toBeUndefined();
      }
    }
  });
});

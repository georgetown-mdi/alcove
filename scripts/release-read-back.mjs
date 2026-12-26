#!/usr/bin/env node
// The post-release verification: what a partner or a cluster verifies, read
// from the registries a release published to, given nothing but the version.
// .github/workflows/verify-release.yaml runs it after every release, daily on
// each published release through scripts/release-reverify.mjs, and on demand,
// and anyone with Cosign can run it the same way (docs/RELEASES.md,
// The post-release checks):
//
//   node scripts/release-read-back.mjs --version X.Y.Z
//
// For each artifact the release published -- the default image, the `-fips`
// and `-fips-ubi9` images, the SFTP relay image and the Helm chart -- on
// ghcr.io and on Docker Hub:
//
//   - tag: the version tag (`X.Y.Z`, or that with an image's suffix) resolves to
//     a digest, and the two registries' digests are the same. The floating tags
//     are not read: a later release moves them.
//   - attestation: `cosign verify-attestation` of the SLSA build provenance, by
//     that digest, for every image.
//   - signature: `cosign verify` by that digest.
//
// Both cosign calls pin the exact signer of that version, release.yaml at the
// tag `vX.Y.Z`, and GitHub Actions' issuer, rather than the regexp
// docs/RELEASES.md publishes, which any release's signature satisfies. Every
// check runs, each failure names its reference, and the exit code is 1 if any
// check failed, did not complete (a request timed out, or a registry refused
// it under its pull limit), or the arguments are refused. Needs `cosign` on
// the PATH and the network; no login, since every artifact is public.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The workflow whose run on a version tag signs and attests every artifact. */
export const SIGNER_WORKFLOW =
  "https://github.com/georgetown-mdi/alcove/.github/workflows/release.yaml";

/** The OIDC issuer docs/RELEASES.md publishes beside the signer. */
export const CERTIFICATE_OIDC_ISSUER =
  "https://token.actions.githubusercontent.com";

/** The predicate type of the build provenance the release attests. */
export const PROVENANCE_PREDICATE_TYPE = "https://slsa.dev/provenance/v1";

/**
 * What a release publishes: each artifact's name, its repository on each
 * registry, ghcr.io first, the suffix of its version tag, and whether the
 * release attests it.
 */
export const RELEASE_ARTIFACTS = [
  {
    name: "image",
    repositories: ["ghcr.io/georgetown-mdi/alcove", "docker.io/gumdi/alcove"],
    tagSuffix: "",
    attested: true,
  },
  {
    name: "fips",
    repositories: ["ghcr.io/georgetown-mdi/alcove", "docker.io/gumdi/alcove"],
    tagSuffix: "-fips",
    attested: true,
  },
  {
    name: "fips-ubi9",
    repositories: ["ghcr.io/georgetown-mdi/alcove", "docker.io/gumdi/alcove"],
    tagSuffix: "-fips-ubi9",
    attested: true,
  },
  {
    name: "sftp-relay",
    repositories: [
      "ghcr.io/georgetown-mdi/alcove-sftp-relay",
      "docker.io/gumdi/alcove-sftp-relay",
    ],
    tagSuffix: "",
    attested: true,
  },
  {
    name: "chart",
    repositories: [
      "ghcr.io/georgetown-mdi/alcove-chart",
      "docker.io/gumdi/alcove-chart",
    ],
    tagSuffix: "",
    attested: false,
  },
];

/**
 * Releases that published the two Alcove images alone, signed, with their
 * build provenance in GitHub's attestation store and none in the registries.
 */
export const IMAGES_ONLY_RELEASES = ["0.9.0-beta.1"];

/**
 * Releases that published everything but the FIPS image on UBI 9, which came
 * after them. A version in neither list is held to all of RELEASE_ARTIFACTS.
 */
export const RELEASES_BEFORE_UBI9 = ["0.9.0-beta.2"];

const VERSION = /^v?([0-9]+\.[0-9]+\.[0-9]+(?:-(?:beta|rc)\.[0-9]+)?)$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

const USAGE = "Usage: node scripts/release-read-back.mjs --version X.Y.Z";

/** The exact certificate identity a release of `version` is signed under. */
export const certificateIdentity = (version) =>
  `${SIGNER_WORKFLOW}@refs/tags/v${version}`;

/**
 * The version the command line names, without a leading `v`, or an Error
 * naming the argument refused. `--version` is the only argument.
 */
export function parseArguments(argv) {
  if (argv.length !== 2 || argv[0] !== "--version") {
    throw new Error(
      argv.length === 0
        ? "--version is required."
        : `The only argument is --version; got \`${argv.join(" ")}\`.`,
    );
  }
  const match = VERSION.exec(argv[1]);
  if (match === null) {
    throw new Error(
      `--version must be a release version such as 1.2.3 or 1.2.3-beta.1; got \`${argv[1]}\`.`,
    );
  }
  return match[1];
}

/** The artifacts a release of `version` published, each as RELEASE_ARTIFACTS holds it. */
export function releaseContents(version) {
  if (RELEASES_BEFORE_UBI9.includes(version))
    return RELEASE_ARTIFACTS.filter(({ name }) => name !== "fips-ubi9");
  if (!IMAGES_ONLY_RELEASES.includes(version)) return RELEASE_ARTIFACTS;
  return RELEASE_ARTIFACTS.filter(({ name }) =>
    ["image", "fips"].includes(name),
  ).map((artifact) => ({ ...artifact, attested: false }));
}

/** The arguments of the `cosign` call a check makes against a reference. */
export function cosignArguments(kind, reference, version) {
  const pin = [
    "--certificate-identity",
    certificateIdentity(version),
    "--certificate-oidc-issuer",
    CERTIFICATE_OIDC_ISSUER,
  ];
  return kind === "attestation"
    ? [
        "verify-attestation",
        "--type",
        PROVENANCE_PREDICATE_TYPE,
        ...pin,
        reference,
      ]
    : ["verify", ...pin, reference];
}

const COMMAND = { attestation: "verify-attestation", signature: "verify" };

/** Why a check did not complete, as a result's `incomplete` field names it. */
export const TIMED_OUT = "timed out";
export const PULL_LIMIT = "refused under the registry's pull limit";

const PULL_LIMIT_OUTPUT = /toomanyrequests|too many requests/i;

/**
 * Every check of `version`, run in order, as `{kind, reference, passed,
 * detail}`. A check that did not pass because a request timed out or a
 * registry refused it under its pull limit, which says nothing about the
 * release, also has `incomplete`, TIMED_OUT or PULL_LIMIT.
 * `resolveDigest(tagReference)` returns the digest a tag names or throws, the
 * error's `incomplete` set for one of those two; `runCosign(args)` returns
 * `{status, output}`, `incomplete` set for a timeout.
 */
export async function verifyRelease(version, { resolveDigest, runCosign }) {
  const results = [];
  for (const artifact of releaseContents(version)) {
    const tag = `${version}${artifact.tagSuffix}`;
    const resolved = [];
    for (const repository of artifact.repositories) {
      const reference = `${repository}:${tag}`;
      try {
        resolved.push({
          repository,
          reference,
          digest: await resolveDigest(reference),
        });
      } catch (error) {
        resolved.push({
          repository,
          reference,
          error: error.message,
          incomplete: error.incomplete,
        });
      }
    }
    for (const entry of resolved) {
      if (entry.digest === undefined) {
        results.push({
          kind: "tag",
          reference: entry.reference,
          passed: false,
          detail: entry.error,
          ...(entry.incomplete && { incomplete: entry.incomplete }),
        });
        continue;
      }
      const other = resolved.find(
        (candidate) =>
          candidate !== entry &&
          candidate.digest !== undefined &&
          candidate.digest !== entry.digest,
      );
      results.push({
        kind: "tag",
        reference: entry.reference,
        passed: other === undefined,
        detail:
          other === undefined
            ? `names ${entry.digest}`
            : `names ${entry.digest}, but ${other.reference} names ${other.digest}`,
      });
    }
    for (const { repository, digest } of resolved) {
      if (digest === undefined) continue;
      const byDigest = `${repository}@${digest}`;
      const kinds = artifact.attested
        ? ["attestation", "signature"]
        : ["signature"];
      for (const kind of kinds) {
        const { status, output, incomplete } = runCosign(
          cosignArguments(kind, byDigest, version),
        );
        const unfinished =
          status === 0
            ? undefined
            : (incomplete ??
              (PULL_LIMIT_OUTPUT.test(output) ? PULL_LIMIT : undefined));
        results.push({
          kind,
          reference: byDigest,
          passed: status === 0,
          detail:
            status === 0
              ? `cosign ${COMMAND[kind]} passed`
              : `cosign ${COMMAND[kind]} ${unfinished ? "did not complete" : "failed"}: ${output.trim().split("\n").slice(-3).join(" ")}`,
          ...(unfinished && { incomplete: unfinished }),
        });
      }
    }
  }
  return results;
}

const MANIFEST_TYPES = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

// Docker Hub serves the registry API from another host than its name.
const API_HOSTS = { "docker.io": "registry-1.docker.io" };

// An anonymous pull of a repository that is missing or private is refused
// with one of these, ghcr.io's token service answering 403.
const NOT_PUBLIC = [401, 403];

const REQUEST_TIMEOUT_MS = 30_000;

const refusal = (message, incomplete) =>
  Object.assign(new Error(message), { incomplete });

const isTimeout = (error) =>
  error.name === "TimeoutError" ||
  /TIMEOUT|TIMEDOUT/.test(error.cause?.code ?? "");

/**
 * The digest a `host/repository:tag` reference names on its registry, read
 * with an anonymous pull token from the registry's own challenge. Throws a
 * message naming what the registry answered, with `incomplete` set to
 * TIMED_OUT or PULL_LIMIT when the request timed out or the registry answered
 * 429.
 */
export async function registryDigest(reference, fetchImpl = fetch) {
  const match = /^([^/]+)\/(.+):([^:/]+)$/.exec(reference);
  if (match === null) throw new Error(`\`${reference}\` is not host/name:tag`);
  const [, host, path, tag] = match;
  const apiHost = API_HOSTS[host] ?? host;
  const url = `https://${apiHost}/v2/${path}/manifests/${tag}`;
  const headers = { accept: MANIFEST_TYPES };
  const request = async (target, init = {}) => {
    try {
      return await fetchImpl(target, {
        ...init,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (isTimeout(error)) {
        throw refusal(
          `the request to ${new URL(target).host} timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds`,
          TIMED_OUT,
        );
      }
      throw new Error(
        `could not reach ${new URL(target).host}: ${[error.cause?.code, error.cause?.message].filter(Boolean).join(" ") || error.message}`,
      );
    }
  };
  let response = await request(url, { method: "HEAD", headers });
  if (response.status === 401) {
    const challenge = response.headers.get("www-authenticate") ?? "";
    const fields = Object.fromEntries(
      [...challenge.matchAll(/(\w+)="([^"]*)"/g)].map((field) => [
        field[1],
        field[2],
      ]),
    );
    if (fields.realm === undefined) {
      throw new Error(
        "the registry refused the request and named no token service",
      );
    }
    const tokenUrl = new URL(fields.realm);
    if (fields.service) tokenUrl.searchParams.set("service", fields.service);
    tokenUrl.searchParams.set(
      "scope",
      fields.scope ?? `repository:${path}:pull`,
    );
    const tokenResponse = await request(tokenUrl.href);
    if (tokenResponse.status === 429) {
      throw refusal("the registry's token service answered 429", PULL_LIMIT);
    }
    if (!tokenResponse.ok) {
      throw new Error(
        `the registry's token service answered ${tokenResponse.status}${NOT_PUBLIC.includes(tokenResponse.status) ? ", so the repository does not exist or is not public" : ""}`,
      );
    }
    const body = await tokenResponse.json();
    headers.authorization = `Bearer ${body.token ?? body.access_token}`;
    response = await request(url, { method: "HEAD", headers });
  }
  if (response.status === 429) {
    throw refusal("the registry answered 429", PULL_LIMIT);
  }
  if (!response.ok) {
    throw new Error(
      response.status === 404
        ? "the registry has no such tag"
        : `the registry answered ${response.status}${NOT_PUBLIC.includes(response.status) ? ", so the repository does not exist or is not public" : ""}`,
    );
  }
  const digest = response.headers.get("docker-content-digest");
  if (!DIGEST.test(digest ?? "")) {
    throw new Error(
      `the registry reported \`${digest}\` as the digest, not sha256: followed by 64 lowercase hex characters`,
    );
  }
  return digest;
}

const COSIGN_TIMEOUT_MS = 180_000;

/**
 * `cosign` run with `args`, as `{status, output}`, output its stderr, and
 * `incomplete` TIMED_OUT when it ran past its time limit.
 */
export function runCosign(args) {
  const result = spawnSync("cosign", args, {
    encoding: "utf8",
    timeout: COSIGN_TIMEOUT_MS,
  });
  if (result.error !== undefined) {
    return {
      status: 1,
      output: `cosign could not be run: ${result.error.message}`,
      ...(result.error.code === "ETIMEDOUT" && { incomplete: TIMED_OUT }),
    };
  }
  return { status: result.status ?? 1, output: `${result.stderr}` };
}

/** The results as the lines the command prints, one per check. */
export function reportLines(results) {
  return results.map(
    ({ kind, reference, passed, detail, incomplete }) =>
      `${passed ? "PASS" : incomplete ? "INCOMPLETE" : "FAIL"}  ${kind.padEnd(11)} ${reference}: ${detail}`,
  );
}

/**
 * The whole command over `argv`: `{exitCode, version, results, lines,
 * errors}`, where `lines` go to stdout and `errors` to stderr. The registry and
 * cosign calls default to the real ones.
 */
export async function verifyCommand(
  argv,
  { resolveDigest = registryDigest, runCosign: cosign = runCosign } = {},
) {
  let version;
  try {
    version = parseArguments(argv);
  } catch (error) {
    return {
      exitCode: 1,
      results: [],
      lines: [],
      errors: [error.message, USAGE],
    };
  }
  const results = await verifyRelease(version, {
    resolveDigest,
    runCosign: cosign,
  });
  const lines = reportLines(results);
  const unpassed = results.filter(({ passed }) => !passed);
  const failed = unpassed.filter(({ incomplete }) => !incomplete);
  const unfinished = unpassed.filter(({ incomplete }) => incomplete);
  if (results.length === 0) {
    return {
      exitCode: 1,
      version,
      results,
      lines,
      errors: [`No check ran for release ${version}.`],
    };
  }
  if (unpassed.length > 0) {
    return {
      exitCode: 1,
      version,
      results,
      lines,
      errors: [
        ...(failed.length > 0
          ? [
              `${failed.length} of ${results.length} checks failed for release ${version}. Each FAIL line names the reference that failed. What to do: docs/RELEASES.md, The post-release checks.`,
            ]
          : []),
        ...(unfinished.length > 0
          ? [
              `${unfinished.length} of ${results.length} checks did not complete for release ${version}, which says nothing about the release. Each INCOMPLETE line names the reference and why. Run the verification again later.`,
            ]
          : []),
      ],
    };
  }
  return {
    exitCode: 0,
    version,
    results,
    lines: [
      ...lines,
      `All ${results.length} checks passed for release ${version}.`,
    ],
    errors: [],
  };
}

// Writes the results where a GitHub Actions job reads them: an annotation per
// failure, the run's summary page, the `failed` step output that
// verify-release.yaml's issue names the failed references from, and the
// `incomplete` step output, one `<kind> <reference> <reason>` line per check
// that did not complete, which scripts/release-reverify.mjs reads.
function reportToActions({ version, results }) {
  const unpassed = results.filter(({ passed }) => !passed);
  const failed = unpassed.filter(({ incomplete }) => !incomplete);
  const unfinished = unpassed.filter(({ incomplete }) => incomplete);
  for (const { kind, reference, detail, incomplete } of unpassed) {
    console.log(
      `::error::The ${kind} check of ${reference} ${incomplete ? `did not complete (${incomplete})` : "failed"}: ${detail}`,
    );
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        `## Verification of release ${version}`,
        "",
        "| Result | Check | Reference | Detail |",
        "| --- | --- | --- | --- |",
        ...results.map(
          ({ kind, reference, passed, detail, incomplete }) =>
            `| ${passed ? "pass" : incomplete ? "INCOMPLETE" : "FAIL"} | ${kind} | \`${reference}\` | ${detail.replaceAll("|", "\\|")} |`,
        ),
        "",
      ].join("\n"),
    );
  }
  for (const [name, checks, describe] of [
    ["failed", failed, ({ kind, reference }) => `${kind} ${reference}`],
    [
      "incomplete",
      unfinished,
      ({ kind, reference, incomplete }) => `${kind} ${reference} ${incomplete}`,
    ],
  ]) {
    if (!process.env.GITHUB_OUTPUT || checks.length === 0) continue;
    const delimiter = `${name.toUpperCase()}_${randomUUID()}`;
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      [`${name}<<${delimiter}`, ...checks.map(describe), delimiter, ""].join(
        "\n",
      ),
    );
  }
}

// CLI entry: only runs when invoked directly, so a test can import the
// functions without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outcome = await verifyCommand(process.argv.slice(2));
  for (const line of outcome.lines) console.log(line);
  if (process.env.GITHUB_ACTIONS === "true" && outcome.version !== undefined) {
    reportToActions(outcome);
  }
  for (const line of outcome.errors) console.error(line);
  process.exit(outcome.exitCode);
}

#!/usr/bin/env node
// The post-release read-back: what a partner or a cluster verifies, read from
// the registries the release published to. release.yaml's
// `verify-registry-attestations` job runs it after every release, by the
// digests the publish and chart jobs expose, and its `read-back-release` job
// runs it on demand against a published release (docs/RELEASES.md, The
// post-release checks).
//
//   node scripts/release-read-back.mjs --version X.Y.Z
//     [--artifacts image,fips,sftp-relay,chart] [--checks tag,attestation,signature]
//     [--digest image=sha256:...[,fips=sha256:...]]...
//
// For each artifact, on ghcr.io and on Docker Hub:
//
//   - tag: the version tag (`X.Y.Z`, the FIPS image's `X.Y.Z-fips`) names the
//     digest. The floating tags are not read: a later release moves them.
//   - attestation: `cosign verify-attestation` of the SLSA build provenance, by
//     digest, for an artifact the release attests (every image; not the chart).
//   - signature: `cosign verify` by digest.
//
// The cosign arguments are the ones docs/RELEASES.md publishes, held to it by
// `npm run check:release-signing`. An artifact given no `--digest` takes the
// digest its ghcr.io version tag names, never a floating tag's. Every check
// runs, a failure names the reference that failed, and the exit code is 1 if
// any check failed or an argument is refused. Needs `cosign` on the PATH and
// the network; no login, since every artifact is public.

import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The signer docs/RELEASES.md publishes for every release artifact. */
export const CERTIFICATE_IDENTITY_REGEXP =
  "^https://github\\.com/georgetown-mdi/alcove/\\.github/workflows/release\\.yaml@refs/tags/v[0-9]+\\.[0-9]+\\.[0-9]+(-(beta|rc)\\.[0-9]+)?$";

/** The OIDC issuer docs/RELEASES.md publishes beside that signer. */
export const CERTIFICATE_OIDC_ISSUER =
  "https://token.actions.githubusercontent.com";

/** The predicate type of the build provenance the release attests. */
export const PROVENANCE_PREDICATE_TYPE = "https://slsa.dev/provenance/v1";

/**
 * What a release publishes and this reads back: each artifact's name on the
 * command line, its repository on each registry, ghcr.io first, the suffix of
 * its version tag, and whether the release attests it.
 */
export const READ_BACK_ARTIFACTS = [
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

/** The checks, in the order each reference runs them. */
export const CHECK_KINDS = ["tag", "attestation", "signature"];

const VERSION = /^v?([0-9]+\.[0-9]+\.[0-9]+(?:-(?:beta|rc)\.[0-9]+)?)$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const LIST_SEPARATOR = /[\s,]+/;

const USAGE =
  "Usage: node scripts/release-read-back.mjs --version X.Y.Z [--artifacts image,fips,sftp-relay,chart] [--checks tag,attestation,signature] [--digest image=sha256:...]";

const listOf = (value) => value.split(LIST_SEPARATOR).filter(Boolean);

function namesFrom(value, known, what) {
  const names = listOf(value);
  const unknown = names.filter((name) => !known.includes(name));
  if (names.length === 0 || unknown.length > 0) {
    throw new Error(
      `${what} must name one or more of ${known.join(", ")}; got \`${value}\`.`,
    );
  }
  return [...new Set(names)];
}

/**
 * The command line as `{version, artifacts, checks, digests}`, or an Error
 * naming the argument refused. `digests` maps an artifact name to the digest
 * the caller gives for it.
 */
export function parseArguments(argv) {
  const artifactNames = READ_BACK_ARTIFACTS.map(({ name }) => name);
  const parsed = {
    version: undefined,
    artifacts: artifactNames,
    checks: CHECK_KINDS,
    digests: {},
  };
  for (let at = 0; at < argv.length; at += 2) {
    const [flag, value] = [argv[at], argv[at + 1]];
    if (value === undefined) throw new Error(`${flag} needs a value.`);
    if (flag === "--version") {
      const match = VERSION.exec(value);
      if (match === null) {
        throw new Error(
          `--version must be a release version such as 1.2.3 or 1.2.3-beta.1; got \`${value}\`.`,
        );
      }
      parsed.version = match[1];
    } else if (flag === "--artifacts") {
      parsed.artifacts = namesFrom(value, artifactNames, "--artifacts");
    } else if (flag === "--checks") {
      parsed.checks = namesFrom(value, CHECK_KINDS, "--checks");
    } else if (flag === "--digest") {
      const pairs = listOf(value);
      if (pairs.length === 0) throw new Error("--digest needs a value.");
      for (const pair of pairs) {
        const [name, digest, ...rest] = pair.split("=");
        if (
          !artifactNames.includes(name) ||
          rest.length > 0 ||
          !DIGEST.test(digest ?? "")
        ) {
          throw new Error(
            `--digest takes artifact=sha256:<64 lowercase hex characters>, the artifact one of ${artifactNames.join(", ")}; got \`${pair}\`.`,
          );
        }
        parsed.digests[name] = digest;
      }
    } else {
      throw new Error(`Unknown argument \`${flag}\`.`);
    }
  }
  if (parsed.version === undefined) throw new Error("--version is required.");
  return parsed;
}

/** The arguments of the `cosign` call a check makes against a reference. */
export function cosignArguments(kind, reference) {
  const pin = [
    "--certificate-identity-regexp",
    CERTIFICATE_IDENTITY_REGEXP,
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

/**
 * Every check of the read-back, run in order, as `{kind, reference, passed,
 * detail}`. `resolveDigest(tagReference)` returns the digest a tag names or
 * throws; `runCosign(args)` returns `{status, output}`.
 */
export async function readBack(
  { version, artifacts, checks, digests },
  { resolveDigest, runCosign },
) {
  const results = [];
  for (const artifact of READ_BACK_ARTIFACTS) {
    if (!artifacts.includes(artifact.name)) continue;
    const tag = `${version}${artifact.tagSuffix}`;
    const [ghcr] = artifact.repositories;
    let expected = digests[artifact.name];
    let source = `the digest given for ${artifact.name}`;
    if (expected === undefined) {
      try {
        expected = await resolveDigest(`${ghcr}:${tag}`);
        source = `the digest ${ghcr}:${tag} names`;
      } catch (error) {
        results.push({
          kind: "tag",
          reference: `${ghcr}:${tag}`,
          passed: false,
          detail: `no digest to check ${artifact.name} by: ${error.message}`,
        });
        continue;
      }
    }
    for (const repository of artifact.repositories) {
      const byDigest = `${repository}@${expected}`;
      if (checks.includes("tag")) {
        const tagReference = `${repository}:${tag}`;
        try {
          const named = await resolveDigest(tagReference);
          results.push({
            kind: "tag",
            reference: tagReference,
            passed: named === expected,
            detail:
              named === expected
                ? `names ${named}`
                : `names ${named}, not ${expected}, ${source}`,
          });
        } catch (error) {
          results.push({
            kind: "tag",
            reference: tagReference,
            passed: false,
            detail: error.message,
          });
        }
      }
      for (const kind of ["attestation", "signature"]) {
        if (!checks.includes(kind)) continue;
        if (kind === "attestation" && !artifact.attested) continue;
        const { status, output } = runCosign(cosignArguments(kind, byDigest));
        results.push({
          kind,
          reference: byDigest,
          passed: status === 0,
          detail:
            status === 0
              ? `cosign ${kind === "attestation" ? "verify-attestation" : "verify"} passed`
              : `cosign ${kind === "attestation" ? "verify-attestation" : "verify"} failed: ${output.trim().split("\n").slice(-3).join(" ")}`,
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

/**
 * The digest a `host/repository:tag` reference names on its registry, read
 * with an anonymous pull token from the registry's own challenge. Throws a
 * message naming what the registry answered.
 */
export async function registryDigest(reference, fetchImpl = fetch) {
  const match = /^([^/]+)\/(.+):([^:/]+)$/.exec(reference);
  if (match === null) throw new Error(`\`${reference}\` is not host/name:tag`);
  const [, host, path, tag] = match;
  const apiHost = API_HOSTS[host] ?? host;
  const url = `https://${apiHost}/v2/${path}/manifests/${tag}`;
  const headers = { accept: MANIFEST_TYPES };
  const request = async (target, init) => {
    try {
      return await fetchImpl(target, init);
    } catch (error) {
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
    if (!tokenResponse.ok) {
      throw new Error(
        `the registry's token service answered ${tokenResponse.status}${NOT_PUBLIC.includes(tokenResponse.status) ? ", so the repository does not exist or is not public" : ""}`,
      );
    }
    const body = await tokenResponse.json();
    headers.authorization = `Bearer ${body.token ?? body.access_token}`;
    response = await request(url, { method: "HEAD", headers });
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

function runCosign(args) {
  const result = spawnSync("cosign", args, { encoding: "utf8" });
  if (result.error !== undefined) {
    return {
      status: 1,
      output: `cosign could not be run: ${result.error.message}`,
    };
  }
  return { status: result.status ?? 1, output: `${result.stderr}` };
}

/** The results as the lines the command prints, one per check. */
export function reportLines(results) {
  return results.map(
    ({ kind, reference, passed, detail }) =>
      `${passed ? "PASS" : "FAIL"}  ${kind.padEnd(11)} ${reference}: ${detail}`,
  );
}

// CLI entry: only runs when invoked directly, so the test can import the pure
// functions without the process.exit.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let parsed;
  try {
    parsed = parseArguments(process.argv.slice(2));
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    process.exit(1);
  }
  const results = await readBack(parsed, {
    resolveDigest: registryDigest,
    runCosign,
  });
  for (const line of reportLines(results)) console.log(line);
  const failed = results.filter(({ passed }) => !passed);
  if (process.env.GITHUB_ACTIONS === "true") {
    for (const { kind, reference, detail } of failed) {
      console.log(
        `::error::The ${kind} read-back of ${reference} failed: ${detail}`,
      );
    }
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        `## Read-back of release ${parsed.version}`,
        "",
        "| Result | Check | Reference | Detail |",
        "| --- | --- | --- | --- |",
        ...results.map(
          ({ kind, reference, passed, detail }) =>
            `| ${passed ? "pass" : "FAIL"} | ${kind} | \`${reference}\` | ${detail.replaceAll("|", "\\|")} |`,
        ),
        "",
      ].join("\n"),
    );
  }
  if (results.length === 0) {
    console.error("No check ran: the artifacts and checks chosen leave none.");
    process.exit(1);
  }
  if (failed.length > 0) {
    console.error(
      `\n${failed.length} of ${results.length} checks failed. Each FAIL line names the reference that failed, which a partner verifying it there fails on too. What to do: docs/RELEASES.md, The post-release checks.`,
    );
    process.exit(1);
  }
  console.log(
    `\nAll ${results.length} checks passed for release ${parsed.version}.`,
  );
}

#!/usr/bin/env node
// The post-release verification: what a partner or a cluster verifies, read
// from the registries a release published to, given nothing but the version,
// and compared with the digests the release recorded.
// .github/workflows/verify-release.yaml runs it after every release, daily on
// each published release through scripts/release-reverify.mjs, and on demand,
// and anyone with Cosign can run it the same way (docs/RELEASES.md,
// The post-release checks):
//
//   node scripts/release-read-back.mjs --version X.Y.Z
//
// The record is one line per artifact in the notes of the version's GitHub
// Release, written by release.yaml's setup-scripts job (recordedDigests reads
// it). `--record <file>` reads those lines from a file instead: the workflow
// passes the release run's own copy, since the GitHub Release is still a
// draft, and the daily re-check passes the notes it listed. A file that cannot
// be read is a check that did not complete. `--no-record` says that the release
// left no record, which is a failed check.
//
//   - record: the record names exactly one digest for each artifact. The
//     releases in RELEASES_WITHOUT_RECORDED_DIGESTS may lack the ones listed
//     there, and the report names each one lacking.
//
// For each artifact the release published -- the default image, the `-fips`
// image, the SFTP relay image and the Helm chart -- on ghcr.io and on Docker
// Hub:
//
//   - tag: the version tag (`X.Y.Z`, the FIPS image's `X.Y.Z-fips`) resolves to
//     a digest, that digest is the one recorded for the artifact, and the two
//     registries' digests are the same. The floating tags are not read: a later
//     release moves them.
//   - attestation: `cosign verify-attestation` of the SLSA build provenance, by
//     that digest, for every image.
//   - signature: `cosign verify` by that digest.
//
// A release may also have the Windows installer, a file of its GitHub Release
// alone, whose line release.yaml's windows-installer-publish job adds to the
// notes. A record with no such line is a release without the installer, which
// is not a failure:
//
//   - file: the file downloaded from the GitHub Release has the recorded
//     digest.
//
// Both cosign calls pin the exact signer of that version, release.yaml at the
// tag `vX.Y.Z`, and GitHub Actions' issuer, rather than the regexp
// docs/RELEASES.md publishes, which any release's signature satisfies. Every
// check runs, each failure names its reference, and the exit code is 1 if any
// check failed, did not complete (a request timed out, a registry or GitHub
// refused it under a limit, or what it reads could not be fetched), or the
// arguments are refused. Needs `cosign` on the PATH and the network; no
// login, since every artifact and every published release's notes and files
// are public. GH_TOKEN, when set, is sent with the read of the notes alone,
// which GitHub limits per address without one.

import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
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
 * What a release publishes: each artifact's name, the title a report gives it,
 * its repository on each registry, ghcr.io first, the suffix of its version
 * tag, what precedes that tag on its line of the digest record, and whether
 * the release attests it.
 */
export const RELEASE_ARTIFACTS = [
  {
    name: "image",
    title: "default image",
    repositories: ["ghcr.io/georgetown-mdi/alcove", "docker.io/gumdi/alcove"],
    tagSuffix: "",
    recordPrefix: "",
    attested: true,
  },
  {
    name: "fips",
    title: "FIPS variant image",
    repositories: ["ghcr.io/georgetown-mdi/alcove", "docker.io/gumdi/alcove"],
    tagSuffix: "-fips",
    recordPrefix: "",
    attested: true,
  },
  {
    name: "sftp-relay",
    title: "SFTP relay image",
    repositories: [
      "ghcr.io/georgetown-mdi/alcove-sftp-relay",
      "docker.io/gumdi/alcove-sftp-relay",
    ],
    tagSuffix: "",
    recordPrefix: "SFTP relay ",
    attested: true,
  },
  {
    name: "chart",
    title: "Helm chart",
    repositories: [
      "ghcr.io/georgetown-mdi/alcove-chart",
      "docker.io/gumdi/alcove-chart",
    ],
    tagSuffix: "",
    recordPrefix: "Helm chart ",
    attested: false,
  },
];

/**
 * Releases that published the two Alcove images alone, signed, with their
 * build provenance in GitHub's attestation store and none in the registries.
 * Every other version is held to all of RELEASE_ARTIFACTS.
 */
export const IMAGES_ONLY_RELEASES = ["0.9.0-beta.1"];

/**
 * The artifacts, by name, a release published without recording a digest for
 * them. Such a tag is compared with its other registry's alone, and the report
 * says so. In every other version a missing record is a failure.
 */
export const RELEASES_WITHOUT_RECORDED_DIGESTS = {
  "0.9.0-beta.2": ["chart"],
};

/** The Windows installer, a file of a release's GitHub Release, when it has one. */
export const WINDOWS_INSTALLER = {
  title: "Windows installer",
  file: "alcove-windows-x64.msi",
  recordPrefix: "Windows installer ",
};

const VERSION = /^v?([0-9]+\.[0-9]+\.[0-9]+(?:-(?:beta|rc)\.[0-9]+)?)$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

const USAGE =
  "Usage: node scripts/release-read-back.mjs --version X.Y.Z [--record <file> | --no-record]";

const REPOSITORY = "georgetown-mdi/alcove";

/** The page of the GitHub Release whose notes hold `version`'s record. */
export const releasePage = (version) =>
  `https://github.com/${REPOSITORY}/releases/tag/v${version}`;

/** Where a published release of `version` serves the Windows installer. */
export const installerUrl = (version) =>
  `https://github.com/${REPOSITORY}/releases/download/v${version}/${WINDOWS_INSTALLER.file}`;

/** The exact certificate identity a release of `version` is signed under. */
export const certificateIdentity = (version) =>
  `${SIGNER_WORKFLOW}@refs/tags/v${version}`;

/**
 * The version the command line names, without a leading `v`, with the file
 * `--record` names as `recordFile`, or `noRecord` for `--no-record`, or an
 * Error naming the argument refused.
 */
export function parseArguments(argv) {
  const recordGiven =
    argv.length === 4 && argv[2] === "--record" && argv[3] !== "";
  const noRecord = argv.length === 3 && argv[2] === "--no-record";
  if (
    argv[0] !== "--version" ||
    !(argv.length === 2 || recordGiven || noRecord)
  ) {
    throw new Error(
      argv.length === 0
        ? "--version is required."
        : `The arguments are --version, then optionally --record and a file, or --no-record; got \`${argv.join(" ")}\`.`,
    );
  }
  const match = VERSION.exec(argv[1]);
  if (match === null) {
    throw new Error(
      `--version must be a release version such as 1.2.3 or 1.2.3-beta.1; got \`${argv[1]}\`.`,
    );
  }
  return {
    version: match[1],
    ...(recordGiven && { recordFile: argv[3] }),
    ...(noRecord && { noRecord }),
  };
}

/** The artifacts a release of `version` published, each as RELEASE_ARTIFACTS holds it. */
export function releaseContents(version) {
  if (!IMAGES_ONLY_RELEASES.includes(version)) return RELEASE_ARTIFACTS;
  return RELEASE_ARTIFACTS.filter(({ name }) =>
    ["image", "fips"].includes(name),
  ).map((artifact) => ({ ...artifact, attested: false }));
}

const RECORDED_DIGEST = /^`(sha256:[0-9a-f]{64})`$/;

// What the lines of `record` that start with `start`, after their list
// marker, say of the artifact `title` names, as recordedDigests gives it.
function recordedDigest(record, start, title) {
  const values = record
    .split(/\r?\n/)
    .map((line) => /^\s*[-*+]\s+(.*?)\s*$/.exec(line)?.[1])
    .filter((item) => item?.startsWith(start))
    .map((item) => item.slice(start.length).trim());
  if (values.length === 0) return { missing: true };
  const malformed = values.find((value) => !RECORDED_DIGEST.test(value));
  if (malformed !== undefined) {
    return {
      problem: `gives \`${malformed}\` for the ${title}, not sha256: followed by 64 lowercase hex characters`,
    };
  }
  const digests = [
    ...new Set(values.map((value) => RECORDED_DIGEST.exec(value)[1])),
  ];
  return digests.length > 1
    ? {
        problem: `names more than one digest for the ${title}, ${digests.join(" and ")}`,
      }
    : { digest: digests[0] };
}

/**
 * What `record`, the text of `version`'s release notes, says of each artifact
 * of the release, by artifact name: `{digest}`, `{missing: true}` when no line
 * names it, or `{problem}` when its lines are malformed or name two digests.
 * An artifact's line is a list item of its record prefix, its own version tag
 * and its digest, `- <prefix>`X.Y.Z<suffix>`: `sha256:...``, and the prefix and
 * the whole tag must match, so no artifact's line is read as another's.
 */
export function recordedDigests(version, record) {
  return new Map(
    releaseContents(version).map(({ name, title, recordPrefix, tagSuffix }) => [
      name,
      recordedDigest(
        record,
        `${recordPrefix}\`${version}${tagSuffix}\`:`,
        title,
      ),
    ]),
  );
}

/**
 * What `record` says of `version`'s Windows installer, in the form
 * recordedDigests gives an artifact's: `{missing: true}` is a release without
 * the installer.
 */
export const recordedInstaller = (version, record) =>
  recordedDigest(
    record,
    `${WINDOWS_INSTALLER.recordPrefix}\`${version}\`:`,
    WINDOWS_INSTALLER.title,
  );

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
export const REQUEST_LIMIT = "refused under GitHub's request limit";
export const NOT_FETCHED = "could not be fetched";

const PULL_LIMIT_OUTPUT = /toomanyrequests|too many requests/i;

// The check of the record itself, as `{result, recorded, installer}`: its row
// of the report, with the titles of the artifacts it may lack and does in
// `unrecorded`, and what recordedDigests and recordedInstaller read, empty and
// undefined when nothing was read.
async function checkRecord(version, readRecord) {
  const row = { kind: "record", reference: releasePage(version) };
  let recorded;
  let installer;
  try {
    const record = await readRecord(version);
    recorded = recordedDigests(version, record);
    installer = recordedInstaller(version, record);
  } catch (error) {
    return {
      recorded: new Map(),
      result: {
        ...row,
        passed: false,
        detail: error.message,
        ...(error.incomplete && { incomplete: error.incomplete }),
      },
    };
  }
  const artifacts = releaseContents(version);
  const mayLack = RELEASES_WITHOUT_RECORDED_DIGESTS[version] ?? [];
  const problems = artifacts.flatMap(({ name, title }) => {
    const { missing, problem } = recorded.get(name);
    if (problem !== undefined) return [problem];
    return missing && !mayLack.includes(name)
      ? [`names no digest for the ${title}`]
      : [];
  });
  if (installer.problem !== undefined) problems.push(installer.problem);
  const unrecorded = artifacts
    .filter(({ name }) => recorded.get(name).missing && mayLack.includes(name))
    .map(({ title }) => title);
  return {
    recorded,
    installer,
    result: {
      ...row,
      passed: problems.length === 0,
      detail:
        problems.length > 0
          ? `the release's record ${problems.join("; it ")}`
          : `names one digest for each of ${artifacts.length - unrecorded.length} artifacts${unrecorded.map((title) => `, and none for the ${title}`).join("")}; ${installer.missing ? "no digest for a" : "one for the"} Windows installer`,
      ...(unrecorded.length > 0 && { unrecorded }),
    },
  };
}

/**
 * Every check of `version`, run in order, as `{kind, reference, passed,
 * detail}`. A check that did not pass because a request timed out, a registry
 * refused it under its pull limit or GitHub under its request limit, or what it
 * reads could not be fetched, which says nothing about the release, also has
 * `incomplete`, TIMED_OUT, PULL_LIMIT, REQUEST_LIMIT or NOT_FETCHED.
 * `readRecord(version)` returns the text recordedDigests reads and
 * `resolveDigest(tagReference)` the digest a tag names, and
 * `downloadDigest(url)` a file's; each throws, the error's `incomplete` set for
 * one of those four. `runCosign(args)` returns `{status, output}`, `incomplete`
 * set for a timeout.
 */
export async function verifyRelease(
  version,
  { readRecord, resolveDigest, downloadDigest, runCosign },
) {
  const {
    result: recordResult,
    recorded,
    installer,
  } = await checkRecord(version, readRecord);
  const results = [recordResult];
  for (const artifact of releaseContents(version)) {
    const expected = recorded.get(artifact.name)?.digest;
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
      const differsFromRecord =
        expected !== undefined && entry.digest !== expected;
      results.push({
        kind: "tag",
        reference: entry.reference,
        passed: other === undefined && !differsFromRecord,
        detail: [
          `names ${entry.digest}`,
          ...(differsFromRecord
            ? [
                `not ${expected}, the digest the release recorded for the ${artifact.title}`,
              ]
            : []),
          ...(other === undefined
            ? []
            : [`but ${other.reference} names ${other.digest}`]),
          ...(expected === undefined
            ? [
                recordResult.incomplete
                  ? "not compared with its recorded digest, which was not read"
                  : "with no recorded digest to compare it with",
              ]
            : []),
        ].join(", "),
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
  if (installer?.digest !== undefined) {
    results.push(
      await checkInstaller(version, installer.digest, downloadDigest),
    );
  }
  return results;
}

async function checkInstaller(version, expected, downloadDigest) {
  const row = { kind: "file", reference: installerUrl(version) };
  try {
    const digest = await downloadDigest(row.reference);
    return {
      ...row,
      passed: digest === expected,
      detail:
        digest === expected
          ? `has ${digest}`
          : `has ${digest}, not ${expected}, the digest the release recorded for the ${WINDOWS_INSTALLER.title}`,
    };
  } catch (error) {
    return {
      ...row,
      passed: false,
      detail: error.message,
      ...(error.incomplete && { incomplete: error.incomplete }),
    };
  }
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
 * TIMED_OUT when a request timed out, PULL_LIMIT on a 429, and NOT_FETCHED
 * when the registry or its token service could not be reached or answered with
 * a server error, or the token answer could not be read.
 */
export async function registryDigest(reference, fetchImpl = fetch) {
  const match = /^([^/]+)\/(.+):([^:/]+)$/.exec(reference);
  if (match === null) throw new Error(`\`${reference}\` is not host/name:tag`);
  const [, host, path, tag] = match;
  const apiHost = API_HOSTS[host] ?? host;
  const url = `https://${apiHost}/v2/${path}/manifests/${tag}`;
  const headers = { accept: MANIFEST_TYPES };
  const timedOut = (target) =>
    refusal(
      `the request to ${new URL(target).host} timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds`,
      TIMED_OUT,
    );
  const request = async (target, init = {}) => {
    try {
      return await fetchImpl(target, {
        ...init,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      if (isTimeout(error)) throw timedOut(target);
      throw refusal(
        `could not reach ${new URL(target).host}: ${[error.cause?.code, error.cause?.message].filter(Boolean).join(" ") || error.message}`,
        NOT_FETCHED,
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
      throw refusal(
        `the registry's token service answered ${tokenResponse.status}${NOT_PUBLIC.includes(tokenResponse.status) ? ", so the repository does not exist or is not public" : ""}`,
        tokenResponse.status >= 500 ? NOT_FETCHED : undefined,
      );
    }
    const body = await tokenResponse.json().catch((error) => {
      if (isTimeout(error)) throw timedOut(tokenUrl.href);
      throw refusal(
        "could not read the answer of the registry's token service",
        NOT_FETCHED,
      );
    });
    const token = body?.token ?? body?.access_token;
    if (typeof token !== "string") {
      throw refusal(
        "could not read the answer of the registry's token service",
        NOT_FETCHED,
      );
    }
    headers.authorization = `Bearer ${token}`;
    response = await request(url, { method: "HEAD", headers });
  }
  if (response.status === 429) {
    throw refusal("the registry answered 429", PULL_LIMIT);
  }
  if (!response.ok) {
    throw refusal(
      response.status === 404
        ? "the registry has no such tag"
        : `the registry answered ${response.status}${NOT_PUBLIC.includes(response.status) ? ", so the repository does not exist or is not public" : ""}`,
      response.status >= 500 ? NOT_FETCHED : undefined,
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

const RELEASES_API = `https://api.github.com/repos/${REPOSITORY}/releases/tags`;

const notesNotFetched = (error) =>
  isTimeout(error)
    ? refusal(
        `the request to api.github.com for the release's notes timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds`,
        TIMED_OUT,
      )
    : refusal(
        `could not fetch the release's notes from api.github.com: ${[error.cause?.code, error.cause?.message].filter(Boolean).join(" ") || error.message}`,
        NOT_FETCHED,
      );

/**
 * The notes of `version`'s published GitHub Release, which hold its digest
 * record, read with GH_TOKEN when it is set and without a login otherwise.
 * Throws a message naming what GitHub answered, with `incomplete` set to
 * TIMED_OUT, REQUEST_LIMIT or NOT_FETCHED unless GitHub answered that there is
 * no such release.
 */
export async function publishedRecord(
  version,
  fetchImpl = fetch,
  token = process.env.GH_TOKEN,
) {
  let response;
  try {
    response = await fetchImpl(`${RELEASES_API}/v${version}`, {
      headers: {
        accept: "application/vnd.github+json",
        ...(token && { authorization: `Bearer ${token}` }),
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw notesNotFetched(error);
  }
  if (
    response.status === 429 ||
    (response.status === 403 &&
      (response.headers.get("x-ratelimit-remaining") === "0" ||
        response.headers.has("retry-after")))
  ) {
    throw refusal(
      `GitHub answered ${response.status} to the read of the release's notes, under its request limit. Set GH_TOKEN, or try again in an hour`,
      REQUEST_LIMIT,
    );
  }
  if (response.status === 404) {
    throw new Error(
      `GitHub lists no published release v${version}, so there is no record to compare its tags with. Before the release is published, pass the record its release run kept: --record <file>`,
    );
  }
  if (!response.ok) {
    throw refusal(
      `GitHub answered ${response.status} to the read of the release's notes`,
      NOT_FETCHED,
    );
  }
  try {
    return (await response.json()).body ?? "";
  } catch (error) {
    throw notesNotFetched(error);
  }
}

// An arbitrary working value, for a file of about 50 MB.
const DOWNLOAD_TIMEOUT_MS = 300_000;

/**
 * The digest of the file a published GitHub Release serves at `url`, as
 * `sha256:<hex>`, read without a login. Throws a message naming what GitHub
 * answered, with `incomplete` set to TIMED_OUT, REQUEST_LIMIT or NOT_FETCHED
 * unless GitHub answered that there is no such file.
 */
export async function releaseFileDigest(url, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(url, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (response.status === 404) {
      throw new Error("the release has no such file");
    }
    if (response.status === 429) {
      throw refusal("GitHub answered 429 to the download", REQUEST_LIMIT);
    }
    if (!response.ok) {
      throw refusal(
        `GitHub answered ${response.status} to the download`,
        NOT_FETCHED,
      );
    }
    const hash = createHash("sha256");
    for await (const chunk of response.body) hash.update(chunk);
    return `sha256:${hash.digest("hex")}`;
  } catch (error) {
    if (isTimeout(error)) {
      throw refusal(
        `the download timed out after ${DOWNLOAD_TIMEOUT_MS / 1000} seconds`,
        TIMED_OUT,
      );
    }
    // fetch reports a failed connection, and a body cut short, as a TypeError.
    if (error instanceof TypeError) {
      throw refusal(
        `could not download the file: ${[error.cause?.code, error.cause?.message].filter(Boolean).join(" ") || error.message}`,
        NOT_FETCHED,
      );
    }
    throw error;
  }
}

/**
 * The record in `file`, or an Error, its `incomplete` NOT_FETCHED, saying that
 * it could not be read.
 */
export function recordFromFile(file) {
  try {
    return readFileSync(file, "utf8");
  } catch (error) {
    throw refusal(
      `the release's record could not be read from ${file}: ${error.code ?? error.message}`,
      NOT_FETCHED,
    );
  }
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

/** One sentence per artifact the release may lack a digest for and does. */
export function unrecordedNotes(version, results) {
  return results
    .flatMap(({ unrecorded }) => unrecorded ?? [])
    .map(
      (title) =>
        `Release ${version} recorded no digest for the ${title}, so its two tags were compared with each other alone.`,
    );
}

/**
 * The whole command over `argv`: `{exitCode, version, results, lines,
 * errors}`, where `lines` go to stdout and `errors` to stderr. The GitHub,
 * registry and cosign calls default to the real ones; a file `--record` names
 * is read in place of `readRecord`, and `--no-record` reads nothing.
 */
export async function verifyCommand(
  argv,
  {
    readRecord = publishedRecord,
    resolveDigest = registryDigest,
    downloadDigest = releaseFileDigest,
    runCosign: cosign = runCosign,
  } = {},
) {
  let version;
  let recordFile;
  let noRecord;
  try {
    ({ version, recordFile, noRecord } = parseArguments(argv));
  } catch (error) {
    return {
      exitCode: 1,
      results: [],
      lines: [],
      errors: [error.message, USAGE],
    };
  }
  const results = await verifyRelease(version, {
    readRecord: (asked) => {
      if (noRecord) {
        throw new Error("the release left no record of its digests");
      }
      return recordFile === undefined
        ? readRecord(asked)
        : recordFromFile(recordFile);
    },
    resolveDigest,
    downloadDigest,
    runCosign: cosign,
  });
  const lines = reportLines(results);
  const unpassed = results.filter(({ passed }) => !passed);
  const failed = unpassed.filter(({ incomplete }) => !incomplete);
  const unfinished = unpassed.filter(({ incomplete }) => incomplete);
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
      ...unrecordedNotes(version, results),
    ],
    errors: [],
  };
}

// Writes the results where a GitHub Actions job reads them: an annotation per
// failure and per artifact with no recorded digest, the run's summary page, the `failed` step output that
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
  for (const note of unrecordedNotes(version, results)) {
    console.log(`::notice::${note}`);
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

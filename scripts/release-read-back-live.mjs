#!/usr/bin/env node
// The behavioural test of release-read-back.mjs, run against what a past
// release published: `node scripts/release-read-back-live.mjs`.
// verify-release.yaml runs it on a pull request touching the verifier, its
// workflow or docs/RELEASES.md, so a check removed, loosened or made
// non-failing fails here rather than after the next release. Four cases:
//
//   1. GOOD_RELEASE passes, run as a partner runs it, in a process of its own,
//      every check it makes listed and each tag naming the digest pinned here,
//      which is the one its GitHub Release's notes record for every artifact
//      but the chart, for which they record none.
//   2. An unsigned reference fails: GOOD_RELEASE with its default image's tags
//      naming UNSIGNED_DIGEST, one platform's manifest inside that release's
//      image index, which no release signed or attested.
//   3. A moved tag fails: MOVED_VERSION's tags naming GOOD_RELEASE's digests,
//      which are signed, but under GOOD_RELEASE's identity. The regexp
//      docs/RELEASES.md publishes would accept them.
//   4. A tag naming another artifact's digest fails: GOOD_RELEASE with its
//      `-fips` tags naming its default image's digest, whose signature and
//      attestation verify.
//
// Cases 2 to 4 stand in for the registry's tag lookup, and case 3 for the
// record of a version with no release: the cosign calls and the digests they
// name are real. Needs `cosign` on the PATH
// and the network, and sends GH_TOKEN, when set, with the reads of the notes.
// Exit 0 when every case holds, 1 otherwise.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  certificateIdentity,
  registryDigest,
  releasePage,
  runCosign,
  verifyCommand,
} from "./release-read-back.mjs";

/** A release that published every artifact the verification checks. */
export const GOOD_RELEASE = "0.9.0-beta.2";

/**
 * What GOOD_RELEASE published: the digest each artifact's version tag names on
 * both registries, whether the release attested it, the prefix of its line in
 * the digest record, and whether GOOD_RELEASE's notes have that line. Written out rather than
 * read from RELEASE_ARTIFACTS, so an artifact dropped there fails case 1.
 */
export const GOOD_ARTIFACTS = [
  {
    repositories: ["ghcr.io/georgetown-mdi/alcove", "docker.io/gumdi/alcove"],
    tag: GOOD_RELEASE,
    digest:
      "sha256:b3f194da9ec181d491875fa76828334535d58acd142eda9d568592dfe4e0e5f4",
    attested: true,
    recordPrefix: "",
    recorded: true,
  },
  {
    repositories: ["ghcr.io/georgetown-mdi/alcove", "docker.io/gumdi/alcove"],
    tag: `${GOOD_RELEASE}-fips`,
    digest:
      "sha256:be73001f8542f7ea099fe0138972a4ddd5cb17f33f4d6b9727cfbdf1c9b39522",
    attested: true,
    recordPrefix: "",
    recorded: true,
  },
  {
    repositories: [
      "ghcr.io/georgetown-mdi/alcove-sftp-relay",
      "docker.io/gumdi/alcove-sftp-relay",
    ],
    tag: GOOD_RELEASE,
    digest:
      "sha256:a0688ed35e0fb999626f76a4bc41e59d7d891586597c7f84a9a0b10878701be8",
    attested: true,
    recordPrefix: "SFTP relay ",
    recorded: true,
  },
  {
    repositories: [
      "ghcr.io/georgetown-mdi/alcove-chart",
      "docker.io/gumdi/alcove-chart",
    ],
    tag: GOOD_RELEASE,
    digest:
      "sha256:a11f80cf7160dbd5bb679e0d391dc3594b113af21e583cb86ff7e2735837c145",
    attested: false,
    recordPrefix: "Helm chart ",
    recorded: false,
  },
];

/** One platform's manifest inside GOOD_RELEASE's default image index. */
export const UNSIGNED_DIGEST =
  "sha256:149baee2b08aaf36dbfc5b6d67b266c6e4cf494b718eede6988795e7d8fd9c9e";

/** A version whose tags case 3 points at GOOD_RELEASE's digests. */
export const MOVED_VERSION = "0.9.0-beta.3";

const IMAGE_REPOSITORIES = GOOD_ARTIFACTS[0].repositories;

const SCRIPT = fileURLToPath(new URL("release-read-back.mjs", import.meta.url));

const sorted = (values) => [...values].sort();
const same = (left, right) =>
  JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));

/** Case 1: every problem with GOOD_RELEASE's run, empty when it passed. */
export function goodReleaseProblems() {
  const env = { ...process.env };
  delete env.GITHUB_ACTIONS;
  delete env.GITHUB_OUTPUT;
  delete env.GITHUB_STEP_SUMMARY;
  const run = spawnSync(process.execPath, [SCRIPT, "--version", GOOD_RELEASE], {
    encoding: "utf8",
    env,
  });
  const output = `${run.stdout}${run.stderr}`;
  const problems = [];
  if (run.status !== 0) {
    problems.push(`it exited ${run.status}, not 0:\n${output}`);
  }
  const expected = GOOD_ARTIFACTS.flatMap(
    ({ repositories, tag, digest, attested, recorded }) =>
      repositories.flatMap((repository) => [
        `PASS  tag         ${repository}:${tag}: names ${digest}${recorded ? "" : ", with no recorded digest to compare it with"}`,
        ...(attested
          ? [
              `PASS  attestation ${repository}@${digest}: cosign verify-attestation passed`,
            ]
          : []),
        `PASS  signature   ${repository}@${digest}: cosign verify passed`,
      ]),
  );
  expected.push(
    `PASS  record      ${releasePage(GOOD_RELEASE)}: names one digest for each of 3 artifacts, and none for the Helm chart; no digest for a Windows installer`,
  );
  const reported = run.stdout
    .split("\n")
    .filter((line) => /^(PASS|FAIL) {2}/.test(line));
  if (!same(reported, expected)) {
    problems.push(
      `it reported\n  ${reported.join("\n  ")}\nnot\n  ${expected.join("\n  ")}`,
    );
  }
  return problems;
}

// The registry's tag lookup with `rewrite` applied to each tag reference first.
const lookingUp = (rewrite) => async (reference) => {
  const answer = rewrite(reference);
  return answer.startsWith("sha256:") ? answer : registryDigest(answer);
};

const failedReferences = (outcome) =>
  outcome.results
    .filter(({ passed }) => !passed)
    .map(({ kind, reference }) => `${kind} ${reference}`);

const namedInFailLines = (outcome) =>
  outcome.results
    .filter(({ passed }) => !passed)
    .filter(
      ({ reference }) =>
        !outcome.lines.some(
          (line) => line.startsWith("FAIL") && line.includes(reference),
        ),
    )
    .map(({ reference }) => `no FAIL line names ${reference}`);

/** Case 2: every problem with the unsigned reference's run, empty when it failed as it should. */
export async function unsignedReferenceProblems() {
  const unsignedTags = new Set(
    IMAGE_REPOSITORIES.map((repository) => `${repository}:${GOOD_RELEASE}`),
  );
  const outcome = await verifyCommand(["--version", GOOD_RELEASE], {
    resolveDigest: lookingUp((reference) =>
      unsignedTags.has(reference) ? UNSIGNED_DIGEST : reference,
    ),
    runCosign,
  });
  const problems = [];
  if (outcome.exitCode !== 1) {
    problems.push(`it exited ${outcome.exitCode}, not 1`);
  }
  const failed = failedReferences(outcome);
  const expected = IMAGE_REPOSITORIES.flatMap((repository) => [
    `tag ${repository}:${GOOD_RELEASE}`,
    `attestation ${repository}@${UNSIGNED_DIGEST}`,
    `signature ${repository}@${UNSIGNED_DIGEST}`,
  ]);
  if (!same(failed, expected)) {
    problems.push(
      `it failed\n  ${failed.join("\n  ")}\nnot\n  ${expected.join("\n  ")}`,
    );
  }
  return [...problems, ...namedInFailLines(outcome)];
}

/** Case 3: every problem with the moved tags' run, empty when it failed as it should. */
export async function movedTagProblems() {
  const calls = [];
  const outcome = await verifyCommand(["--version", MOVED_VERSION], {
    readRecord: async () =>
      GOOD_ARTIFACTS.map(
        ({ recordPrefix, tag, digest }) =>
          `- ${recordPrefix}\`${tag.replace(GOOD_RELEASE, MOVED_VERSION)}\`: \`${digest}\``,
      ).join("\n"),
    resolveDigest: lookingUp((reference) =>
      reference.replace(`:${MOVED_VERSION}`, `:${GOOD_RELEASE}`),
    ),
    runCosign: (args) => {
      calls.push(args);
      return runCosign(args);
    },
  });
  const problems = [];
  if (outcome.exitCode !== 1) {
    problems.push(`it exited ${outcome.exitCode}, not 1`);
  }
  const failed = failedReferences(outcome);
  const expected = GOOD_ARTIFACTS.flatMap(
    ({ repositories, digest, attested }) =>
      repositories.flatMap((repository) => [
        ...(attested ? [`attestation ${repository}@${digest}`] : []),
        `signature ${repository}@${digest}`,
      ]),
  );
  if (!same(failed, expected)) {
    problems.push(
      `it failed\n  ${failed.join("\n  ")}\nnot\n  ${expected.join("\n  ")}`,
    );
  }
  const identity = certificateIdentity(MOVED_VERSION);
  const unpinned = calls.filter(
    (args) =>
      args[args.indexOf("--certificate-identity") + 1] !== identity ||
      args.includes("--certificate-identity-regexp"),
  );
  if (calls.length === 0 || unpinned.length > 0) {
    problems.push(
      `the cosign calls do not all pin \`--certificate-identity ${identity}\` alone: ${JSON.stringify(unpinned)}`,
    );
  }
  return [...problems, ...namedInFailLines(outcome)];
}

/** Case 4: every problem with the run whose `-fips` tags name the default image, empty when it failed as it should. */
export async function otherArtifactProblems() {
  const [image, fips] = GOOD_ARTIFACTS;
  const outcome = await verifyCommand(["--version", GOOD_RELEASE], {
    resolveDigest: lookingUp((reference) =>
      reference.endsWith(`:${fips.tag}`) ? image.digest : reference,
    ),
    runCosign,
  });
  const problems = [];
  if (outcome.exitCode !== 1) {
    problems.push(`it exited ${outcome.exitCode}, not 1`);
  }
  const failed = failedReferences(outcome);
  const expected = fips.repositories.map(
    (repository) => `tag ${repository}:${fips.tag}`,
  );
  if (!same(failed, expected)) {
    problems.push(
      `it failed\n  ${failed.join("\n  ")}\nnot\n  ${expected.join("\n  ")}`,
    );
  }
  for (const { passed, detail, reference } of outcome.results) {
    if (passed) continue;
    if (!detail.includes(image.digest) || !detail.includes(fips.digest)) {
      problems.push(`the failure of ${reference} does not name both digests`);
    }
  }
  return [...problems, ...namedInFailLines(outcome)];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const cases = [
    [`${GOOD_RELEASE} passes`, async () => goodReleaseProblems()],
    [
      `an unsigned reference under ${GOOD_RELEASE}'s tags fails`,
      unsignedReferenceProblems,
    ],
    [
      `${MOVED_VERSION}'s tags moved to ${GOOD_RELEASE}'s digests fail`,
      movedTagProblems,
    ],
    [
      `${GOOD_RELEASE}'s -fips tags naming its default image's digest fail`,
      otherArtifactProblems,
    ],
  ];
  let failures = 0;
  for (const [name, run] of cases) {
    const problems = await run();
    if (problems.length === 0) {
      console.log(`ok    ${name}`);
      continue;
    }
    failures += 1;
    console.log(`FAIL  ${name}:`);
    for (const problem of problems) console.log(`      ${problem}`);
  }
  if (failures > 0) {
    console.error(
      `\n${failures} of ${cases.length} cases did not hold. Read the failed cases above: a registry or Rekor outage fails a case with no change to the script, and a script change that alters a case's outcome changes what the post-release verification catches.`,
    );
    process.exit(1);
  }
  console.log(`\nAll ${cases.length} cases held.`);
}

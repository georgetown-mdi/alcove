#!/usr/bin/env node
// The behavioural test of release-read-back.mjs, run against what a past
// release published: `node scripts/release-read-back-live.mjs`.
// verify-release.yaml runs it on a pull request touching the verifier, its
// workflow or docs/RELEASES.md, so a check removed, loosened or made
// non-failing fails here rather than after the next release. Three cases:
//
//   1. GOOD_RELEASE passes, run as a partner runs it, in a process of its own,
//      every check it makes listed and each tag naming the digest pinned here.
//   2. An unsigned reference fails: GOOD_RELEASE with its default image's tags
//      naming UNSIGNED_DIGEST, one platform's manifest inside that release's
//      image index, which no release signed.
//   3. A moved tag fails: MOVED_VERSION's tags naming GOOD_RELEASE's digests,
//      which are signed, but under GOOD_RELEASE's identity. The regexp
//      docs/RELEASES.md publishes would accept them.
//
// Cases 2 and 3 stand in for the registry's tag lookup and nothing else: the
// cosign calls and the digests they name are real. GOOD_RELEASE published the
// two Alcove images alone, with no registry attestation, so the SFTP relay
// image, the Helm chart and `cosign verify-attestation` have no passing case
// here (docs/RELEASES.md, The post-release checks). Needs `cosign` on the PATH
// and the network. Exit 0 when every case holds, 1 otherwise.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  certificateIdentity,
  registryDigest,
  runCosign,
  verifyCommand,
} from "./release-read-back.mjs";

/** The newest release, and the one publishing the most of what is verified. */
export const GOOD_RELEASE = "0.9.0-beta.1";

/** The digests GOOD_RELEASE's version tags name, on both registries. */
export const GOOD_DIGESTS = {
  image:
    "sha256:48102f6227fd585830ad402c30d565de3ff3d1e03a5ce196c300e109dc6493b9",
  fips: "sha256:a0fb7d22ed9c35b0758e9b1db76da51e08a84c8185aafa25f525a01c43df4577",
};

/** The linux/amd64 manifest inside GOOD_RELEASE's default image index. */
export const UNSIGNED_DIGEST =
  "sha256:20d55124dac290a5bd48ea2b3367f65cfa85bbed40863315bfb6092c46d38c80";

/** A version whose tags case 3 points at GOOD_RELEASE's digests. */
export const MOVED_VERSION = "0.9.0-beta.2";

const IMAGE_REPOSITORIES = [
  "ghcr.io/georgetown-mdi/alcove",
  "docker.io/gumdi/alcove",
];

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
  const expected = IMAGE_REPOSITORIES.flatMap((repository) => [
    `PASS  tag         ${repository}:${GOOD_RELEASE}: names ${GOOD_DIGESTS.image}`,
    `PASS  signature   ${repository}@${GOOD_DIGESTS.image}: cosign verify passed`,
    `PASS  tag         ${repository}:${GOOD_RELEASE}-fips: names ${GOOD_DIGESTS.fips}`,
    `PASS  signature   ${repository}@${GOOD_DIGESTS.fips}: cosign verify passed`,
  ]);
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

const failedReferences = (outcome, kinds) =>
  outcome.results
    .filter(({ passed, kind }) => !passed && kinds.includes(kind))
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
  const failed = failedReferences(outcome, ["tag", "signature", "attestation"]);
  const expected = IMAGE_REPOSITORIES.map(
    (repository) => `signature ${repository}@${UNSIGNED_DIGEST}`,
  );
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
  const signed = IMAGE_REPOSITORIES.flatMap((repository) =>
    Object.values(GOOD_DIGESTS).map(
      (digest) => `signature ${repository}@${digest}`,
    ),
  );
  const failed = failedReferences(outcome, ["signature"]);
  if (
    !same(
      failed.filter((entry) => signed.includes(entry)),
      signed,
    )
  ) {
    problems.push(
      `it failed the signatures\n  ${failed.join("\n  ")}\nwhere each of\n  ${signed.join("\n  ")}\nshould fail`,
    );
  }
  const passedCosign = outcome.results.filter(
    ({ passed, kind }) => passed && kind !== "tag",
  );
  if (passedCosign.length > 0) {
    problems.push(
      `cosign passed ${passedCosign.map(({ reference }) => reference).join(", ")}`,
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

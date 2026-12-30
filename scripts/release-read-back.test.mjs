import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  VERIFICATION_DOC,
  publishedCertificatePair,
} from "./check-release-signing.mjs";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";
import {
  CERTIFICATE_OIDC_ISSUER,
  IMAGES_ONLY_RELEASES,
  NOT_FETCHED,
  PROVENANCE_PREDICATE_TYPE,
  PULL_LIMIT,
  RELEASE_ARTIFACTS,
  REQUEST_LIMIT,
  TIMED_OUT,
  certificateIdentity,
  cosignArguments,
  downloadReleaseFile,
  installerAttestationArguments,
  installerUrl,
  parseArguments,
  publishedRecord,
  recordedDigests,
  registryDigest,
  releaseContents,
  releasePage,
  reportLines,
  runCosign,
  runGh,
  verifyCommand,
  verifyRelease,
} from "./release-read-back.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const DIGEST = {
  image: `sha256:${"a".repeat(64)}`,
  fips: `sha256:${"b".repeat(64)}`,
  "sftp-relay": `sha256:${"c".repeat(64)}`,
  chart: `sha256:${"d".repeat(64)}`,
};
const OTHER = `sha256:${"e".repeat(64)}`;

// A release's digest record in the form its notes hold it, one list item per
// artifact, `digests` replacing or (undefined) dropping an artifact's.
const recordOf = (version, digests = {}) => {
  const { image, fips, ...others } = { ...DIGEST, ...digests };
  return [
    ["", "", image],
    ["", "-fips", fips],
    ["SFTP relay ", "", others["sftp-relay"]],
    ["Helm chart ", "", others.chart],
  ]
    .filter(([, , digest]) => digest !== undefined)
    .map(
      ([prefix, suffix, digest]) =>
        `- ${prefix}\`${version}${suffix}\`: \`${digest}\``,
    )
    .join("\n");
};

// The registries of a good release 1.2.3: every version tag names its
// artifact's digest, cosign verifies every reference but those listed as
// unsigned, the release recorded each digest, and it has no Windows installer.
function registry({ tags = {}, unsigned = [], record } = {}) {
  const named = {
    "ghcr.io/georgetown-mdi/alcove:1.2.3": DIGEST.image,
    "docker.io/gumdi/alcove:1.2.3": DIGEST.image,
    "ghcr.io/georgetown-mdi/alcove:1.2.3-fips": DIGEST.fips,
    "docker.io/gumdi/alcove:1.2.3-fips": DIGEST.fips,
    "ghcr.io/georgetown-mdi/alcove-sftp-relay:1.2.3": DIGEST["sftp-relay"],
    "docker.io/gumdi/alcove-sftp-relay:1.2.3": DIGEST["sftp-relay"],
    "ghcr.io/georgetown-mdi/alcove-chart:1.2.3": DIGEST.chart,
    "docker.io/gumdi/alcove-chart:1.2.3": DIGEST.chart,
    ...tags,
  };
  const calls = [];
  return {
    calls,
    readRecord: async (version) => record ?? recordOf(version),
    resolveDigest: async (reference) => {
      if (named[reference] === undefined) {
        throw new Error("the registry has no such tag");
      }
      return named[reference];
    },
    downloadFile: async () => {
      throw Object.assign(new Error("the release has no such file"), {
        absent: true,
      });
    },
    runGh: () => {
      throw new Error("gh was run");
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
    readFileSync(resolve(repoRoot, VERIFICATION_DOC), "utf8"),
  );

  it("is one the identity pattern docs/VERIFYING_A_RELEASE.md publishes admits, under the published issuer", () => {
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
      ["sftp-relay", true],
      ["chart", false],
    ]);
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
    expect(results[0]).toEqual({
      kind: "record",
      reference: "https://github.com/georgetown-mdi/alcove/releases/tag/v1.2.3",
      passed: true,
      detail:
        "names one digest for each of 4 artifacts; no digest for a Windows installer",
    });
    expect(
      results.slice(1).map(({ kind, reference }) => `${kind} ${reference}`),
    ).toEqual(
      [
        ["alcove", "", "image", true],
        ["alcove", "-fips", "fips", true],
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
      ...Array(6).fill(["verify-attestation", "verify"]).flat(),
      "verify",
      "verify",
    ]);
  });

  it("reports each check on a line of its own and exits 0", async () => {
    const outcome = await verifyCommand(["--version", "v1.2.3"], registry());
    expect(outcome.exitCode).toBe(0);
    expect(outcome.version).toBe("1.2.3");
    expect(outcome.lines).toHaveLength(24);
    expect(outcome.lines.at(-1)).toBe(
      "All 23 checks passed for release 1.2.3.",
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
      `names ${OTHER}, not ${DIGEST.chart}, the digest the release recorded for the Helm chart, but ghcr.io/georgetown-mdi/alcove-chart:1.2.3 names ${DIGEST.chart}`,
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
    const [, ...results] = await verifyRelease("1.2.4", fake);
    expect(results).toHaveLength(8);
    expect(results.every(({ passed, kind }) => !passed && kind === "tag")).toBe(
      true,
    );
    expect(fake.calls).toEqual([]);
  });

  it("verifies under the asked version's identity, so a tag moved to another release's signed digest fails", async () => {
    const fake = registry();
    await verifyRelease("1.2.4", {
      readRecord: fake.readRecord,
      resolveDigest: (reference) =>
        fake.resolveDigest(reference.replace(":1.2.4", ":1.2.3")),
      runCosign: fake.runCosign,
    });
    expect(fake.calls).toHaveLength(14);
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
      "2 of 23 checks failed for release 1.2.3. Each FAIL line names the reference that failed. What to do: docs/RELEASES.md, The post-release checks.",
    ]);
  });
});

describe("the comparison with the release's record", () => {
  const FIPS_TAGS = [
    "ghcr.io/georgetown-mdi/alcove:1.2.3-fips",
    "docker.io/gumdi/alcove:1.2.3-fips",
  ];
  const tagsOf = ({ repositories, tagSuffix }) =>
    repositories.map((repository) => `${repository}:1.2.3${tagSuffix}`);

  it("fails -fips tags that name the default image's digest, signed and attested, naming both digests", async () => {
    const fake = registry({
      tags: Object.fromEntries(FIPS_TAGS.map((tag) => [tag, DIGEST.image])),
    });
    const outcome = await verifyCommand(["--version", "1.2.3"], fake);
    expect(outcome.exitCode).toBe(1);
    expect(outcome.lines.filter((line) => line.startsWith("FAIL"))).toEqual(
      FIPS_TAGS.map(
        (tag) =>
          `FAIL  tag         ${tag}: names ${DIGEST.image}, not ${DIGEST.fips}, the digest the release recorded for the FIPS variant image`,
      ),
    );
    expect(
      outcome.results.filter(({ kind }) => kind === "signature"),
    ).toHaveLength(8);
  });

  it.each(RELEASE_ARTIFACTS.map((artifact) => [artifact.title, artifact]))(
    "fails both tags of the %s when they agree on a digest the release did not record",
    async (title, artifact) => {
      const tags = tagsOf(artifact);
      const results = await verifyRelease(
        "1.2.3",
        registry({ tags: Object.fromEntries(tags.map((tag) => [tag, OTHER])) }),
      );
      expect(results.filter(({ passed }) => !passed)).toEqual(
        tags.map((reference) => ({
          kind: "tag",
          reference,
          passed: false,
          detail: `names ${OTHER}, not ${DIGEST[artifact.name]}, the digest the release recorded for the ${title}`,
        })),
      );
    },
  );

  it.each(RELEASE_ARTIFACTS.map(({ name, title }) => [title, name]))(
    "fails when the record names no digest for the %s",
    async (title, name) => {
      const outcome = await verifyCommand(
        ["--version", "1.2.3"],
        registry({ record: recordOf("1.2.3", { [name]: undefined }) }),
      );
      expect(outcome.exitCode).toBe(1);
      expect(outcome.lines.filter((line) => line.startsWith("FAIL"))).toEqual([
        `FAIL  record      ${releasePage("1.2.3")}: the release's record names no digest for the ${title}`,
      ]);
    },
  );

  it("still makes every other check when the record cannot be read, and marks a read that did not complete", async () => {
    const run = (incomplete) =>
      verifyCommand(["--version", "1.2.3"], {
        ...registry(),
        readRecord: async () => {
          throw Object.assign(new Error("no answer"), { incomplete });
        },
      });
    const failed = await run(undefined);
    expect(failed.exitCode).toBe(1);
    expect(failures(failed.results)).toEqual([
      `record ${releasePage("1.2.3")}`,
    ]);
    expect(failed.results).toHaveLength(23);
    const limited = await run(REQUEST_LIMIT);
    expect(limited.exitCode).toBe(1);
    expect(limited.lines[0]).toMatch(/^INCOMPLETE {2}record/);
    expect(limited.lines.some((line) => line.startsWith("FAIL"))).toBe(false);
  });

  it("reads the file --record names in place of the published notes", async () => {
    const directory = mkdtempSync(join(tmpdir(), "read-back-record-"));
    try {
      const file = join(directory, "record.md");
      writeFileSync(file, recordOf("1.2.3", { fips: OTHER }));
      const from = (path) =>
        verifyCommand(["--version", "1.2.3", "--record", path], {
          ...registry(),
          readRecord: async () => {
            throw new Error("read the published notes");
          },
        });
      expect(failures((await from(file)).results)).toEqual(
        FIPS_TAGS.map((tag) => `tag ${tag}`),
      );
      const missing = await from(join(directory, "none.md"));
      expect(missing.exitCode).toBe(1);
      expect(missing.results[0]).toMatchObject({
        passed: false,
        incomplete: NOT_FETCHED,
        detail: expect.stringContaining("ENOENT"),
      });
      expect(missing.lines.some((line) => line.startsWith("FAIL"))).toBe(false);
      expect(missing.lines[1]).toContain(
        "not compared with its recorded digest, which was not read",
      );
      expect(missing.errors).toEqual([
        "1 of 23 checks did not complete for release 1.2.3, which says nothing about the release. Each INCOMPLETE line names the reference and why. Run the verification again later.",
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("fails a release that left no record, and still makes every other check", async () => {
    const outcome = await verifyCommand(["--version", "1.2.3", "--no-record"], {
      ...registry(),
      readRecord: async () => {
        throw new Error("read the published notes");
      },
    });
    expect(outcome.exitCode).toBe(1);
    expect(outcome.results).toHaveLength(23);
    expect(outcome.lines.filter((line) => !line.startsWith("PASS"))).toEqual([
      `FAIL  record      ${releasePage("1.2.3")}: the release left no record of its digests`,
    ]);
  });
});

describe("the release's record", () => {
  const read = (record, version = "1.2.3") =>
    Object.fromEntries(recordedDigests(version, record));

  it("gives each artifact the digest on the line of its own tag, whatever else the notes hold", () => {
    const expected = Object.fromEntries(
      Object.entries(DIGEST).map(([name, digest]) => [name, { digest }]),
    );
    expect(read(recordOf("1.2.3"))).toEqual(expected);
    const notes = [
      "### Added",
      "",
      "- `1.2.3` adds a feature.",
      `- The digest \`${OTHER}\` is mentioned here.`,
      "",
      ...recordOf("1.2.3").split("\n").reverse(),
      `- \`1.2.2\`: \`${OTHER}\``,
      `- \`1.2.3-fips-other\`: \`${OTHER}\``,
      `- Other image \`1.2.3\`: \`${OTHER}\``,
      "",
    ].join("\r\n");
    expect(read(notes)).toEqual(expected);
  });

  it("does not read one artifact's line as another's", () => {
    for (const name of Object.keys(DIGEST)) {
      const others = Object.keys(DIGEST).filter((other) => other !== name);
      const alone = recordOf(
        "1.2.3",
        Object.fromEntries(others.map((other) => [other, undefined])),
      );
      expect(read(alone)).toEqual({
        ...Object.fromEntries(
          others.map((other) => [other, { missing: true }]),
        ),
        [name]: { digest: DIGEST[name] },
      });
    }
    expect(read(recordOf("1.2.3-beta.1")).image).toEqual({ missing: true });
    expect(read(recordOf("1.2.3"), "1.2.3-beta.1").image).toEqual({
      missing: true,
    });
  });

  it("refuses two digests for one artifact, and takes one digest named twice", () => {
    const line = (digest) => `\n- \`1.2.3-fips\`: \`${digest}\``;
    expect(read(recordOf("1.2.3") + line(DIGEST.fips)).fips).toEqual({
      digest: DIGEST.fips,
    });
    const twice = read(recordOf("1.2.3") + line(DIGEST.image));
    expect(twice.fips).toEqual({
      problem: `names more than one digest for the FIPS variant image, ${DIGEST.fips} and ${DIGEST.image}`,
    });
    expect(twice.image).toEqual({ digest: DIGEST.image });
  });

  it.each([
    ["no digest", ""],
    ["a digest without its code quotes", DIGEST.fips],
    ["a short digest", "`sha256:abc`"],
    ["uppercase hex", `\`sha256:${"B".repeat(64)}\``],
    ["two digests on the line", `\`${DIGEST.fips}\` \`${OTHER}\``],
    ["text after the digest", `\`${DIGEST.fips}\` or later`],
  ])("refuses a line with %s, beside a good one too", (_what, value) => {
    const line = `- \`1.2.3-fips\`: ${value}`;
    for (const record of [
      `${recordOf("1.2.3", { fips: undefined })}\n${line}`,
      `${recordOf("1.2.3")}\n${line}`,
    ]) {
      expect(read(record).fips.problem).toContain(
        "for the FIPS variant image, not sha256: followed by 64 lowercase hex characters",
      );
    }
  });

  it("is read from the published release's notes, with a token only when one is given", async () => {
    const requests = [];
    const fetchImpl = async (url, init) => {
      requests.push([url, init.headers.authorization]);
      return new Response(JSON.stringify({ body: "the notes" }));
    };
    await expect(publishedRecord("1.2.3", fetchImpl, "")).resolves.toBe(
      "the notes",
    );
    await publishedRecord("1.2.3", fetchImpl, "t0k");
    const url =
      "https://api.github.com/repos/georgetown-mdi/alcove/releases/tags/v1.2.3";
    expect(requests).toEqual([
      [url, undefined],
      [url, "Bearer t0k"],
    ]);
    await expect(
      publishedRecord("1.2.3", async () => new Response('{"body":null}'), ""),
    ).resolves.toBe("");
  });

  it("marks a timeout and a request limit apart from a release that is not there", async () => {
    const answer = (status, headers) => async () =>
      new Response("{}", { status, headers });
    const refusalOf = (fetchImpl) =>
      publishedRecord("1.2.3", fetchImpl, "").catch((error) => error);
    const absent = await refusalOf(answer(404));
    expect(absent.message).toContain("no published release v1.2.3");
    expect(absent.incomplete).toBeUndefined();
    const refused = await refusalOf(answer(403));
    expect(refused.message).toContain("GitHub answered 403");
    expect(refused.incomplete).toBe(NOT_FETCHED);
    const unreachable = await refusalOf(async () => {
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error(""), { code: "EHOSTUNREACH" }),
      });
    });
    expect(unreachable.message).toContain("EHOSTUNREACH");
    expect(unreachable.incomplete).toBe(NOT_FETCHED);
    const readingBody = (error) =>
      refusalOf(async () => ({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => {
          throw error;
        },
      }));
    const stalled = await readingBody(
      new DOMException("The operation timed out", "TimeoutError"),
    );
    expect(stalled.message).toContain("timed out after 30 seconds");
    expect(stalled.incomplete).toBe(TIMED_OUT);
    expect((await readingBody(new SyntaxError("cut"))).incomplete).toBe(
      NOT_FETCHED,
    );
    for (const limited of [
      answer(429),
      answer(403, { "x-ratelimit-remaining": "0" }),
      answer(403, { "retry-after": "60" }),
    ]) {
      await expect(publishedRecord("1.2.3", limited, "")).rejects.toMatchObject(
        { incomplete: REQUEST_LIMIT },
      );
    }
    await expect(
      publishedRecord(
        "1.2.3",
        async () => {
          throw new DOMException("The operation timed out", "TimeoutError");
        },
        "",
      ),
    ).rejects.toMatchObject({ incomplete: TIMED_OUT });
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
      ...fake,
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
      ...fake,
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
      ...fake,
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
      ...registry(),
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
    expect(outcome.errors[0]).toContain("2 of 23 checks did not complete");
  });
});

describe("a release with the Windows installer", () => {
  const BYTES = "the installer";
  const MSI = `sha256:${createHash("sha256").update(BYTES).digest("hex")}`;
  const URL_123 =
    "https://github.com/georgetown-mdi/alcove/releases/download/v1.2.3/alcove-windows-x64.msi";
  const line = (digest, version = "1.2.3") =>
    `\n- Windows installer \`${version}\`: \`${digest}\``;
  const verified = () => ({ status: 0, output: "" });
  const answering = (status) => async () => new Response("", { status });
  const serving = async () => new Response(BYTES);

  // The command on a release whose record ends in `added`, GitHub answering
  // the download as `answer` does and gh as `gh` does.
  const run = (
    added,
    { answer = serving, gh = verified, argv = [], ...others } = {},
  ) =>
    verifyCommand(["--version", "1.2.3", ...argv], {
      ...registry({ record: recordOf("1.2.3") + added }),
      downloadFile: (url, path) => downloadReleaseFile(url, path, answer),
      runGh: gh,
      ...others,
    });
  const unpassed = ({ results }) => results.filter(({ passed }) => !passed);
  const attestation = (detail, incomplete) => ({
    kind: "attestation",
    reference: URL_123,
    passed: false,
    detail,
    ...(incomplete && { incomplete }),
  });

  it("passes when the file has its recorded digest and an attestation, whose check gets the bytes served", async () => {
    const calls = [];
    const outcome = await run(line(MSI), {
      answer: async (url, init) => {
        expect(url).toBe(URL_123);
        expect(init.headers).toBeUndefined();
        return serving();
      },
      gh: (args) => {
        calls.push([args, readFileSync(args[2], "utf8")]);
        return verified();
      },
    });
    expect(installerUrl("1.2.3")).toBe(URL_123);
    expect(outcome.exitCode).toBe(0);
    expect(outcome.lines[0]).toMatch(/; one for the Windows installer$/);
    expect(outcome.lines.slice(-3)).toEqual([
      `PASS  file        ${URL_123}: has ${MSI}`,
      `PASS  attestation ${URL_123}: gh attestation verify passed`,
      "All 25 checks passed for release 1.2.3.",
    ]);
    expect(calls).toHaveLength(1);
    const [[args, bytes]] = calls;
    expect(args).toEqual(installerAttestationArguments(args[2], "1.2.3"));
    expect(bytes).toBe(BYTES);
    expect(existsSync(dirname(args[2]))).toBe(false);
  });

  it("pins the attestation to the release workflow at the release's own tag", () => {
    expect(installerAttestationArguments("a.msi", "1.2.3-beta.4")).toEqual([
      "attestation",
      "verify",
      "a.msi",
      "--repo",
      "georgetown-mdi/alcove",
      "--cert-identity",
      "https://github.com/georgetown-mdi/alcove/.github/workflows/release.yaml@refs/tags/v1.2.3-beta.4",
      "--cert-oidc-issuer",
      "https://token.actions.githubusercontent.com",
      "--predicate-type",
      "https://slsa.dev/provenance/v1",
    ]);
  });

  // What gh 2.108.0 wrote for each on 2026-12-27, about the hosted app's
  // manifest of v0.9.0-beta.2: the first two and the 401 from GitHub, the
  // refused signer with a trust root given by hand, and the server errors,
  // limits and cut connection from a local server answering for the API.
  const ATTESTATIONS =
    "https://api.github.com/repos/georgetown-mdi/alcove/attestations/sha256:48874f?per_page=30&predicate_type=https%3A%2F%2Fslsa.dev%2Fprovenance%2Fv1";
  it.each([
    ["no attestation", `\nError: HTTP 404: Not Found (${ATTESTATIONS})\n`],
    [
      "an attestation by another workflow or from another tag",
      '\nError: verifying with issuer "sigstore.dev"\n',
    ],
  ])("fails a file with %s", async (_, output) => {
    const outcome = await run(line(MSI), {
      gh: () => ({ status: 1, output }),
    });
    expect(outcome.exitCode).toBe(1);
    expect(unpassed(outcome)).toEqual([
      attestation(`gh attestation verify failed: ${output.trim()}`),
    ]);
  });

  it.each([
    [
      "with no login",
      "To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.\n",
      NOT_FETCHED,
    ],
    [
      "with no token in GitHub Actions",
      "gh: To use GitHub CLI in a GitHub Actions workflow, set the GH_TOKEN environment variable. Example:\n  env:\n    GH_TOKEN: ${{ github.token }}\n",
      NOT_FETCHED,
    ],
    [
      "with a refused login",
      `\nError: HTTP 401: Bad credentials (${ATTESTATIONS})\n`,
      NOT_FETCHED,
    ],
    [
      "on a server error",
      `\nError: HTTP 503: Server Error (${ATTESTATIONS})\n`,
      NOT_FETCHED,
    ],
    [
      "on a cut connection",
      `\nError: Get "${ATTESTATIONS}": EOF\n`,
      NOT_FETCHED,
    ],
    [
      "on a refused connection",
      `\nError: Get "${ATTESTATIONS}": proxyconnect tcp: dial tcp 127.0.0.1:9: connect: connection refused\n`,
      NOT_FETCHED,
    ],
    [
      "with the attestation's own host unreachable",
      '\nError: failed to fetch bundle with URL: failed to fetch bundle with URL: request to fetch bundle from URL failed: Get "https://tmaproduction.blob.core.windows.net/attestations/1.json.sn": dial tcp 20.209.163.161:443: connect: no route to host\n',
      NOT_FETCHED,
    ],
    [
      "with no trust root",
      "error creating Sigstore verifier: no valid Sigstore verifiers could be initialized\n",
      NOT_FETCHED,
    ],
    [
      "with no trust root for the issuer",
      "\nError: failed to choose verifier based on provided bundle issuer: public good verifier is not available (initialization may have failed)\n",
      NOT_FETCHED,
    ],
    [
      "under a limit answered 403",
      `\nError: HTTP 403: API rate limit exceeded for installation ID 1. (${ATTESTATIONS})\n`,
      REQUEST_LIMIT,
    ],
    [
      "under a limit answered 429",
      `\nError: HTTP 429: API rate limit exceeded for installation ID 1. (${ATTESTATIONS})\n`,
      REQUEST_LIMIT,
    ],
  ])(
    "marks an attestation gh could not look up %s as not completed",
    async (_, output, incomplete) => {
      const outcome = await run(line(MSI), {
        gh: () => ({ status: 1, output }),
      });
      expect(outcome.exitCode).toBe(1);
      expect(unpassed(outcome)).toEqual([
        attestation(
          `gh attestation verify did not complete: ${output.trim().split("\n").join(" ")}`,
          incomplete,
        ),
      ]);
    },
  );

  it("marks a gh call that timed out as not completed", async () => {
    const outcome = await run(line(MSI), {
      gh: () => ({ status: 1, output: "stopped", incomplete: TIMED_OUT }),
    });
    expect(unpassed(outcome)).toEqual([
      attestation("gh attestation verify did not complete: stopped", TIMED_OUT),
    ]);
  });

  it("fails a file the notes have no line for, and still checks its attestation", async () => {
    for (const added of ["", line(MSI, "1.2.2")]) {
      const outcome = await run(added);
      expect(outcome.exitCode).toBe(1);
      expect(unpassed(outcome)).toEqual([
        {
          kind: "file",
          reference: URL_123,
          passed: false,
          detail: `has ${MSI}, but the release's notes have no line for the Windows installer`,
        },
      ]);
      expect(outcome.results.at(-1)).toMatchObject({
        kind: "attestation",
        passed: true,
      });
    }
  });

  it("passes a release that serves no file and has no line for one, running no gh", async () => {
    const outcome = await run("", {
      answer: answering(404),
      gh: () => {
        throw new Error("gh was run");
      },
    });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.results).toHaveLength(23);
  });

  it("reads the line from the published notes when the record given has none", async () => {
    const directory = mkdtempSync(join(tmpdir(), "read-back-installer-"));
    try {
      const file = join(directory, "record.md");
      writeFileSync(file, recordOf("1.2.3"));
      const against = (readRecord) =>
        run("", { argv: ["--record", file], readRecord });
      const notes = (added) => async () => recordOf("1.2.3") + added;
      expect((await against(notes(line(MSI)))).exitCode).toBe(0);
      const details = async (readRecord) =>
        unpassed(await against(readRecord)).map(({ detail }) => detail);
      expect(await details(notes(""))).toEqual([
        `has ${MSI}, but the release's notes have no line for the Windows installer`,
      ]);
      expect(await details(notes(line(OTHER)))).toEqual([
        `has ${MSI}, not ${OTHER}, the digest the release recorded for the Windows installer`,
      ]);
      expect(await details(notes(line("sha256:abc")))).toEqual([
        expect.stringContaining("the release's notes gives ``sha256:abc``"),
      ]);
      const unread = await against(async () => {
        throw Object.assign(new Error("no answer"), {
          incomplete: NOT_FETCHED,
        });
      });
      expect(unpassed(unread)).toEqual([
        {
          kind: "file",
          reference: URL_123,
          passed: false,
          detail: "no answer",
          incomplete: NOT_FETCHED,
        },
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("still checks the attestation when the record cannot be read", async () => {
    const outcome = await run("", {
      readRecord: async () => {
        throw new Error("no answer");
      },
    });
    expect(failures(outcome.results)).toEqual([
      `record ${releasePage("1.2.3")}`,
    ]);
    expect(outcome.results.slice(-2)).toMatchObject([
      { kind: "file", detail: expect.stringContaining("no recorded digest") },
      { kind: "attestation", passed: true },
    ]);
  });

  it("fails on another file, a missing one and a malformed line", async () => {
    expect(unpassed(await run(line(OTHER)))).toEqual([
      {
        kind: "file",
        reference: URL_123,
        passed: false,
        detail: `has ${MSI}, not ${OTHER}, the digest the release recorded for the Windows installer`,
      },
    ]);
    expect(unpassed(await run(line(MSI), { answer: answering(404) }))).toEqual([
      {
        kind: "file",
        reference: URL_123,
        passed: false,
        detail: "the release has no such file",
      },
    ]);
    for (const added of [line("sha256:abc"), line(MSI) + line(OTHER)]) {
      expect(failures((await run(added)).results)).toEqual([
        `record ${releasePage("1.2.3")}`,
      ]);
    }
  });

  it.each([
    ["a line", line(MSI)],
    ["no line", ""],
  ])(
    "marks a download that did not complete, for a record with %s",
    async (_, added) => {
      const incomplete = async (answer) => {
        const outcome = await run(added, { answer });
        expect(outcome.exitCode).toBe(1);
        expect(unpassed(outcome)).toHaveLength(1);
        return outcome.results.at(-1).incomplete;
      };
      expect(await incomplete(answering(429))).toBe(REQUEST_LIMIT);
      expect(await incomplete(answering(503))).toBe(NOT_FETCHED);
      expect(
        await incomplete(async () => {
          throw new TypeError("fetch failed");
        }),
      ).toBe(NOT_FETCHED);
      expect(
        await incomplete(async () => {
          throw new DOMException("timed out", "TimeoutError");
        }),
      ).toBe(TIMED_OUT);
    },
  );

  it.skipIf(process.platform !== "linux")(
    "marks a local write error during the download as not completed",
    async () => {
      const failure = await downloadReleaseFile(
        "https://example.test/f",
        "/dev/full",
        async () => new Response("abc"),
      ).catch((error) => error);
      expect(failure.incomplete).toBeTruthy();
    },
  );
});

describe("the tools the checks run", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("gives the GitHub token to gh alone", () => {
    const directory = mkdtempSync(join(tmpdir(), "read-back-tools-"));
    try {
      for (const tool of ["gh", "cosign"]) {
        writeFileSync(
          join(directory, tool),
          '#!/bin/sh\necho "$1 [$GH_TOKEN$GITHUB_TOKEN]" >&2\nexit 3\n',
        );
        chmodSync(join(directory, tool), 0o755);
      }
      vi.stubEnv("PATH", `${directory}:${process.env.PATH}`);
      vi.stubEnv("GH_TOKEN", "t0k");
      vi.stubEnv("GITHUB_TOKEN", "");
      expect(runGh(["a"])).toEqual({ status: 3, output: "a [t0k]\n" });
      vi.stubEnv("GITHUB_TOKEN", "t0k");
      expect(runCosign(["a"])).toEqual({ status: 3, output: "a []\n" });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("marks a gh that is not installed as a check that did not complete", () => {
    vi.stubEnv("PATH", "/nonexistent");
    expect(runGh(["a"])).toMatchObject({
      status: 1,
      output: expect.stringContaining("gh could not be run"),
      incomplete: NOT_FETCHED,
    });
  });
});

describe("the arguments", () => {
  it.each([
    [[], "--version is required"],
    [["--version", "latest"], "--version must be a release version"],
    [["--version", "1.2.3-alpha.1"], "--version must be a release version"],
    [["--version"], "The arguments are --version"],
    [["--version", "1.2.3", "--digest", DIGEST.image], "The arguments are"],
    [["--version", "1.2.3", "--record"], "The arguments are"],
    [["--version", "1.2.3", "--record", ""], "The arguments are"],
    [["--record", "a", "--version", "1.2.3"], "The arguments are"],
    [["--artifacts", "image"], "The arguments are"],
  ])("refuses %j", (argv, message) => {
    expect(() => parseArguments(argv)).toThrow(message);
  });

  it("takes the version with or without its tag's v", () => {
    expect(parseArguments(["--version", "v1.2.3-rc.1"])).toEqual({
      version: "1.2.3-rc.1",
    });
    expect(
      parseArguments(["--version", "1.2.3", "--record", "record.md"]),
    ).toEqual({ version: "1.2.3", recordFile: "record.md" });
    expect(parseArguments(["--version", "1.2.3", "--no-record"])).toEqual({
      version: "1.2.3",
      noRecord: true,
    });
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

  const refusalOf = (fetchImpl) =>
    registryDigest("ghcr.io/org/app:1.2.3", fetchImpl).catch((error) => error);
  const challenged = () =>
    new Response(null, {
      status: 401,
      headers: headers({ "www-authenticate": challenge }),
    });
  const tokenService = (answer, registryAnswer) => async (url, init) => {
    if (String(url).startsWith("https://auth.example/")) return answer();
    return init.headers.authorization === undefined
      ? challenged()
      : registryAnswer();
  };
  const connectionFailure = (code) => () => {
    throw new TypeError("fetch failed", {
      cause: Object.assign(new Error(""), { code }),
    });
  };
  const status = (code) => () => new Response(null, { status: code });
  const token = () => new Response('{"token":"t0k"}', { status: 200 });

  it.each(["ENOTFOUND", "ECONNREFUSED", "ECONNRESET"])(
    "marks a registry it cannot reach (%s) as not completed",
    async (code) => {
      for (const fetchImpl of [
        async () => connectionFailure(code)(),
        tokenService(token, connectionFailure(code)),
      ]) {
        await expect(refusalOf(fetchImpl)).resolves.toMatchObject({
          message: `could not reach ghcr.io: ${code}`,
          incomplete: NOT_FETCHED,
        });
      }
    },
  );

  it("marks a token service it cannot reach as not completed", async () => {
    await expect(
      refusalOf(tokenService(connectionFailure("ECONNREFUSED"))),
    ).resolves.toMatchObject({
      message: "could not reach auth.example: ECONNREFUSED",
      incomplete: NOT_FETCHED,
    });
  });

  it.each([500, 502, 503, 599])(
    "marks a %i from the registry as not completed",
    async (code) => {
      for (const fetchImpl of [
        async () => status(code)(),
        tokenService(token, status(code)),
      ]) {
        await expect(refusalOf(fetchImpl)).resolves.toMatchObject({
          message: `the registry answered ${code}`,
          incomplete: NOT_FETCHED,
        });
      }
    },
  );

  it.each([500, 503])(
    "marks a %i from the token service as not completed",
    async (code) => {
      await expect(
        refusalOf(tokenService(status(code))),
      ).resolves.toMatchObject({
        message: `the registry's token service answered ${code}`,
        incomplete: NOT_FETCHED,
      });
    },
  );

  it("marks a token answer that is cut short or not JSON as not completed, and one whose body timed out as timed out", async () => {
    const reading = (error) =>
      refusalOf(
        tokenService(() => ({
          ok: true,
          status: 200,
          json: async () => {
            throw error;
          },
        })),
      );
    for (const error of [
      new TypeError("terminated"),
      new SyntaxError("Unexpected end of JSON input"),
    ]) {
      await expect(reading(error)).resolves.toMatchObject({
        message: "could not read the answer of the registry's token service",
        incomplete: NOT_FETCHED,
      });
    }
    await expect(
      reading(new DOMException("The operation timed out", "TimeoutError")),
    ).resolves.toMatchObject({
      message: "the request to auth.example timed out after 30 seconds",
      incomplete: TIMED_OUT,
    });
  });

  it.each(["{}", "null"])(
    "marks a token answer holding no token (%s) as not completed",
    async (body) => {
      await expect(
        refusalOf(tokenService(() => new Response(body, { status: 200 }))),
      ).resolves.toMatchObject({
        message: "could not read the answer of the registry's token service",
        incomplete: NOT_FETCHED,
      });
    },
  );

  it.each([
    [
      "a missing tag",
      async () => status(404)(),
      "the registry has no such tag",
    ],
    [
      "a repository the registry refuses",
      tokenService(token, status(401)),
      "the registry answered 401, so the repository does not exist or is not public",
    ],
    [
      "a repository the registry forbids",
      async () => status(403)(),
      "the registry answered 403, so the repository does not exist or is not public",
    ],
    [
      "a repository the token service refuses",
      tokenService(status(401)),
      "the registry's token service answered 401, so the repository does not exist or is not public",
    ],
    [
      "a repository the token service forbids",
      tokenService(status(403)),
      "the registry's token service answered 403, so the repository does not exist or is not public",
    ],
    [
      "another 4xx from the registry",
      async () => status(400)(),
      "the registry answered 400",
    ],
    [
      "another 4xx from the token service",
      tokenService(status(400)),
      "the registry's token service answered 400",
    ],
    [
      "a refusal naming no token service",
      async () => status(401)(),
      "the registry refused the request and named no token service",
    ],
  ])("leaves %s a failed check", async (_, fetchImpl, message) => {
    const error = await refusalOf(fetchImpl);
    expect(error.message).toBe(message);
    expect(error.incomplete).toBeUndefined();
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
      VERIFICATION_DOC,
    ]);
    expect(Object.keys(workflow.jobs).sort()).toEqual([
      "report",
      "reverify",
      "reverify-report",
      "self-test",
      "verify",
    ]);
  });

  it("re-verifies the published releases on the schedule alone, read-only", () => {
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

  it("verifies a release's tag push or a dispatched version, read-only, with the version and the release's record", () => {
    expect(verify.if).toBe(
      "${{ github.event_name == 'workflow_dispatch' || (github.event_name == 'workflow_run' && github.event.workflow_run.event == 'push') }}",
    );
    expect(verify.permissions).toEqual({ actions: "read", contents: "read" });
    expect(verify.environment).toBeUndefined();
    expect(JSON.stringify(workflow)).not.toMatch(/\bsecrets\b/);
    const step = verify.steps.find(({ id }) => id === "verify");
    expect(step).toEqual({
      name: "Verify every artifact of the release",
      id: "verify",
      if: "${{ !cancelled() && steps.cosign.outcome == 'success' }}",
      env: {
        RELEASE_VERSION:
          "${{ github.event_name == 'workflow_run' && github.event.workflow_run.head_branch || inputs.version }}",
        RECORD: "${{ steps.record.outputs.record }}",
        GH_TOKEN: "${{ github.token }}",
      },
      run: [
        "set -euo pipefail",
        'record=(--record "${RUNNER_TEMP}/release-digests.md")',
        'if [ "${RECORD}" = "none" ]; then',
        "  record=(--no-record)",
        "fi",
        'node scripts/release-read-back.mjs --version "${RELEASE_VERSION}" "${record[@]}"',
        "",
      ].join("\n"),
    });
    // The condition covers a failed checkout or Node setup too: Cosign's step,
    // after both and with no condition of its own, is then skipped.
    const at = (find) => verify.steps.findIndex(find);
    const cosign = at(({ id }) => id === "cosign");
    expect(verify.steps[cosign].uses).toContain("sigstore/cosign-installer@");
    expect(verify.steps[cosign].if).toBeUndefined();
    for (const action of ["actions/checkout@", "actions/setup-node@"]) {
      const index = at(({ uses }) => (uses ?? "").startsWith(action));
      expect(index).toBeGreaterThan(-1);
      expect(index).toBeLessThan(cosign);
    }
    expect(verify.outputs).toEqual({
      failed: "${{ steps.verify.outputs.failed }}",
      incomplete: "${{ steps.verify.outputs.incomplete }}",
    });
  });

  const fetchStep = verify.steps.at(-2);

  // The fetch step run with a `gh` that answers from `answers`, keyed by its
  // subcommand, and logs each call: the record it left, if any, its output and
  // the calls. An answer left out is an error from GitHub, except the notes',
  // which `viewError` words.
  function fetchedRecord({
    version = "1.2.3",
    runId = "",
    answers,
    viewError = "release not found",
    badZip = false,
  }) {
    const directory = mkdtempSync(join(tmpdir(), "fetch-record-"));
    try {
      const say = (text) =>
        text === undefined ? "exit 1" : `printf '%s\\n' '${text}'`;
      writeFileSync(
        join(directory, "gh"),
        [
          "#!/bin/sh",
          'echo "$*" >>"$RUNNER_TEMP/calls"',
          'case "$1 $2" in',
          `"release view") ${answers.notes === undefined ? `echo '${viewError}' >&2; exit 1` : say(answers.notes)} ;;`,
          `"run list") ${say(answers.runId)} ;;`,
          `"api "*zip) ${answers.zip === undefined ? "exit 1" : "echo zip"} ;;`,
          `"api "*) ${say(answers.artifactId)} ;;`,
          "esac",
          "",
        ].join("\n"),
      );
      writeFileSync(
        join(directory, "unzip"),
        badZip
          ? "#!/bin/sh\nexit 9\n"
          : `#!/bin/sh\n[ "$1 $3" = "-p release-digests.md" ] && ${say(answers.zip)}\n`,
      );
      for (const name of ["gh", "unzip"]) {
        chmodSync(join(directory, name), 0o755);
      }
      const result = spawnSync("bash", ["-c", fetchStep.run], {
        encoding: "utf8",
        env: {
          PATH: `${directory}:${process.env.PATH}`,
          GH_REPO: "org/app",
          RELEASE_VERSION: version,
          RELEASE_RUN_ID: runId,
          RUNNER_TEMP: directory,
          GITHUB_OUTPUT: join(directory, "output"),
        },
      });
      const text = (name) => {
        try {
          return readFileSync(join(directory, name), "utf8");
        } catch {
          return undefined;
        }
      };
      return {
        status: result.status,
        stderr: result.stderr,
        record: text("release-digests.md"),
        output: text("output"),
        calls: (text("calls") ?? "").split("\n").filter(Boolean),
      };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  it("reads the record the release run kept, by that run's id", () => {
    expect(fetchStep.env).toEqual({
      GH_TOKEN: "${{ github.token }}",
      GH_REPO: "${{ github.repository }}",
      RELEASE_VERSION:
        "${{ github.event_name == 'workflow_run' && github.event.workflow_run.head_branch || inputs.version }}",
      RELEASE_RUN_ID: "${{ github.event.workflow_run.id }}",
    });
    const { status, record, calls } = fetchedRecord({
      version: "v1.2.3",
      runId: "77",
      answers: { artifactId: "5", zip: "kept" },
    });
    expect([status, record]).toEqual([0, "kept\n"]);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain(
      "repos/org/app/actions/runs/77/artifacts?name=release-digests",
    );
    expect(calls[0]).toContain("max_by(.created_at)");
    expect(calls[1]).toBe("api repos/org/app/actions/artifacts/5/zip");
  });

  it("reads a dispatched version's published notes, or its release run's record while it is unpublished", () => {
    const published = fetchedRecord({ answers: { notes: "the notes" } });
    expect([published.status, published.record]).toEqual([0, "the notes\n"]);
    expect(published.calls).toEqual([
      "release view v1.2.3 --json body --jq .body",
    ]);

    const draft = fetchedRecord({
      answers: { runId: "88", artifactId: "6", zip: "kept" },
    });
    expect([draft.status, draft.record]).toEqual([0, "kept\n"]);
    expect(draft.calls[1]).toContain(
      "run list --workflow release.yaml --event push --branch v1.2.3 ",
    );
    expect(draft.calls[2]).toContain("actions/runs/88/artifacts");
  });

  it("reports that the release left no record, and writes no file, when GitHub lists none", () => {
    const noRun = fetchedRecord({ answers: { runId: "" } });
    expect(noRun.stderr).toContain("no published release and no release run");
    const noArtifact = fetchedRecord({
      runId: "77",
      answers: { artifactId: "" },
    });
    expect(noArtifact.stderr).toContain("holds no record of v1.2.3's digests");
    for (const { status, record, output } of [noRun, noArtifact]) {
      expect([status, record, output]).toEqual([0, undefined, "record=none\n"]);
    }
  });

  it.each([
    ["the notes", { answers: { runId: "" }, viewError: "HTTP 502" }],
    ["the release runs", { answers: {} }],
    ["the run's artifacts", { runId: "77", answers: {} }],
    ["the artifact", { runId: "77", answers: { artifactId: "5" } }],
    [
      "a whole archive",
      { runId: "77", answers: { artifactId: "5", zip: "" }, badZip: true },
    ],
  ])(
    "fails, writing no file and no output, when it cannot fetch %s",
    (_what, given) => {
      const { status, record, output } = fetchedRecord(given);
      expect(status).not.toBe(0);
      expect([record, output]).toEqual([undefined, undefined]);
    },
  );

  // The verify step run with a `node` that prints its arguments.
  it("tells the read-back of a release that left no record apart from a record that was not fetched", () => {
    const step = verify.steps.at(-1);
    const passed = (record) =>
      spawnSync(
        "bash",
        ["-c", `node() { printf '%s\\n' "$@"; }\n${step.run}`],
        {
          encoding: "utf8",
          env: {
            PATH: process.env.PATH,
            RELEASE_VERSION: "v1.2.3",
            RUNNER_TEMP: "/runner",
            RECORD: record,
          },
        },
      )
        .stdout.trim()
        .split("\n")
        .slice(3);
    expect(fetchStep.id).toBe("record");
    expect(passed("none")).toEqual(["--no-record"]);
    expect(passed("")).toEqual(["--record", "/runner/release-digests.md"]);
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
    expect(alone).toContain(
      "The post-release verification of v1.2.3 did not complete, so the run failed. It named no failed check: https://example.test/run/1",
    );
    expect(alone).not.toContain("The run stopped before it finished");

    const [[, mixed]] = run("signature ghcr.io/a@sha256:0", incomplete);
    expect(mixed).toContain(
      "Each failed check and its reference:\n\n```\nsignature ghcr.io/a@sha256:0\n```",
    );
    expect(mixed).toContain(incomplete);
    expect(mixed).toContain(
      "The post-release verification of v1.2.3 failed: https://example.test/run/1",
    );
    expect(mixed).not.toContain("The run stopped before it finished");

    const [[neitherTitle, neither]] = run("", "");
    expect(neitherTitle).toBe(title);
    expect(neither).toContain(
      "The post-release verification of v1.2.3 did not complete, so the run failed.",
    );
    expect(neither).toContain(
      "The run stopped before it finished the verification, so it did not show the release to pass or fail. Its log says where it stopped.",
    );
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
      name: "Verify a good release, an unsigned reference and moved tags",
      env: { GH_TOKEN: "${{ github.token }}" },
      run: "node scripts/release-read-back-live.mjs",
    });
  });

  it("compares with the digests release.yaml recorded, from the jobs that pushed each artifact", () => {
    const { steps, needs, permissions } = release.jobs["setup-scripts"];
    const at = (name) => steps.findIndex((step) => step.name === name);
    const record = steps[at("Record the release's digests")];
    expect(needs).toEqual(expect.arrayContaining(["publish", "chart"]));
    expect(permissions).toEqual({ contents: "write" });
    expect(record.env).toEqual({
      ALCOVE_TAG: "${{ github.ref_name }}",
      DEFAULT_DIGEST: "${{ needs.publish.outputs.digest }}",
      FIPS_DIGEST: "${{ needs.publish.outputs.fips_digest }}",
      SFTP_RELAY_DIGEST: "${{ needs.publish.outputs.sftp_relay_digest }}",
      CHART_DIGEST: "${{ needs.chart.outputs.digest }}",
    });
    const run = (digests) => {
      const directory = mkdtempSync(join(tmpdir(), "record-digests-"));
      const file = join(directory, "release-digests.md");
      try {
        const { status } = spawnSync("bash", ["-c", record.run], {
          env: {
            PATH: process.env.PATH,
            RUNNER_TEMP: directory,
            GITHUB_STEP_SUMMARY: join(directory, "summary"),
            ALCOVE_TAG: "v1.2.3",
            DEFAULT_DIGEST: DIGEST.image,
            FIPS_DIGEST: DIGEST.fips,
            SFTP_RELAY_DIGEST: DIGEST["sftp-relay"],
            CHART_DIGEST: DIGEST.chart,
            ...digests,
          },
        });
        return [status, status === 0 ? readFileSync(file, "utf8") : undefined];
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    };
    const [status, text] = run({});
    expect(status).toBe(0);
    expect(Object.fromEntries(recordedDigests("1.2.3", text))).toEqual(
      Object.fromEntries(
        Object.entries(DIGEST).map(([name, digest]) => [name, { digest }]),
      ),
    );
    expect(run({ CHART_DIGEST: "" })[0]).toBe(1);

    const upload = steps[at("Keep the record for the release verification")];
    expect(upload.with).toMatchObject({
      name: "release-digests",
      path: "${{ runner.temp }}/release-digests.md",
      "if-no-files-found": "error",
    });
    const attach = steps.findIndex((step) =>
      (step.run ?? "").includes("gh release create"),
    );
    expect(steps[attach].run).toContain(
      '--notes-file "${RUNNER_TEMP}/release-digests.md"',
    );
    expect(at("Record the release's digests")).toBeLessThan(attach);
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

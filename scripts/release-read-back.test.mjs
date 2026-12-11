import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  RELEASES_DOC,
  publishedCertificatePair,
} from "./check-release-signing.mjs";
import {
  CERTIFICATE_IDENTITY_REGEXP,
  CERTIFICATE_OIDC_ISSUER,
  PROVENANCE_PREDICATE_TYPE,
  cosignArguments,
  parseArguments,
  readBack,
  registryDigest,
  reportLines,
} from "./release-read-back.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const DIGEST = {
  image: `sha256:${"a".repeat(64)}`,
  fips: `sha256:${"b".repeat(64)}`,
  "sftp-relay": `sha256:${"c".repeat(64)}`,
  chart: `sha256:${"d".repeat(64)}`,
};
const UNSIGNED = `sha256:${"e".repeat(64)}`;

// The registries of a good release: every version tag names its artifact's
// digest, and cosign verifies every reference but those listed as unsigned.
function registry({ tags = {}, unsigned = [] } = {}) {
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

const run = (argv, fake = registry()) => readBack(parseArguments(argv), fake);

describe("the cosign calls", () => {
  it("pin the signer docs/RELEASES.md publishes", () => {
    const published = publishedCertificatePair(
      readFileSync(resolve(repoRoot, RELEASES_DOC), "utf8"),
    );
    expect(CERTIFICATE_IDENTITY_REGEXP).toBe(published.identity);
    expect(CERTIFICATE_OIDC_ISSUER).toBe(published.issuer);
  });

  it("are the published commands, by digest", () => {
    const reference = `ghcr.io/georgetown-mdi/alcove@${DIGEST.image}`;
    const pin = [
      "--certificate-identity-regexp",
      CERTIFICATE_IDENTITY_REGEXP,
      "--certificate-oidc-issuer",
      CERTIFICATE_OIDC_ISSUER,
    ];
    expect(cosignArguments("attestation", reference)).toEqual([
      "verify-attestation",
      "--type",
      PROVENANCE_PREDICATE_TYPE,
      ...pin,
      reference,
    ]);
    expect(cosignArguments("signature", reference)).toEqual([
      "verify",
      ...pin,
      reference,
    ]);
  });
});

describe("a read-back of a good release", () => {
  const given = [
    "--version",
    "v1.2.3",
    "--digest",
    `image=${DIGEST.image}`,
    "--digest",
    `fips=${DIGEST.fips},sftp-relay=${DIGEST["sftp-relay"]}`,
    "--digest",
    `chart=${DIGEST.chart}`,
  ];

  it("passes every check, reading each image's attestation and signature and the chart's signature on both registries", async () => {
    const fake = registry();
    const results = await run(given, fake);
    expect(results.every(({ passed }) => passed)).toBe(true);
    expect(
      results.map(({ kind, reference }) => `${kind} ${reference}`),
    ).toEqual(
      [
        ["ghcr.io/georgetown-mdi/alcove", "", "image", true],
        ["docker.io/gumdi/alcove", "", "image", true],
        ["ghcr.io/georgetown-mdi/alcove", "-fips", "fips", true],
        ["docker.io/gumdi/alcove", "-fips", "fips", true],
        ["ghcr.io/georgetown-mdi/alcove-sftp-relay", "", "sftp-relay", true],
        ["docker.io/gumdi/alcove-sftp-relay", "", "sftp-relay", true],
        ["ghcr.io/georgetown-mdi/alcove-chart", "", "chart", false],
        ["docker.io/gumdi/alcove-chart", "", "chart", false],
      ].flatMap(([repository, suffix, artifact, attested]) => [
        `tag ${repository}:1.2.3${suffix}`,
        ...(attested ? [`attestation ${repository}@${DIGEST[artifact]}`] : []),
        `signature ${repository}@${DIGEST[artifact]}`,
      ]),
    );
    expect(fake.calls.map((args) => args[0])).toEqual([
      ...Array(6).fill(["verify-attestation", "verify"]).flat(),
      "verify",
      "verify",
    ]);
  });

  it("reads an artifact given no digest by the digest its ghcr.io version tag names", async () => {
    const results = await run(["--version", "1.2.3", "--artifacts", "fips"]);
    expect(results.every(({ passed }) => passed)).toBe(true);
    expect(results.map(({ reference }) => reference)).toContain(
      `docker.io/gumdi/alcove@${DIGEST.fips}`,
    );
  });

  it("runs only the checks and artifacts asked for", async () => {
    const fake = registry();
    const results = await run(
      [
        "--version",
        "1.2.3",
        "--artifacts",
        "image,chart",
        "--checks",
        "signature",
      ],
      fake,
    );
    expect(results.map(({ kind }) => kind)).toEqual(Array(4).fill("signature"));
    expect(fake.calls).toHaveLength(4);
  });
});

describe("a read-back that fails", () => {
  it("names a reference with no signature, and its tag naming another digest", async () => {
    const results = await run(
      [
        "--version",
        "1.2.3",
        "--artifacts",
        "image",
        "--digest",
        `image=${UNSIGNED}`,
      ],
      registry({ unsigned: [UNSIGNED] }),
    );
    const failed = results.filter(({ passed }) => !passed);
    expect(failed.map(({ kind, reference }) => `${kind} ${reference}`)).toEqual(
      [
        "tag ghcr.io/georgetown-mdi/alcove:1.2.3",
        `attestation ghcr.io/georgetown-mdi/alcove@${UNSIGNED}`,
        `signature ghcr.io/georgetown-mdi/alcove@${UNSIGNED}`,
        "tag docker.io/gumdi/alcove:1.2.3",
        `attestation docker.io/gumdi/alcove@${UNSIGNED}`,
        `signature docker.io/gumdi/alcove@${UNSIGNED}`,
      ],
    );
    expect(reportLines(failed)[2]).toBe(
      `FAIL  signature   ghcr.io/georgetown-mdi/alcove@${UNSIGNED}: cosign verify failed: Error: no signatures found main.go: error`,
    );
    expect(failed[0].detail).toContain(`not ${UNSIGNED}`);
  });

  it("names a Docker Hub tag that names another digest than ghcr.io's", async () => {
    const results = await run(
      ["--version", "1.2.3", "--artifacts", "chart"],
      registry({ tags: { "docker.io/gumdi/alcove-chart:1.2.3": UNSIGNED } }),
    );
    const failed = results.filter(({ passed }) => !passed);
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      kind: "tag",
      reference: "docker.io/gumdi/alcove-chart:1.2.3",
    });
    expect(failed[0].detail).toContain(
      "the digest ghcr.io/georgetown-mdi/alcove-chart:1.2.3 names",
    );
  });

  it("names the ghcr.io tag an artifact given no digest lacks, and checks nothing else of it", async () => {
    const fake = registry();
    const results = await run(
      ["--version", "1.2.4", "--artifacts", "image"],
      fake,
    );
    expect(results).toEqual([
      {
        kind: "tag",
        reference: "ghcr.io/georgetown-mdi/alcove:1.2.4",
        passed: false,
        detail: "no digest to check image by: the registry has no such tag",
      },
    ]);
    expect(fake.calls).toEqual([]);
  });
});

describe("the arguments", () => {
  it.each([
    [["--artifacts", "image"], "--version is required"],
    [["--version", "latest"], "--version must be a release version"],
    [
      ["--version", "1.2.3", "--artifacts", "image,docs"],
      "--artifacts must name",
    ],
    [["--version", "1.2.3", "--checks", ""], "--checks must name"],
    [["--version", "1.2.3", "--digest", "image=sha256:abc"], "--digest takes"],
    [
      ["--version", "1.2.3", "--digest", `docs=${DIGEST.image}`],
      "--digest takes",
    ],
    [["--version", "1.2.3", "--digest", "image=$(id)"], "--digest takes"],
    [["--version", "1.2.3", "--latest"], "--latest needs a value"],
    [["--version", "1.2.3", "--tag", "x"], "Unknown argument"],
  ])("refuses %j", (argv, message) => {
    expect(() => parseArguments(argv)).toThrow(message);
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

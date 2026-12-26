import { spawn, spawnSync } from "node:child_process";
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

import { startRegistry } from "./lib/ociRegistry.mjs";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

// Docker's reference for `docker buildx imagetools create` does not say that
// `--tag` takes `<repository>@<digest>`, the form the release's merge step
// pushes each index under so that nothing is tagged before it is signed. This
// runs that step's own text with the buildx the release pins, against a
// registry on loopback.
//
// It needs that buildx release. Without it the test is skipped and says so;
// static_checks.yaml installs it. What it cannot see is ghcr.io's own answer
// to the push.

const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PINNED = /^FROM \S+:(\S+) AS buildx$/m.exec(
  readFileSync(
    join(REPOSITORY_ROOT, "scripts/tool-versions/Dockerfile"),
    "utf8",
  ),
)[1];
const installed = spawnSync("docker", ["buildx", "version"], {
  encoding: "utf8",
  timeout: 30000,
}).stdout;
const pinnedBuildxAnswers = (installed ?? "")
  .split(/\s+/)
  .includes(`v${PINNED}`);

const sha256 = (text) =>
  `sha256:${createHash("sha256").update(text).digest("hex")}`;

const INDEX_TYPE = "application/vnd.oci.image.index.v1+json";
const MANIFEST_TYPE = "application/vnd.oci.image.manifest.v1+json";

/** Uploads a blob to the registry and returns its descriptor. */
async function putBlob(base, repository, mediaType, body) {
  const digest = sha256(body);
  const response = await fetch(
    `${base}/v2/${repository}/blobs/uploads/?digest=${digest}`,
    { method: "POST", body },
  );
  expect(response.status).toBe(201);
  return { mediaType, digest, size: Buffer.byteLength(body) };
}

/** Puts a manifest in the registry by digest and returns its descriptor. */
async function putManifest(base, repository, type, manifest) {
  const body = JSON.stringify({
    schemaVersion: 2,
    mediaType: type,
    ...manifest,
  });
  const digest = sha256(body);
  const response = await fetch(`${base}/v2/${repository}/manifests/${digest}`, {
    method: "PUT",
    headers: { "Content-Type": type },
    body,
  });
  expect(response.status).toBe(201);
  return { mediaType: type, digest, size: Buffer.byteLength(body) };
}

/**
 * Puts one architecture's build in the registry as the build job pushes it,
 * an index of the image and its provenance attestation, and returns the
 * index's digest.
 */
async function putBuild(base, repository, name, architecture) {
  const putImage = async (platform, comment) =>
    putManifest(base, repository, MANIFEST_TYPE, {
      config: await putBlob(
        base,
        repository,
        "application/vnd.oci.image.config.v1+json",
        JSON.stringify({ ...platform, comment }),
      ),
      layers: [],
    });
  const platform = { os: "linux", architecture };
  const unknown = { os: "unknown", architecture: "unknown" };
  const image = await putImage(platform, name);
  const attestation = await putImage(
    unknown,
    `attests ${name} on ${architecture}`,
  );
  const index = await putManifest(base, repository, INDEX_TYPE, {
    manifests: [
      { ...image, platform },
      {
        ...attestation,
        platform: unknown,
        annotations: {
          "vnd.docker.reference.type": "attestation-manifest",
          "vnd.docker.reference.digest": image.digest,
        },
      },
    ],
  });
  return index.digest;
}

function runBash(script, env) {
  return new Promise((done, fail) => {
    const child = spawn("bash", ["-c", script], { env });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", fail);
    child.on("close", (status) => done({ status, output }));
  });
}

describe(`the release's push of an index by digest${pinnedBuildxAnswers ? "" : ` (no buildx ${PINNED} on this host)`}`, () => {
  it.skipIf(!pinnedBuildxAnswers)(
    "stores each index under the digest it checked, and under no tag",
    async () => {
      const step = workflowDocument(
        REPOSITORY_ROOT,
        `${WORKFLOW_DIR}/release.yaml`,
      ).jobs.publish.steps.find(({ id }) => id === "index");
      const scratch = mkdtempSync(join(tmpdir(), "buildx-digest-push-"));
      const registry = await startRegistry();
      try {
        const host = `127.0.0.1:${registry.port}`;
        const digests = {};
        for (const [name, repository] of [
          ["default", "georgetown-mdi/alcove"],
          ["fips", "georgetown-mdi/alcove"],
          ["fips_ubi9", "georgetown-mdi/alcove"],
          ["sftp_relay", "georgetown-mdi/alcove-sftp-relay"],
        ]) {
          for (const arch of ["amd64", "arm64"]) {
            digests[`${name}_${arch}`.toUpperCase()] = await putBuild(
              `http://${host}`,
              repository,
              name,
              arch,
            );
          }
        }
        const before = new Set(registry.manifests.keys());

        const outputFile = join(scratch, "output");
        writeFileSync(outputFile, "");
        mkdirSync(join(scratch, "buildx"));
        const { status, output } = await runBash(
          step.run.replaceAll("ghcr.io/", `${host}/`),
          {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            BUILDX_CONFIG: join(scratch, "buildx"),
            RUNNER_TEMP: scratch,
            GITHUB_OUTPUT: outputFile,
            ...digests,
          },
        );
        expect(status, output).toBe(0);

        const outputs = Object.fromEntries(
          readFileSync(outputFile, "utf8")
            .trim()
            .split("\n")
            .map((line) => line.split("=")),
        );
        const added = [...registry.manifests.keys()].filter(
          (key) => !before.has(key),
        );
        expect(added).toEqual([
          `georgetown-mdi/alcove:${outputs.default_digest}`,
          `georgetown-mdi/alcove:${outputs.fips_digest}`,
          `georgetown-mdi/alcove:${outputs.fips_ubi9_digest}`,
          `georgetown-mdi/alcove-sftp-relay:${outputs.sftp_relay_digest}`,
        ]);
        for (const key of added) {
          const { body, type } = registry.manifests.get(key);
          expect(type).toBe(INDEX_TYPE);
          expect(key.endsWith(`:${sha256(body)}`)).toBe(true);
          expect(JSON.parse(body).manifests).toHaveLength(4);
        }
      } finally {
        await registry.close();
        rmSync(scratch, { recursive: true, force: true });
      }
    },
    60000,
  );
});

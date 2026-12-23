import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  MANIFEST_FORMAT,
  buildManifest,
  compareServed,
  compareTree,
  isSafeRelativePath,
  listTree,
  parseManifest,
  serializeManifest,
  siteBaseUrl,
  siteFiles,
} from "./hosted-site-manifest.mjs";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const SCRIPT = join(here, "hosted-site-manifest.mjs");

const VERSION = "1.2.3";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

// The shapes a deployed build holds: root documents, a nested asset, a hidden
// directory, Pages' configuration file, and a nested document.
const SITE_FILES = {
  "index.html": "<!doctype html><title>Alcove</title>",
  _headers: "/*\n  X-Frame-Options: DENY\n",
  "assets/index-abc.js": "console.log(1);",
  ".well-known/security.txt": "Contact: mailto:security@example.org\n",
  "saved/_.html": "<!doctype html><title>Saved</title>",
  "robots.txt": "",
};

let scratch;

const writeTree = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
};

const freshTree = (name, files = SITE_FILES) =>
  writeTree(join(scratch, name), files);

beforeAll(() => {
  scratch = mkdtempSync(join(tmpdir(), "hosted-site-manifest-"));
});

afterAll(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("the manifest of a built tree", () => {
  it("lists every file the tree holds, hidden and configuration files included", () => {
    const dir = freshTree("every-file");
    const manifest = buildManifest({
      version: VERSION,
      commit: COMMIT,
      sites: { site: dir },
    });
    const listed = siteFiles(manifest, "site").map(({ path }) => path);
    expect(new Set(listed)).toEqual(new Set(Object.keys(SITE_FILES)));
    expect(listed).toHaveLength(Object.keys(SITE_FILES).length);
    expect(compareTree(siteFiles(manifest, "site"), dir)).toEqual({
      missing: [],
      unlisted: [],
      changed: [],
    });
  });

  it("names the release version and commit", () => {
    const manifest = buildManifest({
      version: VERSION,
      commit: COMMIT,
      sites: { site: freshTree("names") },
    });
    expect(manifest).toMatchObject({
      format: MANIFEST_FORMAT,
      format_version: 1,
      version: VERSION,
      commit: COMMIT,
    });
  });

  it("records each file's size and SHA-256", () => {
    const manifest = buildManifest({
      version: VERSION,
      commit: COMMIT,
      sites: { site: freshTree("digests") },
    });
    const robots = siteFiles(manifest, "site").find(
      ({ path }) => path === "robots.txt",
    );
    expect(robots).toEqual({
      path: "robots.txt",
      size: 0,
      sha256:
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    });
  });

  it("lists paths in code-unit order and serializes byte for byte the same twice", () => {
    const dir = freshTree("order");
    const build = () =>
      serializeManifest(
        buildManifest({
          version: VERSION,
          commit: COMMIT,
          sites: { site: dir },
        }),
      );
    const paths = siteFiles(parseManifest(build()), "site").map(
      ({ path }) => path,
    );
    expect(paths).toEqual([...paths].sort());
    expect(build()).toBe(build());
  });

  it("holds several sites, each listed on its own", () => {
    const manifest = buildManifest({
      version: VERSION,
      commit: COMMIT,
      sites: {
        site: freshTree("two-site"),
        demo: freshTree("two-demo", { "index.html": "demo" }),
      },
    });
    expect(Object.keys(manifest.sites)).toEqual(["demo", "site"]);
    expect(siteFiles(manifest, "demo")).toHaveLength(1);
  });

  it("refuses a malformed version or commit, an empty tree and a symbolic link", () => {
    const dir = freshTree("refusals");
    expect(() =>
      buildManifest({
        version: "v1.2.3",
        commit: COMMIT,
        sites: { site: dir },
      }),
    ).toThrow(/not X\.Y\.Z/);
    expect(() =>
      buildManifest({ version: VERSION, commit: "abc", sites: { site: dir } }),
    ).toThrow(/full commit id/);
    const empty = join(scratch, "empty");
    mkdirSync(empty);
    expect(() =>
      buildManifest({
        version: VERSION,
        commit: COMMIT,
        sites: { site: empty },
      }),
    ).toThrow(/holds no files/);
    const linked = freshTree("linked");
    symlinkSync(join(linked, "index.html"), join(linked, "link.html"));
    expect(() => listTree(linked)).toThrow(/neither a file nor a directory/);
  });

  it("names a prerelease version, which main holds once promoted to one", () => {
    const dir = freshTree("prerelease");
    for (const version of ["0.9.0-beta.1", "0.9.0-rc.12"]) {
      const manifest = buildManifest({
        version,
        commit: COMMIT,
        sites: { site: dir },
      });
      expect(parseManifest(serializeManifest(manifest)).version).toBe(version);
    }
  });

  it("refuses a prerelease outside the beta.N and rc.N forms", () => {
    const dir = freshTree("malformed-prerelease");
    for (const version of [
      "0.9.0-beta",
      "0.9.0-beta1",
      "0.9.0-alpha.1",
      "0.9.0-rc.0",
      "0.9.0+build.1",
    ]) {
      expect(() =>
        buildManifest({ version, commit: COMMIT, sites: { site: dir } }),
      ).toThrow(/not X\.Y\.Z/);
    }
  });
});

describe("comparing a tree against a manifest", () => {
  const manifestOf = (dir) =>
    siteFiles(
      buildManifest({ version: VERSION, commit: COMMIT, sites: { site: dir } }),
      "site",
    );

  it("reports a changed, a missing and an unlisted file", () => {
    const dir = freshTree("compare");
    const files = manifestOf(dir);
    writeFileSync(join(dir, "assets/index-abc.js"), "console.log(2);");
    rmSync(join(dir, "robots.txt"));
    writeFileSync(join(dir, "extra.js"), "injected");
    expect(compareTree(files, dir)).toEqual({
      missing: ["robots.txt"],
      unlisted: ["extra.js"],
      changed: ["assets/index-abc.js"],
    });
  });
});

describe("reading a manifest", () => {
  const good = () =>
    JSON.parse(
      serializeManifest(
        buildManifest({
          version: VERSION,
          commit: COMMIT,
          sites: { site: freshTree(`read-${Math.random()}`) },
        }),
      ),
    );

  it("reads back what it wrote", () => {
    const manifest = good();
    expect(parseManifest(JSON.stringify(manifest))).toEqual(manifest);
  });

  it("refuses a path that leaves the tree or the site", () => {
    for (const path of ["../x", "/x", "a//b", "a/./b", "a\\b", "a\nb", ""]) {
      expect(isSafeRelativePath(path)).toBe(false);
      const manifest = good();
      manifest.sites.site.files[0].path = path;
      expect(() => parseManifest(JSON.stringify(manifest))).toThrow(
        /unsafe path/,
      );
    }
  });

  it("refuses an unknown field, a duplicate path and another format", () => {
    const extra = good();
    extra.signed = true;
    expect(() => parseManifest(JSON.stringify(extra))).toThrow(
      /has the fields/,
    );
    const duplicate = good();
    duplicate.sites.site.files.push({ ...duplicate.sites.site.files[0] });
    expect(() => parseManifest(JSON.stringify(duplicate))).toThrow(/twice/);
    const other = good();
    other.format_version = 2;
    expect(() => parseManifest(JSON.stringify(other))).toThrow(
      /format_version/,
    );
    const alpha = good();
    alpha.version = "0.9.0-alpha.1";
    expect(() => parseManifest(JSON.stringify(alpha))).toThrow(
      /version is not X\.Y\.Z/,
    );
  });

  it("names the sites it has when asked for another", () => {
    expect(() => siteFiles(good(), "demo")).toThrow(/has site/);
  });
});

describe("comparing a served site against a manifest", () => {
  let server;
  let origin;
  const served = new Map();

  beforeAll(async () => {
    server = createServer((request, response) => {
      const path = decodeURIComponent(
        new URL(request.url, "http://x").pathname,
      );
      if (path === "/moved.html") {
        response.writeHead(308, { location: "http://example.invalid/moved" });
        response.end();
        return;
      }
      const body = served.get(path.slice(1));
      if (body === undefined) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200);
      response.end(body);
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    origin = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise((done) => server.close(done));
  });

  const serve = (files) => {
    served.clear();
    for (const [path, text] of Object.entries(files)) served.set(path, text);
  };

  const manifestFiles = (files) =>
    siteFiles(
      buildManifest({
        version: VERSION,
        commit: COMMIT,
        sites: { site: freshTree(`served-${Math.random()}`, files) },
      }),
      "site",
    );

  it("passes a site serving every file as listed, skipping Pages' configuration", async () => {
    const files = manifestFiles(SITE_FILES);
    const { _headers, ...rest } = SITE_FILES;
    serve(rest);
    const result = await compareServed(files, `${origin}/`);
    expect(result).toEqual({
      changed: [],
      failed: [],
      skipped: ["_headers"],
      compared: Object.keys(SITE_FILES).length - 1,
    });
    expect(_headers).toBeDefined();
  });

  it("reports a file served with other bytes, a longer body and a missing file", async () => {
    const files = manifestFiles({
      "index.html": "a",
      "app.js": "b",
      "gone.js": "c",
    });
    serve({ "index.html": "A", "app.js": "bbbbbbbb" });
    const result = await compareServed(files, origin);
    expect(result.changed).toEqual(["app.js", "index.html"]);
    expect(result.failed).toEqual([{ path: "gone.js", why: "answered 404" }]);
  });

  it("does not follow a redirect off the site", async () => {
    const files = manifestFiles({ "moved.html": "x" });
    const fetchStub = async (url) => {
      const response = new Response("x", { status: 200 });
      Object.defineProperty(response, "url", {
        value: `http://example.invalid${new URL(url).pathname}`,
      });
      return response;
    };
    const result = await compareServed(files, origin, fetchStub);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].why).toMatch(/redirected off the site/);
  });

  it("refuses plain http off loopback, and a URL with a query", () => {
    expect(() => siteBaseUrl("http://psi.example.org/")).toThrow(/not https/);
    expect(() => siteBaseUrl("https://psi.example.org/?a=1")).toThrow(/query/);
    expect(siteBaseUrl("https://psi.example.org").href).toBe(
      "https://psi.example.org/",
    );
  });
});

describe("the command line", () => {
  const run = (...args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });

  it("writes a manifest, then checks the tree against it", () => {
    const site = freshTree("cli-site");
    const demo = freshTree("cli-demo", { "index.html": "demo" });
    const out = join(scratch, "cli.manifest.json");
    const write = run(
      "write",
      "--version",
      VERSION,
      "--commit",
      COMMIT,
      "--out",
      out,
      `site=${site}`,
      `demo=${demo}`,
    );
    expect(write.stderr).toBe("");
    expect(write.status).toBe(0);
    expect(parseManifest(readFileSync(out, "utf8")).version).toBe(VERSION);
    expect(run("check-tree", out, `site=${site}`).status).toBe(0);
    expect(run("check-tree", out, `demo=${demo}`).status).toBe(0);

    writeFileSync(join(site, "index.html"), "changed");
    const changed = run("check-tree", out, `site=${site}`);
    expect(changed.status).toBe(1);
    expect(changed.stdout).toContain("differs: index.html");
  });

  it("exits 2 on a usage error", () => {
    expect(run().status).toBe(2);
    expect(run("write", "--version", VERSION).status).toBe(2);
  });
});

// The release builds each site once, in the web job, and both the manifest and
// the deployment take that job's artifacts.
describe("the release workflow's one build", () => {
  const document = workflowDocument(repoRoot, `${WORKFLOW_DIR}/release.yaml`);
  const jobs = document.jobs;
  const downloads = (job) =>
    (jobs[job]?.steps ?? [])
      .filter((step) =>
        (step.uses ?? "").startsWith("actions/download-artifact@"),
      )
      .map((step) => step.with?.["artifact-ids"]);
  const ARTIFACTS = [
    "${{ needs.web.outputs.artifactId }}",
    "${{ needs.web.outputs.demoArtifactId }}",
  ];

  it("hashes the artifacts the pages job deploys", () => {
    expect(downloads("hosted-manifest")).toEqual(ARTIFACTS);
    expect(downloads("pages")).toEqual(ARTIFACTS);
    expect([jobs["hosted-manifest"].needs].flat()).toEqual(["web"]);
  });

  it("builds the web app in no job but the web job's reusable workflow", () => {
    expect(jobs.web?.uses).toBe("./.github/workflows/web_build_and_test.yaml");
    for (const [id, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        // `npm sbom` lists the workspace's dependencies and builds nothing.
        const run = (step.run ?? "").replace(/^\s*npm sbom .*$/gm, "");
        expect(run, `job ${id}`).not.toMatch(/-w apps\/web\b/);
      }
    }
  });

  it("writes the manifest of both downloaded sites with this script", () => {
    const write = jobs["hosted-manifest"].steps.find(
      (step) => step.id === "write",
    );
    expect(write.run).toContain("node scripts/hosted-site-manifest.mjs write");
    expect(write.run).toContain('"site=${SITE_DIR}" "demo=${DEMO_DIR}"');
    expect(write.env.SITE_DIR).toBe("${{ runner.temp }}/site");
    expect(write.env.DEMO_DIR).toBe("${{ runner.temp }}/demo-site");
    const paths = jobs["hosted-manifest"].steps
      .filter((step) =>
        (step.uses ?? "").startsWith("actions/download-artifact@"),
      )
      .map((step) => step.with?.path);
    expect(paths).toEqual([write.env.SITE_DIR, write.env.DEMO_DIR]);
  });

  it("writes it for a release tag and a prerelease tag, and refuses a malformed one", () => {
    const write = jobs["hosted-manifest"].steps.find(
      (step) => step.id === "write",
    );
    const runFor = (tag) => {
      const temp = mkdtempSync(join(scratch, "write-step-"));
      const output = join(temp, "github-output");
      writeFileSync(output, "");
      const result = spawnSync("bash", ["-c", write.run], {
        cwd: repoRoot,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          RUNNER_TEMP: temp,
          GITHUB_SHA: COMMIT,
          GITHUB_OUTPUT: output,
          ALCOVE_REF_TYPE: "tag",
          ALCOVE_REF_NAME: tag,
          SITE_DIR: freshTree(`step-site-${tag}`),
          DEMO_DIR: freshTree(`step-demo-${tag}`, { "index.html": "demo" }),
        },
      });
      return { ...result, output: readFileSync(output, "utf8") };
    };
    for (const tag of ["v0.9.0", "v0.9.0-beta.1", "v0.9.0-rc.2"]) {
      const result = runFor(tag);
      expect(result.status, result.stderr).toBe(0);
      expect(result.output).toContain(
        `file=alcove-hosted-web-${tag.slice(1)}.manifest.json`,
      );
    }
    for (const tag of ["v0.9.0-beta", "v0.9.0-beta1", "v0.9.0-alpha.1"]) {
      expect(runFor(tag).status).not.toBe(0);
    }
  });

  it("signs, verifies and attests the file the manifest job wrote", () => {
    const sign = jobs["hosted-manifest-sign"];
    expect(sign.env.ALCOVE_MANIFEST).toBe(
      "${{ needs.hosted-manifest.outputs.file }}",
    );
    const runs = sign.steps.map((step) => step.run ?? "").join("\n");
    expect(runs).toMatch(
      /cosign sign-blob --yes \\\n\s+--bundle "\$\{ALCOVE_MANIFEST\}\.sigstore\.json" "\$\{ALCOVE_MANIFEST\}"/,
    );
    expect(runs).toMatch(/cosign verify-blob \\/);
    const attest = sign.steps.find((step) =>
      (step.uses ?? "").startsWith("actions/attest-build-provenance@"),
    );
    expect(attest.with).toEqual({
      "subject-path": "${{ env.ALCOVE_MANIFEST }}",
    });
  });
});

// A push to main deploys production from pages_deploy.yaml, and the deploy
// waits for a signed manifest of the artifacts it uploads. The identity the
// docs publish for it is held by check-release-signing.mjs; this holds the job
// graph and the permission split. What only a run on main shows: that the
// signature verifies, the attestation is recorded, and the publish succeeds.
describe("the main deploy's manifest", () => {
  const document = workflowDocument(
    repoRoot,
    `${WORKFLOW_DIR}/pages_deploy.yaml`,
  );
  const release = workflowDocument(repoRoot, `${WORKFLOW_DIR}/release.yaml`);
  const jobs = document.jobs;
  const MAIN_ONLY = "github.ref == 'refs/heads/main'";
  const MAIN_JOBS = [
    "hosted-manifest",
    "hosted-manifest-sign",
    "hosted-manifest-publish",
  ];
  const TAG = "hosted-web-main-deploy";
  const steps = (job) => jobs[job]?.steps ?? [];
  const runs = (job) => steps(job).map((step) => step.run ?? "");
  const usesPrefix = (prefix) => (step) => (step.uses ?? "").startsWith(prefix);
  const downloads = (job) =>
    steps(job)
      .filter(usesPrefix("actions/download-artifact@"))
      .map((step) => step.with?.["artifact-ids"] ?? step.with?.name);
  const indexOfRun = (job, pattern) =>
    steps(job).findIndex((step) => pattern.test(step.run ?? ""));
  const ARTIFACTS = [
    "${{ needs.build-and-test.outputs.artifactId }}",
    "${{ needs.build-and-test.outputs.demoArtifactId }}",
  ];

  for (const job of MAIN_JOBS) {
    it(`runs the ${job} job on main only`, () => {
      expect(jobs[job]?.if).toBe(MAIN_ONLY);
    });
  }

  it("hashes the artifacts the deploy job uploads", () => {
    expect(downloads("hosted-manifest")).toEqual(ARTIFACTS);
    expect(downloads("deploy")).toEqual(ARTIFACTS);
    expect([jobs["hosted-manifest"].needs].flat()).toEqual(["build-and-test"]);
  });

  it("writes the manifest of both sites with this script, named by commit", () => {
    const write = steps("hosted-manifest").find((step) => step.id === "write");
    expect(write.run).toContain("node scripts/hosted-site-manifest.mjs write");
    expect(write.run).toContain('--commit "${GITHUB_SHA}"');
    expect(write.run).toContain(
      'file="alcove-hosted-web-${GITHUB_SHA}.manifest.json"',
    );
    expect(write.run).toContain('"site=${SITE_DIR}" "demo=${DEMO_DIR}"');
    expect(write.run).toMatch(
      /check-tree "\$\{manifest\}" "site=\$\{SITE_DIR\}"/,
    );
    expect(write.run).toMatch(
      /check-tree "\$\{manifest\}" "demo=\$\{DEMO_DIR\}"/,
    );
  });

  it("signs, verifies and attests the file the manifest job wrote", () => {
    const sign = jobs["hosted-manifest-sign"];
    expect([sign.needs].flat()).toEqual(["hosted-manifest"]);
    expect(sign.env.ALCOVE_MANIFEST).toBe(
      "${{ needs.hosted-manifest.outputs.file }}",
    );
    const signAt = indexOfRun("hosted-manifest-sign", /cosign sign-blob --yes/);
    const verifyAt = indexOfRun("hosted-manifest-sign", /cosign verify-blob/);
    const attestAt = steps("hosted-manifest-sign").findIndex(
      usesPrefix("actions/attest-build-provenance@"),
    );
    expect(signAt).toBeGreaterThanOrEqual(0);
    expect(verifyAt).toBeGreaterThan(signAt);
    expect(attestAt).toBeGreaterThan(verifyAt);
    expect(steps("hosted-manifest-sign")[attestAt].with).toEqual({
      "subject-path": "${{ env.ALCOVE_MANIFEST }}",
    });
  });

  it("deploys only once the manifest is signed on main, and on the build alone off it", () => {
    const deploy = jobs.deploy;
    expect([deploy.needs].flat().sort()).toEqual([
      "build-and-test",
      "hosted-manifest-sign",
    ]);
    expect(deploy.if).toBe(
      "${{ !cancelled() && needs.build-and-test.result == 'success' && (github.ref != 'refs/heads/main' || needs.hosted-manifest-sign.result == 'success') }}",
    );
  });

  it("publishes after the deploy, and verifies before it writes", () => {
    const publish = jobs["hosted-manifest-publish"];
    expect([publish.needs].flat().sort()).toEqual([
      "deploy",
      "hosted-manifest",
      "hosted-manifest-sign",
    ]);
    expect(publish.env.ALCOVE_RELEASE_TAG).toBe(TAG);
    expect(downloads("hosted-manifest-publish")).toEqual([
      "hosted-manifest-signed",
    ]);
    const verifyAt = indexOfRun(
      "hosted-manifest-publish",
      /cosign verify-blob/,
    );
    const writeAt = indexOfRun("hosted-manifest-publish", /\bgh release\b/);
    expect(verifyAt).toBeGreaterThanOrEqual(0);
    expect(writeAt).toBeGreaterThan(verifyAt);
  });

  it("checks the served security.txt whenever the deploy succeeded, including off main", () => {
    const check = jobs["check-security-txt"];
    expect([check.needs].flat()).toEqual(["deploy"]);
    expect(check.if).toBe(
      "${{ !cancelled() && needs.deploy.result == 'success' }}",
    );
  });

  it("gives every job downstream of a main-only job an explicit condition unless it is main-only itself", () => {
    const mainOnly = new Set(
      Object.keys(jobs).filter((id) => jobs[id].if === MAIN_ONLY),
    );
    const downstream = (id, seen = new Set()) => {
      for (const need of [jobs[id].needs ?? []].flat()) {
        if (!seen.has(need)) {
          seen.add(need);
          downstream(need, seen);
        }
      }
      return seen;
    };
    for (const id of Object.keys(jobs)) {
      if (mainOnly.has(id)) continue;
      const reachesMainOnly = [...downstream(id)].some((need) =>
        mainOnly.has(need),
      );
      if (reachesMainOnly) {
        expect(jobs[id].if, id).toMatch(/!cancelled\(\)/);
      }
    }
  });

  it("replaces the one prerelease's assets, never marked latest, and always with this run's manifest", () => {
    const run = runs("hosted-manifest-publish").find((text) =>
      /\bgh release upload\b/.test(text),
    );
    expect(run).toContain("set -euo pipefail");
    expect(run).toMatch(
      /gh release create "\$\{ALCOVE_RELEASE_TAG\}" --prerelease --latest=false/,
    );
    expect(run).toMatch(
      /gh release edit "\$\{ALCOVE_RELEASE_TAG\}" --prerelease --latest=false/,
    );
    const upload = run.indexOf("gh release upload");
    const prune = run.indexOf("gh release delete-asset");
    expect(run).not.toContain("compare");
    expect(run).not.toContain("exit 0");
    expect(upload).toBeGreaterThanOrEqual(0);
    expect(prune).toBeGreaterThan(upload);
  });

  it("gives contents: write and id-token: write each to one job alone", () => {
    expect(document.permissions).toEqual({ contents: "read" });
    expect(jobs["hosted-manifest"].permissions).toEqual({ contents: "read" });
    expect(jobs["hosted-manifest-sign"].permissions).toEqual({
      contents: "read",
      "id-token": "write",
      attestations: "write",
    });
    expect(jobs["hosted-manifest-publish"].permissions).toEqual({
      contents: "write",
    });
    expect(jobs.deploy.permissions).toEqual({ contents: "read" });
    for (const [id, job] of Object.entries(jobs)) {
      const permissions = job.permissions ?? {};
      if (id !== "hosted-manifest-sign") {
        expect(permissions["id-token"], id).toBeUndefined();
        expect(permissions.attestations, id).toBeUndefined();
      }
      if (id !== "hosted-manifest-publish") {
        expect(permissions.contents ?? "read", id).toBe("read");
      }
    }
  });

  it("runs no repository code in the signing and publishing jobs", () => {
    for (const job of ["hosted-manifest-sign", "hosted-manifest-publish"]) {
      for (const step of steps(job)) {
        expect(step.uses ?? "", job).not.toMatch(/^(actions\/checkout@|\.\/)/);
        expect(step.run ?? "", job).not.toMatch(/\b(node|npm|npx)\b/);
      }
    }
  });

  it("pins release.yaml's cosign release in every installer step", () => {
    const pins = (doc) =>
      Object.values(doc.jobs)
        .flatMap((job) => job.steps ?? [])
        .filter(usesPrefix("sigstore/cosign-installer@"))
        .map((step) => `${step.uses} ${step.with?.["cosign-release"]}`);
    const [releasePin] = pins(release);
    expect(releasePin).toMatch(/ v\d+\.\d+\.\d+$/);
    expect(pins(document)).toEqual([releasePin, releasePin]);
  });

  it("never cancels a run in progress on main, and cancels a superseded run elsewhere", () => {
    expect(document.concurrency).toEqual({
      group: "${{ github.workflow }}-${{ github.ref }}",
      "cancel-in-progress": "${{ github.ref != 'refs/heads/main' }}",
    });
  });

  it("is published where docs/RELEASES.md says", () => {
    const releases = readFileSync(
      resolve(repoRoot, "docs/RELEASES.md"),
      "utf8",
    );
    expect(releases).toContain(
      `gh release download ${TAG} --repo georgetown-mdi/alcove --pattern 'alcove-hosted-web-*'`,
    );
    expect(releases).toContain("`alcove-hosted-web-<commit>.manifest.json`");
  });
});

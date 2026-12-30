import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import {
  checkServedAssets,
  httpsOrigin,
  namedFilePaths,
} from "./check-served-assets.mjs";
import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";
import { onDemandFilesMetaContent } from "../apps/web/src/utils/onDemandFiles.ts";
import { DEMO_SITE_ORIGIN } from "../packages/exchange-file/src/demoSiteLink.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const page = (head) =>
  `<!doctype html>\n<html><head>${head}</head><body></body></html>`;

const HOME = page(
  `<script type="module" crossorigin src="/assets/index-1.js"></script>
   <link rel="stylesheet" crossorigin href="/assets/index-1.css">
   <link rel="icon" type="image/png" href="/favicon.png">
   <link rel="preconnect" href="https://elsewhere.example">
   <meta name="alcove-on-demand-files" content="${onDemandFilesMetaContent(["assets/engine-1.js"])}">`,
);
const SAVED = page(
  `<script type="module" crossorigin src="/assets/index-1.js"></script>
   <link rel="modulepreload" crossorigin href="/assets/saved-1.js">`,
);

const html = (body, status = 200) => ({ status, type: "text/html", body });
const script = { status: 200, type: "text/javascript", body: "export {};" };
const NOT_FOUND = html(page("<title>File not found</title>"), 404);

const GOOD_SITE = {
  "/": html(HOME),
  "/saved": html(SAVED),
  "/assets/index-1.js": script,
  "/assets/index-1.css": { status: 200, type: "text/css", body: "a{}" },
  "/assets/engine-1.js": script,
  "/assets/saved-1.js": script,
  "/favicon.png": { status: 200, type: "image/png", body: "png" },
};

const servers = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

/**
 * Serves `routes` as the hosted site does: an unknown path gets the root page,
 * and one under /assets/ gets `missing`. A route that is a list gives its
 * answers in turn, the last one from then on.
 */
async function site(routes, missing = NOT_FOUND) {
  const asked = [];
  const server = createServer((request, response) => {
    const times = asked.filter((path) => path === request.url).length;
    asked.push(request.url);
    const route =
      routes[request.url] ??
      (request.url.startsWith("/assets/") ? missing : routes["/"]);
    const answer = [route].flat()[Math.min(times, [route].flat().length - 1)];
    response.writeHead(answer.status, {
      "content-type": answer.type,
      ...answer.headers,
    });
    response.end(answer.body);
  });
  servers.push(server);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  return { origin: `http://127.0.0.1:${server.address().port}`, asked };
}

async function check(served, { deployment = served, limitMs = 0 } = {}) {
  const lines = [];
  const result = await checkServedAssets({
    deploymentOrigin: deployment.origin,
    publicOrigin: served.origin,
    pages: ["/", "/saved"],
    waitMs: 5,
    limitMs,
    log: (line) => lines.push(line),
  });
  return { ...result, lines };
}

const LONG_ENOUGH = { limitMs: 10_000 };

describe("checkServedAssets", () => {
  it("passes a site that serves every file its pages name, each asked for once", async () => {
    const served = await site(GOOD_SITE);
    expect(await check(served)).toEqual({ files: 5, problems: [], lines: [] });
    const known = served.asked.filter((path) => path in GOOD_SITE);
    expect(known.sort()).toEqual(Object.keys(GOOD_SITE).sort());
  });

  it.each(["/assets/index-1.js", "/assets/engine-1.js", "/assets/saved-1.js"])(
    "fails, naming the address, when %s is missing",
    async (path) => {
      const served = await site({ ...GOOD_SITE, [path]: NOT_FOUND });
      expect((await check(served)).problems).toEqual([
        `${served.origin}${path} answered 404, not 200.`,
      ]);
    },
  );

  it("fails at once on a page served in place of a script", async () => {
    const path = "/assets/saved-1.js";
    const served = await site({ ...GOOD_SITE, [path]: html(HOME) });
    const { problems, lines } = await check(served, LONG_ENOUGH);
    expect(problems).toEqual([
      `${served.origin}${path} answered with a page in place of the file.`,
    ]);
    expect(lines).toEqual([]);
    expect(served.asked.filter((asked) => asked === path)).toHaveLength(1);
  });

  it("fails on a page served under a script's own type", async () => {
    const served = await site({
      ...GOOD_SITE,
      "/assets/saved-1.js": { ...script, body: HOME },
    });
    expect((await check(served)).problems).toEqual([
      `${served.origin}/assets/saved-1.js answered with a page in place of the file.`,
    ]);
  });

  it("fails on a missing icon, which the host answers with the app's page", async () => {
    const served = await site({ ...GOOD_SITE, "/favicon.png": undefined });
    expect((await check(served)).problems).toEqual([
      `${served.origin}/favicon.png answered with a page in place of the file.`,
    ]);
  });

  it("fails on a file with the wrong type", async () => {
    const served = await site({
      ...GOOD_SITE,
      "/assets/index-1.css": { status: 200, type: "text/plain", body: "a{}" },
    });
    expect((await check(served)).problems).toEqual([
      `${served.origin}/assets/index-1.css has content type text/plain, not text/css.`,
    ]);
  });

  it("fails on a redirect, without following it", async () => {
    const served = await site({
      ...GOOD_SITE,
      "/assets/index-1.js": {
        ...script,
        status: 302,
        headers: { location: "/assets/engine-1.js" },
      },
    });
    expect((await check(served)).problems).toEqual([
      `${served.origin}/assets/index-1.js answered 302, not 200.`,
    ]);
  });

  it("asks again for a file that answers 404 first, saying so in one line", async () => {
    const path = "/assets/saved-1.js";
    const served = await site({
      ...GOOD_SITE,
      [path]: [NOT_FOUND, NOT_FOUND, script],
    });
    const { problems, lines } = await check(served, LONG_ENOUGH);
    expect(problems).toEqual([]);
    expect(lines).toEqual([
      `${served.origin}${path} answered 404, not 200. Asking again every 0.005 s, for up to 10 s.`,
    ]);
    expect(served.asked.filter((asked) => asked === path)).toHaveLength(3);
    expect(
      served.asked.filter((asked) => asked === "/assets/index-1.js"),
    ).toHaveLength(1);
  });

  it("fails when a file still answers 404 at the time limit", async () => {
    const path = "/assets/saved-1.js";
    const served = await site({ ...GOOD_SITE, [path]: NOT_FOUND });
    const { problems, lines } = await check(served, { limitMs: 100 });
    expect(problems).toEqual([
      `${served.origin}${path} answered 404, not 200.`,
    ]);
    expect(lines).toHaveLength(1);
  });

  it("fails when a made-up name under /assets/ answers 200, and asks for no real file", async () => {
    const served = await site(GOOD_SITE, html(HOME));
    const { problems } = await check(served);
    expect(problems).toEqual([
      expect.stringMatching(
        /^http:\/\/127\.0\.0\.1:\d+\/assets\/no-such-file-[0-9a-f-]+\.js answered 200 for a file that does not exist, not 404\.$/,
      ),
    ]);
    expect(served.asked.filter((path) => path in GOOD_SITE)).toEqual([]);
  });

  it("asks the public name for the files the deployment's pages name", async () => {
    const deployment = await site(GOOD_SITE);
    const older = await site({ ...GOOD_SITE, "/": html(SAVED) });
    older.asked.length = 0;
    expect((await check(older, { deployment })).problems).toEqual([]);
    expect(older.asked).toContain("/assets/engine-1.js");
    expect(older.asked).not.toContain("/");
    expect(deployment.asked.sort()).toEqual(["/", "/saved"]);
  });

  it("fails on a page that is missing or names no files", async () => {
    const served = await site({
      ...GOOD_SITE,
      "/": html(page("")),
      "/saved": NOT_FOUND,
    });
    expect((await check(served)).problems.sort()).toEqual([
      `${served.origin}/ names no files.`,
      `${served.origin}/saved answered 404, not 200.`,
    ]);
  });

  it("fails, naming the address, when nothing answers", async () => {
    const served = await site(GOOD_SITE);
    const server = servers.pop();
    await new Promise((done) => server.close(done));
    expect((await check(served)).problems).toEqual([
      expect.stringMatching(
        /\/assets\/no-such-file-.* did not answer: .*ECONNREFUSED/,
      ),
    ]);
  });
});

describe("namedFilePaths", () => {
  it("reads the tags and the list of files loaded later, on the page's origin", () => {
    expect(namedFilePaths(HOME, "https://app.example/").sort()).toEqual([
      "/assets/engine-1.js",
      "/assets/index-1.css",
      "/assets/index-1.js",
      "/favicon.png",
    ]);
  });
});

describe("httpsOrigin", () => {
  it("gives the origin of an https URL", () => {
    expect(httpsOrigin("PUBLIC_URL", "https://app.example/saved")).toBe(
      "https://app.example",
    );
  });

  it("refuses an empty, missing or non-https URL, naming the variable", () => {
    expect(() => httpsOrigin("PUBLIC_URL", "")).toThrow(/PUBLIC_URL is not a/);
    expect(() => httpsOrigin("PUBLIC_URL", undefined)).toThrow(/not a URL/);
    expect(() => httpsOrigin("PUBLIC_URL", "http://app.example")).toThrow(
      /PUBLIC_URL is not https/,
    );
  });
});

const RECORDING_JOB = "deployed-addresses";
const DEPLOYING = [
  { file: "pages_deploy.yaml", deployJob: "deploy" },
  { file: "release.yaml", deployJob: "pages" },
].map((entry) => ({
  ...entry,
  document: workflowDocument(REPO_ROOT, `${WORKFLOW_DIR}/${entry.file}`),
}));

describe.each(DEPLOYING)(
  "the addresses $file records",
  ({ deployJob, document: { jobs } }) => {
    const job = jobs[RECORDING_JOB];

    it("are the deploy job's outputs, whenever the security.txt check runs", () => {
      const securityTxt = jobs["check-security-txt"];
      expect(job.needs).toBe(deployJob);
      expect(job.needs).toEqual(securityTxt.needs);
      expect(job.if).toBe(securityTxt.if);
      expect(job.steps[0].env).toEqual({
        DEPLOYED: `\${{ toJSON(needs.${deployJob}.outputs) }}`,
      });
      expect(Object.keys(jobs[deployJob].outputs)).toEqual(
        expect.arrayContaining(["siteUrl", "demoUrl", "demoOutcome"]),
      );
    });

    it("come from a job that runs no repository code and that no job waits on", () => {
      expect(job.permissions).toEqual({});
      expect(job.steps.map(({ uses }) => uses?.split("@")[0])).toEqual([
        undefined,
        "actions/upload-artifact",
      ]);
      const waiting = Object.keys(jobs).filter((id) =>
        [jobs[id].needs ?? []].flat().includes(RECORDING_JOB),
      );
      expect(waiting).toEqual([]);
    });
  },
);

describe("served_assets_check.yaml", () => {
  const { on, jobs } = workflowDocument(
    REPO_ROOT,
    `${WORKFLOW_DIR}/served_assets_check.yaml`,
  );
  const { addresses } = jobs;
  const check = jobs["check-served-assets"];
  const checks = check.steps.filter(
    ({ run }) => run === "node scripts/check-served-assets.mjs",
  );

  it("starts when a run of either deploying workflow ends", () => {
    expect(on.workflow_run).toEqual({
      workflows: DEPLOYING.map(({ document }) => document.name),
      types: ["completed"],
    });
  });

  it("reads the addresses of a push or a dispatch alone, whatever its result unless cancelled", () => {
    expect(addresses.if).toBe(
      "${{ (github.event.workflow_run.event == 'push' || github.event.workflow_run.event == 'workflow_dispatch') && github.event.workflow_run.conclusion != 'cancelled' }}",
    );
    expect([check.needs].flat()).toEqual(["addresses"]);
    expect(check.if).toBe("${{ needs.addresses.outputs.deployed != '' }}");
  });

  it("runs the deployed commit's script, holding read access to the repository alone", () => {
    expect(addresses.permissions).toEqual({ actions: "read" });
    expect(addresses.steps.every(({ uses }) => uses === undefined)).toBe(true);
    expect(check.permissions).toEqual({ contents: "read" });
    expect(check.environment).toBeUndefined();
    expect(check.steps[0].uses).toMatch(/^actions\/checkout@/);
    expect(check.steps[0].with).toEqual({
      ref: "${{ github.event.workflow_run.head_sha }}",
      "persist-credentials": false,
    });
  });

  it("checks the site at its public name", () => {
    expect(checks[0].if).toBeUndefined();
    expect(checks[0].env).toEqual({
      DEPLOYMENT_URL:
        "${{ fromJSON(needs.addresses.outputs.deployed).siteUrl }}",
      PUBLIC_URL:
        "${{ github.event.workflow_run.head_branch == 'staging' && 'https://staging.alcoveproject.org' || 'https://psi.alcoveproject.org' }}",
    });
  });

  it("checks the demo site where its deploy succeeded, whatever the site's check found", () => {
    expect(checks).toHaveLength(2);
    expect(checks[1].if).toBe(
      "${{ !cancelled() && fromJSON(needs.addresses.outputs.deployed).demoOutcome == 'success' }}",
    );
    expect(checks[1].env).toEqual({
      DEPLOYMENT_URL:
        "${{ fromJSON(needs.addresses.outputs.deployed).demoUrl }}",
      PUBLIC_URL: `\${{ github.event.workflow_run.head_branch == 'staging' && fromJSON(needs.addresses.outputs.deployed).demoUrl || '${DEMO_SITE_ORIGIN}' }}`,
    });
  });

  it("hides no failure", () => {
    for (const part of [addresses, check, ...addresses.steps, ...check.steps]) {
      expect(part["continue-on-error"]).toBeUndefined();
    }
  });
});

// The recording step's file, read back by the reading step with a gh and an
// unzip that stand for GitHub's artifact store. Whether GitHub starts the
// workflow, and serves the artifact to its token, only a deploy shows.
describe.skipIf(process.platform !== "linux")(
  "the addresses a deploy records and the check reads",
  () => {
    const directories = [];
    afterEach(() => {
      for (const directory of directories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
      }
    });
    const [record, upload] = DEPLOYING[0].document.jobs[RECORDING_JOB].steps;
    const read = workflowDocument(
      REPO_ROOT,
      `${WORKFLOW_DIR}/served_assets_check.yaml`,
    ).jobs.addresses.steps[0];
    const DEPLOYED = {
      siteUrl: "https://a1.app.example",
      demoUrl: "https://b2.demo.example",
      demoOutcome: "success",
    };

    /** The reading step's result for the artifacts a run holds, by name, each
     * the text of its one file; `failing` names the gh call that fails. */
    function readBack(artifacts, { failing = "none" } = {}) {
      const directory = mkdtempSync(join(tmpdir(), "deployed-addresses-"));
      directories.push(directory);
      const stub = (name, lines) => {
        writeFileSync(
          join(directory, name),
          ["#!/bin/sh", ...lines, ""].join("\n"),
        );
        chmodSync(join(directory, name), 0o755);
      };
      for (const [name, text] of Object.entries(artifacts)) {
        writeFileSync(join(directory, `artifact-${name}`), text);
      }
      stub("gh", [
        'case "$2" in',
        "  */actions/runs/7/artifacts*)",
        '    [ "$FAILING" != list ] || exit 1',
        '    name="${2##*name=}"',
        '    if [ -e "$RUNNER_TEMP/artifact-$name" ]; then echo "$name"; fi ;;',
        "  */actions/artifacts/*/zip)",
        '    [ "$FAILING" != download ] || exit 1',
        '    id="${2%/zip}"; cat "$RUNNER_TEMP/artifact-${id##*/}" ;;',
        "  *) exit 99 ;;",
        "esac",
      ]);
      stub("unzip", [
        '[ "$1 $3" = "-p deployed-addresses.json" ] || exit 99',
        'cat "$2"',
      ]);
      const output = join(directory, "output");
      writeFileSync(output, "");
      const result = spawnSync("bash", ["-c", read.run], {
        encoding: "utf8",
        env: {
          PATH: `${directory}:${process.env.PATH}`,
          GH_REPO: "org/app",
          DEPLOY_RUN_ID: "7",
          DEPLOY_RUN_ATTEMPT: "2",
          RUNNER_TEMP: directory,
          GITHUB_OUTPUT: output,
          FAILING: failing,
        },
      });
      return { ...result, output: readFileSync(output, "utf8") };
    }

    it("are the same", () => {
      const directory = mkdtempSync(join(tmpdir(), "recorded-addresses-"));
      directories.push(directory);
      const written = spawnSync("bash", ["-c", record.run], {
        cwd: directory,
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          DEPLOYED: JSON.stringify(DEPLOYED, null, 2),
        },
      });
      expect(written.status, written.stderr).toBe(0);
      expect(upload.with.name).toBe(
        "deployed-addresses-${{ github.run_attempt }}",
      );
      const text = readFileSync(join(directory, upload.with.path), "utf8");
      const result = readBack({ "deployed-addresses-2": text });
      expect(result.status, result.stderr).toBe(0);
      expect(result.output).toBe(`deployed=${JSON.stringify(DEPLOYED)}\n`);
    });

    it("are none, with a notice, when that attempt deployed nothing", () => {
      const result = readBack({
        "deployed-addresses-1": JSON.stringify(DEPLOYED),
      });
      expect(result.status, result.stderr).toBe(0);
      expect(result.output).toBe("");
      expect(result.stdout).toMatch(/^::notice::.* no files were checked\.$/m);
    });

    it.each([
      ["the list cannot be read", DEPLOYED, { failing: "list" }],
      ["the file cannot be downloaded", DEPLOYED, { failing: "download" }],
      ["the file is empty", undefined, {}],
    ])("fail the job when %s", (_, deployed, options) => {
      const text = deployed === undefined ? "" : JSON.stringify(deployed);
      const result = readBack({ "deployed-addresses-2": text }, options);
      expect(result.status).not.toBe(0);
      expect(result.output).toBe("");
    });
  },
);

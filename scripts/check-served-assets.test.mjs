import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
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
  deploymentOrigin,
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

describe("deploymentOrigin", () => {
  it.each([
    "https://0123abcd.alcove-link.pages.dev",
    "https://0123abcd.alcove-demo.pages.dev",
  ])("gives %s", (url) => expect(deploymentOrigin(url)).toBe(url));

  it.each([
    "http://0123abcd.alcove-link.pages.dev",
    "https://0123abcd.elsewhere.pages.dev",
    "https://0123abcd.alcove-link.pages.dev.elsewhere.example",
    "https://0123abcd.alcove-link.pages.dev:8443",
    "",
  ])("refuses %j", (url) => {
    expect(() => deploymentOrigin(url)).toThrow(/^DEPLOYMENT_URL is not/);
  });
});

const REPORT_WORKFLOW = `${WORKFLOW_DIR}/report_unstarted_site_check.yaml`;

/**
 * Runs a workflow step's shell with a stand-in `gh`, whose body is the shell
 * text `gh`. Gives the arguments of each call to it, and what the step wrote
 * to GITHUB_OUTPUT.
 */
function runStep({ run }, { gh, env }) {
  const directory = mkdtempSync(join(tmpdir(), "served-assets-step-"));
  const callsFile = join(directory, "calls");
  const outputFile = join(directory, "output");
  try {
    writeFileSync(
      join(directory, "gh"),
      `#!/bin/sh\nprintf '%s\\0' "$@" >>"$CALLS"\nprintf '\\036' >>"$CALLS"\n${gh}\n`,
    );
    chmodSync(join(directory, "gh"), 0o755);
    writeFileSync(outputFile, "");
    const { status, stdout } = spawnSync("bash", ["-ec", run], {
      encoding: "utf8",
      env: {
        PATH: `${directory}:${process.env.PATH}`,
        CALLS: callsFile,
        GITHUB_OUTPUT: outputFile,
        ...env,
      },
    });
    const calls = existsSync(callsFile)
      ? readFileSync(callsFile, "utf8")
          .split("\x1e")
          .slice(0, -1)
          .map((call) => call.split("\0").slice(0, -1))
      : [];
    return { status, stdout, calls, output: readFileSync(outputFile, "utf8") };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("served_assets_check.yaml", () => {
  const { on, concurrency, jobs, permissions } = workflowDocument(
    REPO_ROOT,
    `${WORKFLOW_DIR}/served_assets_check.yaml`,
  );
  const job = jobs["check-served-assets"];
  const checks = job.steps.filter(
    ({ run }) => run === "node scripts/check-served-assets.mjs",
  );

  it("runs the deployed commit's script, reading the repository alone", () => {
    expect(permissions).toEqual({ contents: "read" });
    expect(job.permissions).toBeUndefined();
    expect(job.steps[0].with).toEqual({
      ref: "${{ inputs.commit }}",
      "persist-credentials": false,
    });
    expect(JSON.stringify(job.steps.map(({ run }) => run))).not.toContain(
      "${{",
    );
  });

  it("checks the site, and the demo site where one was deployed, at the public names", () => {
    expect(checks.map((step) => [step.if, step.env])).toEqual([
      [
        undefined,
        {
          DEPLOYMENT_URL: "${{ inputs.site_url }}",
          PUBLIC_URL:
            "${{ github.ref_name == 'staging' && 'https://staging.alcoveproject.org' || 'https://psi.alcoveproject.org' }}",
        },
      ],
      [
        "${{ !cancelled() && inputs.demo_url != '' }}",
        {
          DEPLOYMENT_URL: "${{ inputs.demo_url }}",
          PUBLIC_URL: `\${{ github.ref_name == 'staging' && inputs.demo_url || '${DEMO_SITE_ORIGIN}' }}`,
        },
      ],
    ]);
  });

  it("replaces an older check of the same site alone, and hides no failure", () => {
    expect(concurrency).toEqual({
      group:
        "${{ github.workflow }}-${{ github.ref_name == 'staging' && 'staging' || 'production' }}",
      "cancel-in-progress": true,
    });
    for (const part of [job, ...job.steps]) {
      expect(part["continue-on-error"]).toBeUndefined();
    }
  });

  describe.each([
    {
      workflow: "pages_deploy.yaml",
      deployJob: "deploy",
      productionRef: "main",
    },
    { workflow: "release.yaml", deployJob: "pages", productionRef: "v1.2.3" },
  ])("started by $workflow", ({ workflow, deployJob, productionRef }) => {
    const deploying = workflowDocument(
      REPO_ROOT,
      `${WORKFLOW_DIR}/${workflow}`,
    ).jobs;
    const start = deploying["start-served-assets-check"];
    const outputs = `needs.${deployJob}.outputs`;

    it("wherever the site was uploaded, from a job that runs no repository code", () => {
      expect(start.needs).toBe(deployJob);
      expect(start.if).toBe(`\${{ !cancelled() && ${outputs}.siteUrl != '' }}`);
      expect(start.permissions).toEqual({ actions: "write" });
      expect(start.steps).toHaveLength(1);
      expect(start.steps[0].env).toMatchObject({
        SITE_URL: `\${{ ${outputs}.siteUrl }}`,
        DEMO_URL: `\${{ ${outputs}.demoOutcome == 'success' && ${outputs}.demoUrl || '' }}`,
      });
      const waiting = Object.keys(deploying).filter((id) =>
        [deploying[id].needs].flat().includes("start-served-assets-check"),
      );
      expect(waiting).toEqual(["report-unstarted-check"]);
    });

    it("and reports a refused start from a job that holds issues: write alone", () => {
      expect(start.outputs).toEqual({
        report: `\${{ steps.${start.steps[0].id}.outputs.report }}`,
      });
      expect(deploying["report-unstarted-check"]).toEqual({
        name: "Report that the check did not start",
        needs: "start-served-assets-check",
        if: "${{ !cancelled() && needs.start-served-assets-check.outputs.report == 'true' }}",
        permissions: { issues: "write" },
        uses: `./${REPORT_WORKFLOW}`,
      });
    });

    // A stand-in gh. Whether GitHub starts the run for this token, only a
    // deploy shows.
    const run = (refName, exitCode) =>
      runStep(start.steps[0], {
        gh: `exit ${exitCode}`,
        env: {
          GITHUB_REF_NAME: refName,
          GITHUB_SHA: "c0",
          SITE_URL: "https://a.example",
          DEMO_URL: "",
        },
      });

    it("with the commit and the addresses, as the inputs it declares", () => {
      const { status, calls, output } = run(productionRef, 0);
      expect(status).toBe(0);
      expect(calls).toHaveLength(1);
      const [args] = calls;
      expect(args.slice(0, 5)).toEqual([
        "workflow",
        "run",
        "served_assets_check.yaml",
        "--ref",
        productionRef,
      ]);
      const inputs = args.slice(5).filter((arg) => arg !== "-f");
      expect(inputs).toEqual([
        "commit=c0",
        "site_url=https://a.example",
        "demo_url=",
      ]);
      expect(inputs.map((input) => input.split("=")[0])).toEqual(
        Object.keys(on.workflow_dispatch.inputs),
      );
      expect(output).toBe("");
    });

    it("or, when GitHub refuses, leaves a warning and a passing job, and asks for a report in production alone", () => {
      for (const [refName, output] of [
        [productionRef, "report=true\n"],
        ["staging", ""],
      ]) {
        const refused = run(refName, 1);
        expect(refused.status).toBe(0);
        expect(refused.stdout).toMatch(/^::warning::.* were not checked\. /m);
        expect(refused.output).toBe(output);
      }
    });
  });
});

describe("report_unstarted_site_check.yaml", () => {
  const { on, jobs, permissions } = workflowDocument(
    REPO_ROOT,
    REPORT_WORKFLOW,
  );
  const [step] = jobs.report.steps;
  const TITLE = "The check of the deployed web app did not start";

  // A stand-in gh that applies the step's own --jq filter to the open issues,
  // and fails the one command named by `failing`.
  const report = ({ open = [], failing = "none" } = {}) =>
    runStep(step, {
      gh: [
        `[ "$2" = ${failing} ] && exit 1`,
        '[ "$2" = list ] || exit 0',
        'for filter in "$@"; do :; done',
        `printf '%s' "$OPEN_ISSUES" | jq -r "$filter"`,
      ].join("\n"),
      env: {
        OPEN_ISSUES: JSON.stringify(open),
        GITHUB_REF_NAME: "v1.2.3",
        GITHUB_SHA: "c0",
        RUN_URL: "https://example.test/run/1",
      },
    });

  it("runs from a deploy alone, in one job that holds issues: write and no repository code", () => {
    expect(Object.keys(on)).toEqual(["workflow_call"]);
    expect(permissions).toEqual({});
    expect(Object.keys(jobs)).toEqual(["report"]);
    expect(jobs.report.permissions).toEqual({ issues: "write" });
    expect(jobs.report.steps.map(({ uses }) => uses)).toEqual([undefined]);
    expect(step.run).not.toContain("${{");
  });

  it("opens an issue that names the commit and the run, and says what to do", () => {
    const { status, calls } = report({
      open: [{ number: 6, title: `${TITLE}, or so` }],
    });
    expect(status).toBe(0);
    expect(calls).toHaveLength(2);
    const [list, create] = calls;
    expect(list.slice(0, 8)).toEqual([
      "issue",
      "list",
      "--state",
      "open",
      "--author",
      "app/github-actions",
      "--search",
      `"${TITLE}" in:title`,
    ]);
    expect(create.slice(0, 5)).toEqual([
      "issue",
      "create",
      "--title",
      TITLE,
      "--body",
    ]);
    const body = create[5];
    expect(body).toContain("\n- Deployed commit: c0, from v1.2.3\n");
    expect(body).toContain("https://example.test/run/1");
    expect(body).toContain("infra/hosted/README.md");
    for (const workflow of ["pages_deploy.yaml", "release.yaml"]) {
      const { name } = workflowDocument(
        REPO_ROOT,
        `${WORKFLOW_DIR}/${workflow}`,
      ).jobs["start-served-assets-check"];
      expect(body).toContain(`re-run its job "${name}"`);
    }
  });

  it("comments on the open issue of the same title", () => {
    const { status, calls } = report({ open: [{ number: 7, title: TITLE }] });
    expect(status).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[1].slice(0, 4)).toEqual(["issue", "comment", "7", "--body"]);
    expect(calls[1][4]).toContain("https://example.test/run/1");
  });

  it("passes with a warning when the issue cannot be written", () => {
    const open = [{ number: 7, title: TITLE }];
    for (const [failing, issues, commands] of [
      ["list", [], ["list"]],
      ["create", [], ["list", "create"]],
      ["comment", open, ["list", "comment"]],
    ]) {
      const { status, stdout, calls } = report({ open: issues, failing });
      expect(status).toBe(0);
      expect(calls.map(([, command]) => command)).toEqual(commands);
      expect(stdout).toMatch(/^::warning::.* could not be written\. /m);
    }
    expect(step["continue-on-error"]).toBe(true);
    expect(step["timeout-minutes"]).toBeLessThan(
      jobs.report["timeout-minutes"],
    );
  });
});

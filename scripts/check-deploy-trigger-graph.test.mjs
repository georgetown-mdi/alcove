import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  BUILD_COMMAND,
  DEPLOY_ACTION,
  DEPLOY_WORKFLOW,
  INFRA_ENVIRONMENTS,
  INFRA_JOB,
  INFRA_WORKFLOW,
  RECORDER_MODULE,
  RECORD_ENV,
  RELEASE_ENVIRONMENT,
  RELEASE_JOB,
  RELEASE_WORKFLOW,
  REQUIRED_GRAPH_ROOTS,
  SITE_DEPLOY_WORKFLOW,
  SITE_PUBLISH_WORKFLOW,
  classifyGraph,
  collectGraph,
  compileFilter,
  DEPLOY_TOOL_PATTERNS,
  deployCredentialFindings,
  isDeployToolCheckout,
  moduleIdToPath,
  parsedWorkflows,
  readTriggerPaths,
  toRepoPath,
  trackedFiles,
  unreachedRoots,
} from "./check-deploy-trigger-graph.mjs";
import { BUILD_OUTPUT } from "./lib/hostedBuild.mjs";
import {
  PATH_SCOPE_ACTION,
  parseWorkflow,
  pathScope,
  readWorkflows,
  usesNodes,
  workflowDocument,
} from "./lib/workflows.mjs";
import { readFileSync } from "node:fs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const readRepo = (path) => readFileSync(resolve(repoRoot, path), "utf8");
const GATE_WORKFLOW = ".github/workflows/web_build_and_test.yaml";
// The staging and the production upload of the hosted app.
const APP_DEPLOY_WORKFLOWS = [DEPLOY_WORKFLOW, RELEASE_WORKFLOW];
// The release's uploads also wait on its comparison with main
// (release-upload-order.test.mjs).
const UPLOAD_CONDITIONS = {
  [RELEASE_WORKFLOW]: "steps.compare-main.outputs.upload == 'true'",
};
const DEMO_CONDITION = "vars.CLOUDFLARE_DEMO_PAGES_PROJECT != ''";
const gateScope = () =>
  pathScope(workflowDocument(repoRoot, GATE_WORKFLOW), GATE_WORKFLOW);

const scratchDirs = [];
function scratchRepo() {
  const root = mkdtempSync(join(tmpdir(), "deploy-graph-test-"));
  scratchDirs.push(root);
  return root;
}
function writeFile(root, path, contents) {
  const absolute = join(root, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, contents);
  return absolute;
}

afterEach(() => {
  while (scratchDirs.length > 0) {
    rmSync(scratchDirs.pop(), { recursive: true, force: true });
  }
});

describe("reading the deploy trigger", () => {
  // Reads the real workflow, so dropping the push path filter -- or restructuring
  // the trigger out from under the check -- fails here rather than at the next
  // build-driven run.
  it("reads the push path filter out of the real deploy workflow", () => {
    const paths = readTriggerPaths(workflowDocument(repoRoot, DEPLOY_WORKFLOW));
    expect(paths.length).toBeGreaterThan(0);
    expect(paths).toEqual(
      workflowDocument(repoRoot, DEPLOY_WORKFLOW).on.push.paths,
    );
  });

  it("throws when the push trigger has no paths list", () => {
    expect(() =>
      readTriggerPaths(
        parseWorkflow("fixture.yaml", "on:\n  push:\n    branches: [main]\n"),
      ),
    ).toThrow(/declares no on.push.paths/);
  });
});

describe("compiling a path filter", () => {
  // The fail-closed half of the check: every pattern in the shipped filter is a
  // shape the matcher reads, so a pattern added in a shape it cannot model stops
  // the change instead of silently mismatching.
  it("compiles every pattern the real deploy workflow declares", () => {
    const filter = compileFilter(
      readTriggerPaths(workflowDocument(repoRoot, DEPLOY_WORKFLOW)),
    );
    expect(filter.patterns.length).toBeGreaterThan(0);
  });

  it("matches a literal pattern only as a whole path", () => {
    const filter = compileFilter(["package-lock.json"]);
    expect(filter.matches("package-lock.json")).toBe(true);
    expect(filter.matches("apps/web/package-lock.json")).toBe(false);
    expect(filter.matches("package-lock.jsonc")).toBe(false);
  });

  it("matches a trailing /** against paths under the prefix", () => {
    const filter = compileFilter(["apps/web/src/**"]);
    expect(filter.matches("apps/web/src/main.tsx")).toBe(true);
    expect(filter.matches("apps/web/src/psi/deep/nested.ts")).toBe(true);
    expect(filter.matches("apps/web/src")).toBe(false);
    // The prefix is a path segment, not a string prefix.
    expect(filter.matches("apps/web/srcs/main.tsx")).toBe(false);
  });

  it("excludes an extension under a prefix a negated /**/*.ext pattern names", () => {
    const filter = compileFilter(["apps/web/**", "!apps/web/**/*.md"]);
    expect(filter.matches("apps/web/README.md")).toBe(false);
    expect(filter.matches("apps/web/hosted/docs/README.md")).toBe(false);
    expect(filter.matches("apps/web/src/main.tsx")).toBe(true);
    // Unmatched by the earlier positive pattern in the first place.
    expect(filter.matches("packages/exchange/README.md")).toBe(false);
  });

  // The path-scope action gates with git pathspecs, where an exclusion wins
  // wherever it sits; compileFilter applies GitHub's last-match-wins order. The
  // two agree on a list only while no include follows an exclusion.
  const scopedWorkflows = readWorkflows(repoRoot)
    .map(({ path, source }) => ({
      path,
      document: parseWorkflow(path, source),
    }))
    .filter(({ document }) =>
      usesNodes(document).some((node) => node.uses === PATH_SCOPE_ACTION),
    )
    .map(({ path, document }) => [path, pathScope(document, path)]);

  it("finds the workflows that call the path-scope action", () => {
    expect(scopedWorkflows.map(([path]) => path)).toContain(
      ".github/workflows/web_build_and_test.yaml",
    );
  });

  it.each(scopedWorkflows)(
    "lists no include after an exclusion in %s's path scope",
    (path, patterns) => {
      const firstExclusion = patterns.findIndex((p) => p.startsWith("!"));
      const lateIncludes =
        firstExclusion === -1
          ? []
          : patterns.slice(firstExclusion).filter((p) => !p.startsWith("!"));
      expect(
        lateIncludes,
        `${path} lists ${lateIncludes.join(", ")} after a "!" exclusion. The path-scope action matches with git pathspecs, where an exclusion removes its matches wherever it is listed, while compileFilter lets a later include re-add them, so the deploy-trigger check would judge a scope the gate does not apply. Move every "!" line after the includes.`,
      ).toEqual([]);
    },
  );

  it("compiles every pattern web_build_and_test.yaml's path scope declares", () => {
    const filter = compileFilter(gateScope());
    expect(filter.patterns.length).toBeGreaterThan(0);
  });

  it("keeps a * within its segment, in an include and in an exclusion", () => {
    const filter = compileFilter([
      "packages/*/src/**",
      "packages/*/tsconfig*.json",
      "!packages/peerjs-broker/src/**",
      "packages/peerjs-broker/src/diagnostics.ts",
    ]);
    expect(filter.matches("packages/exchange/src/deep/a.ts")).toBe(true);
    expect(filter.matches("packages/exchange/tsconfig.json")).toBe(true);
    expect(filter.matches("packages/exchange/tsconfig.build.json")).toBe(true);
    expect(filter.matches("packages/exchange/test/src/a.ts")).toBe(false);
    expect(filter.matches("packages/exchange/nested/tsconfig.json")).toBe(
      false,
    );
    expect(filter.matches("packages/peerjs-broker/src/server.ts")).toBe(false);
    expect(filter.matches("packages/peerjs-broker/src/diagnostics.ts")).toBe(
      true,
    );
  });

  it.each([
    "**",
    "apps/**/src",
    "apps/web/**.ts",
    "apps/web/?.ts",
    "apps/web/**/*.md",
    "!!apps/web/test",
  ])("throws on the unsupported pattern %s", (pattern) => {
    expect(() => compileFilter([pattern])).toThrow(
      /glob shape .* does not read/,
    );
  });
});

describe("holding the markdown negation against what the gate reads", () => {
  // web_build_and_test.yaml's path scope negates markdown under each
  // positive prefix on the claim that no suite this gate runs reads one as a
  // fixture or input. This is that claim as a check: no tracked non-markdown
  // file under a tree the gate builds or tests may name a negated markdown
  // path, so a PR adding such a read and editing only the markdown file could
  // no longer skip the gate silently.
  const gateFilterPaths = gateScope();

  const negatedMarkdownPrefixes = gateFilterPaths
    .map((pattern) => /^!(.+)\/\*\*\/\*\.md$/.exec(pattern)?.[1])
    .filter((prefix) => prefix !== undefined);

  // A whole-tree exclusion: the gate neither builds nor tests what is under it.
  const excludedPrefixes = gateFilterPaths
    .map((pattern) => /^!(.+)\/\*\*$/.exec(pattern)?.[1])
    .filter((prefix) => prefix !== undefined);

  // The cross-runtime and browser legs (matrix.build-cli in
  // web_build_and_test.yaml) build apps/cli even though the filter carries no
  // apps/cli entry of its own.
  const builtPrefixes = [
    ...gateFilterPaths
      .filter((pattern) => !pattern.startsWith("!") && pattern.endsWith("/**"))
      .map((pattern) => pattern.slice(0, -"/**".length)),
    "apps/cli",
  ];

  it("declares at least one negated markdown prefix", () => {
    expect(negatedMarkdownPrefixes.length).toBeGreaterThan(0);
  });

  it("is read by no tracked non-markdown source under a tree the gate builds or tests", () => {
    const tracked = trackedFiles(repoRoot);
    const markdownPaths = negatedMarkdownPrefixes.flatMap((prefix) =>
      [...tracked].filter(
        (file) =>
          file.startsWith(`${prefix}/`) &&
          file.endsWith(".md") &&
          !excludedPrefixes.some((excluded) => file.startsWith(`${excluded}/`)),
      ),
    );
    expect(markdownPaths.length).toBeGreaterThan(0);

    // git grep over the tracked tree, not a per-file read: a directory-scoped
    // pathspec plus a fixed-string search across every negated markdown path in
    // one process is what keeps this under a second.
    const pathspecs = [
      ...builtPrefixes.map((prefix) => `${prefix}/**`),
      ...excludedPrefixes.map((prefix) => `:(exclude)${prefix}/**`),
      ":!*.md",
    ];
    let offenders = [];
    try {
      const output = execFileSync(
        "git",
        [
          "grep",
          "-n",
          "-F",
          ...markdownPaths.flatMap((path) => ["-e", path]),
          "--",
          ...pathspecs,
        ],
        { cwd: repoRoot, encoding: "utf8" },
      );
      offenders = output.split("\n").filter(Boolean);
    } catch (error) {
      // git grep exits 1 for "no match", which is the passing case here.
      if (error.status !== 1) throw error;
    }
    expect(offenders).toEqual([]);
  });
});

describe("normalizing what a build reports", () => {
  it("strips a query suffix from a module id", () => {
    expect(moduleIdToPath("/repo/apps/web/src/a.worker.ts?worker")).toBe(
      "/repo/apps/web/src/a.worker.ts",
    );
  });

  it.each(["\0virtual:routes", "vite/preload-helper", ""])(
    "reports no file for the module id %j",
    (id) => {
      expect(moduleIdToPath(id)).toBeNull();
    },
  );

  it("keeps a path inside the repository and drops the rest", () => {
    expect(toRepoPath("/repo/apps/web/src/a.ts", "/repo")).toBe(
      "apps/web/src/a.ts",
    );
    expect(toRepoPath("/repo/node_modules/dep/index.js", "/repo")).toBeNull();
    expect(
      toRepoPath("/repo/apps/web/node_modules/dep/index.js", "/repo"),
    ).toBeNull();
    expect(toRepoPath("/elsewhere/a.ts", "/repo")).toBeNull();
  });
});

describe("collecting the graph from a build", () => {
  // Drives collection over a prepared tree with the build injected.
  function prepare(root) {
    writeFile(root, "apps/web/src/a.worker.ts", "");
    writeFile(root, "apps/web/src/main.ts", "");
    writeFile(root, "node_modules/dep/index.js", "");
    writeFile(root, `${BUILD_OUTPUT}/index.html`, "");
  }

  it("keeps the recorded module ids that name repository files", () => {
    const root = scratchRepo();
    prepare(root);
    const graph = collectGraph(root, {
      build: (_root, recordPath) =>
        writeFileSync(
          recordPath,
          JSON.stringify([
            join(root, "apps/web/src/a.worker.ts?worker"),
            join(root, "apps/web/src/main.ts"),
            join(root, "apps/web/src/gone.ts"),
            join(root, "node_modules/dep/index.js"),
            "\0virtual:entry",
          ]),
        ),
    });
    expect(graph).toEqual(["apps/web/src/a.worker.ts", "apps/web/src/main.ts"]);
  });

  it("throws when the build records no module ids", () => {
    const root = scratchRepo();
    prepare(root);
    expect(() => collectGraph(root, { build: () => {} })).toThrow(
      new RegExp(RECORD_ENV),
    );
  });

  it("throws when the build leaves no output directory", () => {
    const root = scratchRepo();
    expect(() =>
      collectGraph(root, {
        build: (_root, recordPath) => writeFileSync(recordPath, "[]"),
      }),
    ).toThrow(new RegExp(BUILD_OUTPUT.replaceAll(".", "\\.")));
  });
});

describe("holding the graph against the filter", () => {
  const filter = compileFilter([
    "apps/web/src/**",
    "packages/peerjs-broker/src/contrib/**",
    "packages/exchange/src/**",
  ]);
  const tracked = new Set([
    "apps/web/src/peerServer.ts",
    "apps/web/src/routes/index.tsx",
    "packages/peerjs-broker/src/contrib/index.ts",
    "packages/peerjs-broker/src/standalone.ts",
    "packages/csv/src/file.ts",
  ]);

  it("passes a graph the filter covers", () => {
    expect(
      classifyGraph({
        graph: [
          "apps/web/src/peerServer.ts",
          "packages/peerjs-broker/src/contrib/index.ts",
        ],
        filter,
        tracked,
      }),
    ).toEqual({ uncovered: [], undeclared: [], productGaps: [] });
  });

  // The assumption the deploy filter's broker entry rests on: the local `npm start`
  // entry beside src/contrib is in no deployed import graph. If it ever enters
  // one, edits to it stop triggering a deploy.
  it("reports a tracked source the filter does not match", () => {
    const { uncovered } = classifyGraph({
      graph: [
        "packages/peerjs-broker/src/contrib/index.ts",
        "packages/peerjs-broker/src/standalone.ts",
      ],
      filter,
      tracked,
    });
    expect(uncovered).toEqual(["packages/peerjs-broker/src/standalone.ts"]);
  });

  it("accepts a declared build product in place of its sources", () => {
    expect(
      classifyGraph({
        graph: ["apps/web/.tanstack/hosted/routeTree.gen.ts"],
        filter,
        tracked,
      }),
    ).toEqual({ uncovered: [], undeclared: [], productGaps: [] });
  });

  // A build product stands in for the tree it is built from, so the filter
  // losing that tree is caught even though its sources never appear in a graph.
  it("reports a build product whose source tree the filter dropped", () => {
    const { productGaps } = classifyGraph({
      graph: ["apps/web/.tanstack/hosted/routeTree.gen.ts"],
      filter: compileFilter(["packages/exchange/src/**"]),
      tracked,
    });
    expect(productGaps).toHaveLength(1);
    expect(productGaps[0].missed.length).toBeGreaterThan(0);
  });

  it("reports an untracked graph entry under no declared build product", () => {
    const { undeclared } = classifyGraph({
      graph: ["apps/web/.generated/routes.ts"],
      filter,
      tracked,
    });
    expect(undeclared).toEqual(["apps/web/.generated/routes.ts"]);
  });
});

describe("proving the recorder ran in every bundle", () => {
  it("reports every required root the graph does not reach", () => {
    expect(unreachedRoots(["apps/web/src/a.ts"]).map((r) => r.prefix)).toEqual([
      "apps/web/src/routes/",
      "apps/web/src/psi/workers/psiCrypto.worker.ts",
    ]);
  });

  it("names roots holding a tracked file", () => {
    const tracked = [...trackedFiles(repoRoot)];
    for (const root of REQUIRED_GRAPH_ROOTS) {
      expect(
        tracked.some((file) => file.startsWith(root.prefix)),
        root.prefix,
      ).toBe(true);
    }
  });

  it("reports none when every root is reached", () => {
    expect(
      unreachedRoots(REQUIRED_GRAPH_ROOTS.map((r) => `${r.prefix}file.ts`)),
    ).toEqual([]);
  });
});

describe("wiring", () => {
  // A text scan, not a build: it asserts the two ends of the recorder handshake
  // name the same variable, which is the drift that would leave the record empty.
  it("names the record variable in the module the recorder lives in", () => {
    expect(readRepo(RECORDER_MODULE)).toContain(`"${RECORD_ENV}"`);
  });

  // The Pages deploy job holds the Cloudflare token, so it runs after the web
  // suite, builds nothing and checks out the deploy tool's lockfile alone: it
  // uploads the site the gate built and tested, which is the build this check
  // reads, taking it by the id the gate's package job reported.
  it.each(APP_DEPLOY_WORKFLOWS)(
    "%s uploads to Pages the site the gate built, from a job that checks out only the deploy tool",
    (deployWorkflow) => {
      const workflow = workflowDocument(repoRoot, deployWorkflow);
      const jobs = Object.entries(workflow.jobs);
      const deployers = jobs.filter(([, job]) =>
        (job.steps ?? []).some((step) =>
          (step.uses ?? "").startsWith("cloudflare/wrangler-action@"),
        ),
      );
      expect(deployers).toHaveLength(1);
      const [, deploy] = deployers[0];
      const gate = jobs.find(
        ([, job]) => job.uses === `./${GATE_WORKFLOW}`,
      )?.[0];
      expect(gate).toBeDefined();
      expect([deploy.needs].flat()).toContain(gate);
      expect(
        jobs.filter(([, job]) =>
          (job.steps ?? []).some((step) =>
            (step.run ?? "").includes(BUILD_COMMAND),
          ),
        ),
      ).toEqual([]);
      const checkouts = deploy.steps.filter((step) =>
        (step.uses ?? "").startsWith("actions/checkout@"),
      );
      expect(checkouts).toHaveLength(1);
      expect(isDeployToolCheckout(checkouts[0])).toBe(true);
      const download = deploy.steps.find((step) =>
        (step.uses ?? "").startsWith("actions/download-artifact@"),
      );
      expect(download.with.name).toBeUndefined();
      expect(download.with["artifact-ids"]).toBe(
        `\${{ needs.${gate}.outputs.artifactId }}`,
      );

      const gateWorkflow = workflowDocument(repoRoot, GATE_WORKFLOW);
      const output =
        gateWorkflow.on.workflow_call.outputs.artifactId.value.match(
          /^\$\{\{\s*jobs\.([\w-]+)\.outputs\.artifactId\s*\}\}$/,
        );
      expect(output).not.toBeNull();
      const packager = gateWorkflow.jobs[output[1]];
      const upload = packager.steps.find((step) =>
        (step.uses ?? "").startsWith("actions/upload-artifact@"),
      );
      expect(upload.with.path.split("\n")[0]).toBe(BUILD_OUTPUT);
      expect(
        packager.steps.some((step) => (step.run ?? "").includes(BUILD_COMMAND)),
      ).toBe(true);
    },
  );

  // The demo upload follows the site's own upload in the one deploy job, so a
  // failed demo upload leaves the site deployed, and the packaging job rebuilds
  // BUILD_OUTPUT for the demo only after uploading the site from it.
  it.each(APP_DEPLOY_WORKFLOWS)(
    "%s uploads the demo site's build after the site, built with the default relay on",
    (deployWorkflow) => {
      const workflow = workflowDocument(repoRoot, deployWorkflow);
      const jobs = Object.entries(workflow.jobs);
      const gate = jobs.find(
        ([, job]) => job.uses === `./${GATE_WORKFLOW}`,
      )?.[0];
      const [, deploy] = jobs.find(([, job]) =>
        (job.steps ?? []).some((step) =>
          (step.uses ?? "").startsWith(DEPLOY_ACTION),
        ),
      );
      const usesStep = (prefix) => (step) =>
        (step.uses ?? "").startsWith(prefix);
      const [siteUpload, demoUpload, ...extraUploads] = deploy.steps.filter(
        usesStep(DEPLOY_ACTION),
      );
      const [siteDownload, demoDownload, ...extraDownloads] =
        deploy.steps.filter(usesStep("actions/download-artifact@"));
      expect(extraUploads).toEqual([]);
      expect(extraDownloads).toEqual([]);
      const uploadCondition = UPLOAD_CONDITIONS[deployWorkflow];
      expect(siteUpload.if).toBe(uploadCondition);
      expect(siteUpload.with.command).toContain(
        `pages deploy ${siteDownload.with.path} --project-name=\${{ vars.CLOUDFLARE_PAGES_PROJECT }} `,
      );
      expect(demoDownload.with["artifact-ids"]).toBe(
        `\${{ needs.${gate}.outputs.demoArtifactId }}`,
      );
      expect(demoUpload.with.command).toContain(
        `pages deploy ${demoDownload.with.path} --project-name=\${{ vars.CLOUDFLARE_DEMO_PAGES_PROJECT }} `,
      );
      for (const step of [demoDownload, demoUpload]) {
        expect(step.if).toBe(
          uploadCondition === undefined
            ? DEMO_CONDITION
            : `${uploadCondition} && ${DEMO_CONDITION}`,
        );
      }
      const order = (step) => deploy.steps.indexOf(step);
      expect(order(siteUpload)).toBeLessThan(order(demoDownload));
      expect(order(demoDownload)).toBeLessThan(order(demoUpload));

      const gateWorkflow = workflowDocument(repoRoot, GATE_WORKFLOW);
      const output =
        gateWorkflow.on.workflow_call.outputs.demoArtifactId.value.match(
          /^\$\{\{\s*jobs\.([\w-]+)\.outputs\.demoArtifactId\s*\}\}$/,
        );
      expect(output).not.toBeNull();
      const packager = gateWorkflow.jobs[output[1]];
      const [siteBuild, demoBuild, ...extraBuilds] = packager.steps.filter(
        (step) => (step.run ?? "").includes(BUILD_COMMAND),
      );
      const [siteArtifact, demoArtifact, ...extraArtifacts] =
        packager.steps.filter(usesStep("actions/upload-artifact@"));
      expect(extraBuilds).toEqual([]);
      expect(extraArtifacts).toEqual([]);
      expect(demoArtifact.with.path.split("\n")[0]).toBe(BUILD_OUTPUT);
      expect(demoArtifact.with.name).toBe("${{env.DEMO_ARTIFACT_NAME}}");
      expect(Object.keys(demoBuild.env).sort()).toEqual([
        "VITE_DEFAULT_RELAY_MODE",
        "VITE_DEFAULT_RELAY_REGISTRAR_URL",
        "VITE_DEFAULT_RELAY_STUN_URL",
        "VITE_DEFAULT_RELAY_TURN_URL",
        "VITE_DEFAULT_RELAY_WEBSOCKET_URL",
        "VITE_SIGNALING_SERVER_URL",
      ]);
      // The demo site turns the default relay on; the site leaves the mode
      // unset, so it offers the relay switched off.
      expect(demoBuild.env.VITE_DEFAULT_RELAY_MODE).toBe("on");
      expect(siteBuild.env).not.toHaveProperty("VITE_DEFAULT_RELAY_MODE");
      for (const name of Object.keys(demoBuild.env)) {
        if (name === "VITE_DEFAULT_RELAY_MODE") continue;
        expect(demoBuild.env[name], name).toBe(siteBuild.env[name]);
      }
      const built = (step) => packager.steps.indexOf(step);
      expect(built(siteBuild)).toBeLessThan(built(siteArtifact));
      expect(built(siteArtifact)).toBeLessThan(built(demoBuild));
      expect(built(demoBuild)).toBeLessThan(built(demoArtifact));
    },
  );

  // The check reads the deploy filter, so a pull request editing only that file
  // has to reach the workflow that runs the check.
  it("triggers that workflow on a change to the deploy filter itself", () => {
    const filter = compileFilter(gateScope());
    expect(filter.matches(DEPLOY_WORKFLOW)).toBe(true);
  });
});

describe("the deploy-credential rule", () => {
  const uploadJob = (overrides = {}) => ({
    "runs-on": "ubuntu-latest",
    environment: "Production",
    steps: [
      { uses: "actions/download-artifact@v8" },
      {
        uses: `${DEPLOY_ACTION}abc`,
        with: { apiToken: "${{ secrets.CLOUDFLARE_API_TOKEN }}" },
      },
    ],
    ...overrides,
  });
  const deployWorkflow = (job = uploadJob()) => ({
    path: DEPLOY_WORKFLOW,
    document: { jobs: { gate: { uses: "./gate.yaml" }, deploy: job } },
  });
  const releaseWorkflow = () => ({
    path: RELEASE_WORKFLOW,
    document: {
      jobs: {
        publish: { steps: [{ run: "cosign sign" }] },
        web: { uses: "./gate.yaml" },
        pages: uploadJob({ needs: ["web", "publish"] }),
      },
    },
  });
  const siteWorkflow = () => ({
    path: SITE_DEPLOY_WORKFLOW,
    document: { jobs: { build: { steps: [] }, deploy: uploadJob() } },
  });
  const publishWorkflow = () => ({
    path: SITE_PUBLISH_WORKFLOW,
    document: {
      jobs: {
        build: { steps: [] },
        deploy: uploadJob({ needs: "build" }),
        tag: {
          needs: ["build", "deploy"],
          permissions: { contents: "write" },
          steps: [{ run: "gh api --method PATCH", env: { GH_TOKEN: "x" } }],
        },
      },
    },
  });
  // The four deploy workflows, the staging upload job given as `job`.
  const deployWorkflows = (job = uploadJob()) => [
    deployWorkflow(job),
    releaseWorkflow(),
    siteWorkflow(),
    publishWorkflow(),
  ];
  const other = (jobs, extra = {}) => ({
    path: ".github/workflows/other.yaml",
    document: { jobs, ...extra },
  });

  it("holds on the real tree", () => {
    expect(deployCredentialFindings(parsedWorkflows(repoRoot))).toEqual([]);
  });

  it("passes one credential-free upload job in each deploy workflow", () => {
    expect(deployCredentialFindings(deployWorkflows())).toEqual([]);
  });

  it("refuses a deploy workflow with no upload job", () => {
    const findings = deployCredentialFindings([deployWorkflow()]).join("\n");
    expect(findings).toMatch(/Exactly one job in .*site_deploy\.yaml.*found 0/);
    expect(findings).toMatch(
      /Exactly one job in .*site_publish\.yaml.*found 0/,
    );
    expect(findings).toMatch(/Exactly one job in .*release\.yaml.*found 0/);
  });

  it("refuses a second upload job in a deploy workflow", () => {
    const release = releaseWorkflow();
    release.document.jobs.second = uploadJob();
    expect(
      deployCredentialFindings([
        deployWorkflow(),
        release,
        siteWorkflow(),
        publishWorkflow(),
      ]).join("\n"),
    ).toMatch(/Exactly one job in .*release\.yaml.*found 2/);
  });

  it("refuses a publish tag job that also uploads", () => {
    const publish = publishWorkflow();
    publish.document.jobs.tag.environment = "Production";
    const findings = deployCredentialFindings([
      deployWorkflow(),
      releaseWorkflow(),
      siteWorkflow(),
      publish,
    ]).join("\n");
    expect(findings).toMatch(
      /Exactly one job in .*site_publish\.yaml.*found 2/,
    );
  });

  it.each([
    ["the upload action", { steps: [{ uses: `${DEPLOY_ACTION}abc` }] }],
    [
      "a Cloudflare secret",
      { steps: [{ run: "echo", env: { T: "${{ secrets.CLOUDFLARE_X }}" } }] },
    ],
    ["a GitHub environment", { environment: "Staging", steps: [] }],
  ])("refuses a job outside the deploy workflows holding %s", (_label, job) => {
    const findings = deployCredentialFindings([
      ...deployWorkflows(),
      other({ leak: job }),
    ]);
    expect(findings).toContainEqual(
      expect.stringMatching(/^No job outside .*other\.yaml job leak\.$/),
    );
    expect(findings.join("\n")).not.toMatch(/Exactly one job/);
  });

  it("refuses an upload job outside the deploy workflows", () => {
    const findings = deployCredentialFindings([other({ deploy: uploadJob() })]);
    expect(findings.join("\n")).toMatch(
      /No job outside.*other\.yaml job deploy/,
    );
    expect(findings.join("\n")).toMatch(
      /Exactly one job in .*pages_deploy\.yaml.*found 0/,
    );
  });

  const deployToolCheckout = (inputs = {}) => ({
    uses: "actions/checkout@v7",
    with: {
      "persist-credentials": false,
      "sparse-checkout-cone-mode": false,
      "sparse-checkout": `${DEPLOY_TOOL_PATTERNS.join("\n")}\n`,
      ...inputs,
    },
  });

  it("admits the upload job checking out the deploy tool's lockfile and running inline steps", () => {
    const job = uploadJob();
    job.steps = [
      deployToolCheckout(),
      { run: "npm ci", "working-directory": "scripts/wrangler" },
      ...job.steps,
    ];
    expect(deployCredentialFindings(deployWorkflows(job))).toEqual([]);
  });

  it.each([
    ["a checkout", { uses: "actions/checkout@v7" }, /checks out/],
    [
      "a sparse checkout naming another path",
      deployToolCheckout({
        "sparse-checkout": `${DEPLOY_TOOL_PATTERNS.join("\n")}\n/scripts/\n`,
      }),
      /checks out the repository beyond/,
    ],
    [
      "a sparse checkout in cone mode",
      deployToolCheckout({ "sparse-checkout-cone-mode": true }),
      /checks out the repository beyond/,
    ],
    [
      "a sparse checkout keeping its credential",
      deployToolCheckout({ "persist-credentials": true }),
      /checks out the repository beyond/,
    ],
    [
      "a sparse checkout of another ref",
      deployToolCheckout({ ref: "main" }),
      /checks out the repository beyond/,
    ],
    ["a local action", { uses: "./.github/actions/setup" }, /local action/],
  ])("refuses the upload job carrying %s", (_label, step, message) => {
    const job = uploadJob();
    job.steps = [step, ...job.steps];
    expect(deployCredentialFindings(deployWorkflows(job)).join("\n")).toMatch(
      message,
    );
  });

  it("refuses the upload job calling a workflow", () => {
    expect(
      deployCredentialFindings(
        deployWorkflows({ uses: "./x.yaml", environment: "Production" }),
      ).join("\n"),
    ).toMatch(/calls \.\/x\.yaml/);
  });

  describe("the Release environment", () => {
    const dockerhubJob = (overrides = {}) => ({
      "runs-on": "ubuntu-latest",
      environment: RELEASE_ENVIRONMENT,
      steps: [
        { uses: "docker/login-action@v4" },
        { run: "docker buildx imagetools create" },
      ],
      ...overrides,
    });
    const withRelease = (jobs) => {
      const release = releaseWorkflow();
      Object.assign(release.document.jobs, jobs);
      return [deployWorkflow(), release, siteWorkflow(), publishWorkflow()];
    };

    it("admits the release workflow's dockerhub job with inline run steps", () => {
      expect(
        deployCredentialFindings(
          withRelease({ [RELEASE_JOB.id]: dockerhubJob() }),
        ),
      ).toEqual([]);
    });

    it("refuses a second job in the environment in the release workflow", () => {
      const findings = deployCredentialFindings(
        withRelease({
          [RELEASE_JOB.id]: dockerhubJob(),
          second: dockerhubJob(),
        }),
      ).join("\n");
      expect(findings).toMatch(/Exactly one job in .*release\.yaml.*found 2/);
      expect(findings).toMatch(
        /release\.yaml job second runs in the Release environment, which only/,
      );
    });

    it("refuses the release workflow's upload job running in the environment", () => {
      const findings = deployCredentialFindings(
        withRelease({
          [RELEASE_JOB.id]: dockerhubJob(),
          pages: uploadJob({ environment: RELEASE_ENVIRONMENT }),
        }),
      ).join("\n");
      expect(findings).toMatch(
        /release\.yaml job pages runs in the Release environment/,
      );
    });

    it.each([["release"], ["RELEASE"]])(
      "refuses the release workflow's upload job when its environment is spelled %s",
      (environment) => {
        const findings = deployCredentialFindings(
          withRelease({
            [RELEASE_JOB.id]: dockerhubJob(),
            pages: uploadJob({ environment }),
          }),
        ).join("\n");
        expect(findings).toMatch(
          /release\.yaml job pages runs in the Release environment/,
        );
      },
    );

    it("refuses a job in the environment in another workflow", () => {
      const findings = deployCredentialFindings([
        ...deployWorkflows(),
        other({ [RELEASE_JOB.id]: dockerhubJob() }),
      ]).join("\n");
      expect(findings).toMatch(/No job outside .*other\.yaml job dockerhub/);
    });

    it.each([
      [
        "a checkout",
        { uses: "actions/checkout@v7" },
        /Docker Hub publish token.*checks out/,
      ],
      [
        "a local action",
        { uses: "./.github/actions/setup" },
        /Docker Hub publish token.*local action/,
      ],
    ])("refuses the dockerhub job carrying %s", (_label, step, message) => {
      const job = dockerhubJob();
      job.steps = [step, ...job.steps];
      expect(
        deployCredentialFindings(withRelease({ [RELEASE_JOB.id]: job })).join(
          "\n",
        ),
      ).toMatch(message);
    });

    it("refuses the dockerhub job calling a workflow", () => {
      expect(
        deployCredentialFindings(
          withRelease({
            [RELEASE_JOB.id]: dockerhubJob({
              uses: "./x.yaml",
              steps: undefined,
            }),
          }),
        ).join("\n"),
      ).toMatch(/Docker Hub publish token.*calls \.\/x\.yaml/);
    });

    it.each([
      ["a mapping", { name: RELEASE_ENVIRONMENT }],
      ["an expression", "${{ 'Release' }}"],
    ])(
      "leaves the dockerhub job a holder when its environment is %s",
      (_label, environment) => {
        const findings = deployCredentialFindings(
          withRelease({ [RELEASE_JOB.id]: dockerhubJob({ environment }) }),
        ).join("\n");
        expect(findings).toMatch(
          /Exactly one job in .*release\.yaml may .*found 2: .*release\.yaml job pages, .*release\.yaml job dockerhub\./,
        );
      },
    );
  });

  describe("the infrastructure environments", () => {
    const infraJob = (overrides = {}) => ({
      "runs-on": "ubuntu-latest",
      environment: INFRA_JOB.environment,
      steps: [
        { uses: "actions/checkout@v7" },
        {
          run: "tofu plan",
          env: { CLOUDFLARE_API_TOKEN: "${{ secrets.CLOUDFLARE_API_TOKEN }}" },
        },
      ],
      ...overrides,
    });
    const DECLARED = ["AWS_ROLE_ARN", "CLOUDFLARE_API_TOKEN", "TFVARS_RELAY"];
    const declaring = (names) => ({
      workflow_call: {
        secrets: Object.fromEntries(
          names.map((name) => [name, { required: false }]),
        ),
      },
    });
    const passing = (names) =>
      Object.fromEntries(
        names.map((name) => [name, `\${{ secrets.${name} }}`]),
      );
    const infraWorkflow = (job = infraJob(), on = declaring(DECLARED)) => ({
      path: INFRA_WORKFLOW,
      document: { on, jobs: { [INFRA_JOB.id]: job } },
    });
    const caller = (inputs, extra = {}) => ({
      uses: `./${INFRA_WORKFLOW}`,
      with: { directory: "infra/relay-cloud", root: "relay", ...inputs },
      secrets: passing(DECLARED),
      ...extra,
    });
    const findingsWith = (...workflows) =>
      deployCredentialFindings([...deployWorkflows(), ...workflows]).join("\n");

    it.each(INFRA_ENVIRONMENTS.map((environment) => [environment]))(
      "admits the job checking out the root and calls naming %s",
      (environment) => {
        expect(
          deployCredentialFindings([
            ...deployWorkflows(),
            infraWorkflow(),
            other({ plan: caller({ environment }) }),
          ]),
        ).toEqual([]);
      },
    );

    it.each([
      ["a deploy environment", "Production"],
      ["an expression", "${{ inputs.environment }}"],
      ["no environment", undefined],
    ])("refuses a call naming %s", (_label, environment) => {
      expect(
        findingsWith(infraWorkflow(), other({ plan: caller({ environment }) })),
      ).toMatch(
        /other\.yaml job plan calls .*tofu_root\.yaml with environment/,
      );
    });

    it.each([
      ["a remote path", `owner/repo/${INFRA_WORKFLOW}@main`],
      ["a ref-qualified local path", `./${INFRA_WORKFLOW}@v1`],
      ["a path with a trailing space", `./${INFRA_WORKFLOW} `],
    ])("refuses a call by %s", (_label, uses) => {
      expect(
        findingsWith(
          infraWorkflow(),
          other({
            plan: { ...caller({ environment: "infra-plan" }), uses },
          }),
        ),
      ).toMatch(/other\.yaml job plan calls tofu_root\.yaml as /);
    });

    it.each([
      ["a push trigger", { workflow_call: {}, push: {} }],
      [
        "a workflow_dispatch trigger",
        { workflow_call: {}, workflow_dispatch: {} },
      ],
      ["a trigger beside it in a list", ["workflow_call", "push"]],
      ["a string trigger", "push"],
      ["no workflow_call", { push: {} }],
      ["no triggers", null],
    ])("refuses tofu_root.yaml with %s", (_label, on) => {
      expect(findingsWith(infraWorkflow(infraJob(), on))).toMatch(
        /tofu_root\.yaml is triggered by .*not by workflow_call alone/,
      );
    });

    it.each([
      ["a mapping", { workflow_call: { inputs: {} } }],
      ["a string", "workflow_call"],
      ["a list", ["workflow_call"]],
    ])(
      "admits tofu_root.yaml triggered by workflow_call as %s",
      (_label, on) => {
        expect(findingsWith(infraWorkflow(infraJob(), on))).toBe("");
      },
    );

    it("admits a call passing each declared secret by its own name", () => {
      expect(
        deployCredentialFindings([
          ...deployWorkflows(),
          infraWorkflow(),
          other({ plan: caller({ environment: "infra-plan" }) }),
        ]),
      ).toEqual([]);
    });

    it.each([
      [
        "an extra name",
        { ...passing(DECLARED), EXTRA: "${{ secrets.EXTRA }}" },
      ],
      ["a missing name", passing(DECLARED.slice(1))],
      [
        "a mismatched value",
        { ...passing(DECLARED), TFVARS_RELAY: "${{ secrets.AWS_ROLE_ARN }}" },
      ],
      [
        "a composed value",
        { ...passing(DECLARED), TFVARS_RELAY: "x${{ secrets.TFVARS_RELAY }}" },
      ],
      ["a literal value", { ...passing(DECLARED), TFVARS_RELAY: "literal" }],
      ["a mapping of nothing", {}],
      ["no secrets", undefined],
    ])("refuses a call passing %s", (_label, secrets) => {
      expect(
        findingsWith(
          infraWorkflow(),
          other({ plan: caller({ environment: "infra-plan" }, { secrets }) }),
        ),
      ).toMatch(
        /other\.yaml job plan does not pass exactly .* to .*tofu_root\.yaml/,
      );
    });

    it("still counts a Cloudflare secret named elsewhere in a call as held", () => {
      expect(
        findingsWith(
          infraWorkflow(),
          other({
            plan: caller(
              {
                environment: "infra-plan",
                token: "${{ secrets.CLOUDFLARE_X }}",
              },
              {},
            ),
          }),
        ),
      ).toMatch(/No job outside .*other\.yaml job plan/);
    });

    it("refuses the job uploading with the deploy action", () => {
      const job = infraJob();
      job.steps.push({ uses: `${DEPLOY_ACTION}abc` });
      expect(findingsWith(infraWorkflow(job))).toMatch(
        /tofu_root\.yaml job tofu uploads with/,
      );
    });

    it("leaves the job a holder when its environment is written another way", () => {
      expect(
        findingsWith(infraWorkflow(infraJob({ environment: "infra-plan" }))),
      ).toMatch(/runs in an infrastructure environment/);
    });

    it("refuses another job running in an infrastructure environment", () => {
      const findings = findingsWith(
        other({ leak: { environment: "infra-relay-apply", steps: [] } }),
      );
      expect(findings).toMatch(
        /other\.yaml job leak runs in an infrastructure environment/,
      );
      expect(findings).toMatch(/No job outside .*other\.yaml job leak\./);
    });
  });

  it("refuses secrets: inherit, toJSON(secrets) and a workflow-level secret", () => {
    const findings = deployCredentialFindings([
      ...deployWorkflows(),
      other(
        {
          a: { uses: "./x.yaml", secrets: "inherit" },
          b: { steps: [{ run: "echo ${{ toJSON(secrets) }}" }] },
        },
        { env: { T: "${{ secrets.CLOUDFLARE_API_TOKEN }}" } },
      ),
    ]).join("\n");
    expect(findings).toMatch(/secrets: inherit/);
    expect(findings).toMatch(/toJSON\(secrets\)/);
    expect(findings).toMatch(/workflow-level env/);
  });
});

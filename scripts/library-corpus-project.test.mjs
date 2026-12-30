// The library's corpus projects are left out of the local default runs, so this
// holds that CI and the release run them and that no test of their packages fell
// between the two.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { matchesProject } from "./check-changed.mjs";
import { compileFilter } from "./check-deploy-trigger-graph.mjs";
import { loadVitestConfig, projectGlobs } from "./lib/vitestConfigs.mjs";
import { WORKFLOW_DIR, pathScope, workflowDocument } from "./lib/workflows.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEB_WORKFLOW = `${WORKFLOW_DIR}/web_build_and_test.yaml`;
const RELEASE_WORKFLOW = `${WORKFLOW_DIR}/release.yaml`;
const COMMAND = "npm run test:corpus -w packages/psi -w packages/exchange";

const PACKAGES = ["packages/psi", "packages/exchange"];

const trackedUnder = (dir) =>
  execFileSync("git", ["ls-files", "-z", "--", dir], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter(Boolean);

describe.each(PACKAGES)("the corpus project of %s", (folder) => {
  it("is what test:corpus runs, and coverage takes it with unit", () => {
    const { scripts } = JSON.parse(
      readFileSync(resolve(ROOT, folder, "package.json"), "utf8"),
    );
    expect(scripts["test:corpus"]).toBe("vitest run --project corpus");
    expect(scripts.coverage).toBe(
      "vitest run --project unit --project corpus --coverage",
    );
  });

  it("is a suite leg of the web workflow, which every change of the package reaches", () => {
    const document = workflowDocument(ROOT, WEB_WORKFLOW);
    const { suite } = document.jobs;
    expect(suite.strategy.matrix.include.map((leg) => leg.command)).toContain(
      COMMAND,
    );
    expect(suite.if).toBe("needs.scope.outputs.run == 'true'");
    expect(document.jobs["build-and-test"].needs).toContain("suite");
    const scope = compileFilter(pathScope(document, WEB_WORKFLOW));
    const unreached = trackedUnder(folder).filter(
      (path) => !path.endsWith(".md") && !scope.matches(path),
    );
    expect(unreached).toEqual([]);
  });

  it("is run by a release, which calls the web workflow and waits on it", () => {
    const { web, build } = workflowDocument(ROOT, RELEASE_WORKFLOW).jobs;
    expect(web.uses).toBe(`./${WEB_WORKFLOW}`);
    expect(build.needs).toContain("web");
  });

  it("and unit split the package's test files outside the stress tier between them", async () => {
    const config = await loadVitestConfig(ROOT, `${folder}/vitest.config.ts`);
    const unit = projectGlobs(config, "unit");
    const corpus = projectGlobs(config, "corpus");
    const files = trackedUnder(`${folder}/test`)
      .filter((path) => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path))
      .filter((path) => !path.startsWith(`${folder}/test/stress/`));
    const projectsOf = (path) =>
      [unit, corpus].filter((globs) => matchesProject(path, folder, globs))
        .length;
    expect(files.filter((path) => projectsOf(path) !== 1)).toEqual([]);
  });
});

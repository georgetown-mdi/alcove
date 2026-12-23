import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

// Runs the SBOM commands of docs/RELEASES.md, verbatim, and the steps of
// release.yaml's sbom job in a fixture workspace laid out like this one, whose
// CLI depends on a packed package that declares its licence only in the older
// `licenses` array, as `ssh2` does. npm reads that array from an installed
// package.json, while the lockfile records only a `license` string, so the BOM
// lists the licence only when it is generated from the tree `npm ci`
// installed. The fixture's directory and root manifest are named unlike its
// CLI, whose name and version the BOM's root component is given.
//
// The launchers job's steps that attach the file are run with `gh` stubbed.
// What this cannot see: what GitHub does with the run artifact and the release
// asset, which only a release shows.

const here = dirname(fileURLToPath(import.meta.url));
const release = () =>
  workflowDocument(resolve(here, ".."), `${WORKFLOW_DIR}/release.yaml`);
const DOC_HEADING = "## Software Bill of Materials (SBOM)";
const LEGACY_NAME = "legacy-licence-fixture";
const CLI_NAME = "fixture-cli";
const CLI_VERSION = "1.2.3-beta.4";

/** The commands of the first `sh` block under the SBOM heading. */
function documentedCommands() {
  const text = readFileSync(resolve(here, "../docs/RELEASES.md"), "utf8");
  const start = text.indexOf(`\n${DOC_HEADING}\n`);
  if (start === -1)
    throw new Error(`docs/RELEASES.md has no "${DOC_HEADING}" heading`);
  const block = /```sh\n([\s\S]*?)```/.exec(text.slice(start));
  if (!block) throw new Error(`no sh block under "${DOC_HEADING}"`);
  return block[1]
    .replaceAll("X.Y.Z", CLI_VERSION)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
}

let root;
let env;

const put = (path, value) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(
    join(root, path),
    typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`,
  );
};

const npm = (args, cwd = root) => {
  const run = spawnSync("npm", args, { cwd, env, encoding: "utf8" });
  if (run.status !== 0) {
    throw new Error(
      `npm ${args.join(" ")} exited ${run.status}:\n${run.stderr}`,
    );
  }
  return run.stdout;
};

/** Run a repository script from `scripts/` with the fixture as its cwd. */
const node = ([script, ...args]) => {
  if (!script.startsWith("scripts/"))
    throw new Error(`step runs a script outside scripts/: ${script}`);
  const run = spawnSync(
    process.execPath,
    [resolve(here, "..", script), ...args],
    { cwd: root, env, encoding: "utf8" },
  );
  if (run.status !== 0) {
    throw new Error(
      `node ${script} ${args.join(" ")} exited ${run.status}:\n${run.stderr}`,
    );
  }
  return run.stdout;
};

/** Run one command, which may redirect its stdout to a file with `>`. */
const runDocumentedCommand = (line) => {
  if (/[|&;<`$()]/.test(line))
    throw new Error(
      `documented command uses shell syntax this test does not run: ${line}`,
    );
  const [command, outFile] = line.split(/\s+>\s+/);
  const [program, ...args] = command.split(/\s+/);
  if (program !== "npm" && program !== "node")
    throw new Error(`documented command runs neither npm nor node: ${line}`);
  const stdout = program === "npm" ? npm(args) : node(args);
  if (outFile) writeFileSync(join(root, outFile), stdout);
  return outFile;
};

let documentedBom;

/** The BOM the documented commands write, run once for every test. */
const runDocumented = () => {
  if (documentedBom) return documentedBom;
  let bomFile;
  for (const line of documentedCommands())
    bomFile = runDocumentedCommand(line) ?? bomFile;
  if (!bomFile) throw new Error("the documented commands write no BOM file");
  const text = readFileSync(join(root, bomFile), "utf8");
  documentedBom = { file: bomFile, text, bom: JSON.parse(text) };
  return documentedBom;
};

/**
 * The sbom job's install and write steps, run under bash in the fixture as a
 * runner does. `npmStub`, when given, replaces what `npm sbom` writes.
 */
function runJob(refType, refName, npmStub) {
  const { steps } = release().jobs.sbom;
  const install = steps.find((step) => /^npm ci\b/.test(step.run ?? ""));
  const write = steps.find((step) => step.id === "write");
  const output = join(root, "github-output");
  writeFileSync(output, "");
  const stub =
    npmStub === undefined ? "" : 'npm() { printf %s "$ALCOVE_BOM"; }\n';
  const script = `${stub}${npmStub === undefined ? `${install.run}\n` : ""}${write.run}`;
  const run = spawnSync("bash", ["-eo", "pipefail", "-c", script], {
    cwd: root,
    env: {
      ...env,
      ALCOVE_REF_TYPE: refType,
      ALCOVE_REF_NAME: refName,
      ALCOVE_BOM: npmStub ?? "",
      GITHUB_OUTPUT: output,
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const outputs = Object.fromEntries(
    readFileSync(output, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("=")),
  );
  return { status: run.status, stderr: run.stderr, outputs };
}

/** A BOM without what two runs on one tree never share. */
const content = ({ serialNumber, metadata, ...bom }) => {
  const { timestamp, ...rest } = metadata;
  return { ...bom, metadata: rest };
};

const legacyComponent = (bom) =>
  bom.components.find((component) => component.name === LEGACY_NAME);

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "release-sbom-")));
  env = {
    ...process.env,
    npm_config_cache: join(root, ".npm-cache"),
    npm_config_offline: "true",
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
  };
  put(`${LEGACY_NAME}/package.json`, {
    name: LEGACY_NAME,
    version: "1.0.0",
    licenses: [{ type: "MIT", url: "https://example.invalid/LICENSE" }],
  });
  put(`${LEGACY_NAME}/index.js`, "module.exports = 1;\n");
  const tarball = npm(
    ["pack", "--pack-destination", root],
    join(root, LEGACY_NAME),
  ).trim();
  mkdirSync(join(root, "scripts"));
  copyFileSync(
    join(here, "release-sbom.mjs"),
    join(root, "scripts/release-sbom.mjs"),
  );
  put("package.json", {
    name: "fixture-root",
    version: "0.0.0",
    private: true,
    workspaces: ["packages/core", "apps/cli", "apps/web"],
  });
  put("packages/core/package.json", {
    name: "fixture-core",
    version: "0.0.0",
    license: "Apache-2.0",
  });
  put("apps/web/package.json", {
    name: "fixture-web",
    version: "0.0.0",
    license: "Apache-2.0",
  });
  put("apps/cli/package.json", {
    name: CLI_NAME,
    version: CLI_VERSION,
    license: "Apache-2.0",
    dependencies: { [LEGACY_NAME]: `file:../../${tarball}` },
  });
  npm(["install", "--package-lock-only"]);
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("the documented SBOM commands", () => {
  it("lists the licence of a package that declares it only in the legacy licenses array", () => {
    const component = legacyComponent(runDocumented().bom);
    expect(component, `${LEGACY_NAME} is missing from the BOM`).toBeDefined();
    expect(component.licenses).toEqual([{ license: { id: "MIT" } }]);
  }, 120_000);

  it("names the root component for the CLI's name and version, whatever the directory and root manifest are named", () => {
    const { text, bom } = runDocumented();
    const ref = `pkg:github/georgetown-mdi/alcove@v${CLI_VERSION}`;
    expect(bom.metadata.component).toMatchObject({
      name: CLI_NAME,
      version: CLI_VERSION,
      "bom-ref": ref,
      purl: ref,
      type: "application",
    });
    expect(
      (bom.metadata.component.properties ?? []).map(
        (property) => property.name,
      ),
      "the root still carries the private monorepo root's marker",
    ).not.toContain("cdx:npm:package:private");
    expect(
      bom.components.map((component) => component["bom-ref"]),
      "the CLI's own component is not in the BOM under its own bom-ref",
    ).toContain(`${CLI_NAME}@${CLI_VERSION}`);
    expect(
      bom.components.map((component) => component["bom-ref"]),
    ).not.toContain(ref);
    expect(
      bom.dependencies.filter((entry) => entry.ref === ref),
      "the root's dependency entry does not name the new bom-ref",
    ).toHaveLength(1);
    expect(text).not.toContain("fixture-root@0.0.0");
    expect(text).not.toContain(`"name": "${basename(root)}"`);
  }, 120_000);

  it("finds no licence for that package in the lockfile alone", () => {
    const bom = JSON.parse(
      npm([
        "sbom",
        "--sbom-format",
        "cyclonedx",
        "--package-lock-only",
        "--omit=dev",
        "-w",
        "apps/cli",
      ]),
    );
    expect(
      legacyComponent(bom).licenses,
      "npm sbom --package-lock-only now lists a legacy-array licence; the reason docs/RELEASES.md gives for installing first no longer holds",
    ).toBeUndefined();
  }, 60_000);
});

describe("the release workflow's sbom job", () => {
  it.each([
    ["a tag", "tag", `v${CLI_VERSION}`],
    ["a dry run", "branch", "topic"],
  ])(
    "writes on %s the file the documented commands write, and reports its digest",
    (_what, refType, refName) => {
      const documented = runDocumented();
      const { status, stderr, outputs } = runJob(refType, refName);
      expect(stderr).not.toContain("::error::");
      expect(status).toBe(0);
      expect(outputs.file).toBe(documented.file);
      const bytes = readFileSync(join(root, outputs.file));
      expect(content(JSON.parse(bytes))).toEqual(content(documented.bom));
      expect(outputs.sha256).toBe(
        createHash("sha256").update(bytes).digest("hex"),
      );
    },
    120_000,
  );

  const ROOT_REF = `pkg:github/georgetown-mdi/alcove@v${CLI_VERSION}`;
  const bom = (changes) =>
    JSON.stringify({
      bomFormat: "CycloneDX",
      metadata: { component: { "bom-ref": "fixture-root@0.0.0" } },
      components: [{ "bom-ref": "a@1.0.0" }],
      dependencies: [],
      ...changes,
    });

  it("accepts a CycloneDX BOM that lists a component", () => {
    const { status, outputs } = runJob("tag", `v${CLI_VERSION}`, bom());
    expect(status).toBe(0);
    expect(
      JSON.parse(readFileSync(join(root, outputs.file), "utf8")).metadata
        .component["bom-ref"],
    ).toBe(ROOT_REF);
  });

  it.each([
    ["an empty file", ""],
    ["text that is not JSON", "npm error"],
    ["no root component", bom({ metadata: {} })],
    ["another format", bom({ bomFormat: "SPDX" })],
    ["no component", bom({ components: [] })],
  ])("fails on %s and reports no file", (_what, written) => {
    const { status, outputs } = runJob("tag", `v${CLI_VERSION}`, written);
    expect(status).not.toBe(0);
    expect(outputs).toEqual({});
  });

  it("fails on a tag naming a version the CLI's package.json does not", () => {
    const { status, stderr, outputs } = runJob("tag", "v9.9.9", bom());
    expect(status).not.toBe(0);
    expect(stderr).toContain("::error::alcove-9.9.9.cdx.json is not");
    expect(outputs).toEqual({});
  });
});

/** The `run` steps that follow the SBOM's download, run as the job runs them. */
function attach(
  steps,
  download,
  { digest, file = `alcove-${CLI_VERSION}.cdx.json` },
) {
  const scratch = mkdtempSync(join(tmpdir(), "release-sbom-attach-"));
  const directory = download.with.path.replace("${{ runner.temp }}", scratch);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, file), "the SBOM\n");
  mkdirSync(join(scratch, "launcher-assets"));
  writeFileSync(join(scratch, "launcher-assets/start-alcove.sh"), "");
  const log = join(scratch, "gh");
  writeFileSync(log, "");
  const expressions = {
    "github.ref_name": `v${CLI_VERSION}`,
    "needs.sbom.outputs.sha256":
      digest ??
      createHash("sha256")
        .update(readFileSync(join(directory, file)))
        .digest("hex"),
  };
  let failure;
  const stub = `gh() { [ "$2" != upload ] || printf '%s\\n' "$@" >>"$ALCOVE_GH_LOG"; }\n`;
  for (const step of steps.slice(steps.indexOf(download) + 1)) {
    const tolerated = step["continue-on-error"] !== undefined;
    const run = spawnSync("bash", ["-c", stub + step.run], {
      cwd: scratch,
      env: {
        PATH: process.env.PATH,
        RUNNER_TEMP: scratch,
        ALCOVE_GH_LOG: log,
        ...Object.fromEntries(
          Object.entries(step.env ?? {}).map(([name, value]) => [
            name,
            value.replace(
              /\$\{\{ (.*?) \}\}/g,
              (_, code) => expressions[code] ?? "true",
            ),
          ]),
        ),
      },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (run.status !== 0 && !tolerated) {
      failure = { step: step.name, stderr: run.stderr };
      break;
    }
  }
  const uploaded = readFileSync(log, "utf8").split("\n").filter(Boolean);
  rmSync(scratch, { recursive: true, force: true });
  return { uploaded, sbom: join(directory, file), failure };
}

/** Every way the SBOM's path to the draft release falls short, as messages. */
function attachProblems(document) {
  const problems = [];
  const { sbom, launchers } = document.jobs;
  if (JSON.stringify(sbom.permissions) !== '{"contents":"read"}') {
    problems.push("sbom holds more than contents: read");
  }
  if (sbom.needs !== undefined || sbom.if !== undefined) {
    problems.push("sbom waits on a job or a condition");
  }
  for (const [id, job] of Object.entries(document.jobs)) {
    const waits = [job.needs].flat().includes("sbom");
    if (waits !== ["publish", "launchers"].includes(id)) {
      problems.push(`${id} ${waits ? "waits on" : "does not need"} sbom`);
    }
  }
  const upload = sbom.steps.find((step) =>
    (step.uses ?? "").startsWith("actions/upload-artifact@"),
  );
  const download = launchers.steps.find(
    (step) =>
      (step.uses ?? "").startsWith("actions/download-artifact@") &&
      step.with?.name === upload?.with?.name,
  );
  if (download === undefined) {
    return [...problems, "launchers does not download what sbom uploads"];
  }
  const good = attach(launchers.steps, download, {});
  if (!good.uploaded.includes(good.sbom)) {
    problems.push("the SBOM is not attached");
  } else if (!good.uploaded.includes("--clobber")) {
    problems.push("a re-run cannot replace the attached SBOM");
  }
  const bad = attach(launchers.steps, download, { digest: "0".repeat(64) });
  if (bad.uploaded.length > 0) {
    problems.push("a file whose digest differs is attached");
  }
  return problems;
}

describe("attaching the SBOM to the draft release", () => {
  const CHECK = "Check the SBOM is the one the sbom job wrote";
  const ATTACH = "Attach the launchers to the release";
  const at = (document, name) =>
    document.jobs.launchers.steps.findIndex((step) => step.name === name);
  const step = (document, name) =>
    document.jobs.launchers.steps[at(document, name)];

  it("attaches the file the sbom job wrote, and no other", () => {
    expect(attachProblems(release())).toEqual([]);
    expect(release().jobs.sbom.outputs).toEqual({
      sha256: "${{ steps.write.outputs.sha256 }}",
    });
  });

  it("fails the check step, and uploads nothing, on an artifact whose file has another name", () => {
    const { steps } = release().jobs.launchers;
    const download = steps.find((candidate) =>
      (candidate.uses ?? "").startsWith("actions/download-artifact@"),
    );
    const { uploaded, failure } = attach(steps, download, {
      file: "alcove-9.9.9.cdx.json",
    });
    expect(uploaded).toEqual([]);
    expect(failure?.step).toBe(CHECK);
    expect(failure?.stderr).toContain(
      `::error::the sbom artifact holds no file named alcove-${CLI_VERSION}.cdx.json`,
    );
    expect(failure?.stderr).toContain("docs/RELEASES.md, step 8");
  });

  it.each([
    [
      "the sbom job given a write scope",
      (document) => {
        document.jobs.sbom.permissions = { contents: "write" };
      },
      ["sbom holds more than contents: read"],
    ],
    [
      "the digest check removed",
      (document) => {
        document.jobs.launchers.steps.splice(at(document, CHECK), 1);
      },
      ["a file whose digest differs is attached"],
    ],
    [
      "a digest check whose failure passes",
      (document) => {
        step(document, CHECK)["continue-on-error"] = true;
      },
      ["a file whose digest differs is attached"],
    ],
    [
      "a digest check after the attach",
      (document) => {
        const [check] = document.jobs.launchers.steps.splice(
          at(document, CHECK),
          1,
        );
        document.jobs.launchers.steps.push(check);
      },
      ["a file whose digest differs is attached"],
    ],
    [
      "the SBOM left out of the attach",
      (document) => {
        const attaching = step(document, ATTACH);
        attaching.run = attaching.run.replace(
          '"${RUNNER_TEMP}/sbom/alcove-${ALCOVE_TAG#v}.cdx.json" ',
          "",
        );
      },
      ["the SBOM is not attached"],
    ],
    [
      "an attach that keeps an asset already there",
      (document) => {
        const attaching = step(document, ATTACH);
        attaching.run = attaching.run.replace(" --clobber", "");
      },
      ["a re-run cannot replace the attached SBOM"],
    ],
    [
      "a launchers job that does not wait for the SBOM",
      (document) => {
        document.jobs.launchers.needs = ["publish", "release-line"];
      },
      ["launchers does not need sbom"],
    ],
    [
      "a publish job that does not wait for the SBOM",
      (document) => {
        document.jobs.publish.needs = document.jobs.publish.needs.filter(
          (id) => id !== "sbom",
        );
      },
      ["publish does not need sbom"],
    ],
    [
      "image builds that wait for the SBOM",
      (document) => {
        document.jobs.build.needs.push("sbom");
      },
      ["build waits on sbom"],
    ],
    [
      "a download of another artifact",
      (document) => {
        document.jobs.sbom.steps.at(-1).with.name = "other";
      },
      ["launchers does not download what sbom uploads"],
    ],
  ])("reports %s", (_what, plant, problems) => {
    const document = release();
    plant(document);
    expect(attachProblems(document)).toEqual(problems);
  });
});

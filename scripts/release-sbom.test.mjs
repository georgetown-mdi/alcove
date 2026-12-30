import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { WORKFLOW_DIR, workflowDocument } from "./lib/workflows.mjs";

// Runs the SBOM command of docs/RELEASES.md, verbatim, and the steps of
// release.yaml's sbom job in a fixture workspace laid out like this one. Its
// CLI depends on two packed packages: one declares its licence only in the
// older `licenses` array, as `ssh2` does, and one is also a development
// dependency of the web workspace. Its console and its SFTP relay each depend
// on one of their own. npm reads the `licenses` array from an installed
// package.json, while the lockfile records only a `license` string, so the BOM
// lists that licence only when it is generated from an installed tree. The
// fixture's directory and root manifest are named unlike its CLI, whose name
// and version the BOM's root component is given.
//
// The setup-scripts job's steps that attach the file are run with `gh` stubbed.
// What this cannot see: what GitHub does with the run artifact and the release
// asset, which only a release shows.

const here = dirname(fileURLToPath(import.meta.url));
const release = () =>
  workflowDocument(resolve(here, ".."), `${WORKFLOW_DIR}/release.yaml`);
const DOC_HEADING = "## Software Bill of Materials (SBOM)";
const LEGACY_NAME = "legacy-licence-fixture";
const SHARED_NAME = "shared-with-dev-fixture";
const DEV_ONLY_NAME = "dev-only-fixture";
const CONSOLE_NAME = "console-only-fixture";
const RELAY_NAME = "relay-only-fixture";
const CLI_NAME = "alcove";
const WEB_NAME = "alcove-web";
const CONSOLE_APP_NAME = "alcove-console";
const RELAY_APP_NAME = "@alcove/sftp-relay";
const CLI_VERSION = "1.2.3-beta.4";

/** The one command of the first `sh` block under the SBOM heading. */
function documentedCommand() {
  const text = readFileSync(resolve(here, "../docs/RELEASES.md"), "utf8");
  const start = text.indexOf(`\n${DOC_HEADING}\n`);
  if (start === -1)
    throw new Error(`docs/RELEASES.md has no "${DOC_HEADING}" heading`);
  const block = /```sh\n([\s\S]*?)```/.exec(text.slice(start));
  if (!block) throw new Error(`no sh block under "${DOC_HEADING}"`);
  const lines = block[1]
    .replaceAll("X.Y.Z", CLI_VERSION)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  if (lines.length !== 1 || /[|&;<>`$()]/.test(lines[0]))
    throw new Error(
      `expected one command without shell syntax, got: ${lines.join(" / ")}`,
    );
  const [program, script, ...args] = lines[0].split(/\s+/);
  if (program !== "node" || !script?.startsWith("scripts/") || !args[0])
    throw new Error(`documented command runs no script: ${lines[0]}`);
  return { script, args };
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

/** Run the repository's SBOM script with the fixture as its cwd. */
const runScript = (args, extraEnv = {}) =>
  spawnSync(process.execPath, [resolve(here, "release-sbom.mjs"), ...args], {
    cwd: root,
    env: { ...env, ...extraEnv },
    encoding: "utf8",
  });

let documentedBom;

/** The BOM the documented command writes, run once for every test. */
const runDocumented = () => {
  if (documentedBom) return documentedBom;
  const { script, args } = documentedCommand();
  expect(script).toBe("scripts/release-sbom.mjs");
  const run = runScript(args);
  if (run.status !== 0) {
    throw new Error(`${script} exited ${run.status}:\n${run.stderr}`);
  }
  const [bomFile] = args;
  const text = readFileSync(join(root, bomFile), "utf8");
  documentedBom = { file: bomFile, text, bom: JSON.parse(text) };
  return documentedBom;
};

/** Every file of the fixture with its content, the npm cache aside. */
const checkoutFiles = () =>
  Object.fromEntries(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => !entry.isDirectory())
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((path) => !path.startsWith(join(root, ".npm-cache")))
      .map((path) => [path, readFileSync(path, "base64")]),
  );

/**
 * The sbom job's write step, run under bash in the fixture as a runner does.
 * `written`, when given, replaces what the SBOM script writes.
 */
function runJob(refType, refName, written) {
  const write = release().jobs.sbom.steps.find((step) => step.id === "write");
  const output = join(root, "github-output");
  writeFileSync(output, "");
  const stub =
    written === undefined
      ? ""
      : 'node() { if [ "$1" = scripts/release-sbom.mjs ]; then printf %s "$ALCOVE_BOM" >"$2"; else command node "$@"; fi; }\n';
  const run = spawnSync("bash", ["-eo", "pipefail", "-c", stub + write.run], {
    cwd: root,
    env: {
      ...env,
      ALCOVE_REF_TYPE: refType,
      ALCOVE_REF_NAME: refName,
      ALCOVE_BOM: written ?? "",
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
  const pack = (name, manifest) => {
    put(`${name}/package.json`, { name, version: "1.0.0", ...manifest });
    put(`${name}/index.js`, "module.exports = 1;\n");
    const tarball = npm(
      ["pack", "--pack-destination", root],
      join(root, name),
    ).trim();
    return `file:../../${tarball}`;
  };
  const legacy = pack(LEGACY_NAME, {
    licenses: [{ type: "MIT", url: "https://example.invalid/LICENSE" }],
  });
  const shared = pack(SHARED_NAME, { license: "MIT" });
  const devOnly = pack(DEV_ONLY_NAME, { license: "MIT" });
  const consoleOnly = pack(CONSOLE_NAME, { license: "MIT" });
  const relay = pack(RELAY_NAME, { license: "MIT" });
  mkdirSync(join(root, "scripts"));
  copyFileSync(
    join(here, "release-sbom.mjs"),
    join(root, "scripts/release-sbom.mjs"),
  );
  put("package.json", {
    name: "fixture-root",
    version: "0.0.0",
    private: true,
    workspaces: [
      "packages/exchange",
      "packages/sftp-relay",
      "apps/cli",
      "apps/web",
      "apps/console",
    ],
  });
  put("packages/exchange/package.json", {
    name: "fixture-exchange",
    version: "0.0.0",
    license: "Apache-2.0",
  });
  put("packages/sftp-relay/package.json", {
    name: RELAY_APP_NAME,
    version: "0.0.0",
    license: "Apache-2.0",
    dependencies: { [RELAY_NAME]: relay },
  });
  put("apps/web/package.json", {
    name: WEB_NAME,
    version: "0.0.0",
    license: "Apache-2.0",
    devDependencies: { [SHARED_NAME]: shared, [DEV_ONLY_NAME]: devOnly },
  });
  put("apps/console/package.json", {
    name: CONSOLE_APP_NAME,
    version: "0.0.0",
    license: "Apache-2.0",
    dependencies: { [CONSOLE_NAME]: consoleOnly },
  });
  put("apps/cli/package.json", {
    name: CLI_NAME,
    version: CLI_VERSION,
    license: "Apache-2.0",
    dependencies: { [LEGACY_NAME]: legacy, [SHARED_NAME]: shared },
  });
  npm(["install", "--package-lock-only"]);
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("the documented SBOM command", () => {
  it("lists a shipped package that a development dependency also uses, and no development-only one", () => {
    const names = runDocumented().bom.components.map(({ name }) => name);
    expect(names).toContain(SHARED_NAME);
    expect(names).not.toContain(DEV_ONLY_NAME);
  }, 120_000);

  it("lists a package that only the console ships", () => {
    const names = runDocumented().bom.components.map(({ name }) => name);
    expect(names).toContain(CONSOLE_NAME);
  }, 120_000);

  it("lists a package that only the SFTP relay ships", () => {
    const names = runDocumented().bom.components.map(({ name }) => name);
    expect(names).toContain(RELAY_NAME);
  }, 120_000);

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
    expect(text).not.toContain("release-sbom-copy-");
    expect(text).toContain(`"url": "file:${SHARED_NAME}-1.0.0.tgz"`);
  }, 120_000);

  it("lists each shipped app and the SFTP relay as a dependency of the root component", () => {
    const { bom } = runDocumented();
    const root = bom.dependencies.find(
      (entry) => entry.ref === bom.metadata.component["bom-ref"],
    );
    expect(root.dependsOn).toEqual(
      expect.arrayContaining([
        `${CLI_NAME}@${CLI_VERSION}`,
        `${WEB_NAME}@0.0.0`,
        `${CONSOLE_APP_NAME}@0.0.0`,
        `${RELAY_APP_NAME}@0.0.0`,
      ]),
    );
  }, 120_000);

  it("leaves every file of the checkout as it was", () => {
    const before = checkoutFiles();
    const bomFile = join(mkdtempSync(join(tmpdir(), "release-sbom-out-")), "b");
    const run = runScript([bomFile]);
    expect(run.stderr).not.toContain("release-sbom:");
    expect(run.status).toBe(0);
    expect(existsSync(bomFile)).toBe(true);
    rmSync(dirname(bomFile), { recursive: true });
    expect(checkoutFiles()).toEqual(before);
    expect(existsSync(join(root, "node_modules"))).toBe(false);
  }, 120_000);

  /** Run the script with an `npm` whose `sbom` output `rewrite` replaces. */
  const runRewritingSbom = (rewrite) => {
    const bin = mkdtempSync(join(tmpdir(), "release-sbom-npm-"));
    writeFileSync(
      join(bin, "npm"),
      `#!${process.execPath}
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
const run = spawnSync("npm", args, {
  env: { ...process.env, PATH: process.env.ALCOVE_PATH },
  encoding: "utf8",
  stdio: ["inherit", "pipe", "inherit"],
});
const rewrite = ${rewrite};
process.stdout.write(args[0] === "sbom" ? rewrite(run.stdout) : run.stdout);
process.exitCode = run.status;
`,
    );
    chmodSync(join(bin, "npm"), 0o755);
    const bomFile = join(bin, "bom.json");
    const run = runScript([bomFile], {
      PATH: `${bin}${delimiter}${env.PATH}`,
      ALCOVE_PATH: env.PATH,
    });
    const wrote = existsSync(bomFile);
    rmSync(bin, { recursive: true });
    return { status: run.status, stderr: run.stderr, wrote };
  };

  it("writes no file, and names the package, when npm sbom leaves one out", () => {
    const { status, stderr, wrote } = runRewritingSbom(`(out) => {
      const bom = JSON.parse(out);
      bom.components = bom.components.filter((c) => c.name !== "${SHARED_NAME}");
      return JSON.stringify(bom);
    }`);
    expect(status).toBe(1);
    expect(stderr).toContain(
      `npm sbom left out ${SHARED_NAME}@1.0.0, which the production install holds`,
    );
    expect(wrote).toBe(false);
  }, 120_000);

  it("writes no file, and names the workspace, when npm sbom leaves out one the release ships", () => {
    const { status, stderr, wrote } = runRewritingSbom(`(out) => {
      const bom = JSON.parse(out);
      bom.components = bom.components.filter(
        (c) => c["bom-ref"] !== "${WEB_NAME}@0.0.0",
      );
      return JSON.stringify(bom);
    }`);
    expect(status).toBe(1);
    expect(stderr).toContain(
      `npm sbom left out ${WEB_NAME}@0.0.0, which the release ships`,
    );
    expect(wrote).toBe(false);
  }, 120_000);

  it.each([
    ["nothing", `() => ""`],
    ["text that is not JSON", `() => "npm error"`],
  ])(
    "writes no file, and names the command, when npm sbom prints %s",
    (_what, rewrite) => {
      const { status, stderr, wrote } = runRewritingSbom(rewrite);
      expect(status).toBe(1);
      expect(stderr).toMatch(
        /npm sbom .* printed no usable JSON, so no BOM was written/,
      );
      expect(wrote).toBe(false);
    },
    120_000,
  );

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
    "writes on %s the file the documented command writes, and reports its digest",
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
      metadata: { component: { "bom-ref": ROOT_REF } },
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
    ["no root component", bom({ metadata: {} })],
    ["another format", bom({ bomFormat: "SPDX" })],
    ["no component", bom({ components: [] })],
  ])("fails on a BOM with %s and reports no file", (_what, written) => {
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
  mkdirSync(join(scratch, "setup-script-assets"));
  writeFileSync(
    join(scratch, "setup-script-assets/Setup-AlcoveFileDrop.ps1"),
    "",
  );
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
  const { sbom, "setup-scripts": setupScripts } = document.jobs;
  if (JSON.stringify(sbom.permissions) !== '{"contents":"read"}') {
    problems.push("sbom holds more than contents: read");
  }
  if (sbom.needs !== undefined || sbom.if !== undefined) {
    problems.push("sbom waits on a job or a condition");
  }
  for (const [id, job] of Object.entries(document.jobs)) {
    const waits = [job.needs].flat().includes("sbom");
    if (waits !== ["publish", "setup-scripts"].includes(id)) {
      problems.push(`${id} ${waits ? "waits on" : "does not need"} sbom`);
    }
  }
  const upload = sbom.steps.find((step) =>
    (step.uses ?? "").startsWith("actions/upload-artifact@"),
  );
  const download = setupScripts.steps.find(
    (step) =>
      (step.uses ?? "").startsWith("actions/download-artifact@") &&
      step.with?.name === upload?.with?.name,
  );
  if (download === undefined) {
    return [...problems, "setup-scripts does not download what sbom uploads"];
  }
  const good = attach(setupScripts.steps, download, {});
  if (!good.uploaded.includes(good.sbom)) {
    problems.push("the SBOM is not attached");
  } else if (!good.uploaded.includes("--clobber")) {
    problems.push("a re-run cannot replace the attached SBOM");
  }
  const bad = attach(setupScripts.steps, download, { digest: "0".repeat(64) });
  if (bad.uploaded.length > 0) {
    problems.push("a file whose digest differs is attached");
  }
  return problems;
}

describe("attaching the SBOM to the draft release", () => {
  const CHECK = "Check the SBOM is the one the sbom job wrote";
  const ATTACH = "Attach the setup scripts and the SBOM to the release";
  const at = (document, name) =>
    document.jobs["setup-scripts"].steps.findIndex(
      (step) => step.name === name,
    );
  const step = (document, name) =>
    document.jobs["setup-scripts"].steps[at(document, name)];

  it("attaches the file the sbom job wrote, and no other", () => {
    expect(attachProblems(release())).toEqual([]);
    expect(release().jobs.sbom.outputs).toEqual({
      sha256: "${{ steps.write.outputs.sha256 }}",
    });
  });

  it("fails the check step, and uploads nothing, on an artifact whose file has another name", () => {
    const { steps } = release().jobs["setup-scripts"];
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
        document.jobs["setup-scripts"].steps.splice(at(document, CHECK), 1);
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
        const [check] = document.jobs["setup-scripts"].steps.splice(
          at(document, CHECK),
          1,
        );
        document.jobs["setup-scripts"].steps.push(check);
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
      "a setup-scripts job that does not wait for the SBOM",
      (document) => {
        document.jobs["setup-scripts"].needs = ["publish", "release-line"];
      },
      ["setup-scripts does not need sbom"],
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
      ["setup-scripts does not download what sbom uploads"],
    ],
  ])("reports %s", (_what, plant, problems) => {
    const document = release();
    plant(document);
    expect(attachProblems(document)).toEqual(problems);
  });
});

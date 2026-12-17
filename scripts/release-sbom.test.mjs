import { spawnSync } from "node:child_process";
import {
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

// Runs the shell block of release step 9 in docs/RELEASES.md, verbatim, in a
// fixture workspace laid out like this one, whose CLI depends on a packed
// package that declares its licence only in the older `licenses` array, as
// `ssh2` does. npm reads that array from an installed package.json, while the
// lockfile records only a `license` string, so the BOM lists the licence only
// when the step generates it from the tree `npm ci` installed. The fixture's
// directory and root manifest are named unlike its CLI, whose name and version
// the step gives the BOM's root component.

const here = dirname(fileURLToPath(import.meta.url));
const STEP_HEADING = "### 9. Generate and attach the SBOM";
const LEGACY_NAME = "legacy-licence-fixture";
const CLI_NAME = "fixture-cli";
const CLI_VERSION = "1.2.3-beta.4";

/** The commands of the first `sh` block under the step 9 heading. */
function stepCommands() {
  const text = readFileSync(resolve(here, "../docs/RELEASES.md"), "utf8");
  const start = text.indexOf(`\n${STEP_HEADING}\n`);
  if (start === -1)
    throw new Error(`docs/RELEASES.md has no "${STEP_HEADING}" heading`);
  const block = /```sh\n([\s\S]*?)```/.exec(text.slice(start));
  if (!block) throw new Error(`no sh block under "${STEP_HEADING}"`);
  return block[1]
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

/** Run one step command, which may redirect its stdout to a file with `>`. */
const runStepCommand = (line) => {
  if (/[|&;<`$()]/.test(line))
    throw new Error(
      `step command uses shell syntax this test does not run: ${line}`,
    );
  const [command, outFile] = line.split(/\s+>\s+/);
  const [program, ...args] = command.split(/\s+/);
  if (program !== "npm" && program !== "node")
    throw new Error(`step command runs neither npm nor node: ${line}`);
  const stdout = program === "npm" ? npm(args) : node(args);
  if (outFile) writeFileSync(join(root, outFile), stdout);
  return outFile;
};

let stepBom;

/** The BOM step 9 writes, run once for every test that reads it. */
const runStep = () => {
  if (stepBom) return stepBom;
  let bomFile;
  for (const line of stepCommands()) bomFile = runStepCommand(line) ?? bomFile;
  if (!bomFile) throw new Error("step 9 writes no BOM file");
  stepBom = {
    text: readFileSync(join(root, bomFile), "utf8"),
    bom: JSON.parse(readFileSync(join(root, bomFile), "utf8")),
  };
  return stepBom;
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

describe("release step 9 SBOM", () => {
  it("lists the licence of a package that declares it only in the legacy licenses array", () => {
    const component = legacyComponent(runStep().bom);
    expect(component, `${LEGACY_NAME} is missing from the BOM`).toBeDefined();
    expect(component.licenses).toEqual([{ license: { id: "MIT" } }]);
  }, 120_000);

  it("names the root component for the CLI's name and version, whatever the directory and root manifest are named", () => {
    const { text, bom } = runStep();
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
      "npm sbom --package-lock-only now lists a legacy-array licence; the reason docs/RELEASES.md step 9 gives for installing first no longer holds",
    ).toBeUndefined();
  }, 60_000);
});
